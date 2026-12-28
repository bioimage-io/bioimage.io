import { useEffect, useMemo, useState } from 'react';
import { resolvePinnedTrainingService, subscribeTrainingTarget } from '../../utils/trainingServicePin';
import { TRAINING_CALL_TIMEOUT_MS } from '../../utils/callBound';
import { TrainingCapabilities } from '../../utils/trainingCapabilities';
import { buildTrainingModelOptions, supportsInitCheckpoint } from '../../utils/trainingModels';
import { ExportedCheckpoint, listExportedCheckpoints } from '../../utils/finetuneCheckpoints';
import { isListedBackend, isModelOffered } from './trainingAllowList';
import type { ResumableSession } from './RunStartPicker';

interface Options {
  /** False reads nothing. */
  enabled: boolean;
  server: any;
  user: any;
  artifactManager: any;
  capabilities: TrainingCapabilities | null;
  /** What the page's address names. Offered even when a list does not have it, as the trainer decides. */
  linkedRun: ResumableSession | null;
  linkedExport: ExportedCheckpoint | null;
}

/** Everything a new run can continue from, besides a base model. */
export function useRunSources({
  enabled,
  server,
  user,
  artifactManager,
  capabilities,
  linkedRun,
  linkedExport,
}: Options) {
  const [finished, setFinished] = useState<ResumableSession[]>([]);
  const [runsLoading, setRunsLoading] = useState(false);
  // The list was asked for and has not been read. Not the same as an empty list.
  const [runsUnread, setRunsUnread] = useState(false);
  const [listedExports, setListedExports] = useState<ExportedCheckpoint[]>([]);
  const [exportsLoading, setExportsLoading] = useState(false);
  // Another site holds other runs.
  const [target, setTarget] = useState(0);
  useEffect(() => subscribeTrainingTarget(() => setTarget((n) => n + 1)), []);

  // Only the pinned replica's own finished sessions qualify: `resume_session_id`
  // resolves against that worker's local disk, so a run from another replica is
  // not reachable no matter what its id says. "Base model" stays available when
  // the list cannot be read, and `runsUnread` lets the picker say so.
  useEffect(() => {
    setRunsUnread(false);
    if (!enabled || !server) {
      setFinished([]);
      setRunsLoading(false);
      return undefined;
    }
    let active = true;
    setRunsLoading(true);
    const unread = (why: unknown) => {
      if (!active) return;
      console.warn('[useRunSources] Could not list resumable checkpoints:', why);
      setFinished([]);
      setRunsUnread(true);
      setRunsLoading(false);
    };
    // The bound only stops the waiting. A later answer is still taken: nothing
    // newer can be overwritten by it, and there is no second read.
    const timer = window.setTimeout(() => unread('no answer in time'), TRAINING_CALL_TIMEOUT_MS);
    (async () => {
      const svc = await resolvePinnedTrainingService(server);
      return svc.list_training_sessions({ _rkwargs: true });
    })().then(
      (all: any) => {
        window.clearTimeout(timer);
        if (!active) return;
        setFinished(
          Object.values(all || {})
            .filter((s: any) => s?.checkpoint_available && s?.status === 'COMPLETED' && isListedBackend(s?.backend))
            .sort((a: any, b: any) => (b?.end_time ?? 0) - (a?.end_time ?? 0)) as ResumableSession[],
        );
        setRunsUnread(false);
        setRunsLoading(false);
      },
      (err) => {
        window.clearTimeout(timer);
        unread(err);
      },
    );
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [enabled, server, target]);

  // The durable counterpart: models the user exported to bioimage.io that carry
  // resumable weights. Only asked for once the trainer is known to accept
  // `init_checkpoint`, since the listing walks the whole collection's staged
  // children and there is no point paying for that when it cannot be used.
  useEffect(() => {
    if (!enabled || !artifactManager || !user || !supportsInitCheckpoint(capabilities)) {
      setListedExports([]);
      return undefined;
    }
    let active = true;
    setExportsLoading(true);
    (async () => {
      try {
        const found = await listExportedCheckpoints(artifactManager, user);
        // Only those whose trainer this page offers and this service has.
        const models = buildTrainingModelOptions(capabilities);
        if (active) setListedExports(found.filter((c) => isModelOffered(models, c.modelType)));
      } catch (err) {
        if (!active) return;
        console.warn('[useRunSources] Could not list exported checkpoints:', err);
        setListedExports([]);
      } finally {
        if (active) setExportsLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [enabled, artifactManager, user, capabilities]);

  // Only runs of a model this service still trains. Any other would be refused
  // at the start, and shown here under another trainer's name.
  const runs = useMemo(() => {
    const models = capabilities ? buildTrainingModelOptions(capabilities) : null;
    const offered = models
      ? finished.filter((s) => !s.model_type || isModelOffered(models, s.model_type))
      : finished;
    return linkedRun && !offered.some((s) => s.session_id === linkedRun.session_id)
      ? [...offered, linkedRun]
      : offered;
  }, [finished, capabilities, linkedRun]);
  const exports = useMemo(
    () =>
      linkedExport && !listedExports.some((c) => c.artifactId === linkedExport.artifactId)
        ? [...listedExports, linkedExport]
        : listedExports,
    [listedExports, linkedExport],
  );

  return { runs, runsLoading, runsUnread, exports, exportsLoading };
}
