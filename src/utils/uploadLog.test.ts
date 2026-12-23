import { createUploadLog, describeError, scrub, scrubbedError, UPLOAD_LOG_PREFIX } from './uploadLog';
import { logFailure } from './failureLog';
import { UploadHttpError } from './uploadRetry';
import { PartsPutter, uploadFile } from './uploadInParts';
import { DEFAULT_PART_BYTES } from './multipartPlan';

const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJzb21lYm9keSJ9.c2lnbmF0dXJlLXBhcnQ';
const SIGNATURE = '5d672d79c15b13162d9279b0855cfba6789a8edb4c82c400e06b5924a6f2b5d7';
const UPLOAD_ID = 'NDY4YzE1Y2YtdXBsb2FkLWlk';
const SIGNED =
  `https://storage.example/bucket/v1/w.pth?uploadId=${UPLOAD_ID}&partNumber=2` +
  `&X-Amz-Credential=AKIDEXAMPLE%2F20261223&X-Amz-Signature=${SIGNATURE}`;
const SECRETS = [TOKEN, SIGNATURE, UPLOAD_ID, 'AKIDEXAMPLE'];

let lines: string[];
beforeEach(() => {
  lines = [];
  (['info', 'warn', 'error'] as const).forEach((level) =>
    jest.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(' '));
    }),
  );
});
afterEach(() => jest.restoreAllMocks());

describe('no secret reaches the console', () => {
  it('whichever way it is handed to the log', async () => {
    const log = createUploadLog(`w.pth ${SIGNED}`);
    const error = new TypeError(`Failed to fetch ${SIGNED} with Authorization: Bearer ${TOKEN}`);
    log.environment(`opened from ${SIGNED}`);
    log.info(`upload_id: "${UPLOAD_ID}" token=${TOKEN}`);
    log.warn(`Authorization: ${TOKEN}`);
    await log.step('send', () => Promise.reject(error)).catch(() => {});
    log.failed(error);
    expect(lines.length).toBeGreaterThan(5);
    const all = lines.join('\n');
    SECRETS.forEach((secret) => expect(all).not.toContain(secret));
    // Cut, not dropped: where it went is what we need to know.
    expect(all).toContain('storage.example/bucket/v1/w.pth');
  });

  it('through the failure report, which prints a line of its own', () => {
    const error = new Error(`upload_id=${UPLOAD_ID} at ${SIGNED}`);
    logFailure(scrubbedError(error), { operation: 'upload', step: 'edit-page' });
    expect(lines).toHaveLength(1);
    SECRETS.forEach((secret) => expect(lines[0]).not.toContain(secret));
  });

  it('through a real parts upload that fails with the address in its error', async () => {
    const parts = 5;
    const manager = {
      put_file: jest.fn(),
      list_files: jest.fn().mockResolvedValue([]),
      put_file_start_multipart: jest.fn(async () => ({
        upload_id: UPLOAD_ID,
        parts: Array.from({ length: parts }, (_, i) => ({ part_number: i + 1, url: SIGNED })),
      })),
      put_file_complete_multipart: jest.fn(async () => {
        throw new Error(`cannot complete upload_id=${UPLOAD_ID} at ${SIGNED}`);
      }),
    };
    const size = DEFAULT_PART_BYTES * 5;
    const log = createUploadLog('w.pth');
    let first = true;
    const send = jest.fn(async () => {
      if (first) { first = false; throw new Error(`network error for ${SIGNED}`); }
      return { etag: 'e' };
    });
    await uploadFile({
      artifactManager: manager as unknown as PartsPutter,
      putConfig: { artifact_id: 'a', file_path: 'secret-test.pth' },
      body: { size, slice: (a: number, b: number) => ({ size: b - a }) } as unknown as Blob,
      send,
      log,
      retry: { sleep: async () => {} },
    }).catch((e) => log.failed(e));
    const all = lines.join('\n');
    expect(all).toMatch(/part 1 of 5: attempt 1 failed/);
    expect(all).toMatch(/RESULT: FAILED in step "join the parts"/);
    SECRETS.forEach((secret) => expect(all).not.toContain(secret));
  });
});

describe('the account of an upload', () => {
  it('puts the prefix on every line and ends with exactly one result', async () => {
    const log = createUploadLog('w.pth');
    await log.step('checksum', async () => 'abc', (v) => `sha256 ${v}`);
    log.succeeded('10 bytes stored');
    log.failed(new Error('late'));
    lines.forEach((line) => expect(line.startsWith(UPLOAD_LOG_PREFIX)).toBe(true));
    expect(lines.filter((l) => l.includes('RESULT:'))).toHaveLength(1);
    expect(lines.join('\n')).toMatch(/checksum: started[\s\S]*checksum: done in [\d.]+ s, sha256 abc/);
  });

  it('names the step that failed, not the one around it', async () => {
    const log = createUploadLog('w.pth');
    await log
      .step('outer', () => log.step('inner', () => Promise.reject(new UploadHttpError(503))))
      .catch((e) => log.failed(e));
    expect(lines[lines.length - 1]).toMatch(/RESULT: FAILED in step "inner".*HTTP 503/);
  });

  it('does not blame a later failure on a step that was allowed to fail', async () => {
    const log = createUploadLog('w.pth');
    await log.step('checksum', () => Promise.reject(new Error('x'))).catch(() => log.carryOn('going on'));
    await log.step('send', () => Promise.reject(new Error('y'))).catch((e) => log.failed(e));
    expect(lines[lines.length - 1]).toContain('in step "send"');
  });

  it('says everything about a failed attempt', async () => {
    const log = createUploadLog('w.pth');
    const watch = log.attempts('part 7 of 75', async (_u, _b, onProgress) => {
      onProgress?.(25);
      throw new UploadHttpError(0);
    });
    const error = await watch.send('u', { size: 400 } as Blob).catch((e) => e);
    watch.onFailure({ attempt: 1, kind: 'retry', error, willRetry: true, delayMs: 2000 } as never);
    expect(lines[0]).toMatch(
      /part 7 of 75: attempt 1 failed after [\d.]+ s, about 100 bytes sent, no status, connection dropped, online, trying again in 2.0 s/,
    );
  });

  it('does not promise a time while the browser is offline', () => {
    const online = jest.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    createUploadLog('w.pth')
      .attempts('part 1 of 5', jest.fn())
      .onFailure({ attempt: 1, kind: 'retry', error: new UploadHttpError(0), willRetry: true, delayMs: 2000 } as never);
    online.mockRestore();
    expect(lines[0]).toContain('OFFLINE, trying again once the connection is back');
    // No progress was reported, which is not the same as nothing sent.
    expect(lines[0]).toContain('an unknown number of bytes sent');
  });

  it('logs progress about every tenth', () => {
    const report = createUploadLog('w.pth').progress(1000);
    for (let p = 0; p <= 100; p += 0.5) report(p);
    expect(lines).toHaveLength(9);
  });
});

it('keeps the name of a server error, which stands at the end of its traceback', () => {
  const text = describeError(new Error('Traceback (most recent call last):\n  File "x.py"\nPermissionError: not allowed'));
  expect(text).toContain('PermissionError: not allowed');
  expect(scrub('nothing to hide, 12:30')).toBe('nothing to hide, 12:30');
});
