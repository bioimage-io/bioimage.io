/**
 * Images held out of training, so a trained model can be scored on images it
 * never saw.
 *
 * Nothing new is stored for this. A run trains from a split, which lists the
 * images it trains on and the ones it validates on, so a label's annotated
 * images that are in NEITHER list were never seen by that run, whenever they
 * were annotated. Auto-distribute leaves HELD_OUT of them unused on purpose.
 */
export const HELD_OUT = 2;

/** 2 to train on, 2 to score: below this a score would describe nothing. */
export const MIN_ANNOTATED_TO_EVALUATE = 4;

export function heldOutStems(
  annotated: readonly string[],
  split: { train: readonly string[]; test: readonly string[] } | null,
): string[] {
  const used = new Set([...(split?.train ?? []), ...(split?.test ?? [])]);
  return annotated.filter((s) => !used.has(s));
}

/** How many more images to annotate before a score can be shown, 0 when enough. */
export function annotateMoreToEvaluate(nAnnotated: number): number {
  return Math.max(0, MIN_ANNOTATED_TO_EVALUATE - nAnnotated);
}

/**
 * Auto-distribute's assignment for the images not yet in the split: HELD_OUT
 * annotated ones stay unused when the label has enough annotated images and
 * fewer than HELD_OUT are already outside the split, the rest go to train and
 * validation at `trainPercent`. `shuffle` is injected so a test can fix the
 * order.
 */
export function planAutoDistribute(
  pool: readonly string[],
  annotated: ReadonlySet<string>,
  alreadyHeldOut: number,
  trainPercent: number,
  shuffle: <T>(xs: readonly T[]) => T[],
): Record<string, 'train' | 'test' | 'unused'> {
  const order = shuffle(pool);
  const reserveWanted = annotated.size >= MIN_ANNOTATED_TO_EVALUATE ? Math.max(0, HELD_OUT - alreadyHeldOut) : 0;
  const reserved = new Set(order.filter((s) => annotated.has(s)).slice(0, reserveWanted));
  const rest = order.filter((s) => !reserved.has(s));
  const trainCount = Math.round((rest.length * trainPercent) / 100);
  const out: Record<string, 'train' | 'test' | 'unused'> = {};
  reserved.forEach((s) => { out[s] = 'unused'; });
  rest.forEach((s, i) => { out[s] = i < trainCount ? 'train' : 'test'; });
  return out;
}

/**
 * How many images Auto-distribute would leave where they are because they are
 * all being held out, or 0 when it has something to assign. Its button does
 * nothing then, which looks broken unless the page says why.
 */
export function onlyHeldOutLeft(
  pool: readonly string[],
  annotated: ReadonlySet<string>,
  alreadyHeldOut: number,
): number {
  if (pool.length === 0) return 0;
  const plan = planAutoDistribute(pool, annotated, alreadyHeldOut, 100, (xs) => [...xs]);
  return Object.values(plan).every((v) => v === 'unused') ? pool.length : 0;
}
