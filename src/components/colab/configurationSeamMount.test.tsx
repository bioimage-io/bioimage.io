import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import DatasetOverview from './DatasetOverview';

/**
 * The seam, MOUNTED, because a source guard could not see what was wrong.
 *
 * Round 1 refused this branch for a Back arm that could never run: it sat
 * inside the header, and the header does not render in configuration mode.
 * A guard that reads the file saw the line and passed, and so did a mutation
 * of that line, because both only prove the text is there. The reviewer
 * named the remedy twice: mount it and look.
 *
 * So this renders the component. It is not free: the component wants a
 * kernel context, a router, a broker and an artifact manager, which is what
 * the mocks below are. That cost is the point of the finding, and the
 * harness is reusable for the redesign's persona tests.
 */

jest.mock('./KernelContext', () => ({
  useSharedKernel: () => ({
    executeCode: jest.fn(),
    mountDirectory: jest.fn(),
    requestKernel: jest.fn(),
  }),
}));

/**
 * Every implementation is set in `beforeEach`, NOT in the factories below.
 *
 * react-scripts' jest config sets `resetMocks: true`, so a
 * `mockResolvedValue` written inside a `jest.mock` factory is wiped before
 * each test and the function returns undefined. Measured here: the first
 * version of this harness mocked `listImages` in the factory and the
 * component crashed on `imgs[0]` because `imgs` was undefined, which reads
 * like a missing mock rather than a reset one.
 */
const mockGetDataset = jest.fn();
const mockDiscoverLabels = jest.fn();
const mockListImages = jest.fn();
const mockLabelTotals = jest.fn();
const mockAnnotatedStems = jest.fn();
const mockListSplits = jest.fn();
const mockGetSplit = jest.fn();

jest.mock('./brokerApi', () => ({
  ...jest.requireActual('./brokerApi'),
  getDataset: (...a: unknown[]) => mockGetDataset(...a),
  listSplits: (...a: unknown[]) => mockListSplits(...a),
  getSplit: (...a: unknown[]) => mockGetSplit(...a),
}));

jest.mock('./datasetApi', () => ({
  ...jest.requireActual('./datasetApi'),
  discoverLabels: (...a: unknown[]) => mockDiscoverLabels(...a),
  discoverLabelsWithStatus: async (...a: unknown[]) => ({ labels: await mockDiscoverLabels(...a), listed: true }),
  getLabelTotals: (...a: unknown[]) => mockLabelTotals(...a),
  getAnnotatedStems: (...a: unknown[]) => mockAnnotatedStems(...a),
  listImages: (...a: unknown[]) => mockListImages(...a),
}));

jest.mock('../../hooks/useTrainingCapabilities', () => ({
  useTrainingCapabilities: () => ({ capabilities: null, loading: false, error: null }),
}));

const OWNER = { id: 'github|1', email: 'owner@example.org' };

const mountIt = (finetuneLabel?: string) => render(
  <MemoryRouter>
    <DatasetOverview
      artifactId="bioimage-io/annotation-abc"
      server={{}}
      user={OWNER}
      artifactManager={{}}
      finetuneLabel={finetuneLabel}
    />
  </MemoryRouter>,
);

beforeEach(() => {
  jest.clearAllMocks();
  mockGetDataset.mockResolvedValue({
    artifact_id: 'bioimage-io/annotation-abc',
    owner: OWNER,
    managers: [],
    annotators: [],
    labels: [{ name: 'cells', description: '' }],
    role: 'owner',
    access_requests: [],
  });
  mockDiscoverLabels.mockResolvedValue([{ name: 'cells', description: '' }]);
  mockListImages.mockResolvedValue([]);
  mockLabelTotals.mockResolvedValue({ images: 0, annotations: 0 });
  mockAnnotatedStems.mockResolvedValue(new Set());
  mockListSplits.mockResolvedValue([]);
  mockGetSplit.mockResolvedValue(null);
});

describe('the configuration seam, mounted', () => {
  it('renders NO Back button when it is the configuration view', async () => {
    // The round-1 finding, as a test that can see it. A Back arm inside the
    // suppressed header is unreachable, so the honest statement is that
    // configuration mode has no Back at all and the host owns going back.
    mountIt('cells');
    // ANCHOR FIRST. Waiting on `getDataset` having been CALLED is not the
    // same as the page having rendered: the call happens immediately and
    // the view appears several state updates later, so an absence checked
    // at that moment is absence from an empty document. Measured: with the
    // header forced to render, this case still passed. So wait for
    // something only the rendered configuration view has, and only then
    // assert what must not be beside it.
    expect(await screen.findByRole('button', { name: /continue to training/i })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /back/i })).toBeNull();
  });

  it('DOES render Back on the dataset page, so the suppression is the difference', async () => {
    // The control. Without it the case above passes on a component that
    // renders nothing at all, which is exactly how the first version of
    // this seam looked correct.
    mountIt(undefined);
    await waitFor(() => expect(mockGetDataset).toHaveBeenCalled());
    expect(await screen.findByRole('button', { name: /back/i })).toBeInTheDocument();
  });

  it('says so when the host asks for a label this dataset does not have', async () => {
    // Round 1's second finding: the page used to fall back to the first
    // label, so the host's breadcrumb said `nuclei` while the split builder
    // edited `cells`, and a user could start a run on the wrong one.
    mountIt('nuclei');
    expect(await screen.findByTestId('configure-label-missing')).toHaveTextContent(/nuclei/);
  });

  it('does NOT cry wolf when the label is there', async () => {
    mountIt('cells');
    await waitFor(() => expect(mockDiscoverLabels).toHaveBeenCalled());
    expect(screen.queryByTestId('configure-label-missing')).toBeNull();
  });
});
