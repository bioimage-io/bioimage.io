import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
// Imported under the name it MEANS. `brokerApi` exports it as `listMyDatasets`
// and it answers "shared WITH you"; reading it as "your datasets" is the defect
// this file's header records. `DatasetList.tsx` renames it the same way.
import { listMyDatasets as listSharedDatasets } from '../colab/brokerApi';
import { DatasetLabelRef, discoverLabels, listMyDatasetsBasic, pLimit, toAlias } from '../colab/datasetApi';
import { phaseLabelOf, TrainingSessionDoc } from '../../utils/trainingRuns';
import { RecentRun, recentRunsForMyDatasets } from '../../utils/recentTrainingRuns';
import { resolvePinnedTrainingService } from '../../utils/trainingServicePin';
import { useHyphaStore } from '../../store/hyphaStore';
import { RUNS_PAGE, TRAINING_METHOD_INFO, TRAINING_PAGE } from './trainingVocabulary';
import InfoButton from './InfoButton';

/**
 * What `/training` shows with no dataset named.
 *
 * IT USED TO BE A DEAD END, and that was a deliberate choice that a
 * click-through overturned. It showed three sentences telling the reader that
 * training starts somewhere else, and one button to the Colab page, on the
 * reasoning that the dataset list is the Colab page's and a second copy here
 * would be a second thing to keep correct. The review: the reader arriving here
 * came to train something, and a page whose only content is directions to
 * another page is a page that should not have been linked from the account
 * menu. So it lists what the reader can act on.
 *
 * It is NOT a second dataset list. It shows only datasets that have annotation
 * labels, because a dataset with none cannot be trained on, and it offers one
 * action per row. Managing datasets, mounting folders and annotating all stay
 * on the Colab page, which this links to for exactly that.
 *
 * TWO SOURCES, AND READING ONLY ONE OF THEM WAS A MEASURED DEFECT. "Your
 * datasets" and "datasets shared with you" live in different places: your own
 * are children of the colab collection, which you can list directly because you
 * own them, and the shared ones only exist as entries in the annotation
 * broker's index, which is the sole holder of role and membership.
 * `DatasetList.tsx` reads both and says so. This page read only the broker,
 * whose export is CALLED `listMyDatasets` and answers the other question, so
 * the measured result for an owner with 13 labelled datasets was 0 rows and the
 * sentence "none of your datasets has an annotation label yet". Labels arrive
 * with the broker's answer but have to be discovered per dataset for your own,
 * which is why that half hydrates row by row.
 *
 * RUNS ARE ATTRIBUTED BY EVERY DATASET, labelled or not. A run carries an
 * `<alias>/<label>` tag, and whether the dataset still has that label today has
 * nothing to do with whether the run happened. Filtering the alias list down to
 * trainable datasets lost finished runs with no sign, so the alias list comes
 * from the two plain listings and the run read no longer waits on label
 * discovery either.
 *
 * Reads are best effort and independent: your datasets, shared datasets and the
 * runs can each fail while the others answer. A section that cannot be read
 * says so instead of rendering as empty, because "you have no runs" and "we
 * could not ask" are not the same sentence, and that rule now covers a partial
 * answer too: one source failing is reported beside whatever the other found,
 * never as an empty page.
 */

/** One row of the list, from whichever source found it. */
interface TrainableDataset {
  artifactId: string;
  alias: string;
  name: string;
  /** Label names, which is all this page shows of them. */
  labels: string[];
}

/**
 * How many label discoveries may be in flight at once.
 *
 * `DatasetList.tsx` documents at length what the limiter it shares with this
 * page does when a limited task awaits another limited task: as many tasks as
 * there are slots hold all of them waiting for slots only they can free, and
 * the column never finishes. Nothing below awaits a limited task from inside
 * one, which is the whole of the discipline required here.
 */
const LABEL_SCAN_CONCURRENCY = 4;

