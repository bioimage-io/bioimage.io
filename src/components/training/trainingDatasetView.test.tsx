import React from 'react';
import { act, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom';
import TrainingPage from './TrainingPage';
import { setTrainingServiceOverride } from '../../utils/trainingServicePin';

/**
 * The user's actual click, end to end: the training route renders the real
 * dataset view for a real label.
 *
 * WHY THIS IS A SECOND FILE. `trainingKernelProvider.test.tsx` mocks the three
 * route elements down to a probe, which is what lets it be a test about a React
 * provider rather than about the Hypha store. The cost is that it cannot show
 * the REAL view renders: its red is a probe calling `useSharedKernel`, so it
 * proves a probe needs a provider. A reviewer was right to reject the claim
 * that the committed tests covered the reported click, and this file is that
 * coverage. The two cannot live in one file, because this one needs
 * `FinetunePage` and `Finetune` UNMOCKED.
 *
 * `KernelContext` is NOT mocked here. That is the whole point: the pre-existing
 * mount tests for this view stub the kernel module wholesale, which is exactly
 * why they stayed green while the published page was blank. Everything stubbed
 * below is data (the broker, the artifact layer, the training capabilities and
 * the Hypha store), and nothing stubbed is the thing under test.
 */

const OWNER = { id: 'github|1', email: 'owner@example.org' };
const ALIAS = 'annotation-abc';
const ARTIFACT = `bioimage-io/${ALIAS}`;
const LABEL = 'cells';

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
  resolvePinnedTrainingService: async () => ({ list_training_sessions: async () => mockSessions.value }),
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

const walkTo = (search: string) =>
  render(
    <MemoryRouter initialEntries={[`/training/${ALIAS}/finetune${search}`]}>
      <Routes>
        <Route path="/training/*" element={<TrainingPage />} />
      </Routes>
    </MemoryRouter>,
  );

describe('the reported click: training route, dataset, label chip', () => {
  // THE REPORTED CASE. With `TrainingPage.tsx` at its pre-fix state
  // this fails, and it fails the way the user saw: nothing renders.
  it('renders the real dataset view for the chosen label', async () => {
    walkTo(`?label=${LABEL}`);
    // Asked for by a sentence a reader actually sees, and one that NAMES the
    // chosen label, rather than by a test id. A test id can sit on a tree that
    // rendered nothing else, and the complaint was a blank page. This string
    // comes from inside the dataset view's configure state, so it cannot be
    // satisfied by the training page's own header.
    expect(
      await screen.findByText(
        `Assign images from the list on the left, then create a split for "${LABEL}".`,
      ),
    ).toBeInTheDocument();
  });

  it('reaches the parts of the view a reader needs, not just its first line', async () => {
    // One string could survive a half-rendered tree. These are from different
    // panels of the configure view: the split builder, the trainer choice and
    // the step that leaves for the parameters page.
    walkTo(`?label=${LABEL}`);
    expect(await screen.findByText(/Split builder/i)).toBeInTheDocument();
    expect(await screen.findByText(/Continue to training/i)).toBeInTheDocument();
    expect(await screen.findByText(/micro-SAM/i)).toBeInTheDocument();
  });

  it('does not go blank: the page has content, which is what was reported missing', async () => {
    const { container } = walkTo(`?label=${LABEL}`);
    await screen.findByText(
      `Assign images from the list on the left, then create a split for "${LABEL}".`,
    );
    // The published symptom was the body at ZERO characters, so the absence is
    // asserted and not only the presence. Measured at 822 here; the bound is
    // well under that so ordinary copy edits do not make this case lie.
    expect((container.textContent ?? '').length).toBeGreaterThan(400);
  });

  it('still renders the label-picker state when no label is chosen yet', async () => {
    // The step before the click. It shares the route and must not have been
    // broken by the provider, and unlike the case above it does not reach the
    // dataset view at all, so it would stay green if the view were removed.
    walkTo('');
    expect(await screen.findByText(/Choose what to train on/i)).toBeInTheDocument();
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
    walkTo(`?label=${LABEL}`);
    await userEvent.click(await screen.findByRole('button', { name: /auto-distribute/i }));
    await arrive();
    expect(await screen.findByRole('option', { name: 'trained-split (trained)' })).toBeInTheDocument();
    expect(picker().value).toBe('__new__');
  });

  it('control: with nothing started, the saved split opens as before', async () => {
    const arrive = lateSplits();
    walkTo(`?label=${LABEL}`);
    await screen.findByRole('button', { name: /auto-distribute/i });
    await arrive();
    await waitFor(() => expect(picker().value).toBe('trained-split'));
  });

  it('stay on the new split when only its name was typed', async () => {
    const arrive = lateSplits();
    walkTo(`?label=${LABEL}`);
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
    walkTo(`?label=${LABEL}`);
    await waitFor(() => expect(picker().value).toBe('trained-split'));
    expect(await auto()).toBeDisabled();
    expect(screen.getByRole('button', { name: /^a is unused/i })).toBeDisabled();
    expect(screen.getByRole('button', { name: /extend split/i })).toBeDisabled();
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
    walkTo(`?label=${LABEL}`);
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
    render(
      <MemoryRouter initialEntries={[`/training/${ALIAS}/finetune?label=${LABEL}`]}>
        <Link to={`/training/${ALIAS}/finetune?label=${OTHER}`}>go to other</Link>
        <Routes>
          <Route path="/training/*" element={<TrainingPage />} />
        </Routes>
      </MemoryRouter>,
    );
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
  walkTo(`?label=${LABEL}`);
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
    walkTo(`?label=${LABEL}`);
    const auto = await screen.findByRole('button', { name: /auto-distribute/i });
    await waitFor(() => expect(auto).toBeEnabled());
    await userEvent.click(auto);
    await waitFor(() => expect(create()).toBeEnabled());
  };
  const create = () => screen.getByRole('button', { name: 'Create split' });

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
    walkTo(`?label=${LABEL}`);
    expect(await screen.findByText('The list is not readable.')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/Traceback/);
  });

  it('shows one sentence when one split cannot be read', async () => {
    mockListSplits.mockResolvedValue([{ name: 'saved', label: LABEL, checkpoint: null }]);
    mockGetSplit.mockRejectedValue(refusal('The split is not readable.'));
    walkTo(`?label=${LABEL}`);
    expect(await screen.findByText('The split is not readable.')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/Traceback/);
  });
});

