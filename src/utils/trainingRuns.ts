/**
 * What a training run is, as the service actually reports it.
 *
 * Every shape here was measured against the live deployment on 2026-11-25
 * rather than taken from a design note, because the design note and the
 * service disagree. Over 261 sessions on the replica the page reaches, and 37
 * on the second one, these fields appear in NO session at all: `epochs[]`,
 * `epoch_report_cadence`, `train_loss_basis`, `epoch_loss_basis`,
 * `n_epochs_completed_is_lower_bound`. A page written against those names
 * renders nothing and looks like a page bug, so this module is written against
 * what arrives:
 *
 *  - `list_training_sessions` returns a MAP KEYED BY SESSION ID, not an array.
 *  - the loss curve arrives as two POSITIONAL arrays, `train_losses` and
 *    `test_losses`, and index equals epoch. That was the open question, because
 *    a positional array whose index is NOT the epoch misreads the whole curve
 *    with nothing to notice it by. Measured: `train_losses.length === n_epochs`
 *    on 81 of the 81 sessions that carry one, so the index IS the epoch.
 *  - `test_losses` has the same length with `null` at epochs where validation
 *    did not run: 44 nulls of 50 on a 50-epoch run. Those are gaps, and
 *    rendering them as numbers would draw a loss collapsing to zero on 44
 *    epochs out of 50.
 *  - epoch progress and the loss curve are DISJOINT in practice today. The
 *    runs carrying a curve are all Cellpose and report
 *    `n_epochs_completed_basis: 'floor_if_completed'`, which
 *    `trainingProgress.epochProgressOf` correctly refuses, while the runs with
 *    a measured epoch count (micro-SAM) carry no curve. So a page must show
 *    whichever it has and never gate one on the other.
 */

/** A session document as `list_training_sessions` / `get_training_status` send it. */
export interface TrainingSessionDoc {
  session_id?: string;
  status?: string | null;
  label?: string | null;
  model_type?: string | null;
  backend?: string | null;
  message?: string | null;
  /** Why no quality was measured, in the trainer's words. */
  quality_note?: string | null;
  /** The run makes too few training steps, in the trainer's words. */
  length_warning?: string | null;
  /** Present only on a failure, and long. */
  traceback?: string | null;
  created_at?: number | null;
  start_time?: number | null;
  end_time?: number | null;
  updated_at?: number | null;
  elapsed_s?: number | null;
  n_epochs?: number | null;
  n_epochs_completed?: number | null;
  n_epochs_completed_basis?: string | null;
  n_train_inputs?: number | null;
  checkpoint_available?: boolean | null;
  train_losses?: (number | null)[] | null;
  test_losses?: (number | null)[] | null;
  /**
   * The curve as the Cellpose trainer writes it WHILE the run goes, one entry
   * per finished epoch. `train_losses` arrives only at the end, so this is the
   * only curve a running run has. `val_loss` is null in a live entry: the
   * trainer validates on its own cadence and fills it in at the end.
   */
  epochs?: { epoch?: number | null; train_loss?: number | null; val_loss?: number | null }[] | null;
  config?: Record<string, unknown> | null;
  [key: string]: unknown;
}

/**
 * How a run ended, or that it has not.
 *
 * `unknown` is its own case rather than being folded into a failure: a status
 * this build has never seen is not evidence of anything, and showing it as
 * failed would be inventing an outcome. It is also what an older or newer
 * worker can produce, which is the situation this page lives in.
 */
export type RunOutcome = 'completed' | 'failed' | 'stopped' | 'running' | 'unknown';

/**
 * Measured status values: COMPLETED 139, FAILED 116, STOPPED 6, of 261.
 *
 * Deliberately NOT merged with `trainingProgress.outcomeForStatus`, which
 * answers a narrower question: that one says whether the epoch bar may be
 * painted the colour of success, so it has two cases. This one feeds a badge
 * and a filter, so it needs to tell a failure from a stop from a run still in
 * flight. Two tables over one wire field could drift apart, so the two are
 * pinned to each other by a test: a status is `completed` here if and only if
 * it is `completed` there.
 */
