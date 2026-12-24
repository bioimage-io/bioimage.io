import React from 'react';
import { act, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import DatasetOverview from '../colab/DatasetOverview';
import { KernelProvider } from '../colab/KernelContext';
import TrainingPage from './TrainingPage';
import { setTrainingServiceOverride } from '../../utils/trainingServicePin';

/**
 * From a dataset to a run, over the two real pages: the dataset page makes a
 * data split, the Train page asks for everything else.
 *
 * Both pages are mounted in one router, unmocked, so a click on one arrives on
 * the other. `KernelContext` is real too: the published Train page once went
 * blank because a view on it needed a kernel provider that no route supplied,
 * and tests that stubbed the kernel stayed green. The Train page is therefore
 * mounted WITHOUT a provider here, as in the app.
 *
 * Everything stubbed below is data: the broker, the artifact layer, the
 * training service and the Hypha store.
 */

const OWNER = { id: 'github|1', email: 'owner@example.org' };
const ALIAS = 'annotation-abc';
const ARTIFACT = `bioimage-io/${ALIAS}`;
const LABEL = 'cells';
// One object each, as in the app: a new one per render would read everything again.
const SERVER = {};
const MANAGER = {};

const mockGetDataset = jest.fn();
const mockGetDatasetIndex = jest.fn();
const mockGetTrainingUrls = jest.fn();
// The whole training page mounts in every case here, and on a busy machine it
// can take longer than the default second to show the next state.
configure({ asyncUtilTimeout: 8000 });
jest.setTimeout(30000);

// null: no answer yet, so the page shows its own list of models.
const mockCapabilities = { value: null as unknown };
beforeEach(() => { mockCapabilities.value = null; });
const mockListSplits = jest.fn();
const mockGetSplit = jest.fn();
const mockCreateSplit = jest.fn();
const mockStart = jest.fn();
const mockSetCheckpoint = jest.fn();
const mockDiscoverLabels = jest.fn();
const mockListImages = jest.fn();
const mockLabelTotals = jest.fn();
const mockAnnotatedStems = jest.fn();

jest.mock('../colab/brokerApi', () => ({
  ...jest.requireActual('../colab/brokerApi'),
  getDataset: (...a: unknown[]) => mockGetDataset(...a),
  getDatasetIndex: (...a: unknown[]) => mockGetDatasetIndex(...a),
  getTrainingUrls: (...a: unknown[]) => mockGetTrainingUrls(...a),
  listSplits: (...a: unknown[]) => mockListSplits(...a),
  getSplit: (...a: unknown[]) => mockGetSplit(...a),
  createSplit: (...a: unknown[]) => mockCreateSplit(...a),
  setSplitCheckpoint: (...a: unknown[]) => mockSetCheckpoint(...a),
}));

// The dialog's own steps are tested elsewhere; here only what follows them.
jest.mock('../colab/DeleteArtifactModal', () => ({
  __esModule: true,
  default: ({ onLabelDeleteSuccess }: { onLabelDeleteSuccess?: () => void }) => (
    <button onClick={onLabelDeleteSuccess}>stub: label deleted</button>
  ),
}));

jest.mock('../colab/datasetApi', () => ({
  ...jest.requireActual('../colab/datasetApi'),
  discoverLabels: (...a: unknown[]) => mockDiscoverLabels(...a),
  discoverLabelsWithStatus: async (...a: unknown[]) => ({ labels: await mockDiscoverLabels(...a), listed: true }),
  listImages: (...a: unknown[]) => mockListImages(...a),
  getLabelTotals: (...a: unknown[]) => mockLabelTotals(...a),
  getAnnotatedStems: (...a: unknown[]) => mockAnnotatedStems(...a),
}));

// Runs and exported models that could be continued from.
const mockSessions = { value: {} as Record<string, unknown> };
const mockExports = { value: [] as unknown[] };
beforeEach(() => { mockSessions.value = {}; mockExports.value = []; });
jest.mock('../../utils/trainingServicePin', () => ({
  ...jest.requireActual('../../utils/trainingServicePin'),
  resolvePinnedTrainingService: async () => ({
    list_training_sessions: async () => mockSessions.value,
    start_training: (...a: unknown[]) => mockStart(...a),
  }),
}));
jest.mock('../../utils/finetuneCheckpoints', () => ({
  ...jest.requireActual('../../utils/finetuneCheckpoints'),
  listExportedCheckpoints: async () => mockExports.value,
}));

jest.mock('../../hooks/useTrainingCapabilities', () => ({
  useTrainingCapabilities: () => ({ capabilities: mockCapabilities.value, loading: false, error: null }),
}));

jest.mock('../../hooks/useTrainingWorkers', () => ({
  ...jest.requireActual('../../hooks/useTrainingWorkers'),
  useTrainingWorkers: () => ({ workers: [], loading: false, error: null, refresh: jest.fn() }),
}));

// The page is auth-gated on the global connection state, so the store has to
// report a settled, connected session or `FinetunePage` renders its
// "Restoring Session" spinner and nothing below it ever mounts.
jest.mock('../../store/hyphaStore', () => ({
  useHyphaStore: () => ({
    server: {},
    user: { id: 'github|1', email: 'owner@example.org' },
    artifactManager: {},
    isConnected: true,
    isConnecting: false,
  }),
}));

// jsdom implements no layout, so scrollIntoView is absent from Element. The
// view scrolls the selected row into view once its list arrives, and without
// this the tree throws AFTER the data lands, which reads as "the feature is
// missing" rather than "the page crashed".
beforeAll(() => {
  Element.prototype.scrollIntoView = jest.fn();
});

beforeEach(() => {
  jest.clearAllMocks();
  const labels = [{ name: LABEL, description: '' }];
  mockGetDataset.mockResolvedValue({
    artifact_id: ARTIFACT,
    owner: OWNER,
    managers: [{ id: 'github|m0' }],
    annotators: [],
    public: false,
    labels,
    role: 'owner',
    access_requests: [],
  });
  mockGetDatasetIndex.mockResolvedValue({ images: [] });
  mockGetTrainingUrls.mockResolvedValue([]);
  mockDiscoverLabels.mockResolvedValue(labels);
  mockListImages.mockResolvedValue([
    { stem: 'a', format: 'tif' },
    { stem: 'b', format: 'tif' },
  ]);
  mockLabelTotals.mockResolvedValue({
    annotatedStems: new Set(['a']),
    totalAnnotations: 1,
    // Required on LabelTotals and always constructed by the real call.
    // Omitting it made the view throw on render, which looks exactly like a
    // page-blanking production crash and is not one. A fixture that cannot
    // occur is not evidence.
    perStemCounts: { a: 1 },
  });
  mockAnnotatedStems.mockResolvedValue(new Set(['a']));
  mockListSplits.mockResolvedValue([]);
  mockGetSplit.mockResolvedValue(null);
});

const Where = () => {
  const { pathname, search } = useLocation();
  return <output data-testid="where">{pathname + search}</output>;
};
/** What the page says, without the address the probe above prints. */
const page = () => document.body.textContent!.replace(where()!, '');
const where = () => screen.getByTestId('where').textContent;
const app = (address: string, extra: React.ReactNode = null) =>
  render(
    <MemoryRouter initialEntries={[address]}>
      <Where />
      {extra}
      <Routes>
        <Route
          path="/colab/:alias"
          element={
            <KernelProvider>
              <DatasetOverview artifactId={ARTIFACT} server={SERVER} user={OWNER} artifactManager={MANAGER} />
            </KernelProvider>
          }
        />
        <Route path="/training/*" element={<TrainingPage />} />
      </Routes>
    </MemoryRouter>,
  );
const splitView = (label = LABEL) => app(`/colab/${ALIAS}?view=split&label=${label}`);
const trainPage = (search = '') => app(`/training/${ALIAS}/finetune${search}`);

/** The two answers of the broker for one saved split. */
const summary = (name = 'saved', over: object = {}) =>
  ({ name, label: LABEL, n_train: 1, n_test: 0, ratio: 0.8, checkpoint: null, ...over });
const doc = (name = 'saved', over: object = {}) =>
  ({ name, label: LABEL, train: ['a'], test: [], ratio: 0.8, annotation_counts: { a: 1 }, history: [], checkpoint: null, ...over });

/** The two buttons of the dataset page, and what the second says while it cannot be used. */
describe('the way from the dataset page to the Train page', () => {
  const next = () => screen.findByRole('button', { name: 'Continue to training' });
  const split = () => screen.getByTestId('data-split');
  const hint = () => screen.queryByTestId('continue-hint');
  const settled = async () => {
    app(`/colab/${ALIAS}`);
    const button = await next();
    await waitFor(() => expect(button).toHaveAccessibleDescription('Create a data split first'));
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(hint()).toBeNull();
    expect(split()).not.toHaveAttribute('data-highlighted');
    return button;
  };
  const shown = () => {
    expect(hint()).toHaveTextContent('Create a data split first');
    expect(split()).toHaveAttribute('data-highlighted', 'true');
    expect(split()).toHaveTextContent('Create data split');
  };

  it('says "Create a data split first" on hover, and points at that button', async () => {
    const button = await settled();
    await userEvent.hover(button);
    shown();
    await userEvent.unhover(button);
    expect(hint()).toBeNull();
    expect(split()).not.toHaveAttribute('data-highlighted');
  });

  it('says it on keyboard focus, and Escape hides it', async () => {
    const button = await settled();
    act(() => button.focus());
    shown();
    await userEvent.keyboard('{Escape}');
    expect(hint()).toBeNull();
  });

  it('says it on a tap, goes nowhere, and a tap elsewhere hides it', async () => {
    const button = await settled();
    // A touch screen gives no hover, and Safari gives the button no focus.
    fireEvent.click(button);
    shown();
    expect(where()).toBe(`/colab/${ALIAS}`);
    fireEvent.pointerDown(document.body);
    expect(hint()).toBeNull();
  });

  it('opens the Train page once there is a split', async () => {
    mockListSplits.mockResolvedValue([summary()]);
    app(`/colab/${ALIAS}`);
    const button = await next();
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'false'));
    expect(split()).toHaveTextContent('Data splits (1)');
    await userEvent.click(button);
    expect(await screen.findByLabelText('Data split')).toBeInTheDocument();
    expect(where()).toBe(`/training/${ALIAS}/finetune`);
  });

  it('lets someone through when the splits could not be read, and the Train page says so', async () => {
    mockListSplits.mockRejectedValue(new Error('The list is not readable.'));
    app(`/colab/${ALIAS}`);
    const button = await next();
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'false'));
    await userEvent.click(button);
    expect(await screen.findByText(/Could not read the data splits. The list is not readable./)).toBeInTheDocument();
    mockListSplits.mockResolvedValue([summary()]);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByLabelText('Data split')).toBeInTheDocument();
  });

  it('is enabled by saving a split, with no reload, and hands that split over', async () => {
    const stems = ['a', 'b', 'c', 'd', 'e'];
    mockListImages.mockResolvedValue(stems.map((stem) => ({ stem, format: 'tif' })));
    mockAnnotatedStems.mockResolvedValue(new Set(stems));
    mockCreateSplit.mockImplementation(async (_s, _a, label, name, train, test) => doc(name, { label, train, test }));
    mockGetSplit.mockImplementation(async (_s, _a, _label, name) => doc(name));
    await settled();
    await userEvent.click(split());
    expect(where()).toBe(`/colab/${ALIAS}?view=split&label=${LABEL}`);
    const button = await next();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    await userEvent.hover(button);
    expect(hint()).toHaveTextContent('Create a data split first');
    expect(screen.getByTestId('save-split-frame')).toHaveAttribute('data-highlighted', 'true');
    await userEvent.unhover(button);
    await userEvent.click(await screen.findByRole('button', { name: /^a is unused/i }));
    await userEvent.click(screen.getByRole('button', { name: 'Create data split' }));
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'false'));
    // Back on the dataset page it is enabled as well.
    await userEvent.click(screen.getByRole('button', { name: /back/i }));
    expect(await screen.findByTestId('data-split')).toHaveTextContent('Data splits (1)');
    expect(await next()).toHaveAttribute('aria-disabled', 'false');
    mockListSplits.mockResolvedValue([summary('default')]);
    await userEvent.click(split());
    const again = await next();
    await waitFor(() => expect(again).toHaveAttribute('aria-disabled', 'false'));
    await userEvent.click(again);
    expect(where()).toBe(`/training/${ALIAS}/finetune?label=${LABEL}&split=default`);
  });

  it.each(['hover', 'focus'] as const)('points at the button also when the reason changes during %s', async (how) => {
    let arrive: (v: unknown) => void = () => {};
    mockListSplits.mockReturnValue(new Promise((r) => { arrive = r; }));
    app(`/colab/${ALIAS}`);
    const button = await next();
    if (how === 'hover') await userEvent.hover(button);
    else act(() => button.focus());
    expect(hint()).toHaveTextContent('Looking for data splits...');
    expect(split()).not.toHaveAttribute('data-highlighted');
    await act(async () => { arrive([]); });
    shown();
  });

  it('is disabled again when the label with the only split is deleted', async () => {
    mockListSplits.mockResolvedValue([summary()]);
    app(`/colab/${ALIAS}`);
    const button = await next();
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'false'));
    mockListSplits.mockResolvedValue([]);
    await userEvent.click(await screen.findByRole('button', { name: `Delete label "${LABEL}"` }));
    await userEvent.click(await screen.findByRole('button', { name: 'stub: label deleted' }));
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'true'));
    expect(split()).toHaveTextContent('Create data split');
  });

  it('does not leave unsaved changes to a split behind', async () => {
    mockListSplits.mockResolvedValue([summary('saved')]);
    mockGetSplit.mockResolvedValue(doc('saved', { train: ['b'] }));
    splitView();
    const button = await next();
    await waitFor(() => expect(button).toHaveAttribute('aria-disabled', 'false'));
    await userEvent.click(screen.getByRole('button', { name: /^a is unused/i }));
    expect(button).toHaveAccessibleDescription('Save your changes to the split first');
    expect(button).toHaveAttribute('aria-disabled', 'true');
  });
});

