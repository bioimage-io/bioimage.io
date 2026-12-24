import React, { useRef } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import VectorSource from 'ol/source/Vector';
import { Label, useAnnotationStore } from '../../../store/annotationStore';
import FloatingBanners, { useBanners } from '../FloatingBanners';
import { useSavedMasks } from './useSavedMasks';

/** The question before a save and the second try, pressed as a user does. */

jest.mock('../../colab/brokerApi', () => ({
  ...jest.requireActual('../../colab/brokerApi'),
  withRetry: (fn: () => Promise<unknown>) => fn(),
}));

const label = (id: string): Label => ({ id, name: id.toUpperCase(), color: '#16a34a', guide: '', guideState: 'loaded' });
const LABELS = [label('cells'), label('nuclei')];
const FILE = {
  type: 'FeatureCollection',
  features: [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[0, 0], [5, 0], [5, 5], [0, 5], [0, 0]]] } }],
};

let down: Set<string>;
let read: string[];
let vs: VectorSource;
let guard: ReturnType<typeof useSavedMasks>;
let service: any;
const save = jest.fn();
const reopen = jest.fn();
const setLoading = jest.fn();

const Page: React.FC<{ opened?: boolean }> = ({ opened = true }) => {
  const { banners, addBanner, removeBanner } = useBanners();
  guard = useSavedMasks({
    service,
    waitForVectorSource: useRef(async () => vs).current,
    addBanner, removeBanner, setLoading,
    activeLabel: LABELS[0], labels: LABELS,
    imageLoadSeqRef: useRef(0),
    hasUnsavedRef: useRef(false),
    image: opened ? { stem: 'a', height: 100 } : null,
    pageRef: { current: { reopen, save } },
  });
  return <><FloatingBanners banners={banners} />{guard.dialog}</>;
};

beforeEach(() => {
  jest.clearAllMocks();
  (['log', 'error'] as const).forEach((level) => jest.spyOn(console, level).mockImplementation(() => {}));
  useAnnotationStore.setState({ undoStack: [], canUndo: false });
  down = new Set(['cells']);
  read = [];
  vs = new VectorSource();
  service = { getMyAnnotationUrl: jest.fn(async (_stem: string, l: string) => ({ exists: true, geojson_read_url: l })) };
  global.fetch = jest.fn(async (url: string) => {
    read.push(url);
    if (down.has(url)) throw new TypeError('Failed to fetch');
    return { ok: true, json: async () => FILE };
  }) as any;
});
afterEach(() => jest.restoreAllMocks());

const start = async (props = {}) => { render(<Page {...props} />); await act(async () => { await guard.restore('a', 100, 0); }); };
const press = (name: string) => userEvent.click(screen.getByRole('button', { name }));
const asks = async (labels: string[], agreed: string[] = []) => {
  let may: boolean | undefined;
  await act(async () => { may = await guard.mayWrite('a', labels, agreed); });
  return !may;
};
const masks = () => vs.getFeatures().map((f) => f.get('label')).sort();

it('Try again reads only what is missing, covers the page meanwhile, and takes its message away', async () => {
  await start();
  expect(masks()).toEqual(['nuclei']);
  down.clear();
  read = [];
  await press('Try again');
  await waitFor(() => expect(masks()).toEqual(['cells', 'nuclei']));
  expect(read).toEqual(['cells']);
  expect(setLoading.mock.calls).toEqual([[true], [false]]);
  expect(screen.queryByText(/Could not load/)).toBeNull();
});

it('asks only about the label that is not shown', async () => {
  await start();
  expect(await asks(['nuclei'])).toBe(false);
  expect(await asks(['cells', 'nuclei'])).toBe(true);
  expect(screen.getByText(/^Your saved masks for CELLS on this image are not shown here\./)).toBeInTheDocument();
});

it('Load saved masks loads them and saves nothing', async () => {
  await start();
  await asks(['cells']);
  down.clear();
  await press('Load saved masks');
  await waitFor(() => expect(masks()).toEqual(['cells', 'nuclei']));
  expect(save).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(await asks(['cells'])).toBe(false);
});

it('Save and replace saves, for the labels it named and no other', async () => {
  await start();
  await asks(['cells']);
  await press('Save and replace');
  expect(save.mock.calls).toEqual([[['cells']]]);
  expect(await asks(['cells'], ['cells'])).toBe(false);
  guard.readRef.current.delete('nuclei');
  expect(await asks(['cells', 'nuclei'], ['cells'])).toBe(true);
});

it.each([['Cancel', () => press('Cancel')], ['Escape', () => userEvent.keyboard('{Escape}')]])('%s neither saves nor loads', async (_name, leave) => {
  await start();
  await asks(['cells']);
  read = [];
  await leave();
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(save).not.toHaveBeenCalled();
  expect(read).toEqual([]);
});

it('forgets what was read, and the message, when another image opens', async () => {
  await start();
  expect(screen.getByText(/Could not load/)).toBeInTheDocument();
  act(() => guard.forget());
  expect(screen.queryByText(/Could not load/)).toBeNull();
  expect(await asks(['nuclei'])).toBe(true);
});

it('opens the image again when there is none to place the masks on', async () => {
  await start({ opened: false });
  read = [];
  await press('Try again');
  expect(reopen).toHaveBeenCalledTimes(1);
  expect(read).toEqual([]);
});

it('after a save knows what is stored, and drops a read of what was there before', async () => {
  down.clear();
  let deliver: () => void = () => {};
  service.getMyAnnotationUrl.mockImplementation((_stem: string, l: string) => (l === 'nuclei'
    ? new Promise((resolve) => { deliver = () => resolve({ exists: true, geojson_read_url: l }); })
    : Promise.resolve({ exists: false })));
  render(<Page />);
  let reading: Promise<void>;
  await act(async () => { reading = guard.restore('a', 100, 0); await Promise.resolve(); });
  act(() => { guard.readRef.current.set('nuclei', 'as written'); guard.saved(); });
  await act(async () => { deliver(); await reading; });
  expect(vs.getFeatures()).toHaveLength(0);
  expect(guard.readRef.current.get('nuclei')).toBe('as written');
  expect(await asks(['nuclei'])).toBe(false);
});
