import {
  withUploadRetry,
  backoffDelay,
  classifyHttpStatus,
  classifyUploadError,
  interruptibleSleep,
  UploadHttpError,
  UploadAbortedError,
  DEFAULT_BACKOFF,
  AttemptFailure,
} from './uploadRetry';

/** A sleep that records what it was asked to wait and waits for nothing. */
function recordingSleep() {
  const waited: number[] = [];
  const sleep = async (ms: number) => {
    waited.push(ms);
  };
  return { waited, sleep };
}

/** Jitter pinned to its midpoint, so a delay is a number a test can assert. */
const noJitter = () => 0.5;

describe('classifying what an upload request failed as', () => {
  it.each([
    [403, 'refresh'],
    [0, 'retryable'],
    [408, 'retryable'],
    [429, 'retryable'],
    [500, 'retryable'],
    [502, 'retryable'],
    [503, 'retryable'],
    [504, 'retryable'],
    [400, 'fatal'],
    [401, 'fatal'],
    [404, 'fatal'],
    [405, 'fatal'],
    [411, 'fatal'],
    [413, 'fatal'],
  ])('status %i is %s', (status, kind) => {
    expect(classifyHttpStatus(status as number)).toBe(kind);
  });

  it('refuses to classify a success, which would hide a caller using it wrongly', () => {
    expect(() => classifyHttpStatus(200)).toThrow(/is a success/i);
    expect(() => classifyHttpStatus(204)).toThrow(/is a success/i);
  });

  // The commonest real failure in a long upload carries no status at all.
  it('treats an unrecognised error as retryable, because a dropped connection is a bare TypeError', () => {
    expect(classifyUploadError(new TypeError('Failed to fetch'))).toBe('retryable');
    expect(classifyUploadError('something')).toBe('retryable');
    expect(classifyUploadError(undefined)).toBe('retryable');
  });

  it('recognises an abort, which must never be retried', () => {
    const aborted = new Error('cancelled');
    aborted.name = 'AbortError';
    expect(classifyUploadError(aborted)).toBe('aborted');
  });

  it('reads the status off an UploadHttpError', () => {
    expect(classifyUploadError(new UploadHttpError(503))).toBe('retryable');
    expect(classifyUploadError(new UploadHttpError(400))).toBe('fatal');
    expect(classifyUploadError(new UploadHttpError(403))).toBe('refresh');
  });
});

describe('the backoff delay', () => {
  it('doubles, from about the base delay', () => {
    const policy = { baseDelayMs: 500, maxDelayMs: 1e9 };
    expect(backoffDelay(1, policy, noJitter)).toBe(375); // 500/2 + 0.5*250
    expect(backoffDelay(2, policy, noJitter)).toBe(750);
    expect(backoffDelay(3, policy, noJitter)).toBe(1500);
    expect(backoffDelay(4, policy, noJitter)).toBe(3000);
  });

  it('is capped, so a long upload does not end up waiting minutes', () => {
    const policy = { baseDelayMs: 500, maxDelayMs: 20000 };
    for (let attempt = 1; attempt < 40; attempt += 1) {
      expect(backoffDelay(attempt, policy, () => 1)).toBeLessThanOrEqual(policy.maxDelayMs);
    }
  });

  // THE CAP HAS TO BE APPLIED BEFORE THE JITTER. 2 ** 2000 is Infinity, and Infinity/2 is still
  // Infinity, so capping the jittered value would leave a setTimeout of Infinity: a wait that
  // never ends and an upload that never resumes or fails.
  // Both ends of the jitter, because they fail DIFFERENTLY if the cap moves after the jitter:
  // at random() === 1 the result is still finite by luck, and at random() === 0 it is
  // `Infinity + 0 * Infinity`, which is NaN. setTimeout(NaN) fires at once, so the upload comes
  // straight back with no backoff at all, which is worse than waiting too long.
  it.each([0, 0.5, 1])(
    'survives an absurd attempt number with jitter %p, rather than Infinity or NaN',
    (jitter) => {
      const delay = backoffDelay(2000, DEFAULT_BACKOFF, () => jitter);
      expect(Number.isFinite(delay)).toBe(true);
      expect(delay).toBeGreaterThan(0);
      expect(delay).toBeLessThanOrEqual(DEFAULT_BACKOFF.maxDelayMs);
    },
  );

  it('CONTROL the uncapped exponent really does overflow here', () => {
    expect(DEFAULT_BACKOFF.baseDelayMs * 2 ** (2000 - 1)).toBe(Infinity);
    expect(Infinity / 2 + 0 * (Infinity / 2)).toBe(NaN);
  });

  // Several parts failing at the same instant must not all come back at the same instant.
  it('jitters within half the computed delay, never below it', () => {
    const policy = { baseDelayMs: 1000, maxDelayMs: 1e9 };
    const lowest = backoffDelay(3, policy, () => 0);
    const highest = backoffDelay(3, policy, () => 0.999999);
    expect(lowest).toBe(2000); // half of 4000
    expect(highest).toBeGreaterThan(lowest);
    expect(highest).toBeLessThanOrEqual(4000);
  });

  it('rejects an attempt number below 1, which would halve the base delay instead of doubling it', () => {
    expect(() => backoffDelay(0)).toThrow(/1 or more/i);
  });
});

