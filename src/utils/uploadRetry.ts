/**
 * Retrying an upload request, and knowing when not to.
 *
 * WHY NOT ONE OF THE TWO RETRY HELPERS ALREADY HERE. `brokerApi.ts`'s `withRetry` and
 * `datasetApi.ts`'s `withStageRetry` both do three attempts with a FIXED one second gap, and the
 * first retries on any error at all. For a broker RPC that is the right shape. For a 1 GB upload
 * split into parts it is not, in three ways that each make a failure worse rather than better:
 *
 *   a fixed gap          a part failing because S3 is shedding load is retried while S3 is still
 *                        shedding load, three times in three seconds, and then given up on. The
 *                        gap has to grow, and several parts failing together must not all come
 *                        back at the same instant, which is what the jitter is for.
 *   retry on any error   a 403 is an EXPIRED presigned URL, and no number of retries will fix it
 *                        without signing a new one. A 400 or a 404 will never succeed. Retrying
 *                        them spends the budget that the genuinely transient failure needed.
 *   no cancellation      a user who pressed Cancel during a 30 second backoff waits 30 seconds,
 *                        and an aborted request looks like a transient failure and is RETRIED.
 *
 * So failures are classified before anything is retried, the delay grows and is jittered, and the
 * wait itself is interruptible.
 *
 * EVERYTHING NONDETERMINISTIC IS INJECTABLE, because a retry path that can only be tested with
 * real clocks and real randomness does not get tested. `random` and `sleep` are parameters.
 */

/** What an upload request can fail as, and what should be done about it. */
export type FailureKind =
  /** Transient. Wait and send the same request again. */
  | 'retryable'
  /** The URL or credential has expired. A new one must be obtained first. */
  | 'refresh'
  /** It will never succeed. Stop. */
  | 'fatal'
  /** The caller cancelled. Stop, and do not report it as a failure. */
  | 'aborted';

/** An HTTP response that was not a success, carried so it can be classified. */
export class UploadHttpError extends Error {
  readonly status: number;

  /** From a `Retry-After` header, when the server said how long to wait. */
  readonly retryAfterMs?: number;

  constructor(status: number, message?: string, retryAfterMs?: number) {
    super(message || `upload request failed with status ${status}`);
    this.name = 'UploadHttpError';
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

/**
 * What a status means for an upload part.
 *
 * The statuses are S3's, reached through a presigned URL, so the list is short and specific rather
 * than a general "5xx is retryable" rule:
 *
 *   403  The presigned URL expired. S3 uses 403 both for that and for a genuinely forbidden
 *        request, and the two cannot be told apart from the status, so it is treated as expired:
 *        a new URL is signed and the request sent again. A real permission failure then fails
 *        again and runs out of the same attempt budget, so this terminates either way.
 *   404  NoSuchUpload. The multipart upload is gone, usually aborted or already completed. No
 *        part can be sent into it, so retrying a part is pointless.
 *   0    No response at all, which is how a browser reports a dropped connection, a DNS failure
 *        and a CORS rejection alike. Transient often enough to be worth one more try.
 */
export function classifyHttpStatus(status: number): FailureKind {
  if (status >= 200 && status < 300) {
    throw new Error(`status ${status} is a success, not a failure to classify`);
  }
  if (status === 403) return 'refresh';
  if (status === 0 || status === 408 || status === 429) return 'retryable';
  if (status >= 500) return 'retryable';
  return 'fatal';
}

/** Whether an error is the browser reporting that an abort signal fired. */
function isAbortError(error: unknown): boolean {
  if (typeof DOMException !== 'undefined' && error instanceof DOMException) {
    return error.name === 'AbortError';
  }
  return Boolean(error) && (error as { name?: string }).name === 'AbortError';
}

/**
 * What to do about an error from an upload request.
 *
 * An unrecognised error is treated as RETRYABLE. That is the deliberate direction to be wrong in:
 * a browser reports a dropped connection as a bare `TypeError: Failed to fetch` with nothing on it
 * to match, and that is the single most common real failure in a long upload. Calling it fatal
 * would abandon an upload that one more request would have finished.
 */
export function classifyUploadError(error: unknown): FailureKind {
  if (isAbortError(error)) return 'aborted';
  if (error instanceof UploadHttpError) return classifyHttpStatus(error.status);
  return 'retryable';
}

export interface BackoffPolicy {
  baseDelayMs: number;
  maxDelayMs: number;
}

export const DEFAULT_BACKOFF: BackoffPolicy = { baseDelayMs: 500, maxDelayMs: 20000 };

/**
 * How long to wait before attempt number `attempt + 1`, given that `attempt` just failed.
 *
 * Exponential with EQUAL JITTER: half the computed delay, plus a random amount up to the other
 * half. Full jitter (anywhere from zero to the delay) spreads a thundering herd slightly better
 * but lets a retry come back almost immediately, which defeats the point of backing off at all
 * when the server is overloaded. Half of the growth is kept as a floor.
 *
 * `attempt` is 1-based, so the wait after the first failure is around `baseDelayMs`.
 */
export function backoffDelay(
  attempt: number,
  policy: BackoffPolicy = DEFAULT_BACKOFF,
  random: () => number = Math.random,
): number {
  if (attempt < 1) throw new Error(`attempt must be 1 or more, got ${attempt}`);
  // Capped BEFORE the jitter. Exponentiating an unbounded attempt number first overflows to
  // Infinity, and Infinity / 2 is still Infinity, so a cap applied afterwards would not hold.
  const uncapped = policy.baseDelayMs * 2 ** (attempt - 1);
  const capped = Math.min(uncapped, policy.maxDelayMs);
  return Math.round(capped / 2 + random() * (capped / 2));
}

/** A wait that a cancellation can cut short, rather than one the caller must sit through. */
export function interruptibleSleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(finish, ms);
    function finish() {
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    }
    signal?.addEventListener('abort', finish, { once: true });
  });
}

