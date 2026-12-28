import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { folderOf, releaseFolder, setShared, uploadFromFolder } from '../../store/mountedFolder';
import DatasetOverview from './DatasetOverview';
import { recallFlowCounts } from './datasetFlow';
import { useToastStore } from '../../store/toastStore';

/**
 * The next-step strip, MOUNTED.
 *
 * `datasetNextStep.test.ts` pins the rule. It cannot tell you the page asks
 * the rule the right question, or that pressing the button does the thing the
 * button says. Those are the two ways this wiring can be wrong while every
 * unit case stays green, so they are tested here by rendering the page and
 * clicking.
 *
 * The cost is the mock set below: the page wants a kernel, a router, a broker
 * and an artifact manager. Every implementation is set in `beforeEach` and
 * not in the `jest.mock` factories, because react-scripts sets
 * `resetMocks: true` and a `mockResolvedValue` written in a factory is wiped
 * before each test, leaving the function returning undefined.
 */

// Module-level so one case can hold a mount in flight. Each is reset to
// return undefined before every test (resetMocks), which is what the
// factory-made functions did before.
const mockExecuteCode = jest.fn();
const mockMountDirectory = jest.fn();
const mockRequestKernel = jest.fn();
// False makes the kernel not ready yet: no executeCode or mountDirectory, so a
// picked folder waits for it (the first part of a mount).
let mockKernelReady = true;
let mockKernelStatus = 'idle';
jest.mock('./KernelContext', () => ({
  useSharedKernel: () => ({
    executeCode: mockKernelReady ? mockExecuteCode : undefined,
    mountDirectory: mockKernelReady ? mockMountDirectory : undefined,
    requestKernel: mockRequestKernel,
    kernelStatus: mockKernelStatus,
  }),
}));

const mockGetDataset = jest.fn();
const mockDiscoverLabels = jest.fn();
// Whether the mocked file listing was really read (a refused one is not).
const mockLabelsListed = { value: true };
beforeEach(() => { mockLabelsListed.value = true; });
const mockListImages = jest.fn();
const mockLabelTotals = jest.fn();
const mockAnnotatedStems = jest.fn();
const mockListSplits = jest.fn();
const mockGetSplit = jest.fn();
const mockDeleteImageEverywhere = jest.fn();
const mockMarkLabelExample = jest.fn();
const mockPairs = { value: [] as object[] };
beforeEach(() => { mockPairs.value = []; });

jest.mock('./brokerApi', () => ({
  ...jest.requireActual('./brokerApi'),
  getDataset: (...a: unknown[]) => mockGetDataset(...a),
  listSplits: (...a: unknown[]) => mockListSplits(...a),
  getSplit: (...a: unknown[]) => mockGetSplit(...a),
  markLabelExample: (...a: unknown[]) => mockMarkLabelExample(...a),
}));

jest.mock('./datasetApi', () => ({
  ...jest.requireActual('./datasetApi'),
  discoverLabels: (...a: unknown[]) => mockDiscoverLabels(...a),
  discoverLabelsWithStatus: async (...a: unknown[]) => ({ labels: await mockDiscoverLabels(...a), listed: mockLabelsListed.value }),
  getLabelTotals: (...a: unknown[]) => mockLabelTotals(...a),
  getAnnotatedStems: (...a: unknown[]) => mockAnnotatedStems(...a),
  listImages: (...a: unknown[]) => mockListImages(...a),
  deleteImageEverywhere: (...a: unknown[]) => mockDeleteImageEverywhere(...a),
  listAnnotationPairs: async () => mockPairs.value,
  getLabelUsers: async () => ({}),
}));

const mockUploadLocalImages = jest.fn();
jest.mock('./uploadLocalImages', () => ({
  ...jest.requireActual('./uploadLocalImages'),
  uploadLocalImages: (...a: unknown[]) => mockUploadLocalImages(...a),
}));

// The link dialog has its own tests. Here it only says that it linked.
jest.mock('./ImportRemoteSourceModal', () => ({
  __esModule: true,
  default: ({ onImported, onClose }: any) => (
    <button type="button" onClick={() => { onImported({ stem: 'region-1' }); onClose(); }}>link it</button>
  ),
}));

jest.mock('../../hooks/useTrainingCapabilities', () => ({
  useTrainingCapabilities: () => ({ capabilities: null, loading: false, error: null }),
}));

/**
 * jsdom implements no layout, so `scrollIntoView` is simply absent from
 * Element. The page scrolls the selected image row into view once its list
 * arrives, so without this the whole tree throws AFTER the first data
 * arrives and unmounts. The symptom is the worst kind: every assertion fails
 * with "unable to find", which reads as "the feature is missing" rather than
 * "the page crashed", and it took a DOM dump to tell those apart.
 */
beforeAll(() => {
  Element.prototype.scrollIntoView = jest.fn();
});

const OWNER = { id: 'github|1', email: 'owner@example.org' };
const ARTIFACT = 'bioimage-io/annotation-abc';

interface World {
  isPublic?: boolean;
  images: string[];
  labels: string[];
  collaborators: number;
  annotated: string[];
}

/** A dataset in a given state, as the page's own calls would report it. */
const world = ({ images, labels, collaborators, annotated, isPublic = false }: World) => {
  mockGetDataset.mockResolvedValue({
    artifact_id: ARTIFACT,
    owner: OWNER,
    managers: Array.from({ length: collaborators }, (_, i) => ({ id: `github|m${i}` })),
    annotators: [],
    public: isPublic,
    labels: labels.map((name) => ({ name, description: '' })),
    role: 'owner',
    access_requests: [],
  });
  mockDiscoverLabels.mockResolvedValue(labels.map((name) => ({ name, description: '' })));
  mockListImages.mockResolvedValue(images.map((stem) => ({ stem, format: 'tif' })));
  mockLabelTotals.mockResolvedValue({
    annotatedStems: new Set(annotated),
    totalAnnotations: annotated.length,
    // REQUIRED on LabelTotals, and always constructed by getLabelTotals
    // (datasetApi.ts: built at 661, returned at 696, typed without a `?`).
    // Omitting it here made labelStats undefined and the finetune view threw
    // on render, which looks exactly like a page-blanking production crash
    // and is not one. A fixture that cannot occur is not evidence.
    perStemCounts: Object.fromEntries(annotated.map((stem: string) => [stem, 1])),
  });
  mockAnnotatedStems.mockResolvedValue(new Set(annotated));
  mockListSplits.mockResolvedValue([]);
  mockGetSplit.mockResolvedValue(null);
};

const tree = () => (
  <MemoryRouter>
    <DatasetOverview artifactId={ARTIFACT} server={{}} user={OWNER} artifactManager={{}} />
  </MemoryRouter>
);
const mountIt = () => render(tree());

