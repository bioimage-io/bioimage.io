/**
 * The five steps of the train-a-model flow, and the state of each, as one
 * pure function: Data, Labels, Annotate, Train, Evaluate & export.
 *
 * - `done`: what the step produces exists (images, labels, an annotation, a
 *   finished run). Evaluate & export is the end of the flow and is never
 *   done; it opens once a run has finished.
 * - `active`: the step of the page the user is on. It wins over every other
 *   state, so the bar always says where you are.
 * - `locked`: the step before it is not done, so it cannot be used yet.
 * - `open`: usable, and measured as not done.
 * - `unknown`: usable, but whether it is done has not been measured on this
 *   page. Drawn neutral, with no tick and no "to do" styling, so the bar never
 *   claims a state it has not measured.
 *
 * A count that has not loaded yet is `null`: it never locks a step, and the
 * step it measures is `unknown`. Locking on a missing count would show a
 * padlock during the first paint of a dataset that has everything, and it
 * would vanish under the user's cursor.
 */

export type FlowStepId = 'data' | 'labels' | 'annotate' | 'train' | 'evaluate';
export type FlowStepState = 'done' | 'active' | 'open' | 'locked' | 'unknown';

export const FLOW_STEPS: readonly { id: FlowStepId; label: string }[] = [
  { id: 'data', label: 'Data' },
  { id: 'labels', label: 'Labels' },
  { id: 'annotate', label: 'Annotate' },
  { id: 'train', label: 'Train' },
  { id: 'evaluate', label: 'Evaluate & export' },
];

export interface FlowSnapshot {
  /** The step of the page being shown. */
  here: FlowStepId;
  imageCount: number | null;
  labelCount: number | null;
  /** Images with at least one saved annotation, any label. */
  annotatedCount: number | null;
  /** Whether the dataset has a training run that finished. */
  hasFinishedRun: boolean | null;
}

export interface FlowStep {
  id: FlowStepId;
  label: string;
  state: FlowStepState;
  /** Why a locked step is locked: the step to finish first. */
  lockedBy?: FlowStepId;
}

/** `true` / `false` when known, `null` while the count is still loading. */
const positive = (n: number | null): boolean | null => (n === null ? null : n > 0);

export function flowSteps(s: FlowSnapshot): FlowStep[] {
  const done: Record<FlowStepId, boolean | null> = {
    data: positive(s.imageCount),
    labels: positive(s.labelCount),
    annotate: positive(s.annotatedCount),
    train: s.hasFinishedRun,
    evaluate: false,
  };
  const steps: FlowStep[] = [];
  FLOW_STEPS.forEach(({ id, label }, i) => {
    const prev = i > 0 ? FLOW_STEPS[i - 1].id : null;
    const prevState = i > 0 ? steps[i - 1].state : null;
    let step: FlowStep;
    if (id === s.here) step = { id, label, state: 'active' };
    else if (done[id] === true) step = { id, label, state: 'done' };
    else if (prev && done[prev] === false) step = { id, label, state: 'locked', lockedBy: prev };
    else if (id === 'evaluate') {
      // Nothing to evaluate before a run has finished. Locked while Train is,
      // since no run can exist then; open only once a finished run is known;
      // otherwise unmeasured, so neutral. Never "open" on a guess.
      if (prevState === 'locked') step = { id, label, state: 'locked', lockedBy: 'train' };
      else if (s.hasFinishedRun === true) step = { id, label, state: 'open' };
      else step = { id, label, state: 'unknown' };
    } else if (done[id] === null) step = { id, label, state: 'unknown' };
    else step = { id, label, state: 'open' };
    steps.push(step);
  });
  return steps;
}

/**
 * Images annotated for at least one label, from the per-label totals the
 * dataset page loads. `null` until every label's totals have arrived: an
 * undercount while they load would read as "nothing annotated" and lock
 * Train for a moment.
 */
export function imagesAnnotatedForAnyLabel(
  labels: readonly { name: string }[] | null,
  totals: Record<string, { annotatedStems?: Set<string> } | undefined>,
): number | null {
  if (labels === null) return null;
  const stems = new Set<string>();
  for (const l of labels) {
    const t = totals[l.name];
    if (!t || !t.annotatedStems) return null;
    t.annotatedStems.forEach((s) => stems.add(s));
  }
  return stems.size;
}

