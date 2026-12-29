/**
 * What the previous-runs page shows, and what it refuses to claim.
 *
 * The page exists because a user could not tell a working run from a stuck
 * one, so the assertions here are mostly about ABSENCE: no duration for a run
 * that never started, no Serve or Export for a run with no checkpoint, no
 * progress bar for a backend that reports no measured epoch count, and no
 * failure badge for a status this build has never heard of. A page that
 * renders something plausible in each of those cases is the defect, not the
 * fix.
 *
 * The fixtures are real documents, trimmed, from the live service.
 */

import React from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import TrainingRunsView from './TrainingRunsView';
import { runsFromSessions, TrainingSessionDoc } from '../../utils/trainingRuns';

const CELLPOSE: TrainingSessionDoc = {
  session_id: '2026-11-13-165101-b043de26',
  status: 'COMPLETED',
  backend: 'cellpose',
  model_type: 'cpsam',
  label: 'cells',
  n_epochs: 4,
  n_epochs_completed: 4,
  n_epochs_completed_basis: 'floor_if_completed',
  created_at: 1794600000,
  start_time: 1794600002,
  end_time: 1794601002,
  elapsed_s: 1000,
  checkpoint_available: true,
  n_train_inputs: 4,
  train_losses: [4.8, 3.9, 2.8, 2.1],
  test_losses: [5.5, null, null, 2.4],
  config: { model_type: 'cpsam', n_epochs: 4, batch_size: 1, patch_shape: [512, 512] },
};

const MICROSAM: TrainingSessionDoc = {
  session_id: '2026-11-14-180236-aa6fa191',
  status: 'COMPLETED',
  backend: 'microsam',
  model_type: 'vit_b_lm',
  label: 'organelles',
  n_epochs: 2,
  n_epochs_completed: 2,
  n_epochs_completed_basis: 'measured',
  created_at: 1794675756,
  start_time: 1794675759,
  end_time: 1794676217,
  elapsed_s: 457.8,
  checkpoint_available: true,
  n_train_inputs: 5,
};

const FAILED: TrainingSessionDoc = {
  session_id: '2026-11-25-042927-fee2cd2e',
  status: 'FAILED',
  backend: 'cellpose',
  model_type: 'cpsam',
  label: 'tutorial-cpsam',
  created_at: 1795577367,
  checkpoint_available: false,
  message: 'No training pairs with foreground labels after ingestion.',
};

const RUNS = runsFromSessions({ a: CELLPOSE, b: MICROSAM, c: FAILED });
const byId = (id: string) => RUNS.find((r) => r.sessionId === id)!;

const renderView = (props: Partial<React.ComponentProps<typeof TrainingRunsView>> = {}) =>
  render(
    <TrainingRunsView
      runs={RUNS}
      artifactAlias="annotation-test"
      selectedId={null}
      onSelect={() => {}}
      actionsFor={() => <button type="button">Serve</button>}
      {...props}
    />,
  );

