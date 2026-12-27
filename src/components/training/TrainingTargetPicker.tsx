import React, { useEffect, useState } from 'react';
import InfoButton from './InfoButton';
import TrainingServicePicker from './TrainingServicePicker';
import { TrainerOption } from './trainingAllowList';
import { activeTrainingWorker, TrainingWorker } from '../../hooks/useTrainingWorkers';
import {
  getTrainingServiceOverride,
  getTrainingSitePreference,
  setTrainingSitePreference,
  subscribeTrainingTarget,
} from '../../utils/trainingServicePin';
import { resetTrainingCapabilitiesCache } from '../../utils/trainingCapabilities';

/**
 * WHAT trains, and WHERE, picked by name.
 *
 * This replaces a single free-text field holding a Hypha service id. A
 * click-through put it plainly: choosing where a run happens was a control for
 * whoever deployed the service, not for the person with the annotations. The
 * two questions a reader can actually answer are which method to train with and
 * which site to run it on, so those are the two controls.
 *
 * The raw service id has not been removed, it has been demoted. It is the only
 * way to reach a development deployment or one specific replica, which is a
 * real need, so it lives under "Advanced" where the person who needs it will
 * look and nobody else has to step over it.
 *
 * WHAT THIS COMPONENT DOES NOT DECIDE. Which workers exist is discovered
 * (`useTrainingWorkers`), which sites may receive a run is policy
 * (`trainingAllowList`), and which base models fit the GPU is the trainer's own
 * verdict (`trainingCapabilities`). This renders those three answers.
 */

export interface TrainingTargetPickerProps {
  trainers: TrainerOption[];
  selectedTrainerId: string | null;
  onSelectTrainer: (id: string) => void;
  trainersLoading: boolean;
  /** The service does report trainers, but none that this page can name. */
  unknownTrainersOnly?: boolean;
  workers: TrainingWorker[];
  workersLoading: boolean;
  workersError: string | null;
  /** Some worker could not be read, so a site may be missing from `workers`. */
  workersIncomplete?: boolean;
  /** Called after the site changes, so the caller can re-read capabilities. */
  onTargetChange?: () => void;
  className?: string;
}

