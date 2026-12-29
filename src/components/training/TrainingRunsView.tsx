import React from 'react';
import {
  countByOutcome,
  formatElapsed,
  hasLossCurve,
  isTerminalOutcome,
  lossSeriesOf,
  phaseLabelOf,
  RunOutcome,
  RunSummary,
  waitingSecondsOf,
} from '../../utils/trainingRuns';
import {
  EpochObservation,
  epochProgressOf,
  etaSecondsOf,
  nextFirstObservation,
  outcomeForStatus,
} from '../../utils/trainingProgress';
import { runTitle } from '../../utils/trainingRuns';
import {
  formatRunConfigValue,
  patchClampNote,
  runConfigLabel,
} from '../../utils/runConfigDisplay';
import { modelTypeText, trainerNameOf } from './trainingAllowList';
import EpochProgress from '../colab/EpochProgress';
import LossChart from './LossChart';
import {
  TRAINING_PAGE,
  runCount,
  trainingImageCount,
  validationReusedSentence,
} from './trainingVocabulary';

/**
 * Every training run this dataset has, and what one of them did.
 *
 * Presentational on purpose: it takes runs and returns elements, so the list,
 * the badges and the gating can be tested without a server, a poller or a
 * service pin. The container supplies the runs and the per-run actions.
 *
 * The page exists because a user could not tell a working run from a stuck
 * one, so two rules shape it. Nothing is claimed that the service did not
 * report: no progress bar for a backend that reports no measured epoch count,
 * no duration for a run that never started, no Serve or Export for a run with
 * no checkpoint. And a failure is shown with its REASON rather than as a bare
 * badge, because the commonest one by far ("No training pairs with foreground
 * labels after ingestion", on many of the 116 failures among 261 sessions) is
 * a thing the user can act on.
 */

export interface TrainingRunsViewProps {
  runs: RunSummary[];
  /** The dataset, so a run can be titled by its annotation label alone. */
  artifactAlias: string;
  selectedId: string | null;
  onSelect: (sessionId: string) => void;
  /** True only while the FIRST load is in flight. A poll must not blank the list. */
  loading?: boolean;
  /**
   * True once a poll has SUCCEEDED at least once.
   *
   * Without it an empty list means two different things, and the page picked
   * the wrong one: measured in a browser, `list_training_sessions` was failing
   * and the page said "No training runs yet", which is a claim about the
   * service's contents made while the service could not be reached. That is
   * the exact defect this page exists to prevent, so the empty sentence is now
   * gated on having actually read an empty list.
   */
  loaded?: boolean;
  /** Set when polling has given up. A stale list is indistinguishable from a live one. */
  error?: string | null;
  /**
   * True while the last poll hit its time bound and another is queued.
   *
   * This is its own state rather than a flavour of `error` because it is its
   * own sentence. Measured on the published page: the runs page sat on
   * "Loading runs..." with "0 runs" for over ten minutes while a run was
   * training, because one unbounded call never settled. With the call bounded,
   * that becomes a slow service the page can describe, and the two things it
   * must not say instead are "Loading runs...", which was the whole defect, and
   * anything about the list being empty, which is a claim about the service's
   * contents made while the service has not answered.
   */
  slow?: boolean;
  /** Serve, Export and Stop, supplied by the container so this file imports no dialogs. */
  actionsFor?: (run: RunSummary) => React.ReactNode;
}