describe('the dataset page', () => {
  it('has no model, parameter or service setting where a split is made', async () => {
    mockCapabilities.value = { models: [{ model_type: 'cpsam', backend: 'cellpose', family: 'cellpose', size: 'base', trainable: true }] };
    splitView();
    // Anchors: the panel is there.
    expect(await screen.findByRole('button', { name: 'Create data split' })).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: /auto-distribute/i })).toBeInTheDocument();
    expect(page()).not.toMatch(/Trainer|Run it on|Start from|Base model|Advanced|epochs|Cellpose|micro-SAM/i);
  });

  it('asks which label when the address names none, and takes the only one', async () => {
    app(`/colab/${ALIAS}?view=split`);
    await waitFor(() => expect(where()).toBe(`/colab/${ALIAS}?view=split&label=${LABEL}`));
    expect(await screen.findByRole('button', { name: 'Create data split' })).toBeInTheDocument();
  });

  it('lets the user choose between labels', async () => {
    mockDiscoverLabels.mockResolvedValue([{ name: LABEL, description: '' }, { name: 'other', description: '' }]);
    app(`/colab/${ALIAS}?view=split`);
    const dialog = (await screen.findByRole('heading', { name: 'Choose a label' })).closest('div.fixed') as HTMLElement;
    await userEvent.click(await within(dialog).findByRole('button', { name: /^other/ }));
    await waitFor(() => expect(where()).toBe(`/colab/${ALIAS}?view=split&label=other`));
  });

  it('says so for a label that is not there, and falls back to no other', async () => {
    splitView('nuclei');
    expect(await screen.findByTestId('split-label-missing')).toHaveTextContent(/nuclei/);
    expect(mockListSplits).not.toHaveBeenCalledWith(expect.anything(), ARTIFACT, LABEL);
  });

  it('control: says nothing for one that is', async () => {
    splitView();
    await screen.findByRole('button', { name: 'Create data split' });
    expect(screen.queryByTestId('split-label-missing')).toBeNull();
  });
});

