import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { listMyDatasets, SharedDatasetSummary } from '../colab/brokerApi';
import { toAlias } from '../colab/datasetApi';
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
 * Two reads, both best effort, neither blocking the other: the datasets come
 * from the annotation service and the runs from the trainer, and either can be
 * down while the other answers. A section that cannot be read says so instead
 * of rendering as empty, because "you have no runs" and "we could not ask" are
 * not the same sentence.
 */

const TrainingLanding: React.FC = () => {
  const { server, isLoggedIn, isConnecting } = useHyphaStore();

  const [datasets, setDatasets] = useState<SharedDatasetSummary[] | null>(null);
  const [datasetsError, setDatasetsError] = useState<string | null>(null);
  const [recentRuns, setRecentRuns] = useState<RecentRun[] | null>(null);
  const [runsError, setRunsError] = useState<string | null>(null);

  useEffect(() => {
    if (!server) return;
    let active = true;
    (async () => {
      let aliases: string[] = [];
      try {
        const mine = await listMyDatasets(server);
        const withLabels = (mine.shared ?? []).filter((d) => (d.labels ?? []).length > 0);
        aliases = withLabels.map((d) => toAlias(d.artifact_id));
        if (active) {
          setDatasets(withLabels);
          setDatasetsError(null);
        }
      } catch (err) {
        console.error('[TrainingLanding] listMyDatasets failed', err);
        if (active) setDatasetsError((err as Error)?.message || 'Could not read your datasets.');
        // Without the alias list there is nothing to attribute runs to, so the
        // run section cannot be filled either. Said rather than left spinning.
        if (active) setRunsError('Your runs cannot be listed until your datasets can be read.');
        return;
      }
      if (aliases.length === 0) {
        if (active) setRecentRuns([]);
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
  }, [server]);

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
              {datasetsError ? (
                <p className="mt-2 text-sm text-amber-700">{datasetsError}</p>
              ) : datasets === null ? (
                <p className="mt-2 text-sm text-gray-500">Looking for your datasets...</p>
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
                    const alias = toAlias(dataset.artifact_id);
                    return (
                      <li
                        key={dataset.artifact_id}
                        className="bg-white rounded-xl border border-gray-200 px-4 py-3 flex flex-wrap items-center justify-between gap-3"
                      >
                        <div className="min-w-0">
                          <p className="text-sm font-medium text-gray-900 truncate">
                            {dataset.name || alias}
                          </p>
                          <p className="text-xs text-gray-500 truncate">
                            {(dataset.labels ?? []).map((l) => l.name).join(', ')}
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
