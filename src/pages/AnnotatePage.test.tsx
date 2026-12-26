import React from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import Feature from 'ol/Feature';
import { Polygon } from 'ol/geom';
import VectorSource from 'ol/source/Vector';
import { useHyphaStore } from '../store/hyphaStore';
import AnnotatePage from './AnnotatePage';

/**
 * The page itself, with stand-ins for the service, the image reader and the
 * map: what is on screen, and whether work on it is safe, when the next image
 * waits on the provider's computer or cannot be opened.
 */

let service: any;
let index: any;
/** Stem to what the service answers. Files are there unless named here. */
let waits: Record<string, boolean>;
let broken: Set<string>;
let canvas: VectorSource | null;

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
const mockMark = jest.fn();
jest.mock('../components/colab/labelExamples', () => ({ markMySave: (...args: any[]) => mockMark(...args) }));
jest.mock('../components/colab/datasetApi', () => ({
  ...jest.requireActual('../components/colab/datasetApi'),
  discoverLabelsWithStatus: async () => ({ labels: [{ name: 'cells', description: '' }], listed: true }),
}));
jest.mock('../components/colab/imageSource', () => ({
  openImageSource: async (ref: string) => {
    if (mockBroken().has(ref)) throw new Error('This file is no image.');
    return {
      width: 100, height: 100, close: () => {}, displayUrl: async () => `blob:${ref}`,
      getDrawable: async () => { throw new Error('no pixels'); }, levelForLongAxis: () => 0,
    };
  },
}));
const mockBroken = () => broken;
jest.mock('../components/annotate/AnnotationViewer', () => ({
  __esModule: true,
  // As the real one: a new source for every image.
  default: ({ imageUrl, onVectorSourceReady, onImageLayerReady, onSamBox }: any) => {
    mockViewer.boxed = onSamBox;
    const React_ = require('react');
    const Source = require('ol/source/Vector').default;
    const ref = React_.useRef(null);
    React_.useEffect(() => { ref.current = new Source(); mockSetCanvas(ref.current); }, [imageUrl]);
    React_.useEffect(() => { onVectorSourceReady(() => ref.current); }, [onVectorSourceReady]);
    React_.useEffect(() => { onImageLayerReady?.(() => mockViewer.layer); }, [onImageLayerReady]);
    return React_.createElement('div', { 'data-testid': 'viewer' }, imageUrl);
  },
}));
/** What the page hands to the map, and the layer it paints on. */
const mockViewer: { boxed: any; layer: any } = { boxed: null, layer: null };
const mockSetCanvas = (vs: VectorSource) => { canvas = vs; };

const confirm = jest.fn();
beforeEach(() => {
  useHyphaStore.setState({ artifactManager: {} } as any);
  (['log', 'info', 'warn', 'error'] as const).forEach((level) => jest.spyOn(console, level).mockImplementation(() => {}));
  localStorage.setItem('bioimage-annotation-tutorial-seen', '1');
  waits = {};
  broken = new Set();
  canvas = null;
  confirm.mockReset().mockReturnValue(true);
  window.confirm = confirm;
  index = { images: [], embeddings: {}, labels: [{ name: 'cells' }], my_annotations: {}, role: 'annotator' };
  service = {
    getDatasetIndex: async () => ({ ...index }),
    getImageUrl: async (stem: string) => (stem in waits
      ? { stem, kind: 'pending', online: waits[stem] }
      : { stem, kind: 'file', read_url: stem }),
    requestPendingImage: async (stem: string) => ({ state: 'pending', online: waits[stem] }),
    getMyAnnotationUrl: async () => ({ exists: false }),
    getLabelExampleUrls: async () => [],
    getEmbeddingUrls: async () => { throw new Error('none'); },
    getSaveUrls: async () => ({ timestamp: '1', geojson_put_url: 'g', png_put_url: 'p' }),
  };
  global.fetch = (async () => ({ ok: true, status: 200, json: async () => ({}), text: async () => '' })) as any;
});
afterEach(() => jest.restoreAllMocks());

