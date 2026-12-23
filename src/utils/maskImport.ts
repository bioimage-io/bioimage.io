import UPNG from 'upng-js';

/**
 * A mask image file turned into one outline per object.
 *
 * Every connected area of one flat colour, or of one number, is an object, and
 * black or 0 is background. That reads the usual kinds alike: a label image
 * (each object its own number), a colour mask that reuses colours for objects
 * that do not touch, a black and white mask, and the PNG this app saves.
 */
export interface RawMask {
  width: number;
  height: number;
  /** One value per pixel; 0 is background. */
  values: ArrayLike<number>;
}

export interface MaskObject {
  /** Closed ring along the pixel edges, x right and y down from the top left. */
  ring: [number, number][];
  area: number;
}

/** Areas below this many pixels are stray marks, not objects. */
export const MIN_OBJECT_AREA = 4;

const colourKeys = (rgba: ArrayLike<number>, n: number): Int32Array => {
  const out = new Int32Array(n);
  for (let i = 0; i < n; i += 1) {
    // Fully transparent is background, whatever colour it hides.
    out[i] = rgba[i * 4 + 3] === 0 ? 0 : (rgba[i * 4] << 16) | (rgba[i * 4 + 1] << 8) | rgba[i * 4 + 2];
  }
  return out;
};

export function decodePngMask(buffer: ArrayBuffer): RawMask {
  const img = UPNG.decode(buffer);
  const n = img.width * img.height;
  // 16-bit grey holds label numbers above 255, which the 8-bit route would cut.
  if ((img as any).ctype === 0 && img.depth === 16) {
    const bytes = new Uint8Array(img.data as unknown as ArrayBuffer);
    const values = new Int32Array(n);
    for (let i = 0; i < n; i += 1) values[i] = (bytes[i * 2] << 8) | bytes[i * 2 + 1];
    return { width: img.width, height: img.height, values };
  }
  return { width: img.width, height: img.height, values: colourKeys(new Uint8Array(UPNG.toRGBA8(img)[0]), n) };
}

async function decodeTiffMask(buffer: ArrayBuffer): Promise<RawMask> {
  const { fromArrayBuffer } = await import('geotiff');
  const tiff = await fromArrayBuffer(buffer);
  const pages = await tiff.getImageCount();
  if (pages > 1) throw new Error(`This file holds ${pages} images. Upload one mask at a time.`);
  const image = await tiff.getImage();
  const bands = (await image.readRasters()) as unknown as ArrayLike<number>[];
  const width = image.getWidth();
  const height = image.getHeight();
  if (bands.length < 3) return { width, height, values: bands[0] };
  const n = width * height;
  const rgba = new Uint8Array(n * 4);
  for (let i = 0; i < n; i += 1) {
    for (let c = 0; c < 3; c += 1) rgba[i * 4 + c] = bands[c][i];
    rgba[i * 4 + 3] = bands.length > 3 ? bands[3][i] : 255;
  }
  return { width, height, values: colourKeys(rgba, n) };
}

/** Told by the file's first bytes, since a name or type can be wrong. */
export async function decodeMask(buffer: ArrayBuffer): Promise<RawMask> {
  const b = new Uint8Array(buffer.slice(0, 4));
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return decodePngMask(buffer);
  if ((b[0] === 0x49 && b[1] === 0x49) || (b[0] === 0x4d && b[1] === 0x4d)) return decodeTiffMask(buffer);
  throw new Error('Use a mask saved as PNG or TIFF, or a GeoJSON file.');
}

/**
 * The outline of the area `inside` describes, starting from its topmost,
 * leftmost pixel. It walks the edges BETWEEN pixels with the area on its right,
 * so filling the outline gives back exactly the same pixels. Holes are filled.
 */
