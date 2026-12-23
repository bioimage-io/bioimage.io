import { PARTS_ABOVE_BYTES, PartsPutter, uploadFile } from './uploadInParts';
import { PATIENCE, waitForConnection } from './serverPatience';
import { DEFAULT_PART_BYTES } from './multipartPlan';
import { backoffDelay, UploadHttpError } from './uploadRetry';

const PARTS = 6;
const SIZE = DEFAULT_PART_BYTES * (PARTS - 1) + 7;

/** A Blob of any size without holding it. A slice remembers its range, so a part can be checked. */
const fakeBlob = (size: number) =>
  ({ size, slice: (start: number, end: number) => ({ size: end - start, start, end }) } as unknown as Blob);

const setup = (send: jest.Mock) => {
  const manager = {
    put_file: jest.fn().mockResolvedValue('single'),
    put_file_start_multipart: jest.fn(async ({ part_count }: any) => ({
      upload_id: 'u1',
      parts: Array.from({ length: part_count }, (_, i) => ({ part_number: i + 1, url: `part-${i + 1}` })),
    })),
    put_file_complete_multipart: jest.fn().mockResolvedValue({}),
    list_files: jest.fn().mockResolvedValue([]),
  };
  const run = (size = SIZE, extra = {}) =>
    uploadFile({
      artifactManager: manager as unknown as PartsPutter,
      putConfig: { artifact_id: 'a', file_path: 'w.pth', download_weight: 1, _rkwargs: true },
      body: fakeBlob(size),
      send,
      retry: { sleep: async () => {} },
      ...extra,
    });
  return { manager, run };
};
const okSend = () => jest.fn(async (url: string) => ({ etag: `etag-${url}` }));

