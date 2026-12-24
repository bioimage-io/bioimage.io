import { useCallback, useEffect, useRef, useState } from 'react';
import type { CheckpointSource } from './RunStartPicker';

interface Options {
  /** The run the opened split was last trained with, or null. */
  splitRun: string | null;
  /** The opened split as loaded, so another one gives a fresh default. */
  split: unknown;
  /** The runs that can be continued now. */
  runs: readonly { session_id: string }[];
  /** The split. Another one drops a run picked by hand, which belongs to the one before. Empty while not known. */
  scope: string;
  /** What the page's address asks for. Counts as picked by hand. */
  asked?: { source: CheckpointSource; runId: string | null } | null;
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
 * leaves the list. Another split ends the choice of a run, not that of a model.
 */
export function useStartFrom({ splitRun, split, runs, scope, asked = null }: Options) {
  const [source, setSource] = useState<CheckpointSource>(asked?.source ?? 'base');
  const [runId, setRunId] = useState<string | null>(asked?.runId ?? null);
  const picked = useRef(asked !== null);
  const scoped = useRef(scope);

  const followSplit = useCallback(() => {
    picked.current = false;
  }, []);

  useEffect(() => {
    if (!scope || scoped.current === scope) return;
    if (scoped.current && source === 'session') followSplit();
    scoped.current = scope;
  }, [scope, source, followSplit]);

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
