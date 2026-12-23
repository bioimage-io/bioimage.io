import UPNG from 'upng-js';
import { decodeAnnotationPng } from './annotationMaskDecode';

/** Encode a label image the way the annotate page saves one (R high, G low). */
const encode = (labels: number[], width: number, height: number): ArrayBuffer => {
  const rgba = new Uint8Array(width * height * 4);
  labels.forEach((label, i) => {
    rgba[i * 4] = (label >> 8) & 0xff;
    rgba[i * 4 + 1] = label & 0xff;
    rgba[i * 4 + 3] = 255;
  });
  return UPNG.encode([rgba.buffer], width, height, 0);
};

describe('decodeAnnotationPng', () => {
  it('reads back the labels the annotate page wrote, including ones above 255', () => {
    const labels = [0, 1, 2, 0, 300, 300, 0, 65535];
    const out = decodeAnnotationPng(encode(labels, 4, 2));
    expect(out.width).toBe(4);
    expect(out.height).toBe(2);
    expect(Array.from(out.labels)).toEqual(labels);
  });
});
