import UPNG from 'upng-js';

/**
 * A saved annotation's PNG back to the instance label image it encodes.
 *
 * The annotate page writes each instance's label into the red and green
 * channels, high byte in red and low byte in green (exportAnnotation.ts), so
 * the label at a pixel is R * 256 + G and 0 is background. Read the same way
 * here, so the evaluation compares instances, not colours.
 */
export interface LabelImage {
  width: number;
  height: number;
  labels: Int32Array;
}

export function decodeAnnotationPng(buffer: ArrayBuffer): LabelImage {
  const img = UPNG.decode(buffer);
  const rgba = new Uint8Array(UPNG.toRGBA8(img)[0]);
  const labels = new Int32Array(img.width * img.height);
  for (let i = 0; i < labels.length; i += 1) {
    labels[i] = (rgba[i * 4] << 8) | rgba[i * 4 + 1];
  }
  return { width: img.width, height: img.height, labels };
}