const BADGE: Record<RunOutcome, { label: string; className: string }> = {
  completed: { label: 'Completed', className: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  failed: { label: 'Failed', className: 'bg-red-50 text-red-700 border-red-200' },
  stopped: { label: 'Stopped', className: 'bg-gray-100 text-gray-600 border-gray-200' },
  running: { label: 'Running', className: 'bg-blue-50 text-blue-700 border-blue-200' },
  // Not painted as a failure. An unrecognised status is not evidence that
  // anything went wrong, and this page meets workers older and newer than it.
  unknown: { label: 'Unknown', className: 'bg-amber-50 text-amber-700 border-amber-200' },
};

const OutcomeBadge: React.FC<{ outcome: RunOutcome; status: string | null }> = ({
  outcome,
  status,
}) => {
  const badge = BADGE[outcome];
  return (
    <span
      className={`inline-flex items-center px-2 py-0.5 rounded-md border text-[11px] font-medium ${badge.className}`}
      // The raw status is kept reachable for an unrecognised one, so a reader
      // is not left guessing what the worker actually said.
      title={status || undefined}
      data-testid={`badge-${outcome}`}
    >
      {badge.label}
    </span>
  );
};

/** "25 Nov 2026, 14:01", or nothing when the run carries no timestamp. */
const formatWhen = (epochSeconds: number | null): string | null => {
  if (epochSeconds === null || !Number.isFinite(epochSeconds)) return null;
  return new Date(epochSeconds * 1000).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

const RunRow: React.FC<{
  run: RunSummary;
  artifactAlias: string;
  selected: boolean;
  onSelect: (id: string) => void;
}> = ({ run, artifactAlias, selected, onSelect }) => {
  const when = formatWhen(run.createdAt);
  const elapsed = formatElapsed(run.elapsedSeconds);
  // Shown on the row too, so a queued run is legible in the list without
  // having to be selected. See the detail panel for why.
  const waiting = waitingSecondsOf(run);
  return (
    <button
      type="button"
      onClick={() => onSelect(run.sessionId)}
      aria-current={selected ? 'true' : undefined}
      className={`w-full text-left px-3 py-2.5 border-b border-gray-100 transition-colors active:scale-[0.995] ${
        selected ? 'bg-purple-50/70' : 'hover:bg-gray-50'
      }`}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium text-gray-800 truncate">
          {runTitle(run, artifactAlias)}
        </span>
        <OutcomeBadge outcome={run.outcome} status={run.status} />
      </div>
      <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-gray-500">
        {run.backend && <span>{trainerNameOf(run.backend) ?? 'Another trainer'}</span>}
        {run.modelType && <span className="font-mono">{modelTypeText(run.modelType)}</span>}
        {when && <span>{when}</span>}
        {/* No TRAINING duration for a run that has not trained, rather than a
            zero: substituting the queue time would report a training time
            that never happened. The waiting time is shown as what it is. */}
        {elapsed && <span>{elapsed}</span>}
        {!elapsed && waiting !== null && (
          <span>
            {phaseLabelOf(run.status)}, waiting {formatElapsed(waiting)}
          </span>
        )}
      </div>
    </button>
  );
};

const ConfigTable: React.FC<{ config: Record<string, unknown> }> = ({ config }) => {
  const rows = Object.entries(config).filter(([, v]) => v !== null && v !== undefined);
  if (rows.length === 0) return null;
  const clampNote = patchClampNote(config);
  return (
    <div className="mt-4">
      <h4 className="text-sm font-semibold text-gray-800 mb-2">Configuration</h4>
      {/* NAMED, not underscore-stripped. See utils/runConfigDisplay.ts for why
          `key.replace(/_/g, ' ')` was never a translation. */}
      <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs">
        {rows.map(([key, value]) => (
          <React.Fragment key={key}>
            <dt className="text-gray-500 truncate">{runConfigLabel(key)}</dt>
            <dd className="text-gray-800 font-mono truncate">
              {key === 'model_type' ? modelTypeText(String(value)) : formatRunConfigValue(value)}
            </dd>
          </React.Fragment>
        ))}
      </dl>
      {clampNote && (
        <p className="mt-1.5 text-[0.65rem] text-gray-400" data-testid="patch-clamp-note">
          {clampNote}
        </p>
      )}
    </div>
  );
};

/**
 * Why there is no curve. Cellpose is the one trainer that sends loss values,
 * so only its runs are promised a curve, and only before an epoch has closed.
 */
function noLossNote(run: RunSummary, running: boolean): string {
  if (run.backend && run.backend !== 'cellpose') {
    const name = trainerNameOf(run.backend);
    return `${name ? `The ${name} trainer` : 'This trainer'} does not report loss values, so there is no curve for this run.`;
  }
  if (!running) return 'This run reported no loss values, so there is no curve.';
  return run.backend && !run.doc.n_epochs_completed
    ? 'The loss curve appears after the first epoch.'
    : 'This run has not reported any loss values yet.';
}

const RunDetail: React.FC<{
  run: RunSummary;
  artifactAlias: string;
  actionsFor?: (run: RunSummary) => React.ReactNode;
}> = ({ run, artifactAlias, actionsFor }) => {
  const progress = epochProgressOf(run.doc);
  const series = lossSeriesOf(run.doc);
  const elapsed = formatElapsed(run.elapsedSeconds);
  const running = run.outcome === 'running';
  const waiting = waitingSecondsOf(run);
  // Timed only from epochs this view saw close (see etaSecondsOf). Held per
  // run, so switching runs never mixes two runs' clocks.
  const firstSeen = React.useRef<{ sessionId: string; at: EpochObservation | null }>({ sessionId: run.sessionId, at: null });
  if (firstSeen.current.sessionId !== run.sessionId) firstSeen.current = { sessionId: run.sessionId, at: null };
  const firstAt = running ? nextFirstObservation(firstSeen.current.at, progress, run.elapsedSeconds) : null;
  firstSeen.current.at = firstAt;
  const eta = running ? etaSecondsOf(progress, run.elapsedSeconds, firstAt) : null;

  return (
    <div className="p-4">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-base font-semibold text-gray-900 truncate">
            {runTitle(run, artifactAlias)}
          </h3>
          <p className="mt-0.5 text-xs text-gray-500 font-mono truncate">{run.sessionId}</p>
        </div>
        <OutcomeBadge outcome={run.outcome} status={run.status} />
      </div>

      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-xs text-gray-600">
        {run.backend && <span>{trainerNameOf(run.backend) ?? 'Another trainer'}</span>}
        {run.modelType && <span className="font-mono">{modelTypeText(run.modelType)}</span>}
        {run.nTrainInputs !== null && <span>{trainingImageCount(run.nTrainInputs)}</span>}
        {elapsed ? (
          <>
            <span>{running ? `Running for ${elapsed}` : elapsed}</span>
            {eta !== null && <span data-testid="run-eta">About {formatElapsed(eta)} left</span>}
          </>
        ) : waiting !== null ? (
          // A run in flight that has not begun training. The service sets
          // start_time only when training starts, so this one has no elapsed
          // time and used to read "Did not start" beside a Running badge. The
          // phase and the waiting time are what the user is actually deciding
          // on.
          <span data-testid="run-waiting">
            {phaseLabelOf(run.status)}, waiting {formatElapsed(waiting)}
          </span>
        ) : (
          // Said rather than left blank: this is the signature of the
          // commonest failure, which gives up before training begins.
          <span className="text-gray-400">Did not start</span>
        )}
      </div>

      <div className="mt-2">
        <EpochProgress
          progress={progress}
          isRunning={running}
          outcome={outcomeForStatus(run.status)}
        />
      </div>

      {/* CARRIED HERE from the configuration page's own run list when that
          list was retired. It is a warning about what the numbers mean: a run
          whose validation reused the training images cannot tell you whether
          the model generalises, and the loss curve above looks the same
          either way. Dropping it with the list would have taken a true
          sentence off the screen and left the curve saying more than it
          knows. */}
      {run.doc.val_reused_train && !run.doc.quality_note && (
        <p className="mt-2 text-xs text-amber-600" data-testid="val-reused">
          {validationReusedSentence(run.nTrainInputs)}
        </p>
      )}

      {run.message && (
        <div
          className={`mt-3 p-3 rounded-lg border text-xs ${
            run.outcome === 'failed'
              ? 'bg-red-50 border-red-200 text-red-800'
              : 'bg-gray-50 border-gray-200 text-gray-600'
          }`}
          data-testid="run-message"
        >
          {run.message}
        </div>
      )}

      {[run.doc.length_warning, run.doc.quality_note]
        .filter((note): note is string => typeof note === 'string' && note !== '')
        .map((note) => (
          <div
            key={note}
            className="mt-3 p-3 rounded-lg border text-xs bg-amber-50 border-amber-200 text-amber-800"
            data-testid="run-note"
          >
            {note}
          </div>
        ))}

      {hasLossCurve(series) ? (
        <div className="mt-4">
          <LossChart
            series={series}
            title="Loss"
            note={trainerNameOf(run.backend) ? `reported by ${trainerNameOf(run.backend)}` : null}
          />
        </div>
      ) : (
        <div className="mt-4 text-xs text-gray-500" data-testid="no-loss-note">
          {noLossNote(run, running)}
        </div>
      )}

      {/* Not while the run goes: then the page shows progress, loss, time
          left and Stop, and nothing to read that the run does not need. */}
      {run.doc.config && !running && <ConfigTable config={run.doc.config} />}

      <div className="mt-4 flex flex-wrap gap-2">
        {/* EVERY run is offered to the actions provider, and the provider
            decides. It used to be gated here on the checkpoint, which kept
            the two checkpoint-using actions honest but also meant a run
            still TRAINING could be offered nothing at all, so the page a
            user watches a run on could not stop it. The gate did not move,
            it moved INTO the provider, which is where the per-action rule
            belongs: one action needs a checkpoint, another needs a finished
            run, and stopping needs a run that has not finished. */}
        {actionsFor?.(run)}
        {!run.checkpointAvailable && isTerminalOutcome(run.outcome) && (
          // Said only once the run is OVER. While it is still going, "no
          // checkpoint was saved" is not yet true, and this page used to say
          // it to someone watching a run that was about to save one.
          <span className="text-xs text-gray-500" data-testid="no-checkpoint">
            No checkpoint was saved for this run, so it cannot be served or exported.
          </span>
        )}
      </div>
    </div>
  );
};

const TrainingRunsView: React.FC<TrainingRunsViewProps> = ({
  runs,
  artifactAlias,
  selectedId,
  onSelect,
  loading = false,
  loaded = false,
  error = null,
  slow = false,
  actionsFor,
}) => {
  const counts = countByOutcome(runs);
  const selected = runs.find((r) => r.sessionId === selectedId) || null;

  return (
    <section className="rounded-2xl border border-gray-200 bg-white overflow-hidden">
      <header className="px-4 py-3 border-b border-gray-200 flex flex-wrap items-baseline justify-between gap-2">
        {/* "Runs", not "Previous runs": the list includes the one that is
            running right now, and it sits directly under a page heading that
            already says Training runs. A fourth name for the same thing was
            the finding this page was pulled up for. */}
        <h2 className="text-sm font-semibold text-gray-900">Runs</h2>
        <div className="flex items-center gap-3 text-[11px] text-gray-500">
          {/* Only once a list has been read (a run on screen came from one):
              "0 runs" before that is a claim that the list is empty, made
              from nothing. */}
          {(loaded || runs.length > 0) && <span>{runCount(runs.length)}</span>}
          {counts.running > 0 && <span className="text-blue-600">{counts.running} running</span>}
          {counts.completed > 0 && <span>{counts.completed} completed</span>}
          {counts.failed > 0 && <span>{counts.failed} failed</span>}
        </div>
      </header>

      {error && (
        <div className="px-4 py-2 bg-amber-50 border-b border-amber-200 text-xs text-amber-800">
          {error}
        </div>
      )}

      {/* Above the list, so a list already on screen is marked as possibly
          behind rather than being replaced by this sentence. `error` wins:
          once polling has given up, "still trying" would be false. */}
      {slow && !error && (
        <div
          className="px-4 py-2 bg-amber-50 border-b border-amber-200 text-xs text-amber-800"
          data-testid="runs-slow"
        >
          The training service is taking longer than usual to answer. This page is still trying.
        </div>
      )}

      {loading && runs.length === 0 ? (
        <p className="p-6 text-sm text-gray-500">Loading runs...</p>
      ) : runs.length === 0 && slow && !loaded ? (
        // A bounded-out call, with nothing ever read. Deliberately says nothing
        // about what the list contains, because nothing has been read to say it
        // from, and deliberately does not say "Loading", which is the sentence
        // that sat on the page for ten minutes.
        <p className="p-6 text-sm text-gray-500" data-testid="runs-slow-empty">
          The training service has not answered within the time this page waits, so it cannot list
          runs yet. It keeps trying.
        </p>
      ) : runs.length === 0 && !loaded ? (
        // Never read a list, so nothing can be said about what it contains.
        <p className="p-6 text-sm text-gray-500" data-testid="runs-unreachable">
          {/* Once polling has given up, the banner above says to reload, and
              "It keeps trying" would contradict it. */}
          {error
            ? 'The training service has not answered, so this page cannot say what runs exist.'
            : 'The training service has not answered yet, so this page cannot say what runs exist. It keeps trying.'}
        </p>
      ) : runs.length === 0 ? (
        <p className="p-6 text-sm text-gray-500">
          No training runs yet. Start one from {TRAINING_PAGE}, and it will appear here.
        </p>
      ) : (
        <div className="grid md:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
          <div className="max-h-[32rem] overflow-auto border-b md:border-b-0 md:border-r border-gray-200">
            {runs.map((run) => (
              <RunRow
                artifactAlias={artifactAlias}
                key={run.sessionId}
                run={run}
                selected={run.sessionId === selectedId}
                onSelect={onSelect}
              />
            ))}
          </div>
          <div>
            {selected ? (
              <RunDetail run={selected} artifactAlias={artifactAlias} actionsFor={actionsFor} />
            ) : (
              <p className="p-6 text-sm text-gray-500">Select a run to see its progress and loss.</p>
            )}
          </div>
        </div>
      )}
    </section>
  );
};

export default TrainingRunsView;
