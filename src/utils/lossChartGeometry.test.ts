/**
 * Tests for the loss chart's arithmetic.
 *
 * These exist because a chart fails quietly. A wrong scale, an epoch read off
 * by one, or a validation gap bridged into a line all render a plausible
 * picture that nobody checks, so the numbers are asserted here where they can
 * be wrong out loud.
 */

import { chartGeometry, epochNearest, formatLoss, readoutAt } from './lossChartGeometry';
import { lossSeriesOf, LossSeries } from './trainingRuns';

const BOX = { width: 400, height: 200, padding: { top: 10, right: 10, bottom: 30, left: 40 } };

/** The real shape: dense train, validation at 0, 5, 10 only. */
const SERIES: LossSeries = lossSeriesOf({
  n_epochs: 11,
  train_losses: [4.8, 4.4, 4.0, 3.6, 3.2, 2.8, 2.6, 2.4, 2.2, 2.1, 2.0],
  test_losses: [5.5, null, null, null, null, 3.2, null, null, null, null, 2.4],
});

describe('chartGeometry', () => {
  it('puts the plot inside the padding', () => {
    const g = chartGeometry(SERIES, BOX);
    expect(g.plot).toEqual({ x: 40, y: 10, width: 350, height: 160 });
  });

  it('maps epoch 0 to the left edge and the last epoch to the right', () => {
    const g = chartGeometry(SERIES, BOX);
    expect(g.xFor(0)).toBeCloseTo(40);
    expect(g.xFor(10)).toBeCloseTo(390);
    // And the middle epoch lands in the middle, which is what an off-by-one in
    // the domain would break.
    expect(g.xFor(5)).toBeCloseTo(215);
  });

  it('draws the train series as ONE path with a point per epoch', () => {
    const g = chartGeometry(SERIES, BOX);
    expect(g.trainPath).not.toBeNull();
    // 11 commands: one M and ten L.
    expect((g.trainPath!.match(/[ML]/g) || []).length).toBe(11);
    expect(g.trainPath!.startsWith('M 40.00')).toBe(true);
  });

  it('draws validation as SEPARATE markers, never a path', () => {
    const g = chartGeometry(SERIES, BOX);
    // The defect this guards: joining epoch 0 to epoch 5 draws four values
    // nobody measured. There are three measurements, so there are three
    // markers and no val path at all.
    expect(g.valMarkers.map((m) => m.epoch)).toEqual([0, 5, 10]);
    expect(Object.keys(g)).not.toContain('valPath');
  });

  it('inverts y, so a LARGER loss sits higher and the curve DESCENDS', () => {
    const g = chartGeometry(SERIES, BOX);
    const first = g.trainMarkers[0];
    const last = g.trainMarkers[g.trainMarkers.length - 1];
    // Loss increases upward, so the opening 4.8 is near the top (small y) and
    // the closing 2.0 is near the bottom. A chart drawn the other way up would
    // show training getting worse, which is the one thing a reader must not be
    // able to misread here.
    expect(first.value).toBeGreaterThan(last.value);
    expect(first.y).toBeLessThan(last.y);
    // Everything stays inside the plot.
    for (const m of [...g.trainMarkers, ...g.valMarkers]) {
      expect(m.y).toBeGreaterThanOrEqual(g.plot.y);
      expect(m.y).toBeLessThanOrEqual(g.plot.y + g.plot.height);
    }
  });

  it('spans the requested epochs, not merely the reported ones', () => {
    // A run in flight: 20 asked for, 3 reported. The axis showing 0..19 is
    // what makes "there is more to come" visible, and it stops the axis from
    // being redrawn on every poll.
    const live = lossSeriesOf({ n_epochs: 20, train_losses: [3.1, 2.9, 2.7] });
    const g = chartGeometry(live, BOX);
    expect(g.xDomain).toEqual([0, 19]);
    expect(g.trainMarkers[2].x).toBeLessThan(g.plot.x + g.plot.width / 2);
  });

  it('uses a data-driven y domain that CONTAINS the data with headroom', () => {
    const g = chartGeometry(SERIES, BOX);
    const [lo, hi] = g.yDomain;
    expect(lo).toBeLessThan(2.0);
    expect(hi).toBeGreaterThan(5.5);
    // Not anchored at zero, deliberately: a 4.8 to 2.0 descent is the story,
    // and a zero baseline flattens it. The axis labels carry the real bounds.
    expect(lo).toBeGreaterThan(0);
  });

  it('gives a flat series a box to sit in rather than an edge', () => {
    const flat = lossSeriesOf({ n_epochs: 3, train_losses: [2, 2, 2] });
    const g = chartGeometry(flat, BOX);
    expect(g.yDomain[0]).toBeLessThan(2);
    expect(g.yDomain[1]).toBeGreaterThan(2);
    const ys = g.trainMarkers.map((m) => m.y);
    expect(Math.max(...ys)).toBeLessThan(g.plot.y + g.plot.height);
    expect(Math.min(...ys)).toBeGreaterThan(g.plot.y);
  });

  it('reports empty for a run with no curve, instead of drawing one', () => {
    const g = chartGeometry(lossSeriesOf({}), BOX);
    expect(g.empty).toBe(true);
    expect(g.trainPath).toBeNull();
    expect(g.valMarkers).toEqual([]);
  });

  it('labels x ticks as whole epochs only', () => {
    const g = chartGeometry(SERIES, BOX);
    for (const tick of g.xTicks) {
      expect(Number.isInteger(tick.value)).toBe(true);
      expect(tick.label).toMatch(/^\d+$/);
    }
    // First and last are always present, or the reader cannot see the range.
    expect(g.xTicks[0].value).toBe(0);
    expect(g.xTicks[g.xTicks.length - 1].value).toBe(10);
  });

  it('survives a degenerate box without producing NaN', () => {
    const g = chartGeometry(SERIES, { width: 10, height: 10, padding: { top: 20, right: 20, bottom: 20, left: 20 } });
    for (const m of g.trainMarkers) {
      expect(Number.isFinite(m.x)).toBe(true);
      expect(Number.isFinite(m.y)).toBe(true);
    }
  });
});