describe('TrainingRunsView', () => {
  it('lists every run newest first with its outcome', () => {
    renderView();
    expect(screen.getByText('tutorial-cpsam')).toBeInTheDocument();
    expect(screen.getByText('organelles')).toBeInTheDocument();
    expect(screen.getByText('cells')).toBeInTheDocument();
    expect(screen.getByTestId('badge-failed')).toBeInTheDocument();
    expect(screen.getAllByTestId('badge-completed')).toHaveLength(2);
  });

  it('counts the outcomes in the header', () => {
    renderView();
    expect(screen.getByText('3 runs')).toBeInTheDocument();
    expect(screen.getByText('2 completed')).toBeInTheDocument();
    expect(screen.getByText('1 failed')).toBeInTheDocument();
  });

  it('selects a run when its row is clicked', async () => {
    const onSelect = jest.fn();
    renderView({ onSelect });
    await userEvent.click(screen.getByText('organelles'));
    expect(onSelect).toHaveBeenCalledWith(MICROSAM.session_id);
  });

  it('shows the loss curve for a run that reported one', () => {
    const { container } = renderView({ selectedId: CELLPOSE.session_id });
    // The chart is an svg with one training path and one marker per measured
    // validation epoch (2 of the 4 here).
    expect(container.querySelectorAll('svg path')).toHaveLength(1);
    expect(container.querySelectorAll('svg circle')).toHaveLength(2);
    expect(screen.getByText(/reported by Cellpose/)).toBeInTheDocument();
  });

  it('does NOT claim epoch progress for a basis that is not measured', () => {
    // The Cellpose run reports floor_if_completed, which is derived from the
    // run having finished rather than observed during it. Rendering it as
    // progress would be inventing a number, so the bar must be absent even
    // though the run has a full loss curve beside it.
    renderView({ selectedId: CELLPOSE.session_id });
    expect(screen.queryByTestId('epoch-progress')).toBeNull();
  });

  it('DOES show epoch progress when the count was measured', () => {
    renderView({ selectedId: MICROSAM.session_id });
    expect(screen.getByTestId('epoch-progress')).toBeInTheDocument();
    expect(screen.getByText('2 of 2 epochs completed')).toBeInTheDocument();
  });

  it('says a run reported no curve rather than drawing an empty chart', () => {
    const { container } = renderView({ selectedId: MICROSAM.session_id });
    expect(container.querySelector('svg')).toBeNull();
    // NAMES THE TRAINER. It used to say the backend records loss "only for some
    // model families", leaving the reader to work out whether theirs was one,
    // on a page whose own subtitle had just promised them a loss curve. The
    // subtitle no longer promises one, and this sentence answers the question
    // instead of restating it.
    expect(screen.getByTestId('no-loss-note')).toHaveTextContent(
      /micro-SAM trainer does not report loss values/,
    );
  });

  it('promises the curve to a run that has not finished an epoch yet', () => {
    // Seen live: a Cellpose run seconds old was told its trainer reports no
    // loss values, and drew its curve half a minute later.
    const young: TrainingSessionDoc = { ...CELLPOSE, status: 'TRAINING', n_epochs_completed: 0, end_time: undefined, train_losses: undefined, test_losses: undefined };
    const { rerender } = renderView({ runs: runsFromSessions({ a: young }), selectedId: CELLPOSE.session_id });
    const note = screen.getByTestId('no-loss-note');
    expect(note).toHaveTextContent('The loss curve appears after the first epoch.');
    expect(note).not.toHaveTextContent(/does not report/);

    rerender(
      <TrainingRunsView
        runs={runsFromSessions({ a: { ...young, train_losses: [4.8] } })}
        artifactAlias="nuclei"
        selectedId={CELLPOSE.session_id!}
        onSelect={() => {}}
      />,
    );
    expect(screen.queryByTestId('no-loss-note')).toBeNull();
  });

  it.each([
    ['microsam', 'The micro-SAM trainer', 'micro-SAM'],
    ['microsam-interactive', 'The micro-SAM (prompts only) trainer', 'micro-SAM (prompts only)'],
    ['stardist', 'This trainer', 'Another trainer'],
  ])(
    'promises no curve to a running %s run, whose trainer never sends one, and names it in words',
    (backend, subject, shown) => {
      const running: TrainingSessionDoc = { ...MICROSAM, backend, status: 'TRAINING', end_time: undefined };
      renderView({ runs: runsFromSessions({ b: running }), selectedId: MICROSAM.session_id });
      expect(screen.getByTestId('no-loss-note')).toHaveTextContent(
        `${subject} does not report loss values, so there is no curve for this run.`,
      );
      expect(screen.getAllByText(shown)).toHaveLength(2);
      if (shown !== backend) expect(document.body).not.toHaveTextContent(backend);
    },
  );

  it('names the trainer in the list and nowhere shows its id', () => {
    const past = { ...MICROSAM, backend: 'microsam-interactive', model_type: 'vit_b_lm-interactive', config: { model_type: 'vit_b_lm-interactive', n_epochs: 2 } };
    renderView({ runs: runsFromSessions({ b: past }), selectedId: MICROSAM.session_id });
    expect(within(screen.getByText('organelles', { selector: 'button span' }).closest('button')!).getByText('micro-SAM (prompts only)')).toBeInTheDocument();
    expect(screen.getAllByText('vit_b_lm')).toHaveLength(3);
    expect(document.body).not.toHaveTextContent(/-interactive/);
  });

  it('stops promising the curve once an epoch closed without a loss value', () => {
    const late: TrainingSessionDoc = { ...CELLPOSE, status: 'TRAINING', end_time: undefined, n_epochs_completed: 2, train_losses: undefined, test_losses: undefined };
    renderView({ runs: runsFromSessions({ a: late }), selectedId: CELLPOSE.session_id });
    expect(screen.getByTestId('no-loss-note')).toHaveTextContent('This run has not reported any loss values yet.');
  });

  it('does not blame the trainer when a Cellpose run ended before its first epoch', () => {
    renderView({ selectedId: FAILED.session_id });
    expect(screen.getByTestId('no-loss-note')).toHaveTextContent(
      'This run reported no loss values, so there is no curve.',
    );
  });

  it('shows a failure with its REASON, not just a badge', () => {
    renderView({ selectedId: FAILED.session_id });
    const message = screen.getByTestId('run-message');
    expect(within(message).getByText(/no training pairs with foreground labels/i)).toBeInTheDocument();
  });

  it('says a run never started instead of showing a zero duration', () => {
    // The signature of the commonest failure: it gives up during ingestion, so
    // there is no start_time and any duration would be invented.
    renderView({ selectedId: FAILED.session_id });
    expect(screen.getByText('Did not start')).toBeInTheDocument();
  });

  it('does NOT say "Did not start" about a run that is still in flight', () => {
    // Found in review. The service sets start_time only when TRAINING begins,
    // so a run that is queued, building an environment or waiting for a GPU
    // has no elapsed time, and the page printed "Did not start" next to a
    // Running badge. The 19-minute PREPARING case is exactly this one, and it
    // is the case where the user most needs a number.
    const created = Math.floor(Date.now() / 1000) - 12 * 60;
    const preparing = runsFromSessions({
      p: {
        session_id: '2026-11-26-090000-aaaaaaaa',
        status: 'PREPARING',
        backend: 'cellpose',
        model_type: 'cpsam',
        label: 'queued',
        created_at: created,
        checkpoint_available: false,
      },
    });
    render(
      <TrainingRunsView runs={preparing} selectedId={preparing[0].sessionId} onSelect={() => {}} />,
    );
    expect(screen.queryByText('Did not start')).toBeNull();
    const waiting = screen.getByTestId('run-waiting');
    expect(waiting).toHaveTextContent(/Preparing/);
    expect(waiting).toHaveTextContent(/waiting 12 min/);
  });

  it('still says "Did not start" where that is TRUE', () => {
    // The control for the case above. A terminal run that never trained is
    // the sentence's real subject, and a fix that silenced it everywhere
    // would pass the previous case while losing the signature of the
    // commonest failure.
    renderView({ selectedId: FAILED.session_id });
    expect(screen.getByText('Did not start')).toBeInTheDocument();
    expect(screen.queryByTestId('run-waiting')).toBeNull();
  });

  it('SAYS no checkpoint was saved, for a run that is over without one', () => {
    renderView({ selectedId: FAILED.session_id });
    expect(screen.getByTestId('no-checkpoint')).toBeInTheDocument();
  });

  it('hands EVERY run to the actions provider, including one with no checkpoint', () => {
    // The gate moved. This view used to hide all actions for a run with no
    // checkpoint, which also hid Stop from a run still TRAINING, so the page
    // a user watches a run on could not end it. Which action needs a
    // checkpoint is a per-action rule and now lives in the provider, where
    // `TrainingRunsPanel` enforces it and its own cases cover it.
    renderView({ selectedId: FAILED.session_id });
    expect(screen.getByRole('button', { name: 'Serve' })).toBeInTheDocument();
  });

  it('offers them when a checkpoint exists', () => {
    renderView({ selectedId: CELLPOSE.session_id });
    expect(screen.getByRole('button', { name: 'Serve' })).toBeInTheDocument();
    expect(screen.queryByTestId('no-checkpoint')).toBeNull();
  });

  it('keys the NO-CHECKPOINT sentence off the checkpoint, not the status', () => {
    // A completed run with no checkpoint is a real combination, and it is the
    // one where keying off the status would promise a model that is not there.
    const odd = runsFromSessions({ x: { ...CELLPOSE, checkpoint_available: false } });
    render(
      <TrainingRunsView
        runs={odd}
        selectedId={odd[0].sessionId}
        onSelect={() => {}}
        actionsFor={() => <button type="button">Serve</button>}
      />,
    );
    // Two badges: the list row and the detail panel both carry one, which is
    // why this counts rather than expecting a single element.
    expect(screen.getAllByTestId('badge-completed')).toHaveLength(2);
    expect(screen.getByTestId('no-checkpoint')).toBeInTheDocument();
  });

  it('does NOT say that yet about a run still going', () => {
    // "No checkpoint was saved" is not true of a run that may be about to
    // save one, and this page is where someone watches exactly that.
    const running = runsFromSessions({
      x: { ...CELLPOSE, status: 'TRAINING', checkpoint_available: false, end_time: undefined },
    });
    render(
      <TrainingRunsView
        runs={running}
        selectedId={running[0].sessionId}
        onSelect={() => {}}
        actionsFor={() => <button type="button">Serve</button>}
      />,
    );
    expect(screen.queryByTestId('no-checkpoint')).toBeNull();
  });

  it('warns when validation reused the training images', () => {
    // Carried here with the run list from the configuration page. The loss
    // curve looks the same whether or not validation was independent, so
    // this sentence is the only thing on the page that says the numbers
    // cannot speak to generalisation.
    const reused = runsFromSessions({ x: { ...CELLPOSE, val_reused_train: true } });
    render(
      <TrainingRunsView runs={reused} selectedId={reused[0].sessionId} onSelect={() => {}} />,
    );
    expect(screen.getByTestId('val-reused')).toHaveTextContent(
      'Validation reused the training images.',
    );
  });

  it('says nothing of the sort when validation was its own images', () => {
    // The control. A warning printed unconditionally would satisfy the case
    // above while telling every reader their validation was worthless.
    renderView({ selectedId: CELLPOSE.session_id });
    expect(screen.queryByTestId('val-reused')).toBeNull();
  });

  it('does not paint an unrecognised status as a failure', () => {
    const odd = runsFromSessions({ x: { ...CELLPOSE, status: 'SOMETHING_NEW' } });
    render(<TrainingRunsView runs={odd} selectedId={null} onSelect={() => {}} />);
    expect(screen.getByTestId('badge-unknown')).toBeInTheDocument();
    expect(screen.queryByTestId('badge-failed')).toBeNull();
  });

  it('shows the configuration a run actually used, in words', () => {
    renderView({ selectedId: CELLPOSE.session_id });
    // IN WORDS, not in wire keys. This used to read "batch size", "n epochs"
    // and "diam mean", which is `key.replace(/_/g, ' ')` passing for a
    // translation: readable by accident for one key and unreadable for every
    // key the backend named tersely.
    expect(screen.getByText('Batch size')).toBeInTheDocument();
    expect(screen.getByText('Epochs')).toBeInTheDocument();
    expect(screen.getByText('Training patch')).toBeInTheDocument();
    expect(screen.queryByText('n epochs')).toBeNull();
    expect(screen.getByText('512 x 512')).toBeInTheDocument();
  });

  it('explains a training patch that may have been clamped', () => {
    // "patch shape 152 x 512" on a run configured with 512, with nothing
    // saying why. The trainer clamps each axis to the smallest image in the
    // split and stores the clamped pair, so the number shown is the one that
    // was used and what was missing is the sentence.
    renderView({ selectedId: CELLPOSE.session_id });
    expect(screen.getByTestId('patch-clamp-note')).toHaveTextContent(
      /clamped to the smallest image/i,
    );
  });

  it('says nothing about clamping for a run that has no patch', () => {
    // MICROSAM here carries no config at all, which is the case that must not
    // render a note about a field that is not on screen.
    renderView({ selectedId: MICROSAM.session_id });
    expect(screen.queryByTestId('patch-clamp-note')).toBeNull();
  });

  it('explains an empty list instead of showing an empty box', () => {
    // `loaded` is what makes this an empty LIST rather than an unread one.
    render(<TrainingRunsView runs={[]} selectedId={null} onSelect={() => {}} loaded />);
    expect(screen.getByText(/no training runs yet/i)).toBeInTheDocument();
    // It names the page a run is started FROM, by the name that page and the
    // button leading to it both carry. It used to say "the training page",
    // which is a page no button names.
    expect(screen.getByText(/Train a model/i)).toBeInTheDocument();
    // The "reloading here does not lose it" sentence is NOT repeated here.
    // The page header above this list already says it, and a review found
    // the same sentence printed twice on one screen. `runsPageWiring`
    // asserts it still exists, once, where it belongs.
    // NOT "survives a restart of the service", which this page cannot
    // promise. Measured against the deployed trainer: a run started at 18:31
    // was gone from `list_training_sessions` after the worker pod was
    // replaced, while runs started afterwards were listed. Whether that was
    // the restart or a different worker is not established, and a page may
    // not promise what nobody has shown.
    expect(screen.queryByText(/survives a restart/i)).toBeNull();
  });

  it('does NOT claim there are no runs when it never read the list', () => {
    // Measured in a browser: list_training_sessions was failing and the page
    // said "No training runs yet", which asserts something about a service it
    // could not reach. An empty list and an unread list are different facts.
    render(<TrainingRunsView runs={[]} selectedId={null} onSelect={() => {}} loaded={false} />);
    expect(screen.queryByText(/no training runs yet/i)).toBeNull();
    expect(screen.getByTestId('runs-unreachable')).toBeInTheDocument();
    expect(screen.getByText(/has not answered yet/i)).toBeInTheDocument();
  });

  it('keeps the list visible while a poll is in flight', () => {
    // Only the FIRST load may blank it. A poll that empties the list makes a
    // working page look like a broken one every few seconds.
    renderView({ loading: true });
    expect(screen.getByText('cells')).toBeInTheDocument();
    expect(screen.queryByText(/loading runs/i)).toBeNull();
  });

  it('says so when polling has given up', () => {
    // A stale list is indistinguishable from a live one, which is this page's
    // whole subject.
    renderView({ error: 'Could not reach the training service.' });
    expect(screen.getByText(/could not reach the training service/i)).toBeInTheDocument();
  });

  // While a run trains, the page shows its progress, its loss, the time left
  // and Stop, and not the configuration table.
  describe('a run still training', () => {
    const TRAINING: TrainingSessionDoc = {
      session_id: '2026-12-17-100000-bbbbbbbb',
      status: 'TRAINING',
      backend: 'cellpose',
      model_type: 'cpsam',
      label: 'cells',
      n_epochs: 10,
      n_epochs_completed: 2,
      n_epochs_completed_basis: 'measured',
      created_at: 1794600000,
      start_time: 1794600010,
      elapsed_s: 120,
      checkpoint_available: false,
      epochs: [
        { epoch: 0, train_loss: 3.1, val_loss: null },
        { epoch: 1, train_loss: 2.9, val_loss: null },
      ],
      config: { model_type: 'cpsam', n_epochs: 10 },
    };
    const live = runsFromSessions({ t: TRAINING });
    const renderLive = () =>
      render(<TrainingRunsView runs={live} selectedId={live[0].sessionId} onSelect={() => {}} artifactAlias="annotation-abc" />);

    it('says how long is left only once it has seen epochs close, timed without the start-up', () => {
      // First poll: epoch 1 closed after 40 s of start-up and 5 s of training.
      const at = (completed: number, elapsed: number) =>
        runsFromSessions({ t: { ...TRAINING, n_epochs_completed: completed, elapsed_s: elapsed } });
      const one = at(1, 45);
      const { rerender } = render(
        <TrainingRunsView runs={one} selectedId={one[0].sessionId} onSelect={() => {}} artifactAlias="annotation-abc" />,
      );
      // One close seen is no rate yet.
      expect(screen.queryByTestId('run-eta')).toBeNull();
      // Next poll: epoch 3 at 55 s, so 5 s an epoch and 7 to go.
      const three = at(3, 55);
      rerender(
        <TrainingRunsView runs={three} selectedId={three[0].sessionId} onSelect={() => {}} artifactAlias="annotation-abc" />,
      );
      expect(screen.getByTestId('run-eta')).toHaveTextContent('About 35 s left');
    });

    it('draws the live loss curve, not the no-loss sentence', () => {
      renderLive();
      expect(screen.queryByTestId('no-loss-note')).toBeNull();
    });

    it('leaves the configuration table out until the run is over', () => {
      renderLive();
      expect(screen.queryByRole('heading', { name: 'Configuration' })).toBeNull();
    });

    it('shows the configuration table once a run is over (control)', () => {
      renderView({ selectedId: CELLPOSE.session_id });
      expect(screen.getByRole('heading', { name: 'Configuration' })).toBeInTheDocument();
    });

    it('says no time left about a finished run', () => {
      renderView({ selectedId: CELLPOSE.session_id });
      expect(screen.queryByTestId('run-eta')).toBeNull();
    });
  });
});

describe('what the trainer says about a run with few images', () => {
  const few: TrainingSessionDoc = {
    ...MICROSAM,
    val_reused_train: true,
    quality_note: 'All 3 images are used for training, so no quality is measured.',
    length_warning: 'This run makes few training steps.',
  };

  it('shows both sentences, and does not say the reuse a second time', () => {
    renderView({ runs: runsFromSessions({ b: few }), selectedId: MICROSAM.session_id });
    expect(screen.getAllByTestId('run-note').map((n) => n.textContent)).toEqual([
      few.length_warning,
      few.quality_note,
    ]);
    expect(screen.queryByTestId('val-reused')).toBeNull();
  });

  it('keeps the reuse sentence for a trainer that sends no note', () => {
    renderView({ runs: runsFromSessions({ b: { ...few, quality_note: null, length_warning: null } }), selectedId: MICROSAM.session_id });
    expect(screen.queryByTestId('run-note')).toBeNull();
    expect(screen.getByTestId('val-reused')).toBeInTheDocument();
  });
});