const Where = () => <p data-testid="where">{useLocation().pathname}</p>;
const open = (image?: string, more = '') => render(
  <MemoryRouter initialEntries={[`/colab/annotate?session_id=annotation-a&label=cells${image ? `&image=${image}` : ''}${more}`]}>
    <AnnotatePage />
    <Where />
  </MemoryRouter>,
);
const button = (name: string | RegExp) => screen.findByRole('button', { name }, { timeout: 5000 });
const shown = (stem: string) => waitFor(() => expect(screen.getByTestId('viewer')).toHaveTextContent(`blob:${stem}`), { timeout: 5000 });
const notLoading = () => waitFor(() => expect(screen.queryByText('Loading image...')).toBeNull(), { timeout: 5000 });
const draw = () => act(() => {
  canvas!.addFeature(new Feature({ geometry: new Polygon([[[0, 0], [9, 0], [9, 9], [0, 0]]]), label: 'cells' }));
});
const masks = () => canvas!.getFeatures().length;
const leavingAsks = () => {
  const e = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
};
jest.setTimeout(30_000);

it('leaves no endless spinner when the first image waits and the user stops', async () => {
  index.pending_images = [{ stem: 'w', online: true }];
  waits.w = true;
  open();
  await userEvent.click(await button('Stop waiting'));
  expect(await screen.findByText('No Image to Open Now')).toBeInTheDocument();
  await notLoading();
  await button('Browse images');
  delete waits.w;
  await userEvent.click(await button('Try again'));
  await shown('w');
});

it('says so when the first image is on a computer that is not connected, and lists it', async () => {
  index.pending_images = [{ stem: 'w', online: false }];
  index.images = [{ stem: 'a' }];
  index.my_annotations = { cells: { a: { latest_ts: '1' } } };
  open();
  expect(await screen.findByText(/You have annotated every uploaded image for "cells"\. 1 image is on the provider's computer/)).toBeInTheDocument();
  await userEvent.click(await button('Browse images'));
  expect(await screen.findByText("Not uploaded, the provider's computer is not connected")).toBeInTheDocument();
  await userEvent.click(screen.getByText('a'));
  await shown('a');
});

it.each([['waits', () => { waits.b = false; }], ['cannot be opened', () => { broken.add('b'); }]])(
  'keeps the saved masks on screen when the next image %s, and asks before new work is dropped', async (_what, fail) => {
    index.images = [{ stem: 'a' }, { stem: 'b' }];
    fail();
    open('a');
    await shown('a');
    await notLoading();
    draw();
    expect(leavingAsks()).toBe(true);
    index.my_annotations = { cells: { a: { latest_ts: '1' } } };
    await userEvent.click(await button('Save Annotation'));
    await screen.findByText(/not connected now|This file is no image/, {}, { timeout: 5000 });
    await notLoading();
    await shown('a');
    expect(masks()).toBe(1);
    expect(leavingAsks()).toBe(false);

    draw();
    expect(leavingAsks()).toBe(true);
    if (!('b' in waits)) return;
    confirm.mockReturnValue(false);
    delete waits.b;
    await userEvent.click(await button('Try again'));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(masks()).toBe(2);
    confirm.mockReturnValue(true);
    await userEvent.click(await button('Try again'));
    await shown('b');
    expect(masks()).toBe(0);
  },
);

it('counts work on the second image as unsaved too', async () => {
  index.images = [{ stem: 'a' }, { stem: 'b' }];
  open('a');
  await shown('a');
  await notLoading();
  index.my_annotations = { cells: { a: { latest_ts: '1' } } };
  await userEvent.click(await button('Save Annotation'));
  await shown('b');
  await notLoading();
  expect(leavingAsks()).toBe(false);
  draw();
  expect(leavingAsks()).toBe(true);
});

/** Image a annotated and saved, and "All Images Annotated" on screen. */
const finished = async () => {
  written = [];
  global.fetch = (async (url: string, init?: any) => {
    if (init?.method === 'PUT' && url === 'g') written.push(JSON.parse(await textOf(init.body)).features.length);
    return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
  }) as any;
  index.images = [{ stem: 'a' }];
  open('a');
  await shown('a');
  await notLoading();
  draw();
  index.my_annotations = { cells: { a: { latest_ts: '1' } } };
  await userEvent.click(await button('Save Annotation'));
  await screen.findByText('All Images Annotated', {}, { timeout: 5000 });
};
let written: number[];
const textOf = (blob: Blob) => new Promise<string>((resolve) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result as string);
  reader.readAsText(blob);
});

