/**
 * F1 at IoU 0.5 between a predicted and a ground-truth instance segmentation,
 * both given as label images of the same size: 0 is background, every other
 * value is one instance.
 *
 * Matching is one-to-one. Above an IoU of 0.5 a predicted instance can match
 * at most one ground-truth instance, but at exactly 0.5 it can tie with two,
 * so pairs are taken greedily in order of falling IoU and each instance is
 * used once. The result is then the same whatever the labels are numbered.
 *
 *   precision = TP / (TP + FP), recall = TP / (TP + FN),
 *   F1 = 2 TP / (2 TP + FP + FN)
 *
 * Two empty images agree perfectly but have nothing to score: F1 is null
 * then, not 1 and not 0.
 */
export interface InstanceF1 {
  f1: number | null;
  tp: number;
  fp: number;
  fn: number;
  nPred: number;
  nTrue: number;
}

export const IOU_THRESHOLD = 0.5;

type LabelImage = ArrayLike<number>;

export function instanceF1(pred: LabelImage, truth: LabelImage, threshold = IOU_THRESHOLD): InstanceF1 {
  if (pred.length !== truth.length) {
    throw new Error(`Masks differ in size: ${pred.length} and ${truth.length} pixels.`);
  }
  const predArea = new Map<number, number>();
  const trueArea = new Map<number, number>();
  // Overlap counts per (pred, true) pair, keyed as one string.
  const overlap = new Map<string, number>();
  for (let i = 0; i < pred.length; i += 1) {
    const p = pred[i];
    const t = truth[i];
    if (p !== 0) predArea.set(p, (predArea.get(p) ?? 0) + 1);
    if (t !== 0) trueArea.set(t, (trueArea.get(t) ?? 0) + 1);
    if (p !== 0 && t !== 0) {
      const key = `${p}:${t}`;
      overlap.set(key, (overlap.get(key) ?? 0) + 1);
    }
  }
  const pairs: { p: number; t: number; iou: number }[] = [];
  overlap.forEach((inter, key) => {
    const [p, t] = key.split(':').map(Number);
    const union = (predArea.get(p) ?? 0) + (trueArea.get(t) ?? 0) - inter;
    const iou = union > 0 ? inter / union : 0;
    if (iou >= threshold) pairs.push({ p, t, iou });
  });
  // Highest IoU first; ties broken by label value so the result is stable.
  pairs.sort((a, b) => b.iou - a.iou || a.p - b.p || a.t - b.t);
  const usedP = new Set<number>();
  const usedT = new Set<number>();
  let tp = 0;
  for (const { p, t } of pairs) {
    if (usedP.has(p) || usedT.has(t)) continue;
    usedP.add(p);
    usedT.add(t);
    tp += 1;
  }
  const nPred = predArea.size;
  const nTrue = trueArea.size;
  const fp = nPred - tp;
  const fn = nTrue - tp;
  const denom = 2 * tp + fp + fn;
  return { f1: denom === 0 ? null : (2 * tp) / denom, tp, fp, fn, nPred, nTrue };
}

/**
 * One score over several images: the counts are summed first, then F1 is
 * taken, so an image with many cells weighs as much as its cells do. Null
 * when no image had anything to score.
 */
export function pooledF1(results: InstanceF1[]): InstanceF1 {
  const sum = results.reduce(
    (acc, r) => ({ tp: acc.tp + r.tp, fp: acc.fp + r.fp, fn: acc.fn + r.fn, nPred: acc.nPred + r.nPred, nTrue: acc.nTrue + r.nTrue }),
    { tp: 0, fp: 0, fn: 0, nPred: 0, nTrue: 0 },
  );
  const denom = 2 * sum.tp + sum.fp + sum.fn;
  return { ...sum, f1: denom === 0 ? null : (2 * sum.tp) / denom };
}
