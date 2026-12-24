import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { useAnnotationStore } from '../store/annotationStore';
import { useHyphaStore } from '../store/hyphaStore';
import AnnotatePage from './AnnotatePage';

/**
 * The labels on the page itself, from its opening until the dataset's record
 * has answered, which is done by hand here. The label folders come at once and
 * sorted by name, the record has another order: nucleus, then dividing.
 */

let service: any;
/** One entry for every time the page asked for the dataset's record. */
let answers: { resolve: (index: any) => void; reject: (err: Error) => void }[];

jest.mock('../components/LoginButton', () => ({ __esModule: true, default: () => null }));
jest.mock('../components/annotate/hooks/useHyphaService', () => ({
  useHyphaService: () => ({
    service: mockService(), loading: false, error: null, cellposeAvailable: false, microSamAvailable: false,
    retry: () => {}, probeAvailability: () => {},
  }),
  maskDataToPolygons: () => [],
}));
const mockService = () => service;
const mockDecoder = {
  decodeBox: async () => null, reset: () => {}, setEmbeddingLoader: () => {}, decoderReady: false, loadedModelType: null,
  ensureSession: async () => {},
};
const mockKernel = { isReady: false, executeCode: null, requestKernel: () => {} };
jest.mock('../components/colab/KernelContext', () => ({ useSharedKernelIfAvailable: () => mockKernel }));
jest.mock('../components/annotate/hooks/useMicroSamDecoder', () => ({
  useMicroSamDecoder: () => mockDecoder,
}));
// jsdom has no canvas to draw the mask image on.
jest.mock('../components/annotate/exportAnnotation', () => ({
  ...jest.requireActual('../components/annotate/exportAnnotation'), renderInstanceSegmentationPNG: () => new Blob([]),
}));
jest.mock('../components/colab/datasetApi', () => ({
  ...jest.requireActual('../components/colab/datasetApi'),
  discoverLabelsWithStatus: async () => ({ labels: [{ name: 'dividing', description: '' }, { name: 'nucleus', description: '' }], listed: true }),
}));
jest.mock('../components/colab/imageSource', () => ({
  openImageSource: async (ref: string) => {
    return {
      width: 100, height: 100, close: () => {}, displayUrl: async () => `blob:${ref}`,
      getDrawable: async () => { throw new Error('no pixels'); }, levelForLongAxis: () => 0,
    };
  },
}));
jest.mock('../components/annotate/AnnotationViewer', () => ({
  __esModule: true,
  // As the real one: a new source for every image.
  default: ({ imageUrl, onVectorSourceReady }: any) => {
    const React_ = require('react');
    const Source = require('ol/source/Vector').default;
    const ref = React_.useRef(null);
    React_.useEffect(() => { ref.current = new Source(); }, [imageUrl]);
    React_.useEffect(() => { onVectorSourceReady(() => ref.current); }, [onVectorSourceReady]);
    return React_.createElement('div', { 'data-testid': 'viewer' }, imageUrl);
  },
}));

beforeEach(() => {
  useHyphaStore.setState({ artifactManager: {} } as any);
  (['log', 'info', 'warn', 'error'] as const).forEach((level) => jest.spyOn(console, level).mockImplementation(() => {}));
  localStorage.setItem('bioimage-annotation-tutorial-seen', '1');
  answers = [];
  service = {
    getDatasetIndex: () => new Promise((resolve, reject) => { answers.push({ resolve, reject }); }),
    getImageUrl: async (stem: string) => ({ stem, kind: 'file', read_url: stem }),
    getMyAnnotationUrl: async () => ({ exists: false }),
    getLabelExampleUrls: async () => [],
    getEmbeddingUrls: async () => { throw new Error('none'); },
    getSaveUrls: async () => ({ timestamp: '1', geojson_put_url: 'g', png_put_url: 'p' }),
  };
  global.fetch = (async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '' })) as any;
});
afterEach(() => jest.restoreAllMocks());

const record = { images: [{ stem: 'a' }], embeddings: {}, labels: [{ name: 'nucleus' }, { name: 'dividing' }], my_annotations: {}, role: 'annotator' };
const open = async (label = 'nucleus') => {
  render(
    <MemoryRouter initialEntries={[`/colab/annotate?session_id=annotation-a&label=${label}&image=a`]}>
      <AnnotatePage />
    </MemoryRouter>,
  );
  // The image is open and both labels are on screen, the record is still out.
  await waitFor(() => expect(screen.getByTestId('viewer')).toHaveTextContent('blob:a'), { timeout: 5000 });
  await screen.findByTestId('label-bar-row-dividing', {}, { timeout: 5000 });
  await waitFor(() => expect(answers).toHaveLength(1));
};
const answer = () => act(async () => { answers[0].resolve(record); });
const refuseOnce = () => act(async () => { answers[0].reject(new Error('The server did not answer.')); });
const press = (key: string) => fireEvent.keyDown(document.body, { key });
const chosen = () => useAnnotationStore.getState().activeLabel?.id;
const keys = () => screen.getAllByTestId(/^label-bar-row-/).map((row) => `${row.getAttribute('aria-keyshortcuts')} ${row.getAttribute('data-testid')!.slice('label-bar-row-'.length)}`);
jest.setTimeout(30_000);

it('chooses no label by key or click until the order is known, and says it is loading', async () => {
  await open();
  expect(keys()).toEqual(['null dividing', 'null nucleus']);
  press('1');
  expect(chosen()).toBe('nucleus');
  await userEvent.click(screen.getByTestId('label-bar-row-dividing'), { pointerEventsCheck: 0 });
  expect(chosen()).toBe('nucleus');
  expect(screen.getByTestId('label-bar-row-dividing')).toBeDisabled();
  expect(screen.getByTestId('label-bar-note')).toHaveTextContent('Loading labels...');

  await answer();
  expect(keys()).toEqual(['1 nucleus', '2 dividing']);
  expect(screen.queryByTestId('label-bar-note')).toBeNull();
  press('2');
  expect(chosen()).toBe('dividing');
});

it('goes on when the order cannot be read, says so, and keeps the numbers when it arrives after all', async () => {
  await open();
  await refuseOnce();
  expect(await screen.findByText(/^The order of the labels could not be read/)).toBeInTheDocument();
  expect(keys()).toEqual(['1 dividing', '2 nucleus']);
  press('1');
  expect(chosen()).toBe('dividing');

  // The tab comes back into view much later, and the page reads the record again.
  jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 60 * 60 * 1000);
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
  await waitFor(() => expect(answers).toHaveLength(2));
  await act(async () => { answers[1].resolve(record); });
  expect(keys()).toEqual(['1 dividing', '2 nucleus']);
  expect(chosen()).toBe('dividing');
});

it('keeps the label the link names chosen when the order arrives', async () => {
  await open('dividing');
  await answer();
  expect(chosen()).toBe('dividing');
  expect(screen.getByTestId('label-bar-row-dividing')).toHaveAttribute('aria-pressed', 'true');
});
