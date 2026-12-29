import React from 'react';
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import DatasetOverview from '../colab/DatasetOverview';
import { KernelProvider } from '../colab/KernelContext';
import LabelSelectDialog from '../colab/LabelSelectDialog';
import { useToastStore } from '../../store/toastStore';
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
const mockLabelsListed = { value: true };
beforeEach(() => { mockLabelsListed.value = true; });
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
  discoverLabelsWithStatus: async (...a: unknown[]) => ({ labels: await mockDiscoverLabels(...a), listed: mockLabelsListed.value }),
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

/** The one purple button, from the dataset page over the split to the Train page. */
describe('the way from the dataset page to the Train page', () => {
  const next = async (name: string) => {
    const button = await screen.findByRole('button', { name });
    expect(screen.getByTestId('next-step')).toContainElement(button);
    return button;
  };
  const split = () => screen.getByTestId('data-split');
  const five = () => {
    const stems = ['a', 'b', 'c', 'd', 'e'];
    mockListImages.mockResolvedValue(stems.map((stem) => ({ stem, format: 'tif' })));
    mockAnnotatedStems.mockResolvedValue(new Set(stems));
    mockCreateSplit.mockImplementation(async (_s, _a, label, name, train, test) => doc(name, { label, train, test }));
    mockGetSplit.mockImplementation(async (_s, _a, _label, name) => doc(name));
  };

  it('leads from annotations over a split to the start of a training, by itself', async () => {
    five();
    mockCapabilities.value = { models: [{ model_type: 'cpsam', backend: 'cellpose', family: 'cellpose', size: 'base', trainable: true }, { model_type: 'vit_t_lm', backend: 'microsam', family: 'lm', size: 'tiny', trainable: true }], parameters: [] };
    mockGetDatasetIndex.mockResolvedValue({ images: [], labels: [{ name: LABEL }] });
    mockGetTrainingUrls.mockResolvedValue({ train: [{ stem: 'a' }], test: [] });
    setTrainingServiceOverride('x/y:model-finetune');
    app(`/colab/${ALIAS}`);
    await userEvent.click(await next('Next: create a data split'));
    expect(where()).toBe(`/colab/${ALIAS}?view=split&label=${LABEL}`);
    // The view is the beginning of Train, and says so.
    expect(screen.getByTestId('flow-step-train')).toHaveAttribute('aria-current', 'step');

    await userEvent.click(await next('Next: distribute the images'));
    // 5 annotated images: 2 are kept to score the model on.
    expect(screen.getByTestId('split-count-unused')).toHaveTextContent('2');
    await userEvent.click(await next('Next: save the split'));
    await waitFor(() => expect(mockCreateSplit).toHaveBeenCalledTimes(1));
    expect(mockCreateSplit.mock.calls[0][4].length).toBeGreaterThan(0);

    mockListSplits.mockResolvedValue([summary('default')]);
    await userEvent.click(await next('Next: train'));
    expect(where()).toBe(`/training/${ALIAS}/finetune?label=${LABEL}&split=default`);
    await userEvent.click(await next('Next: start training'));
    const start = screen.getByRole('button', { name: 'Start training' });
    await waitFor(() => expect(start).toBeEnabled());
    await userEvent.click(await next('Next: start training'));
    expect(start).toHaveFocus();
    setTrainingServiceOverride(null);
  });

  it('opens the Train page once there is a split', async () => {
    mockListSplits.mockResolvedValue([summary()]);
    app(`/colab/${ALIAS}`);
    const button = await next('Next: train');
    expect(split()).toHaveTextContent('Data splits (1)');
    await userEvent.click(button);
    expect(await screen.findByLabelText('Data split')).toBeInTheDocument();
    expect(where()).toBe(`/training/${ALIAS}/finetune`);
  });

  it('leads on from the Train page to the runs once a split was trained', async () => {
    mockListSplits.mockResolvedValue([summary('saved', { checkpoint: { session_id: 's1' } })]);
    trainPage();
    await userEvent.click(await next('Next: evaluate and export'));
    expect(where()).toBe(`/training/${ALIAS}/runs`);
  });

  it('lets someone through when the splits could not be read, and the Train page says so', async () => {
    mockListSplits.mockRejectedValue(new Error('The list is not readable.'));
    app(`/colab/${ALIAS}`);
    await userEvent.click(await next('Next: train'));
    expect(await screen.findByText(/Could not read the data splits. The list is not readable./)).toBeInTheDocument();
    mockListSplits.mockResolvedValue([summary()]);
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByLabelText('Data split')).toBeInTheDocument();
  });

  it('knows a saved split with no reload, back on the dataset page', async () => {
    five();
    app(`/colab/${ALIAS}?view=split&label=${LABEL}`);
    await userEvent.click(await screen.findByRole('button', { name: /^a is unused/i }));
    await userEvent.click(screen.getByRole('button', { name: 'Create data split' }));
    await next('Next: train');
    await userEvent.click(screen.getByRole('button', { name: /back/i }));
    expect(await screen.findByTestId('data-split')).toHaveTextContent('Data splits (1)');
    await next('Next: train');
  });

  it('asks for a split again when the label with the only split is deleted', async () => {
    mockListSplits.mockResolvedValue([summary()]);
    app(`/colab/${ALIAS}`);
    await next('Next: train');
    mockListSplits.mockResolvedValue([]);
    await userEvent.click(await screen.findByRole('button', { name: `Delete label "${LABEL}"` }));
    await userEvent.click(await screen.findByRole('button', { name: 'stub: label deleted' }));
    await waitFor(() => expect(split()).toHaveTextContent('Create data split'));
    expect(screen.queryByRole('button', { name: 'Next: train' })).toBeNull();
  });

  it('does not leave unsaved changes to a split behind', async () => {
    mockListSplits.mockResolvedValue([summary('saved')]);
    mockGetSplit.mockResolvedValue(doc('saved', { train: ['b'] }));
    splitView();
    await next('Next: train');
    await userEvent.click(screen.getByRole('button', { name: /^a is unused/i }));
    await next('Next: extend the split');
    expect(screen.queryByRole('button', { name: 'Next: train' })).toBeNull();
  });

  it('reads a saved split again that could not be read, and does not pretend to load', async () => {
    mockListSplits.mockResolvedValue([summary()]);
    mockGetSplit.mockRejectedValueOnce(new Error('connection lost'));
    splitView();
    const again = await next('Next: read the splits again');
    mockGetSplit.mockResolvedValue(doc());
    await userEvent.click(again);
    await next('Next: train');
    expect(mockGetSplit).toHaveBeenCalledTimes(2);
  });

  it('offers no new split while the saved ones are not known', async () => {
    mockListSplits.mockRejectedValue(new Error('connection lost'));
    splitView();
    const again = await next('Next: read the splits again');
    expect(screen.queryByRole('button', { name: 'Next: distribute the images' })).toBeNull();
    mockListSplits.mockResolvedValue([]);
    await userEvent.click(again);
    await next('Next: distribute the images');
  });

  it('distributes at least one image to train on, wherever the slider stands', async () => {
    five();
    splitView();
    const button = await next('Next: distribute the images');
    fireEvent.change(screen.getByRole('slider'), { target: { value: '0' } });
    await userEvent.click(button);
    expect(screen.getByTestId('split-count-train')).toHaveTextContent('1');
    expect(screen.getByTestId('split-count-unused')).toHaveTextContent('2');
    await next('Next: save the split');
  });

  it('keeps the validation images that were chosen by hand, and adds one to train on', async () => {
    five();
    splitView();
    await userEvent.click(await screen.findByRole('button', { name: /^a is unused/i }));
    await userEvent.click(screen.getByRole('button', { name: /^a is train/i }));
    await userEvent.click(await next('Next: add a training image'));
    expect(screen.getByRole('button', { name: /^a is validation/i })).toBeInTheDocument();
    expect(screen.getByTestId('split-count-train')).toHaveTextContent('1');
    await next('Next: save the split');
  });

  it('asks on the page before a step or its key leaves choices that are not saved', async () => {
    five();
    splitView();
    await userEvent.click(await next('Next: distribute the images'));
    fireEvent.keyDown(document.body, { key: '4' });
    const ask = await screen.findByRole('dialog');
    expect(ask).toHaveTextContent('Leave this data split?');
    // The dialog has the keys now.
    fireEvent.keyDown(document.body, { key: '1' });
    await userEvent.click(within(ask).getByRole('button', { name: 'Stay' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(where()).toMatch(/view=split/);
    await next('Next: save the split');
    await userEvent.click(screen.getByTestId('flow-step-evaluate'));
    await userEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Leave' }));
    await waitFor(() => expect(where()).toBe(`/training/${ALIAS}/runs`));
  });

  it('goes to no other step while the split is being saved', async () => {
    five();
    mockCreateSplit.mockReturnValue(new Promise(() => {}));
    splitView();
    await userEvent.click(await next('Next: distribute the images'));
    await userEvent.click(await next('Next: save the split'));
    await next('Saving the split...');
    fireEvent.keyDown(document.body, { key: '1' });
    await userEvent.click(screen.getByTestId('flow-step-evaluate'));
    expect(where()).toMatch(/view=split/);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('leads to the choice of a split on the Train page when there are several', async () => {
    mockListSplits.mockResolvedValue([summary('one'), summary('two')]);
    trainPage();
    await userEvent.click(await next('Next: pick a data split'));
    expect(screen.getByLabelText('Data split')).toHaveFocus();
    // The reason is said to everybody, not only to a mouse.
    expect(screen.getByRole('button', { name: 'Start training' })).toHaveAccessibleDescription('Pick a data split.');
  });

  it('leads to the base models when the preset one is not on this service', async () => {
    mockCapabilities.value = { models: [{ model_type: 'other', backend: 'cellpose', family: 'cellpose', size: 'base', trainable: true }], parameters: [] };
    mockListSplits.mockResolvedValue([summary()]);
    trainPage();
    await userEvent.click(await next('Next: pick a base model'));
    expect(document.activeElement!.closest('[data-part="base-models"]')).not.toBeNull();
  });

  it('does not take the training of one split for that of another', async () => {
    mockListSplits.mockResolvedValue([summary('old', { checkpoint: { session_id: 's1' } }), summary('fresh')]);
    mockGetDatasetIndex.mockResolvedValue({ images: [], labels: [{ name: LABEL }] });
    mockGetTrainingUrls.mockResolvedValue({ train: [{ stem: 'a' }], test: [] });
    trainPage(`?label=${LABEL}&split=fresh`);
    await screen.findByLabelText('Data split');
    await waitFor(() => expect(screen.getByTestId('next-step')).toHaveTextContent(/start training|base model/));
    expect(screen.queryByRole('button', { name: 'Next: evaluate and export' })).toBeNull();
  });

  describe('when the split cannot be trained on', () => {
    const model = { model_type: 'vit_t_lm', backend: 'microsam', family: 'lm', size: 'tiny', trainable: true };
    const realFetch = global.fetch;
    beforeEach(() => {
      mockCapabilities.value = { models: [model, { ...model, model_type: 'cpsam', backend: 'cellpose', family: 'cellpose' }], parameters: [] };
      mockListSplits.mockResolvedValue([summary()]);
      mockGetDatasetIndex.mockResolvedValue({ images: [], labels: [{ name: LABEL }] });
    });
    afterEach(() => { global.fetch = realFetch; });

    it('leads to the image to draw on when its annotations mark nothing, and not in a circle', async () => {
      mockGetTrainingUrls.mockResolvedValue({ train: [{ stem: 'a', geojson_url: 'https://x/a.json' }], test: [] });
      global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ type: 'FeatureCollection', features: [] }) })) as any;
      trainPage();
      await userEvent.click(await next('Next: annotate'));
      expect(where()).toMatch(/^\/colab\/annotate\?.*label=cells&image=a/);
    });

    it('asks again when the split could not be read', async () => {
      mockGetTrainingUrls.mockRejectedValueOnce(new Error('connection lost'));
      mockGetTrainingUrls.mockResolvedValue({ train: [{ stem: 'a' }], test: [] });
      trainPage();
      await userEvent.click(await next('Next: check the split again'));
      await next('Next: start training');
    });

    it.each([[0, 'Next: extend the data split', /view=split/], [1, 'Next: annotate', /^\/colab\/annotate\?/]])(
      'without an annotated training image, and %i of them in the split, leads to %s', async (n_train, label, to) => {
        mockListSplits.mockResolvedValue([summary('saved', { n_train })]);
        mockGetTrainingUrls.mockResolvedValue({ train: [], test: [] });
        trainPage();
        await userEvent.click(await next(label));
        expect(where()).toMatch(to);
      },
    );
  });

  it('leads from the runs page to training while there is no run, and nowhere after', async () => {
    app(`/training/${ALIAS}/runs`);
    await userEvent.click(await next('Next: train'));
    expect(where()).toBe(`/training/${ALIAS}/finetune`);
  });

  it('shows the images when another page asks to annotate and there are none', async () => {
    mockListImages.mockResolvedValue([]);
    app(`/colab/${ALIAS}?show=annotate`);
    await waitFor(() => expect(screen.getByTestId('images-panel')).toHaveAttribute('data-flash', 'true'));
    expect(where()).toBe(`/colab/${ALIAS}`);
  });

  it('leads to the name of the split when that is what is wrong', async () => {
    five();
    splitView();
    await userEvent.click(await next('Next: distribute the images'));
    const name = screen.getByPlaceholderText('Split name');
    await userEvent.clear(name);
    await userEvent.type(name, 'a/b');
    await userEvent.click(await next('Next: save the split'));
    expect(name).toHaveFocus();
    expect(mockCreateSplit).not.toHaveBeenCalled();
  });

  it('leads to annotating when the label has nothing to split', async () => {
    mockAnnotatedStems.mockResolvedValue(new Set());
    splitView();
    await userEvent.click(await next('Next: annotate'));
    expect(where()).toMatch(/^\/colab\/annotate\?.*label=cells/);
  });

  it.each([['data', 'images-panel'], ['labels', 'labels-panel']])('shows the %s when another page asks for them', async (step, panel) => {
    app(`/colab/${ALIAS}?show=${step}`);
    await waitFor(() => expect(screen.getByTestId(panel)).toHaveAttribute('data-flash', 'true'));
    expect(where()).toBe(`/colab/${ALIAS}`);
  });

  it('goes on to the annotator when another page asks for that', async () => {
    app(`/colab/${ALIAS}?show=annotate`);
    await waitFor(() => expect(where()).toMatch(/^\/colab\/annotate\?.*label=cells/));
  });

  it('leaves the split view for the images with key 1', async () => {
    splitView();
    await next('Next: distribute the images');
    fireEvent.keyDown(document.body, { key: '1' });
    await waitFor(() => expect(where()).toBe(`/colab/${ALIAS}`));
    expect(screen.getByTestId('images-panel')).toHaveAttribute('data-flash', 'true');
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
    await userEvent.click(screen.getByRole('button', { name: 'Next: create a data split' }));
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

  it.each([
    ['an untouched form sends no number of epochs', null, undefined],
    ['a chosen length is sent', /^Short/, 5],
  ])('%s', async (_name, length, epochs) => {
    mockListSplits.mockResolvedValue([summary()]);
    mockStart.mockResolvedValue({ session_id: 's9', status: 'PREPARING' });
    trainPage(`?label=${LABEL}&split=saved`);
    const start = await screen.findByRole('button', { name: 'Start training' });
    if (length) await userEvent.click(screen.getByRole('button', { name: length }));
    await waitFor(() => expect(start).toBeEnabled());
    await userEvent.click(start);
    await waitFor(() => expect(mockStart).toHaveBeenCalledTimes(1));
    expect(mockStart.mock.calls[0][0].n_epochs).toBe(epochs);
  });

  it.each([
    [9, /fewer than 10 training images, the run trains on all of them and measures no quality/],
    [10, /holds back a fifth of the training images/],
  ])('asks about a split without validation images, truthfully for %s images', async (n, sentence) => {
    mockListSplits.mockResolvedValue([summary()]);
    const train = Array.from({ length: n }, (_, i) => ({ stem: `s${i}`, image_url: `https://x/${i}.png`, mask_urls: [] }));
    mockGetTrainingUrls.mockResolvedValue({ train, test: [] });
    trainPage(`?label=${LABEL}&split=saved`);
    const start = await screen.findByRole('button', { name: 'Start training' });
    expect(screen.getByText(/The trainer takes 5 epochs and makes them longer/)).toBeInTheDocument();
    await waitFor(() => expect(start).toBeEnabled());
    await userEvent.click(start);
    const dialog = await screen.findByRole('dialog', { name: 'No validation images' });
    expect(dialog).toHaveTextContent(sentence);
    expect(mockStart).not.toHaveBeenCalled();
  });

  it('starts on Automatic, warns about a length with fewer steps, and goes back', async () => {
    mockListSplits.mockResolvedValue([summary()]);
    mockStart.mockResolvedValue({ session_id: 's9', status: 'PREPARING' });
    const train = [{ stem: 'a', image_url: 'https://x/a.png' }, { stem: 'b', image_url: 'https://x/b.png' }];
    mockGetTrainingUrls.mockResolvedValue({ train, test: [{ stem: 'c', image_url: 'https://x/c.png' }] });
    trainPage(`?label=${LABEL}&split=saved`);
    const start = await screen.findByRole('button', { name: 'Start training' });
    await waitFor(() => expect(start).toBeEnabled());
    const automatic = screen.getByRole('button', { name: 'Automatic' });
    expect(automatic).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByTestId('few-steps')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /^Standard/ }));
    expect(screen.getByTestId('few-steps')).toHaveTextContent('About 40 training steps. Automatic makes at least 500.');
    // Above batch size 1 the number would be wrong, so there is none.
    await userEvent.click(screen.getByRole('button', { name: 'More parameters' }));
    const batch = screen.getByLabelText('Batch size');
    await userEvent.clear(batch);
    await userEvent.type(batch, '4');
    expect(screen.queryByTestId('few-steps')).toBeNull();
    await userEvent.click(automatic);
    expect(screen.queryByTestId('few-steps')).toBeNull();
    await userEvent.click(start);
    await waitFor(() => expect(mockStart).toHaveBeenCalledTimes(1));
    expect(mockStart.mock.calls[0][0].n_epochs).toBeUndefined();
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
    // One base model of each trainer is on the service, and only the chosen trainer's shows.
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
    expect(await screen.findByText(/has no trainer that this page can start\. Pick another service under Advanced/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Next: pick another service' }));
    expect(screen.getByRole('button', { name: /^Advanced/ })).toHaveFocus();
    expect(screen.queryByRole('button', { name: 'Base' })).toBeNull();
    const next = screen.getByRole('button', { name: 'Start training' });
    await waitFor(() => expect(next).toHaveAttribute('title', 'This service has no trainer that this page can start.'));
    expect(next).toBeDisabled();
  });

  it('asks for a base model when the preset one is not on this service', async () => {
    mockCapabilities.value = { models: [both[0]] };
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
      const start = await screen.findByRole('button', { name: 'Start training' });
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
      ['when the service lists none', 'vit_t_lm', []],
    ])('refuses one %s', async (_why, type, models) => {
      mockCapabilities.value = { models, parameters: [] };
      expect(await openWith(type)).toBeDisabled();
      expect(screen.getByText(REFUSAL)).toBeInTheDocument();
      // Nor is a model named, which would read as the one that can be trained.
      expect(page()).not.toMatch(/interactive|vit_[bt]_lm|cpsam|base weights/);
    });

    it('waits for the list of the service, and does not call that a refusal', async () => {
      const start = await openWith('cpsam');
      expect(start).toBeDisabled();
      expect(start).toHaveAttribute('title', 'Asking the training service which models it can train.');
      expect(screen.queryByText(REFUSAL)).toBeNull();
    });
  });
});

