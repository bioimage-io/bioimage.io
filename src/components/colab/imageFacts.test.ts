import { ngffFacts } from './imageFacts';

const axes = ['t', 'c', 'z', 'y', 'x'].map((name) => ({ name }));
const withUnit = (unit?: string) => ['t', 'c', 'z', 'y', 'x'].map((name) => ({ name, ...(name === 'x' || name === 'y' ? { unit } : {}) }));
const level = (path: string, scale: number[]) => ({ path, coordinateTransformations: [{ type: 'scale', scale }] });

it('reads channels, time points, slices and the pixel size', () => {
  const attrs = { multiscales: [{ axes: withUnit('micrometer'), datasets: [level('0', [1, 1, 5, 0.650123, 0.65]), level('1', [1, 1, 5, 1.3, 1.3])] }] };
  expect(ngffFacts(attrs, axes, { path: '0', shape: [93, 2, 5, 1024, 1344] }))
    .toEqual({ channels: 2, timePoints: 93, slices: 5, pixelSize: '0.65 × 0.65 µm' });
});

it('reads the newer layout, and a scale that stands over all levels', () => {
  const attrs = { ome: { multiscales: [{ axes: withUnit('nanometer'), coordinateTransformations: [{ type: 'scale', scale: [1, 1, 1, 10, 10] }], datasets: [level('s0', [1, 1, 1, 2, 3])] }] } };
  expect(ngffFacts(attrs, axes, { path: 'group/s0', shape: [1, 1, 1, 8, 8] }).pixelSize).toBe('30 × 20 nm');
});

it('leaves out what the image does not say', () => {
  const yx = [{ name: 'y' }, { name: 'x' }];
  // A scale without a unit is only how much smaller the level is.
  expect(ngffFacts({ multiscales: [{ axes: yx, datasets: [level('0', [1, 1])] }] }, yx, { path: '0', shape: [8, 8] }))
    .toEqual({ channels: undefined, timePoints: undefined, slices: undefined });
  expect(ngffFacts(undefined, yx, { path: '0', shape: [8, 8] }).pixelSize).toBeUndefined();
  expect(ngffFacts({ multiscales: 'x' }, yx, { path: '0', shape: [8, 8] }).pixelSize).toBeUndefined();
});
