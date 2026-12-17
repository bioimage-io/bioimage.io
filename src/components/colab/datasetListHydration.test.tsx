import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import DatasetList, { LIST_CONCURRENCY } from './DatasetList';

/**
 * Every dataset on the landing list finishes loading, not the first few.
 *
 * The list gates its reads through a `pLimit`, which releases a slot only when
 * a task's promise settles. The per-label reads used to be awaited from INSIDE
 * the per-dataset task, so as many datasets' tasks as there are slots held all
 * of them while waiting for slots that only they could free, and nothing in
 * the queue ever started again.
 *
 * Measured on the live page with 14 owned datasets before this was fixed: four
 * rows resolved, the other ten were still pulsing their loading skeleton when
 * the run ended at t+113s, and no label chip ever showed a count.
 *
 * The two columns reach it at different sizes; see `COUNT` below. Both
 * size-based cases go red on the old structure and green on the new one, and
 * each stays green under the other column's mutant, so neither is standing in
 * for the other.
 *
 * NEITHER OF THEM IS ENOUGH ON ITS OWN, which a review caught. Both of them
 * pass if the old structure is restored AND the concurrency is raised past the
 * fixture size, which moves the threshold rather than removing it and still
 * deadlocks a real account. The last case pins the invariant instead: a bound
 * on reads in flight, with every dataset still finishing.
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
const mockListImages = jest.fn();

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
 *
 * So it is DERIVED, not copied. A number written here by hand discriminates
 * at one concurrency and silently stops the moment somebody changes it, and
 * these two cases exist precisely to catch a change that re-nests the await.
 * `2n + 2` clears the own column's threshold of n and the shared column's of
 * n + 2 with room to spare.
 */
const COUNT = 2 * LIST_CONCURRENCY + 2;

/**
 * The bound the peak case asserts, deliberately a LITERAL and deliberately
 * NOT `LIST_CONCURRENCY`.
 *
 * Reading the constant would make this case say "the page never exceeds
 * whatever it set itself", which is true of every value including 64 and
 * therefore says nothing. Raising the concurrency is a deliberate act and it
 * should have to change this number too, in a diff somebody reads.
 */
const MAX_READS_IN_FLIGHT = 4;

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

/**
 * Every row that has printed its progress figure, which is the read these
 * cases are about.
 *
 * It used to be the label chip's count, `cells · 3`. The row no longer carries
 * one: the same number beside "3 of 10 images annotated" was the figure
 * printed twice, once without a denominator, and on a dataset with eleven
 * labels it was eleven `· 0`s. See the note in DatasetCard.
 *
 * The progress sentence replaces it and keeps the property that matters here.
 * It is NOT every row, and NOT the label name: a chip renders as soon as the
 * label is discovered, so an oracle keyed on the name would let a `waitFor`
 * resolve on the half that was never starved. `datasetProgress` returns a null
 * sentence until that label's annotated stems have actually ANSWERED, so this
 * counts rows whose starved read came back, exactly as the chip's count did.
 */
const progressSentences = () =>
  [...document.querySelectorAll('[data-testid="dataset-progress"]')]
    .map((el) => (el.textContent || '').trim())
    .filter((t) => /^\d+ of \d+ images annotated$/.test(t));

/** What the fixture below makes that sentence: 3 annotated stems of 10 images. */
const EXPECTED_SENTENCE = '3 of 10 images annotated';
const IMAGE_COUNT = 10;

const skeletons = () => document.querySelectorAll('.animate-pulse').length;

beforeEach(() => {
  mockNavigate.mockReset();
  mockListMyDatasetsBasic.mockResolvedValue([]);
  mockDiscoverLabels.mockResolvedValue([{ name: 'cells', description: '' }]);
  mockGetAnnotatedStems.mockResolvedValue(new Set(['a', 'b', 'c']));
  mockListShared.mockResolvedValue({ shared: [] });
  mockListImages.mockResolvedValue(Array.from({ length: IMAGE_COUNT }, (_, i) => ({ stem: `img${i}` })));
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
    await waitFor(() => expect(progressSentences()).toHaveLength(COUNT), { timeout: 4000 });
    for (const text of progressSentences()) expect(text).toBe(EXPECTED_SENTENCE);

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
    await waitFor(() => expect(progressSentences()).toHaveLength(COUNT), { timeout: 4000 });
    for (const text of progressSentences()) expect(text).toBe(EXPECTED_SENTENCE);
    expect(mockGetAnnotatedStems).toHaveBeenCalledTimes(COUNT);
  });

  it('still works below the concurrency, which is why nobody noticed', async () => {
    // Three datasets is under the concurrency, so the old structure was green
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
    await waitFor(() => expect(progressSentences()).toHaveLength(3), { timeout: 4000 });
    for (const text of progressSentences()) expect(text).toBe(EXPECTED_SENTENCE);
  });

  it('keeps its reads under a bound AND still finishes every dataset', async () => {
    // The invariant, rather than one fixture size. The two cases above both
    // pass if the awaits are put back and the concurrency is raised past
    // COUNT: the deadlock threshold moves instead of going away, and a real
    // account with more datasets than the new concurrency still hangs. This
    // case fails that arm, because raising the concurrency is exactly what it
    // measures.
    let inFlight = 0;
    let peak = 0;
    // A real delay, so overlapping reads actually overlap. With promises that
    // resolve immediately the counter would never see more than one in
    // flight, and the assertion below would hold no matter what the page did.
    const held = <T,>(value: T): Promise<T> => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      return new Promise<T>((resolve) =>
        setTimeout(() => {
          inFlight -= 1;
          resolve(value);
        }, 12),
      );
    };
    mockDiscoverLabels.mockImplementation(() => held([{ name: 'cells', description: '' }]));
    mockGetAnnotatedStems.mockImplementation(() => held(new Set(['a', 'b', 'c'])));
    // The denominator listing is gated by the SAME limiter, so a probe that
    // ignored it would under-report how many reads are really in flight.
    mockListImages.mockImplementation(() =>
      held(Array.from({ length: IMAGE_COUNT }, (_, i) => ({ stem: `img${i}` }))),
    );

    mockListMyDatasetsBasic.mockResolvedValue(
      Array.from({ length: COUNT }, (_, i) => ({
        artifact_id: `ws/d${i}`,
        name: `Dataset ${i}`,
        description: '',
      })),
    );
    mount();

    // Finishing is half the invariant. Without it a page that made no reads
    // at all would have a peak of 0 and pass.
    await waitFor(() => expect(progressSentences()).toHaveLength(COUNT), { timeout: 8000 });
    for (const text of progressSentences()) expect(text).toBe(EXPECTED_SENTENCE);
    expect(skeletons()).toBe(0);

    // The bound.
    expect(peak).toBeLessThanOrEqual(MAX_READS_IN_FLIGHT);
    // And the probe can see concurrency at all: a counter that never rose
    // above one would satisfy the line above while measuring nothing.
    expect(peak).toBeGreaterThan(1);
  });
});