describe('small gaps between the page, its address and what is still loading', () => {
  const later = <T,>() => {
    let arrive: (v: T) => void = () => {};
    return { answer: new Promise<T>((r) => { arrive = r; }), arrive: (v: T) => act(async () => { arrive(v); }) };
  };
  const cpsam = { model_type: 'cpsam', backend: 'cellpose', family: 'cellpose', size: 'base', trainable: true };
  const RUN = { session_id: '2026-01-01-000000-aaaaaaaa', model_type: 'cpsam', backend: 'cellpose', status: 'COMPLETED', checkpoint_available: true };
  const trainReady = () => {
    mockCapabilities.value = { models: [cpsam, { ...cpsam, model_type: 'vit_b_lm', backend: 'microsam', family: 'lm' }], parameters: [] };
    mockSessions.value = { a: RUN };
    mockListSplits.mockResolvedValue([summary(), summary('second')]);
    mockGetDatasetIndex.mockResolvedValue({ images: [], labels: [{ name: LABEL }] });
    mockGetTrainingUrls.mockResolvedValue({ train: [{ stem: 'a' }], test: [] });
  };
  const address = () => Object.fromEntries(new URLSearchParams(where()!.split('?')[1]));
  const pickSecond = async () =>
    userEvent.selectOptions(await screen.findByLabelText('Data split'), await screen.findByRole('option', { name: 'cells: second' }));
  const pressed = (name: string) => screen.getByRole('button', { name }).className.includes('bg-purple-50');

  it('names the base model in the address again when another split ends the choice of a run', async () => {
    trainReady();
    trainPage(`?label=${LABEL}&split=saved`);
    await userEvent.click(await screen.findByRole('button', { name: 'micro-SAM' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Previous run' })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: 'Previous run' }));
    expect(address()).toMatchObject({ resume: RUN.session_id });
    await pickSecond();
    await waitFor(() => expect(pressed('Base model')).toBe(true));
    expect(address()).toEqual({ label: LABEL, split: 'second', model: 'vit_b_lm' });
  });

  /**
   * What a run would start from here, and what it would after a reload: the
   * page is opened fresh at the address it wrote. A page and an address that
   * each say something else are then two different calls.
   */
  const startsFrom = async () => {
    const call = async () => {
      const start = await screen.findByRole('button', { name: 'Start training' });
      await waitFor(() => expect(screen.getByRole('button', { name: 'Previous run' })).toBeEnabled());
      await waitFor(() => expect(start).toBeEnabled());
      mockStart.mockReset();
      mockStart.mockRejectedValue(new Error('not today'));
      await userEvent.click(start);
      await waitFor(() => expect(mockStart).toHaveBeenCalled());
      const { model_type, resume_session_id, label } = mockStart.mock.calls[0][0];
      return { model_type, resume_session_id, label };
    };
    const here = await call();
    const again = where()!;
    cleanup();
    app(again);
    return { here, reloaded: await call() };
  };
  const pick = async (name: string) =>
    userEvent.selectOptions(await screen.findByLabelText('Data split'), await screen.findByRole('option', { name: new RegExp(`cells: ${name}`) }));
  const OWN = { checkpoint: { session_id: RUN.session_id, model_type: 'cpsam' } };
  const RUN2 = { ...RUN, session_id: '2026-01-02-000000-bbbbbbbb' };
  const startable = (second: object = {}) => {
    trainReady();
    mockListSplits.mockResolvedValue([summary('saved', OWN), summary('second', second)]);
    mockGetTrainingUrls.mockResolvedValue({
      train: [{ stem: 'a', image_url: 'https://x/a.png', geojson_url: '' }],
      test: [{ stem: 'b', image_url: 'https://x/b.png', geojson_url: '' }],
    });
    setTrainingServiceOverride('x/y:model-finetune');
  };
  afterEach(() => setTrainingServiceOverride(null));

  it.each<[string, string, string[], object?]>([
    ['a run of a link, an untrained split, and back', '&split=saved&model=cpsam&resume=RUN', ['second', 'saved']],
    ['a base model of a link, and back', '&split=saved&model=cpsam', ['second', 'saved']],
    ['a link whose split is gone', '&split=gone&model=cpsam&resume=RUN', ['second']],
    ['a link that names no split', '&model=cpsam&resume=RUN', ['second']],
    ['no choice at all, and another trained split', '&split=saved', ['second'], { checkpoint: { session_id: RUN2.session_id } }],
  ])('starts the same after a reload: %s', async (_what, search, picks, second = {}) => {
    startable(second);
    mockSessions.value = { a: RUN, b: RUN2 };
    trainPage(`?label=${LABEL}${search.replace('RUN', RUN.session_id)}`);
    for (const name of picks) await pick(name);
    // Another model than the preset one, so that the address has to say it.
    if (pressed('Base model') && !/model=/.test(where()!)) await userEvent.click(screen.getByRole('button', { name: 'micro-SAM' }));
    const { here, reloaded } = await startsFrom();
    expect(reloaded).toEqual(here);
  });

  it('puts Cellpose-SAM first, and starts it when nothing else is picked', async () => {
    startable();
    trainPage(`?label=${LABEL}&split=second`);
    const trainers = await screen.findAllByRole('button', { name: /^(Cellpose-SAM|micro-SAM)$/ });
    expect(trainers.map((b) => b.textContent)).toEqual(['Cellpose-SAM', 'micro-SAM']);
    const { here, reloaded } = await startsFrom();
    expect(here).toMatchObject({ model_type: 'cpsam', resume_session_id: undefined });
    expect(reloaded).toEqual(here);
  });

  it('the same after a base model, a previous run, an untrained split, and back', async () => {
    startable();
    trainPage(`?label=${LABEL}&split=saved`);
    await userEvent.click(await screen.findByRole('button', { name: 'Cellpose-SAM' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Previous run' })).toBeEnabled());
    await userEvent.click(screen.getByRole('button', { name: 'Previous run' }));
    await pick('second');
    await pick('saved');
    const { here, reloaded } = await startsFrom();
    expect(reloaded).toEqual(here);
  });

  it('the same when the runs are listed only after the split was changed', async () => {
    startable({ checkpoint: { session_id: RUN2.session_id } });
    const runs = later<unknown>();
    mockSessions.value = runs.answer as unknown as Record<string, unknown>;
    trainPage(`?label=${LABEL}&split=saved&model=cpsam&resume=${RUN.session_id}`);
    await pick('second');
    await runs.arrive({ a: RUN, b: RUN2 });
    const { here, reloaded } = await startsFrom();
    expect(here.resume_session_id).toBe(RUN2.session_id);
    expect(reloaded).toEqual(here);
  });

  it.each(['&split=gone', ''])('drops the run of a link ("%s") when a split is picked, on the page and in the address', async (split) => {
    startable();
    trainPage(`?label=${LABEL}${split}&model=cpsam&resume=${RUN.session_id}`);
    await pick('second');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Previous run' })).toBeEnabled());
    expect(pressed('Base model')).toBe(true);
    expect(address()).toEqual({ label: LABEL, split: 'second' });
  });

  it('keeps a split that was saved before the list of all splits arrived', async () => {
    const all = later<unknown>();
    mockListSplits.mockImplementation((_s: unknown, _a: unknown, label?: string) => (label ? Promise.resolve([]) : all.answer));
    mockCreateSplit.mockImplementation(async (_s, _a, label, name, train, test) => doc(name, { label, train, test }));
    mockGetSplit.mockImplementation(async (_s, _a, _label, name) => doc(name));
    splitView();
    await userEvent.click(await screen.findByRole('button', { name: /^a is unused/i }));
    await userEvent.click(screen.getByRole('button', { name: 'Create data split' }));
    await waitFor(() => expect(mockCreateSplit).toHaveBeenCalled());
    await all.arrive([]);
    await userEvent.click(screen.getByRole('button', { name: /back/i }));
    expect(await screen.findByTestId('data-split')).toHaveTextContent('Data splits (1)');
  });

  it('says it is loading, and not that there is nothing, until labels and annotations are read', async () => {
    const labels = later<unknown>();
    mockDiscoverLabels.mockReturnValue(labels.answer);
    app(`/colab/${ALIAS}`);
    expect(await screen.findByText('Loading labels...')).toBeInTheDocument();
    expect(screen.queryByText(/No labels yet/)).toBeNull();
    // The hint names this button, so it can be used.
    expect(screen.getByTestId('data-split')).toBeEnabled();
    await labels.arrive([{ name: LABEL, description: '' }]);
    await waitFor(() => expect(screen.queryByText('Loading labels...')).toBeNull());
  });

  it('says so when the labels could not be read, instead of "no labels"', async () => {
    mockDiscoverLabels.mockResolvedValue([]);
    mockLabelsListed.value = false;
    app(`/colab/${ALIAS}`);
    expect(await screen.findByText('Could not read the labels. Refresh the list to try again.')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/[Nn]o labels/);
    expect(screen.queryByTestId('dataset-next-step-add-labels')).toBeNull();
  });

  it('the same in the split view, and "none" only once that is known', async () => {
    const stems = later<Set<string>>();
    mockAnnotatedStems.mockReturnValue(stems.answer);
    splitView();
    const panel = await screen.findByTestId('images-panel');
    await waitFor(() => expect(panel).toHaveTextContent('Loading annotations...'));
    expect(panel).not.toHaveTextContent(/0 annotated|No annotated images yet/);
    await stems.arrive(new Set());
    await waitFor(() => expect(panel).toHaveTextContent('No annotated images yet for this label.'));
    expect(panel).toHaveTextContent('0 annotated');
  });

  it('claims no number while the images themselves are still being listed', async () => {
    const images = later<unknown>();
    mockListImages.mockReturnValue(images.answer);
    splitView();
    const panel = await screen.findByTestId('images-panel');
    await waitFor(() => expect(mockAnnotatedStems).toHaveBeenCalled());
    await act(async () => {});
    expect(panel).not.toHaveTextContent(/0 annotated|0 total/);
    await images.arrive([{ stem: 'a', format: 'tif' }]);
    await waitFor(() => expect(panel).toHaveTextContent('1 annotated'));
  });

  it('says so when the annotations could not be read, and keeps the last list when that happens later', async () => {
    // The real reader, over files that cannot be listed.
    const { getAnnotatedStems } = jest.requireActual('../colab/datasetApi');
    const broken = { list_files: async () => { throw new Error('connection lost'); } };
    const unreadable = (_m: unknown, ...rest: unknown[]) => getAnnotatedStems(broken, ...rest);
    mockAnnotatedStems.mockImplementation(unreadable);
    splitView();
    const panel = await screen.findByTestId('images-panel');
    await waitFor(() => expect(panel).toHaveTextContent('Could not read the annotations. Refresh the list to try again.'), { timeout: 20000 });
    const refresh = async () => {
      await waitFor(() => expect(screen.getByTitle('Refresh image list')).toBeEnabled(), { timeout: 20000 });
      await userEvent.click(screen.getByTitle('Refresh image list'));
    };
    mockAnnotatedStems.mockImplementation(async () => new Set(['a']));
    await refresh();
    await waitFor(() => expect(panel).toHaveTextContent('1 annotated'));
    mockAnnotatedStems.mockImplementation(unreadable);
    await refresh();
    await waitFor(() => expect(panel).toHaveTextContent('Could not refresh the annotations. This list may be out of date.'), { timeout: 20000 });
    expect(panel).toHaveTextContent('1 annotated');
    mockAnnotatedStems.mockImplementation(async () => new Set(['a']));
    await refresh();
    await waitFor(() => expect(panel).not.toHaveTextContent('Could not refresh'));
  }, 60000);

  it('offers no way to delete an image while a split is made', async () => {
    splitView();
    await screen.findByRole('button', { name: /^a is unused/i });
    expect(screen.queryByRole('button', { name: /Delete image/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /back/i }));
    expect((await screen.findAllByRole('button', { name: /Delete image/ })).length).toBeGreaterThan(0);
  });

  it('keeps a choice when its image leaves the list for a moment', async () => {
    splitView();
    await userEvent.click(await screen.findByRole('button', { name: /^a is unused/i }));
    expect(await screen.findByRole('button', { name: /^a is train/i })).toBeInTheDocument();
    // An older answer, from before the annotation was there.
    mockAnnotatedStems.mockResolvedValue(new Set());
    await userEvent.click(screen.getByTitle('Refresh image list'));
    await waitFor(() => expect(screen.queryByRole('button', { name: /^a is /i })).toBeNull());
    expect(screen.getByRole('button', { name: 'Create data split' })).toBeDisabled();
    mockAnnotatedStems.mockResolvedValue(new Set(['a']));
    await waitFor(() => expect(screen.getByTitle('Refresh image list')).toBeEnabled());
    await userEvent.click(screen.getByTitle('Refresh image list'));
    expect(await screen.findByRole('button', { name: /^a is train/i })).toBeInTheDocument();
  });

  describe('the steps on a training page opened by its link', () => {
    const ticked = (step: string) => screen.getByTestId(`flow-step-${step}`).textContent;
    beforeEach(() => sessionStorage.clear());

    it('are ticked when the dataset has a split, which needs all three', async () => {
      trainReady();
      trainPage();
      for (const step of ['data', 'labels', 'annotate']) await waitFor(() => expect(ticked(step)).toContain('(done)'));
    });

    it('are ticked as far as is known without one', async () => {
      mockGetDatasetIndex.mockResolvedValue({ images: [{ stem: 'a' }], labels: [{ name: LABEL }] });
      trainPage();
      await waitFor(() => expect(ticked('labels')).toContain('(done)'));
      expect(ticked('data')).toContain('(done)');
      expect(ticked('annotate')).not.toContain('(done)');
    });

    it('stay plain when nothing could be read', async () => {
      mockGetDatasetIndex.mockRejectedValue(new Error('no'));
      mockListSplits.mockRejectedValue(new Error('no'));
      trainPage();
      await screen.findByText(/Could not read the data splits/);
      for (const step of ['data', 'labels', 'annotate']) expect(ticked(step)).not.toContain('(done)');
    });
  });
});

/**
 * A saved split can be extended and never corrected. One was saved with 1 of 10
 * images: the page still had the annotated images of the label opened before,
 * and Auto-distribute worked on those.
 */
describe('a split is only ever made from the whole list of its own label', () => {
  const TEN = Array.from({ length: 10 }, (_, i) => `n${i}`);
  const later = <T,>() => {
    let arrive: (v: T) => void = () => {};
    let refuse: (e: Error) => void = () => {};
    return { answer: new Promise<T>((r, x) => { arrive = r; refuse = x; }), arrive: (v: T) => act(async () => { arrive(v); }), refuse: (e: Error) => act(async () => { refuse(e); }) };
  };
  const auto = () => screen.getByRole('button', { name: 'Auto-distribute' });
  const save = () => screen.getByRole('button', { name: 'Create data split' });
  const list = () => screen.getByTestId('images-panel');
  beforeEach(() => {
    mockDiscoverLabels.mockResolvedValue([{ name: LABEL, description: '' }, { name: 'dividing', description: '' }]);
    mockListImages.mockResolvedValue(TEN.map((stem) => ({ stem, format: 'tif' })));
    mockCreateSplit.mockImplementation(async (_s, _a, label, name, train, test) => doc(name, { label, train, test }));
    mockGetSplit.mockImplementation(async (_s, _a, _label, name) => doc(name));
  });
  const saved = () => { const [, , , , train, test] = mockCreateSplit.mock.calls[0]; return train.length + test.length; };

  it('nothing can be chosen or saved until the annotated images are read, and the page says so', async () => {
    const stems = later<Set<string>>();
    mockAnnotatedStems.mockReturnValue(stems.answer);
    splitView();
    await screen.findByRole('button', { name: 'Auto-distribute' });
    await waitFor(() => expect(screen.getByTestId('split-pending')).toHaveTextContent('Loading annotations...'));
    expect(auto()).toBeDisabled();
    expect(save()).toBeDisabled();
    await stems.arrive(new Set(TEN));
    await waitFor(() => expect(auto()).toBeEnabled());
  });

  it('nor when they could not be read, though a saved split can still be trained on', async () => {
    mockAnnotatedStems.mockRejectedValue(new Error('connection lost'));
    mockListSplits.mockResolvedValue([summary()]);
    mockGetSplit.mockResolvedValue(doc());
    splitView();
    await waitFor(() => expect(screen.getByTestId('split-pending')).toHaveTextContent(/Could not read the annotations/));
    expect(auto()).toBeDisabled();
    expect(await screen.findByRole('button', { name: 'Next: train' })).toBeEnabled();
  });

  it('nor is the way forward stuck then: without a saved split it reads them again', async () => {
    mockListImages.mockResolvedValue([{ stem: 'a', format: 'tif' }]);
    mockAnnotatedStems.mockRejectedValue(new Error('connection lost'));
    splitView();
    const again = await screen.findByRole('button', { name: 'Next: read the annotations again' });
    mockAnnotatedStems.mockResolvedValue(new Set(['a']));
    await userEvent.click(again);
    expect(await screen.findByRole('button', { name: 'Next: distribute the images' })).toBeEnabled();
  });

  it('after a change of label nothing works on the images of the label before', async () => {
    const nuclei = later<Set<string>>();
    mockAnnotatedStems.mockImplementation((_m: unknown, _a: unknown, label: string) =>
      label === 'dividing' ? Promise.resolve(new Set(['n0'])) : nuclei.answer);
    app(`/colab/${ALIAS}?view=split&label=dividing`, <Link to={`/colab/${ALIAS}?view=split&label=${LABEL}`}>other label</Link>);
    await waitFor(() => expect(auto()).toBeEnabled());
    await userEvent.click(screen.getByText('other label'));
    await waitFor(() => expect(auto()).toBeDisabled());
    expect(screen.queryByRole('button', { name: /^n0 is/ })).toBeNull();
    await nuclei.arrive(new Set(TEN));
    await waitFor(() => expect(auto()).toBeEnabled());
    await userEvent.click(auto());
    await userEvent.click(save());
    await waitFor(() => expect(mockCreateSplit).toHaveBeenCalledTimes(1));
    // All but the two that stay out to score the model on.
    expect(saved()).toBe(8);
  });

  it('a late answer for the label before is not taken for the one that is open', async () => {
    const old = later<Set<string>>();
    mockAnnotatedStems.mockImplementation((_m: unknown, _a: unknown, label: string) =>
      label === 'dividing' ? old.answer : Promise.resolve(new Set(TEN)));
    app(`/colab/${ALIAS}?view=split&label=dividing`, <Link to={`/colab/${ALIAS}?view=split&label=${LABEL}`}>other label</Link>);
    await waitFor(() => expect(mockAnnotatedStems).toHaveBeenCalled());
    await userEvent.click(screen.getByText('other label'));
    await waitFor(() => expect(list()).toHaveTextContent('10 annotated'));
    await old.arrive(new Set(['n0']));
    expect(list()).toHaveTextContent('10 annotated');
    expect(auto()).toBeEnabled();
  });

  it('a late list of the labels does not take the page back to the label before', async () => {
    mockAnnotatedStems.mockImplementation((_m: unknown, _a: unknown, label: string) =>
      Promise.resolve(new Set(label === 'dividing' ? ['n0'] : TEN)));
    const labels = later<unknown>();
    mockDiscoverLabels.mockReturnValueOnce(labels.answer);
    app(`/colab/${ALIAS}?view=split&label=dividing`, <Link to={`/colab/${ALIAS}?view=split&label=${LABEL}`}>other label</Link>);
    await waitFor(() => expect(mockDiscoverLabels).toHaveBeenCalled());
    await userEvent.click(screen.getByText('other label'));
    await waitFor(() => expect(list()).toHaveTextContent('10 annotated'));
    await labels.arrive([{ name: LABEL, description: '' }, { name: 'dividing', description: '' }]);
    expect(screen.getByRole('heading', { name: `Data split: ${LABEL}` })).toBeInTheDocument();
    expect(list()).toHaveTextContent('10 annotated');
  });

  it('a split saved for one label is not opened under another one', async () => {
    mockAnnotatedStems.mockResolvedValue(new Set(TEN));
    const answer = later<unknown>();
    mockCreateSplit.mockReturnValue(answer.answer);
    app(`/colab/${ALIAS}?view=split&label=dividing`, <Link to={`/colab/${ALIAS}?view=split&label=${LABEL}`}>other label</Link>);
    await waitFor(() => expect(auto()).toBeEnabled());
    await userEvent.click(auto());
    await userEvent.click(save());
    await waitFor(() => expect(mockCreateSplit).toHaveBeenCalled());
    await userEvent.click(screen.getByText('other label'));
    await answer.arrive(doc('default', { label: 'dividing', train: ['n0'] }));
    await waitFor(() => expect(auto()).toBeEnabled());
    expect(screen.queryByRole('option', { name: /^default/ })).toBeNull();
    expect(save()).toBeInTheDocument();
    // It is saved, and the dataset page counts it.
    await userEvent.click(screen.getByRole('button', { name: /back/i }));
    expect(await screen.findByTestId('data-split')).toHaveTextContent('Data splits (1)');
  });

  it('does not save when more images are annotated than the user chose from, and says how many', async () => {
    mockAnnotatedStems.mockResolvedValue(new Set(['n0']));
    splitView();
    await waitFor(() => expect(auto()).toBeEnabled());
    await userEvent.click(await screen.findByRole('button', { name: /^n0 is unused/ }));
    mockAnnotatedStems.mockResolvedValue(new Set(TEN));
    await userEvent.click(save());
    expect(await screen.findByText('Not saved: 9 images are new in the list. Check the split and save it again.')).toBeInTheDocument();
    expect(mockCreateSplit).not.toHaveBeenCalled();
    expect(list()).toHaveTextContent('10 annotated');
    // What was chosen is still chosen.
    expect(screen.getByRole('button', { name: /^n0 is train/ })).toBeInTheDocument();
    await userEvent.click(auto());
    await userEvent.click(save());
    await waitFor(() => expect(mockCreateSplit).toHaveBeenCalledTimes(1));
    expect(saved()).toBe(8);
    expect(screen.queryByText(/Not saved/)).toBeNull();
  });

  it('does not save when an image is gone', async () => {
    mockAnnotatedStems.mockResolvedValue(new Set(TEN));
    splitView();
    await waitFor(() => expect(auto()).toBeEnabled());
    await userEvent.click(auto());
    mockAnnotatedStems.mockResolvedValue(new Set(TEN.slice(1)));
    await userEvent.click(save());
    expect(await screen.findByText('Not saved: 1 image is gone from the list. Check the split and save it again.')).toBeInTheDocument();
    expect(mockCreateSplit).not.toHaveBeenCalled();
  });

  it('does not save when the list could not be checked, and says so', async () => {
    mockAnnotatedStems.mockResolvedValue(new Set(TEN));
    splitView();
    await waitFor(() => expect(auto()).toBeEnabled());
    await userEvent.click(auto());
    mockAnnotatedStems.mockRejectedValue(new Error('connection lost'));
    await userEvent.click(save());
    expect(await screen.findByText('Not saved: the annotated images could not be read. Try again.')).toBeInTheDocument();
    expect(mockCreateSplit).not.toHaveBeenCalled();
  });
});

describe('while a split is saved, and when the labels cannot be read', () => {
  const TEN = Array.from({ length: 10 }, (_, i) => `n${i}`);
  const later = <T,>() => {
    let arrive: (v: T) => void = () => {};
    let refuse: (e: Error) => void = () => {};
    return {
      answer: new Promise<T>((yes, no) => { arrive = yes; refuse = no; }),
      arrive: (v: T) => act(async () => { arrive(v); }),
      refuse: (e: Error) => act(async () => { refuse(e); }),
    };
  };
  const auto = () => screen.getByRole('button', { name: 'Auto-distribute' });
  const save = () => screen.getByRole('button', { name: 'Create data split' });
  const backButton = () => screen.getByRole('button', { name: /back/i });
  const picker = () => screen.getByRole('option', { name: '+ New split' }).closest('select') as HTMLSelectElement;
  beforeEach(() => {
    act(() => useToastStore.setState({ open: false, message: '', id: 0 }));
    mockDiscoverLabels.mockResolvedValue([{ name: LABEL, description: '' }, { name: 'other', description: '' }]);
    mockListImages.mockResolvedValue(TEN.map((stem) => ({ stem, format: 'tif' })));
    mockAnnotatedStems.mockResolvedValue(new Set(TEN));
    mockCreateSplit.mockImplementation(async (_s, _a, label, name, train, test) => doc(name, { label, train, test }));
    mockGetSplit.mockImplementation(async (_s, _a, _label, name) => doc(name));
  });
  /** Ready to save, with the check before the save still on its way. */
  const saving = async () => {
    app(`/colab/${ALIAS}?view=split&label=${LABEL}`, <><Link to={`/colab/${ALIAS}?view=split&label=other`}>other label</Link><Link to="/training">leave the page</Link></>);
    await waitFor(() => expect(auto()).toBeEnabled());
    await userEvent.click(auto());
    const check = later<Set<string>>();
    mockAnnotatedStems.mockImplementation((_m: unknown, _a: unknown, label: string) =>
      label === LABEL ? check.answer : Promise.resolve(new Set(TEN)));
    await userEvent.click(save());
    return check;
  };

  it('the dialog says that the labels could not be read, and tries again', async () => {
    mockLabelsListed.value = false;
    mockDiscoverLabels.mockResolvedValue([]);
    app(`/colab/${ALIAS}`);
    await screen.findByText(/Could not read the labels/);
    await userEvent.click(screen.getByTestId('data-split'));
    const dialog = (await screen.findByRole('heading', { name: 'Choose a label' })).closest('div.fixed') as HTMLElement;
    expect(await within(dialog).findByText('Could not read the labels of this dataset.')).toBeInTheDocument();
    expect(dialog).not.toHaveTextContent(/No labels have been created/);
    mockLabelsListed.value = true;
    mockDiscoverLabels.mockResolvedValue([{ name: LABEL, description: '' }]);
    await userEvent.click(within(dialog).getByRole('button', { name: 'Try again' }));
    expect(await within(dialog).findByRole('button', { name: /^cells/ })).toBeInTheDocument();
    expect(dialog).not.toHaveTextContent(/Could not read/);
  });

  it('control: the dialog says that there are none when there are none', async () => {
    mockDiscoverLabels.mockResolvedValue([]);
    render(<LabelSelectDialog artifactManager={MANAGER} artifactId={ARTIFACT} role="owner" onClose={() => {}} onSelect={() => {}} />);
    expect(await screen.findByText('No labels have been created for this dataset yet.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  it('no other split and no way out of the label can be chosen', async () => {
    const check = await saving();
    expect(picker()).toBeDisabled();
    expect(backButton()).toBeDisabled();
    expect(screen.getByPlaceholderText('Split name')).toBeDisabled();
    await check.arrive(new Set(TEN));
    await waitFor(() => expect(mockCreateSplit).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(picker()).toBeEnabled());
    expect(backButton()).toBeEnabled();
  });

  it('the image cannot be opened for annotation either, which leaves the page', async () => {
    const check = await saving();
    expect(screen.getByTestId('annotate-image')).toBeDisabled();
    await check.arrive(new Set(TEN));
    await waitFor(() => expect(screen.getByTestId('annotate-image')).toBeEnabled());
  });

  describe('says where the user is by then what happened, when the page itself was left', () => {
    const leave = async () => {
      const check = await saving();
      await userEvent.click(screen.getByText('leave the page'));
      await waitFor(() => expect(screen.queryByTestId('images-panel')).toBeNull());
      return check;
    };
    const said = () => useToastStore.getState().message;

    it('the list had changed', async () => {
      const check = await leave();
      await check.arrive(new Set(TEN.slice(1)));
      await waitFor(() => expect(said()).toBe('Split for "cells": Not saved: 1 image is gone from the list. Check the split and save it again.'));
      expect(mockCreateSplit).not.toHaveBeenCalled();
    });

    it('the list could not be read', async () => {
      const check = await leave();
      await check.refuse(new Error('connection lost'));
      await waitFor(() => expect(said()).toBe('Split for "cells": Not saved: the annotated images could not be read. Try again.'));
      expect(mockCreateSplit).not.toHaveBeenCalled();
    });

    it('the service refused it', async () => {
      mockCreateSplit.mockRejectedValue(new Error('A split of this name exists.'));
      const check = await leave();
      await check.arrive(new Set(TEN));
      await waitFor(() => expect(said()).toBe('Split for "cells": A split of this name exists.'));
    });

    it('control: nothing is wrong, so it is saved and nothing is said', async () => {
      const check = await leave();
      await check.arrive(new Set(TEN));
      await waitFor(() => expect(mockCreateSplit).toHaveBeenCalledTimes(1));
      await act(async () => {});
      expect(said()).toBe('');
    });
  });

  it('says so when the browser leaves the label all the same, before the split was saved', async () => {
    const check = await saving();
    await userEvent.click(screen.getByText('other label'));
    await check.arrive(new Set(TEN));
    await waitFor(() => expect(useToastStore.getState().message).toBe('The split for "cells" was not saved, because you left it.'));
    expect(mockCreateSplit).not.toHaveBeenCalled();
  });
});