describe('uploadFile', () => {
  it('sends a small file as one request and starts nothing it would have to finish', async () => {
    const send = okSend();
    const { manager, run } = setup(send);
    await run(PARTS_ABOVE_BYTES);
    expect(send.mock.calls.map((c: any[]) => c[0])).toEqual(['single']);
    expect(manager.put_file_start_multipart).not.toHaveBeenCalled();
  });

  it('sends every byte of a large file once and completes with the ETags in order', async () => {
    const send = okSend();
    const { manager, run } = setup(send);
    await run();
    const ranges = send.mock.calls.map((c: any[]) => [c[1].start, c[1].end]).sort((a, b) => a[0] - b[0]);
    expect(ranges).toHaveLength(PARTS);
    expect(ranges[0][0]).toBe(0);
    ranges.slice(1).forEach((r, i) => expect(r[0]).toBe(ranges[i][1]));
    expect(ranges[PARTS - 1][1]).toBe(SIZE);
    expect(manager.put_file).not.toHaveBeenCalled();
    expect(manager.put_file_start_multipart.mock.calls[0][0]).toMatchObject({ part_count: PARTS, download_weight: 1 });
    expect(manager.put_file_complete_multipart.mock.calls[0][0]).toMatchObject({
      upload_id: 'u1',
      parts: Array.from({ length: PARTS }, (_, i) => ({ part_number: i + 1, etag: `etag-part-${i + 1}` })),
    });
  });

  it('sends a dropped part again, and only that part', async () => {
    let dropped = false;
    const send = jest.fn(async (url: string) => {
      if (url === 'part-3' && !dropped) { dropped = true; throw new UploadHttpError(0, 'dropped'); }
      return { etag: url };
    });
    const { manager, run } = setup(send);
    await run();
    const urls = send.mock.calls.map((c) => c[0]);
    expect(urls.filter((u) => u === 'part-3')).toHaveLength(2);
    expect(urls).toHaveLength(PARTS + 1);
    expect(manager.put_file_complete_multipart).toHaveBeenCalledTimes(1);
  });

  it('falls back to one request, after ONE part, where a page cannot read ETag', async () => {
    const send = jest.fn(async () => ({}));
    const { manager, run } = setup(send);
    await run();
    expect(send.mock.calls.map((c: any[]) => c[0])).toEqual(['part-1', 'single']);
    expect(manager.put_file_complete_multipart).not.toHaveBeenCalled();
  });

  it('reports the real cause and never completes when a part cannot be sent', async () => {
    const send = jest.fn(async (url: string, _b: any, _p: any, signal?: AbortSignal) => {
      if (url === 'part-2') throw new UploadHttpError(400);
      await new Promise((r) => setTimeout(r, 5));
      if (signal?.aborted) throw new DOMException('stopped', 'AbortError');
      return { etag: url };
    });
    const { manager, run } = setup(send);
    await expect(run()).rejects.toMatchObject({ status: 400 });
    expect(manager.put_file_complete_multipart).not.toHaveBeenCalled();
  });

  it('counts progress over the whole file, never past 100', async () => {
    const seen: number[] = [];
    const send = jest.fn(async (url: string, _b: any, onProgress?: (p: number) => void) => {
      onProgress?.(50);
      return { etag: url };
    });
    const { run } = setup(send);
    await run(SIZE, { onProgress: (p: number) => seen.push(p) });
    expect(Math.max(...seen)).toBeCloseTo(100);
    expect(seen[0]).toBeLessThan(20);
  });

  it('waits long enough between tries to outlast a two minute outage', () => {
    let total = 0;
    for (let n = 1; n < PATIENCE.maxAttempts; n += 1) total += backoffDelay(n, PATIENCE.backoff, PATIENCE.random);
    expect(total).toBeGreaterThanOrEqual(120000);
  });

  it('gives every part that patience', async () => {
    let failures = 0;
    const send = jest.fn(async (url: string) => {
      if (url === 'part-4' && failures < PATIENCE.maxAttempts - 1) { failures += 1; throw new UploadHttpError(0); }
      return { etag: url };
    });
    const { manager, run } = setup(send);
    await run();
    expect(manager.put_file_complete_multipart).toHaveBeenCalledTimes(1);
  });

  it('carries on from the parts already sent when the same file is given again', async () => {
    let broken = true;
    const send = jest.fn(async (url: string) => {
      if (broken && url === 'part-5') throw new UploadHttpError(0);
      return { etag: `etag-${url}` };
    });
    const { manager, run } = setup(send);
    await expect(run()).rejects.toMatchObject({ status: 0 });
    broken = false;
    send.mockClear();
    await run();
    const again = send.mock.calls.map((c) => c[0]);
    expect(again).toContain('part-5');
    ['part-1', 'part-2', 'part-3', 'part-4'].forEach((done) => expect(again).not.toContain(done));
    expect(manager.put_file_start_multipart).toHaveBeenCalledTimes(1);
    expect(manager.put_file_complete_multipart.mock.calls[0][0].parts).toHaveLength(PARTS);
  });

  it('is as patient with a file that goes as one request', async () => {
    let failures = 0;
    const send = jest.fn(async () => {
      if (failures < PATIENCE.maxAttempts - 1) { failures += 1; throw new UploadHttpError(0); }
      return {};
    });
    const { run } = setup(send);
    await expect(run(1000)).resolves.toBeUndefined();
    expect(send).toHaveBeenCalledTimes(PATIENCE.maxAttempts);
  });

  it('starts over when the storage refused, where carrying on would fail the same way', async () => {
    let status = 403;
    const send = jest.fn(async (url: string) => {
      if (status && url === 'part-2') throw new UploadHttpError(status);
      return { etag: url };
    });
    const { manager, run } = setup(send);
    await expect(run()).rejects.toMatchObject({ status: 403 });
    status = 0;
    await run();
    expect(manager.put_file_start_multipart).toHaveBeenCalledTimes(2);
  });
});

describe('waitForConnection', () => {
  it('waits on while the browser is offline and stops when it is back', async () => {
    const online = jest.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    const sleep = jest.fn(async () => {
      if (sleep.mock.calls.length === 6) online.mockReturnValue(true);
    });
    await waitForConnection(2000, undefined, sleep);
    expect(sleep).toHaveBeenCalledTimes(6);
    online.mockRestore();
  });
});

