/**
 * Send a file into an artifact, in parts when it is large.
 *
 * WHY PARTS. The storage behind published models cuts off a request that runs too long. Measured
 * 2026-12-23 with a 1.25 GB file: four single requests in a row were dropped, three of them after
 * 52 seconds, and nothing was stored. Retrying the same long request cannot help. A part is small
 * enough to finish well inside that time, and a dropped one costs a part rather than the file.
 *
 * WHY NOT ALWAYS. Finishing a parts upload needs the `ETag` of every part, and a page can read that
 * header only where the storage allows it. The one behind published models does, others may not. So
 * the FIRST part is sent alone: if its ETag is unreadable, the file goes as a single request.
 */
import { DEFAULT_PART_BYTES, planParts } from './multipartPlan';
import { ArtifactPutter, putBlobWithProgress, SendResult, uploadOneFile, UploadOneFileOptions } from './uploadFileToArtifact';
import { isFinalAnswer, keepTrying, PATIENCE, waitForConnection } from './serverPatience';
import { AttemptFailure, UploadHttpError, withUploadRetry } from './uploadRetry';
import { describeTarget, UploadLog } from './uploadLog';

/** Up to this size a single request is quick, and it leaves nothing behind when it fails. */
export const PARTS_ABOVE_BYTES = 64 * 1024 * 1024;

/** Sent at the same time. More would not be faster on a home connection, only slower each. */
export const PARALLEL_PARTS = 4;

/**
 * How long the part addresses stay valid. They are all signed once, at the start, and cannot be
 * signed again, so this has to outlast the whole upload on a slow connection.
 */
const PART_URL_SECONDS = 24 * 3600;

export interface PartsPutter extends ArtifactPutter {
  put_file_start_multipart: (config: Record<string, unknown>) => Promise<{
    upload_id: string;
    parts: Array<{ part_number: number; url: string }>;
  }>;
  put_file_complete_multipart: (config: Record<string, unknown>) => Promise<unknown>;
  list_files: (config: Record<string, unknown>) => Promise<Array<{ name?: string; size?: number; last_modified?: number }>>;
}

export interface UploadFileOptions extends Omit<UploadOneFileOptions, 'artifactManager'> {
  artifactManager: PartsPutter;
  /** Told when a call to the server failed and will be made again after a wait. */
  onWait?: (delayMs: number) => void;
  /** Writes the account of this upload to the console. */
  log?: UploadLog;
}

/**
 * Uploads that stopped before the end, so giving the page the same file again carries on from the
 * parts already sent. Kept only while the page is open, and only as long as the addresses last.
 */
interface Unfinished {
  uploadId: string;
  urls: Map<number, string>;
  etags: Map<number, string>;
  expires: number;
}
const unfinished = new Map<string, Unfinished>();

/** The same file into the same place. A changed file has another size or another modified time. */
const resumeKey = (body: Blob, config: Record<string, unknown>) =>
  JSON.stringify([config.artifact_id, config.file_path, config.download_weight, body.size, (body as File).lastModified]);

/** The server no longer knows the upload: it expired, or it was already joined. */
const isGone = (error: unknown) => /upload session expired or not found/i.test(String((error as Error)?.message ?? error));

/** Thrown for the first part only, to say "this storage does not let a page read ETag". */
class EtagUnreadable extends Error {}

/** One call to the server as a step of the log, made again when the connection lets it down. */
function ask<T>(options: UploadFileOptions, name: string, call: () => Promise<T>): Promise<T> {
  const { log, onWait, signal, retry } = options;
  const patiently = () =>
    keepTrying(call, {
      signal,
      sleep: retry?.sleep,
      onWait: (error, attempt, delay) => {
        log?.waiting(name, error, attempt, delay);
        onWait?.(delay);
      },
    });
  return log ? log.step(name, patiently) : patiently();
}

/** The single request, watched. The retrying itself stays where it is, unchanged. */
async function sendWhole(options: UploadFileOptions): Promise<void> {
  const { log, onFailure, onProgress, onWait, send = putBlobWithProgress, retry: given, ...rest } = options;
  // As patient as a part: a file small enough to go whole meets the same outages.
  const retry = { ...PATIENCE, sleep: waitForConnection, ...given };
  if (!log) {
    await uploadOneFile({ ...rest, retry, onFailure, onProgress, send });
    return;
  }
  const watch = log.attempts('single request', send);
  const tenths = log.progress(options.body.size);
  let named = false;
  const { artifactManager } = options;
  await log.step('send as one request', () =>
    uploadOneFile({
      ...rest,
      retry,
      // Asked for again whenever an address has expired, so each request for one is a step.
      artifactManager: {
        put_file: (config) => ask(options, 'ask for the upload address', () => artifactManager.put_file(config)),
      },
      send: (url, ...args) => {
        if (!named) log.info(`sending ${options.body.size} bytes in one request to ${describeTarget(url)}`);
        named = true;
        return watch.send(url, ...args);
      },
      onProgress: (percent) => {
        tenths(percent);
        onProgress?.(percent);
      },
      onFailure: (failure) => {
        watch.onFailure(failure);
        onFailure?.(failure);
      },
    }),
  );
}

