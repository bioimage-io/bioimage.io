import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import DatasetList from './DatasetList';
import DatasetCard from './DatasetCard';

/**
 * The landing list, MOUNTED.
 *
 * `datasetProgress.test.ts` pins the figure. It cannot tell you the list asks
 * for it with the right arguments, that the row shows it, or that a section
 * nobody shared anything into is absent rather than present and empty. Those
 * are the ways this can be wrong while every unit case stays green.
 *
 * Every mock implementation is set in `beforeEach`, never in a `jest.mock`
 * factory: react-scripts sets `resetMocks: true`, which wipes a
 * `mockResolvedValue` written in a factory and leaves the function returning
 * undefined.
 */

const mockNavigate = jest.fn();
jest.mock('react-router-dom', () => ({
  ...jest.requireActual('react-router-dom'),
  useNavigate: () => mockNavigate,
}));

const mockListMyDatasetsBasic = jest.fn();
const mockDiscoverLabels = jest.fn();
const mockGetAnnotatedStems = jest.fn();
const mockListImages = jest.fn();
const mockListShared = jest.fn();

jest.mock('./datasetApi', () => ({
  ...jest.requireActual('./datasetApi'),
  listMyDatasetsBasic: (...a: unknown[]) => mockListMyDatasetsBasic(...a),
  discoverLabels: (...a: unknown[]) => mockDiscoverLabels(...a),
  discoverLabelsWithStatus: async (...a: unknown[]) => ({ labels: await mockDiscoverLabels(...a), listed: true }),
  getAnnotatedStems: (...a: unknown[]) => mockGetAnnotatedStems(...a),
  listImages: (...a: unknown[]) => mockListImages(...a),
}));

jest.mock('./brokerApi', () => ({
  ...jest.requireActual('./brokerApi'),
  listMyDatasets: (...a: unknown[]) => mockListShared(...a),
}));

const images = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ stem: `img-${i}`, name: `img-${i}.png`, state: 'local' }));

const mount = () =>
  render(
    <MemoryRouter>
      <DatasetList
        user={{ email: 'someone@example.org' }}
        server={{}}
        artifactManager={{}}
        onRequireLogin={jest.fn()}
      />
    </MemoryRouter>,
  );

beforeEach(() => {
  mockNavigate.mockReset();
  mockListMyDatasetsBasic.mockResolvedValue([
    { artifact_id: 'ws/one', name: 'REEF Brightfield', description: 'A plate scan' },
  ]);
  mockDiscoverLabels.mockResolvedValue([{ name: 'cells', description: '' }]);
  mockGetAnnotatedStems.mockResolvedValue(new Set(['img-0', 'img-1', 'img-2']));
  mockListImages.mockResolvedValue(images(10));
  mockListShared.mockResolvedValue({ shared: [] });
});