it.each([['waits', () => { waits.b = false; }], ['cannot be opened', () => { broken.add('b'); }]])(
  'stores nothing empty when a new image %s after everything was annotated', async (_what, fail) => {
    await finished();
    expect(written).toEqual([1]);
    index.images = [{ stem: 'a' }, { stem: 'b' }];
    fail();
    await userEvent.click(await button('Check for new images'));
    await screen.findByText(/not connected now|This file is no image/, {}, { timeout: 5000 });
    await notLoading();
    expect(screen.getByText('All Images Annotated')).toBeInTheDocument();
    // Behind the card, but a keyboard still reaches it.
    screen.getByRole('button', { name: 'Save Annotation', hidden: true }).click();
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 300)); });
    expect(written).not.toContain(0);
  },
);

it('shows one card at a time, in both directions', async () => {
  await finished();
  index.pending_images = [{ stem: 'w', online: false }];
  await userEvent.click(await button('Check for new images'));
  expect(await screen.findByText('No Image to Open Now')).toBeInTheDocument();
  expect(screen.queryByText('All Images Annotated')).toBeNull();
  index.pending_images = [];
  await userEvent.click(await button('Try again'));
  expect(await screen.findByText('All Images Annotated')).toBeInTheDocument();
  expect(screen.queryByText('No Image to Open Now')).toBeNull();
});

it('tries the image of the link again, not the next one', async () => {
  index.images = [{ stem: 'a' }];
  waits.w = false;
  open('w');
  await screen.findByText('No Image to Open Now', {}, { timeout: 5000 });
  delete waits.w;
  await userEvent.click(await button('Try again'));
  await shown('w');
});

it('puts the saved masks on the canvas on screen when an image is opened from the card', async () => {
  await finished();
  const stored = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[0, 0], [9, 0], [9, 9], [0, 0]]] } }] };
  // Answers at once, before the new viewer has made its canvas.
  service.getMyAnnotationUrl = async () => ({ exists: true, geojson_read_url: 'g' });
  global.fetch = (async (_url: string, init?: any) => {
    if (init?.method === 'PUT') written.push(-1);
    return { ok: true, status: 200, json: async () => stored, text: async () => '' };
  }) as any;
  const old = canvas;
  await userEvent.click(await button('Browse images'));
  await userEvent.click(within(await screen.findByRole('dialog')).getByText('a'));
  await shown('a');
  await waitFor(() => expect(canvas).not.toBe(old));
  await waitFor(() => expect(masks()).toBe(1), { timeout: 5000 });
  await notLoading();
  expect(leavingAsks()).toBe(false);
});