function traceOutline(inside: (x: number, y: number) => boolean, x0: number, y0: number): [number, number][] {
  const step = [[1, 0], [0, 1], [-1, 0], [0, -1]];
  // For each direction, the pixel ahead on the right and ahead on the left.
  const right = [[0, 0], [-1, 0], [-1, -1], [0, -1]];
  const left = [[0, -1], [0, 0], [-1, 0], [-1, -1]];
  const ring: [number, number][] = [[x0, y0]];
  let x = x0;
  let y = y0;
  let d = 0;
  do {
    x += step[d][0];
    y += step[d][1];
    let turn = 0;
    if (!inside(x + right[d][0], y + right[d][1])) turn = 1;
    else if (inside(x + left[d][0], y + left[d][1])) turn = 3;
    if (turn) {
      ring.push([x, y]);
      d = (d + turn) % 4;
    }
  } while (x !== x0 || y !== y0 || d !== 0);
  return ring;
}

export function objectsOf(mask: RawMask): { objects: MaskObject[]; specks: number } {
  const { width, height, values } = mask;
  const n = width * height;
  const region = new Int32Array(n);
  const stack = new Int32Array(n);
  const objects: MaskObject[] = [];
  const areas: number[] = [];
  let background = false;
  let id = 0;
  for (let i = 0; i < n; i += 1) {
    const v = values[i];
    if (!Number.isInteger(v) || v < 0) {
      throw new Error('This is not a label image: its values are not whole numbers from 0 up.');
    }
    if (v === 0) background = true;
    if (v === 0 || region[i] !== 0) continue;
    id += 1;
    const own = id;
    let area = 0;
    let top = 0;
    region[i] = own;
    stack[top] = i;
    top += 1;
    while (top > 0) {
      top -= 1;
      const p = stack[top];
      area += 1;
      const px = p % width;
      const next = [px > 0 ? p - 1 : -1, px < width - 1 ? p + 1 : -1, p - width, p + width];
      for (const q of next) {
        if (q >= 0 && q < n && region[q] === 0 && values[q] === v) {
          region[q] = own;
          stack[top] = q;
          top += 1;
        }
      }
    }
    areas.push(area);
    if (area >= MIN_OBJECT_AREA) {
      const at = (x: number, y: number) => x >= 0 && y >= 0 && x < width && y < height && region[y * width + x] === own;
      objects.push({ ring: traceOutline(at, i % width, Math.floor(i / width)), area });
    }
  }
  if (areas.length === 0) throw new Error('This mask is empty: every pixel is background.');
  // A photo, or a mask with blended edges, falls apart into areas of a few
  // pixels, and has them everywhere. A label image is mostly whole objects.
  areas.sort((a, b) => a - b);
  if (areas[Math.floor(areas.length / 2)] < MIN_OBJECT_AREA) {
    throw new Error(
      'This is not a label image: most of its areas are only a few pixels. Use a mask where each object has one flat colour or number.',
    );
  }
  if (!background) {
    throw new Error('This mask has no background. Leave the pixels around the objects black, or 0.');
  }
  return { objects, specks: areas.length - objects.length };
}

export interface ImportedMask {
  geojson: { type: 'FeatureCollection'; features: object[] };
  objects: number;
  specks: number;
}

/** Decode a mask file for an image of `width` x `height`, or throw a sentence that says why not. */
export async function maskToGeoJSON(buffer: ArrayBuffer, width: number, height: number): Promise<ImportedMask> {
  const mask = await decodeMask(buffer);
  if (mask.width !== width || mask.height !== height) {
    throw new Error(
      `This mask is ${mask.width} x ${mask.height} pixels, but the image is ${width} x ${height}. They have to match.`,
    );
  }
  const { objects, specks } = objectsOf(mask);
  return {
    geojson: {
      type: 'FeatureCollection',
      features: objects.map((o) => ({
        type: 'Feature',
        properties: {},
        geometry: { type: 'Polygon', coordinates: [o.ring] },
      })),
    },
    objects: objects.length,
    specks,
  };
}
