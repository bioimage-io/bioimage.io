/**
 * The Cellpose result the page keeps: the flow field behind the masks on
 * screen. Thresholds are applied to it in the browser, so changing them needs
 * no server. A few settings change the flow field itself, and only a run the
 * user starts may ask the server for a new one.
 */

import type { CellposeConfig } from './CellposeConfigDialog';
import type { CellposeFlowsResult } from './hooks/useHyphaService';

export type KeptFlows = { cacheKey: string; stem: string | null } & CellposeFlowsResult;

/**
 * What a flow field was computed from. Keyed on the image itself, not its URL:
 * a rotated presigned URL for the same pixels must not look like a new image.
 */
export function flowKey(
  cfg: Pick<CellposeConfig, 'diameter' | 'two_pass'>,
  stem: string | null,
  useEnhanced: boolean,
): string {
  return JSON.stringify({ stem, enh: useEnhanced, d: cfg.diameter ?? null, tp: !!cfg.two_pass });
}

/**
 * The flow field to work with. With `keptOnly` (Done and Show Preview) it is
 * the kept one or none, whatever the settings say, and `fetchFlows` is never
 * called.
 */
export async function flowsFor(opts: {
  kept: KeptFlows | null;
  key: string;
  stem: string | null;
  keptOnly: boolean;
  fetchFlows: () => Promise<CellposeFlowsResult>;
}): Promise<KeptFlows | null> {
  const { kept, key, stem, keptOnly, fetchFlows } = opts;
  if (kept && (keptOnly ? kept.stem === stem : kept.cacheKey === key)) return kept;
  if (keptOnly) return null;
  return { cacheKey: key, stem, ...(await fetchFlows()) };
}

/** The settings behind the Cellpose masks on screen. */
export interface ShownRun {
  key: string;
  /** Set when the server applied the thresholds too, so no flow field is kept. */
  thresholds: string | null;
}

type Thresholds = Pick<CellposeConfig, 'flow_threshold' | 'cellprob_threshold' | 'niter' | 'min_mask_area'>;

const thresholdsOf = (cfg: Thresholds): string =>
  JSON.stringify([cfg.flow_threshold, cfg.cellprob_threshold, cfg.niter ?? null, cfg.min_mask_area ?? 0]);

export const shownRun = (key: string, cfg: Thresholds, onServer: boolean): ShownRun =>
  ({ key, thresholds: onServer ? thresholdsOf(cfg) : null });

/** Whether only a new run can bring these settings to the masks on screen. */
export function needsNewRun(shown: ShownRun | null, key: string, cfg: Thresholds): boolean {
  if (!shown) return false;
  return shown.key !== key || (shown.thresholds !== null && shown.thresholds !== thresholdsOf(cfg));
}
