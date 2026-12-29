import { weightsChange } from './weightsChange';

const model = (...sources: string[]) => ({
  weights: Object.fromEntries(sources.map((source, i) => [`format${i}`, { source }])),
});

it('sees new bytes in a weights file, wherever the yaml says it is', () => {
  const same = { published: model('./w.pt'), draft: model('./w.pt') };
  expect(weightsChange({ ...same, paths: ['w.pt'] })).toBe(true);
  expect(weightsChange({ published: model('weights/w.pt'), draft: model('weights/w.pt'), paths: ['w.pt'] })).toBe(true);
  expect(weightsChange({ ...same, paths: ['other.pt'], counted: ['other.pt'] })).toBe(true);
});

it('sees a yaml that points to another file, also when that file was there before', () => {
  expect(weightsChange({ published: model('w.pt'), draft: model('w2.pt'), paths: ['w2.pt'] })).toBe(true);
  expect(weightsChange({ published: model('w.pt'), draft: model('w2.pt'), paths: [] })).toBe(true);
  expect(weightsChange({ published: model('w.pt'), draft: model('w.pt', 'extra.onnx'), paths: [] })).toBe(true);
  expect(weightsChange({ published: model('w.pt', 'extra.onnx'), draft: model('w.pt'), paths: [] })).toBe(true);
});

it('sees the data file that belongs to an onnx file', () => {
  const onnx = { weights: { onnx: { source: 'm.onnx', external_data: { source: 'm.onnx.data' } } } };
  expect(weightsChange({ published: onnx, draft: onnx, paths: ['m.onnx.data'] })).toBe(true);
});

it('leaves everything else alone', () => {
  expect(weightsChange({ published: model('./w.pt'), draft: model('w.pt'), paths: ['README.md', 'new-w.pt'] })).toBe(false);
  expect(weightsChange({ published: {}, draft: null, paths: ['notes.txt'] })).toBe(false);
});