describe('the Train page', () => {
  const NUCLEI = summary('first', { label: 'nuclei', n_train: 7, n_test: 2 });
  const picker = () => screen.findByLabelText('Data split') as Promise<HTMLSelectElement>;
  const chosen = (s: HTMLSelectElement) => s.selectedOptions[0].textContent;
  const cpsam = { model_type: 'cpsam', backend: 'cellpose', family: 'cellpose', size: 'base', trainable: true };
  beforeEach(() => {
    mockCapabilities.value = { models: [cpsam], parameters: [] };
    mockGetDatasetIndex.mockResolvedValue({ images: [], labels: [{ name: LABEL }, { name: 'nuclei' }] });
    mockGetTrainingUrls.mockImplementation(async (_s, _a, label, name) => ({
      train: [{ stem: 'a', image_url: `https://x/${label}/${name}.png`, geojson_url: '' }],
      test: [{ stem: 'b', image_url: 'https://x/val.png', geojson_url: '' }],
    }));
    mockStart.mockResolvedValue({ session_id: 's9', status: 'PREPARING' });
    mockSetCheckpoint.mockResolvedValue({});
    setTrainingServiceOverride('x/y:model-finetune');
  });
  afterEach(() => setTrainingServiceOverride(null));

  it('says one sentence without a split, and its button opens the split part of the dataset page', async () => {
    trainPage();
    const box = await screen.findByTestId('no-split');
    expect(box.querySelectorAll('p')).toHaveLength(1);
    expect(box).toHaveTextContent('Training needs a data split, and this dataset has none yet.');
    expect(screen.queryByRole('button', { name: 'Start training' })).toBeNull();
    await userEvent.click(within(box).getByRole('link', { name: 'Create a data split' }));
    await waitFor(() => expect(where()).toBe(`/colab/${ALIAS}?view=split&label=${LABEL}`));
    expect(await screen.findByRole('button', { name: /auto-distribute/i })).toBeInTheDocument();
  });

  it('does not call it none while the splits are still loading', async () => {
    mockListSplits.mockReturnValue(new Promise(() => {}));
    trainPage();
    expect(await screen.findByText('Looking for data splits...')).toBeInTheDocument();
    expect(screen.queryByTestId('no-split')).toBeNull();
  });

  it('offers every saved split of every label, and starts a run with exactly the one picked', async () => {
    mockListSplits.mockResolvedValue([summary(), NUCLEI]);
    trainPage();
    const select = await picker();
    expect(within(select).getByRole('option', { name: 'cells: saved' })).toBeInTheDocument();
    // Nothing is picked for the user when there is a choice.
    expect(select.value).toBe('');
    const start = screen.getByRole('button', { name: 'Start training' });
    expect(start).toBeDisabled();
    await userEvent.selectOptions(select, within(select).getByRole('option', { name: 'nuclei: first' }));
    expect(where()).toBe(`/training/${ALIAS}/finetune?label=nuclei&split=first`);
    await userEvent.click(await screen.findByRole('button', { name: 'Base' }));
    await waitFor(() => expect(start).toBeEnabled());
    await userEvent.click(start);
    await waitFor(() => expect(mockStart).toHaveBeenCalledTimes(1));
    expect(mockStart.mock.calls[0][0]).toMatchObject({
      model_type: 'cpsam',
      label: `${ALIAS}/nuclei`,
      train_images: ['https://x/nuclei/first.png'],
    });
    await waitFor(() => expect(mockSetCheckpoint).toHaveBeenCalled());
    expect(mockSetCheckpoint.mock.calls[0].slice(1, 4)).toEqual([ARTIFACT, 'nuclei', 'first']);
  });

  describe('links from before the split had its own page', () => {
    beforeEach(() => mockListSplits.mockResolvedValue([summary(), summary('second'), NUCLEI]));

    it('a label alone picks its split when it has one', async () => {
      trainPage('?label=nuclei');
      expect(chosen(await picker())).toBe('nuclei: first');
    });

    it('a label with several splits asks', async () => {
      trainPage(`?label=${LABEL}`);
      expect((await picker()).value).toBe('');
    });

    it('label, split and model are all taken over, and the run can start', async () => {
      trainPage('?label=nuclei&split=first&model=cpsam');
      expect(chosen(await picker())).toBe('nuclei: first');
      await waitFor(() => expect(screen.getByRole('button', { name: 'Start training' })).toBeEnabled());
    });

    it('a link that names a model starts from that model, not from the last run of the split', async () => {
      const run = { session_id: '2026-01-01-000000-aaaaaaaa', model_type: 'cpsam', backend: 'cellpose', status: 'COMPLETED', checkpoint_available: true };
      mockSessions.value = { a: run };
      mockListSplits.mockResolvedValue([summary('saved', { checkpoint: { session_id: run.session_id, model_type: 'cpsam' } })]);
      trainPage(`?label=${LABEL}&split=saved&model=cpsam`);
      const start = await screen.findByRole('button', { name: 'Start training' });
      await waitFor(() => expect(screen.getByRole('button', { name: 'Previous run' })).toBeEnabled());
      await waitFor(() => expect(start).toBeEnabled());
      await userEvent.click(start);
      await waitFor(() => expect(mockStart).toHaveBeenCalled());
      expect(mockStart.mock.calls[0][0]).not.toHaveProperty('resume_session_id');
    });

    it('control: without a model in the address it goes on from that run', async () => {
      const run = { session_id: '2026-01-01-000000-aaaaaaaa', model_type: 'cpsam', backend: 'cellpose', status: 'COMPLETED', checkpoint_available: true };
      mockSessions.value = { a: run };
      mockListSplits.mockResolvedValue([summary('saved', { checkpoint: { session_id: run.session_id, model_type: 'cpsam' } })]);
      trainPage(`?label=${LABEL}&split=saved`);
      const start = await screen.findByRole('button', { name: 'Start training' });
      await screen.findByRole('option', { name: /aaaa/ });
      await waitFor(() => expect(start).toBeEnabled());
      await userEvent.click(start);
      await waitFor(() => expect(mockStart).toHaveBeenCalled());
      expect(mockStart.mock.calls[0][0]).toMatchObject({ resume_session_id: run.session_id });
    });

    it('a run to continue from is kept, also when the service does not list it', async () => {
      trainPage('?label=nuclei&split=first&model=cpsam&resume=2026-01-01-000000-cccccccc');
      const start = await screen.findByRole('button', { name: 'Start training' });
      await waitFor(() => expect(start).toBeEnabled());
      await userEvent.click(start);
      await waitFor(() => expect(mockStart).toHaveBeenCalled());
      expect(mockStart.mock.calls[0][0]).toMatchObject({ resume_session_id: '2026-01-01-000000-cccccccc' });
    });

    it('a second link in the same tab is taken over whole, not only its split', async () => {
      mockCapabilities.value = { models: [cpsam, { ...cpsam, model_type: 'vit_b_lm', backend: 'microsam', family: 'lm' }], parameters: [] };
      app(
        `/training/${ALIAS}/finetune?label=${LABEL}&split=saved&model=vit_b_lm`,
        <Link to={`/training/${ALIAS}/finetune?label=nuclei&split=first&model=cpsam&resume=RUN`}>second link</Link>,
      );
      expect(chosen(await picker())).toBe('cells: saved');
      await userEvent.click(screen.getByText('second link'));
      await waitFor(async () => expect(chosen(await picker())).toBe('nuclei: first'));
      const start = screen.getByRole('button', { name: 'Start training' });
      await waitFor(() => expect(start).toBeEnabled());
      await userEvent.click(start);
      await waitFor(() => expect(mockStart).toHaveBeenCalled());
      expect(mockStart.mock.calls[0][0]).toMatchObject({ label: `${ALIAS}/nuclei`, model_type: 'cpsam', resume_session_id: 'RUN' });
    });

    it('a picked base model stays when another split is picked, on the page and in the address', async () => {
      const last = { session_id: '2026-01-01-000000-aaaaaaaa', model_type: 'cpsam', backend: 'cellpose', status: 'COMPLETED', checkpoint_available: true };
      mockSessions.value = { a: last };
      mockListSplits.mockResolvedValue([summary(), { ...NUCLEI, checkpoint: { session_id: last.session_id, model_type: 'cpsam' } }]);
      trainPage(`?label=${LABEL}&split=saved`);
      const select = await picker();
      await userEvent.click(await screen.findByRole('button', { name: 'Base' }));
      await userEvent.selectOptions(select, within(select).getByRole('option', { name: /^nuclei: first/ }));
      const params = new URLSearchParams(where()!.split('?')[1]);
      expect(Object.fromEntries(params)).toEqual({ label: 'nuclei', split: 'first', model: 'cpsam' });
      const start = screen.getByRole('button', { name: 'Start training' });
      await waitFor(() => expect(screen.getByRole('button', { name: 'Previous run' })).toBeEnabled());
      await waitFor(() => expect(start).toBeEnabled());
      await userEvent.click(start);
      await waitFor(() => expect(mockStart).toHaveBeenCalled());
      expect(mockStart.mock.calls[0][0]).toMatchObject({ model_type: 'cpsam', label: `${ALIAS}/nuclei` });
      expect(mockStart.mock.calls[0][0]).not.toHaveProperty('resume_session_id');
    });

    it('a split that is gone is named, and nothing can be started', async () => {
      trainPage(`?label=${LABEL}&split=gone&model=cpsam`);
      expect(await screen.findByText(`The split "gone" for "${LABEL}" is not in this dataset. Pick another one.`)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Start training' })).toBeDisabled();
    });
  });
});

/**
 * The split list takes seconds to load, and Auto-distribute works before it
 * does. When the list arrived, the page opened the first saved split and laid
 * the unsaved choices over it, so saving would have added images to a split a
 * model was already trained on.
 */
describe('choices made while the saved splits are still loading', () => {
  const TRAINED = { name: 'trained-split', label: LABEL, checkpoint: { session_id: 's1', model_type: 'cpsam' } };
  const lateSplits = () => {
    let arrive: (v: unknown) => void = () => {};
    mockListSplits.mockReturnValue(new Promise((r) => { arrive = r; }));
    mockGetSplit.mockResolvedValue({ ...TRAINED, train: ['b'], test: [] });
    return () => act(async () => { arrive([TRAINED]); });
  };
  const picker = () => screen.getByRole('option', { name: '+ New split' }).closest('select') as HTMLSelectElement;

  it('stay on the new split when the list arrives', async () => {
    const arrive = lateSplits();
    splitView();
    await userEvent.click(await screen.findByRole('button', { name: /auto-distribute/i }));
    await arrive();
    expect(await screen.findByRole('option', { name: 'trained-split (trained)' })).toBeInTheDocument();
    expect(picker().value).toBe('__new__');
  });

  it('control: with nothing started, the saved split opens as before', async () => {
    const arrive = lateSplits();
    splitView();
    await screen.findByRole('button', { name: /auto-distribute/i });
    await arrive();
    await waitFor(() => expect(picker().value).toBe('trained-split'));
  });

  it('stay on the new split when only its name was typed', async () => {
    const arrive = lateSplits();
    splitView();
    const name = await screen.findByPlaceholderText('Split name');
    await userEvent.clear(name);
    await userEvent.type(name, 'mine');
    await arrive();
    expect(await screen.findByRole('option', { name: 'trained-split (trained)' })).toBeInTheDocument();
    expect(picker().value).toBe('__new__');
    expect(screen.getByPlaceholderText('Split name')).toHaveValue('mine');
  });
});

/**
 * A saved split is selected by name before its contents have been read, and
 * until then every image looks unused. Auto-distribute worked in that gap and
 * put held-out images into a split a model was already trained on.
 */
describe('a saved split whose contents are still loading', () => {
  const TRAINED = { name: 'trained-split', label: LABEL, checkpoint: { session_id: 's1', model_type: 'cpsam' } };
  const auto = () => screen.findByRole('button', { name: /auto-distribute/i });
  const picker = () => screen.getByRole('option', { name: '+ New split' }).closest('select') as HTMLSelectElement;

  it('takes no assignment, by button or by image, until they arrive', async () => {
    let arrive: (v: unknown) => void = () => {};
    mockListSplits.mockResolvedValue([TRAINED]);
    mockGetSplit.mockReturnValue(new Promise((r) => { arrive = r; }));
    splitView();
    await waitFor(() => expect(picker().value).toBe('trained-split'));
    expect(await auto()).toBeDisabled();
    expect(screen.getByRole('button', { name: /^a is unused/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /extend data split/i })).toBeDisabled();
    // Said, by the counts and by the image list, instead of "0 train, 1 unused".
    expect(screen.getAllByText('Loading split...')).toHaveLength(2);
    expect(screen.queryByTestId('split-count-unused')).toBeNull();
    expect(screen.queryByText('Unused (1)')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /^a is unused/i }));
    expect(screen.queryByRole('button', { name: /^a is train/i })).toBeNull();
    await act(async () => { arrive({ ...TRAINED, train: ['b'], test: [] }); });
    expect(await auto()).toBeEnabled();
    expect(screen.queryByText('Loading split...')).toBeNull();
    expect(screen.getByTestId('split-count-train')).toHaveTextContent('1 train');
    await userEvent.click(screen.getByRole('button', { name: /^a is unused/i }));
    expect(await screen.findByRole('button', { name: /^a is train/i })).toBeInTheDocument();
  });

  it('takes none when they could not be read at all', async () => {
    mockListSplits.mockResolvedValue([TRAINED]);
    mockGetSplit.mockRejectedValue(new Error('connection lost'));
    splitView();
    await screen.findByText(/connection lost/);
    expect(await auto()).toBeDisabled();
    expect(screen.getAllByText('Split not loaded')).toHaveLength(2);
  });
});

