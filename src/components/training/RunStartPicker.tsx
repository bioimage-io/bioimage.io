import React from 'react';
import InfoButton from './InfoButton';
import TrainingTargetPicker from './TrainingTargetPicker';
import { trainerForBackend, trainersFor } from './trainingAllowList';
import { useTrainingWorkers } from '../../hooks/useTrainingWorkers';
import {
  buildTrainingModelOptions,
  trainingGroupsOf,
  trainingGroupLabel,
  backendOfModel,
  TrainingModelOption,
} from '../../utils/trainingModels';
import {
  TrainingCapabilities,
  describeTrainingGpu,
  findModelCapability,
  isModelTrainable,
} from '../../utils/trainingCapabilities';
import { ExportedCheckpoint } from '../../utils/finetuneCheckpoints';

export interface RunStartPickerProps {
  /** The dataset's own name in run tags, so a run of another dataset can be told apart. */
  alias: string;
  modelType: string;
  onModelTypeChange: (value: string) => void;
  // Live per-model "can this trainer fit it?" verdict from the pinned
  // model-finetune replica. `null` means no verdict yet (still loading, or the
  // call failed), in which case every base model stays selectable and the
  // backend rejects an unfit one with a readable error.
  trainingCapabilities: TrainingCapabilities | null;
  trainingCapabilitiesLoading: boolean;
  // Which of the three starting points the run uses. See CheckpointSource.
  checkpointSource: CheckpointSource;
  onCheckpointSourceChange: (value: CheckpointSource) => void;
  // Finished runs on the pinned replica whose checkpoint can be trained on
  // further. `resume_session_id` resolves against that replica's local disk,
  // so this list is by definition replica-scoped.
  resumableSessions: ResumableSession[];
  resumableSessionsLoading: boolean;
  /** The list could not be read, so an empty one says nothing about the runs there are. */
  resumableSessionsUnread: boolean;
  resumeSessionId: string | null;
  onResumeSessionIdChange: (value: string | null) => void;
  // Models the user already exported to bioimage.io that carry resumable
  // weights. Unlike the sessions above these outlive the worker that trained
  // them, because the trainer downloads them by URL.
  exportedCheckpoints: ExportedCheckpoint[];
  exportedCheckpointsLoading: boolean;
  exportedCheckpointId: string | null;
  onExportedCheckpointIdChange: (value: string | null) => void;
  // False on a model-finetune replica older than 0.15.0, which has no
  // `init_checkpoint` parameter. The exported-model source is then hidden
  // rather than shown as a control that would fail on use.
  initCheckpointSupported: boolean;
}

/**
 * Where the run's initial weights come from.
 *
 * 'base'     the foundation model's published weights, nothing to look up.
 * 'session'  a finished run's checkpoint on the trainer's own disk, passed as
 *            `resume_session_id`. Replica-local, so it disappears when the pod
 *            restarts or the tab pins a different worker.
 * 'exported' a model the user pushed to bioimage.io, passed as
 *            `init_checkpoint` (a signed download URL). Durable and reachable
 *            from any worker.
 */
export type CheckpointSource = 'base' | 'session' | 'exported';

/** One prior run offered as a starting checkpoint. */
export interface ResumableSession {
  session_id: string;
  model_type?: string;
  label?: string;
  end_time?: number;
  created_at?: number;
}

// Session ids are `YYYY-MM-DD-HHMMSS-xxxxxxxx`, so the distinguishing part is
// the trailing segment, not the front. Slicing off the head yields the date
// prefix, which every run of the same day shares.
const shortSessionId = (sessionId: string): string => {
  const tail = sessionId.split('-').pop();
  return tail && tail.length >= 4 ? tail : sessionId;
};

/**
 * One line for the "Previous run" picker. The list is every finished run on
 * this trainer, not just this dataset's, because continuing from a run trained
 * elsewhere is legitimate. That makes the origin the thing worth showing: a run
 * from this dataset shows only its annotation label, a foreign one shows the
 * whole `<dataset>/<label>` tag so it cannot be mistaken for a local one.
 */
