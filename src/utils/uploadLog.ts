/**
 * The console account of one upload, written to be copied out of a browser and sent to us.
 *
 * A contributor whose upload fails can filter the console on `[upload]` and paste what they see. So
 * every line is plain text on its own, repeats the file it is about, and carries its own clock.
 *
 * NOTHING SECRET MAY REACH A LINE. The address a file is sent to carries a signature that lets its
 * holder write to the model, and people will paste these lines into chat. Everything goes through
 * `scrub` here, so no caller has to remember to.
 */
import { redactSecrets } from './failureLog';
import { UploadHttpError, AttemptFailure } from './uploadRetry';
import { SendResult } from './uploadFileToArtifact';

export const UPLOAD_LOG_PREFIX = '[upload]';

/** Text with every URL cut before its query, and tokens and upload ids removed. */
export function scrub(text: string): string {
  return redactSecrets(
    text
      .replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^\s?#"'<>]+)[?#][^\s"'<>]*/gi, '$1')
      .replace(/\b(upload_?id)["']?\s*[=:]\s*["']?[^\s"'&,}]+/gi, '$1=[REDACTED]')
      .replace(/\b(X-Amz-[A-Za-z-]+)=[^\s"'&]+/gi, '$1=[REDACTED]')
      .replace(/\bAuthorization["']?\s*[=:]\s*["']?(?:[A-Za-z]+\s+)?[^\s"',}]+/gi, 'Authorization=[REDACTED]'),
  );
}

/** Where a signed address points: host and path, nothing else. */
export function describeTarget(url: string): string {
  try {
    const { host, pathname } = new URL(url);
    return scrub(host + pathname);
  } catch {
    return 'an unreadable address';
  }
}

/** The last line of an error. A server error arrives as a whole traceback, and its end names it. */
export function describeError(error: unknown): string {
  if (error instanceof UploadHttpError) {
    return error.status === 0 ? 'no status, connection dropped' : `HTTP ${error.status}`;
  }
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  const lines = scrub(text).split('\n').map((l) => l.trim()).filter(Boolean);
  const last = lines[lines.length - 1] || 'no message';
  return (lines.length > 1 ? `${lines[0].slice(0, 60)} ... ${last}` : last).slice(0, 400);
}

