import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import DatasetList from './DatasetList';

/**
 * Every dataset on the landing list finishes loading, not the first four.
 *
 * The list gates its reads through `pLimit(4)`, which releases a slot only
 * when a task's promise settles. The per-label reads used to be awaited from
 * INSIDE the per-dataset task, so four datasets' tasks held all four slots
 * while waiting for slots that only they could free, and nothing in the queue
 * ever started again.
 *
 * Measured on the live page with 14 owned datasets before this was fixed: four
 * rows resolved, the other ten pulsed their loading skeleton for 205 seconds
 * without moving, and no label chip ever showed a count.
 *
 * The two columns reach it at different sizes; see `COUNT` below for the
 * measurements. Both cases go red on the old structure and green on the new
 * one, and each stays green under the other column's mutant, so neither is
 * standing in for the other.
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
const mockListShared = jest.fn();

jest.mock('./datasetApi', () => ({
  ...jest.requireActual('./datasetApi'),
  listMyDatasetsBasic: (...a: unknown[]) => mockListMyDatasetsBasic(...a),
  discoverLabels: (...a: unknown[]) => mockDiscoverLabels(...a),
  getAnnotatedStems: (...a: unknown[]) => mockGetAnnotatedStems(...a),
}));

jest.mock('./brokerApi', () => ({
  ...jest.requireActual('./brokerApi'),
  listMyDatasets: (...a: unknown[]) => mockListShared(...a),
}));

/**
 * Above BOTH thresholds, which are not the same number.
 *
 * Measured with the real limiter, one label per dataset:
 *
 * | datasets | own column | shared column |
 * |---|---|---|
 * | 3 | all counted | all counted |
 * | 4 | NONE counted | all counted |
 * | 5 | NONE counted | all counted |
 * | 6 | NONE counted | 2 counted |
 *
 * The own column starves at the concurrency, 4. The shared column survives
 * until 6, because its wrapper calls the inner `limit` synchronously before
 * its first await, so the first two inner tasks get slots before the later
 * wrappers queue. A first draft of this file used 5 for both and the shared
 * case passed with the defect still in place, one dataset short of showing
 * anything.
 */
const COUNT = 6;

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

/** Every label chip's visible text, which is where the per-label count lands. */
const chipTexts = () =>
  [...document.querySelectorAll('span.rounded-full')]
    .map((el) => (el.textContent || '').trim())
    .filter((t) => t.startsWith('cells'));

const skeletons = () => document.querySelectorAll('.animate-pulse').length;

beforeEach(() => {
  mockNavigate.mockReset();
  mockListMyDatasetsBasic.mockResolvedValue([]);
  mockDiscoverLabels.mockResolvedValue([{ name: 'cells', description: '' }]);
  mockGetAnnotatedStems.mockResolvedValue(new Set(['a', 'b', 'c']));
  mockListShared.mockResolvedValue({ shared: [] });
});

describe('the landing list finishes loading every dataset', () => {
  it('counts the labels of every one of your own datasets, not the first four', async () => {
    mockListMyDatasetsBasic.mockResolvedValue(
      Array.from({ length: COUNT }, (_, i) => ({
        artifact_id: `ws/d${i}`,
        name: `Dataset ${i}`,
        description: '',
      })),
    );
    mount();

    await waitFor(() => expect(screen.getAllByText(/^Dataset \d+$/)).toHaveLength(COUNT));

    // Not just the labels: their COUNTS, which is the read that used to be
    // starved. On the old structure this stays at 0 for ever.
    await waitFor(() => expect(chipTexts()).toHaveLength(COUNT), { timeout: 4000 });
    for (const text of chipTexts()) expect(text).toBe('cells · 3');

    // And no row is left on its loading skeleton. Anchored on the rows above
    // having rendered, so this is an absence from a page with content on it.
    expect(skeletons()).toBe(0);
    expect(mockDiscoverLabels).toHaveBeenCalledTimes(COUNT);
    expect(mockGetAnnotatedStems).toHaveBeenCalledTimes(COUNT);
  });

  it('counts the labels of every SHARED dataset, which queues against the same gate', async () => {
    mockListShared.mockResolvedValue({
      shared: Array.from({ length: COUNT }, (_, i) => ({
        artifact_id: `ws/s${i}`,
        name: `Shared ${i}`,
        description: '',
        role: 'annotator',
        labels: [{ name: 'cells' }],
      })),
    });
    mount();

    await waitFor(() => expect(screen.getAllByText(/^Shared \d+$/)).toHaveLength(COUNT));
    await waitFor(() => expect(chipTexts()).toHaveLength(COUNT), { timeout: 4000 });
    for (const text of chipTexts()) expect(text).toBe('cells · 3');
    expect(mockGetAnnotatedStems).toHaveBeenCalledTimes(COUNT);
  });

  it('still works below the concurrency, which is why nobody noticed', async () => {
    // Three datasets is under `pLimit(4)`, so the old structure was green
    // here too. This case exists so a future reader can see that a passing
    // small-list test proves nothing about a real account.
    mockListMyDatasetsBasic.mockResolvedValue(
      Array.from({ length: 3 }, (_, i) => ({
        artifact_id: `ws/d${i}`,
        name: `Dataset ${i}`,
        description: '',
      })),
    );
    mount();
    await waitFor(() => expect(chipTexts()).toHaveLength(3), { timeout: 4000 });
    for (const text of chipTexts()) expect(text).toBe('cells · 3');
  });
});