export function outcomeOfStatus(status: string | null | undefined): RunOutcome {
  // Compared EXACTLY, not case-insensitively, and that is the result of a
  // cross-check rather than a preference. `outcomeForStatus` tests
  // `status === 'COMPLETED'` on purpose, so it refuses a lowercase
  // 'completed'. A case-insensitive reading here produced the one combination
  // this page must never show: a success badge above a bar painted the colour
  // of failure. The wire sends uppercase on all 261 measured sessions, so
  // matching it exactly costs nothing and keeps one convention.
  switch (status || '') {
    case 'COMPLETED':
      return 'completed';
    case 'FAILED':
      return 'failed';
    case 'STOPPED':
      return 'stopped';
    case 'PREPARING':
    case 'TRAINING':
    case 'RUNNING':
    case 'PENDING':
    case 'QUEUED':
      return 'running';
    default:
      return 'unknown';
  }
}

export function isTerminalOutcome(outcome: RunOutcome): boolean {
  return outcome === 'completed' || outcome === 'failed' || outcome === 'stopped';
}

/** One point of a loss curve. `epoch` is explicit so nothing downstream counts on order. */
export interface LossPoint {
  epoch: number;
  value: number;
}

export interface LossSeries {
  /** Dense, one point per reported epoch. */
  train: LossPoint[];
  /**
   * Sparse. Only epochs where validation actually ran, which on a 50-epoch
   * Cellpose run is 6 of them. Drawn as POINTS rather than joined to its
   * neighbours: a line between epoch 0 and epoch 5 asserts four values nobody
   * measured.
   */
  val: LossPoint[];
  /** Epochs the run was asked for, when it said. */
  nEpochs: number | null;
  /**
   * True when `train_losses.length` equals `n_epochs`, which is what makes
   * index-equals-epoch safe to rely on. False for a run still in flight (a
   * prefix, where the index is still the epoch) or for a length that disagrees
   * with the request, which is reported rather than hidden.
   */
  lengthMatchesRequest: boolean;
}

const finite = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

/**
 * The loss curve of one session, or empty series when it has none.
 *
 * Index IS the epoch, measured on every session that carries a curve. A null,
 * a non-number and a non-finite value are all DROPPED rather than coerced:
 * `null` is "validation did not run at this epoch", and dropping it is what
 * makes the gap a gap. NaN and Infinity are dropped for the same reason a zero
 * is not, which is that they are not measurements, while a real 0.0 loss is.
 */
export function lossSeriesOf(session: TrainingSessionDoc | null | undefined): LossSeries {
  const train: LossPoint[] = [];
  const val: LossPoint[] = [];
  const trainRaw = Array.isArray(session?.train_losses) ? session!.train_losses! : [];
  const valRaw = Array.isArray(session?.test_losses) ? session!.test_losses! : [];

  // A run still training has no `train_losses` yet, only the per-epoch
  // entries the trainer writes as each epoch closes. Read those then, so the
  // curve grows while the run goes. The end-of-run arrays win when present:
  // they carry the reconciled validation losses.
  if (trainRaw.length === 0 && Array.isArray(session?.epochs)) {
    session!.epochs!.forEach((entry, i) => {
      const epoch = Number.isInteger(entry?.epoch) && (entry!.epoch as number) >= 0 ? (entry!.epoch as number) : i;
      const t = finite(entry?.train_loss);
      if (t !== null) train.push({ epoch, value: t });
      const v = finite(entry?.val_loss);
      if (v !== null) val.push({ epoch, value: v });
    });
    const nEpochs = finite(session?.n_epochs);
    return { train, val, nEpochs, lengthMatchesRequest: nEpochs !== null && session!.epochs!.length === nEpochs };
  }

  trainRaw.forEach((v, epoch) => {
    const value = finite(v);
    if (value !== null) train.push({ epoch, value });
  });
  valRaw.forEach((v, epoch) => {
    const value = finite(v);
    if (value !== null) val.push({ epoch, value });
  });

  const nEpochs = finite(session?.n_epochs);
  return {
    train,
    val,
    nEpochs,
    lengthMatchesRequest: nEpochs !== null && trainRaw.length === nEpochs,
  };
}

export function hasLossCurve(series: LossSeries): boolean {
  return series.train.length > 0 || series.val.length > 0;
}

/**
 * How long a run took, in seconds, or `null` when that cannot be said.
 *
 * `elapsed_s` first because the service derives it from the clock that
 * actually timed the run. Then `end_time - start_time`. `null` last, and it is
 * the honest answer for a run that never started: `start_time` is written when
 * training begins, so a run that failed during ingestion has none, and
 * substituting `created_at` there would report queue time as training time.
 * Measured: `start_time` present on 137 of 139 completed runs, absent on the
 * failures that never began.
 */