/** The same error with its text made safe, for a place that prints or shows errors by itself. */
export function scrubbedError(error: unknown): Error {
  const safe = new Error(scrub(error instanceof Error ? error.message : String(error)));
  safe.name = error instanceof Error ? error.name : 'Error';
  safe.stack = error instanceof Error && error.stack ? scrub(error.stack) : undefined;
  return safe;
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
const network = () => (typeof navigator !== 'undefined' && navigator.onLine === false ? 'OFFLINE' : 'online');

export type Send = (
  url: string,
  body: Blob,
  onProgress?: (percent: number) => void,
  signal?: AbortSignal,
) => Promise<SendResult>;

export type UploadLog = ReturnType<typeof createUploadLog>;

let uploads = 0;

/**
 * The running script file, whose name carries the build's fingerprint. It says which version of the
 * site produced the log, which is the first question about any report.
 */
function buildName(): string {
  const src = Array.from(document.scripts).map((s) => s.src).find((s) => /\/(main\.[^/]+|bundle)\.js/.test(s));
  return src ? scrub(src).split('/').pop()! : 'unknown';
}

/** Start the account of one file. `subject` is what every line is about, usually the file name. */
export function createUploadLog(subject: string, now: () => number = () => Date.now()) {
  uploads += 1;
  const id = uploads;
  const began = now();
  let step = 'start';
  /** The first step that failed. An outer step fails because an inner one did, so the first names it. */
  let failedStep: string | undefined;
  let ended = false;

  const write = (level: 'info' | 'warn' | 'error', message: string) => {
    try {
      // eslint-disable-next-line no-console
      console[level](
        `${UPLOAD_LOG_PREFIX} #${id} ${new Date(now()).toISOString()} +${seconds(now() - began)} ${scrub(subject)}: ${scrub(message)}`,
      );
    } catch {
      /* a log must never break the upload it describes */
    }
  };

  const log = {
    info: (message: string) => write('info', message),
    warn: (message: string) => write('warn', message),

    /** What we would otherwise have to ask: which site version, which browser, which model. */
    environment(facts: string) {
      write('info', `site build ${buildName()} at ${window.location.host} | ${navigator.userAgent} | ${network()}`);
      write('info', facts);
    },

    /** Run one step, logging its start, end and duration. A failure is remembered as THE step. */
    async step<T>(name: string, run: () => Promise<T>, result?: (value: T) => string): Promise<T> {
      const from = now();
      step = name;
      write('info', `${name}: started`);
      try {
        const value = await run();
        write('info', `${name}: done in ${seconds(now() - from)}${result ? `, ${result(value)}` : ''}`);
        step = `after "${name}"`;
        return value;
      } catch (error) {
        write('warn', `${name}: FAILED after ${seconds(now() - from)}, ${describeError(error)}, ${network()}`);
        failedStep = failedStep ?? name;
        throw error;
      }
    },

    /** The step that just failed does not matter to the outcome, so a later failure is not blamed on it. */
    carryOn(message: string) {
      failedStep = undefined;
      write('warn', message);
    },

    /** The one line that says how it ended. Only the first counts, so a late one cannot contradict it. */
    succeeded(message: string) {
      if (ended) return;
      ended = true;
      write('info', `RESULT: SUCCESS in ${seconds(now() - began)}, ${message}`);
    },
    failed(error: unknown) {
      if (ended) return;
      ended = true;
      write('error', `RESULT: FAILED in step "${failedStep ?? step}" after ${seconds(now() - began)}, ${describeError(error)}, ${network()}`);
    },
    notUploaded(reason: string) {
      if (ended) return;
      ended = true;
      write('warn', `RESULT: NOT UPLOADED, ${reason}`);
    },

    /** Say so when the page is hidden, left, or loses its connection while the upload runs. */
    watchPage(): () => void {
      const onVisible = () => write('info', `page is now ${document.visibilityState}`);
      const onLeave = () => write('warn', 'page is being left or reloaded, which stops the upload');
      const onOffline = () => write('warn', 'browser went OFFLINE');
      const onOnline = () => write('info', 'browser is online again');
      document.addEventListener('visibilitychange', onVisible);
      window.addEventListener('pagehide', onLeave);
      window.addEventListener('offline', onOffline);
      window.addEventListener('online', onOnline);
      return () => {
        document.removeEventListener('visibilitychange', onVisible);
        window.removeEventListener('pagehide', onLeave);
        window.removeEventListener('offline', onOffline);
        window.removeEventListener('online', onOnline);
      };
    },

    /** A call that failed and will be made again. */
    waiting(name: string, error: unknown, attempt: number, delayMs: number) {
      write(
        'warn',
        `${name}: attempt ${attempt} failed, ${describeError(error)}, ${network()}, ` +
          (network() === 'OFFLINE' ? 'trying again once the connection is back' : `trying again in ${seconds(delayMs)}`),
      );
    },

    /** Overall progress, one line about every 10%. */
    progress(totalBytes: number): (percent: number) => void {
      let next = 10;
      return (percent) => {
        if (percent < next || percent >= 100) return;
        next = (Math.floor(percent / 10) + 1) * 10;
        write('info', `sent about ${Math.floor(percent)}% of ${totalBytes} bytes`);
      };
    },

    /**
     * Watch the attempts at one request. The retry code knows WHETHER it tries again, the request
     * knows how far it got, and a useful line needs both.
     */
    attempts(name: string, send: Send) {
      let attempt = 0;
      let from = 0;
      // Unset until the browser reports any. Behind a service worker it never does.
      let sent: number | undefined;
      const watched: Send = (url, body, onProgress, signal) => {
        attempt += 1;
        from = now();
        sent = undefined;
        return send(
          url,
          body,
          (percent) => {
            sent = Math.round((body.size * percent) / 100);
            onProgress?.(percent);
          },
          signal,
        ).then((result) => {
          if (attempt > 1) write('info', `${name}: recovered on attempt ${attempt}, in ${seconds(now() - from)}`);
          return result;
        });
      };
      const onFailure = (failure: AttemptFailure) => {
        if (failure.kind === 'aborted') return;
        write(
          'warn',
          `${name}: attempt ${failure.attempt} failed after ${seconds(now() - from)}, ${sent === undefined ? 'an unknown number of' : `about ${sent}`} bytes sent, ` +
            `${describeError(failure.error)}, ${network()}, ` +
            (!failure.willRetry
              ? 'giving up'
              : network() === 'OFFLINE'
                ? 'trying again once the connection is back'
                : `trying again in ${seconds(failure.delayMs)}`),
        );
      };
      return { send: watched, onFailure };
    },
  };
  return log;
}