describe('epochNearest', () => {
  const g = chartGeometry(SERIES, BOX);

  it('reads the epoch under the pointer', () => {
    expect(epochNearest(g, g.xFor(5))).toBe(5);
    expect(epochNearest(g, g.xFor(7) + 3)).toBe(7);
  });

  it('clamps to the ends rather than returning something off-chart', () => {
    expect(epochNearest(g, -500)).toBe(0);
    expect(epochNearest(g, 99999)).toBe(10);
  });

  it('points at nothing when there is nothing to point at', () => {
    expect(epochNearest(chartGeometry(lossSeriesOf({}), BOX), 100)).toBeNull();
  });
});

describe('readoutAt', () => {
  it('gives both numbers at an epoch that has both', () => {
    expect(readoutAt(SERIES, 5)).toEqual({ epoch: 5, train: 2.8, val: 3.2 });
  });

  it('says NOTHING for validation at an epoch it did not run', () => {
    // The tooltip must not borrow epoch 5's validation number for epoch 6.
    // That is the same false continuity the chart avoids by not joining the
    // validation points, one layer up.
    expect(readoutAt(SERIES, 6)).toEqual({ epoch: 6, train: 2.6, val: null });
  });

  it('says nothing for an epoch outside the data', () => {
    expect(readoutAt(SERIES, 99)).toEqual({ epoch: 99, train: null, val: null });
  });
});

describe('formatLoss', () => {
  it('keeps the digits a reader can use, and no more', () => {
    expect(formatLoss(4.820618961751461)).toBe('4.82');
    expect(formatLoss(0.0123456)).toBe('0.012');
    expect(formatLoss(12.3456)).toBe('12.3');
    expect(formatLoss(1234.5)).toBe('1235');
  });

  it('renders nothing for a non-number', () => {
    expect(formatLoss(Number.NaN)).toBe('');
    expect(formatLoss(Number.POSITIVE_INFINITY)).toBe('');
  });
});
