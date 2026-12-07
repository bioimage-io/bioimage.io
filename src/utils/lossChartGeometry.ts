/**
 * The arithmetic behind the loss chart, separated from the drawing.
 *
 * A chart is the classic component that renders *something* while nobody
 * checks the numbers: a wrong scale, an off-by-one epoch or a bridged gap all
 * produce a plausible picture. So the geometry is pure and asserted here, and
 * `LossChart.tsx` only turns these numbers into elements.
 *
 * The one rule the shape of this module exists to enforce: the validation
 * series is NEVER joined into a single path. Validation runs on 6 of 50 epochs
 * on a real Cellpose run, and a line from epoch 0 to epoch 5 asserts four
 * values nobody measured. Train is a path; validation is points.
 */

import { LossPoint, LossSeries } from './trainingRuns';

export interface ChartBox {
  width: number;
  height: number;
  padding: { top: number; right: number; bottom: number; left: number };
}

export interface AxisTick {
  value: number;
  /** Pixel position along the axis. */
  pos: number;
  label: string;
}

export interface ChartGeometry {
  /** Pixel rect of the plot area itself, inside the padding. */
  plot: { x: number; y: number; width: number; height: number };
  /** Inclusive epoch range actually drawn. */
  xDomain: [number, number];
  /** Loss range actually drawn, after headroom. */
  yDomain: [number, number];
  xFor(epoch: number): number;
  yFor(value: number): number;
  /** `M x y L x y ...` for the dense train series, or null when it has none. */
  trainPath: string | null;
  /** One marker per measured validation epoch. Deliberately not a path. */
  valMarkers: { epoch: number; value: number; x: number; y: number }[];
  trainMarkers: { epoch: number; value: number; x: number; y: number }[];
  xTicks: AxisTick[];
  yTicks: AxisTick[];
  /** True when there is nothing to draw, so the caller can say so in words. */
  empty: boolean;
}

/** Round a loss to the few digits a reader can use. */
export function formatLoss(value: number): string {
  if (!Number.isFinite(value)) return '';
  const abs = Math.abs(value);
  if (abs >= 100) return value.toFixed(0);
  if (abs >= 10) return value.toFixed(1);
  if (abs >= 1) return value.toFixed(2);
  return value.toFixed(3);
}

/**
 * Up to `count` ticks at whole epochs, always including the first and last.
 *
 * Whole numbers only: an epoch is a count, and a tick reading "epoch 12.5"
 * names something that does not exist.
 */
function epochTicks(min: number, max: number, count: number): number[] {
  if (max <= min) return [min];
  const span = max - min;
  const rough = span / Math.max(1, count - 1);
  const step = Math.max(1, Math.ceil(rough));
  const out: number[] = [];
  for (let v = min; v <= max; v += step) out.push(v);
  if (out[out.length - 1] !== max) out.push(max);
  return out;
}

function valueTicks(min: number, max: number, count: number): number[] {
  if (max <= min) return [min];
  const out: number[] = [];
  for (let i = 0; i < count; i += 1) out.push(min + ((max - min) * i) / (count - 1));
  return out;
}

const allPoints = (series: LossSeries): LossPoint[] => [...series.train, ...series.val];

/**
 * Lay out one session's curve in a box.
 *
 * The y domain is DATA-DRIVEN rather than anchored at zero. A training loss
 * that moves from 4.8 to 2.1 is the whole story, and a zero baseline would
 * flatten it into a line. The axis is labelled with its real bounds so the
 * reader can see it does not start at zero, which is the condition under which
 * a non-zero baseline is honest rather than flattering.
 *
 * The x domain runs to the epochs the run ASKED for when it said, not to the
 * last point reported, so a run in flight shows how much is still to come
 * instead of redrawing its own axis every poll.
 */
export function chartGeometry(series: LossSeries, box: ChartBox): ChartGeometry {
  const plot = {
    x: box.padding.left,
    y: box.padding.top,
    width: Math.max(1, box.width - box.padding.left - box.padding.right),
    height: Math.max(1, box.height - box.padding.top - box.padding.bottom),
  };

  const points = allPoints(series);
  const empty = points.length === 0;

  const lastEpoch = points.reduce((m, p) => Math.max(m, p.epoch), 0);
  // `nEpochs` counts epochs, so its last index is one less.
  const requested = series.nEpochs !== null && series.nEpochs > 0 ? series.nEpochs - 1 : 0;
  const xMax = Math.max(lastEpoch, requested, 1);
  const xDomain: [number, number] = [0, xMax];

  const values = points.map((p) => p.value);
  let lo = values.length ? Math.min(...values) : 0;
  let hi = values.length ? Math.max(...values) : 1;
  if (hi === lo) {
    // A flat series still has to occupy the box rather than sit on an edge.
    const pad = Math.abs(hi) > 0 ? Math.abs(hi) * 0.1 : 1;
    lo -= pad;
    hi += pad;
  } else {
    const headroom = (hi - lo) * 0.08;
    lo -= headroom;
    hi += headroom;
  }
  const yDomain: [number, number] = [lo, hi];

  const xFor = (epoch: number) =>
    plot.x + ((epoch - xDomain[0]) / (xDomain[1] - xDomain[0] || 1)) * plot.width;
  const yFor = (value: number) =>
    plot.y + plot.height - ((value - yDomain[0]) / (yDomain[1] - yDomain[0] || 1)) * plot.height;

  const trainMarkers = series.train.map((p) => ({ ...p, x: xFor(p.epoch), y: yFor(p.value) }));
  const valMarkers = series.val.map((p) => ({ ...p, x: xFor(p.epoch), y: yFor(p.value) }));

  const trainPath = trainMarkers.length
    ? trainMarkers
        .map((p, i) => `${i === 0 ? 'M' : 'L'} ${p.x.toFixed(2)} ${p.y.toFixed(2)}`)
        .join(' ')
    : null;

  return {
    plot,
    xDomain,
    yDomain,
    xFor,
    yFor,
    trainPath,
    trainMarkers,
    valMarkers,
    xTicks: epochTicks(xDomain[0], xDomain[1], 6).map((value) => ({
      value,
      pos: xFor(value),
      label: String(value),
    })),
    yTicks: valueTicks(yDomain[0], yDomain[1], 4).map((value) => ({
      value,
      pos: yFor(value),
      label: formatLoss(value),
    })),
    empty,
  };
}

/**
 * The epoch nearest a pixel position, for the crosshair, or null when there is
 * nothing to point at.
 *
 * Nearest by VALUE rather than by index: the two series do not share indices
 * (train has 50 entries, validation 6), so an index lookup would read the
 * wrong epoch for one of them.
 */
export function epochNearest(geometry: ChartGeometry, pixelX: number): number | null {
  if (geometry.empty) return null;
  const [min, max] = geometry.xDomain;
  const ratio = (pixelX - geometry.plot.x) / (geometry.plot.width || 1);
  const raw = min + ratio * (max - min);
  return Math.min(max, Math.max(min, Math.round(raw)));
}

export interface ReadoutAtEpoch {
  epoch: number;
  train: number | null;
  val: number | null;
}

/**
 * What to show for one epoch.
 *
 * `null` for a series with no measurement AT THAT EPOCH, which for validation
 * is the normal case: the tooltip then says so rather than showing the nearest
 * other epoch's number, which would be the same false continuity the chart
 * avoids by not joining the points.
 */
export function readoutAt(series: LossSeries, epoch: number): ReadoutAtEpoch {
  const find = (points: LossPoint[]) => points.find((p) => p.epoch === epoch)?.value ?? null;
  return { epoch, train: find(series.train), val: find(series.val) };
}