describe('against a server that, like the real one, joins an upload only once', () => {
  const GONE = 'RemoteError: Traceback (most recent call last):\n  ...\nValueError: Upload session expired or not found';
  const file = Object.assign(fakeBlob(SIZE), { lastModified: 42 });

  /** Uploads get ids of their own, and a joined one is forgotten. `join` may be made to misbehave. */
  const realistic = (join?: (n: number, finish: () => void) => void) => {
    let started = 0;
    let joins = 0;
    let clock = 0;
    const open = new Set<string>();
    const held: Array<{ name: string; size: number; last_modified: number }> = [];
    const sent: string[] = [];
    const manager = {
      put_file: jest.fn(),
      put_file_start_multipart: jest.fn(async ({ part_count }: any) => {
        const upload_id = `u${(started += 1)}`;
        open.add(upload_id);
        return { upload_id, parts: Array.from({ length: part_count }, (_, i) => ({ part_number: i + 1, url: `${upload_id}-${i + 1}` })) };
      }),
      put_file_complete_multipart: jest.fn(async ({ upload_id }: any) => {
        joins += 1;
        const finish = () => {
          if (!open.delete(upload_id)) throw new Error(GONE);
          clock += 1;
          held.splice(0, held.length, { name: 'w.pth', size: SIZE, last_modified: clock });
        };
        if (join) join(joins, finish);
        else finish();
      }),
      list_files: jest.fn(async () => held.map((f) => ({ ...f }))),
    };
    const send = jest.fn(async (url: string) => {
      sent.push(url);
      await new Promise((r) => setTimeout(r, 1));
      return { etag: url };
    });
    const drop = () =>
      uploadFile({
        artifactManager: manager as unknown as PartsPutter,
        putConfig: { artifact_id: 'real', file_path: 'w.pth' },
        body: file,
        send,
        retry: { sleep: async () => {} },
      });
    return { manager, drop, sent, held };
  };

  it('lets the same file be given again while it uploads, without a false error', async () => {
    const { drop, manager, sent } = realistic();
    const first = drop();
    // The second comes while the first is under way, as it does from a person.
    while (sent.length < 2) await new Promise((r) => setTimeout(r, 1));
    const second = drop();
    const ended = await Promise.all([first, second].map((d) => d.then(() => 'added', (e) => e.message)));
    expect(ended).toEqual(['added', 'added']);
    expect(manager.put_file_start_multipart).toHaveBeenCalledTimes(2);
  });

  it('joins again when the connection dropped at the join', async () => {
    const { drop, sent } = realistic((n, finish) => {
      if (n === 1) throw new Error('Connection is closed');
      finish();
    });
    await drop();
    expect(sent).toHaveLength(PARTS);
  });

  it('sends no part again after the join failed for good and the file is given again', async () => {
    let down = true;
    const { drop, sent } = realistic((_n, finish) => {
      if (down) throw new Error('Method call time out: put_file_complete_multipart');
      finish();
    });
    await expect(drop()).rejects.toThrow(/time out/);
    expect(sent).toHaveLength(PARTS);
    down = false;
    await drop();
    expect(sent).toHaveLength(PARTS);
  });

  it('recognises a join that worked although its answer was lost', async () => {
    const { drop, sent, held } = realistic((n, finish) => {
      finish();
      if (n === 1) throw new Error('Connection is closed');
    });
    await expect(drop()).resolves.toBeUndefined();
    expect(sent).toHaveLength(PARTS);
    expect(held).toHaveLength(1);
  });

  it('does not take an OLDER file of the same size for a finished join', async () => {
    const { drop, held, sent } = realistic(() => {
      throw new Error(GONE);
    });
    held.push({ name: 'w.pth', size: SIZE, last_modified: 1 });
    await expect(drop()).rejects.toThrow(/expired or not found/);
    // Gone for real, so nothing is left to carry on from.
    await expect(drop()).rejects.toThrow();
    expect(sent).toHaveLength(2 * PARTS);
  });

  it('asks for the addresses again when that call meets a dropped connection', async () => {
    const { drop, manager } = realistic();
    manager.put_file_start_multipart.mockRejectedValueOnce(new Error('Connection is closed'));
    await expect(drop()).resolves.toBeUndefined();
  });
});