/** Every label's split is often called "default", so its name does not say whose it is. */
describe('changing to another label', () => {
  const OTHER = 'other';
  const split = (label: string) => ({ name: 'default', label, checkpoint: { session_id: `s-${label}`, model_type: 'cpsam' } });
  const auto = () => screen.findByRole('button', { name: /auto-distribute/i });
  const walkBetween = () => {
    const both = [{ name: LABEL, description: '' }, { name: OTHER, description: '' }];
    mockDiscoverLabels.mockResolvedValue(both);
    app(`/colab/${ALIAS}?view=split&label=${LABEL}`, <Link to={`/colab/${ALIAS}?view=split&label=${OTHER}`}>go to other</Link>);
  };

  it('does not take the first label\'s split for the second one\'s, though both are named the same', async () => {
    let arrive: (v: unknown) => void = () => {};
    mockListSplits.mockImplementation(async (_s: unknown, _a: unknown, label: string) => [split(label)]);
    mockGetSplit.mockImplementation((_s: unknown, _a: unknown, label: string) =>
      label === LABEL
        ? Promise.resolve({ ...split(LABEL), train: ['b'], test: [] })
        : new Promise((r) => { arrive = r; }),
    );
    walkBetween();
    await waitFor(async () => expect(await auto()).toBeEnabled());
    await userEvent.click(screen.getByText('go to other'));
    await waitFor(() => expect(mockGetSplit).toHaveBeenCalledWith(expect.anything(), ARTIFACT, OTHER, 'default'));
    expect(await auto()).toBeDisabled();
    await act(async () => { arrive({ ...split(OTHER), train: ['b'], test: [] }); });
    expect(await auto()).toBeEnabled();
  });

  it('leaves the choices made for the first label behind', async () => {
    walkBetween();
    await userEvent.click(await screen.findByRole('button', { name: /^a is unused/i }));
    expect(await screen.findByRole('button', { name: /^a is train/i })).toBeInTheDocument();
    await userEvent.click(screen.getByText('go to other'));
    expect(await screen.findByRole('button', { name: /^a is unused/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^a is train/i })).toBeNull();
  });
});