describe('retrying a transient failure', () => {
  it('does not retry, or sleep, when the first attempt works', async () => {
    const { waited, sleep } = recordingSleep();
    const send = jest.fn().mockResolvedValue('etag-1');
    await expect(withUploadRetry(send, { sleep })).resolves.toBe('etag-1');
    expect(send).toHaveBeenCalledTimes(1);
    expect(waited).toEqual([]);
  });

  it('retries a 503 and returns the later success', async () => {
    const { waited, sleep } = recordingSleep();
    const send = jest
      .fn()
      .mockRejectedValueOnce(new UploadHttpError(503))
      .mockRejectedValueOnce(new UploadHttpError(500))
      .mockResolvedValue('etag-3');
    await expect(withUploadRetry(send, { sleep, random: noJitter })).resolves.toBe('etag-3');
    expect(send).toHaveBeenCalledTimes(3);
    expect(waited).toEqual([375, 750]); // growing, not fixed
  });

  it('passes the attempt number to the sender', async () => {
    const seen: number[] = [];
    const { sleep } = recordingSleep();
    await withUploadRetry(
      async (attempt) => {
        seen.push(attempt);
        if (attempt < 3) throw new UploadHttpError(500);
        return 'ok';
      },
      { sleep },
    );
    expect(seen).toEqual([1, 2, 3]);
  });

  it('gives up after the attempt budget and rethrows the real error, not a wrapper', async () => {
    const { waited, sleep } = recordingSleep();
    const last = new UploadHttpError(503, 'slow down');
    const send = jest.fn().mockRejectedValue(last);
    await expect(withUploadRetry(send, { sleep, maxAttempts: 3 })).rejects.toBe(last);
    expect(send).toHaveBeenCalledTimes(3);
    expect(waited).toHaveLength(2); // no sleep after the final failure
  });

  it('maxAttempts of 1 means send once and do not wait', async () => {
    const { waited, sleep } = recordingSleep();
    const send = jest.fn().mockRejectedValue(new UploadHttpError(500));
    await expect(withUploadRetry(send, { sleep, maxAttempts: 1 })).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
    expect(waited).toEqual([]);
  });

  it('honours Retry-After over its own exponent', async () => {
    const { waited, sleep } = recordingSleep();
    const send = jest
      .fn()
      .mockRejectedValueOnce(new UploadHttpError(429, 'slow down', 4000))
      .mockResolvedValue('ok');
    await withUploadRetry(send, { sleep, random: noJitter });
    expect(waited).toEqual([4000]);
  });
});

