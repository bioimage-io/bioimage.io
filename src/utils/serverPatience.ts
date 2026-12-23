/**
 * How long an upload keeps trying when the connection or the server lets it down.
 *
 * One rule for every request an upload makes, not only for the file itself. An upload takes minutes,
 * and the short calls around it (asking for addresses, joining the parts, recording the checksum)
 * can meet a dropped connection just as well. Losing the last of those must not cost the upload.
 */
import { backoffDelay, interruptibleSleep, UploadHttpError } from './uploadRetry';

/** The waits add up to 170 seconds, so an outage of two minutes costs nothing but time. */
export const PATIENCE = {
  maxAttempts: 12,
  backoff: { baseDelayMs: 2000, maxDelayMs: 20000 },
  // The full wait every time. Shortened at random it could add up to seconds.
  random: () => 1,
};

/** Longest wait for a browser that says it is offline, before trying anyway in case it is wrong. */
const MAX_OFFLINE_WAIT_MS = 30 * 60 * 1000;

/** Wait as asked, then for as long as the browser knows it has no connection. */
export async function waitForConnection(
  ms: number,
  signal?: AbortSignal,
  sleep: typeof interruptibleSleep = interruptibleSleep,
): Promise<void> {
  await sleep(ms, signal);
  for (let waited = 0; navigator.onLine === false && !signal?.aborted && waited < MAX_OFFLINE_WAIT_MS; waited += 1000) {
    await sleep(1000, signal);
  }
}

/**
 * Did the server give an answer that asking again cannot change?
 *
 * A refusal arrives as a Python traceback whose last line names the exception. A lost connection has
 * no such line, and trouble between the server and its storage names something else. Both of those
 * are worth asking again.
 */
export function isFinalAnswer(error: unknown): boolean {
  if (error instanceof UploadHttpError) return error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429;
  const text = error instanceof Error ? error.message : String(error);
  return /\b(Permission|Value|Key|Type|Assertion|FileNotFound|NotImplemented)Error\b/.test(text);
}

export interface KeepTryingOptions {
  signal?: AbortSignal;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Told before every wait. */
  onWait?: (error: unknown, attempt: number, delayMs: number) => void;
}

/** Make a call to the server, asking again until it answers or patience runs out. */
export async function keepTrying<T>(call: () => Promise<T>, options: KeepTryingOptions = {}): Promise<T> {
  const { signal, sleep = waitForConnection, onWait } = options;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await call();
    } catch (error) {
      if (signal?.aborted || isFinalAnswer(error) || attempt >= PATIENCE.maxAttempts) throw error;
      const delay = backoffDelay(attempt, PATIENCE.backoff, PATIENCE.random);
      onWait?.(error, attempt, delay);
      await sleep(delay, signal);
    }
  }
}
