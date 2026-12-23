import zlib from 'zlib';
import UPNG from 'upng-js';
import { decodeMask, maskToGeoJSON, objectsOf } from './maskImport';

/** Rows of digits to pixel values; '.' is background. */
const grid = (...rows: string[]) => ({
  width: rows[0].length,
  height: rows.length,
  values: Int32Array.from(rows.join('').split('').map((c) => (c === '.' ? 0 : Number(c)))),
});

const colourPng = (m: { width: number; height: number; values: ArrayLike<number> }, colour: (v: number) => number[]) => {
  const rgba = new Uint8Array(m.width * m.height * 4);
  Array.from(m.values).forEach((v, i) => rgba.set(v === 0 ? [0, 0, 0, 255] : [...colour(v), 255], i * 4));
  return UPNG.encode([rgba.buffer], m.width, m.height, 0);
};

/** A 16-bit grey PNG whose rows use the "Sub" filter, as real files do. */
const png16 = (m: { width: number; height: number; values: ArrayLike<number> }) => {
  const crc = (b: Uint8Array) => {
    let c = ~0;
    b.forEach((x) => {
      c ^= x;
      for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    });
    return ~c >>> 0;
  };
  const chunk = (type: string, data: Uint8Array) => {
    const out = new Uint8Array(12 + data.length);
    const v = new DataView(out.buffer);
    v.setUint32(0, data.length);
    out.set(type.split('').map((c) => c.charCodeAt(0)), 4);
    out.set(data, 8);
    v.setUint32(8 + data.length, crc(out.slice(4, 8 + data.length)));
    return Array.from(out);
  };
  const head = new Uint8Array(13);
  new DataView(head.buffer).setUint32(0, m.width);
  new DataView(head.buffer).setUint32(4, m.height);
  head[8] = 16;
  const rows: number[] = [];
  for (let y = 0; y < m.height; y += 1) {
    const row: number[] = [];
    for (let x = 0; x < m.width; x += 1) row.push(m.values[y * m.width + x] >> 8, m.values[y * m.width + x] & 255);
    rows.push(1, ...row.map((b, i) => (b - (i > 1 ? row[i - 2] : 0)) & 255));
  }
  const body = new Uint8Array(zlib.deflateSync(Buffer.from(rows)));
  return Uint8Array.from([
    0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10,
    ...chunk('IHDR', head), ...chunk('IDAT', body), ...chunk('IEND', new Uint8Array()),
  ]).buffer;
};

/** One uncompressed little-endian 16-bit grey strip per page. */
const tiff16 = (m: { width: number; height: number; values: ArrayLike<number> }, pages = 1) => {
  const n = m.width * m.height;
  const tags = 10;
  const ifd = 2 + tags * 12 + 4;
  const buf = new ArrayBuffer(8 + n * 2 + ifd * pages);
  const v = new DataView(buf);
  v.setUint16(0, 0x4949);
  v.setUint16(2, 42, true);
  v.setUint32(4, 8 + n * 2, true);
  for (let i = 0; i < n; i += 1) v.setUint16(8 + i * 2, m.values[i], true);
  for (let p = 0; p < pages; p += 1) {
    const at = 8 + n * 2 + p * ifd;
    v.setUint16(at, tags, true);
    [[256, m.width], [257, m.height], [258, 16], [259, 1], [262, 1], [273, 8], [277, 1], [278, m.height], [279, n * 2], [339, 1]]
      .forEach(([tag, value], k) => {
        v.setUint16(at + 2 + k * 12, tag, true);
        v.setUint16(at + 4 + k * 12, 4, true);
        v.setUint32(at + 6 + k * 12, 1, true);
        v.setUint32(at + 10 + k * 12, value, true);
      });
    v.setUint32(at + 2 + tags * 12, p + 1 < pages ? at + ifd : 0, true);
  }
  return buf;
};

const TWO = grid('........', '.11..22.', '.11..22.', '........');

describe('objectsOf', () => {
  it('outlines an object along its pixel edges, so filling it gives the same pixels back', () => {
    const { objects } = objectsOf(grid('.....', '.11..', '.111.', '.....'));
    expect(objects).toHaveLength(1);
    expect(objects[0].area).toBe(5);
    expect(objects[0].ring).toEqual([[1, 1], [3, 1], [3, 2], [4, 2], [4, 3], [1, 3], [1, 1]]);
  });
  it('keeps touching objects of different values apart, and separates one value used twice', () => {
    expect(objectsOf(grid('......', '.1122.', '.1122.', '......')).objects).toHaveLength(2);
    expect(objectsOf(grid('.......', '.11.11.', '.11.11.', '.......')).objects).toHaveLength(2);
  });
  it('leaves out stray marks, and says how many', () => {
    const r = objectsOf(grid('.........', '.11..22.3', '.11..22..', '.........'));
    expect(r.objects).toHaveLength(2);
    expect(r.specks).toBe(1);
  });
  it('refuses an empty mask', () => {
    expect(() => objectsOf(grid('....', '....'))).toThrow('This mask is empty');
  });
  it('refuses a photo: values that change from pixel to pixel', () => {
    const values = Int32Array.from({ length: 400 }, (_, i) => (i * 7919) % 251);
    expect(() => objectsOf({ width: 20, height: 20, values })).toThrow('This is not a label image');
  });
  it('refuses values that are not whole numbers', () => {
    expect(() => objectsOf({ width: 2, height: 1, values: [0, 0.5] })).toThrow('not whole numbers');
  });
  it('refuses a mask without background', () => {
    expect(() => objectsOf(grid('1122', '1122'))).toThrow('no background');
  });
});

describe('decodeMask', () => {
  it('reads a colour PNG, and the PNG this app saves (label in red and green)', async () => {
    const colour = await decodeMask(colourPng(TWO, (v) => [v * 60, 10, 200]));
    expect(objectsOf(colour).objects).toHaveLength(2);
    const own = await decodeMask(colourPng(TWO, (v) => [1, v, 0]));
    expect(objectsOf(own).objects).toHaveLength(2);
  });
  it('reads 16-bit label numbers from PNG and TIFF, without mixing up those that share a low or high byte', async () => {
    const big = { ...TWO, values: Int32Array.from(TWO.values, (v) => (v === 0 ? 0 : v === 1 ? 257 : 513)) };
    expect(Array.from((await decodeMask(png16(big))).values)).toEqual(Array.from(big.values));
    expect(Array.from((await decodeMask(tiff16(big))).values)).toEqual(Array.from(big.values));
  });
  it('refuses a TIFF of several images, and any other file', async () => {
    await expect(decodeMask(tiff16(TWO, 3))).rejects.toThrow('This file holds 3 images');
    await expect(decodeMask(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]).buffer)).rejects.toThrow('Use a mask saved as PNG or TIFF');
  });
});

describe('maskToGeoJSON', () => {
  it('gives one polygon per object', async () => {
    const r = await maskToGeoJSON(tiff16(TWO), 8, 4);
    expect(r.objects).toBe(2);
    expect((r.geojson.features[0] as any).geometry).toEqual({
      type: 'Polygon',
      coordinates: [[[1, 1], [3, 1], [3, 3], [1, 3], [1, 1]]],
    });
  });
  it('refuses a mask of another size, naming both sizes', async () => {
    await expect(maskToGeoJSON(tiff16(TWO), 16, 4)).rejects.toThrow(
      'This mask is 8 x 4 pixels, but the image is 16 x 4. They have to match.',
    );
  });
});
