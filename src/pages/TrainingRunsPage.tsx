import React, { useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import TrainingRunsPanel from '../components/training/TrainingRunsPanel';
import KeepSession from '../components/KeepSession';
import NextStepButton from '../components/colab/NextStepButton';
import { NEXT_STEP_LABEL } from '../components/colab/datasetNextStep';
import TrainingBreadcrumb from '../components/training/TrainingBreadcrumb';
import InfoButton from '../components/training/InfoButton';
import { useDatasetName } from '../components/training/useDatasetName';
import { TRAINING_PAGE, RUNS_PAGE } from '../components/training/trainingVocabulary';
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

  const navigate = useNavigate();
  const [runCount, setRunCount] = useState<number | null>(null);

  // Set only by the configuration page's successful start, and only for that
  // one navigation. Read defensively: router state is whatever the previous
  // page put there, and a hand-typed URL puts nothing.
  const navState = (useLocation().state ?? {}) as {
    startedSessionId?: string | null;
    startedOn?: string | null;
  };
  const startedSessionId = navState.startedSessionId ?? null;
  const startedOn = navState.startedOn ?? null;

  // The dataset's NAME for the trail and the subtitle. Best effort: the alias
  // stands in when it cannot be read, so nothing here depends on it.
  const datasetName = useDatasetName(artifactManager, alias);

  return (
    <div className="min-h-screen bg-gradient-to-br from-gray-50 via-purple-50/30 to-blue-50/30">
      {/* A package takes minutes to build, and this page cannot find an export
          again, so a broken connection must not take the page away. */}
      <KeepSession />
      <div className="max-w-[1100px] mx-auto px-6 py-8">
        <TrainingBreadcrumb alias={alias} datasetName={datasetName} here={RUNS_PAGE} step="evaluate" server={server}
          // The last step. Only without a run is there somewhere to go first.
          next={runCount === 0 && <NextStepButton label={NEXT_STEP_LABEL.train} onClick={() => navigate(`/training/${alias}/finetune`)} testId="runs-next" />}
        />

        {/* WHAT JUST HAPPENED, said once. Arriving here used to be silent: the
            configuration page navigated after a successful start and the reader
            was simply somewhere else, with a list to read and no statement that
            their run existed. The session id travels in router state, not the
            URL, so a reload does not repeat the announcement. */}
        {startedSessionId && (
          <div
            className="mb-4 px-4 py-3 rounded-xl bg-emerald-50 border border-emerald-200 text-sm text-emerald-800 animate-fadeIn"
            role="status"
            data-testid="run-started-banner"
          >
            Run started{startedOn ? ` on ${startedOn}` : ''}. It appears in the list below and
            updates on its own.
          </div>
        )}

        <header className="mb-5 flex flex-wrap items-end justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-bold text-gray-900">{RUNS_PAGE}</h1>
              {/* The reassurance that used to sit permanently in the subtitle.
                  True, worth saying, and not worth re-reading on every visit. */}
              <InfoButton label="this list">
                The list is kept by the training service rather than by this page, so reloading here
                does not lose it.
              </InfoButton>
            </div>
            {/* NOT "with its progress and loss". Only some trainers report a
                loss curve, and this page promised one for every run: a reader
                on the default micro-SAM family was told to expect loss by the
                subtitle and then told "no loss values" by the run itself. The
                loss is now promised per run, where it is known, and the
                subtitle claims only what every run has. */}
            <p className="mt-1 text-sm text-gray-600">
              Every run started on {datasetName || 'this dataset'}, and how far each one has got.
            </p>
          </div>
          <Link
            to={`/training/${alias}/finetune`}
            className="px-4 py-2 rounded-xl border border-gray-200 bg-white text-gray-700 text-sm font-medium hover:border-purple-300 hover:bg-purple-50 transition-[transform,background-color,border-color] duration-150 active:scale-[0.98]"
          >
            {TRAINING_PAGE}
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
            onRunCount={setRunCount}
          />
        )}
      </div>
    </div>
  );
};

export default TrainingRunsPage;