/** Auto-distribute keeps two images back, so with only those left it did nothing, without a word. */
it('says why Auto-distribute has nothing to do when only the held-out images are left', async () => {
  const stems = ['a', 'b', 'c', 'd'];
  mockListImages.mockResolvedValue(stems.map((stem) => ({ stem, format: 'tif' })));
  mockAnnotatedStems.mockResolvedValue(new Set(stems));
  mockListSplits.mockResolvedValue([{ name: 'default', label: LABEL, checkpoint: null }]);
  mockGetSplit.mockResolvedValue({ name: 'default', label: LABEL, checkpoint: null, train: ['a'], test: ['b'], annotation_counts: { a: 1, b: 1 } });
  splitView();
  expect(await screen.findByTestId('held-out-only')).toHaveTextContent(
    'The 2 images left are kept out of training, to score the model on.',
  );
  const button = screen.getByRole('button', { name: /auto-distribute/i });
  expect(button).toBeDisabled();
  expect(button).toHaveAccessibleDescription(/kept out of training/);
  // By hand it is still the user's choice.
  await userEvent.click(screen.getByRole('button', { name: /^c is unused/i }));
  expect(await screen.findByRole('button', { name: /^c is train/i })).toBeInTheDocument();
  // And then "the 2 images left are kept out" is no longer true.
  expect(screen.queryByTestId('held-out-only')).toBeNull();
});

