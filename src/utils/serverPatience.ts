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
  if (error instanceof LastTryError) return true;
  if (error instanceof UploadHttpError) return error.status >= 400 && error.status < 500 && error.status !== 408 && error.status !== 429;
  const text = error instanceof Error ? error.message : String(error);
  return /\b(Permission|Value|Key|Type|Assertion|FileNotFound|NotImplemented)Error\b/.test(text);
}

export interface KeepTryingOptions {
  /** How often to ask, and how long to wait in between. */
  patience?: Pick<typeof PATIENCE, 'maxAttempts' | 'backoff'>;
  signal?: AbortSignal;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
  /** Told before every wait. */
  onWait?: (error: unknown, attempt: number, delayMs: number) => void;
}

/** Make a call to the server, asking again until it answers or patience runs out. */
export async function keepTrying<T>(call: () => Promise<T>, options: KeepTryingOptions = {}): Promise<T> {
  const { signal, sleep = waitForConnection, onWait, patience = PATIENCE } = options;
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await call();
    } catch (error) {
      if (signal?.aborted || isFinalAnswer(error) || attempt >= patience.maxAttempts) throw error;
      const delay = backoffDelay(attempt, patience.backoff, PATIENCE.random);
      onWait?.(error, attempt, delay);
      await sleep(delay, signal);
    }
  }
}

/**
 * For saving a text, which somebody waits for with the Save button off. A call that is lost never
 * answers, and the connection itself waits five minutes for it. Here it is made again after 20
 * seconds, at most twice. A save makes several calls, so all of them together have a limit too.
 */
export const SAVE_PATIENCE = {
  maxAttempts: 3,
  backoff: { baseDelayMs: 3000, maxDelayMs: 6000 },
  answerWithinMs: 20000,
  /** When the last try of any call begins, counted from the start of the save. */
  lastTryWithinMs: 60000,
};

export class NoAnswerError extends Error {
  constructor() {
    super('The server did not answer in time');
    this.name = 'NoAnswerError';
  }
}

/** Around the failure of a call that is not to be made again. */
class LastTryError extends Error {
  constructor(readonly reason: unknown) {
    super('no more tries');
  }
}

/** Make a call, and stop waiting for it after `ms`. The signal tells the call that nobody waits. */
export async function answerWithin<T>(ms: number, call: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const nobodyWaits = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new NoAnswerError());
      nobodyWaits.abort();
    }, ms);
  });
  try {
    return await Promise.race([call(nobodyWaits.signal), late]);
  } finally {
    clearTimeout(timer);
  }
}

export type AskForSave = <T>(
  /** Has to be something that may be done twice. It must not write any more once the signal is aborted. */
  call: (signal: AbortSignal) => Promise<T>,
  ms?: number,
) => Promise<T>;

/** The way one save makes its calls. `extraMs` is what it may take longer, for a long text. */
export function patienceOfASave(
  extraMs = 0,
  { sleep = interruptibleSleep, now = Date.now }: { sleep?: typeof interruptibleSleep; now?: () => number } = {},
): AskForSave {
  const noTryAfter = now() + SAVE_PATIENCE.lastTryWithinMs + extraMs;
  return (call, ms = SAVE_PATIENCE.answerWithinMs) => keepTrying(async () => {
    try {
      return await answerWithin(ms, call);
    } catch (error) {
      if (now() >= noTryAfter) throw new LastTryError(error);
      throw error;
    }
  }, { patience: SAVE_PATIENCE, sleep }).catch((error) => {
    throw error instanceof LastTryError ? error.reason : error;
  });
}

/** Did it fail because nothing came back, and not because of what came back? */
export function gotNoAnswer(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return error instanceof NoAnswerError
    || /connection is closed|time(d)? ?out|failed to fetch|networkerror|load failed/i.test(text);
}
