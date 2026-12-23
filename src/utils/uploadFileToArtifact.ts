/**
 * Sending one file into a Hypha artifact, with the retrying and the checking wired together.
 *
 * WHAT WAS THERE BEFORE, and why this replaces rather than wraps it. The page asked `put_file` for
 * a presigned URL and then sent the whole body in a single request, with no retry anywhere. Two
 * defects in that request are fixed here rather than carried forward:
 *
 *   handlers assigned twice   `xhr.onload` and `xhr.onerror` were set once outside the Promise,
 *                             where they THREW from inside a callback that nothing could catch,
 *                             and then overwritten by the pair inside it. The first pair was dead
 *                             code that read like error handling.
 *   send before the handlers  `xhr.send(file)` ran before the Promise that attached the surviving
 *                             handlers. It worked only because XHR events are asynchronous, which
 *                             is a property of the event loop and not a decision anyone made.
 *
 * WHAT IS DELIBERATELY NOT HERE: multipart. The parts planner exists next door and is not called
 * from this path, because Hypha's presigned single PUT is what the server offers a page today and
 * the ETag the completion step needs is not exposed to a browser. Retries and verification are
 * useful on the single-part path on their own, and that is what this delivers. The planner stays
 * where it is for the day the server side can take it.
 *
 * THE BODY IS STREAMED FROM DISK. `xhr.send(file)` with a `File` does not read it into memory
 * first, which is why a 1 GB upload does not cost 1 GB of tab memory. Keep passing the `File`,
 * not an ArrayBuffer of it.
 */
import {
  UploadHttpError,
  withUploadRetry,
  AttemptFailure,
  UploadRetryOptions,
} from './uploadRetry';

/** The slice of the artifact manager this needs, so a test can supply two functions. */
export interface ArtifactPutter {
  put_file: (config: Record<string, unknown>) => Promise<string>;
}

export interface UploadOneFileOptions {
  artifactManager: ArtifactPutter;
  /** Exactly the object the caller would have passed `put_file`, minus nothing. */
  putConfig: Record<string, unknown>;
  /** A `File` streams from disk; a `Blob` is already in memory. Either is accepted. */
  body: Blob;
  /** 0 to 100, called as the request progresses. */
  onProgress?: (percent: number) => void;
  /** Told about every failed attempt, retried or not. */
  onFailure?: (failure: AttemptFailure) => void;
  signal?: AbortSignal;
  /** Passed through to `withUploadRetry`; the defaults there are the intended ones. */
  retry?: Omit<UploadRetryOptions, 'signal' | 'onRefresh' | 'onFailure'>;
  /** Injected in tests. Defaults to the XHR implementation below. */
  send?: (url: string, body: Blob, onProgress?: (percent: number) => void, signal?: AbortSignal) => Promise<SendResult>;
}

/**
 * What a completed request tells the caller.
 *
 * `etag` is the server's checksum of what it stored, and for a single PUT it is the MD5 of the
 * body. It is OPTIONAL because a browser can only read it when the deployment exposes the header,
 * which it does not today. `verifyUploadChecksum` turns a present one into a real corruption check
 * and an absent one into an explicit "not checked", so this being undefined never reads as a pass.
 */
export interface SendResult {
  etag?: string;
}

/**
 * PUT a body to a presigned URL, reporting progress, and fail in a way the classifier understands.
 *
 * A non-2xx becomes an `UploadHttpError` carrying the status, which is what lets a 403 be treated
 * as an expired URL and a 500 as worth another try. A bare `Error` would be classified as
 * retryable whatever the server said.
 */
