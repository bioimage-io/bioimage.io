import VectorSource from 'ol/source/Vector';
import Feature from 'ol/Feature';
import { Polygon } from 'ol/geom';
import { findMaskAtCoordinate } from './useDrawInteraction';

/**
 * Draw Mask decides draw-or-expand from the mask under the stroke's START
 * point. These cases pin the three rules that decision rests on: a hole is
 * outside, every mask counts whatever its label, and of overlapping masks
 * the topmost (last created) wins. A control case asserts a point outside
 * every mask returns null, so a helper that always returned some mask fails.
 */

const square = (x0: number, y0: number, size: number) => [
  [x0, y0], [x0 + size, y0], [x0 + size, y0 + size], [x0, y0 + size], [x0, y0],
];

function mask(rings: number[][][], label = 'cell') {
  return new Feature({ geometry: new Polygon(rings), label });
}

describe('findMaskAtCoordinate', () => {
  it('returns the mask containing the point, and null outside every mask', () => {
    const source = new VectorSource();
    const a = mask([square(0, 0, 10)]);
    source.addFeature(a);
    expect(findMaskAtCoordinate(source, [5, 5])).toBe(a);
    expect(findMaskAtCoordinate(source, [50, 50])).toBeNull();
  });

  it('treats a point in a hole as outside the mask', () => {
    const source = new VectorSource();
    const ring = mask([square(0, 0, 30), square(10, 10, 10)]);
    source.addFeature(ring);
    expect(findMaskAtCoordinate(source, [15, 15])).toBeNull();
    expect(findMaskAtCoordinate(source, [5, 5])).toBe(ring);
  });

  it('counts a mask of any label', () => {
    const source = new VectorSource();
    const other = mask([square(0, 0, 10)], 'nucleus');
    source.addFeature(other);
    expect(findMaskAtCoordinate(source, [5, 5])).toBe(other);
  });

  it('picks the topmost (last created) of overlapping masks', () => {
    const source = new VectorSource();
    const lower = mask([square(0, 0, 20)]);
    const upper = mask([square(5, 5, 20)]);
    // Add the upper one first so insertion order and creation order differ.
    source.addFeature(upper);
    source.addFeature(lower);
    expect(findMaskAtCoordinate(source, [10, 10])).toBe(upper);
    expect(findMaskAtCoordinate(source, [2, 2])).toBe(lower);
  });

  it('skips the excluded feature (the live brush preview)', () => {
    const source = new VectorSource();
    const real = mask([square(0, 0, 20)]);
    const preview = mask([square(0, 0, 20)]);
    source.addFeature(real);
    source.addFeature(preview);
    expect(findMaskAtCoordinate(source, [5, 5], preview)).toBe(real);
  });

  it('with a label given, ignores masks of other labels (annotation is per image)', () => {
    const source = new VectorSource();
    const nucleus = mask([square(0, 0, 20)], 'nucleus');
    const er = mask([square(0, 0, 20)], 'er');
    source.addFeature(nucleus);
    source.addFeature(er);
    expect(findMaskAtCoordinate(source, [5, 5], null, 'nucleus')).toBe(nucleus);
    expect(findMaskAtCoordinate(source, [5, 5], null, 'golgi')).toBeNull();
    // Without a label every mask counts, as before.
    expect(findMaskAtCoordinate(source, [5, 5])).toBe(er);
  });
});