describe('drawing an example of a label', () => {
  const start = async () => {
    index.images = [{ stem: 'a' }, { stem: 'b' }];
    open('a', '&example=1');
    await shown('a');
    await notLoading();
  };
  beforeEach(() => mockMark.mockReset());
  const where = () => screen.getByTestId('where').textContent;

  it('says what it is for, makes the save an example, and goes back to the dataset', async () => {
    mockMark.mockResolvedValue([]);
    await start();
    expect(await screen.findByText('Draw an example of cells, then save. Annotators will see it.')).toBeInTheDocument();
    draw();
    await userEvent.click(await button('Save Annotation'));
    await waitFor(() => expect(where()).toBe('/colab/annotation-a'), { timeout: 5000 });
    expect(mockMark.mock.calls[0].slice(2)).toEqual(['bioimage-io/annotation-a', 'cells', 'a', '1']);
  });

  it('saves nothing and stays when nothing is drawn', async () => {
    await start();
    await userEvent.click(await button('Save Annotation'));
    expect(await screen.findByText('Draw the example of cells first, then save.')).toBeInTheDocument();
    await shown('a');
    expect(mockMark).not.toHaveBeenCalled();
  });

  it('says that the annotation is saved when it could not become an example', async () => {
    mockMark.mockRejectedValue(new Error('too_many_examples'));
    await start();
    draw();
    await userEvent.click(await button('Save Annotation'));
    expect(await screen.findByText(/^The annotation is saved, but it is not an example yet\. This label already has 3 examples/, {}, { timeout: 5000 })).toBeInTheDocument();
    expect(where()).toBe('/colab/annotate');
    expect(masks()).toBe(1);
    expect(leavingAsks()).toBe(false);
  });

  const saveUrls = () => jest.spyOn(service, 'getSaveUrls');

  it('tries again to make it an example at the next save, without storing it twice', async () => {
    mockMark.mockRejectedValueOnce(new Error('timeout')).mockResolvedValue([]);
    await start();
    const stored = saveUrls();
    draw();
    await userEvent.click(await button('Save Annotation'));
    await screen.findByText(/Could not change the examples\. Try again\./, {}, { timeout: 5000 });
    await userEvent.click(await button('Save Annotation'));
    await waitFor(() => expect(where()).toBe('/colab/annotation-a'), { timeout: 5000 });
    expect(mockMark.mock.calls.map((c) => c[5])).toEqual(['1', '1']);
    expect(stored).toHaveBeenCalledTimes(1);
  });

  it('makes no example of a drawing that was taken back', async () => {
    mockMark.mockRejectedValue(new Error('timeout'));
    await start();
    draw();
    await userEvent.click(await button('Save Annotation'));
    await screen.findByText(/it is not an example yet/, {}, { timeout: 5000 });
    act(() => canvas!.clear());
    await userEvent.click(await button('Save Annotation'));
    expect(await screen.findByText('Draw the example of cells first, then save.', {}, { timeout: 5000 })).toBeInTheDocument();
    expect(mockMark).toHaveBeenCalledTimes(1);
  });

  it('still saves another label after the example was refused', async () => {
    mockMark.mockRejectedValue(new Error('too_many_examples'));
    await start();
    const stored = saveUrls();
    draw();
    await userEvent.click(await button('Save Annotation'));
    await screen.findByText(/it is not an example yet/, {}, { timeout: 5000 });
    act(() => { canvas!.addFeature(new Feature({ geometry: new Polygon([[[20, 0], [29, 0], [29, 9], [20, 0]]]), label: 'nuclei' })); });
    await userEvent.click(await button('Save Annotation'));
    await waitFor(() => expect(stored.mock.calls.map((c: any) => c[1])).toEqual(['cells', 'nuclei']), { timeout: 5000 });
    await waitFor(() => expect(leavingAsks()).toBe(false));
  });

  it('stores the rest and makes the example when the second label failed at first', async () => {
    mockMark.mockResolvedValue([]);
    await start();
    draw();
    act(() => { canvas!.addFeature(new Feature({ geometry: new Polygon([[[20, 0], [29, 0], [29, 9], [20, 0]]]), label: 'nuclei' })); });
    const stored = saveUrls();
    stored.mockImplementation((async (_stem: string, label: string) => {
      if (label === 'nuclei' && stored.mock.calls.length === 2) throw new Error('storage is down');
      return { timestamp: label, geojson_put_url: 'g', png_put_url: 'p' };
    }) as any);
    await userEvent.click(await button('Save Annotation'));
    await screen.findByText('Failed to save annotation', {}, { timeout: 5000 });
    expect(mockMark).not.toHaveBeenCalled();
    await userEvent.click(await button('Save Annotation'));
    await waitFor(() => expect(where()).toBe('/colab/annotation-a'), { timeout: 5000 });
    expect(mockMark.mock.calls.map((c) => c[5])).toEqual(['cells']);
  });

  it('is nothing the page does without being asked to', async () => {
    index.images = [{ stem: 'a' }];
    open('a');
    await shown('a');
    await notLoading();
    draw();
    index.my_annotations = { cells: { a: { latest_ts: '1' } } };
    await userEvent.click(await button('Save Annotation'));
    await screen.findByText('All Images Annotated', {}, { timeout: 5000 });
    expect(mockMark).not.toHaveBeenCalled();
  });
});

