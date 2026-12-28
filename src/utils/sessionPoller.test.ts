import { createSessionPoller } from './sessionPoller';
import { isCallTimeout } from './callBound';

// The defect these exist for: the old loop rescheduled itself only on the
// success path, so one throwing call ended polling permanently and the card
// froze on its last value. That is measured by reading the old code, and it is
// what every case below exercises.
//
// The 2026-11-11 incident that prompted it (60 samples reading PREPARING for a
// session the backend had recorded COMPLETED 43 seconds in) is a separate
// claim, and pinning it on this defect is INFERRED, not measured: nothing
// recorded whether those samples read the page or the service. The header of
// sessionPoller.ts carries the arithmetic. A green run here does not retire
// that question.
//
// So the central test is "throws once, then succeeds, and the loop recovers
// on its own". Everything else guards the edges of that.
//
// The split is measured, not asserted. Replacing the retry branch in
// sessionPoller.ts with the pre-fix `stop()` turns exactly the four cases in
// "the poll loop survives a failure" red and leaves the five in "the poll loop
// stops when it should" green: 4 failed, 5 passed, 9 total. Re-run that
// negative control before trusting a green suite here, because every case
// below passes against a poller that never retries at all if the four retry
// cases are removed.

type Result = { running: boolean; tag?: string };