/** Reports the current path, so a navigation can be asserted. */
const LocationProbe = () => {
  const loc = useLocation();
  return <span data-testid="where">{loc.pathname + loc.search}</span>;
};

beforeEach(() => {
  jest.clearAllMocks();
  world({ images: ['a', 'b'], labels: ['cells'], collaborators: 1, annotated: ['a'] });
});

describe('the page asks the rule the right question', () => {
  const only = async (step: string, label: string) => {
    const button = await screen.findByTestId(`dataset-next-step-${step}`);
    expect(button).toHaveTextContent(label);
    // One button, at the end of the step bar.
    expect(screen.getByTestId('next-step')).toContainElement(button);
    expect(screen.getAllByTestId(/^dataset-next-step-/)).toHaveLength(1);
    return button;
  };

  it('tells an owner with annotations and no split to make one, and one with a split to train', async () => {
    mountIt();
    await only('split', 'Next: create a data split');
    cleanup();
    mockListSplits.mockResolvedValue([{ name: 's', label: 'cells', n_train: 1, n_test: 0, ratio: 0.8, checkpoint: null }]);
    mountIt();
    await only('train', 'Next: train');
  });

  it('counts an annotation of any label, not only of the selected one', async () => {
    world({ images: ['a', 'b'], labels: ['cells', 'nuclei'], collaborators: 0, annotated: [] });
    mockLabelTotals.mockImplementation(async (_m: unknown, _a: unknown, label: string) => ({
      annotatedStems: new Set(label === 'nuclei' ? ['a'] : []), totalAnnotations: 1, perStemCounts: {},
    }));
    mountIt();
    await only('split', 'Next: create a data split');
  });

  it('tells an owner with no labels to add one', async () => {
    world({ images: ['a', 'b'], labels: [], collaborators: 1, annotated: [] });
    mountIt();
    await only('add-labels', 'Next: add labels');
  });

  it('tells an owner with no annotations to annotate, also one who works alone', async () => {
    world({ images: ['a', 'b'], labels: ['cells'], collaborators: 0, annotated: [] });
    mountIt();
    await only('annotate', 'Next: annotate');
    expect(screen.getByRole('button', { name: 'Share' })).toBeInTheDocument();
  });
});

describe('pressing it does what it says', () => {
  it('opens the new-label form when the step is to add labels', async () => {
    world({ images: ['a', 'b'], labels: [], collaborators: 1, annotated: [] });
    mountIt();
    // The control first: the form is NOT open before the click, so what the
    // click produces is the form and not something that was always there.
    await screen.findByTestId('dataset-next-step-add-labels');
    expect(screen.queryByLabelText('Label name')).toBeNull();
    await userEvent.click(screen.getByTestId('dataset-next-step-add-labels'));
    expect(await screen.findByLabelText('Label name')).toBeInTheDocument();
  });
});

describe('annotating one image needs a label', () => {
  const select = async () => userEvent.click((await screen.findAllByTitle('a'))[0]);

  it('cannot be pressed without a label, and says why', async () => {
    world({ images: ['a', 'b'], labels: [], collaborators: 1, annotated: [] });
    mountIt();
    await screen.findByTestId('dataset-next-step-add-labels');
    await select();
    expect(screen.getByTestId('annotate-image')).toBeDisabled();
    expect(screen.getByText('Add a label first.')).toBeInTheDocument();
  });

  it('can be pressed once there is one', async () => {
    world({ images: ['a', 'b'], labels: ['cells'], collaborators: 0, annotated: [] });
    mountIt();
    await screen.findByTestId('dataset-next-step-annotate');
    await select();
    await waitFor(() => expect(screen.getByTestId('annotate-image')).toBeEnabled());
    expect(screen.queryByText('Add a label first.')).toBeNull();
  });
});

describe('what the strip does NOT do', () => {
  it('stays away until the page knows enough to say something', async () => {
    // Every call left pending, so every count is absent. The rule answers
    // `unknown` and the strip must not render at all: a primary action that
    // guesses, then corrects itself, moves the button under the cursor.
    const never = new Promise(() => {});
    mockGetDataset.mockReturnValue(never);
    mockDiscoverLabels.mockReturnValue(never);
    mockListImages.mockReturnValue(never);
    mountIt();
    // Anchored on the page having rendered SOMETHING, or this asserts the
    // absence of a strip from an empty document, which would pass on a
    // component that renders nothing at all.
    await waitFor(() => expect(mockGetDataset).toHaveBeenCalled());
    expect(screen.queryByTestId('next-step')).toBeNull();
  });

  it('survives a label-totals payload with no annotatedStems', async () => {
    // A REGRESSION CASE, and it earns its place: the first version read
    // `labelTotals[label]?.annotatedStems.size`, where the optional link stops
    // after the index. An entry that exists with no `annotatedStems` then
    // threw, and because this runs during render it took the whole page down,
    // not just the strip.
    //
    // It was caught by a DIFFERENT suite that mounts this component with
    // exactly that payload shape, and only after rebasing onto a tree that
    // had it. That is too much luck to rely on, so the shape is pinned here.
    mockLabelTotals.mockResolvedValue({ images: 2, annotations: 1 } as never);
    mountIt();
    // The page must still be standing: something only a rendered page has.
    expect(await screen.findByTestId('dataset-danger-zone')).toBeInTheDocument();
    // And the strip stays away, because the count genuinely is unknown.
    expect(screen.queryByTestId('next-step')).toBeNull();
  });

  it('keeps Delete out of the action row and puts it under its own heading', async () => {
    // The review's finding was Delete at Download's weight in a flat row.
    // Both halves are asserted: it is in the section, and the section says
    // what deleting costs.
    mountIt();
    const zone = await screen.findByTestId('dataset-danger-zone');
    expect(zone).toHaveTextContent(/cannot be undone/i);
    expect(within(zone).getByRole('button', { name: /^delete$/i })).toBeInTheDocument();
  });
});

/**
 * The header, tested here rather than in a file of its own purely to reuse
 * the mock set above. Mounting this page costs seventy lines of kernel,
 * broker and artifact-manager doubles, and a second copy of them would drift
 * from this one.
 */