describe('what the split builder says when a split cannot be saved or read', () => {
  const RULE = 'Use only lower-case letters (a to z), numbers, dots, dashes and underscores.';
  // As Hypha delivers a refusal of the annotation service.
  const refusal = (last: string) => new Error(
    `Traceback (most recent call last):\n  File "/srv/broker.py", line 1340, in create_split\n    raise ValueError(name)\nValueError: ${last}`,
  );
  const typeName = async (value: string) => {
    const name = await screen.findByPlaceholderText('Split name');
    await userEvent.clear(name);
    if (value) await userEvent.type(name, value);
  };
  // One annotated image is kept out of training, so give it enough of them.
  const ready = async () => {
    const stems = ['a', 'b', 'c', 'd', 'e'];
    mockListImages.mockResolvedValue(stems.map((stem) => ({ stem, format: 'tif' })));
    mockLabelTotals.mockResolvedValue({ annotatedStems: new Set(stems), totalAnnotations: 5, perStemCounts: { a: 1, b: 1, c: 1, d: 1, e: 1 } });
    mockAnnotatedStems.mockResolvedValue(new Set(stems));
    splitView();
    const auto = await screen.findByRole('button', { name: /auto-distribute/i });
    await waitFor(() => expect(auto).toBeEnabled());
    await userEvent.click(auto);
    await waitFor(() => expect(create()).toBeEnabled());
  };
  const create = () => screen.getByRole('button', { name: 'Create data split' });

  it.each(['first run', 'First', 'zellen_ä'])('names the rule for "%s" and sends nothing', async (bad) => {
    await ready();
    await typeName(bad);
    expect(screen.getByText(RULE)).toBeInTheDocument();
    expect(create()).toBeDisabled();
    expect(mockCreateSplit).not.toHaveBeenCalled();
  });

  it('asks for a name when there is none', async () => {
    await ready();
    await typeName('');
    expect(screen.getByText('Enter a name for the split.')).toBeInTheDocument();
    expect(create()).toBeDisabled();
  });

  it('takes an allowed name, without the space typed after it', async () => {
    mockCreateSplit.mockImplementation(async (_s, _a, label, name, train, test) => ({ name, label, train, test, annotation_counts: {}, history: [], checkpoint: null }));
    mockGetSplit.mockImplementation(async (_s, _a, label, name) => ({ name, label, train: [], test: [], annotation_counts: {}, history: [], checkpoint: null }));
    await ready();
    await typeName('first-run ');
    expect(screen.queryByText(RULE)).toBeNull();
    await userEvent.click(create());
    await waitFor(() => expect(mockCreateSplit).toHaveBeenCalledTimes(1));
    expect(mockCreateSplit.mock.calls[0][3]).toBe('first-run');
  });

  it('shows one sentence when saving fails', async () => {
    mockCreateSplit.mockRejectedValue(refusal("A split named 'default' already exists."));
    await ready();
    await userEvent.click(create());
    expect(await screen.findByText("A split named 'default' already exists.")).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/Traceback/);
  });

  it('shows one sentence when the splits cannot be listed', async () => {
    mockListSplits.mockRejectedValue(refusal('The list is not readable.'));
    splitView();
    expect(await screen.findByText('The list is not readable.')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/Traceback/);
  });

  it('shows one sentence when one split cannot be read', async () => {
    mockListSplits.mockResolvedValue([{ name: 'saved', label: LABEL, checkpoint: null }]);
    mockGetSplit.mockRejectedValue(refusal('The split is not readable.'));
    splitView();
    expect(await screen.findByText('The split is not readable.')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/Traceback/);
  });
});

