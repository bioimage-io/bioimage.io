import { useState } from 'react';
import type { CheckpointSource } from './RunStartPicker';

interface Choice {
  /** Made by hand or named by the page's address. Otherwise it is the default, which can still change. */
  picked: boolean;
  source: CheckpointSource;
  runId: string | null;
}

interface Options {
  /** The run the opened split was last trained with, or null. */
  splitRun: string | null;
  /** The runs that can be continued now. */
  runs: readonly { session_id: string }[];
  /** A base model was picked, so that is what is left when the choice of a run ends. */
  hasBase: boolean;
  /** What the page's address asks for. Counts as picked. */
  asked?: { source: CheckpointSource; runId: string | null } | null;
}

const DEFAULT: Choice = { picked: false, source: 'base', runId: null };

/**
 * What a new training run starts from: the base model, an earlier run, or an
 * exported model.
 *
 * A split that has been trained before starts from its own run by default,
 * which is what "train some more on this split" means. That run is skipped when
 * it is not in the list, since the service could not find it.
 *
 * What the user picked stays: the split and the list of runs load seconds after
 * the page can be used, and are read again later. The choice of a run ends when
 * the run leaves the list, or when another split is opened, since it belongs to
 * the one before.
 *
 * The answer is worked out from the choice on every render and never stored, so
 * whatever the page derives from it, its address included, cannot say
 * something else.
 */
export function useStartFrom({ splitRun, runs, hasBase, asked = null }: Options) {
  const [choice, setChoice] = useState<Choice>(asked ? { picked: true, ...asked } : DEFAULT);

  const listed = (id: string | null) => id !== null && runs.some((r) => r.session_id === id);
  const withoutRun: Choice = hasBase ? { ...DEFAULT, picked: true } : DEFAULT;
  const settle = (c: Choice): Choice => {
    const kept = c.picked && c.source === 'session' && !listed(c.runId) ? withoutRun : c;
    if (kept.picked) return kept;
    return listed(splitRun) ? { picked: false, source: 'session', runId: splitRun } : DEFAULT;
  };
  const now = settle(choice);

  const pickRun = (id: string | null) => setChoice({ picked: true, source: 'session', runId: id });

  // Switching to the runs picks the newest one, so the list and the start
  // button are never left pointing at nothing.
  const pickSource = (source: CheckpointSource) =>
    setChoice({
      picked: true,
      source,
      runId: source !== 'session' ? null : listed(now.runId) ? now.runId : runs[0]?.session_id ?? null,
    });

  /** Another split is opened. */
  const endRun = () => setChoice(choice.source === 'session' ? withoutRun : choice);

  return { ...now, pickSource, pickRun, endRun };
}
