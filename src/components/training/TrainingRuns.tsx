import React, { useCallback, useEffect, useRef, useState } from 'react';
import { resolvePinnedTrainingService } from '../../utils/trainingServicePin';
import { createSessionPoller, Poller } from '../../utils/sessionPoller';
import {
  isTerminalOutcome,
  runsForDataset,
  RunSummary,
  TrainingSessionDoc,
} from '../../utils/trainingRuns';
import TrainingRunsView from './TrainingRunsView';

/**
 * The container behind the previous-runs page.
 *
 * It does three things and nothing else: resolve the pinned training service,
 * poll it, and keep the runs of THIS dataset. Everything that decides what a
 * reader sees lives in `TrainingRunsView` and `utils/trainingRuns`, where it
 * can be tested without a server.
 *
 * POLLING IS SHARED, not reimplemented. `createSessionPoller` exists because
 * an inline loop here used to reschedule itself only on the success path, so
 * one throwing call ended polling for good and the page froze on its last
 * value while still looking live. See that module's header for the
 * measurement, and note the consequence kept below: when polling gives up the
 * page SAYS so, because a stale list is indistinguishable from a current one.
 *
 * The list survives a service restart without this page doing anything,
 * because the service persists every run it has been given. Measured: 261
 * sessions going back to August are still listed.
 */

export interface TrainingRunsProps {
  artifactAlias: string;
  server: any;
  /** Serve, Export and Stop, supplied from above so this file imports no dialogs. */
  actionsFor?: (run: RunSummary) => React.ReactNode;
  /** How many runs the dataset has, each time the list was read. */
  onRunCount?: (count: number) => void;
}

const TrainingRuns: React.FC<TrainingRunsProps> = ({ artifactAlias, server, actionsFor, onRunCount }) => {
  const [runs, setRuns] = useState<RunSummary[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  // Set once a poll has SUCCEEDED, so the view can tell an empty list from a
  // list it has never managed to read.
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async (): Promise<RunSummary[]> => {
    const svc = await resolvePinnedTrainingService(server);
    const all: Record<string, TrainingSessionDoc> = await svc.list_training_sessions({
      _rkwargs: true,
    });
    const mine = runsForDataset(all, artifactAlias);
    setRuns(mine);
    // Select the newest run on the first load that returns any, so the page
    // opens on something rather than on an invitation to click. Never
    // overrides a choice already made, because a poll landing mid-read would
    // otherwise move the panel out from under the reader.
    setSelectedId((current) => current ?? mine[0]?.sessionId ?? null);
    return mine;
  }, [server, artifactAlias]);

  // Read through a ref so the poller is built once per (server, dataset)
  // rather than being torn down every time `refresh` gets a new identity.
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const countRef = useRef(onRunCount);
  countRef.current = onRunCount;

  useEffect(() => {
    if (!server) return;
    const poller: Poller = createSessionPoller<RunSummary[]>({
      fetchSessions: () => refreshRef.current(),
      // Keep polling only while something can still change. A page of finished
      // runs that polls for ever costs the service a request every few seconds
      // for a list that cannot move.
      hasRunning: (list) => list.some((run) => !isTerminalOutcome(run.outcome)),
      onResult: (list) => {
        countRef.current?.(list.length);
        setError(null);
        setLoading(false);
        setLoaded(true);
      },
      // Injected rather than captured: that is what lets the poller's own
      // scheduling be tested with a fake clock, and it is the reason this
      // container does not own a loop of its own.
      schedule: (fn, delayMs) => window.setTimeout(fn, delayMs),
      cancel: (handle) => window.clearTimeout(handle),
      onError: (err, { willRetry }) => {
        console.error('[TrainingRuns] list_training_sessions failed', err);
        setLoading(false);
        setError(
          willRetry
            ? null
            : 'Could not reach the training service, so this list may be out of date. Reload the page to try again.',
        );
      },
    });
    poller.start();
    return () => poller.stop();
  }, [server, artifactAlias]);

  return (
    <TrainingRunsView
      runs={runs}
      artifactAlias={artifactAlias}
      selectedId={selectedId}
      onSelect={setSelectedId}
      loading={loading}
      loaded={loaded}
      error={error}
      actionsFor={actionsFor}
    />
  );
};

export default TrainingRuns;