describe('which trainers the page offers', () => {
  // The split holds a training image, and a service set by hand is a target.
  beforeEach(() => {
    mockListSplits.mockResolvedValue([summary()]);
    mockGetDatasetIndex.mockResolvedValue({ images: [], labels: [{ name: LABEL }] });
    mockGetTrainingUrls.mockResolvedValue({ train: [{ stem: 'a' }], test: [] });
    setTrainingServiceOverride('x/y:model-finetune');
  });
  afterEach(() => setTrainingServiceOverride(null));
  const model = (model_type: string, backend: string, family: string) => ({ model_type, backend, family, size: 'base', trainable: true });
  const interactive = model('vit_b_lm-interactive', 'microsam-interactive', 'lm');

  it('leaves out the ones it has no name for, with their base models', async () => {
    mockCapabilities.value = { models: [model('vit_b_lm', 'microsam', 'lm'), model('cpsam', 'cellpose', 'cellpose'), interactive] };
    trainPage();
    expect(await screen.findByRole('button', { name: 'micro-SAM' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cellpose-SAM' })).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/interactive/);
    expect(screen.getAllByRole('button', { name: 'Base' })).toHaveLength(1);
  });

  const both = [model('vit_b_lm', 'microsam', 'lm'), model('cpsam', 'cellpose', 'cellpose'), interactive];
  const run = (session_id: string, model_type: string, backend?: string) =>
    ({ session_id, model_type, backend, label: LABEL, status: 'COMPLETED', checkpoint_available: true, end_time: 1 });
  const exported = (name: string, modelType: string) =>
    ({ artifactId: `x/${name}`, name, modelType, checkpointFile: 'w.pt', staged: false });

  it('continues no run and no exported model of such a trainer', async () => {
    mockCapabilities.value = { models: both, parameters: [] };
    mockSessions.value = { a: run('2026-01-01-000000-aaaaaaaa', 'vit_b_lm-interactive', 'microsam-interactive') };
    mockExports.value = [exported('prompts', 'vit_b_lm-interactive')];
    trainPage();
    expect(await screen.findByRole('button', { name: 'Exported model' })).toBeDisabled();
    await waitFor(() => expect(screen.queryByText(/Looking for checkpoints/)).toBeNull());
    expect(screen.getByRole('button', { name: 'Previous run' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Exported model' })).toBeDisabled();
  });

  it('control: continues the runs and exported models of the trainers it offers', async () => {
    mockCapabilities.value = { models: both, parameters: [] };
    mockSessions.value = { a: run('2026-01-01-000000-aaaaaaaa', 'cpsam', 'cellpose'), b: run('2026-01-01-000000-bbbbbbbb', 'vit_b_lm-interactive', 'microsam-interactive') };
    mockExports.value = [exported('prompts', 'vit_b_lm-interactive'), exported('cells', 'cpsam')];
    trainPage();
    const source = await screen.findByRole('button', { name: 'Exported model' });
    await waitFor(() => expect(source).toBeEnabled());
    await userEvent.click(source);
    expect(screen.getByRole('option', { name: /^cells .*cpsam/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /prompts/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Previous run' }));
    expect(screen.getByRole('option', { name: /aaaa/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /bbbb/ })).toBeNull();
  });

  it('leaves out a trainer the service refuses to start', async () => {
    mockCapabilities.value = { models: [{ ...both[0], allowlisted: false }, both[1]] };
    trainPage();
    expect(await screen.findByRole('button', { name: 'Cellpose-SAM' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'micro-SAM' })).toBeNull();
  });

  it('says so, and starts nothing, when the service has only such ones', async () => {
    mockCapabilities.value = { models: [interactive] };
    trainPage();
    expect(await screen.findByText(/This service has no trainer that this page can start/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Base' })).toBeNull();
    const next = screen.getByRole('button', { name: 'Start training' });
    await waitFor(() => expect(next).toHaveAttribute('title', 'This service has no trainer that this page can start.'));
    expect(next).toBeDisabled();
  });

  it('asks for a base model when the preset one is not on this service', async () => {
    mockCapabilities.value = { models: [both[1]] };
    trainPage();
    const next = await screen.findByRole('button', { name: 'Start training' });
    await waitFor(() => expect(next).toHaveAttribute('title', 'Pick a base model.'));
    expect(next).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Base' }));
    await waitFor(() => expect(next).toBeEnabled());
  });

  it('continues no run of a model the service no longer trains', async () => {
    mockCapabilities.value = { models: [both[1]], parameters: [] };
    mockSessions.value = { a: run('2026-01-01-000000-aaaaaaaa', 'vit_b_lm', 'microsam') };
    trainPage();
    await screen.findByRole('button', { name: 'Cellpose-SAM' });
    await waitFor(() => expect(screen.queryByText(/Looking for checkpoints/)).toBeNull());
    expect(screen.getByRole('button', { name: 'Previous run' })).toBeDisabled();
  });

  it('goes back to the base model when the run picked by hand leaves the list', async () => {
    mockSessions.value = {
      a: { ...run('2026-01-01-000000-aaaaaaaa', 'cpsam', 'cellpose'), end_time: 2 },
      b: run('2026-01-01-000000-bbbbbbbb', 'vit_b_lm', 'microsam'),
    };
    trainPage();
    const previous = await screen.findByRole('button', { name: 'Previous run' });
    await waitFor(() => expect(previous).toBeEnabled());
    await userEvent.click(previous);
    const pick = screen.getByRole('option', { name: /bbbb/ });
    await userEvent.selectOptions(pick.closest('select')!, pick);
    // The list of the service arrives, and has no micro-SAM.
    mockCapabilities.value = { models: [{ ...both[1], model_type: 'cpsam' }], parameters: [] };
    await userEvent.click(screen.getByRole('button', { name: 'More parameters' }));
    await waitFor(() => expect(screen.queryByRole('option', { name: /aaaa|bbbb/ })).toBeNull());
    // The one that is left can be picked, and is then the one that is used.
    await userEvent.click(screen.getByRole('button', { name: 'Previous run' }));
    expect(screen.getByRole('option', { name: /aaaa/ })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Start training' })).toBeEnabled());
  });

  describe('with a model in the page address, and everything else ready', () => {
    const REFUSAL = 'This page cannot start runs with this model. Pick another base model.';
    const openWith = async (type: string) => {
      trainPage(`?label=${LABEL}&split=saved&model=${type}`);
      const start = await screen.findByRole('button', { name: /start training/i });
      await screen.findByText(/1 training image/);
      return start;
    };

    it('starts a model of the service', async () => {
      mockCapabilities.value = { models: both, parameters: [] };
      expect(await openWith('cpsam')).toBeEnabled();
      expect(screen.queryByText(REFUSAL)).toBeNull();
    });

    it.each([
      ['of a trainer the page does not offer', 'vit_b_lm-interactive', both],
      ['the service does not allow', 'vit_b_lm-interactive', [both[1], { ...interactive, allowlisted: false }]],
      ['the service does not know', 'vit_b_lm', [both[1]]],
      // One the page has in its own list, which is not asked here.
      ['when the service lists none', 'cpsam', []],
    ])('refuses one %s', async (_why, type, models) => {
      mockCapabilities.value = { models, parameters: [] };
      expect(await openWith(type)).toBeDisabled();
      expect(screen.getByText(REFUSAL)).toBeInTheDocument();
      // Nor is a model named, which would read as the one that can be trained.
      expect(page()).not.toMatch(/interactive|vit_b_lm|cpsam|base weights/);
    });

    it('waits for the list of the service, and does not call that a refusal', async () => {
      const start = await openWith('cpsam');
      expect(start).toBeDisabled();
      expect(start).toHaveAttribute('title', 'Asking the training service which models it can train.');
      expect(screen.queryByText(REFUSAL)).toBeNull();
    });
  });
});
