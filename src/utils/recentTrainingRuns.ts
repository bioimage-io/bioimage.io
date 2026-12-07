import { datasetRunPrefix, runsFromSessions, RunSummary, TrainingSessionDoc } from './trainingRuns';

/**
 * The runs belonging to a given set of datasets, newest first.
 *
 * This is the whole of the attribution behaviour on the training landing page,
 * and it is in its own module rather than inside that component for one
 * reason: the component cannot be imported without pulling in react-router and
 * the Hypha store, and a filter this consequential should not be testable only
 * through a mounted page.
 *
 * WHAT IT IS GUARDING. The trainer keeps every run it has ever been given,
 * from every user on that replica, and `list_training_sessions` returns the
 * lot: 261 sessions going back to August on the replica the pages reach. A run
 * is attributed by its `<alias>/<label>` tag, so a run whose alias is not one
 * of this user's datasets is not theirs to see. Deleting the `if (!alias)
 * continue` below would put strangers' runs on the page, which is why it has
 * its own named test.
 */

export interface RecentRun {
  run: RunSummary;
  /** The dataset the run was started from. */
  alias: string;
  /** The annotation label inside that dataset, when the tag carried one. */
  annotationLabel: string | null;
}

/** How many to show. Enough to recognise a run, not a second runs page. */
export const RECENT_RUN_LIMIT = 5;

export function recentRunsForMyDatasets(
  payload: Record<string, TrainingSessionDoc> | TrainingSessionDoc[] | null | undefined,
  aliases: string[],
  limit = RECENT_RUN_LIMIT,
): RecentRun[] {
  const out: RecentRun[] = [];
  for (const run of runsFromSessions(payload)) {
    const label = run.label || '';
    // The prefix is the alias AND a slash, from `datasetRunPrefix`, which is
    // what stops a dataset called `mine` collecting `mine-1`'s runs.
    const alias = aliases.find((a) => label.startsWith(datasetRunPrefix(a)));
    if (!alias) continue;
    const rest = label.slice(datasetRunPrefix(alias).length);
    out.push({ run, alias, annotationLabel: rest.length > 0 ? rest : null });
    if (out.length >= limit) break;
  }
  return out;
}
