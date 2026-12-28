import { CallTimeoutError, isCallTimeout, TRAINING_CALL_TIMEOUT_MS, withCallBound } from './callBound';

/**
 * The bound itself, including the two branches no page test reaches.
 *
 * The poller and both page suites cover the paths that matter to a reader.
 * What they cannot reach is `isCallTimeout`'s name check, which exists for the
 * case where two copies of this module are in the bundle and `instanceof` is
 * false, and the default-timer path when no timers are injected. Both are
 * defensive, and a defensive branch that is never exercised is a branch that
 * is wrong whenever it finally runs.
 */

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

const flush = async () => {
  for (let i = 0; i < 6; i++) await Promise.resolve();
};

describe('withCallBound', () => {
  it('rejects with a CallTimeoutError when the call does not settle', async () => {
    const promise = withCallBound(() => new Promise<string>(() => {}), 1000);
    const caught: unknown[] = [];
    promise.catch((e) => caught.push(e));

    jest.advanceTimersByTime(999);
    await flush();
    expect(caught).toHaveLength(0);

    jest.advanceTimersByTime(1);
    await flush();
    expect(caught).toHaveLength(1);
    expect((caught[0] as CallTimeoutError).timeoutMs).toBe(1000);
    expect(isCallTimeout(caught[0])).toBe(true);
  });

  it('resolves with the value when the call answers in time, and clears its timer', async () => {
    const cancel = jest.fn();
    const schedule = jest.fn((fn: () => void, ms: number) => setTimeout(fn, ms));

    const value = await withCallBound(() => Promise.resolve('answered'), 1000, {
      schedule,
      cancel,
    });

    expect(value).toBe('answered');
    // Left pending, the bound's own timer would keep a jsdom test alive and,
    // in a browser, hold the rejected closure for the whole bound.
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('passes a real rejection through unchanged, so a failure is not relabelled as slow', async () => {
    const original = new Error('WebSocket opening handshake timed out');
    await expect(withCallBound(() => Promise.reject(original), 1000)).rejects.toBe(original);
  });

  it('runs the call unwrapped when the bound is 0 or absent', async () => {
    const schedule = jest.fn();
    await expect(
      withCallBound(() => Promise.resolve('unbounded'), 0, { schedule, cancel: jest.fn() }),
    ).resolves.toBe('unbounded');
    // Not merely "it resolved": nothing was scheduled, so there is no bound.
    expect(schedule).not.toHaveBeenCalled();
  });

  it('uses the browser timers when none are injected, as a caller with two arguments does', async () => {
    // If the default timers were wrong, such a call site would never bound
    // anything and would look fixed.
    const caught: unknown[] = [];
    withCallBound(() => new Promise<string>(() => {}), TRAINING_CALL_TIMEOUT_MS).catch((e) =>
      caught.push(e),
    );

    jest.advanceTimersByTime(TRAINING_CALL_TIMEOUT_MS);
    await flush();
    expect(caught).toHaveLength(1);
    expect(isCallTimeout(caught[0])).toBe(true);
  });
});

describe('isCallTimeout', () => {
  it('recognises a timeout by NAME as well as by prototype', () => {
    // The cross-copy case: same shape, different class identity.
    const lookalike = { name: 'CallTimeoutError', message: 'from another module copy' };
    expect(lookalike instanceof CallTimeoutError).toBe(false);
    expect(isCallTimeout(lookalike)).toBe(true);
  });

  it('does not mistake an ordinary failure for a timeout', () => {
    // The consequence of a false positive is a page that says the service is
    // slow and still trying when in fact the connection is gone.
    expect(isCallTimeout(new Error('Connection is closed'))).toBe(false);
    expect(isCallTimeout(null)).toBe(false);
    expect(isCallTimeout(undefined)).toBe(false);
    expect(isCallTimeout('CallTimeoutError')).toBe(false);
  });
});

describe('the bound itself', () => {
  it('is above the slowest success measured against the worker', () => {
    // 64 s was the slowest SUCCESS on 2026-12-07. A bound at or below it would
    // cancel calls that were about to answer. This is the arm that fails if
    // someone tightens the constant without re-measuring.
    expect(TRAINING_CALL_TIMEOUT_MS).toBeGreaterThan(64000);
  });
});
