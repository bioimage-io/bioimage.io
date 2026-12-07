/**
 * That the runs page's per-run actions are WIRED, and to what.
 *
 * The defect this pins is an absence, which is the kind no component test
 * catches on its own: `TrainingRunsView`'s checkpoint gating was fully tested
 * with a stub button, while the real page rendered the list with no
 * `actionsFor` at all. So every one of those cases passed and no user ever saw
 * an action. The only way to catch that is to render what the PAGE renders.
 */

import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import TrainingRunsPanel from './TrainingRunsPanel';
import { TrainingSessionDoc } from '../../utils/trainingRuns';

const mockNavigate = jest.fn();
jest.mock('react-router-dom', () => ({
  ...jest.requireActual('react-router-dom'),
  useNavigate: () => mockNavigate,
}));

jest.mock('../colab/brokerApi', () => ({
  ...jest.requireActual('../colab/brokerApi'),
  listSplits: jest.fn(),
}));
jest.mock('../../utils/trainingServicePin', () => ({
  resolvePinnedTrainingService: jest.fn(),
}));
// The export dialog talks to a kernel and the artifact manager. What matters
// here is WHETHER it is opened and with which session, so it is replaced by a
// marker that renders those two facts.
jest.mock('../colab/ExportModelDialog', () => ({
  __esModule: true,
  default: ({ session, annotationLabel, splitName }: any) => (
    <div data-testid="export-dialog">
      {session.session_id}|{annotationLabel}|{splitName || 'no-split'}
    </div>
  ),
}));

const { listSplits } = jest.requireMock('../colab/brokerApi');
const { resolvePinnedTrainingService } = jest.requireMock('../../utils/trainingServicePin');

const DONE: TrainingSessionDoc = {
  session_id: '2026-11-13-165101-b043de26',
  status: 'COMPLETED',
  backend: 'cellpose',
  model_type: 'cpsam',
  label: 'annotation-abc/cells',
  created_at: 1794600000,
  start_time: 1794600002,
  end_time: 1794601002,
  elapsed_s: 1000,
  checkpoint_available: true,
};

const FAILED: TrainingSessionDoc = {
  session_id: '2026-11-25-042927-fee2cd2e',
  status: 'FAILED',
  backend: 'cellpose',
  model_type: 'cpsam',
  label: 'annotation-abc/cells',
  created_at: 1795577367,
  checkpoint_available: false,
  message: 'No training pairs with foreground labels after ingestion.',
};

const RUNNING: TrainingSessionDoc = {
  session_id: '2026-11-27-011500-aa11bb22',
  status: 'TRAINING',
  backend: 'cellpose',
  model_type: 'cpsam',
  label: 'annotation-abc/cells',
  created_at: 1795580000,
  start_time: 1795580002,
  checkpoint_available: false,
};

let stopTraining: jest.Mock;

const renderPanel = (sessions: Record<string, TrainingSessionDoc>) => {
  stopTraining = jest.fn().mockResolvedValue({ ...RUNNING, status: 'STOPPED' });
  resolvePinnedTrainingService.mockResolvedValue({
    list_training_sessions: jest.fn().mockResolvedValue(sessions),
    stop_training: stopTraining,
  });
  return render(
    <MemoryRouter>
      <TrainingRunsPanel
        artifactAlias="annotation-abc"
        server={{}}
        user={{ id: 'github|1' }}
        artifactManager={{}}
      />
    </MemoryRouter>,
  );
};

beforeEach(() => {
  jest.clearAllMocks();
  listSplits.mockResolvedValue([]);
});