export async function uploadFile(options: UploadFileOptions): Promise<void> {
  const { body, artifactManager, putConfig, log } = options;
  const plan = body.size > PARTS_ABOVE_BYTES ? planParts(body.size, DEFAULT_PART_BYTES) : null;
  if (!plan || typeof artifactManager.put_file_start_multipart !== 'function') {
    await sendWhole(options);
    return;
  }

  const { onProgress, onFailure, signal, retry, send = putBlobWithProgress } = options;
  const { artifact_id, file_path, download_weight } = putConfig;
  const key = resumeKey(body, putConfig);
  const start = () => artifactManager.put_file_start_multipart({
    artifact_id,
    file_path,
    part_count: plan.parts.length,
    expires_in: PART_URL_SECONDS,
    ...(download_weight === undefined ? {} : { download_weight }),
    _rkwargs: true,
  });
  // Taken out while it runs, so a second drop of the same file starts its own upload instead of
  // sharing this one and being told, when this one finishes, that it no longer exists.
  let upload = unfinished.get(key);
  unfinished.delete(key);
  if (upload && upload.expires > Date.now()) {
    log?.info(`carrying on: ${upload.etags.size} of ${plan.parts.length} parts were already sent`);
  } else {
    const started = await ask(options, 'ask for the part addresses', start);
    upload = {
      uploadId: started.upload_id,
      urls: new Map(started.parts.map((p) => [p.part_number, p.url])),
      etags: new Map(),
      // An hour short of the real limit, so an upload is not carried on into its last minutes.
      expires: Date.now() + (PART_URL_SECONDS - 3600) * 1000,
    };
  }
  const current = upload;
  const { uploadId, urls, etags } = current;

  log?.info(
    `sending ${body.size} bytes in ${plan.parts.length} parts of up to ${plan.partSize} bytes, ` +
      `${PARALLEL_PARTS} at a time, to ${describeTarget(urls.get(1) ?? '')}`,
  );
  const tenths = log?.progress(body.size);

  // One part's failure ends the upload, so the others are stopped instead of left running.
  const stop = new AbortController();
  const stopAll = () => stop.abort();
  if (signal?.aborted) stopAll();
  signal?.addEventListener('abort', stopAll, { once: true });

  const sent = new Array<number>(plan.parts.length).fill(0);
  const report = (index: number, bytes: number) => {
    sent[index] = bytes;
    const percent = (sent.reduce((a, b) => a + b, 0) / body.size) * 100;
    tenths?.(percent);
    onProgress?.(percent);
  };

  const sendPart = async (index: number) => {
    const part = plan.parts[index];
    if (etags.has(part.partNumber)) {
      report(index, part.size);
      return;
    }
    const url = urls.get(part.partNumber);
    if (!url) throw new Error(`the server gave no address for part ${part.partNumber}`);
    const watch = log?.attempts(`part ${part.partNumber} of ${plan.parts.length}`, send);
    const sendWatched = watch?.send ?? send;
    const result: SendResult = await withUploadRetry(
      () =>
        sendWatched(
          url,
          body.slice(part.start, part.end),
          (percent) => report(index, (part.size * percent) / 100),
          stop.signal,
        ),
      {
        ...PATIENCE,
        sleep: waitForConnection,
        ...retry,
        signal: stop.signal,
        // A part cut short because ANOTHER one failed is not news to the person watching.
        onFailure: (failure: AttemptFailure) => {
          if (failure.kind === 'aborted') return;
          watch?.onFailure(failure);
          onFailure?.(failure);
        },
      },
    );
    if (!result.etag) throw new EtagUnreadable(`no readable ETag for part ${part.partNumber}`);
    etags.set(part.partNumber, result.etag);
    report(index, part.size);
  };

  try {
    const sendFirst = async (): Promise<boolean> => {
      try {
        await sendPart(0);
        return true;
      } catch (error) {
        if (error instanceof EtagUnreadable) return false;
        throw error;
      }
    };
    const partsWork = await (log ? log.step('send the first part', sendFirst) : sendFirst());
    if (!partsWork) {
      log?.info('this storage does not let a page read ETag, so the file goes as one request instead');
      onProgress?.(0);
      await sendWhole(options);
      return;
    }

    const sendRest = async () => {
      let next = 1;
      let firstError: unknown;
      const worker = async () => {
        while (next < plan.parts.length && firstError === undefined) {
          const index = next;
          next += 1;
          try {
            await sendPart(index);
          } catch (error) {
            // The first failure is the cause. The rest are parts it stopped.
            if (firstError === undefined) firstError = error;
            stopAll();
          }
        }
      };
      await Promise.all(Array.from({ length: PARALLEL_PARTS }, worker));
      if (firstError !== undefined) throw firstError;
    };
    await (log ? log.step('send the parts', sendRest) : sendRest());

    const join = () =>
      artifactManager.put_file_complete_multipart({
        artifact_id,
        upload_id: uploadId,
        parts: Array.from(etags, ([part_number, etag]) => ({ part_number, etag })).sort(
          (a, b) => a.part_number - b.part_number,
        ),
        _rkwargs: true,
      });

    // What the server holds under this name, so a join whose answer got lost can be recognised.
    // The time matters: retrained weights often have exactly the size of the ones they replace.
    const held = async () => {
      const files = await artifactManager.list_files({ artifact_id, version: 'stage', _rkwargs: true });
      const file = files.find((f) => f.name === file_path);
      return file ? { size: file.size, at: file.last_modified } : null;
    };
    const before = await held().catch(() => undefined);
    try {
      await ask(options, 'join the parts', join);
    } catch (error) {
      if (!isGone(error)) throw error;
      const after = await ask(options, 'see whether the parts were already joined', held);
      if (before === undefined || after?.size !== body.size || after?.at === before?.at) throw error;
      log?.carryOn('the parts had already been joined, only the answer was lost');
    }
  } catch (error) {
    // Everything sent so far stays usable unless the storage or the server says otherwise. A failure
    // of the connection, at whatever step, never costs the parts.
    if (!isGone(error) && !(isFinalAnswer(error) && error instanceof UploadHttpError)) unfinished.set(key, current);
    throw error;
  } finally {
    signal?.removeEventListener('abort', stopAll);
  }
}
