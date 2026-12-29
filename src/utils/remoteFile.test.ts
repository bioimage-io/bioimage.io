import { remoteFile } from './remoteFile';

const MB = 1024 * 1024;
const real = global.fetch;
const realBlob = global.Blob;
// jsdom's Blob cannot be read back.
beforeEach(() => { (global as any).Blob = class { bytes: Uint8Array; constructor([bytes]: Uint8Array[]) { this.bytes = bytes; } }; });
afterEach(() => { global.fetch = real; global.Blob = realBlob; });

/** A file whose every byte tells where it is from. Keeps what it was asked for. */
const server = (size: number, knowsRanges = true) => {
  const asked: string[] = [];
  let open = 0;
  const most = { open: 0 };
  global.fetch = jest.fn(async (_url: any, init: any) => {
    const range: string = init?.headers?.Range ?? 'none';
    asked.push(range);
    open += 1;
    most.open = Math.max(most.open, open);
    const [, from, to] = /^bytes=(\d+)-(\d+)$/.exec(range)!.map(Number);
    const [start, end] = knowsRanges ? [from, to + 1] : [0, size];
    await Promise.resolve();
    return {
      ok: true,
      status: knowsRanges ? 206 : 200,
      arrayBuffer: async () => { open -= 1; return Uint8Array.from({ length: end - start }, (_, i) => (start + i) % 251).buffer; },
    } as any;
  }) as any;
  return { asked, most };
};
const collect = () => {
  const got: Uint8Array[] = [];
  return { got, send: jest.fn(async (_url: string, blob: any) => { got.push(blob.bytes); return { etag: 'x' }; }) };
};

it('asks for each part with both ends, one request at a time', async () => {
  const { asked, most } = server(1000);
  const { got, send } = collect();
  const file = remoteFile(1000, async () => 'a', send as any);
  await Promise.all([[0, 400], [400, 800], [800, 1000]].map(([from, to]) => file.send('part', file.body.slice(from, to))));
  expect(asked).toEqual(['bytes=0-399', 'bytes=400-799', 'bytes=800-999']);
  expect(most.open).toBe(1);
  expect(got.map((bytes) => bytes[0])).toEqual([0, 400 % 251, 800 % 251]);
});

it('never asks for more than 16 MB, also when the file has to go as one request', async () => {
  const size = 40 * MB + 5;
  const { asked } = server(size);
  const { got, send } = collect();
  const file = remoteFile(size, async () => 'a', send as any);
  await file.send('whole', file.body);
  expect(asked).toEqual([`bytes=0-${16 * MB - 1}`, `bytes=${16 * MB}-${32 * MB - 1}`, `bytes=${32 * MB}-${size - 1}`]);
  expect(got[0].length).toBe(size);
  expect(got[0][size - 1]).toBe((size - 1) % 251);
});

it('never sends wrong bytes when the storage does not know ranges', async () => {
  server(1000, false);
  const { got, send } = collect();
  const file = remoteFile(1000, async () => 'a', send as any);
  await expect(file.send('part', file.body.slice(400, 800))).rejects.toThrow('from byte 400');
  await expect(file.send('part', file.body.slice(0, 400))).rejects.toThrow('from byte 0');
  expect(got).toEqual([]);
  // The whole of a small file is right either way.
  await file.send('whole', file.body);
  expect(got[0].length).toBe(1000);
});

it('sends an empty file without asking for any of it', async () => {
  const { asked } = server(0);
  const { got, send } = collect();
  const file = remoteFile(0, async () => 'a', send as any);
  await file.send('whole', file.body);
  expect(got[0].length).toBe(0);
  expect(asked).toEqual([]);
});
