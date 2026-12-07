import { annotatedCountOf, LabelTotals } from './datasetApi';

/**
 * ONE definition of how far a label has got, because three places disagreed.
 *
 * The labels sidebar showed `8 · 53%`, where the 8 was `totalAnnotations`
 * (every saved png+geojson pair, across every user and every timestamp, never
 * deduped) and the 53% came from `annotatedStems` (one entry per image,
 * deduped). Two different questions printed side by side as if they were one,
 * with no unit on either. They agree only while nobody has saved an image
 * twice, which is exactly the case a reviewer would try.
 *
 * The definition kept here is the one a person asks for: how many IMAGES have
 * an annotation for this label, out of how many images there are. The count of
 * saved files is a different and more specialised question, and the stats view
 * is where it belongs.
 */

export interface LabelProgress {
  /** Images with at least one annotation for this label, or null if unknown. */
  done: number | null;
  /** Images in the dataset. */
  total: number;
  /** 0 to 100, rounded, or null when `done` is unknown or there is nothing to divide by. */
  percent: number | null;
  /**
   * The user-visible sentence, with its denominator and its unit, or null
   * when there is nothing honest to say. Rendering `null` as empty is the
   * point: a dataset whose counts have not arrived must not claim 0.
   */
  sentence: string | null;
}

export const labelProgress = (
  totals: LabelTotals | undefined | null,
  totalImages: number,
): LabelProgress => {
  const done = annotatedCountOf(totals);
  const total = Number.isFinite(totalImages) && totalImages > 0 ? Math.floor(totalImages) : 0;
  const percent = done !== null && total > 0 ? Math.round((done / total) * 100) : null;
  const sentence =
    done !== null && total > 0
      ? `${done} of ${total} ${total === 1 ? 'image' : 'images'} annotated`
      : null;
  return { done, total, percent, sentence };
};
