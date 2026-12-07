/**
 * What these pages call the two training things, in one place.
 *
 * A review counted three names for one thing. The split builder linked to
 * "Training sessions" and "All runs"; the page behind the first is headed
 * "Fine-tune a model" and listed "Training sessions"; the page behind the
 * second is headed "Training runs"; the dataset's own button said "Finetune";
 * and the runs page's empty state sent the reader to "the training page",
 * which no button names. A reader cannot tell whether a session, a run and a
 * fine-tune are one thing or three.
 *
 * The decision, and it is this row's to take:
 *
 * A training attempt is a RUN. Not a session. "Session" already means two
 * other things here, an annotation session and a Hypha connection, and the
 * service's `session_id` is wire vocabulary that a reader never sees. One
 * word per thing, and the word is the one already on the page a reader lands
 * on, "Training runs".
 *
 * The page where a run is configured and started is "Fine-tune a model",
 * hyphenated, because the alternative was two spellings of one word. The
 * route stays `/finetune`: a URL is not prose.
 *
 * These constants are not an abstraction for its own sake. They are what a
 * guard can assert, which a string scattered over six files is not.
 */

/** The page a run is configured and started on. */
export const FINETUNE_PAGE = 'Fine-tune a model';

/** The action that opens it, on a dataset or a label. */
export const FINETUNE_ACTION = 'Fine-tune';

/** The page that lists runs, and the heading of any list of them. */
export const RUNS_PAGE = 'Training runs';

/** One attempt, singular and plural, for counts. */
export function runCount(n: number): string {
  return `${n} ${n === 1 ? 'run' : 'runs'}`;
}

/** Training images, singular and plural, for the same reason. */
export function trainingImageCount(n: number): string {
  return `${n} training ${n === 1 ? 'image' : 'images'}`;
}

/**
 * Whether the validation images were the training ones.
 *
 * The sentence is here rather than inline in two components because it was
 * already written twice, once on each page, and "image(s)" in both.
 */
export function validationReusedSentence(n: number | null): string {
  // UNKNOWN DOES NOT PICK A NUMBER. A review caught the null case answering
  // "the training image", singular, which is a claim about the count made by
  // a function that was just told the count is unknown. The plural is the
  // honest form when it could be either, and it is also what the sentence
  // said before any of this.
  if (n === 1) return 'Validation reused the training image.';
  return 'Validation reused the training images.';
}