export const describeResumableSession = (s: ResumableSession, alias: string): string => {
  const parts = [s.model_type ?? 'model'];
  const tag = s.label ?? '';
  const local = alias && tag.startsWith(`${alias}/`);
  const origin = local ? tag.slice(alias.length + 1) : tag;
  if (origin) parts.push(origin);
  if (s.end_time) parts.push(new Date(s.end_time * 1000).toLocaleDateString());
  parts.push(shortSessionId(s.session_id));
  return parts.join(' · ');
};

/**
 * What a run trains: the trainer and the site, then the weights to start from.
 *
 * It stood in the split builder on the dataset page. The dataset page makes
 * the split and nothing else, so all of this is on the Train page now.
 */
const RunStartPicker: React.FC<RunStartPickerProps> = ({
  alias,
  modelType,
  onModelTypeChange,
  trainingCapabilities,
  trainingCapabilitiesLoading,
  checkpointSource,
  onCheckpointSourceChange,
  resumableSessions,
  resumableSessionsLoading,
  resumableSessionsUnread,
  resumeSessionId,
  onResumeSessionIdChange,
  exportedCheckpoints,
  exportedCheckpointsLoading,
  exportedCheckpointId,
  onExportedCheckpointIdChange,
  initCheckpointSupported,
}) => {
  // Continuing from a checkpoint locks the architecture: start_training
  // rejects weights whose model_type differs from the one they were trained
  // with, so the architecture follows the chosen checkpoint rather than
  // letting the two drift apart.
  const resumeSession =
    checkpointSource === 'session' && resumeSessionId
      ? resumableSessions.find((s) => s.session_id === resumeSessionId) ?? null
      : null;
  const exportedCheckpoint =
    checkpointSource === 'exported' && exportedCheckpointId
      ? exportedCheckpoints.find((c) => c.artifactId === exportedCheckpointId) ?? null
      : null;
  const effectiveModelType =
    resumeSession?.model_type ?? exportedCheckpoint?.modelType ?? modelType;

  // The two checkpoint sources need a selection, the base model does not.
  const checkpointChosen =
    checkpointSource === 'base' ||
    (checkpointSource === 'session' ? !!resumeSession : !!exportedCheckpoint);

  // Only a list that was read can say that there is no run.
  const noRunReason = resumableSessionsUnread
    ? 'Earlier runs could not be read from the training service.'
    : resumableSessionsLoading
    ? 'Looking for checkpoints to continue from...'
    : 'No finished run on this trainer has a checkpoint to continue from yet.';

  // A source with nothing to offer stays visible but disabled, carrying the
  // reason. Hiding it would leave the user wondering whether continuing from
  // their own weights is possible at all.
  const sourceButtons: Array<{
    key: CheckpointSource;
    label: string;
    disabled?: boolean;
    title?: string;
  }> = [
    { key: 'base', label: 'Base model' },
    {
      key: 'session',
      label: 'Previous run',
      disabled: resumableSessions.length === 0,
      title: resumableSessions.length === 0 ? noRunReason : undefined,
    },
  ];
  // Older trainers have no init_checkpoint parameter, so there is nothing to
  // offer and the source is left out entirely rather than shown as disabled.
  if (initCheckpointSupported) {
    sourceButtons.push({
      key: 'exported',
      label: 'Exported model',
      disabled: exportedCheckpoints.length === 0,
      title:
        exportedCheckpoints.length === 0
          ? 'None of your exported models carry weights that training can continue from.'
          : undefined,
    });
  }

  // Every base model the trainer reports, across both backends (micro-sam and
  // Cellpose). Falls back to the static catalogue while capabilities load.
  const allModelOptions = buildTrainingModelOptions(trainingCapabilities);

  // WHICH TRAINER, by name, from the allow-list narrowed to what the service
  // actually reports. No new lifted state: the trainer IS the chosen model's
  // backend, so the two cannot disagree, and picking a trainer picks its first
  // base model. A second piece of state here would be a second answer to one
  // question, which is the defect this whole pass is about.
  const trainers = trainersFor(allModelOptions.map((o) => o.backend));
  const selectedBackend = backendOfModel(allModelOptions, effectiveModelType);
  const selectedTrainer = trainerForBackend(trainers, selectedBackend) ?? trainers[0] ?? null;
  // The preset model may belong to a trainer this service does not have.
  const baseModelMissing =
    checkpointSource === 'base' &&
    !!selectedTrainer &&
    !allModelOptions.some((o) => o.modelType === modelType && selectedTrainer.backends.includes(o.backend));
  const workerState = useTrainingWorkers();

  const handleSelectTrainer = (id: string) => {
    const trainer = trainers.find((t) => t.id === id);
    if (!trainer) return;
    const inTrainer = allModelOptions.filter((o) => trainer.backends.includes(o.backend));
    // The first one the GPU can actually fit, falling back to the first at all
    // so a trainer whose every model is too big still selects and shows why,
    // rather than appearing not to respond to the click.
    const next =
      inTrainer.find((o) => isModelTrainable(trainingCapabilities, o.modelType)) ?? inTrainer[0];
    if (next) onModelTypeChange(next.modelType);
  };

  // The base models of the chosen trainer only. Showing both families at once
  // is what made the picker read as a list of unrelated architectures.
  const modelOptions = selectedTrainer
    ? allModelOptions.filter((o) => selectedTrainer.backends.includes(o.backend))
    : [];
  const modelGroups = trainingGroupsOf(modelOptions);

  // Only explain the greying when there is something greyed out. With no
  // capabilities yet (loading, or the call failed) nothing is disabled, so
  // this is false and the note stays hidden.
  const hasUnfitModel = modelOptions.some(
    (o) => !isModelTrainable(trainingCapabilities, o.modelType),
  );
  // Name the card belonging to the SELECTED model's backend. The two runtimes
  // can sit on different hardware, so quoting one backend's GPU next to the
  // other backend's greyed-out entry would misattribute the shortfall.
  // `selectedBackend` is resolved above, against the UNFILTERED catalogue,
  // because the filter below is derived FROM it.
  const trainerGpuLabel = selectedBackend
    ? describeTrainingGpu(trainingCapabilities, selectedBackend)
    : null;

  return (
    <div>
      {/* WHAT TRAINS AND WHERE, first, because the base models below are the
          chosen trainer's and the verdicts on them are the chosen site's
          GPU's. The free-text service id this replaced is under its
          "Advanced" fold. */}
      <TrainingTargetPicker
        className="mb-3"
        trainers={trainers}
        selectedTrainerId={selectedTrainer?.id ?? null}
        onSelectTrainer={handleSelectTrainer}
        trainersLoading={trainingCapabilitiesLoading}
        unknownTrainersOnly={trainers.length === 0 && allModelOptions.length > 0}
        workers={workerState.workers}
        workersLoading={workerState.loading}
        workersError={workerState.error}
        workersIncomplete={workerState.incomplete}
      />

      <div className="mb-1.5 flex items-center gap-1.5">
        <label className="block text-xs font-medium text-gray-500">Start from</label>
        <InfoButton label="the starting weights">
          <span className="block">
            <span className="font-medium text-gray-700">Base model.</span> The published weights of
            a model that already works, which is the normal choice.
          </span>
          <span className="mt-1.5 block">
            <span className="font-medium text-gray-700">Previous run.</span> Carry on from where an
            earlier run of yours stopped. Its checkpoint lives on the site that produced it.
          </span>
          <span className="mt-1.5 block">
            <span className="font-medium text-gray-700">Exported model.</span> One of your own
            models on bioimage.io. Any site can download it, so this one outlives the worker.
          </span>
        </InfoButton>
      </div>
      <div className="mb-3 flex gap-2">
        {sourceButtons.map((source) => {
          const active = checkpointSource === source.key;
          return (
            <button
              key={source.key}
              onClick={() => onCheckpointSourceChange(source.key)}
              disabled={source.disabled}
              title={source.title}
              className={`flex-1 px-3 py-2 rounded-lg text-xs font-medium border transition-[background-color,border-color,color,transform] duration-150 ease-out ${
                source.disabled
                  ? 'bg-gray-50 border-gray-200 text-gray-400 cursor-not-allowed'
                  : active
                  ? 'bg-purple-50 border-purple-300 text-purple-700 active:scale-[0.97]'
                  : 'bg-white border-gray-200 text-gray-600 hover:border-purple-200 active:scale-[0.97]'
              }`}
            >
              {source.label}
            </button>
          );
        })}
      </div>

      {checkpointSource === 'session' ? (
        <div className="mb-3">
          <select
            value={resumeSessionId ?? ''}
            onChange={(e) => onResumeSessionIdChange(e.target.value || null)}
            className="w-full px-2 py-1.5 text-xs border border-gray-300 rounded-lg bg-white"
          >
            {resumableSessions.map((s) => (
              <option key={s.session_id} value={s.session_id}>
                {describeResumableSession(s, alias)}
              </option>
            ))}
          </select>
          <p className="mt-1 text-[0.65rem] text-gray-400">
            Continues training <span className="font-medium">{effectiveModelType}</span> from this run's
            checkpoint, which lives on the worker that produced it.
          </p>
        </div>
      ) : checkpointSource === 'exported' ? (
        <div className="mb-3">
          <select
            value={exportedCheckpointId ?? ''}
            onChange={(e) => onExportedCheckpointIdChange(e.target.value || null)}
            className="w-full px-2 py-1.5 text-xs border border-gray-300 rounded-lg bg-white"
          >
            {exportedCheckpoints.map((c) => (
              <option key={c.artifactId} value={c.artifactId}>
                {c.name} {'\u00b7'} {c.modelType}
              </option>
            ))}
          </select>
          <p className="mt-1 text-[0.65rem] text-gray-400">
            Continues training <span className="font-medium">{effectiveModelType}</span> from the weights
            in this model, which any worker can download.
          </p>
        </div>
      ) : (
        <>
          {selectedTrainer && (
            <label className="block text-xs font-medium text-gray-500 mb-1.5">Base model</label>
          )}
          <div className="mb-3 space-y-2" data-part="base-models">
            {modelGroups.map((group) => {
              const optionsInGroup = modelOptions.filter((o: TrainingModelOption) => o.group === group);
              if (optionsInGroup.length === 0) return null;
              return (
                <div key={group}>
                  <p className="text-[0.65rem] font-medium text-gray-400 mb-1">{trainingGroupLabel(group)}</p>
                  <div className="flex gap-2">
                    {optionsInGroup.map((opt: TrainingModelOption) => {
                      // Every model is listed. The ones this trainer's GPU
                      // cannot fit are rendered disabled with the backend's
                      // own reason attached, rather than omitted, so "we
                      // don't offer it" and "your hardware can't run it"
                      // stop looking identical.
                      const enabled = isModelTrainable(trainingCapabilities, opt.modelType);
                      const reason = findModelCapability(trainingCapabilities, opt.modelType)?.reason;
                      return (
                        <button
                          key={opt.modelType}
                          onClick={() => onModelTypeChange(opt.modelType)}
                          disabled={!enabled}
                          title={enabled ? undefined : reason || 'This model is not trainable on the current GPU'}
                          className={`flex-1 px-3 py-2 rounded-lg text-xs font-medium border transition-[background-color,border-color,color,transform] duration-150 ease-out ${
                            !enabled
                              ? 'bg-gray-50 border-gray-200 text-gray-400 cursor-not-allowed'
                              : modelType === opt.modelType
                              ? 'bg-purple-50 border-purple-300 text-purple-700 active:scale-[0.97]'
                              : 'bg-white border-gray-200 text-gray-600 hover:border-purple-200 active:scale-[0.97]'
                          }`}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
          {trainingCapabilitiesLoading ? (
            <p className="text-[0.65rem] text-gray-400 -mt-2 mb-3">
              Checking which models this trainer's GPU can fit...
            </p>
          ) : (
            hasUnfitModel && (
              <p className="text-[0.65rem] text-gray-400 -mt-2 mb-3">
                Greyed-out models need more memory than {trainerGpuLabel ?? 'the training GPU'} has.
                Hover one to see how much.
              </p>
            )
          )}
        </>
      )}

      {resumableSessionsUnread && (
        <p className="mb-3 text-[0.65rem] text-amber-700" data-testid="earlier-runs-unread">
          Earlier runs could not be read from the training service. Reload the page to try again.
        </p>
      )}
      {(resumableSessionsLoading || exportedCheckpointsLoading) &&
        resumableSessions.length === 0 &&
        exportedCheckpoints.length === 0 && (
          <p className="mb-3 text-[0.65rem] text-gray-400">Looking for checkpoints to continue from...</p>
        )}
    </div>
  );
};

export default RunStartPicker;