describe('the page header', () => {
  it('no longer prints the raw identifier as a line of text', async () => {
    mountIt();
    // Anchored on the page being up, so the absence below is an absence from
    // a rendered page and not from an empty document.
    expect(await screen.findByTestId('dataset-danger-zone')).toBeInTheDocument();
    // `toAlias` strips the workspace, so this is the string that used to sit
    // under the title.
    const printed = screen.queryAllByText('annotation-abc', { selector: 'p' });
    expect(printed).toEqual([]);
  });

  it('keeps the distinguishing end of a stem out of the truncated part', async () => {
    // Three wells from one plate, differing in their last two characters.
    // The list used to truncate from the right, so all three read the same.
    world({
      images: [
        'C2_0_0_0_BF_LED_matrix_full_BC',
        'C2_0_0_0_BF_LED_matrix_full_BL',
        'C2_0_0_0_BF_LED_matrix_full_BR',
      ],
      labels: ['cells'],
      collaborators: 1,
      annotated: ['C2_0_0_0_BF_LED_matrix_full_BC'],
    });
    mountIt();
    await screen.findByTestId('dataset-danger-zone');
    for (const suffix of ['_full_BC', '_full_BL', '_full_BR']) {
      // The tail sits in its own non-truncating element, so each one is a
      // text node of its own and can be found.
      const tail = await screen.findByText((_t, node) => {
        const text = node?.textContent ?? '';
        return (
          node?.tagName === 'SPAN' &&
          node.children.length === 0 &&
          text.endsWith(suffix) &&
          !node.className.includes('truncate')
        );
      });
      expect(tail).toBeInTheDocument();
    }
  });

  it('says what a green tick means, rather than only that something is done', async () => {
    world({ images: ['a', 'b'], labels: ['cells'], collaborators: 1, annotated: ['a'] });
    mountIt();
    await screen.findByTestId('dataset-danger-zone');
    // Scoped to the selected label, which the tick never said out loud.
    expect(await screen.findByLabelText('Annotated for cells')).toBeInTheDocument();
    // The absence half: exactly one row carries it, since only one stem is
    // annotated. Without this a tick on every row would pass.
    expect(screen.getAllByLabelText('Annotated for cells')).toHaveLength(1);
  });

  it('offers the identifier through a copy control instead', async () => {
    mountIt();
    await screen.findByTestId('dataset-danger-zone');
    const copy = screen.getByRole('button', { name: 'Copy dataset identifier' });
    expect(copy).toBeInTheDocument();
    // And it carries the right value. Without this the case passes against a
    // button that copies the empty string.
    const writeText = jest.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
      writable: true,
    });
    await userEvent.click(copy);
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('annotation-abc'));
    Object.defineProperty(navigator, 'clipboard', {
      value: undefined,
      configurable: true,
      writable: true,
    });
  });
});

/**
 * The other three branches.
 *
 * A review found this suite clicked only two of the five, so swapping the
 * handlers behind train, annotate and add-images left it green. Each case
 * below establishes the ABSENCE of its target first, the way the two existing
 * click cases do, so a handler wired to something else cannot pass by landing
 * on a thing that was always on the page.
 */
describe('pressing the step does what the step says', () => {
  it('opens the label chooser when the step is to make a data split, and then the split view', async () => {
    // The heading alone cannot grade this. Annotate and split open the SAME
    // component with the SAME heading, so a split handler wired to the
    // annotate dialog produces an identical first screen. Choosing a label is
    // where the two part: annotate navigates away, split opens the split
    // view of this page.
    world({ images: ['a', 'b'], labels: ['cells', 'nuclei'], collaborators: 1, annotated: ['a'] });
    render(
      <MemoryRouter>
        <LocationProbe />
        <DatasetOverview artifactId={ARTIFACT} server={{}} user={OWNER} artifactManager={{}} />
      </MemoryRouter>,
    );
    await screen.findByTestId('data-split');
    expect(screen.queryByRole('heading', { name: /choose a label/i })).toBeNull();

    await userEvent.click(screen.getByTestId('data-split'));
    expect(await screen.findByRole('heading', { name: /choose a label/i })).toBeInTheDocument();

    // Scoped to the dialog. The page's own label list exposes a role=button
    // with the same name, so an unscoped query matches two elements and the
    // case fails for a reason that has nothing to do with the handler.
    const heading = await screen.findByRole('heading', { name: /choose a label/i });
    const dialog = heading.closest('div.fixed') as HTMLElement;
    await userEvent.click(within(dialog).getByRole('button', { name: /cells/i }));

    // The positive half, and the one that does the work: only the split
    // view renders a split builder. Asserting just "did not navigate" would
    // pass for a handler that does nothing at all.
    expect(await screen.findByTestId('split-count-train')).toBeInTheDocument();
    expect(screen.getByTestId('where').textContent).not.toMatch(/\/colab\/annotate/);
  });

  it('goes to the annotator when the step is to annotate', async () => {
    world({ images: ['a', 'b'], labels: ['cells'], collaborators: 1, annotated: [] });
    render(
      <MemoryRouter>
        <LocationProbe />
        <DatasetOverview artifactId={ARTIFACT} server={{}} user={OWNER} artifactManager={{}} />
      </MemoryRouter>,
    );
    await screen.findByTestId('dataset-next-step-annotate');
    // Not already there, so arriving is what the click produced.
    expect(screen.getByTestId('where').textContent).not.toMatch(/\/colab\/annotate/);

    await userEvent.click(screen.getByTestId('dataset-next-step-annotate'));
    await waitFor(() => {
      expect(screen.getByTestId('where').textContent).toMatch(/\/colab\/annotate/);
    });
  });

  it('opens a file picker when the step is to add images', async () => {
    // jsdom has no File System Access API, so canMountLocalFolder() is false
    // and this branch takes the hidden-input route rather than a mount. That
    // is the route a Firefox or Safari user takes too.
    world({ images: [], labels: ['cells'], collaborators: 1, annotated: [] });
    const clicks: string[] = [];
    const realClick = HTMLInputElement.prototype.click;
    HTMLInputElement.prototype.click = function spy(this: HTMLInputElement) {
      clicks.push(this.type);
    };
    try {
      mountIt();
      await screen.findByTestId('dataset-next-step-add-images');
      expect(clicks).toHaveLength(0);

      await userEvent.click(screen.getByTestId('dataset-next-step-add-images'));
      await userEvent.click(screen.getByRole('menuitem', { name: /Upload files/ }));
      await waitFor(() => expect(clicks).toContain('file'));
    } finally {
      HTMLInputElement.prototype.click = realClick;
    }
  });
});

