import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import TrainingLanding from './TrainingLanding';

/**
 * `/training` lists the reader's OWN datasets, which is where the page it
 * replaced went wrong.
 *
 * MEASURED DEFECT, on the published page on 2026-12-07 and then from the data
 * side with the owner's own token. The landing page read exactly one source,
 * the annotation-broker's `list_my_datasets`, and that call answers "shared
 * WITH you": `DatasetList.tsx` imports the very same function as
 * `listSharedDatasets` and reads your own datasets from the artifact
 * collection instead. For the account that reported it the two sources read
 * 0 entries and 13 labelled datasets (23 labels), intersecting in 0, so the
 * page told an owner with 13 annotated datasets that they had none, and then
 * said "You have not started a run yet" because the alias list it built from
 * that empty result short-circuits the run read before the service is asked.
 *
 * WHY THIS FILE IS A RENDER TEST. The arm that was supposed to cover this was
 * a source-TEXT grep, `expect(landing).toMatch(/listMyDatasets\(server\)/)`,
 * and it pinned the defective call by name. A grep over a file cannot tell a
 * right source from a wrong one, so no amount of tightening it would have
 * helped. Every case below drives the component and reads what a user would
 * see.
 *
 * Every mock implementation is set in `beforeEach` rather than in a
 * `jest.mock` factory: react-scripts sets `resetMocks: true`, which wipes a
 * `mockResolvedValue` written in a factory and leaves the function returning
 * undefined.
 */

const mockListMyDatasetsBasic = jest.fn();
const mockDiscoverLabels = jest.fn();
const mockListShared = jest.fn();
const mockListSessions = jest.fn();

// A plain object the mocked store hands back, re-pointed per case. Not a
// `jest.fn`, so `resetMocks` cannot empty it between cases.
let mockStoreState: Record<string, unknown> = {};

jest.mock('../../store/hyphaStore', () => ({
  useHyphaStore: () => mockStoreState,
  // `brokerApi`'s real module reaches for this on a connection failure. No
  // case here takes that path, but an undefined `getState` would turn a
  // future one into a confusing TypeError instead of a clear failure.
  useHyphaStoreGetState: () => mockStoreState,
}));

jest.mock('../colab/datasetApi', () => ({
  ...jest.requireActual('../colab/datasetApi'),
  listMyDatasetsBasic: (...a: unknown[]) => mockListMyDatasetsBasic(...a),
  discoverLabels: (...a: unknown[]) => mockDiscoverLabels(...a),
}));

jest.mock('../colab/brokerApi', () => ({
  ...jest.requireActual('../colab/brokerApi'),
  listMyDatasets: (...a: unknown[]) => mockListShared(...a),
}));

jest.mock('../../utils/trainingServicePin', () => ({
  ...jest.requireActual('../../utils/trainingServicePin'),
  resolvePinnedTrainingService: async () => ({
    list_training_sessions: (...a: unknown[]) => mockListSessions(...a),
  }),
}));

/** The sentence the defect produced. Asserted ABSENT, not just "the name is there". */
const NOTHING_TO_TRAIN = /None of your datasets has an annotation label yet/;
const NO_RUNS_YET = /You have not started a run yet/;

const mount = () =>
  render(
    <MemoryRouter>
      <TrainingLanding />
    </MemoryRouter>,
  );

beforeEach(() => {
  mockStoreState = {
    server: {},
    artifactManager: {},
    user: { id: 'u1', email: 'owner@example.org' },
    isLoggedIn: true,
    isConnecting: false,
  };
  mockListMyDatasetsBasic.mockResolvedValue([]);
  mockDiscoverLabels.mockResolvedValue([]);
  mockListShared.mockResolvedValue({ shared: [] });
  mockListSessions.mockResolvedValue({});
});

