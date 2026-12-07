import React from 'react';
import { Link, useParams } from 'react-router-dom';
import TrainingRunsPanel from '../components/training/TrainingRunsPanel';
import TrainingBreadcrumb from '../components/training/TrainingBreadcrumb';
import { useDatasetName } from '../components/training/useDatasetName';
import { FINETUNE_PAGE, RUNS_PAGE } from '../components/training/trainingVocabulary';
import { useHyphaStore } from '../store/hyphaStore';

/**
 * The training progress and previous-runs page, at `/training/:alias/runs`.
 *
 * Its own route rather than a panel on the training page, because the two
 * answer different questions. Configuring a run is a decision taken once;
 * watching one, and looking at what earlier ones did, is something a user
 * comes back to, and a URL they can return to or share is the whole point of
 * separating them.
 *
 * Deliberately thin: everything it renders comes from `TrainingRuns`.
 */
const TrainingRunsPage: React.FC = () => {
  // The only route to this page is `:alias/runs`, so react-router always
  // supplies the parameter. Its types say Partial whatever the route says,
  // which is why the cast is here and not a guard: review found the guard this
  // replaced could not run, and an unreachable branch that renders an error
  // message is worse than none, because it reads as a case somebody handled.
  const alias = (useParams<{ alias?: string }>() as { alias: string }).alias;
  const { server, user, artifactManager, isConnecting } = useHyphaStore();

  // The dataset's NAME for the trail and the subtitle. Best effort: the alias
  // stands in when it cannot be read, so nothing here depends on it.
  const datasetName = useDatasetName(artifactManager, alias);

  return (
    <div className="min-h-screen bg-gradient-to-br from-gray-50 via-purple-50/30 to-blue-50/30">
      <div className="max-w-[1100px] mx-auto px-6 py-8">
        <TrainingBreadcrumb alias={alias} datasetName={datasetName} here={RUNS_PAGE} />

        <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
          <div>
            <h1 className="text-2xl font-bold text-gray-900">{RUNS_PAGE}</h1>
            <p className="mt-1 text-sm text-gray-600">
              Every run started on {datasetName || 'this dataset'}, with its progress and loss.
              The list is kept by the training service rather than by this page, so reloading
              here does not lose it.
            </p>
          </div>
          <Link
            to={`/training/${alias}/finetune`}
            className="px-4 py-2 rounded-xl bg-purple-600 text-white text-sm font-medium shadow-sm hover:bg-purple-700 transition-colors active:scale-[0.98]"
          >
            {FINETUNE_PAGE}
          </Link>
        </header>

        {!server ? (
          <p className="text-sm text-gray-600">
            {isConnecting
              ? 'Reconnecting to the server...'
              : 'Sign in to see this dataset’s training runs.'}
          </p>
        ) : (
          <TrainingRunsPanel
            artifactAlias={alias}
            server={server}
            user={user}
            artifactManager={artifactManager}
          />
        )}
      </div>
    </div>
  );
};

export default TrainingRunsPage;