describe('the step bar on the dataset page', () => {
  it('shows Data done and Labels as the step here, once the dataset has images', async () => {
    mountIt();
    const labels = await screen.findByTestId('flow-step-labels');
    await waitFor(() => expect(screen.getByTestId('flow-step-data')).toHaveAttribute('data-state', 'done'));
    expect(labels).toHaveAttribute('aria-current', 'step');
    // Train is never locked here: whether a run finished is not known on this page.
    expect(screen.getByTestId('flow-step-train')).not.toHaveAttribute('aria-disabled');
  });

  it('a dataset with no images is on Data, with Labels locked behind it', async () => {
    world({ images: [], labels: [], collaborators: 0, annotated: [] });
    mountIt();
    await waitFor(() => expect(screen.getByTestId('flow-step-labels')).toHaveAttribute('data-state', 'locked'));
    expect(screen.getByTestId('flow-step-data')).toHaveAttribute('aria-current', 'step');
  });

  // The step for this page used to navigate to the page already open, so
  // the click did nothing at all.
  it('Data on a dataset with images shows the images, and stays on the page', async () => {
    const scrolled: string[] = [];
    const real = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.getAttribute('data-testid') || '');
    };
    try {
      render(
        <MemoryRouter initialEntries={['/colab/annotation-abc']}>
          <DatasetOverview artifactId={ARTIFACT} server={{}} user={OWNER} artifactManager={{}} />
          <LocationProbe />
        </MemoryRouter>,
      );
      await waitFor(() => expect(screen.getByTestId('flow-step-data')).toHaveAttribute('data-state', 'done'));
      await userEvent.click(screen.getByTestId('flow-step-data'));
      expect(scrolled).toContain('images-panel');
      expect(screen.getByTestId('images-panel')).toHaveAttribute('data-flash', 'true');
      expect(screen.getByTestId('where').textContent).toBe('/colab/annotation-abc');
    } finally {
      Element.prototype.scrollIntoView = real;
    }
  });

  it('keeps what it measured for the training pages of this dataset', async () => {
    window.sessionStorage.clear();
    mountIt();
    await waitFor(() => expect(screen.getByTestId('flow-step-annotate')).toHaveAttribute('data-state', 'done'));
    const kept = recallFlowCounts('annotation-abc');
    expect(kept.imageCount).toBeGreaterThan(0);
    expect(kept.labelCount).toBeGreaterThan(0);
    expect(kept.annotatedCount).toBeGreaterThan(0);
  });

  it('goes to the training page from Train', async () => {
    render(
      <MemoryRouter>
        <DatasetOverview artifactId={ARTIFACT} server={{}} user={OWNER} artifactManager={{}} />
        <LocationProbe />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByTestId('flow-step-data')).toHaveAttribute('data-state', 'done'));
    await userEvent.click(screen.getByTestId('flow-step-train'));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toBe('/training/annotation-abc/finetune'));
  });
});