export function putBlobWithProgress(
  url: string,
  body: Blob,
  onProgress?: (percent: number) => void,
  signal?: AbortSignal,
): Promise<SendResult> {
  return new Promise<SendResult>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('upload cancelled', 'AbortError'));
      return;
    }

    const xhr = new XMLHttpRequest();
    const onAbort = () => xhr.abort();

    const cleanup = () => signal?.removeEventListener('abort', onAbort);

    xhr.open('PUT', url, true);
    // Empty on purpose: S3 signs the request without a content type, and sending one makes the
    // signature mismatch.
    xhr.setRequestHeader('Content-Type', '');

    if (onProgress) {
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          onProgress((event.loaded / event.total) * 100);
        }
      };
    }

    xhr.onload = () => {
      cleanup();
      if (xhr.status >= 200 && xhr.status < 300) {
        // Null whenever the deployment does not expose the header, which is every upload today.
        // Passed on as undefined rather than as an empty string, so "not readable" and "readable
        // but empty" cannot be confused downstream.
        const etag = xhr.getResponseHeader('ETag');
        resolve(etag ? { etag } : {});
        return;
      }
      // `Retry-After` is seconds or an HTTP date. Only the seconds form is honoured; a date would
      // need a clock comparison, and a server that sends one here has not been observed.
      const header = xhr.getResponseHeader('Retry-After');
      const seconds = header !== null ? Number(header) : NaN;
      const retryAfterMs = Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : undefined;
      reject(new UploadHttpError(xhr.status, undefined, retryAfterMs));
    };

    // Status 0 is how a browser reports a dropped connection, a DNS failure and a CORS rejection
    // alike, and the classifier treats it as transient.
    xhr.onerror = () => { cleanup(); reject(new UploadHttpError(0, 'network error during upload')); };
    xhr.ontimeout = () => { cleanup(); reject(new UploadHttpError(0, 'upload timed out')); };
    xhr.onabort = () => { cleanup(); reject(new DOMException('upload cancelled', 'AbortError')); };

    signal?.addEventListener('abort', onAbort, { once: true });

    // Last, so every handler is attached before anything can fire.
    xhr.send(body);
  });
}

/**
 * Upload one file, obtaining a fresh presigned URL whenever the old one is refused.
 *
 * The URL is signed per attempt rather than once, because the failure this exists to survive is a
 * long upload outliving its own signature. `onRefresh` runs inside the attempt budget, so a
 * `put_file` that keeps failing cannot retry for ever inside one attempt.
 */
export async function uploadOneFile(options: UploadOneFileOptions): Promise<SendResult> {
  const {
    artifactManager,
    putConfig,
    body,
    onProgress,
    onFailure,
    signal,
    retry,
    send = putBlobWithProgress,
  } = options;

  let url = await artifactManager.put_file(putConfig);

  return withUploadRetry(
    async () => {
      // The result of the attempt that SUCCEEDED, so a retried upload reports the checksum of the
      // body that actually landed rather than one from an attempt that failed.
      return send(url, body, onProgress, signal);
    },
    {
      ...retry,
      signal,
      onFailure,
      onRefresh: async () => {
        url = await artifactManager.put_file(putConfig);
      },
    },
  );
}

/**
 * Why the attempt failed, in the contributor's words, WITHOUT inventing a cause.
 *
 * This used to say "the connection dropped" for every failure that was not an expired link. A
 * server answering 503 is not a dropped connection, and telling someone their network faltered
 * when the service was busy sends them to debug the wrong thing. Status 0 is the one case the
 * browser really does mean a dropped connection by.
 */
function describeCause(error: unknown): string {
  if (!(error instanceof UploadHttpError)) return 'the reason is not known';
  if (error.status === 0) return 'the connection dropped';
  return `the server answered ${error.status}`;
}

/** What a failed attempt should say to the contributor watching the progress line. */
export function describeAttemptFailure(fileName: string, failure: AttemptFailure): string {
  if (!failure.willRetry) {
    return `Upload of ${fileName} failed.`;
  }
  const seconds = Math.max(1, Math.round(failure.delayMs / 1000));
  const why = failure.kind === 'refresh' ? 'the upload link expired' : describeCause(failure.error);
  return `Upload of ${fileName} hit a problem (${why}). Retrying in ${seconds}s, attempt ${failure.attempt + 1}.`;
}