export function elapsedSecondsOf(session: TrainingSessionDoc | null | undefined): number | null {
  const direct = finite(session?.elapsed_s);
  if (direct !== null && direct >= 0) return direct;
  const start = finite(session?.start_time);
  const end = finite(session?.end_time);
  if (start !== null && end !== null && end >= start) return end - start;
  return null;
}

/** A run as the list and the detail panel want it. */
export interface RunSummary {
  sessionId: string;
  outcome: RunOutcome;
  status: string | null;
  label: string | null;
  modelType: string | null;
  backend: string | null;
  message: string | null;
  /** Epoch seconds. Ordering and dates both use this. */
  createdAt: number | null;
  startedAt: number | null;
  endedAt: number | null;
  elapsedSeconds: number | null;
  nEpochs: number | null;
  nTrainInputs: number | null;
  /**
   * Whether a checkpoint exists to serve or export. Measured present on 139 of
   * 139 completed runs, and `false` on the failures, so the Serve and Export
   * actions key off it rather than off the status: a COMPLETED run with no
   * checkpoint must not offer either, and that combination is what a resumed
   * or interrupted run produces.
   */
  checkpointAvailable: boolean;
  doc: TrainingSessionDoc;
}

export function runSummaryOf(sessionId: string, doc: TrainingSessionDoc): RunSummary {
  return {
    sessionId,
    outcome: outcomeOfStatus(doc.status),
    status: doc.status ?? null,
    label: doc.label ?? null,
    modelType: doc.model_type ?? null,
    backend: doc.backend ?? null,
    message: doc.message ?? null,
    createdAt: finite(doc.created_at),
    startedAt: finite(doc.start_time),
    endedAt: finite(doc.end_time),
    elapsedSeconds: elapsedSecondsOf(doc),
    nEpochs: finite(doc.n_epochs),
    nTrainInputs: finite(doc.n_train_inputs),
    checkpointAvailable: doc.checkpoint_available === true,
    doc,
  };
}

/**
 * Every run, newest first.
 *
 * Takes the MAP the service sends. An array is accepted too, because the
 * second replica family may answer differently and a page that crashes on the
 * wrong container is worse than one that reads both: the first probe of this
 * API read `.sessions` off the map, got zero rows, and the zero looked exactly
 * like an empty service rather than like a wrong guess.
 *
 * Ordered by `created_at`, which is written at submission and was measured
 * present on every one of 261 sessions. `start_time` would have been the wrong
 * key: a run that never started has none, so those rows would all collapse to
 * one end of the list.
 */
export function runsFromSessions(
  payload: Record<string, TrainingSessionDoc> | TrainingSessionDoc[] | null | undefined,
): RunSummary[] {
  const entries: [string, TrainingSessionDoc][] = Array.isArray(payload)
    ? payload.map((doc, i) => [String(doc?.session_id ?? i), doc])
    : Object.entries(payload || {});

  return entries
    .filter(([, doc]) => !!doc && typeof doc === 'object')
    .map(([id, doc]) => runSummaryOf(String(doc.session_id ?? id), doc))
    .sort((a, b) => {
      // A run with no timestamp sorts last rather than first. Treating a
      // missing date as 0 would put it at the bottom by accident; saying so
      // keeps the rule visible if the fallback ever changes.
      const at = a.createdAt ?? -Infinity;
      const bt = b.createdAt ?? -Infinity;
      if (at !== bt) return bt - at;
      return a.sessionId < b.sessionId ? 1 : -1;
    });
}

/**
 * The label prefix every run of one dataset carries.
 *
 * The training service keeps every run it has ever been given, from every
 * dataset, so a page showing "this dataset's runs" has to filter. The
 * convention is the label `<alias>/<annotation label>`, set when the run is
 * submitted, so the prefix is the alias and a slash.
 *
 * Stated here rather than inlined at each reader, because it is a wire
 * convention and two copies of one would drift. `Finetune.tsx` still declares
 * its own while its branch is in review; a test pins the two to each other so
 * that cannot pass unnoticed.
 */
export function datasetRunPrefix(alias: string): string {
  return `${alias}/`;
}