const TrainingTargetPicker: React.FC<TrainingTargetPickerProps> = ({
  trainers,
  selectedTrainerId,
  onSelectTrainer,
  trainersLoading,
  unknownTrainersOnly = false,
  workers,
  workersLoading,
  workersError,
  workersIncomplete = false,
  onTargetChange,
  className,
}) => {
  const [advancedOpen, setAdvancedOpen] = useState(false);
  // SUBSCRIBED, not read once per render. The Advanced field below writes the
  // same value, so without this the chips above it would keep showing the
  // previous site after a change made two controls down. The store notifies
  // every mounted reader, which is why both of them agree.
  const [target, setTarget] = useState<{ override: string | null; site: string | null }>(() => ({
    override: getTrainingServiceOverride(),
    site: getTrainingSitePreference(),
  }));
  useEffect(
    () =>
      subscribeTrainingTarget(() =>
        setTarget({
          override: getTrainingServiceOverride(),
          site: getTrainingSitePreference(),
        }),
      ),
    [],
  );

  // WHICH WORKER WILL RUN IT, stated rather than implied, and resolved by the
  // same function the "Starting on <site>" message uses so the two cannot
  // disagree. See `activeTrainingWorker` for what null means.
  const activeWorker = activeTrainingWorker(workers, target.override, target.site);
  const overrideIsUnlisted = !!target.override && !activeWorker;

  const selectWorker = (worker: TrainingWorker) => {
    // THE SITE, NOT THE REPLICA. A review found the first version of this
    // writing `worker.serviceId` into the developer override, which is a
    // Kubernetes pod name with no expiry: one ordinary click pinned one pod
    // for good, and after a restart the chips told the user they were on a
    // custom service while the start call threw on a dead id. The preference
    // holds `worker.site.id` and the replica is looked up fresh at call time.
    setTrainingSitePreference(worker.site.id);
    // Capabilities describe the GPU of whichever replica answered, so they are
    // wrong the moment the site changes. Same reasoning as the Advanced field's.
    resetTrainingCapabilitiesCache();
    onTargetChange?.();
  };

  return (
    <div className={className}>
      <div className="mb-3">
        <div className="mb-1.5 flex items-center gap-1.5">
          <label className="block text-xs font-medium text-gray-500">Trainer</label>
          <InfoButton label="the trainer">
            Each trainer fine-tunes a different family of models, and the base models below are the
            ones it offers.
            {trainers.map((t) => (
              <span key={t.id} className="mt-1.5 block">
                <span className="font-medium text-gray-700">{t.name}.</span> {t.about}
              </span>
            ))}
          </InfoButton>
        </div>
        {trainersLoading && trainers.length === 0 ? (
          <p className="text-[0.65rem] text-gray-400">Asking the trainer what it can train...</p>
        ) : trainers.length === 0 ? (
          <p className="text-[0.65rem] text-amber-700">
            {unknownTrainersOnly
              ? 'This service has no trainer that this page can start. Pick another service under Advanced.'
              : 'The trainer did not report any training method, so there is nothing to pick.'}
          </p>
        ) : (
          <div className="flex gap-2">
            {trainers.map((trainer) => {
              const active = trainer.id === selectedTrainerId;
              return (
                <button
                  key={trainer.id}
                  type="button"
                  onClick={() => onSelectTrainer(trainer.id)}
                  className={`flex-1 px-3 py-2 rounded-lg text-xs font-medium border transition-[background-color,border-color,color,transform] duration-150 ease-out active:scale-[0.97] ${
                    active
                      ? 'bg-purple-50 border-purple-300 text-purple-700'
                      : 'bg-white border-gray-200 text-gray-600 hover:border-purple-200'
                  }`}
                >
                  {trainer.name}
                </button>
              );
            })}
          </div>
        )}
      </div>

      <div className="mb-2">
        <div className="mb-1.5 flex items-center gap-1.5">
          <label className="block text-xs font-medium text-gray-500">Run it on</label>
          <InfoButton label="the training site">
            These are the computing sites that accept training runs. A run and everything it
            produces stay on the site you pick, because the checkpoint is written to that machine's
            own disk.
            {workers.map((w) => (
              <span key={w.serviceId} className="mt-1.5 block">
                <span className="font-medium text-gray-700">{w.site.name}.</span> {w.site.about}
              </span>
            ))}
          </InfoButton>
        </div>
        {workersLoading ? (
          <p className="text-[0.65rem] text-gray-400">Looking for sites that accept training...</p>
        ) : workersError ? (
          <p className="text-[0.65rem] text-amber-700">
            Could not read which sites accept training runs, so the run goes to whichever one
            answers. {workersError}
          </p>
        ) : workers.length === 0 ? (
          <p className="text-[0.65rem] text-amber-700">
            No site is accepting training runs at the moment. A run started now would be refused.
          </p>
        ) : (
          <>
            <div className="flex gap-2">
              {workers.map((worker) => {
                const active = activeWorker?.serviceId === worker.serviceId;
                return (
                  <button
                    key={worker.serviceId}
                    type="button"
                    onClick={() => selectWorker(worker)}
                    className={`flex-1 px-3 py-2 rounded-lg text-xs font-medium border transition-[background-color,border-color,color,transform] duration-150 ease-out active:scale-[0.97] ${
                      active
                        ? 'bg-purple-50 border-purple-300 text-purple-700'
                        : 'bg-white border-gray-200 text-gray-600 hover:border-purple-200'
                    }`}
                  >
                    {worker.site.name}
                  </button>
                );
              })}
            </div>
            {workersIncomplete && (
              <p className="mt-1 text-[0.65rem] text-amber-700" data-testid="sites-incomplete">
                Not every site could be checked, so one may be missing here. Reload the page to check again.
              </p>
            )}
            {!activeWorker && workers.length > 1 && (
              <p className="mt-1 text-[0.65rem] text-gray-400">
                Pick one, or the run goes to whichever site is free.
              </p>
            )}
          </>
        )}
        {overrideIsUnlisted && (
          <p className="mt-1 text-[0.65rem] text-amber-600">
            Running on a service set under Advanced, not on one of the sites above.
          </p>
        )}
      </div>

      {/* THE RAW SERVICE ID, demoted rather than deleted. */}
      <div>
        <button
          type="button"
          data-part="advanced"
          onClick={() => setAdvancedOpen((v) => !v)}
          aria-expanded={advancedOpen}
          className="flex items-center gap-1 text-[0.65rem] font-medium text-gray-500 hover:text-gray-700 transition-colors duration-150"
        >
          <svg
            className={`w-2.5 h-2.5 transition-transform duration-150 ease-out ${
              advancedOpen ? 'rotate-90' : ''
            }`}
            viewBox="0 0 12 12"
            fill="none"
            aria-hidden="true"
          >
            <path
              d="M4 2.5 L8 6 L4 9.5"
              stroke="currentColor"
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          Advanced
          {target.override && <span className="font-normal text-amber-600">(custom service)</span>}
        </button>
        {advancedOpen && (
          <div className="mt-2">
            <TrainingServicePicker />
          </div>
        )}
      </div>
    </div>
  );
};

export default TrainingTargetPicker;