describe('TrainingRunsPanel', () => {
  it('OFFERS the actions for a run with a checkpoint', async () => {
    // `cells-run` is the dataset prefix the list filters on, so the fixture
    // has to look like it belongs to this dataset.
    renderPanel({ a: DONE });
    expect(await screen.findByRole('button', { name: /use for annotation/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /export as model/i })).toBeInTheDocument();
  });

  it('says who may export, since it cannot gate on it', async () => {
    // The training service lets only the caller who STARTED a run export it,
    // and it deliberately publishes no owner on a listing, so this page has
    // no field to gate the button on. Saying the rule is what is left.
    renderPanel({ a: DONE });
    expect(await screen.findByRole('button', { name: /export as model/i })).toBeInTheDocument();
    expect(screen.getByText(/exporting is for whoever started the run/i)).toBeInTheDocument();
  });

  it('does NOT say that about a run with no checkpoint', async () => {
    // The control: the sentence belongs to the Export button, so it must not
    // appear where there is no Export button.
    renderPanel({ a: FAILED });
    await waitFor(() => expect(screen.getAllByTestId('badge-failed')).toHaveLength(2));
    expect(screen.queryByText(/exporting is for whoever started the run/i)).toBeNull();
  });

  it('offers NEITHER for a run with no checkpoint', async () => {
    renderPanel({ a: FAILED });
    // Waiting for the run to be listed first, so the absence below is an
    // absence in a rendered list rather than in an empty page.
    // Two badges: the list row and the detail panel each carry one.
    await waitFor(() => expect(screen.getAllByTestId('badge-failed')).toHaveLength(2));
    expect(screen.queryByRole('button', { name: /use for annotation/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /export as model/i })).toBeNull();
    expect(screen.getByTestId('no-checkpoint')).toBeInTheDocument();
  });

  it('takes Use-for-annotation to the annotate page with the run and the model', async () => {
    renderPanel({ a: DONE });
    await userEvent.click(await screen.findByRole('button', { name: /use for annotation/i }));
    expect(mockNavigate).toHaveBeenCalledTimes(1);
    const target = String(mockNavigate.mock.calls[0][0]);
    expect(target).toContain('/colab/annotate?');
    expect(target).toContain(encodeURIComponent(DONE.session_id));
    expect(target).toContain('cpsam');
  });

  it('opens the export dialog on the run that was clicked', async () => {
    listSplits.mockResolvedValue([
      { name: 'split-one', checkpoint: { session_id: DONE.session_id } },
    ]);
    renderPanel({ a: DONE });
    await userEvent.click(await screen.findByRole('button', { name: /export as model/i }));
    await waitFor(() => expect(screen.getByTestId('export-dialog')).toBeInTheDocument());
    expect(screen.getByTestId('export-dialog')).toHaveTextContent(
      `${DONE.session_id}|cells|split-one`,
    );
  });

  it('still exports when the split cannot be resolved', async () => {
    // Provenance, not a precondition: a broker hiccup must not cost the user a
    // finished checkpoint.
    listSplits.mockRejectedValue(new Error('broker down'));
    renderPanel({ a: DONE });
    await userEvent.click(await screen.findByRole('button', { name: /export as model/i }));
    await waitFor(() => expect(screen.getByTestId('export-dialog')).toBeInTheDocument());
    expect(screen.getByTestId('export-dialog')).toHaveTextContent('no-split');
  });

  it('offers NEITHER checkpoint action for a COMPLETED run that saved none', async () => {
    // The combination that matters, moved here from the view when the gate
    // moved: keying off the status rather than the checkpoint would offer a
    // model that does not exist.
    renderPanel({ a: { ...DONE, checkpoint_available: false } });
    await waitFor(() => expect(screen.getAllByTestId('badge-completed')).toHaveLength(2));
    expect(screen.queryByRole('button', { name: /use for annotation/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /export as model/i })).toBeNull();
  });

  it('OFFERS Stop for a run that is still going', async () => {
    // The reason this page needs Stop at all: it is where a user watches a
    // run, and before this the only Stop was on the configuration page, so
    // watching a run meant navigating away to end it.
    renderPanel({ a: RUNNING });
    expect(await screen.findByRole('button', { name: /^stop$/i })).toBeInTheDocument();
  });

  it('does NOT offer Stop for a run that has finished', async () => {
    // The control. Without it, a Stop rendered unconditionally would satisfy
    // the case above and offer to stop a run that ended an hour ago.
    renderPanel({ a: DONE });
    await screen.findByRole('button', { name: /use for annotation/i });
    expect(screen.queryByRole('button', { name: /^stop$/i })).toBeNull();
  });

  it('ASKS before stopping, and stops only on the confirmation', async () => {
    renderPanel({ a: RUNNING });
    await userEvent.click(await screen.findByRole('button', { name: /^stop$/i }));
    expect(screen.getByTestId('confirm-stop')).toBeInTheDocument();
    // Nothing has been sent yet: the first click only asks.
    expect(stopTraining).not.toHaveBeenCalled();

    await userEvent.click(screen.getByRole('button', { name: /^confirm$/i }));
    await waitFor(() => expect(stopTraining).toHaveBeenCalledTimes(1));
    expect(stopTraining).toHaveBeenCalledWith(
      expect.objectContaining({ session_id: RUNNING.session_id }),
    );
  });

  it('lets the user BACK OUT, and sends nothing', async () => {
    renderPanel({ a: RUNNING });
    await userEvent.click(await screen.findByRole('button', { name: /^stop$/i }));
    await userEvent.click(screen.getByRole('button', { name: /keep running/i }));
    expect(screen.queryByTestId('confirm-stop')).toBeNull();
    expect(stopTraining).not.toHaveBeenCalled();
  });

  it('SAYS SO when the stop fails, instead of looking like it worked', async () => {
    // A stop that fails silently leaves a user watching a run they believe
    // they ended, which is worse than the error.
    renderPanel({ a: RUNNING });
    stopTraining.mockRejectedValue(new Error('PermissionError: not your run'));
    await userEvent.click(await screen.findByRole('button', { name: /^stop$/i }));
    await userEvent.click(screen.getByRole('button', { name: /^confirm$/i }));
    expect(await screen.findByTestId('stop-error')).toHaveTextContent(/not your run/i);
  });
});