/** This dataset's runs, newest first. */
export function runsForDataset(
  payload: Record<string, TrainingSessionDoc> | TrainingSessionDoc[] | null | undefined,
  alias: string,
): RunSummary[] {
  const prefix = datasetRunPrefix(alias);
  return runsFromSessions(payload).filter((run) => (run.label || '').startsWith(prefix));
}

/** Counts for the list header. Keys are every outcome, so a zero is still shown. */
export function countByOutcome(runs: RunSummary[]): Record<RunOutcome, number> {
  const counts: Record<RunOutcome, number> = {
    completed: 0,
    failed: 0,
    stopped: 0,
    running: 0,
    unknown: 0,
  };
  for (const run of runs) counts[run.outcome] += 1;
  return counts;
}

/**
 * "4 min 18 s", for a card.
 *
 * Seconds are kept below ten minutes and dropped above it: a 22-minute run
 * reported to the second implies a precision the number does not have, and the
 * reader is deciding whether to wait, not timing anything.
 */
export function formatElapsed(seconds: number | null): string | null {
  if (seconds === null || !Number.isFinite(seconds) || seconds < 0) return null;
  const whole = Math.round(seconds);
  if (whole < 60) return `${whole} s`;
  const minutes = Math.floor(whole / 60);
  const rest = whole % 60;
  if (minutes < 10) return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return mins === 0 ? `${hours} h` : `${hours} h ${mins} min`;
}

/**
 * How long a run has been WAITING to start, or null when that is not its
 * situation.
 *
 * The page used to print "Did not start" for any run with no elapsed time, and
 * a review caught what that does to a run that is in flight: the service sets
 * `start_time` only when training itself begins, so a run queued behind
 * another, or building a conda environment, or waiting for a GPU, has no
 * elapsed time and showed "Did not start" next to a Running badge. The
 * 19-minute PREPARING case is exactly that, and it is the one a user most
 * needs a number for, because the question they are asking is whether to keep
 * waiting.
 *
 * Returns null for anything that HAS started and for anything terminal, so
 * "Did not start" still stands where it is true.
 */
export function waitingSecondsOf(run: RunSummary, nowSeconds?: number): number | null {
  if (run.outcome !== 'running') return null;
  if (run.startedAt !== null || run.elapsedSeconds !== null) return null;
  if (run.createdAt === null) return null;
  const now = typeof nowSeconds === 'number' ? nowSeconds : Date.now() / 1000;
  const waited = now - run.createdAt;
  return Number.isFinite(waited) && waited >= 0 ? waited : null;
}

/**
 * `'PREPARING'` to `'Preparing'`: the worker's own phase, made readable.
 *
 * Not a lookup table on purpose. A status this build has never heard of is
 * still worth showing, because it came from the service and the alternative is
 * telling the user nothing, and a table would silently drop the new one.
 */
export function phaseLabelOf(status: string | null): string {
  const raw = (status || '').trim();
  if (!raw) return 'Starting';
  const words = raw.replace(/_/g, ' ').toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * The ANNOTATION label of a run, with the dataset prefix removed.
 *
 * `run.label` is the wire label, `<alias>/<annotation label>`, and the two are
 * easy to confuse because one contains the other. Passing the whole thing
 * where an annotation label is wanted asks the broker for a label called
 * "annotation-abc/cells", which exists nowhere: a split lookup comes back
 * empty and an annotate link opens on a label the dataset does not have.
 *
 * Returns null rather than guessing when the label does not carry this
 * dataset's prefix, so a caller cannot act on a run that is not its own.
 */
/**
 * What to CALL a run on screen.
 *
 * The pages printed `run.label`, which is the wire label
 * `<alias>/<annotation label>`: a reader saw
 * "annotation-export-6b085cef-4b8c/cells", truncated in a narrow list, on a
 * page already headed with the dataset. The dataset is the page; the label is
 * what tells one run from another, so the label is the title.
 *
 * Falls back to the whole wire label, and then to the session id, because a
 * run started outside this dataset's naming convention still has to be
 * nameable. Those are the two cases `annotationLabelOf` returns null for.
 */
export function runTitle(run: RunSummary, alias: string): string {
  return annotationLabelOf(run, alias) || run.label || run.sessionId;
}

export function annotationLabelOf(run: RunSummary, alias: string): string | null {
  const prefix = datasetRunPrefix(alias);
  const label = run.label || '';
  if (!label.startsWith(prefix)) return null;
  const rest = label.slice(prefix.length);
  return rest.length > 0 ? rest : null;
}