export interface AttemptFailure {
  /** 1-based number of the attempt that failed. */
  attempt: number;
  kind: FailureKind;
  error: unknown;
  willRetry: boolean;
  /** How long will be waited before the next attempt. 0 when there is not going to be one. */
  delayMs: number;
}

export interface UploadRetryOptions {
  /** Total attempts, including the first. 1 means no retrying. */
  maxAttempts?: number;
  backoff?: BackoffPolicy;
  signal?: AbortSignal;
  /**
   * Obtain a fresh URL or credential. Called before retrying a `refresh` failure, and awaited.
   * Without one, an expired URL is fatal: sending the same dead URL again cannot work.
   */
  onRefresh?: (attempt: number) => Promise<void> | void;
  /** Told about every failure, whether or not it leads to a retry. For progress and logging. */
  onFailure?: (failure: AttemptFailure) => void;
  random?: () => number;
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

/** Raised when the caller's abort signal fired, so a cancellation is not reported as an error. */
export class UploadAbortedError extends Error {
  constructor() {
    super('upload cancelled');
    this.name = 'UploadAbortedError';
  }
}

/**
 * Run `send` until it succeeds, until it fails in a way that cannot succeed, or until the attempts
 * run out. The last error is rethrown, so the caller sees why rather than a wrapper.
 *
 * `send` is given the 1-based attempt number: a caller that needs a per-attempt URL reads it from
 * wherever `onRefresh` put it, which is why the refresh runs BEFORE the next attempt rather than
 * after the failure that prompted it.
 */
export async function withUploadRetry<T>(
  send: (attempt: number) => Promise<T>,
  options: UploadRetryOptions = {},
): Promise<T> {
  const {
    maxAttempts = 4,
    backoff = DEFAULT_BACKOFF,
    signal,
    onRefresh,
    onFailure,
    random = Math.random,
    sleep = interruptibleSleep,
  } = options;

  if (maxAttempts < 1) throw new Error(`maxAttempts must be 1 or more, got ${maxAttempts}`);
  if (signal?.aborted) throw new UploadAbortedError();

  let lastError: unknown;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      return await send(attempt);
    } catch (error) {
      lastError = error;
      const kind = classifyUploadError(error);

      // Checked before the kind is acted on: a request cut off by the abort can surface as any
      // kind at all, and retrying after a cancellation is the bug this guards.
      if (kind === 'aborted' || signal?.aborted) {
        onFailure?.({ attempt, kind: 'aborted', error, willRetry: false, delayMs: 0 });
        throw new UploadAbortedError();
      }

      // An expired URL with no way to replace it is fatal however many attempts are left.
      const canRefresh = kind !== 'refresh' || Boolean(onRefresh);
      const willRetry = kind !== 'fatal' && canRefresh && attempt < maxAttempts;

      // `Retry-After` wins over the computed backoff. A server that said how long to wait knows
      // better than the exponent does.
      const serverDelay = error instanceof UploadHttpError ? error.retryAfterMs : undefined;
      const delayMs = willRetry
        ? (serverDelay ?? backoffDelay(attempt, backoff, random))
        : 0;

      onFailure?.({ attempt, kind, error, willRetry, delayMs });
      if (!willRetry) throw error;

      await sleep(delayMs, signal);
      if (signal?.aborted) throw new UploadAbortedError();

      if (kind === 'refresh') {
        // Deliberately not wrapped in its own retry: it runs inside this loop's budget, so a
        // refresh that keeps failing does not retry for ever inside one attempt.
        await onRefresh!(attempt + 1);
      }
    }
  }

  throw lastError;
}