it('stores masks that were there before in the colour of the label', async () => {
  const colours: string[][] = [];
  await finished();
  global.fetch = (async (url: string, init?: any) => {
    if (init?.method === 'PUT' && url === 'g') colours.push(JSON.parse(await textOf(init.body)).features.map((f: any) => f.properties.edge_color));
    return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
  }) as any;
  delete index.my_annotations.cells;
  index.images = [{ stem: 'b' }];
  await userEvent.click(await button('Check for new images'));
  await shown('b');
  await notLoading();
  act(() => { canvas!.addFeature(new Feature({ geometry: new Polygon([[[0, 0], [9, 0], [9, 9], [0, 0]]]), label: 'cells', edge_color: '#9ca3af', face_color: '#9ca3af' })); });
  index.my_annotations = { cells: { b: { latest_ts: '1' } } };
  await userEvent.click(await button('Save Annotation'));
  await waitFor(() => expect(colours).toEqual([['#e69f00']]), { timeout: 5000 });
});

it('goes to the image before and after this one, and asks before new work is dropped', async () => {
  index.images = [{ stem: 'a' }, { stem: 'b' }, { stem: 'c' }];
  open('b');
  await shown('b');
  await notLoading();
  await userEvent.click(await button('Next image'));
  await shown('c');
  await notLoading();
  expect(await button('Next image')).toHaveAttribute('aria-disabled', 'true');
  draw();
  confirm.mockReturnValue(false);
  await userEvent.click(await button('Previous image'));
  expect(confirm).toHaveBeenCalledTimes(1);
  await shown('c');
  confirm.mockReturnValue(true);
  await userEvent.click(await button('Previous image'));
  await shown('b');
  expect(screen.getByTestId('annotate-image-name')).toHaveTextContent('b');
});

it('takes the mark of a label that is not in the image, and stores it', async () => {
  written = [];
  global.fetch = (async (url: string, init?: any) => {
    if (init?.method === 'PUT' && url === 'g') written.push(JSON.parse(await textOf(init.body)).features.length);
    return { ok: true, status: 200, json: async () => ({}), text: async () => '' };
  }) as any;
  index.images = [{ stem: 'a' }, { stem: 'b' }];
  open('a');
  await shown('a');
  await notLoading();
  await userEvent.click(screen.getByLabelText('No cells in this image'));
  index.my_annotations = { cells: { a: { latest_ts: '1' } } };
  await userEvent.click(await button('Save Annotation'));
  await shown('b');
  expect(written).toEqual([0]);
  await notLoading();
  await waitFor(() => expect(screen.getByLabelText('No cells in this image')).not.toBeChecked());
});