describe('a failure that retrying cannot fix', () => {
  it('sends a 400 exactly once', async () => {
    const { waited, sleep } = recordingSleep();
    const send = jest.fn().mockRejectedValue(new UploadHttpError(400, 'malformed'));
    await expect(withUploadRetry(send, { sleep })).rejects.toThrow(/malformed/);
    expect(send).toHaveBeenCalledTimes(1);
    expect(waited).toEqual([]);
  });

  // NoSuchUpload. The multipart upload is gone, so no part can be sent into it.
  it('sends a 404 exactly once', async () => {
    const { sleep } = recordingSleep();
    const send = jest.fn().mockRejectedValue(new UploadHttpError(404));
    await expect(withUploadRetry(send, { sleep })).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
  });

  // An expired URL with no way to get a new one: sending the same dead URL again cannot work,
  // so burning three more attempts on it is just three more failures.
  it('does not retry a 403 when there is no way to sign a new URL', async () => {
    const { sleep } = recordingSleep();
    const send = jest.fn().mockRejectedValue(new UploadHttpError(403));
    await expect(withUploadRetry(send, { sleep })).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe('an expired presigned URL', () => {
  it('signs a new URL and retries, in that order', async () => {
    const trace: string[] = [];
    const { sleep } = recordingSleep();
    const send = jest.fn(async (attempt: number) => {
      trace.push(`send:${attempt}`);
      if (attempt === 1) throw new UploadHttpError(403, 'expired');
      return 'etag';
    });
    await expect(
      withUploadRetry(send, {
        sleep,
        onRefresh: async () => {
          trace.push('refresh');
        },
      }),
    ).resolves.toBe('etag');
    // The new URL must exist BEFORE the request that uses it.
    expect(trace).toEqual(['send:1', 'refresh', 'send:2']);
  });

  it('runs the refresh inside the same attempt budget, so a dead signer cannot loop for ever', async () => {
    const { sleep } = recordingSleep();
    const onRefresh = jest.fn().mockResolvedValue(undefined);
    const send = jest.fn().mockRejectedValue(new UploadHttpError(403));
    await expect(withUploadRetry(send, { sleep, maxAttempts: 3, onRefresh })).rejects.toThrow();
    expect(send).toHaveBeenCalledTimes(3);
    expect(onRefresh).toHaveBeenCalledTimes(2);
  });

  it('surfaces a failing refresh rather than swallowing it', async () => {
    const { sleep } = recordingSleep();
    const send = jest.fn().mockRejectedValue(new UploadHttpError(403));
    await expect(
      withUploadRetry(send, {
        sleep,
        onRefresh: () => {
          throw new Error('signer unreachable');
        },
      }),
    ).rejects.toThrow(/signer unreachable/);
  });
});

describe('cancelling', () => {
  function abortError() {
    const error = new Error('aborted');
    error.name = 'AbortError';
    return error;
  }

  it('does not send at all when the signal has already fired', async () => {
    const send = jest.fn();
    const controller = new AbortController();
    controller.abort();
    await expect(withUploadRetry(send, { signal: controller.signal })).rejects.toBeInstanceOf(
      UploadAbortedError,
    );
    expect(send).not.toHaveBeenCalled();
  });

  it('does not retry a request the abort cut off', async () => {
    const { sleep } = recordingSleep();
    const send = jest.fn().mockRejectedValue(abortError());
    await expect(withUploadRetry(send, { sleep })).rejects.toBeInstanceOf(UploadAbortedError);
    expect(send).toHaveBeenCalledTimes(1);
  });

  // A request that fails with a plain network error at the same moment the user cancels would
  // otherwise be classified retryable and sent again after the cancellation.
  it('stops when the signal fired, even if the error looked transient', async () => {
    const controller = new AbortController();
    const failures: AttemptFailure[] = [];
    const { waited, sleep } = recordingSleep();
    const send = jest.fn(async () => {
      controller.abort();
      throw new TypeError('Failed to fetch');
    });
    await expect(
      withUploadRetry(send, { sleep, signal: controller.signal, onFailure: (f) => failures.push(f) }),
    ).rejects.toBeInstanceOf(UploadAbortedError);
    expect(send).toHaveBeenCalledTimes(1);
    // Noticed BEFORE the backoff, not after it. Waiting out a 20 second backoff only to discover
    // the upload was cancelled 20 seconds ago is the thing that makes Cancel feel broken.
    expect(waited).toEqual([]);
    // And reported as a cancellation, so the UI does not promise a retry that is not coming.
    expect(failures.map((f) => [f.kind, f.willRetry, f.delayMs])).toEqual([['aborted', false, 0]]);
  });

  it('stops when the signal fires during the backoff', async () => {
    const controller = new AbortController();
    const send = jest.fn().mockRejectedValue(new UploadHttpError(503));
    await expect(
      withUploadRetry(send, {
        signal: controller.signal,
        sleep: async () => {
          controller.abort();
        },
      }),
    ).rejects.toBeInstanceOf(UploadAbortedError);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it('reports the cancellation as aborted, not as a failure to show the user', async () => {
    const failures: AttemptFailure[] = [];
    const { sleep } = recordingSleep();
    await expect(
      withUploadRetry(jest.fn().mockRejectedValue(abortError()), {
        sleep,
        onFailure: (f) => failures.push(f),
      }),
    ).rejects.toBeInstanceOf(UploadAbortedError);
    expect(failures).toHaveLength(1);
    expect(failures[0].kind).toBe('aborted');
    expect(failures[0].willRetry).toBe(false);
  });
});

describe('what the caller is told about each failure', () => {
  it('reports every attempt, with whether another one is coming', async () => {
    const failures: AttemptFailure[] = [];
    const { sleep } = recordingSleep();
    const send = jest.fn().mockRejectedValue(new UploadHttpError(503));
    await expect(
      withUploadRetry(send, { sleep, maxAttempts: 3, random: noJitter, onFailure: (f) => failures.push(f) }),
    ).rejects.toThrow();
    expect(failures.map((f) => [f.attempt, f.kind, f.willRetry, f.delayMs])).toEqual([
      [1, 'retryable', true, 375],
      [2, 'retryable', true, 750],
      [3, 'retryable', false, 0], // reported, so the UI can say it gave up
    ]);
  });

  it('rejects a maxAttempts that would never send anything', async () => {
    await expect(withUploadRetry(jest.fn(), { maxAttempts: 0 })).rejects.toThrow(/1 or more/i);
  });
});

describe('the wait itself can be interrupted', () => {
  it('returns at once when the signal has already fired', async () => {
    const controller = new AbortController();
    controller.abort();
    const started = Date.now();
    await interruptibleSleep(60000, controller.signal);
    expect(Date.now() - started).toBeLessThan(500);
  });

  // A 20 second backoff that ignores the signal makes Cancel take 20 seconds to do anything.
  it('returns when the signal fires during the wait', async () => {
    const controller = new AbortController();
    const started = Date.now();
    setTimeout(() => controller.abort(), 10);
    await interruptibleSleep(60000, controller.signal);
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('waits when nothing interrupts it', async () => {
    const started = Date.now();
    await interruptibleSleep(30);
    expect(Date.now() - started).toBeGreaterThanOrEqual(20);
  });
});
