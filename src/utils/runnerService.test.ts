import { readFileSync } from 'fs';
import { join } from 'path';
import { decodeLabelMask } from '../components/annotate/hooks/useHyphaService';
import { pollRunnerInfer, singleOutput } from './runnerService';

/**
 * The runner sends an array inline only while it fits in one message. A larger
 * one comes as a download link to a `.npy` file. The annotate page took that
 * link for "no masks", so Cellpose found nothing on images of normal size.
 */

/** A little-endian float32 `.npy` file, version 1.0. */
function npy(values: number[], shape: number[]): ArrayBuffer {
  const dict = `{'descr': '<f4', 'fortran_order': False, 'shape': (${shape.join(', ')},), }`;
  const header = dict.padEnd(64 * Math.ceil((dict.length + 11) / 64) - 11) + '\n';
  const bytes = new Uint8Array(10 + header.length + values.length * 4);
  bytes.set([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59, 1, 0, header.length % 256, header.length >> 8]);
  for (let i = 0; i < header.length; i += 1) bytes[10 + i] = header.charCodeAt(i);
  bytes.set(new Uint8Array(Float32Array.from(values).buffer), 10 + header.length);
  return bytes.buffer;
}

const service = (result: any) => ({ get_infer_status: async () => ({ result }) });
const realFetch = global.fetch;
afterEach(() => { global.fetch = realFetch; });

it('reads an array that comes as a download link', async () => {
  global.fetch = jest.fn(async () => ({ ok: true, arrayBuffer: async () => npy([0, 1, 2, 3], [1, 2, 2]) })) as any;
  const labels = singleOutput(await pollRunnerInfer(service({ labels: 'https://storage.example/labels.npy?signature=x' }), 'id'), 'labels');
  expect(global.fetch).toHaveBeenCalledWith('https://storage.example/labels.npy?signature=x', expect.anything());
  expect(labels).toMatchObject({ _rtype: 'ndarray', _rshape: [1, 2, 2], _rdtype: 'float32' });
  expect(Array.from(new Float32Array(labels._rvalue.slice().buffer))).toEqual([0, 1, 2, 3]);
});

it('leaves an array that comes inline as it is, and downloads nothing', async () => {
  global.fetch = jest.fn() as any;
  const inline = { _rtype: 'ndarray', _rshape: [1], _rdtype: 'uint8', _rvalue: new Uint8Array([7]) };
  expect((await pollRunnerInfer(service({ labels: inline }), 'id')).labels).toBe(inline);
  expect(global.fetch).not.toHaveBeenCalled();
});

it('fails, and does not look like an empty result, when the download fails', async () => {
  global.fetch = jest.fn(async () => ({ ok: false, status: 403 })) as any;
  await expect(pollRunnerInfer(service({ labels: 'https://storage.example/x.npy' }), 'id')).rejects.toThrow(/HTTP 403/);
});

describe('Cancel during the download', () => {
  it('ends a download that stalls', async () => {
    const cancel = new AbortController();
    // As fetch does: pending until the signal aborts it.
    global.fetch = jest.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
    })) as any;
    const poll = pollRunnerInfer(service({ labels: 'https://storage.example/x.npy' }), 'id', cancel.signal);
    setTimeout(() => cancel.abort(), 20);
    await expect(poll).rejects.toMatchObject({ name: 'AbortError', message: 'Runner inference cancelled.' });
  });

  it('gives no late result when the array was already on its way', async () => {
    const cancel = new AbortController();
    global.fetch = jest.fn(async () => { cancel.abort(); return { ok: true, arrayBuffer: async () => npy([1], [1, 1]) }; }) as any;
    await expect(pollRunnerInfer(service({ labels: 'https://storage.example/x.npy' }), 'id', cancel.signal))
      .rejects.toMatchObject({ name: 'AbortError' });
  });
});

describe('the type of a mask image', () => {
  const mask = (_rdtype: string, data: ArrayBufferView) =>
    ({ _rtype: 'ndarray', _rshape: [1, 1, 2], _rdtype, _rvalue: new Uint8Array(data.buffer) });

  it.each([
    ['int32', new Int32Array([3, 0])], ['uint16', new Uint16Array([3, 0])], ['uint32', new Uint32Array([3, 0])],
    ['float32', new Float32Array([3, 0])], ['float64', new Float64Array([3, 0])], ['uint8', new Uint8Array([3, 0])],
  ])('reads %s', (type, data) => {
    expect(Array.from(decodeLabelMask(mask(type, data)).maskData)).toEqual([3, 0]);
  });

  it('refuses a type it does not know, and does not misread it', () => {
    expect(() => decodeLabelMask(mask('int64', new Int32Array([3, 0, 0, 0])))).toThrow('unknown type (int64)');
  });
});

it('never reports an answer the page cannot read as "no masks"', () => {
  const hook = readFileSync(join(__dirname, '../components/annotate/hooks/useHyphaService.ts'), 'utf8');
  expect(hook).toMatch(/throw new Error\('Cellpose did not return a mask image\.'\)/);
  expect(hook).toMatch(/throw new Error\('CellposeDINO did not return a mask image\.'\)/);
  expect(hook.match(/throw new Error\('μSAM did not return a mask image\.'\)/g)).toHaveLength(2);
  expect(hook).not.toMatch(/No labels ndarray in [^\n]*\n\s*return \[\]/);
});