describe('work that is still running when another image is opened', () => {
  const later = <T,>() => { let arrive!: (v: T) => void; const answer = new Promise<T>((r) => { arrive = r; }); return { answer, arrive }; };
  const next = async () => { await userEvent.click(await button('Next image')); };
  const start = async () => {
    index.images = [{ stem: 'a' }, { stem: 'b' }, { stem: 'c' }];
    open('a');
    await shown('a');
    await notLoading();
  };
  const settle = () => act(async () => { await new Promise((r) => { setTimeout(r, 100); }); });

  it.each([[true, 0], [false, 1]])('puts the mask of a box on no other image (another image opened: %s)', async (leaves, expected) => {
    const mask = later<any>();
    const decode = jest.spyOn(mockDecoder, 'decodeBox').mockReturnValue(mask.answer);
    await start();
    act(() => { mockViewer.boxed([0, 0, 9, 9]); });
    if (leaves) { await next(); await shown('b'); await notLoading(); }
    await act(async () => { mask.arrive([{ label: 1, coordinates: [[[0, 0], [9, 0], [9, 9], [0, 0]]] }]); });
    await settle();
    expect(decode).toHaveBeenCalled();
    expect(masks()).toBe(expected);
  });

  it.each([[true, 0], [false, 1]])('paints the contrast of one image on no other (another image opened: %s)', async (leaves, painted) => {
    const done = later<void>();
    let say: any;
    const kernel = mockKernel as any;
    Object.assign(kernel, { isReady: true, executeCode: async (code: string, on: any) => { if (/CLAHE_RESULT/.test(code)) { say = on.onOutput; await done.answer; } } });
    const setSource = jest.fn();
    mockViewer.layer = { getSource: () => ({ getProjection: () => null, getImageExtent: () => [0, 0, 1, 1] }), setSource };
    global.fetch = (async () => ({ ok: true, blob: async () => ({ arrayBuffer: async () => new ArrayBuffer(2) }) })) as any;
    try {
      await start();
      await userEvent.click(await button('Enhance Contrast'));
      await userEvent.click(await button(/^Apply/));
      await waitFor(() => expect(say).toBeDefined());
      if (leaves) { await next(); await shown('b'); await notLoading(); }
      say({ type: 'stdout', content: 'CLAHE_RESULT:AAAA' });
      await act(async () => { done.arrive(); });
      await settle();
      expect(setSource).toHaveBeenCalledTimes(painted);
    } finally {
      Object.assign(kernel, { isReady: false, executeCode: null });
      mockViewer.layer = null;
    }
  });

  it('keeps the image the user picked when a save goes on to the next one', async () => {
    await start();
    const list = later<void>();
    const read = service.getDatasetIndex;
    service.getDatasetIndex = async () => { await list.answer; return read(); };
    // Nothing was drawn, so there is nothing to store and nothing covers the page.
    await userEvent.click(await button('Save Annotation'));
    await next();
    await shown('b');
    index.my_annotations = { cells: { a: { latest_ts: '1' }, b: { latest_ts: '1' } } };
    await act(async () => { list.arrive(); });
    await settle();
    await shown('b');
  });

  it('opens no other image while this one is being stored', async () => {
    await start();
    const address = later<any>();
    service.getSaveUrls = () => address.answer;
    draw();
    await userEvent.click(await button('Save Annotation'));
    await next();
    await settle();
    await shown('a');
    expect(confirm).not.toHaveBeenCalled();
    await act(async () => { address.arrive({ timestamp: '1', geojson_put_url: 'g', png_put_url: 'p' }); });
  });
});

it('asks before the mark of a label that is not in the image is lost', async () => {
  index.images = [{ stem: 'a' }, { stem: 'b' }];
  open('a');
  await shown('a');
  await notLoading();
  await userEvent.click(screen.getByLabelText('No cells in this image'));
  confirm.mockReturnValue(false);
  await userEvent.click(await button('Next image'));
  expect(confirm).toHaveBeenCalledTimes(1);
  await shown('a');
  expect(screen.getByLabelText('No cells in this image')).toBeChecked();
});

it('counts the images that wait for their upload, after the others', async () => {
  index.images = [{ stem: 'a' }];
  index.pending_images = [{ stem: 'w', online: true }];
  open('a');
  await shown('a');
  await notLoading();
  await userEvent.click(await button(/Show image details/));
  expect(screen.getByRole('dialog', { name: 'Image details' })).toHaveTextContent('1 of 2');
  await userEvent.keyboard('{Escape}');
  await userEvent.click(await button('Next image'));
  await shown('w');
});
