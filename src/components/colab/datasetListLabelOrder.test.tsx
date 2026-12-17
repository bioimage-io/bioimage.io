import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import DatasetList from './DatasetList';
import { LABEL_COLOUR_PALETTE } from './labelColours';

/**
 * The landing list colours each own dataset's label chips from the broker's
 * stored label order, as the dataset and annotate pages do, not from the file
 * listing, whose order differs. Mock implementations are set in beforeEach:
 * react-scripts resets mocks between tests.
 */

jest.mock('react-router-dom', () => ({
  ...jest.requireActual('react-router-dom'),
  useNavigate: () => jest.fn(),
}));

const mockListMyDatasetsBasic = jest.fn();
const mockDiscoverLabels = jest.fn();
// Whether the mocked file listing was really read (a refused one is not).
const mockLabelsListed = { value: true };
beforeEach(() => { mockLabelsListed.value = true; });
const mockGetAnnotatedStems = jest.fn();
const mockListImages = jest.fn();
const mockListShared = jest.fn();
const mockGetDataset = jest.fn();

jest.mock('./datasetApi', () => ({
  ...jest.requireActual('./datasetApi'),
  listMyDatasetsBasic: (...a: unknown[]) => mockListMyDatasetsBasic(...a),
  discoverLabels: (...a: unknown[]) => mockDiscoverLabels(...a),
  discoverLabelsWithStatus: async (...a: unknown[]) => ({ labels: await mockDiscoverLabels(...a), listed: mockLabelsListed.value }),
  getAnnotatedStems: (...a: unknown[]) => mockGetAnnotatedStems(...a),
  listImages: (...a: unknown[]) => mockListImages(...a),
}));

jest.mock('./brokerApi', () => ({
  ...jest.requireActual('./brokerApi'),
  listMyDatasets: (...a: unknown[]) => mockListShared(...a),
  getDataset: (...a: unknown[]) => mockGetDataset(...a),
}));

const ID = 'bioimage-io/annotation-abc';

beforeEach(() => {
  mockListMyDatasetsBasic.mockResolvedValue([{ artifact_id: ID, name: 'Demo', description: '' }]);
  // Files list alphabetically; the broker keeps creation order.
  mockDiscoverLabels.mockResolvedValue([{ name: 'background', description: '' }, { name: 'cells', description: '' }]);
  mockGetDataset.mockResolvedValue({ labels: [{ name: 'cells', description: '' }, { name: 'background', description: '' }] });
  mockGetAnnotatedStems.mockResolvedValue(new Set());
  mockListImages.mockResolvedValue([]);
  mockListShared.mockResolvedValue({ shared: [] });
});

const mount = () =>
  render(
    <MemoryRouter>
      <DatasetList user={{ email: 'someone@example.org' }} server={{}} artifactManager={{}} onRequireLogin={jest.fn()} />
    </MemoryRouter>,
  );

describe('own dataset label chips', () => {
  it('take their colours from the broker order', async () => {
    mount();
    await waitFor(() =>
      expect(screen.getByTestId('dataset-label-chip-cells')).toHaveAttribute('data-colour', LABEL_COLOUR_PALETTE[0]),
    );
    expect(screen.getByTestId('dataset-label-chip-background')).toHaveAttribute('data-colour', LABEL_COLOUR_PALETTE[1]);
  });

  it('stay grey when the broker order could not be read', async () => {
    mockGetDataset.mockRejectedValue(new Error('denied'));
    mount();
    await waitFor(() => expect(screen.getByTestId('dataset-label-chip-cells')).toBeInTheDocument());
    expect(screen.getByTestId('dataset-label-chip-cells')).toHaveAttribute('data-colour', '');
  });

  // A label left in the record by a half-done delete has no files. It is not
  // a chip, and it does not hold a colour the next label should have.
  it('give no colour slot to a label only the record lists', async () => {
    mockGetDataset.mockResolvedValue({
      labels: [{ name: 'gone', description: '' }, { name: 'cells', description: '' }, { name: 'background', description: '' }],
    });
    mount();
    await waitFor(() =>
      expect(screen.getByTestId('dataset-label-chip-cells')).toHaveAttribute('data-colour', LABEL_COLOUR_PALETTE[0]),
    );
    expect(screen.queryByTestId('dataset-label-chip-gone')).toBeNull();
  });

  // A refused listing is not the whole listing: the record's labels stay as
  // chips, in their record colours, rather than vanishing.
  it('keep the record labels when the file listing was refused', async () => {
    mockLabelsListed.value = false;
    mockDiscoverLabels.mockResolvedValue([]);
    mockGetDataset.mockResolvedValue({
      labels: [{ name: 'gone', description: '' }, { name: 'cells', description: '' }],
    });
    mount();
    await waitFor(() =>
      expect(screen.getByTestId('dataset-label-chip-gone')).toHaveAttribute('data-colour', LABEL_COLOUR_PALETTE[0]),
    );
    expect(screen.getByTestId('dataset-label-chip-cells')).toHaveAttribute('data-colour', LABEL_COLOUR_PALETTE[1]);
  });
});
