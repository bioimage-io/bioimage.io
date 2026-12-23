import { useCallback, useEffect, useRef, useState } from 'react';
import type { CheckpointSource } from '../training/FinetuneView';

interface Options {
  /** The run the opened split was last trained with, or null. */
  splitRun: string | null;
  /** The opened split as loaded, so another one gives a fresh default. */
  split: unknown;
  /** The runs that can be continued now. */
  runs: readonly { session_id: string }[];
  /** A change of this drops what was picked by hand, such as another label. */
  scope: string;
}

/**
 * What a new training run starts from: the base model, an earlier run, or an
 * exported model.
 *
 * A split that has been trained before starts from its own run by default,
 * which is what "train some more on this split" means. That run is skipped when
 * it is not in the list, since the service could not find it.
 *
 * What the user picked stays. The split and the list of runs load seconds after
 * the page can be used, and are read again later, so the default must not take
 * the place of a choice made in the meantime. The choice ends when its run
 * leaves the list, or when the user opens another split.
 */
export function useStartFrom({ splitRun, split, runs, scope }: Options) {
  const [source, setSource] = useState<CheckpointSource>('base');
  const [runId, setRunId] = useState<string | null>(null);
  const picked = useRef(false);

  const followSplit = useCallback(() => {
    picked.current = false;
  }, []);

  useEffect(followSplit, [scope, followSplit]);

  useEffect(() => {
    const listed = (id: string | null) => id !== null && runs.some((r) => r.session_id === id);
    if (picked.current && (source !== 'session' || listed(runId))) return;
    picked.current = false;
    if (listed(splitRun)) {
      setRunId(splitRun);
      setSource('session');
      return;
    }
    setRunId(null);
    setSource((prev) => (prev === 'session' ? 'base' : prev));
  }, [splitRun, split, runs, scope, source, runId]);

  const pickRun = (id: string | null) => {
    picked.current = true;
    setRunId(id);
  };

  // Switching to the runs picks the newest one, so the list and the Continue
  // button are never left pointing at nothing.
  const pickSource = (next: CheckpointSource) => {
    picked.current = true;
    setSource(next);
    if (next === 'session' && !runs.some((r) => r.session_id === runId)) {
      setRunId(runs[0]?.session_id ?? null);
    }
  };

  return { source, runId, pickSource, pickRun, followSplit };
}