describe('the dataset list', () => {
  it('gives each dataset one row, and the row itself is the way in', async () => {
    mockListMyDatasetsBasic.mockResolvedValue([
      { artifact_id: 'ws/one', name: 'REEF Brightfield', description: 'A plate scan' },
      { artifact_id: 'ws/two', name: 'Mitochondria EM', description: 'Second one' },
    ]);
    mount();

    const rows = await screen.findAllByTestId('dataset-row');
    expect(rows).toHaveLength(2);
    expect(within(rows[0]).getByText('REEF Brightfield')).toBeInTheDocument();
    expect(within(rows[1]).getByText('Mitochondria EM')).toBeInTheDocument();

    // ONE entry point per row, so the row is what you press. A second
    // control labelled Open beside it is what this replaced.
    expect(screen.queryByRole('button', { name: 'Open' })).not.toBeInTheDocument();

    await userEvent.click(rows[1]);
    expect(mockNavigate).toHaveBeenCalledTimes(1);
    expect(String(mockNavigate.mock.calls[0][0])).toContain('two');
  });

  it('does not pin an "owner" badge to every row of your own section', async () => {
    mount();
    const row = await screen.findByTestId('dataset-row');
    // Anchored on a row that really rendered, so the absence below is an
    // absence from a page that has content on it.
    expect(within(row).getByText('REEF Brightfield')).toBeInTheDocument();
    expect(within(row).queryByTestId('dataset-role')).not.toBeInTheDocument();
    expect(row.textContent).not.toContain('owner');
  });

  it('keeps the badge that differs between rows and changes what opening does', async () => {
    mockListShared.mockResolvedValue({
      shared: [
        {
          artifact_id: 'ws/shared',
          name: 'Shared plate',
          description: '',
          role: 'manager',
          labels: [{ name: 'cells' }],
        },
      ],
    });
    mount();

    const shared = await screen.findByText('Shared plate');
    const row = shared.closest('[data-testid="dataset-row"]') as HTMLElement;
    expect(within(row).getByTestId('dataset-role')).toHaveTextContent('manager');
  });

  it('shows the dataset figure with its denominator in it', async () => {
    mount();
    const progress = await screen.findByTestId('dataset-progress');
    expect(progress).toHaveTextContent('3 of 10 images annotated');
    const fill = progress.querySelector('[data-testid="dataset-progress-fill"]') as HTMLElement;
    expect(fill.style.transform).toBe('scaleX(0.3)');
  });

  it('says which bar was cleared once the dataset has more than one label', async () => {
    mockDiscoverLabels.mockResolvedValue([{ name: 'cells' }, { name: 'nuclei' }]);
    mockGetAnnotatedStems.mockImplementation(async (_m: unknown, _id: unknown, label: string) =>
      label === 'cells' ? new Set(['img-0', 'img-1', 'img-2']) : new Set(['img-1', 'img-2']),
    );
    mount();
    const progress = await screen.findByTestId('dataset-progress');
    // The intersection is {img-1, img-2}. The union would be 3.
    expect(progress).toHaveTextContent('2 of 10 images annotated for all 2 labels');
  });

  it('shows no figure at all while a label count is still in flight', async () => {
    mockDiscoverLabels.mockResolvedValue([{ name: 'cells' }, { name: 'nuclei' }]);
    mockGetAnnotatedStems.mockImplementation((_m: unknown, _id: unknown, label: string) =>
      label === 'cells'
        ? Promise.resolve(new Set(['img-0', 'img-1', 'img-2']))
        : new Promise(() => {}),
    );
    mount();

    // The positive anchor: the row and the label that DID answer are both on
    // screen, so the missing figure below is a real absence.
    const row = await screen.findByTestId('dataset-row');
    await waitFor(() => expect(row.textContent).toContain('cells'));
    expect(within(row).queryByTestId('dataset-progress')).not.toBeInTheDocument();
    expect(row.textContent).not.toContain('of 10 images');
  });

  it('leaves out the shared section entirely when nothing is shared', async () => {
    mount();
    // Anchored again: the own section's heading and its row are there.
    expect(await screen.findByText('Your datasets')).toBeInTheDocument();
    await screen.findByTestId('dataset-row');
    expect(screen.queryByText('Shared with you')).not.toBeInTheDocument();
    expect(screen.queryByText(/shared with you yet/i)).not.toBeInTheDocument();
  });

  it('shows the shared section as soon as there is one', async () => {
    mockListShared.mockResolvedValue({
      shared: [
        { artifact_id: 'ws/shared', name: 'Shared plate', description: '', role: 'annotator', labels: [] },
      ],
    });
    mount();
    expect(await screen.findByText('Shared with you')).toBeInTheDocument();
    expect(await screen.findByText('Shared plate')).toBeInTheDocument();
  });

  it('asks for the figure once per dataset, with that dataset\'s own total', async () => {
    mockListMyDatasetsBasic.mockResolvedValue([
      { artifact_id: 'ws/one', name: 'Ten images', description: '' },
      { artifact_id: 'ws/two', name: 'Four images', description: '' },
    ]);
    mockListImages.mockImplementation(async (_m: unknown, id: string) =>
      id === 'ws/one' ? images(10) : images(4),
    );
    mount();

    await waitFor(() => expect(screen.getAllByTestId('dataset-progress')).toHaveLength(2));
    const rows = screen.getAllByTestId('dataset-row');
    // Each row divides by its OWN denominator. One shared total would make
    // both rows agree and both be wrong.
    expect(rows[0]).toHaveTextContent('3 of 10 images annotated');
    expect(rows[1]).toHaveTextContent('3 of 4 images annotated');
    expect(mockListImages).toHaveBeenCalledTimes(2);
  });

  it('hydrates EVERY dataset, not just the first four', async () => {
    // The list gates its reads through `pLimit(4)`. Measured live on 14 owned
    // datasets: four rows resolved and the other ten pulsed their loading
    // skeleton for 150 seconds without moving, and no label chip ever showed
    // a count. The cause was an inner limited call awaited from inside an
    // outer limited task, so all four slots were held by tasks waiting for
    // slots. Five datasets is the smallest number that reproduces it.
    mockListMyDatasetsBasic.mockResolvedValue(
      Array.from({ length: 5 }, (_, i) => ({
        artifact_id: `ws/d${i}`,
        name: `Dataset ${i}`,
        description: '',
      })),
    );
    mount();

    await waitFor(() => expect(screen.getAllByTestId('dataset-row')).toHaveLength(5));
    // Every row, not four of them: labels discovered AND counted AND divided.
    await waitFor(() => expect(screen.getAllByTestId('dataset-progress')).toHaveLength(5), {
      timeout: 4000,
    });
    for (const row of screen.getAllByTestId('dataset-row')) {
      expect(row.querySelector('.animate-pulse')).toBeNull();
      expect(row).toHaveTextContent('cells');
      expect(row).toHaveTextContent('3 of 10 images annotated');
    }
    expect(mockGetAnnotatedStems).toHaveBeenCalledTimes(5);
  });

  it('hydrates every SHARED dataset too, which goes through the same gate', async () => {
    // The shared column queues against the same `pLimit(4)`. It cannot be
    // checked on the live page, where nothing is shared with this account, so
    // it is pinned here instead.
    mockListMyDatasetsBasic.mockResolvedValue([]);
    mockListShared.mockResolvedValue({
      shared: Array.from({ length: 5 }, (_, i) => ({
        artifact_id: `ws/s${i}`,
        name: `Shared ${i}`,
        description: '',
        role: 'annotator',
        labels: [{ name: 'cells' }],
      })),
    });
    mount();

    await waitFor(() => expect(screen.getAllByTestId('dataset-row')).toHaveLength(5));
    await waitFor(() => expect(screen.getAllByTestId('dataset-progress')).toHaveLength(5), {
      timeout: 4000,
    });
    expect(mockGetAnnotatedStems).toHaveBeenCalledTimes(5);
  });

  it('shows no figure when the image listing is refused', async () => {
    mockListImages.mockRejectedValue(new Error('PermissionError'));
    mount();
    const row = await screen.findByTestId('dataset-row');
    await waitFor(() => expect(row.textContent).toContain('cells'));
    // Not "0 of 0 images annotated" on a dataset that is full of images.
    expect(within(row).queryByTestId('dataset-progress')).not.toBeInTheDocument();
    expect(row.textContent).not.toContain('0 of 0');
  });
});