describe('/training lists the datasets the reader actually has', () => {
  it("lists an owner's own labelled dataset, with the broker answering empty", async () => {
    // Exactly the measured situation: the broker has nothing for this user,
    // and the collection has a labelled dataset of theirs.
    mockListMyDatasetsBasic.mockResolvedValue([
      { artifact_id: 'bioimage-io/annotation-mine-1', name: 'PlantSeg', description: '' },
    ]);
    mockDiscoverLabels.mockResolvedValue([{ name: 'cells', description: '' }]);
    mockListShared.mockResolvedValue({ shared: [] });

    mount();

    await waitFor(() => expect(screen.getByText('PlantSeg')).toBeTruthy());
    // The label is what makes it trainable, so the row says which one.
    expect(screen.getByText('cells')).toBeTruthy();
    // The absence matters as much as the presence: the defect was a sentence,
    // and a page that printed both would still be wrong.
    expect(screen.queryByText(NOTHING_TO_TRAIN)).toBeNull();
  });

  it('keeps listing a dataset shared with the reader, so neither source replaces the other', async () => {
    mockListMyDatasetsBasic.mockResolvedValue([]);
    mockListShared.mockResolvedValue({
      shared: [
        {
          artifact_id: 'bioimage-io/annotation-theirs-1',
          name: 'A colleague dataset',
          description: '',
          role: 'annotator',
          labels: [{ name: 'nucleus', description: '' }],
        },
      ],
    });

    mount();

    await waitFor(() => expect(screen.getByText('A colleague dataset')).toBeTruthy());
    expect(screen.getByText('nucleus')).toBeTruthy();
    expect(screen.queryByText(NOTHING_TO_TRAIN)).toBeNull();
  });

  it('lists both sources at once, deduplicated by artifact id', async () => {
    mockListMyDatasetsBasic.mockResolvedValue([
      { artifact_id: 'bioimage-io/annotation-mine-1', name: 'Mine', description: '' },
      // Also reported by the broker below. One row, not two.
      { artifact_id: 'bioimage-io/annotation-both-1', name: 'In both lists', description: '' },
    ]);
    mockDiscoverLabels.mockResolvedValue([{ name: 'cells', description: '' }]);
    mockListShared.mockResolvedValue({
      shared: [
        {
          artifact_id: 'bioimage-io/annotation-both-1',
          name: 'In both lists',
          description: '',
          role: 'manager',
          labels: [{ name: 'cells', description: '' }],
        },
        {
          artifact_id: 'bioimage-io/annotation-theirs-1',
          name: 'Theirs',
          description: '',
          role: 'annotator',
          labels: [{ name: 'cells', description: '' }],
        },
      ],
    });

    mount();

    await waitFor(() => expect(screen.getByText('Mine')).toBeTruthy());
    await waitFor(() => expect(screen.getByText('Theirs')).toBeTruthy());
    expect(screen.getAllByText('In both lists')).toHaveLength(1);
  });

  it('does not offer an own dataset that has no annotation label', async () => {
    mockListMyDatasetsBasic.mockResolvedValue([
      { artifact_id: 'bioimage-io/annotation-mine-1', name: 'Never annotated', description: '' },
    ]);
    mockDiscoverLabels.mockResolvedValue([]);

    mount();

    // The empty sentence is the right answer here, and it is the one the
    // defect produced for the wrong reason, so this case is what stops the
    // fix from simply listing everything.
    await waitFor(() => expect(screen.getByText(NOTHING_TO_TRAIN)).toBeTruthy());
    expect(screen.queryByText('Never annotated')).toBeNull();
  });
});

describe('/training attributes runs to every dataset the reader has', () => {
  const COMPLETED_RUN = {
    's-1': {
      session_id: 's-1',
      status: 'COMPLETED',
      label: 'annotation-mine-1/cells',
      model_type: 'vit_t_lm',
      created_at: 1765000000,
    },
  };

  it('shows a run on an own dataset', async () => {
    mockListMyDatasetsBasic.mockResolvedValue([
      { artifact_id: 'bioimage-io/annotation-mine-1', name: 'PlantSeg', description: '' },
    ]);
    mockDiscoverLabels.mockResolvedValue([{ name: 'cells', description: '' }]);
    mockListSessions.mockResolvedValue(COMPLETED_RUN);

    mount();

    await waitFor(() => expect(screen.getByText(/vit_t_lm/)).toBeTruthy());
    expect(screen.queryByText(NO_RUNS_YET)).toBeNull();
  });

  it('still shows a run whose dataset no longer has any label', async () => {
    // Attribution and trainability are different questions. A dataset whose
    // label folder was removed cannot be trained on again, and the run that
    // was made from it still happened, so dropping it from the list is losing
    // a record rather than filtering one.
    mockListMyDatasetsBasic.mockResolvedValue([
      { artifact_id: 'bioimage-io/annotation-mine-1', name: 'PlantSeg', description: '' },
    ]);
    mockDiscoverLabels.mockResolvedValue([]);
    mockListSessions.mockResolvedValue(COMPLETED_RUN);

    mount();

    await waitFor(() => expect(screen.getByText(/vit_t_lm/)).toBeTruthy());
    expect(screen.queryByText(NO_RUNS_YET)).toBeNull();
    // And the dataset is still not offered for training, which is the half of
    // this that must not change.
    expect(screen.getByText(NOTHING_TO_TRAIN)).toBeTruthy();
  });

  it("does not show a stranger's run", async () => {
    mockListMyDatasetsBasic.mockResolvedValue([
      { artifact_id: 'bioimage-io/annotation-mine-1', name: 'PlantSeg', description: '' },
    ]);
    mockDiscoverLabels.mockResolvedValue([{ name: 'cells', description: '' }]);
    mockListSessions.mockResolvedValue({
      's-9': {
        session_id: 's-9',
        status: 'COMPLETED',
        label: 'annotation-somebody-else/cells',
        model_type: 'vit_b_lm',
        created_at: 1765000000,
      },
    });

    mount();

    await waitFor(() => expect(screen.getByText(NO_RUNS_YET)).toBeTruthy());
    expect(screen.queryByText(/vit_b_lm/)).toBeNull();
  });
});