describe('which trainers the page offers', () => {
  const model = (model_type: string, backend: string, family: string) => ({ model_type, backend, family, size: 'base', trainable: true });
  const interactive = model('vit_b_lm-interactive', 'microsam-interactive', 'lm');

  it('leaves out the ones it has no name for, with their base models', async () => {
    mockCapabilities.value = { models: [model('vit_b_lm', 'microsam', 'lm'), model('cpsam', 'cellpose', 'cellpose'), interactive] };
    walkTo(`?label=${LABEL}`);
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
    walkTo(`?label=${LABEL}`);
    expect(await screen.findByRole('button', { name: 'Exported model' })).toBeDisabled();
    await waitFor(() => expect(screen.queryByText(/Looking for checkpoints/)).toBeNull());
    expect(screen.getByRole('button', { name: 'Previous run' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Exported model' })).toBeDisabled();
  });

  it('control: continues the runs and exported models of the trainers it offers', async () => {
    mockCapabilities.value = { models: both, parameters: [] };
    mockSessions.value = { a: run('2026-01-01-000000-aaaaaaaa', 'cpsam', 'cellpose'), b: run('2026-01-01-000000-bbbbbbbb', 'vit_b_lm-interactive', 'microsam-interactive') };
    mockExports.value = [exported('prompts', 'vit_b_lm-interactive'), exported('cells', 'cpsam')];
    walkTo(`?label=${LABEL}`);
    const source = await screen.findByRole('button', { name: 'Exported model' });
    await waitFor(() => expect(source).toBeEnabled());
    await userEvent.click(source);
    expect(screen.getByRole('option', { name: /cells/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /prompts/ })).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: 'Previous run' }));
    expect(screen.getByRole('option', { name: /aaaa/ })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /bbbb/ })).toBeNull();
  });

  it('leaves out a trainer the service refuses to start', async () => {
    mockCapabilities.value = { models: [{ ...both[0], allowlisted: false }, both[1]] };
    walkTo(`?label=${LABEL}`);
    expect(await screen.findByRole('button', { name: 'Cellpose-SAM' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'micro-SAM' })).toBeNull();
  });

  it('says so, and starts nothing, when the service has only such ones', async () => {
    mockCapabilities.value = { models: [interactive] };
    mockListSplits.mockResolvedValue([{ name: 'saved', label: LABEL, checkpoint: null }]);
    mockGetSplit.mockResolvedValue({ name: 'saved', label: LABEL, train: ['a'], test: [], annotation_counts: { a: 1 }, history: [], checkpoint: null });
    walkTo(`?label=${LABEL}`);
    expect(await screen.findByText(/This service has no trainer that this page can start/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Base' })).toBeNull();
    const next = screen.getByRole('button', { name: 'Continue to training' });
    await waitFor(() => expect(next).toHaveAttribute('title', 'This service has no trainer that this page can start.'));
    expect(next).toBeDisabled();
  });

  it('asks for a base model when the preset one is not on this service', async () => {
    mockCapabilities.value = { models: [both[1]] };
    mockListSplits.mockResolvedValue([{ name: 'saved', label: LABEL, checkpoint: null }]);
    mockGetSplit.mockResolvedValue({ name: 'saved', label: LABEL, train: ['a'], test: [], annotation_counts: { a: 1 }, history: [], checkpoint: null });
    walkTo(`?label=${LABEL}`);
    const next = await screen.findByRole('button', { name: 'Continue to training' });
    await waitFor(() => expect(next).toHaveAttribute('title', 'Pick a base model.'));
    expect(next).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Base' }));
    await waitFor(() => expect(next).toBeEnabled());
  });

  it('continues no run of a model the service no longer trains', async () => {
    mockCapabilities.value = { models: [both[1]], parameters: [] };
    mockSessions.value = { a: run('2026-01-01-000000-aaaaaaaa', 'vit_b_lm', 'microsam') };
    walkTo(`?label=${LABEL}`);
    await screen.findByRole('button', { name: 'Cellpose-SAM' });
    await waitFor(() => expect(screen.queryByText(/Looking for checkpoints/)).toBeNull());
    expect(screen.getByRole('button', { name: 'Previous run' })).toBeDisabled();
  });

  it('goes back to the base model when the run picked by hand leaves the list', async () => {
    mockListSplits.mockResolvedValue([{ name: 'saved', label: LABEL, checkpoint: null }]);
    mockGetSplit.mockResolvedValue({ name: 'saved', label: LABEL, train: ['a'], test: [], annotation_counts: { a: 1 }, history: [], checkpoint: null });
    mockSessions.value = {
      a: { ...run('2026-01-01-000000-aaaaaaaa', 'cpsam', 'cellpose'), end_time: 2 },
      b: run('2026-01-01-000000-bbbbbbbb', 'vit_b_lm', 'microsam'),
    };
    walkTo(`?label=${LABEL}`);
    const previous = await screen.findByRole('button', { name: 'Previous run' });
    await waitFor(() => expect(previous).toBeEnabled());
    await userEvent.click(previous);
    const pick = screen.getByRole('option', { name: /bbbb/ });
    await userEvent.selectOptions(pick.closest('select')!, pick);
    // The list of the service arrives, and has no micro-SAM.
    mockCapabilities.value = { models: [{ ...both[1], model_type: 'cpsam' }], parameters: [] };
    fireEvent.change(screen.getByRole('slider'), { target: { value: '60' } });
    await waitFor(() => expect(screen.queryByRole('option', { name: /aaaa|bbbb/ })).toBeNull());
    // The one that is left can be picked, and is then the one that is used.
    await userEvent.click(screen.getByRole('button', { name: 'Previous run' }));
    expect(screen.getByRole('option', { name: /aaaa/ })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Continue to training' })).toBeEnabled());
  });

  describe('with a model in the page address, and everything else ready', () => {
    const REFUSAL = 'This page cannot start runs with this model. Go back to the dataset and pick another base model.';
    const openWith = async (type: string) => {
      // The split holds a training image, and a service set by hand is a target.
      mockGetDatasetIndex.mockResolvedValue({ images: [], labels: [{ name: LABEL }] });
      mockGetTrainingUrls.mockResolvedValue({ train: [{ stem: 'a' }], test: [] });
      setTrainingServiceOverride('x/y:model-finetune');
      walkTo(`?label=${LABEL}&split=saved&model=${type}`);
      const start = await screen.findByRole('button', { name: /start training/i });
      await screen.findByText(/1 training image/);
      return start;
    };
    afterEach(() => setTrainingServiceOverride(null));

    it('starts a model of the service', async () => {
      mockCapabilities.value = { models: both, parameters: [] };
      expect(await openWith('cpsam')).toBeEnabled();
      expect(document.body).toHaveTextContent(/training cpsam from its base weights/);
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
      expect(document.body).not.toHaveTextContent(/interactive|vit_b_lm|cpsam|base weights/);
    });

    it('waits for the list of the service, and does not call that a refusal', async () => {
      const start = await openWith('cpsam');
      expect(start).toBeDisabled();
      expect(start).toHaveAttribute('title', 'Asking the training service which models it can train.');
      expect(screen.queryByText(REFUSAL)).toBeNull();
    });
  });
});
