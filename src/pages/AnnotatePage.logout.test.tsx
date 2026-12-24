import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import Feature from 'ol/Feature';
import { Polygon } from 'ol/geom';
import VectorSource from 'ol/source/Vector';
import { useHyphaStore } from '../store/hyphaStore';
import { resetBrokerServiceCache } from '../components/colab/brokerApi';
import AnnotatePage from './AnnotatePage';

/**
 * A logout on the annotate page, over the real page, its real connection hook,
 * the real calls to the annotation service and the real store. The page has a
 * connection of its own, so it has to notice the logout by itself. Only the
 * server, the image reader and the map are stand-ins.
 */
const mockConnect = jest.fn();
jest.mock('hypha-rpc', () => ({
  hyphaWebsocketClient: { connectToServer: (...a: unknown[]) => mockConnect(...a) },
}));
jest.mock('../components/LoginButton', () => ({ __esModule: true, default: () => <button>Login</button>, hasSavedToken: () => false }));
const mockKernel = { isReady: false, executeCode: null, requestKernel: () => {} };
jest.mock('../components/colab/KernelContext', () => ({ useSharedKernelIfAvailable: () => mockKernel }));
const mockDecoder = {
  decodeBox: async () => null, reset: () => {}, setEmbeddingLoader: () => {}, decoderReady: false, loadedModelType: null,
  ensureSession: async () => {},
};
jest.mock('../components/annotate/hooks/useMicroSamDecoder', () => ({ useMicroSamDecoder: () => mockDecoder }));
// jsdom has no canvas to draw the mask image on.
jest.mock('../components/annotate/exportAnnotation', () => ({
  ...jest.requireActual('../components/annotate/exportAnnotation'), renderInstanceSegmentationPNG: () => new Blob([]),
}));
jest.mock('../components/colab/datasetApi', () => ({
  ...jest.requireActual('../components/colab/datasetApi'),
  discoverLabelsWithStatus: async () => ({ labels: [{ name: 'cells', description: '' }], listed: true }),
}));
jest.mock('../components/colab/imageSource', () => ({
  openImageSource: async (ref: string) => ({
    width: 100, height: 100, close: () => {}, displayUrl: async () => `blob:${ref}`,
    getDrawable: async () => { throw new Error('no pixels'); }, levelForLongAxis: () => 0,
  }),
}));
let canvas: VectorSource | null = null;
const mockSetCanvas = (vs: VectorSource) => { canvas = vs; };
jest.mock('../components/annotate/AnnotationViewer', () => ({
  __esModule: true,
  default: ({ imageUrl, onVectorSourceReady }: any) => {
    const React_ = require('react');
    const Source = require('ol/source/Vector').default;
    const ref = React_.useRef(null);
    React_.useEffect(() => { ref.current = new Source(); mockSetCanvas(ref.current); }, [imageUrl]);
    React_.useEffect(() => { onVectorSourceReady(() => ref.current); }, [onVectorSourceReady]);
    return React_.createElement('div', { 'data-testid': 'viewer' }, imageUrl);
  },
}));

let isPublic = false;
/** Who asked for addresses to save to, and got them. */
const saved: string[] = [];
/** A connection acts as the user whose token it was made with, else as nobody. */
const serverFor = ({ token }: { token?: string } = {}) => {
  let closed = false;
  const refuse = (needs: string) => {
    throw new Error(`PermissionError: User 'anonymous' has role 'public' on 'x'; '${needs}' or higher is required`);
  };
  const calls: Record<string, () => Promise<unknown>> = {
    get_dataset: async () => (token ? { role: 'owner', labels: [{ name: 'cells' }] } : refuse('annotator')),
    get_dataset_index: async () => (token || isPublic
      ? { images: [{ stem: 'a' }], embeddings: {}, labels: [{ name: 'cells' }], my_annotations: {}, role: token ? 'owner' : 'public' }
      : refuse('public')),
    get_image_url: async () => ({ stem: 'a', kind: 'file', read_url: 'a' }),
    get_my_annotation_url: async () => ({ exists: false }),
    get_save_urls: async () => {
      if (!token) refuse('annotator');
      saved.push(token!);
      return { timestamp: '1', geojson_put_url: 'g', png_put_url: 'p' };
    },
    get_embedding_urls: async () => { throw new Error('none'); },
  };
  // As the real client: a service found once is asked over the connection it
  // was found with, and a closed connection answers and finds nothing.
  const broker = Object.fromEntries(Object.entries(calls).map(([name, call]) => [
    name,
    async () => { if (closed) throw new Error('Connection is closed'); return call(); },
  ]));
  return {
    config: { user: token ? { id: 'u', email: 'u@x' } : { id: 'anonymous' }, workspace: 'ws' },
    disconnect: async () => { closed = true; },
    getService: async (id: string) => {
      if (closed) throw new Error('Connection is closed');
      if (/annotation-broker/.test(id)) return broker;
      if (/artifact-manager/.test(id)) return {};
      throw new Error('Service not found');
    },
  };
};