describe('label colours on the dataset page', () => {
  // The click-test failure was a label shown in two colours on two pages. The
  // annotate page colours from the broker's stored order, so this page must
  // too, and NOT from the file listing, whose order differs.
  it('colours each label from the broker order, not the file listing', async () => {
    world({ images: ['a'], labels: ['background', 'cells'], collaborators: 0, annotated: [] });
    mockGetDataset.mockResolvedValue({
      artifact_id: ARTIFACT,
      owner: OWNER,
      managers: [],
      annotators: [],
      public: false,
      labels: [{ name: 'cells', description: '' }, { name: 'background', description: '' }],
      role: 'owner',
      access_requests: [],
    });
    mountIt();
    await waitFor(() => expect(screen.getByTestId('label-colour-cells')).toHaveAttribute('data-colour', '#e69f00'));
    expect(screen.getByTestId('label-colour-background')).toHaveAttribute('data-colour', '#56b4e9');
  });

  it('shows the colour the owner chose, and leads from a label to drawing an example of it', async () => {
    world({ images: ['a'], labels: ['cells'], collaborators: 0, annotated: [] });
    mockGetDataset.mockResolvedValue({
      artifact_id: ARTIFACT, owner: OWNER, managers: [], annotators: [], public: false,
      labels: [{ name: 'cells', description: '', colour: '#123456' }], role: 'owner', access_requests: [],
    });
    render(
      <MemoryRouter>
        <LocationProbe />
        <DatasetOverview artifactId={ARTIFACT} server={{}} user={OWNER} artifactManager={{}} />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.getByTestId('label-colour-cells')).toHaveAttribute('data-colour', '#123456'));
    await userEvent.click(screen.getByRole('button', { name: 'Colour of cells' }));
    expect(screen.getByRole('button', { name: 'Reset to default' })).toHaveAttribute('aria-disabled', 'false');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await userEvent.click(screen.getByTestId('label-add-example-cells'));
    await userEvent.click(await screen.findByRole('tab', { name: 'Draw a new one' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Draw on this image' }));
    await waitFor(() => expect(screen.getByTestId('where').textContent).toMatch(/^\/colab\/annotate\?session_id=annotation-abc&label=cells&image=a&example=1$/));
  });

  // A label's place in the list is its number key on the annotate page, so
  // the list follows the broker's stored order too, not the files' (which
  // read alphabetically) and not annotation progress.
  it('lists the labels in the broker order, the order of the number keys', async () => {
    world({ images: ['a'], labels: ['alpha', 'bravo', 'charlie'], collaborators: 0, annotated: [] });
    mockGetDataset.mockResolvedValue({
      artifact_id: ARTIFACT,
      owner: OWNER,
      managers: [],
      annotators: [],
      public: false,
      labels: [{ name: 'charlie', description: '' }, { name: 'alpha', description: '' }, { name: 'bravo', description: '' }],
      role: 'owner',
      access_requests: [],
    });
    mountIt();
    await waitFor(() => expect(screen.getByTestId('label-colour-charlie')).toHaveAttribute('data-colour', '#e69f00'));
    const rows = screen.getAllByTestId(/^label-row-/).map((el) => el.getAttribute('data-testid'));
    expect(rows).toEqual(['label-row-charlie', 'label-row-alpha', 'label-row-bravo']);
  });

  // A label left in the record by a half-done delete has no files. It must
  // not hold the first colour (and key 1) while the list cannot show it.
  it('gives no colour to a label only the record lists', async () => {
    world({ images: ['a'], labels: ['background', 'cells'], collaborators: 0, annotated: [] });
    mockGetDataset.mockResolvedValue({
      artifact_id: ARTIFACT,
      owner: OWNER,
      managers: [],
      annotators: [],
      public: false,
      labels: [{ name: 'gone', description: '' }, { name: 'cells', description: '' }, { name: 'background', description: '' }],
      role: 'owner',
      access_requests: [],
    });
    mountIt();
    await waitFor(() => expect(screen.getByTestId('label-colour-cells')).toHaveAttribute('data-colour', '#e69f00'));
    expect(screen.getByTestId('label-colour-background')).toHaveAttribute('data-colour', '#56b4e9');
  });
});

describe('dropping files on the dataset page', () => {
  // A drop that carries one real file, so a drop the page TAKES reaches the
  // upload. Whether the browser default was prevented says nothing about
  // that: every file drop is swallowed, taken or not.
  const fileDragEvent = (type: string) => {
    const file = new File(['x'], 'dropped.png', { type: 'image/png' });
    const e = new Event(type, { bubbles: true, cancelable: true });
    Object.defineProperty(e, 'dataTransfer', { value: { types: ['Files'], files: [file], items: [] } });
    window.dispatchEvent(e);
    return e;
  };
  const settle = () => new Promise((r) => setTimeout(r, 50));
  beforeEach(() => mockUploadLocalImages.mockResolvedValue([]));

  // Review nit: the listener sat above the page's early returns, so a drop on
  // the loading spinner, or by someone who may not add images, was uploaded.
  it('takes no drop before the dataset and the role are known', async () => {
    let resolveDataset: (v: unknown) => void = () => {};
    mockGetDataset.mockReturnValue(new Promise((r) => { resolveDataset = r; }));
    mountIt();
    // Swallowed, so the browser does not open the file, but not uploaded.
    expect(fileDragEvent('drop').defaultPrevented).toBe(true);
    await settle();
    expect(mockUploadLocalImages).not.toHaveBeenCalled();
    resolveDataset({
      artifact_id: ARTIFACT, owner: OWNER, managers: [], annotators: [], public: false,
      labels: [{ name: 'cells', description: '' }], role: 'owner', access_requests: [],
    });
    await waitFor(() => expect(screen.getByTestId('label-colour-cells')).toBeInTheDocument());
    await settle();
    fileDragEvent('drop');
    await waitFor(() => expect(mockUploadLocalImages).toHaveBeenCalledTimes(1));
  });

  it('takes no drop from an annotator', async () => {
    mockGetDataset.mockResolvedValue({
      artifact_id: ARTIFACT, owner: OWNER, managers: [], annotators: [], public: false,
      labels: [{ name: 'cells', description: '' }], role: 'annotator', access_requests: [],
    });
    mountIt();
    await waitFor(() => expect(mockGetDataset).toHaveBeenCalled());
    await settle();
    expect(fileDragEvent('drop').defaultPrevented).toBe(true);
    await settle();
    expect(mockUploadLocalImages).not.toHaveBeenCalled();
  });

  // The record is kept when the files could not be read: a refused listing
  // that happened to hold one label must not move it to the first colour.
  it('keeps the record order when the file listing was not really read', async () => {
    mockLabelsListed.value = false;
    world({ images: ['a'], labels: ['cells'], collaborators: 0, annotated: [] });
    mockGetDataset.mockResolvedValue({
      artifact_id: ARTIFACT,
      owner: OWNER,
      managers: [],
      annotators: [],
      public: false,
      labels: [{ name: 'gone', description: '' }, { name: 'cells', description: '' }],
      role: 'owner',
      access_requests: [],
    });
    mountIt();
    await waitFor(() => expect(screen.getByTestId('label-colour-cells')).toHaveAttribute('data-colour', '#56b4e9'));
  });
});

// Asked beside the image, not in a browser popup, and a failure is said
// there too, with the question still open.
describe('deleting an image on the dataset page', () => {
  beforeEach(() => useToastStore.setState({ open: false, message: '', id: 0 }));
  const openConfirm = async () => {
    world({ images: ['a', 'b'], labels: ['cells'], collaborators: 0, annotated: [] });
    mountIt();
    const deleteButtons = await screen.findAllByRole('button', { name: 'Delete image from the dataset' });
    await userEvent.click(deleteButtons[0]);
    return screen.findByTestId('confirm-delete-image');
  };

  it('asks inline, not with a browser popup, and deletes only on Delete', async () => {
    const popup = jest.spyOn(window, 'confirm');
    mockDeleteImageEverywhere.mockResolvedValue(undefined);
    const strip = await openConfirm();
    expect(popup).not.toHaveBeenCalled();
    expect(mockDeleteImageEverywhere).not.toHaveBeenCalled();
    await userEvent.click(within(strip).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(mockDeleteImageEverywhere).toHaveBeenCalledTimes(1));
    expect(mockDeleteImageEverywhere.mock.calls[0][2]).toBe('a');
    await waitFor(() => expect(screen.queryByTestId('confirm-delete-image')).toBeNull());
    // Success is said once, in the site-wide toast.
    expect(useToastStore.getState()).toMatchObject({ open: true, message: 'Image deleted' });
    popup.mockRestore();
  });

  it('deletes nothing on Cancel', async () => {
    const strip = await openConfirm();
    await userEvent.click(within(strip).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByTestId('confirm-delete-image')).toBeNull();
    expect(mockDeleteImageEverywhere).not.toHaveBeenCalled();
  });

  it('says a failure beside the image and keeps the question open', async () => {
    mockDeleteImageEverywhere.mockRejectedValue(new Error('Permission denied'));
    const strip = await openConfirm();
    await userEvent.click(within(strip).getByRole('button', { name: 'Delete' }));
    expect(await screen.findByTestId('delete-image-error')).toHaveTextContent('Permission denied');
    expect(screen.getByTestId('confirm-delete-image')).toBeInTheDocument();
    // A failure is said beside its cause, never as a success toast.
    expect(useToastStore.getState().message).not.toBe('Image deleted');
  });
});

// Recording an example takes the service seconds, and a button that only went
// pale in that time read as if the press had not registered.
it('says it is saving while an annotation is being marked as an example', async () => {
  const pair = { userFolder: 'user-x', stem: 'a', timestamp: '20261223-120000', pngPath: 'p.png', geojsonPath: 'p.geojson' };
  mockPairs.value = [pair];
  let answer: (v: unknown) => void = () => {};
  mockMarkLabelExample.mockReturnValue(new Promise((r) => { answer = r; }));
  world({ images: ['a'], labels: ['cells'], collaborators: 0, annotated: ['a'] });
  mountIt();
  await userEvent.click(await screen.findByRole('button', { name: /browse annotations/i }));
  const button = await screen.findByTestId('toggle-label-example');
  expect(button).toHaveTextContent('Use as example (0 of 3)');
  await userEvent.click(button);
  expect(button).toHaveTextContent('Saving...');
  expect(button).toBeDisabled();
  answer({ examples: [{ user_folder: 'user-x', stem: 'a', timestamp: '20261223-120000' }] });
  await waitFor(() => expect(button).toHaveTextContent('Example'));
  expect(button).toHaveAttribute('aria-pressed', 'true');
});

describe('while images are being added', () => {
  it('never tells an owner mid-mount that the dataset has no images', async () => {
    // The mount lists the folder only at its very end, so for the whole mount
    // the image count reads 0. A click-test of the live page measured the
    // strip saying "This dataset has no images yet." for about nine seconds
    // after the owner had picked a folder full of images.
    world({ images: [], labels: ['cells'], collaborators: 1, annotated: [] });
    const realPicker = (window as any).showDirectoryPicker;
    (window as any).showDirectoryPicker = jest.fn().mockResolvedValue({ name: 'folder' });
    localStorage.setItem('token', 'test-token');
    // The kernel's first step never finishes, which holds the mount in flight.
    mockExecuteCode.mockReturnValue(new Promise(() => {}));
    try {
      mountIt();
      const before = await screen.findByTestId('next-step');
      // The control: with nothing in flight an empty dataset still says so.
      expect(before).toHaveTextContent('Next: add images');

      await userEvent.click(screen.getByTestId('dataset-next-step-add-images'));
      await userEvent.click(screen.getByRole('menuitem', { name: /Mount a folder/ }));

      await waitFor(() => expect(mockExecuteCode).toHaveBeenCalled());
      const during = screen.getByTestId('next-step');
      expect(during).not.toHaveTextContent('no images');
      expect(during).toHaveTextContent(/Adding images|Reading folder/);
      expect(screen.getByTestId('dataset-next-step-adding-images')).toBeDisabled();
      expect(screen.queryByTestId('dataset-next-step-add-images')).toBeNull();
      // The WHOLE page, not just the strip: the images panel beside it said
      // "No images yet. Mount a folder to get started." for the whole mount.
      expect(document.body).not.toHaveTextContent(/no images/i);
      expect(screen.getByTestId('images-being-added')).toBeInTheDocument();
      // And in words the owner has: the page is reading their folder. No
      // internal name for what it waits on.
      expect(screen.getByRole('button', { name: 'Reading folder...' })).toBeDisabled();
      expect(document.body).not.toHaveTextContent(/kernel/i);
    } finally {
      (window as any).showDirectoryPicker = realPicker;
      localStorage.removeItem('token');
    }
  });

  it('does not say the dataset is empty between a picked upload finishing and its images appearing', async () => {
    // The route without showDirectoryPicker (Firefox, Safari): the files go
    // straight to storage, then the page lists the dataset again. A page that
    // stops counting the batch as in flight before that listing returns says
    // "no images" for one round trip, right before they appear.
    world({ images: [], labels: ['cells'], collaborators: 1, annotated: [] });
    mockUploadLocalImages.mockResolvedValue([{ filename: 'a.png', status: 'uploaded' }]);
    mountIt();
    const before = await screen.findByTestId('next-step');
    expect(before).toHaveTextContent('Next: add images');

    // Every listing from here on is held until the test releases it.
    let release: (v: unknown) => void = () => {};
    const held = new Promise((r) => {
      release = r;
    });
    mockListImages.mockReturnValue(held);

    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['x'], 'a.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => expect(mockUploadLocalImages).toHaveBeenCalled());
    await waitFor(() => expect(mockListImages.mock.calls.length).toBeGreaterThan(1));
    // Upload done, listing in flight: nothing may claim the dataset is empty.
    expect(document.body).not.toHaveTextContent(/no images/i);
    expect(screen.getByTestId('next-step')).toHaveTextContent(/Adding images|Reading folder/);

    await act(async () => {
      release([{ stem: 'a', format: 'png' }]);
      await held;
    });
    await waitFor(() => expect(screen.queryByTestId('dataset-next-step-adding-images')).toBeNull());
    expect(document.body).not.toHaveTextContent(/no images/i);
  });

  it('says the folder is being read, and nothing about a kernel, while the kernel is still starting', async () => {
    // The FIRST part of a mount: the owner picked a folder before the page's
    // Python side was ready, so the folder waits for it. On the live page this
    // window said "This dataset has no images yet.", "No images yet. Mount a
    // folder to get started." and "Waiting for kernel...".
    world({ images: [], labels: ['cells'], collaborators: 1, annotated: [] });
    const realPicker = (window as any).showDirectoryPicker;
    (window as any).showDirectoryPicker = jest.fn().mockResolvedValue({ name: 'folder' });
    mockKernelReady = false;
    try {
      mountIt();
      const before = await screen.findByTestId('next-step');
      expect(before).toHaveTextContent('Next: add images');

      await userEvent.click(screen.getByTestId('dataset-next-step-add-images'));
      await userEvent.click(screen.getByRole('menuitem', { name: /Mount a folder/ }));
      // Parked waiting for the kernel, which this case never provides.
      await waitFor(() => expect(mockRequestKernel).toHaveBeenCalled());
      expect(mockExecuteCode).not.toHaveBeenCalled();

      expect(screen.getByRole('button', { name: 'Reading folder...' })).toBeDisabled();
      expect(screen.getByTestId('next-step')).toHaveTextContent(/Adding images|Reading folder/);
      expect(screen.getByTestId('images-being-added')).toBeInTheDocument();
      expect(document.body).not.toHaveTextContent(/no images/i);
      expect(document.body).not.toHaveTextContent(/kernel/i);
    } finally {
      mockKernelReady = true;
      (window as any).showDirectoryPicker = realPicker;
    }
  });

  it.each(['while the folder waits', 'before the folder is picked'])(
    'gives up on the folder, and says so, when Python fails to start %s',
    async (when) => {
      world({ images: [], labels: ['cells'], collaborators: 1, annotated: [] });
      const realPicker = (window as any).showDirectoryPicker;
      (window as any).showDirectoryPicker = jest.fn().mockResolvedValue({ name: 'folder' });
      const sentence = 'Could not read the folder, because Python did not start. Reload the page to try again.';
      const early = when.startsWith('before');
      mockKernelReady = false;
      mockKernelStatus = early ? 'error' : 'starting';
      try {
        const { rerender } = mountIt();
        await userEvent.click(await screen.findByTestId('dataset-next-step-add-images'));
        await userEvent.click(screen.getByRole('menuitem', { name: /Mount a folder/ }));
        if (!early) {
          expect(await screen.findByTestId('images-being-added')).toBeInTheDocument();
          mockKernelStatus = 'error';
          rerender(tree());
        }
        expect(await screen.findByText(sentence)).toBeInTheDocument();
        expect(screen.queryByTestId('images-being-added')).toBeNull();
        expect(screen.getByTestId('next-step')).toHaveTextContent('Next: add images');
        expect(screen.getByTestId('dataset-next-step-add-images')).toBeEnabled();
      } finally {
        mockKernelReady = true;
        mockKernelStatus = 'idle';
        (window as any).showDirectoryPicker = realPicker;
      }
    },
  );

  it('does not say the dataset is empty while a newly linked image is being listed', async () => {
    // Seen in a recording of the live page: for some seconds after linking a
    // region, "This dataset has no images yet." and "Mount a folder".
    world({ images: [], labels: ['cells'], collaborators: 1, annotated: [] });
    mountIt();
    expect(await screen.findByTestId('next-step')).toHaveTextContent('Next: add images');
    let release: (v: unknown) => void = () => {};
    const held = new Promise((r) => { release = r; });
    mockListImages.mockReturnValue(held);

    await userEvent.click(screen.getByTestId('dataset-next-step-add-images'));
    await userEvent.click(screen.getByRole('menuitem', { name: /Link a remote OME-Zarr/ }));
    await userEvent.click(screen.getByRole('button', { name: 'link it' }));

    expect(screen.getByTestId('images-being-added')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent(/no images/i);
    expect(document.body).not.toHaveTextContent(/not been uploaded/i);

    await act(async () => { release([{ stem: 'region-1', format: 'zarr', state: 'remote' }]); await held; });
    await waitFor(() => expect(screen.queryByTestId('images-being-added')).toBeNull());
    expect(screen.queryByTestId('dataset-next-step-adding-images')).toBeNull();
  });

  it('stops saying so when that listing fails', async () => {
    world({ images: [], labels: ['cells'], collaborators: 1, annotated: [] });
    mountIt();
    await screen.findByTestId('dataset-next-step-add-images');
    mockListImages.mockRejectedValue(new Error('down'));
    await userEvent.click(screen.getByTestId('dataset-next-step-add-images'));
    await userEvent.click(screen.getByRole('menuitem', { name: /Link a remote OME-Zarr/ }));
    await userEvent.click(screen.getByRole('button', { name: 'link it' }));
    await waitFor(() => expect(screen.queryByTestId('images-being-added')).toBeNull());
  });
});

describe('a mounted folder as a source of images', () => {
  const upload = jest.fn();
  const realPicker = (window as any).showDirectoryPicker;
  let inFolder: { stem: string; format: string }[];

  beforeEach(() => {
    inFolder = [{ stem: 'img-1', format: 'png' }, { stem: 'img-2', format: 'png' }, { stem: 'img-3', format: 'png' }];
    localStorage.clear();
    localStorage.setItem('token', 'test-token');
    (window as any).showDirectoryPicker = jest.fn().mockResolvedValue({ name: 'plate-G1', values: async function* values() {} });
    (global as any).fetch = jest.fn().mockResolvedValue({ text: async () => 'code' });
    mockExecuteCode.mockResolvedValue(undefined);
    mockMountDirectory.mockResolvedValue(true);
    upload.mockImplementation(async (name: string) => ({ name: name.replace('.png', '.tif'), uploaded: true }));
    world({ images: [], labels: ['cells'], collaborators: 1, annotated: [] });
  });
  afterEach(() => {
    act(() => releaseFolder());
    (window as any).showDirectoryPicker = realPicker;
    localStorage.clear();
  });

  const server = {
    config: { publicBaseUrl: 'https://hypha', workspace: 'ws' },
    getService: async () => ({ create_dataset: async () => ({}), list_local_images: async () => inFolder, upload_image: upload }),
  };
  const open = () =>
    render(
      <MemoryRouter>
        <DatasetOverview artifactId={ARTIFACT} server={server} user={OWNER} artifactManager={{}} />
      </MemoryRouter>,
    );
  const mountFolder = async () => {
    await userEvent.click(await screen.findByRole('button', { name: /^(Next: add|Add) images$/ }));
    await userEvent.click(screen.getByRole('menuitem', { name: /Mount a folder/ }));
    return screen.findByTestId('source-folder');
  };
  const row = (stem: string) => screen.getAllByTitle(stem)[0].closest('[role="button"]') as HTMLElement;

  it('lists the folder, uploads nothing by itself, and only the image that is opened', async () => {
    open();
    const source = await mountFolder();
    expect(source).toHaveTextContent('plate-G1');
    expect(source).toHaveTextContent('3 not uploaded yet');
    expect(upload).not.toHaveBeenCalled();

    await userEvent.click(row('img-2'));
    await waitFor(() => expect(source).toHaveTextContent('2 not uploaded yet'));
    expect(upload.mock.calls).toEqual([['img-2.png']]);
    expect(screen.getByTestId('image-sources')).toHaveTextContent('1 image uploaded');
    expect(await screen.findByTestId('annotate-image')).toBeInTheDocument();
  });

  it('unmounting keeps the uploaded image and drops the rest from the list', async () => {
    open();
    await mountFolder();
    await userEvent.click(row('img-1'));
    await waitFor(() => expect(screen.getByTestId('image-sources')).toHaveTextContent('1 image uploaded'));

    await userEvent.click(screen.getByRole('button', { name: 'Unmount' }));
    expect(screen.queryByTestId('source-folder')).toBeNull();
    expect(screen.getAllByTitle('img-1')).not.toHaveLength(0);
    expect(screen.queryByTitle('img-2')).toBeNull();
    expect(mockDeleteImageEverywhere).not.toHaveBeenCalled();
    // And they do not come back on the next visit.
    expect(localStorage.getItem(`colab-folder:${ARTIFACT}`)).toBeNull();
  });

  it('after a reload, an image that was not uploaded says to mount the folder again, and nothing is tried', async () => {
    const first = open();
    await mountFolder();
    first.unmount();
    // The folder goes with the tab.
    releaseFolder();

    open();
    const source = await screen.findByTestId('source-folder');
    expect(source).toHaveTextContent('Not mounted, 3 not uploaded');
    await userEvent.click(row('img-3'));
    expect(screen.getByText('Mount the folder again to open this image.')).toBeInTheDocument();
    expect(upload).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: 'Mount the folder' }));
    await waitFor(() => expect(screen.getByTestId('source-folder')).toHaveTextContent('3 not uploaded yet'));
    await userEvent.click(row('img-3'));
    await waitFor(() => expect(upload).toHaveBeenCalledWith('img-3.png'));
  });

  it('is still mounted when the provider comes back from the annotate page', async () => {
    const first = open();
    await mountFolder();
    first.unmount();

    open();
    expect(await screen.findByTestId('source-folder')).toHaveTextContent('3 not uploaded yet');
    await userEvent.click(row('img-3'));
    await waitFor(() => expect(upload).toHaveBeenCalledWith('img-3.png'));
  });

  it('lists an image as uploaded when an annotator elsewhere opened it', async () => {
    open();
    const source = await mountFolder();
    await act(async () => { await uploadFromFolder(ARTIFACT, inFolder[1]); });
    expect(source).toHaveTextContent('2 not uploaded yet');
    expect(screen.getByTestId('image-sources')).toHaveTextContent('1 image uploaded');
  });

  it('says that an upload failed, and the image keeps waiting', async () => {
    upload.mockResolvedValue({ name: 'img-2.tif', uploaded: false, error: 'cannot identify image file' });
    open();
    const source = await mountFolder();
    await userEvent.click(row('img-2'));
    expect(await screen.findByText('Could not upload "img-2": cannot identify image file')).toBeInTheDocument();
    expect(source).toHaveTextContent('3 not uploaded yet');
    expect(screen.queryByTestId('annotate-image')).toBeNull();
  });

  it.each([[true], [false]])('on a public dataset (%s) it says that everyone who is logged in sees the names', async (isPublic) => {
    world({ images: [], labels: ['cells'], collaborators: 1, annotated: [], isPublic });
    open();
    const source = await mountFolder();
    act(() => setShared(true));
    expect(source).toHaveTextContent('Annotators see these file names.');
    const line = 'This dataset is public, so everyone who is logged in sees them.';
    if (isPublic) expect(source).toHaveTextContent(line);
    else expect(source).not.toHaveTextContent(line);
  });

  it('says that annotators see the names, only while the service has them', async () => {
    const line = 'Annotators see these file names. An image is uploaded when somebody opens it.';
    open();
    const source = await mountFolder();
    expect(source).not.toHaveTextContent(line);
    act(() => setShared(true));
    expect(source).toHaveTextContent(line);
  });

  it('does not list an image twice that somebody uploaded meanwhile', async () => {
    world({ images: ['img-1'], labels: ['cells'], collaborators: 1, annotated: [] });
    open();
    expect(await mountFolder()).toHaveTextContent('2 not uploaded yet');
    expect(screen.getByTestId('images-panel').querySelectorAll('[title="img-1"]')).toHaveLength(1);
  });

  describe('a second folder, mounted on another dataset', () => {
    const OTHER = 'bioimage-io/annotation-other';
    const mountOnOther = (getService: () => Promise<unknown>) => {
      // The kernel reads a folder at the path it was mounted at last.
      const at: Record<string, string> = {};
      mockMountDirectory.mockImplementation(async (path: string, handle: { name: string }) => { at[path] = handle.name; return true; });
      mockExecuteCode.mockImplementation(async (code: string) => {
        const freed = /FS\.unmount\("([^"]+)"\)/.exec(code)?.[1];
        if (freed) delete at[freed];
      });
      const read: string[] = [];
      const first = {
        create_dataset: async () => ({}),
        list_local_images: async () => inFolder,
        upload_image: async (name: string) => {
          read.push(`${at[mockMountDirectory.mock.calls[0][0]]}/${name}`);
          return { name: name.replace('.png', '.tif'), uploaded: true };
        },
      };
      let calls = 0;
      const two = { ...server, getService: () => { calls += 1; return calls === 1 ? Promise.resolve(first) : getService(); } };
      const page = (id: string) => (
        <MemoryRouter key={id}>
          <DatasetOverview artifactId={id} server={two} user={OWNER} artifactManager={{}} />
        </MemoryRouter>
      );
      return { read, page };
    };

    it.each([
      ['while it is being mounted', () => new Promise(() => {})],
      ['after its mount failed', () => Promise.reject(new Error('connection lost'))],
    ])('is never read for the first dataset, %s', async (_when, getService) => {
      const { read, page } = mountOnOther(getService as () => Promise<unknown>);
      const { rerender } = render(page(ARTIFACT));
      await mountFolder();
      rerender(page(OTHER));
      (window as any).showDirectoryPicker = jest.fn().mockResolvedValue({ name: 'plate-B', values: async function* values() {} });
      await userEvent.click(await screen.findByRole('button', { name: 'Next: add images' }));
      await userEvent.click(screen.getByRole('menuitem', { name: /Mount a folder/ }));
      await waitFor(() => expect(mockMountDirectory).toHaveBeenCalledTimes(2));
      await act(async () => { await uploadFromFolder(ARTIFACT, inFolder[0]).catch(() => {}); });
      expect(read).toEqual([]);
    });

    it('does not change what an upload already on its way reads', async () => {
      const { read, page } = mountOnOther(() => new Promise(() => {}));
      const { rerender } = render(page(ARTIFACT));
      await mountFolder();
      const { service } = folderOf(ARTIFACT)!;
      rerender(page(OTHER));
      (window as any).showDirectoryPicker = jest.fn().mockResolvedValue({ name: 'plate-B', values: async function* values() {} });
      await userEvent.click(await screen.findByRole('button', { name: 'Next: add images' }));
      await userEvent.click(screen.getByRole('menuitem', { name: /Mount a folder/ }));
      await waitFor(() => expect(mockMountDirectory).toHaveBeenCalledTimes(2));
      // The call reaches the kernel only now.
      await service.upload_image('img-1.png');
      expect(read).toHaveLength(1);
      expect(read[0]).not.toContain('plate-B');
    });
  });

  // The kernel reads every folder it holds again when it takes a new one, and a
  // folder that was deleted or renamed meanwhile makes that fail.
  it.each([[true], [false]])('lets go of the folder before in the kernel, before it takes the next one (that one worked: %s)', async (worked) => {
    const steps: string[] = [];
    mockExecuteCode.mockImplementation(async (code: string) => {
      const freed = /FS\.unmount\("([^"]+)"\)/.exec(code)?.[1];
      if (freed) steps.push(`free ${freed}`);
    });
    mockMountDirectory.mockImplementation(async (path: string) => { steps.push(`mount ${path}`); return worked || mockMountDirectory.mock.calls.length > 1; });
    const click = async () => {
      await userEvent.click(await screen.findByRole('button', { name: 'Next: add images' }));
      await userEvent.click(screen.getByRole('menuitem', { name: /Mount a folder/ }));
    };
    open();
    await screen.findByRole('button', { name: 'Next: add images' });
    steps.length = 0;
    await click();
    if (worked) await userEvent.click(await screen.findByRole('button', { name: 'Unmount' }));
    else await screen.findByText('Failed to mount the local folder.');
    const first = steps.find((s) => s.startsWith('mount'))!.slice(6);
    steps.length = 0;
    await click();
    await waitFor(() => expect(steps).toHaveLength(2));
    expect(steps[0]).toBe(`free ${first}`);
    expect(steps[1]).toMatch(/^mount /);
    expect(steps[1]).not.toBe(`mount ${first}`);
  });

  it('another dataset never shows this folder', async () => {
    const { rerender } = open();
    await mountFolder();
    rerender(
      <MemoryRouter>
        <DatasetOverview artifactId="bioimage-io/annotation-other" server={server} user={OWNER} artifactManager={{}} />
      </MemoryRouter>,
    );
    await waitFor(() => expect(screen.queryByTestId('source-folder')).toBeNull());
    expect(localStorage.getItem('colab-folder:bioimage-io/annotation-other')).toBeNull();
    expect(JSON.parse(localStorage.getItem(`colab-folder:${ARTIFACT}`)!).images).toHaveLength(3);
  });
});

describe('the Add images menu', () => {
  it('is the only place to add images, with three choices, and works with the keyboard', async () => {
    mountIt();
    const button = await screen.findByRole('button', { name: 'Add images' });
    for (const old of ['Mount local folder', 'Link OME-Zarr', 'Upload all', 'Add a folder']) {
      expect(screen.queryByRole('button', { name: old })).toBeNull();
    }
    button.focus();
    await userEvent.keyboard('{Enter}');
    const items = screen.getAllByRole('menuitem');
    // jsdom cannot mount a folder, like Firefox and Safari.
    expect(items.map((i) => i.firstChild?.textContent)).toEqual(['Upload a folder', 'Upload files', 'Link a remote OME-Zarr']);
    expect(items[0]).toHaveFocus();
    await userEvent.keyboard('{ArrowDown}');
    expect(items[1]).toHaveFocus();
    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).toBeNull();
    expect(button).toHaveFocus();
  });
});
