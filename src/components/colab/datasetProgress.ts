import { labelProgress, LabelProgress } from './labelProgress';

/**
 * How far a whole DATASET has got, as one figure, for the landing list.
 *
 * The design asks each row for "a single progress figure" and does not say
 * what that means once a dataset has more than one label. Three readings are
 * available and only one of them reaches 100% exactly when the dataset is
 * finished:
 *
 * - the UNION of annotated stems reaches 100% when every image has some
 *   label, which on a two-label dataset is half the work;
 * - the per-label MAXIMUM reaches 100% when the easiest label is done;
 * - the INTERSECTION reaches 100% when every image has every label.
 *
 * So this is the intersection. On a one-label dataset it is identical to
 * `labelProgress` on that label, which is what the dataset page and the labels
 * sidebar show, and having one definition across the three places is the whole
 * point of `labelProgress` existing.
 *
 * The numbers come from `labelProgress` rather than being divided again here,
 * for the same reason.
 */

export interface DatasetProgress extends LabelProgress {
  /** How many labels the figure was computed over. 0 when it is unknown. */
  labelCount: number;
}

const UNKNOWN = (total: number, labelCount: number): DatasetProgress => ({
  done: null,
  total: Number.isFinite(total) && total > 0 ? Math.floor(total) : 0,
  percent: null,
  sentence: null,
  labelCount,
});

/**
 * @param stemsByLabel annotated stems per label name, as the list hydrates
 *   them. A label whose entry is absent has not answered YET, which is not the
 *   same as a label with nothing annotated (an empty Set).
 * @param labelNames every label the dataset has. The denominator of "all
 *   labels", so a figure cannot be computed without it.
 * @param totalImages images in the dataset.
 */
export const datasetProgress = (
  stemsByLabel: Record<string, Set<string>> | undefined | null,
  labelNames: string[] | undefined | null,
  totalImages: number,
): DatasetProgress => {
  const labels = (labelNames ?? []).filter((name) => !!name);

  // No labels: there is no task yet, so there is nothing to be a fraction of.
  // Reporting 0% here would read as "none of the work is done" about work that
  // has not been defined.
  if (labels.length === 0) return UNKNOWN(totalImages, 0);

  const sets: Array<Set<string>> = [];
  for (const name of labels) {
    const stems = stemsByLabel?.[name];
    // Still in flight. An intersection over only the labels that have
    // answered is taken across FEWER sets and is therefore larger, so a
    // half-loaded page would claim more progress than exists. Unknown is the
    // only safe answer, and it is the one direction this figure must never be
    // wrong in.
    if (!stems) return UNKNOWN(totalImages, labels.length);
    sets.push(stems);
  }

  sets.sort((a, b) => a.size - b.size);
  const [smallest, ...rest] = sets;
  const complete = new Set<string>();
  for (const stem of smallest) {
    if (rest.every((other) => other.has(stem))) complete.add(stem);
  }

  const base = labelProgress(
    { totalAnnotations: 0, annotatedStems: complete, perStemCounts: {} },
    totalImages,
  );

  return {
    ...base,
    labelCount: labels.length,
    // With one label the sentence is already exactly right. With several it
    // would otherwise read as if any annotation counted, so it says which
    // bar the images cleared.
    sentence:
      base.sentence && labels.length > 1
        ? `${base.sentence} for all ${labels.length} labels`
        : base.sentence,
  };
};
