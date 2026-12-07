/**
 * Which part of the split one image is in, and what to call it.
 *
 * Two places answer that question and a review caught them disagreeing. For
 * one dataset the image list read TRAIN (4), VALIDATION (1), UNUSED (1) while
 * the split builder beside it read "4 train, 1 validation, 6 unused". Both
 * numbers were printed from the same rows, a reader could not tell which was
 * wrong, and the honest answer was: the second. The builder counted a row as
 * unused whenever it had no STAGED assignment, and a row already committed to
 * the split has none, because committed rows are held in `activeSplit` and
 * deliberately never written into the staging map. So every locked row was
 * counted twice: once in its own group, and again as unused.
 *
 * The rule is "locked wins, then staged, then unused", and it lives here so
 * the list and the counts cannot drift apart again.
 */

export type SplitValue = 'train' | 'test' | 'unused';

/** The committed split, as much of it as this question needs. */
export interface LockedSplit {
  train: string[];
  test: string[];
}

export function splitValueFor(
  stem: string,
  activeSplit: LockedSplit | null | undefined,
  assignment: Record<string, SplitValue>,
): SplitValue {
  if (activeSplit?.train.includes(stem)) return 'train';
  if (activeSplit?.test.includes(stem)) return 'test';
  return assignment[stem] ?? 'unused';
}

/**
 * What a reader is shown for each value.
 *
 * The wire key stays `test`, which is the broker's split vocabulary, but
 * nothing is held back for a final test score: the trainer takes those images
 * as `val_images`, reports a validation loss curve from them, and warns when
 * it had to reuse the training ones instead. The group headers were corrected
 * to say Validation; the per-row badge was still rendering the raw key
 * through a CSS `capitalize`, so a row read "Test" directly under a header
 * reading "VALIDATION (1)".
 *
 * A source-text guard cannot catch that one: the word came from the data, not
 * from a string in the file. Hence a map, which is a string in a file.
 */
export const SPLIT_WORD: Record<SplitValue, string> = {
  train: 'Train',
  test: 'Validation',
  unused: 'Unused',
};

/** The three words in the order the cycle moves, for titles and labels. */
export const SPLIT_CYCLE_WORDS = 'train, validation, unused';