/**
 * The row on its own. These two are here rather than above because the list
 * above can satisfy them without the row's own guards being right: it simply
 * stops passing `role="owner"`, so a row that WOULD badge an owner never gets
 * the chance to. Rendering the row directly is the only way to tell the two
 * apart.
 */
describe('the row itself', () => {
  it('refuses to badge an owner even when told one', () => {
    render(
      <DatasetCard name="Mine" description="" role="owner" labels={[{ name: 'cells' }]} onOpen={jest.fn()} />,
    );
    expect(screen.getByText('Mine')).toBeInTheDocument();
    expect(screen.queryByTestId('dataset-role')).not.toBeInTheDocument();
    expect(screen.getByTestId('dataset-row').textContent).not.toContain('owner');
  });

  it('puts no bare number on a label chip', () => {
    render(
      <DatasetCard
        name="Mine"
        description=""
        labels={[{ name: 'cells' }, { name: 'nuclei' }]}
        progress={{ done: 8, total: 15, percent: 53, sentence: '8 of 15 images annotated', labelCount: 2 }}
        onOpen={jest.fn()}
      />,
    );
    const chip = screen.getByText('cells');
    // Exactly the label name. `cells · 8` next to `8 of 15 images annotated`
    // is one number twice, and only one of the two says what it counts.
    expect(chip.textContent).toBe('cells');
    expect(screen.getByText('nuclei').textContent).toBe('nuclei');
    expect(screen.getByTestId('dataset-progress')).toHaveTextContent('8 of 15 images annotated');
  });

  it('renders no progress area at all when there is no sentence to put in it', () => {
    render(
      <DatasetCard
        name="Mine"
        description=""
        labels={[{ name: 'cells' }]}
        progress={{ done: null, total: 10, percent: null, sentence: null, labelCount: 1 }}
        onOpen={jest.fn()}
      />,
    );
    expect(screen.getByText('Mine')).toBeInTheDocument();
    // An empty bar at 0% is a claim that none of the work is done, made by a
    // row that does not know.
    expect(screen.queryByTestId('dataset-progress')).not.toBeInTheDocument();
    expect(screen.queryByTestId('dataset-progress-fill')).not.toBeInTheDocument();
  });
});