const flush = async () => {
  // Let the promise queue drain between timer advances: the poll body is
  // async, so a bare jest.advanceTimersByTime leaves its continuation pending.
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

function harness(fetchImpl: () => Promise<Result>, opts: Partial<Parameters<typeof createSessionPoller>[0]> = {}) {
  const results: Result[] = [];
  const errors: Array<{ consecutiveFailures: number; willRetry: boolean }> = [];
  const poller = createSessionPoller<Result>({
    fetchSessions: fetchImpl,
    hasRunning: (r) => r.running,
    onResult: (r) => results.push(r),
    onError: (_e, info) => errors.push(info),
    schedule: (fn, ms) => setTimeout(fn, ms),
    cancel: (h) => clearTimeout(h),
    ...(opts as any),
  });
  return { poller, results, errors };
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

describe('the poll loop survives a failure', () => {
  it('retries after a throwing poll and catches up once the call succeeds', async () => {
    let calls = 0;
    const { poller, results, errors } = harness(async () => {
      calls += 1;
      if (calls === 2) throw new Error('WebSocket opening handshake timed out');
      return { running: true, tag: `call-${calls}` };
    });

    poller.start();
    await flush();
    expect(calls).toBe(1);
    expect(results).toHaveLength(1);

    jest.advanceTimersByTime(5000);
    await flush();
    expect(calls).toBe(2);
    expect(errors).toEqual([{ consecutiveFailures: 1, willRetry: true }]);
    // THE regression: the loop must still be alive after the throw.
    expect(poller.isRunning()).toBe(true);

    jest.advanceTimersByTime(5000);
    await flush();
    expect(calls).toBe(3);
    expect(results.map((r) => r.tag)).toEqual(['call-1', 'call-3']);
    expect(poller.isRunning()).toBe(true);
  });

  it('backs off on consecutive failures instead of hammering a dead worker', async () => {
    const { poller, errors } = harness(async () => {
      throw new Error('down');
    });

    poller.start();
    await flush();
    expect(errors).toHaveLength(1);

    // First retry at 5s, second at 10s, third at 20s.
    jest.advanceTimersByTime(4999);
    await flush();
    expect(errors).toHaveLength(1);
    jest.advanceTimersByTime(1);
    await flush();
    expect(errors).toHaveLength(2);

    jest.advanceTimersByTime(9999);
    await flush();
    expect(errors).toHaveLength(2);
    jest.advanceTimersByTime(1);
    await flush();
    expect(errors).toHaveLength(3);
  });

  it('gives up after a bounded number of failures, and says it is giving up', async () => {
    const { poller, errors } = harness(
      async () => {
        throw new Error('down');
      },
      { maxConsecutiveFailures: 3 } as any,
    );

    poller.start();
    await flush();
    for (let i = 0; i < 6; i++) {
      jest.advanceTimersByTime(60000);
      await flush();
    }

    expect(errors).toHaveLength(3);
    expect(errors.map((e) => e.willRetry)).toEqual([true, true, false]);
    // The last call is the only one that tells the user tracking has stopped,
    // which is what stops a dead page looking like a live one.
    expect(poller.isRunning()).toBe(false);
  });

  it('resets the failure count after a success, so a flaky link never exhausts the budget', async () => {
    let calls = 0;
    const { poller, errors } = harness(
      async () => {
        calls += 1;
        if (calls % 2 === 0) throw new Error('flaky');
        return { running: true };
      },
      { maxConsecutiveFailures: 2 } as any,
    );

    poller.start();
    await flush();
    for (let i = 0; i < 8; i++) {
      jest.advanceTimersByTime(60000);
      await flush();
    }

    // Every failure is the first in its streak, so none is ever the giving-up one.
    expect(errors.every((e) => e.consecutiveFailures === 1 && e.willRetry)).toBe(true);
    expect(poller.isRunning()).toBe(true);
  });
});

describe('one poll is bounded in time', () => {
  // THE MEASURED DEFECT these exist for, which is a different one from the
  // retry cases above. On the published page on 2026-12-07 the runs page said
  // "Loading runs..." with "0 runs" for over ten minutes while a run was
  // training. `retryBaseMs` and `retryMaxMs` govern the delay AFTER a
  // rejection, so they cannot help: a promise that neither resolves nor
  // rejects reaches neither `onResult` nor `onError`, nothing is queued, and
  // no error is raised to show. The page had one unbounded wait and no way
  // out of it but a reload.
  //
  // Negative control, measured rather than asserted: passing
  // `callTimeoutMs: 0` (which is the pre-fix loop, an unwrapped `await`) turns
  // the first three cases below red and leaves the rest of the file green.
  // Re-run that before trusting a green suite here.

  it('treats a call that NEVER settles as a failure once the bound expires', async () => {
    let calls = 0;
    const { poller, results, errors } = harness(() => {
      calls += 1;
      // Never resolves, never rejects. The exact shape of the measured hang.
      return new Promise<Result>(() => {});
    });

    poller.start();
    await flush();
    expect(calls).toBe(1);

    // Nothing at all before the bound: the page is still legitimately waiting.
    jest.advanceTimersByTime(89999);
    await flush();
    expect(errors).toHaveLength(0);
    expect(results).toHaveLength(0);

    jest.advanceTimersByTime(1);
    await flush();
    expect(errors).toEqual([{ consecutiveFailures: 1, willRetry: true }]);
    // And the loop is still alive, which is what turns a dead page into a slow
    // one rather than into a page that has quietly stopped.
    expect(poller.isRunning()).toBe(true);
  });

  it('retries after a bounded-out call, so one hang does not end polling', async () => {
    let calls = 0;
    const { poller, errors } = harness(() => {
      calls += 1;
      return calls === 1 ? new Promise<Result>(() => {}) : Promise.resolve({ running: true });
    });

    poller.start();
    await flush();
    jest.advanceTimersByTime(90000);
    await flush();
    expect(errors).toHaveLength(1);
    expect(calls).toBe(1);

    // The ordinary retry delay, which the expiry now flows through.
    jest.advanceTimersByTime(5000);
    await flush();
    expect(calls).toBe(2);
    expect(poller.isRunning()).toBe(true);
  });

  it('reports the expiry as a timeout, so the page can say slow and not unreachable', async () => {
    const seen: unknown[] = [];
    const poller = createSessionPoller<Result>({
      fetchSessions: () => new Promise<Result>(() => {}),
      hasRunning: (r) => r.running,
      onResult: () => {},
      onError: (e) => seen.push(e),
      schedule: (fn, ms) => setTimeout(fn, ms),
      cancel: (h) => clearTimeout(h),
    });

    poller.start();
    await flush();
    jest.advanceTimersByTime(90000);
    await flush();

    expect(seen).toHaveLength(1);
    // The NAME is the contract the view's wording hangs off. An unreachable
    // service and a slow one are different sentences, and the page picks
    // between them on this.
    expect((seen[0] as Error).name).toBe('CallTimeoutError');
    expect(isCallTimeout(seen[0])).toBe(true);
    poller.stop();
  });

  it('does NOT cancel a call that answers inside the bound, at the slowest success measured', async () => {
    // 64 s is the slowest SUCCESS measured against the worker on 2026-12-07.
    // A bound below it would cancel calls that were about to answer, which
    // would turn a slow page into a broken one. This case is what makes a
    // too-eager bound fail rather than look like an improvement.
    const { poller, results, errors } = harness(
      () =>
        new Promise<Result>((resolve) => {
          setTimeout(() => resolve({ running: true, tag: 'slow-but-fine' }), 64000);
        }),
    );

    poller.start();
    await flush();

    jest.advanceTimersByTime(63999);
    await flush();
    expect(results).toHaveLength(0);
    expect(errors).toHaveLength(0);

    jest.advanceTimersByTime(1);
    await flush();
    expect(errors).toHaveLength(0);
    expect(results.map((r) => r.tag)).toEqual(['slow-but-fine']);
  });

  it('ignores an answer that arrives AFTER its bound fired, so a stale list cannot land', async () => {
    // The risk the bound introduces, and the reason it is not a cancellation:
    // hypha-rpc cannot abandon a call, so the first call may still answer
    // later. If that answer were delivered it would overwrite whatever a newer
    // poll had already put on the page, with an older list.
    let resolveFirst: (r: Result) => void = () => {};
    let calls = 0;
    const { poller, results, errors } = harness(() => {
      calls += 1;
      if (calls === 1) {
        return new Promise<Result>((resolve) => {
          resolveFirst = resolve;
        });
      }
      return Promise.resolve({ running: true, tag: `call-${calls}` });
    });

    poller.start();
    await flush();
    jest.advanceTimersByTime(90000);
    await flush();
    expect(errors).toHaveLength(1);

    jest.advanceTimersByTime(5000);
    await flush();
    expect(results.map((r) => r.tag)).toEqual(['call-2']);

    // The abandoned call finally answers. It must change nothing.
    resolveFirst({ running: true, tag: 'the-late-one' });
    await flush();
    expect(results.map((r) => r.tag)).toEqual(['call-2']);
  });

  it('runs unbounded when the bound is 0, which is the pre-fix loop and the negative control', async () => {
    // Kept so the control the header names is executable rather than a claim,
    // and so "the bound is off" stays expressible instead of silently meaning
    // "the default".
    const { poller, results, errors } = harness(() => new Promise<Result>(() => {}), {
      callTimeoutMs: 0,
    } as any);

    poller.start();
    await flush();
    jest.advanceTimersByTime(600000);
    await flush();

    expect(errors).toHaveLength(0);
    expect(results).toHaveLength(0);
    poller.stop();
  });
});

describe('the poll loop stops when it should', () => {
  it('stops once nothing is running any more', async () => {
    const { poller, results } = harness(async () => ({ running: false }));
    poller.start();
    await flush();
    expect(results).toHaveLength(1);
    expect(poller.isRunning()).toBe(false);
  });

  it('can be restarted after stopping, which the old timer guard made impossible', async () => {
    let running = false;
    const { poller, results } = harness(async () => ({ running }));

    poller.start();
    await flush();
    expect(poller.isRunning()).toBe(false);

    // A new run begins. Refresh must be able to bring the loop back.
    running = true;
    poller.start();
    await flush();
    expect(results).toHaveLength(2);
    expect(poller.isRunning()).toBe(true);
  });

  it('ignores a second start while already running', async () => {
    let calls = 0;
    const { poller } = harness(async () => {
      calls += 1;
      return { running: true };
    });

    poller.start();
    await flush();
    poller.start();
    poller.start();
    await flush();
    expect(calls).toBe(1);
  });

  it('delivers nothing after stop, so an unmounted page cannot set state', async () => {
    let resolve: (r: Result) => void = () => {};
    const { poller, results } = harness(() => new Promise<Result>((r) => { resolve = r; }));

    poller.start();
    await flush();
    poller.stop();
    resolve({ running: true });
    await flush();

    expect(results).toHaveLength(0);
    expect(poller.isRunning()).toBe(false);
  });

  it('cancels a pending wake-up on stop', async () => {
    let calls = 0;
    const { poller } = harness(async () => {
      calls += 1;
      return { running: true };
    });

    poller.start();
    await flush();
    expect(calls).toBe(1);

    poller.stop();
    jest.advanceTimersByTime(60000);
    await flush();
    expect(calls).toBe(1);
  });
});