const TrainingLanding: React.FC = () => {
  const { server, artifactManager, user, isLoggedIn, isConnecting } = useHyphaStore();

  // Your own, appended as each one's labels come back, so one slow discovery
  // does not hold up the rest of the list.
  const [own, setOwn] = useState<TrainableDataset[]>([]);
  // Outstanding label discoveries, and `null` until the listing that creates
  // them has answered. 0 means the scan is finished, which is what tells an
  // empty list apart from an unfinished one.
  const [ownPending, setOwnPending] = useState<number | null>(null);
  const [ownError, setOwnError] = useState<string | null>(null);
  // `null` until the broker answers, because its labels arrive with it.
  const [shared, setShared] = useState<TrainableDataset[] | null>(null);
  const [sharedError, setSharedError] = useState<string | null>(null);
  const [recentRuns, setRecentRuns] = useState<RecentRun[] | null>(null);
  const [runsError, setRunsError] = useState<string | null>(null);

  useEffect(() => {
    // Not an error state. The store sets these three together when it
    // connects, so the page stays on "looking" until they are there.
    if (!server || !artifactManager || !user) return;
    let active = true;
    const limit = pLimit(LABEL_SCAN_CONCURRENCY);

    // RESET FIRST, because the own list is APPENDED to and this effect re-runs.
    // `hyphaStore.connect` hands out a fresh server, artifact manager and user
    // on every reconnect and on a re-login, so a page left open (which this one
    // is, since runs are watched from it) re-runs the effect without
    // unmounting. Without this, a reconnect listed every own dataset twice with
    // duplicate React keys, and a user switch left the previous user's datasets
    // on the page. Both measured in review.
    setOwn([]);
    setOwnPending(null);
    setOwnError(null);
    setShared(null);
    setSharedError(null);
    setRecentRuns(null);
    setRunsError(null);

    /** Your own datasets. Returns the plain listing, for the alias list. */
    const readOwn = async (): Promise<Array<{ artifact_id: string; name: string }> | null> => {
      let basic: Array<{ artifact_id: string; name: string }>;
      try {
        basic = await listMyDatasetsBasic(artifactManager, user);
      } catch (err) {
        console.error('[TrainingLanding] listMyDatasetsBasic failed', err);
        if (active) setOwnError('Could not read your own datasets.');
        return null;
      }
      if (!active) return basic;
      setOwnError(null);
      setOwnPending(basic.length);
      basic.forEach((d) => {
        // Scheduled, never awaited from inside another limited task.
        limit(async () => {
          let labels: DatasetLabelRef[] = [];
          try {
            labels = await discoverLabels(artifactManager, d.artifact_id);
          } catch (err) {
            // Best effort per dataset: one unreadable dataset drops itself
            // from the list rather than taking the list down.
            console.error('[TrainingLanding] discoverLabels failed', d.artifact_id, err);
          }
          if (!active) return;
          if (labels.length > 0) {
            setOwn((prev) => [
              ...prev,
              {
                artifactId: d.artifact_id,
                alias: toAlias(d.artifact_id),
                name: d.name,
                labels: labels.map((l) => l.name),
              },
            ]);
          }
          setOwnPending((n) => (n === null ? null : n - 1));
        });
      });
      return basic;
    };

    /** Datasets shared with you. Returns the broker's list, for the aliases. */
    const readShared = async (): Promise<Array<{ artifact_id: string }> | null> => {
      try {
        const res = await listSharedDatasets(server);
        const list = res.shared ?? [];
        if (active) {
          setShared(
            list
              .filter((d) => (d.labels ?? []).length > 0)
              .map((d) => ({
                artifactId: d.artifact_id,
                alias: toAlias(d.artifact_id),
                name: d.name,
                labels: (d.labels ?? []).map((l) => l.name),
              })),
          );
          setSharedError(null);
        }
        return list;
      } catch (err) {
        console.error('[TrainingLanding] listSharedDatasets failed', err);
        if (active) setSharedError('Could not read the datasets shared with you.');
        return null;
      }
    };

    (async () => {
      const [ownBasic, sharedList] = await Promise.all([readOwn(), readShared()]);
      if (!active) return;
      if (ownBasic === null && sharedList === null) {
        // Nothing to attribute runs to, and no prospect of any. Said rather
        // than left spinning.
        setRunsError('Your runs cannot be listed until your datasets can be read.');
        return;
      }
      // EVERY dataset, not only the trainable ones. See the header.
      const aliases = [
        ...(ownBasic ?? []).map((d) => toAlias(d.artifact_id)),
        ...(sharedList ?? []).map((d) => toAlias(d.artifact_id)),
      ];
      if (aliases.length === 0) {
        setRecentRuns([]);
        return;
      }
      try {
        const svc = await resolvePinnedTrainingService(server);
        const all: Record<string, TrainingSessionDoc> = await svc.list_training_sessions({
          _rkwargs: true,
        });
        if (active) {
          setRecentRuns(recentRunsForMyDatasets(all, aliases));
          setRunsError(null);
        }
      } catch (err) {
        console.error('[TrainingLanding] list_training_sessions failed', err);
        if (active) setRunsError('Could not reach the training service, so recent runs are not shown.');
      }
    })();

    return () => {
      active = false;
    };
  }, [server, artifactManager, user]);

  // Your own first, then the shared ones, one row per dataset. A dataset you
  // own and have also been granted a broker role on appears in both listings.
  const datasets: TrainableDataset[] = (() => {
    const out = [...own];
    const seen = new Set(out.map((d) => d.alias));
    for (const d of shared ?? []) {
      if (seen.has(d.alias)) continue;
      seen.add(d.alias);
      out.push(d);
    }
    return out;
  })();

  // Still reading, by source: the own column until its scan reaches 0, the
  // shared column until the broker answers or fails.
  const stillReading = (ownPending === null || ownPending > 0) && !ownError;
  const sharedPending = shared === null && !sharedError;
  const loadingDatasets = stillReading || sharedPending;
  // Both sources have to have had their say before the page may claim there is
  // nothing to train on.
  const datasetReadFailed = ownError || sharedError;

  return (
    <div className="min-h-screen bg-gradient-to-br from-gray-50 via-purple-50/30 to-blue-50/30">
      <div className="max-w-[1100px] mx-auto px-6 py-10">
        <div className="flex items-center gap-2">
          <h1 className="text-2xl font-bold text-gray-900">{TRAINING_PAGE}</h1>
          <InfoButton label="training">{TRAINING_METHOD_INFO}</InfoButton>
        </div>
        <p className="mt-2 max-w-2xl text-sm text-gray-600">
          Pick a dataset you have annotated.
        </p>

        {!server ? (
          <p className="mt-6 text-sm text-gray-600">
            {isConnecting
              ? 'Reconnecting to the server...'
              : isLoggedIn
              ? 'Connecting to the server...'
              : 'Sign in to see your annotated datasets and your training runs.'}
          </p>
        ) : (
          <>
            <section className="mt-6">
              <h2 className="text-sm font-semibold text-gray-700">Your annotated datasets</h2>
              {datasets.length === 0 && loadingDatasets ? (
                <p className="mt-2 text-sm text-gray-500">Looking for your datasets...</p>
              ) : datasets.length === 0 && datasetReadFailed ? (
                // Not "you have none": one of the two sources did not answer,
                // so the page cannot say what the reader has.
                <p className="mt-2 text-sm text-amber-700">{ownError || sharedError}</p>
              ) : datasets.length === 0 ? (
                <div className="mt-2">
                  <p className="text-sm text-gray-600">
                    None of your datasets has an annotation label yet, so there is nothing to train
                    on.
                  </p>
                  <Link
                    to="/colab"
                    className="mt-3 inline-block px-4 py-2 rounded-xl bg-purple-600 text-white text-sm font-medium shadow-sm hover:bg-purple-700 transition-colors active:scale-[0.98]"
                  >
                    Go to your datasets
                  </Link>
                </div>
              ) : (
                <ul className="mt-2 space-y-2">
                  {datasets.map((dataset) => {
                    const alias = dataset.alias;
                    return (
                      <li
                        key={dataset.artifactId}
                        className="bg-white rounded-xl border border-gray-200 px-4 py-3 flex flex-wrap items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-gray-900 truncate">
                            {dataset.name || alias}
                          </p>
                          <p className="text-xs text-gray-500 truncate">
                            {dataset.labels.join(', ')}
                          </p>
                        </div>
                        {/* ONE action per row, per the review. Watching runs is
                            reached from the page this opens, not from a second
                            button competing with it here. */}
                        <Link
                          to={`/training/${alias}/finetune`}
                          className="shrink-0 px-3.5 py-2 rounded-lg bg-purple-600 text-white text-xs font-medium shadow-sm hover:bg-purple-700 transition-colors active:scale-[0.97]"
                        >
                          {TRAINING_PAGE}
                        </Link>
                      </li>
                    );
                  })}
                </ul>
              )}
              {/* Said BESIDE the rows, not instead of them. A list that is
                  still growing and a list that is all there look the same, and
                  a reader who cannot find a dataset deserves to know which one
                  they are looking at. */}
              {datasets.length > 0 && loadingDatasets ? (
                <p className="mt-2 text-xs text-gray-500">Still looking for more of your datasets.</p>
              ) : null}
              {datasets.length > 0 && datasetReadFailed ? (
                <p className="mt-2 text-xs text-amber-700">{ownError || sharedError}</p>
              ) : null}
            </section>

            <section className="mt-8">
              <h2 className="text-sm font-semibold text-gray-700">Your recent runs</h2>
              {runsError ? (
                <p className="mt-2 text-sm text-amber-700">{runsError}</p>
              ) : recentRuns === null ? (
                <p className="mt-2 text-sm text-gray-500">Looking for your runs...</p>
              ) : recentRuns.length === 0 ? (
                <p className="mt-2 text-sm text-gray-600">
                  You have not started a run yet. Pick a dataset above and it opens ready to
                  configure one.
                </p>
              ) : (
                <ul className="mt-2 space-y-2">
                  {recentRuns.map(({ run, alias, annotationLabel }) => (
                    <li
                      key={run.sessionId}
                      className="bg-white rounded-xl border border-gray-200 px-4 py-3 flex flex-wrap items-center justify-between gap-3"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-gray-900 truncate">
                          {annotationLabel || alias}
                          {run.modelType ? (
                            <span className="ml-1.5 font-normal text-gray-500">{run.modelType}</span>
                          ) : null}
                        </p>
                        <p className="text-xs text-gray-500 truncate">
                          {phaseLabelOf(run.status)}
                          {run.createdAt
                            ? `, started ${new Date(run.createdAt * 1000).toLocaleString()}`
                            : ''}
                        </p>
                      </div>
                      <Link
                        to={`/training/${alias}/runs`}
                        className="shrink-0 px-3.5 py-2 rounded-lg bg-white border border-gray-200 text-xs font-medium text-gray-700 hover:border-purple-300 hover:bg-purple-50 transition-colors active:scale-[0.97]"
                      >
                        {RUNS_PAGE}
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </div>
    </div>
  );
};

export default TrainingLanding;