/**
 * Where each step lives. Data and Labels are parts of the dataset page, which
 * shows the one that `show` names. Annotate opens the annotator on the given
 * label. Without one the dataset page takes the first label and goes on;
 * Train and Evaluate & export are the training pages.
 */
export function flowStepPath(
  step: FlowStepId,
  ids: { artifactId: string; alias: string; annotateQuery: (label: string) => string },
  firstLabel: string | null,
): string {
  switch (step) {
    case 'data':
    case 'labels':
      return `/colab/${encodeURIComponent(ids.alias)}?show=${step}`;
    case 'annotate':
      return firstLabel
        ? `/colab/annotate?${ids.annotateQuery(firstLabel)}`
        : `/colab/${encodeURIComponent(ids.alias)}?show=annotate`;
    case 'train':
      return `/training/${encodeURIComponent(ids.alias)}/finetune`;
    case 'evaluate':
      return `/training/${encodeURIComponent(ids.alias)}/runs`;
    default:
      return `/colab/${encodeURIComponent(ids.alias)}`;
  }
}

/**
 * The counts the dataset page measured, kept for the training pages of the
 * same dataset in this tab. Those pages do not load the dataset, and walking
 * it only to tick boxes would cost a full listing on every visit, so they
 * show what the dataset page last saw and `unknown` when it has not been
 * opened in this tab (a deep link straight to Train).
 */
export type FlowCounts = Pick<FlowSnapshot, 'imageCount' | 'labelCount' | 'annotatedCount'>;

const countsKey = (alias: string) => `colab-flow-counts:${alias}`;

export function rememberFlowCounts(alias: string, counts: FlowCounts): void {
  try {
    const known = Object.fromEntries(Object.entries(counts).filter(([, v]) => typeof v === 'number'));
    if (Object.keys(known).length === 0) return;
    const prev = recallFlowCounts(alias);
    window.sessionStorage.setItem(countsKey(alias), JSON.stringify({ ...prev, ...known }));
  } catch {
    // Storage full or blocked: the training pages show unknown, which is true.
  }
}

export function recallFlowCounts(alias: string): FlowCounts {
  const none: FlowCounts = { imageCount: null, labelCount: null, annotatedCount: null };
  try {
    const raw = window.sessionStorage.getItem(countsKey(alias));
    if (!raw) return none;
    const parsed = JSON.parse(raw);
    const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
    return { imageCount: num(parsed.imageCount), labelCount: num(parsed.labelCount), annotatedCount: num(parsed.annotatedCount) };
  } catch {
    return none;
  }
}

/**
 * Whether the annotate page offers its one way forward, "Next: Train". Only
 * to a role that can train (owner, manager), and only once something is
 * annotated: the dataset page measured it, or the user saved here. Training on
 * nothing is refused downstream, so offering it earlier would be a dead end.
 */
export function offersNextTrain(role: string | null | undefined, annotatedCount: number | null, savedHere: boolean): boolean {
  if (role !== 'owner' && role !== 'manager') return false;
  return savedHere || (annotatedCount ?? 0) > 0;
}

/**
 * The kept counts as the training pages may use them: a positive count only.
 * A kept 0 was measured in the past, and work done since (a save on the
 * annotate page, a collaborator, another tab) makes it false without anything
 * here knowing, so it would lock a step that is open. A positive count stays
 * true. So a kept 0 reads as not measured, which draws the step unknown.
 */
export function recallDoneCounts(alias: string): FlowCounts {
  const kept = recallFlowCounts(alias);
  const positiveOnly = (n: number | null) => (n !== null && n > 0 ? n : null);
  return {
    imageCount: positiveOnly(kept.imageCount),
    labelCount: positiveOnly(kept.labelCount),
    annotatedCount: positiveOnly(kept.annotatedCount),
  };
}

/** A save on the annotate page: the dataset now has at least one annotated image. */
export function rememberAnnotationSaved(alias: string): void {
  const kept = recallFlowCounts(alias).annotatedCount;
  rememberFlowCounts(alias, { imageCount: null, labelCount: null, annotatedCount: Math.max(kept ?? 0, 1) });
}
