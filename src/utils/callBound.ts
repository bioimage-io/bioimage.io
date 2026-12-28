/**
 * A per-call bound for the training-service calls, so a call that never
 * settles becomes a failure the page can report instead of a wait with no end.
 *
 * WHAT WAS MEASURED. On the published page on 2026-12-07 the runs page said
 * "Loading runs..." with "0 runs" for over ten minutes while a run was
 * training. `list_training_sessions` against the same worker in that window
 * took more than 45 s (the probe gave up), then 64 s, then 21 s, and 12 s an
 * hour later. The latency is the trainer's, not the page's.
 *
 * WHY A BOUND IS THE FIX RATHER THAN A FASTER CALL. The page had exactly one
 * unbounded `await` and no way out of it but a reload: a promise that neither
 * resolves nor rejects reaches no `then` and no `catch`, so the loading flag
 * stays set, no retry is ever queued, and no error is shown, because none was
 * raised. Nothing downstream can distinguish that from a call still working.
 * Bounding it converts the one state the page cannot describe into the one it
 * already handles.
 *
 * WHERE THE NUMBER COMES FROM, and why it is not smaller. The largest
 * observed SUCCESS was 64 s. A bound under that would cancel calls that were
 * about to answer, turning a slow page into a broken one. Worth stating
 * because the obvious reading of the numbers above is the wrong one: 21 s
 * looks like the normal case and 64 s like the outlier, so a bound anywhere
 * near 20 s is tempting and would reject a call that answers. 90 s is the
 * smallest round number comfortably above it, and it is a bound on ONE call,
 * not on the page: the poller retries, so the user is told the service is slow
 * after 90 s rather than after the ten minutes measured above.
 *
 * This is deliberately NOT a cancellation. hypha-rpc gives no way to abandon a
 * call in flight, so the underlying request may still be running, and may
 * still answer, after the bound expires. All that is dropped is this caller's
 * interest in the answer, which is why the late reply is ignored rather than
 * delivered: delivering it would overwrite a newer poll's result with an older
 * list.
 */

/**
 * The bound for reading the list of runs, on the runs page and in the picker of
 * the training page. One constant, so the two cannot drift apart.
 */
export const TRAINING_CALL_TIMEOUT_MS = 90000;

/** Raised when a call does not answer within its bound. */
export class CallTimeoutError extends Error {
  readonly timeoutMs: number;

  constructor(timeoutMs: number) {
    super(`the training service did not answer within ${timeoutMs} ms`);
    // Set explicitly. Subclassing Error through the TypeScript downlevel
    // helpers loses the prototype, so `name` is the field a caller can rely on
    // and `instanceof` is the one it cannot.
    this.name = 'CallTimeoutError';
    this.timeoutMs = timeoutMs;
  }
}

/**
 * Whether a caught value is this module's timeout.
 *
 * Checks the name as well as the prototype ON PURPOSE. `instanceof` is false
 * across two copies of this module, which is a real possibility once the
 * bundle is split, and the consequence would be silent: the page would report
 * an unreachable service rather than a slow one, which is a different sentence
 * and the wrong one.
 */
export function isCallTimeout(error: unknown): boolean {
  if (error instanceof CallTimeoutError) return true;
  return (
    typeof error === 'object' &&
    error !== null &&
    (error as { name?: unknown }).name === 'CallTimeoutError'
  );
}

export interface BoundTimers {
  schedule: (fn: () => void, delayMs: number) => any;
  cancel: (handle: any) => void;
}

const browserTimers: BoundTimers = {
  schedule: (fn, delayMs) => window.setTimeout(fn, delayMs),
  cancel: (handle) => window.clearTimeout(handle),
};

/**
 * Run `call`, rejecting with a `CallTimeoutError` if it has not settled within
 * `timeoutMs`.
 *
 * The timers are injected so a caller that already owns a clock (the poller)
 * hands its own in and a test can drive the bound with a fake one. A
 * non-positive or absent bound runs the call unwrapped, which keeps "no bound"
 * expressible rather than making it mean "some default".
 */
export function withCallBound<T>(
  call: () => Promise<T>,
  timeoutMs: number,
  timers: BoundTimers = browserTimers,
): Promise<T> {
  if (!timeoutMs || timeoutMs <= 0) return call();
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const handle = timers.schedule(() => {
      if (settled) return;
      settled = true;
      reject(new CallTimeoutError(timeoutMs));
    }, timeoutMs);

    call().then(
      (value) => {
        // The guard is the whole point: a call that answers AFTER the bound
        // has fired must not resolve a promise already rejected, and must not
        // hand a stale list to a caller that has moved on.
        if (settled) return;
        settled = true;
        timers.cancel(handle);
        resolve(value);
      },
      (error) => {
        if (settled) return;
        settled = true;
        timers.cancel(handle);
        reject(error);
      },
    );
  });
}
