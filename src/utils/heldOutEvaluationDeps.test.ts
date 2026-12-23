import { makeEvaluationDeps, pictureFromCHW } from './heldOutEvaluationDeps';

/**
 * Review round 11: a run's checkpoint lives on the worker that trained it, so
 * both inferences go to the pinned training service (the user's own id when
 * set), the same handle the training calls use, not the default service.
 */
const mockPinned = { infer: jest.fn() };
const mockDefault = { infer: jest.fn() };
const pinnedCalls: any[] = [];
jest.mock('./trainingServicePin', () => ({
  resolvePinnedTrainingService: async () => ({
    infer: async (args: any) => {
      pinnedCalls.push(args);
      return [{ output: { _rtype: 'ndarray', _rvalue: new Uint8Array(new Int32Array([1, 0]).buffer), _rshape: [1, 2], _rdtype: 'int32' } }];
    },
  }),
}));
jest.mock('./microSamService', () => ({ resolveMicroSamService: async () => mockDefault }));
jest.mock('../components/colab/brokerApi', () => ({
  ...jest.requireActual('../components/colab/brokerApi'),
  getImageUrl: async () => ({ stem: 'a', read_url: 'https://example.invalid/a.ome.tif' }),
}));
jest.mock('../components/colab/datasetApi', () => ({
  ...jest.requireActual('../components/colab/datasetApi'),
  listAnnotationPairs: async () => [{ pngPath: 'label_cells/user-x/a_1.png' }],
  withStageRetry: async (fn: () => unknown) => fn(),
}));
jest.mock('./annotationMaskDecode', () => ({
  decodeAnnotationPng: () => ({ width: 2, height: 1, labels: Int32Array.from([1, 0]) }),
}));
jest.mock('../components/annotate/hooks/useHyphaService', () => ({
  ...jest.requireActual('../components/annotate/hooks/useHyphaService'),
  getImagePixelsCHW: async () => ({ chw: new Uint8Array(6), scaledW: 2, scaledH: 1 }),
}));

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

it('runs both models on the pinned training service, the run with its session id', async () => {
  global.fetch = (async () => ({ ok: true, arrayBuffer: async () => new ArrayBuffer(0) })) as any;
  const deps = makeEvaluationDeps({
    server: {},
    artifactManager: { get_file: async () => 'https://example.invalid/a_1.png' },
    artifactId: 'bioimage-io/annotation-abc',
    label: 'cells',
    modelType: 'cpsam',
  });
  await deps.segment('a', null);
  await deps.segment('a', 'run-1');
  expect(pinnedCalls).toHaveLength(2);
  expect(pinnedCalls[0]).not.toHaveProperty('session_id');
  expect(pinnedCalls[1]).toMatchObject({ session_id: 'run-1', model_type: 'cpsam' });
  expect(mockDefault.infer).not.toHaveBeenCalled();
  expect(mockPinned.infer).not.toHaveBeenCalled();
  // The picture is the pixels the model was given, whatever the file format.
  expect(await deps.picture!('a')).toMatchObject({ width: 2, height: 1 });
  expect(await deps.picture!('never-segmented')).toBeNull();
});

it('turns channel-first bytes into an opaque picture, stretched to full contrast', () => {
  // Two pixels, dim in every channel: red 10,20  green 10,20  blue 10,20.
  const p = pictureFromCHW([10, 20, 10, 20, 10, 20], 2, 1);
  expect(p.rgba).toHaveLength(8);
  expect([p.rgba[3], p.rgba[7]]).toEqual([255, 255]);
  expect(p.rgba[4]).toBeGreaterThan(p.rgba[0]);
  expect(p.rgba[4]).toBeGreaterThan(200);
});
