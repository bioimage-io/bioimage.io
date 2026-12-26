import React, { useCallback, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import ExportModelDialog from '../colab/ExportModelDialog';
import HeldOutScore from './HeldOutScore';
import TrainingRuns from './TrainingRuns';
import { resolveExportSplit, ResolvedExportSplit, TrainingSessionStatus } from './Finetune';
import { listSplits, setSplitCheckpoint, SplitSummary } from '../colab/brokerApi';
import { buildAnnotateQuery, toArtifactId } from '../colab/datasetApi';
import { annotationLabelOf, isTerminalOutcome, RunSummary } from '../../utils/trainingRuns';
import { resolvePinnedTrainingService } from '../../utils/trainingServicePin';

/**
 * The runs list, with the per-run actions wired to something.
 *
 * This file exists because of a measured gap rather than for tidiness.
 * `TrainingRuns` takes the actions as a prop so that it imports no dialogs and
 * stays testable without a server, and `TrainingRunsView` gates them on the
 * run having a CHECKPOINT. But the page rendered the list with no `actionsFor`
 * at all, so Use-for-annotation and Export never appeared for any run,
 * finished or not, and the gating the list was built around was tested only in
 * isolation. A review found it by grepping for the one caller.
 *
 * The two actions are the same two the training page offers, deliberately: a
 * user who finds a finished run here should not have to go back to the
 * configuration page to do anything with it.
 */

export interface TrainingRunsPanelProps {
  artifactAlias: string;
  server: any;
  user: any;
  artifactManager: any;
  onRunCount?: (count: number) => void;
}

const TrainingRunsPanel: React.FC<TrainingRunsPanelProps> = ({
  artifactAlias,
  server,
  user,
  artifactManager,
  onRunCount,
}) => {
  const navigate = useNavigate();
  const artifactId = toArtifactId(artifactAlias);
  const [exportTarget, setExportTarget] = useState<{
    session: TrainingSessionStatus;
    annotationLabel: string;
    splitName?: string;
    // Both of these exist only to stamp the finished export back onto the
    // split. `ownsSplitPointer` is the safety gate on that write and
    // `checkpoint` is what it merges into, so dropping either turns the stamp
    // into either a destructive write or a silently skipped one.
    ownsSplitPointer: boolean;
    checkpoint: SplitSummary['checkpoint'];
  } | null>(null);
  const [resolvingSessionId, setResolvingSessionId] = useState<string | null>(null);
  // Stopping a run lives here as well as on the configuration page, because
  // this page is where a user watches one. A page that shows a run in
  // progress and cannot stop it sends them back to the page they came from.
  const [confirmStopId, setConfirmStopId] = useState<string | null>(null);
  const [stoppingSessionId, setStoppingSessionId] = useState<string | null>(null);
  const [stopError, setStopError] = useState<string | null>(null);

  const handleStop = useCallback(
    async (sessionId: string) => {
      setConfirmStopId(null);
      setStoppingSessionId(sessionId);
      setStopError(null);
      try {
        const svc = await resolvePinnedTrainingService(server);
        await svc.stop_training({ session_id: sessionId, _rkwargs: true });
        // The list polls, so the new status arrives on its own. Writing it
        // here as well would put this component's guess beside the service's
        // answer, and they can disagree.
      } catch (err) {
        // SAID, not swallowed. A stop that fails silently leaves a user
        // watching a run they believe they stopped.
        console.error('[TrainingRunsPanel] stop_training failed', err);
        setStopError((err as Error)?.message || 'Could not stop this run.');
      } finally {
        setStoppingSessionId(null);
      }
    },
    [server],
  );

  const openExport = useCallback(
    async (run: RunSummary, annotationLabel: string) => {
      setResolvingSessionId(run.sessionId);
      let resolved: ResolvedExportSplit = null;
      try {
        const splits = await listSplits(server, artifactId, annotationLabel);
        resolved = resolveExportSplit(splits, run.sessionId);
      } catch (err) {
        // Attribution is provenance, not a precondition. A broker hiccup here
        // must not cost the user a finished checkpoint, which is the same
        // reasoning as the training page's own export path.
        console.error('[TrainingRunsPanel] listSplits failed', err);
      } finally {
        setResolvingSessionId(null);
      }
      setExportTarget({
        session: run.doc as unknown as TrainingSessionStatus,
        annotationLabel,
        splitName: resolved?.split.name,
        ownsSplitPointer: !!resolved?.exact,
        checkpoint: resolved?.split.checkpoint ?? null,
      });
    },
    [server, artifactId],
  );

  const actionsFor = useCallback(
    (run: RunSummary): React.ReactNode => {
      // The checkpoint gate lives in the view; these are the extra facts an
      // ACTION needs. Without a label there is nothing to annotate against,
      // and without a model type the annotate page cannot load the right one.
      // The ANNOTATION label, not the run's wire label. `run.label` is
      // `<alias>/<annotation label>`; handing the whole thing to the broker or
      // to the annotate link names a label the dataset does not have.
      const annotationLabel = annotationLabelOf(run, artifactAlias);
      const resolving = resolvingSessionId === run.sessionId;
      // STOP comes first and is gated on nothing else: a run still going can
      // be stopped whether or not this page can work out its label or model
      // type, and those two only matter to the actions that USE a finished
      // checkpoint.
      const stop = !isTerminalOutcome(run.outcome) ? (
        confirmStopId === run.sessionId ? (
          <span className="flex items-center gap-2" data-testid="confirm-stop">
            <span className="text-[11px] text-gray-500 self-center">Stop this run?</span>
            <button
              type="button"
              onClick={() => handleStop(run.sessionId)}
              disabled={stoppingSessionId === run.sessionId}
              className="px-3 py-1.5 bg-red-600 text-white rounded-md text-xs font-medium hover:bg-red-700 transition-colors disabled:opacity-50"
            >
              {stoppingSessionId === run.sessionId ? 'Stopping...' : 'Confirm'}
            </button>
            <button
              type="button"
              onClick={() => setConfirmStopId(null)}
              className="px-3 py-1.5 bg-white border border-gray-200 rounded-md text-xs font-medium text-gray-700 hover:bg-gray-50 transition-colors"
            >
              Keep running
            </button>
          </span>
        ) : (
          <button
            type="button"
            onClick={() => setConfirmStopId(run.sessionId)}
            className="px-3 py-1.5 bg-white border border-gray-200 rounded-md text-xs font-medium text-gray-700 hover:border-red-300 hover:bg-red-50 hover:text-red-700 transition-colors"
          >
            Stop
          </button>
        )
      ) : null;

      // THE CHECKPOINT GATE LIVES HERE NOW. It used to be in the view,
      // around every action, which also hid Stop from a running run. These
      // two actions USE a checkpoint, so they ask for one; Stop does not.
      if (!annotationLabel || !run.modelType || !run.checkpointAvailable) return stop;
      return (
        <>
          {stop}
          <button
            type="button"
            onClick={() =>
              navigate(
                `/colab/annotate?${buildAnnotateQuery(artifactId, annotationLabel, undefined, {
                  sessionId: run.sessionId,
                  modelType: run.modelType as string,
                })}`,
              )
            }
            className="px-3 py-1.5 bg-emerald-600 text-white rounded-md text-xs font-medium hover:bg-emerald-700 transition-colors active:scale-[0.98]"
          >
            Use for annotation
          </button>
          {run.outcome === 'completed' && (
            <>
              <button
                type="button"
                onClick={() => openExport(run, annotationLabel)}
                disabled={resolving}
                className="px-3 py-1.5 bg-white border border-gray-200 rounded-md text-xs font-medium text-gray-700 hover:border-purple-300 hover:bg-purple-50 hover:text-purple-700 transition-colors disabled:opacity-50"
              >
                {resolving ? 'Resolving split...' : 'Export as model'}
              </button>
              {/* Said rather than enforced here, because it CANNOT be enforced
                  here. A review asked for Export to be hidden from someone who
                  will be refused at the click, and the refusal is the training
                  service's: export_model calls require_caller_may_mutate, so
                  only the caller who STARTED the run (or a workspace admin)
                  may export it, and a dataset manager or even its owner is not
                  that by default. The frontend cannot tell whose run it is: the
                  service reads the owner on every listing and publishes it on
                  none, deliberately, so that a listing cannot say who trained
                  what. With no field to gate on, naming the rule is the honest
                  option. See the issue for the measurement. */}
              <span className="text-[11px] text-gray-400 self-center">
                Exporting is for whoever started the run.
              </span>
              <div className="basis-full">
                <HeldOutScore
                  key={run.sessionId}
                  server={server}
                  artifactManager={artifactManager}
                  artifactId={artifactId}
                  annotationLabel={annotationLabel}
                  sessionId={run.sessionId}
                  modelType={run.modelType as string}
                />
              </div>
            </>
          )}
        </>
      );
    },
    [
      navigate, artifactId, artifactAlias, openExport, resolvingSessionId,
      confirmStopId, stoppingSessionId, handleStop, server, artifactManager,
    ],
  );

  return (
    <>
      {stopError && (
        <p
          className="mb-3 px-3 py-2 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700"
          data-testid="stop-error"
        >
          {stopError}
        </p>
      )}
      <TrainingRuns artifactAlias={artifactAlias} server={server} actionsFor={actionsFor} onRunCount={onRunCount} />
      {exportTarget && (
        <ExportModelDialog
          open
          onClose={() => setExportTarget(null)}
          server={server}
          artifactManager={artifactManager}
          user={user}
          datasetArtifactId={artifactId}
          annotationLabel={exportTarget.annotationLabel}
          session={exportTarget.session}
          splitName={exportTarget.splitName}
          onExported={(exportedModelId) => {
            // Record which exported model came from which run. This is the
            // ONLY writer of `exported_model_id` in the frontend; it used to
            // sit on the configuration page's own copy of the runs list, where
            // no click could reach it, so moving the list here without moving
            // this would have dropped the stamp entirely.
            //
            // Only stamp while the split still points at THIS run. Once a
            // newer run owns the pointer, writing here would redirect the
            // configuration page's "start from the previous run" default back
            // onto the older session.
            const target = exportTarget;
            // CLOSE FIRST, AND UNCONDITIONALLY. A review found the two
            // skip-the-stamp cases below returning before the close, so an
            // export that SUCCEEDED but whose stamp did not apply left the
            // dialog sitting open with nothing left to do in it. Closing is
            // about the export, which is already done; the stamp is a
            // separate, optional piece of provenance.
            setExportTarget(null);
            if (!target.splitName || !target.ownsSplitPointer) return;
            // Provenance, not a precondition: the export has already
            // succeeded by this point, so a failed stamp must not read as a
            // failed export. The dialog does not await this, so an error
            // caught anywhere but here becomes an unhandled rejection.
            setSplitCheckpoint(server, artifactId, target.annotationLabel, target.splitName, {
              ...(target.checkpoint || {}),
              session_id: target.session.session_id,
              model_type: target.session.model_type || target.checkpoint?.model_type || '',
              exported_model_id: exportedModelId,
            }).catch((err) => {
              console.error('[TrainingRunsPanel] stamping the export onto the split failed', err);
            });
          }}
        />
      )}
    </>
  );
};

export default TrainingRunsPanel;