const saveButton = () => screen.queryByRole('button', { name: /Save Annotation/ });
const openAndDraw = async () => {
  render(
    <MemoryRouter initialEntries={['/colab/annotate?session_id=annotation-a&label=cells&image=a']}>
      <AnnotatePage />
    </MemoryRouter>,
  );
  await waitFor(() => expect(screen.getByTestId('viewer')).toHaveTextContent('blob:a'), { timeout: 5000 });
  // Opening an image ends with its saved masks on an empty canvas.
  await waitFor(() => expect(screen.queryByText('Loading image...')).toBeNull(), { timeout: 5000 });
  await act(async () => { await new Promise((r) => { setTimeout(r, 500); }); });
  act(() => {
    canvas!.addFeature(new Feature({ geometry: new Polygon([[[0, 0], [9, 0], [9, 9], [0, 0]]]), label: 'cells' }));
  });
  await waitFor(() => expect(saveButton()).toBeEnabled());
  expect(canvas!.getFeatures()).toHaveLength(1);
};
/** As the account menu does it. */
const logOut = async () => {
  localStorage.removeItem('token');
  localStorage.removeItem('tokenExpiry');
  await act(async () => { await useHyphaStore.getState().logout(); });
};

jest.setTimeout(30_000);
beforeEach(async () => {
  (['log', 'info', 'warn', 'error'] as const).forEach((level) => jest.spyOn(console, level).mockImplementation(() => {}));
  localStorage.setItem('bioimage-annotation-tutorial-seen', '1');
  localStorage.setItem('token', 't');
  localStorage.setItem('tokenExpiry', new Date(Date.now() + 3600e3).toISOString());
  resetBrokerServiceCache();
  canvas = null;
  saved.length = 0;
  mockConnect.mockImplementation(async (config: any) => serverFor(config));
  global.fetch = (async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '' })) as any;
  await act(async () => { await useHyphaStore.getState().connect({ server_url: 'https://x', token: 't' }); });
});
afterEach(async () => {
  await act(async () => { await useHyphaStore.getState().logout(); });
  jest.restoreAllMocks();
});

it('withholds a private dataset after a logout', async () => {
  isPublic = false;
  await openAndDraw();
  expect(screen.queryByText('Log in to continue')).toBeNull();
  await logOut();
  expect(await screen.findByText('Log in to continue', {}, { timeout: 5000 })).toBeInTheDocument();
  expect(saveButton()).toBeNull();
  expect(screen.queryByRole('button', { name: /Draw Mask/ })).toBeNull();
});

it('keeps a public dataset and the drawing, but stores nothing for the user who logged out', async () => {
  isPublic = true;
  await openAndDraw();
  const connections = mockConnect.mock.calls.length;
  await logOut();
  await waitFor(() => expect(mockConnect.mock.calls.length).toBeGreaterThan(connections));
  // Time enough for the new connection to be refused, as a private dataset is.
  await act(async () => { await new Promise((r) => { setTimeout(r, 3000); }); });
  await waitFor(() => expect(saveButton()).toBeEnabled());
  expect(screen.queryByText('Log in to continue')).toBeNull();
  expect(canvas!.getFeatures()).toHaveLength(1);
  await userEvent.click(saveButton()!);
  expect(await screen.findByText('Log in to continue', {}, { timeout: 5000 })).toBeInTheDocument();
  expect(saved).toEqual([]);
  // Still there for when they are back.
  expect(canvas!.getFeatures()).toHaveLength(1);
});
