import { useCallback, useEffect, useRef, useState } from 'react';
import { listSplits, SplitSummary } from '../colab/brokerApi';
import { hyphaErrorText } from '../colab/hyphaErrorText';

export interface DatasetSplits {
  /** Every saved split of the dataset, all labels. Null until they are read. */
  splits: SplitSummary[] | null;
  /** Why they could not be read. Not the same as there being none. */
  error: string | null;
  reload: () => void;
  /** Puts a split that was just saved in the list, without reading it again. */
  put: (split: SplitSummary) => void;
}

const same = (a: SplitSummary, b: SplitSummary) => a.label === b.label && a.name === b.name;
const withSplit = (list: SplitSummary[], split: SplitSummary) => [...list.filter((s) => !same(s, split)), split];

/** The saved data splits of a dataset, over all its labels. Reads nothing while `enabled` is false. */
export function useDatasetSplits(server: any, artifactId: string, enabled: boolean): DatasetSplits {
  const [splits, setSplits] = useState<SplitSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  // Saved here since the list was asked for, so its answer may not have them.
  const saved = useRef<SplitSummary[]>([]);

  useEffect(() => {
    if (!enabled || !server) return undefined;
    let active = true;
    setError(null);
    saved.current = [];
    listSplits(server, artifactId)
      .then((found) => {
        if (active) setSplits(saved.current.reduce(withSplit, found));
      })
      .catch((err) => {
        console.warn('[useDatasetSplits] Could not list the splits:', err);
        if (active) setError(hyphaErrorText(err, 'The annotation service did not answer.'));
      });
    return () => {
      active = false;
    };
  }, [server, artifactId, enabled, tick]);

  const reload = useCallback(() => setTick((n) => n + 1), []);
  const put = useCallback(
    (split: SplitSummary) => {
      saved.current = withSplit(saved.current, split);
      setSplits((prev) => withSplit(prev ?? [], split));
    },
    [],
  );
  return { splits, error, reload, put };
}

/** The dataset page, opened where splits are made; on one label when it is known. */
export const splitViewPath = (alias: string, label?: string | null): string =>
  `/colab/${encodeURIComponent(alias)}?${new URLSearchParams({ view: 'split', ...(label ? { label } : {}) })}`;
