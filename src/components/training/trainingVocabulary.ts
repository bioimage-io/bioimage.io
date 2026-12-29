/**
 * What these pages call the two training things, in one place.
 *
 * Two reviews counted the names for one action. The first found three:
 * "Training sessions", "All runs", "Fine-tune a model", "Training runs". The
 * fix that followed unified the list on "Training runs" and the configuration
 * page on "Fine-tune a model" — and the SECOND review, a click-through by
 * someone who had not read any of it, found that this had left three names for
 * the one action a user takes: "Train a model" in the account menu and on the
 * landing heading, "Fine-tune a model" on the page itself and in every link to
 * it, and "Finetune" on the dataset's own button and above its split builder.
 *
 * The decision, and it is this row's to take:
 *
 * ONE name, and the name is "Train a model". It is what the menu already said,
 * it is what the reader is trying to do, and it is the only one of the three
 * that does not require knowing what fine-tuning is before you can find the
 * page. "Fine-tune" is the METHOD, not the page: it survives in exactly one
 * sentence of visible help, `TRAINING_METHOD_INFO` below, which is where a
 * reader who wants to know what the page does to their model will look.
 *
 * A training attempt is a RUN. Not a session. "Session" already means two
 * other things here, an annotation session and a Hypha connection, and the
 * service's `session_id` is wire vocabulary that a reader never sees.
 *
 * The routes do not change. `/training/:alias/finetune` stays `finetune`: a
 * URL is not prose, and renaming it would break every link already shared.
 *
 * These constants are not an abstraction for its own sake. They are what a
 * guard can assert, which a string scattered over six files is not.
 */

/**
 * The name of the training workflow as a reader meets it: the user menu's one
 * entry, the heading of the dataset page that entry opens, the page a run is
 * configured and started on, and every link to it.
 */
export const TRAINING_PAGE = 'Train a model';

/** Making a split is on the dataset page. The Train page does everything after it. */
export const SPLIT_ACTION = 'Create data split';

/** The page that lists runs, and the heading of any list of them. */
export const RUNS_PAGE = 'Training runs';

/**
 * The one sentence allowed to say "fine-tune", as the method.
 *
 * It names what the page does to a model, which is the single thing the word
 * "fine-tune" was carrying when it was also the page's name. Behind an info
 * button rather than on the page, because a reader who already knows this does
 * not need to read it again on every visit.
 */
export const TRAINING_METHOD_INFO =
  'Training here fine-tunes a model that already works, on your annotations, instead of starting from nothing. That is why a handful of annotated images is enough.';

/**
 * THE SPLIT, named once.
 *
 * The wire key is `test`, which is the annotation service's split vocabulary
 * and is not changing. What the trainer does with those images is VALIDATE on
 * them: it takes them as `val_images`, reports a validation loss from them, and
 * says `val_reused_train` when it had to fall back to the training ones.
 * Nothing is held back for a final score, so there is no test set.
 *
 * A click-through found the consequence of saying both words: the image list
 * was headed TEST, the chips beside it said "validation", and the form added a
 * "validation fraction" on top of an existing split. Three readings of one
 * thing. These three constants are what the list, the chips and the badge all
 * read, so they cannot drift apart again.
 */
export type SplitValue = 'train' | 'test' | 'unused';

export const SPLIT_LABELS: Record<SplitValue, string> = {
  train: 'Train',
  test: 'Validation',
  unused: 'Unused',
};

/** The cycle order, for the badge's tooltip and its accessible name. */
export const SPLIT_CYCLE_HINT = 'Click to cycle: train, validation, unused';

/**
 * What happens when a split holds no validation images, said ONCE.
 *
 * This is the sentence that replaces the "Validation fraction" field. The field
 * was a control with no effect in the case it was shown in: measured in the
 * trainer's own source, `val_fraction` is read only inside `if not val:`, and
 * its own description is "Val split fraction when val is omitted". So on a
 * split that has validation images, which is the normal case and the one the
 * page was built around, setting it changed nothing at all.
 *
 * 0.2 is the trainer's default and the number this sentence describes. It is
 * deliberately written as "a fifth" rather than "0.2", because the reader is
 * being told what will happen, not given a knob.
 */
export const VALIDATION_FALLBACK_INFO =
  'Validation images are the ones the run scores itself against while it trains, and they are never trained on. If your split has none and at least 10 training images, the trainer holds back a fifth of them. With fewer, it trains on all of them and measures no quality.';

/** From this many training images on, the trainer holds some back by itself. */
export const MIN_IMAGES_TO_HOLD_BACK = 10;

/** Asked before a run whose split has no validation images. */
export const NO_VALIDATION_FEW_IMAGES =
  'With fewer than 10 training images, the run trains on all of them and measures no quality.';
export const NO_VALIDATION_HELD_BACK =
  'The trainer holds back a fifth of the training images and measures the run on those.';

/**
 * Under the training length while Automatic is chosen. With few images
 * the trainer makes the epochs longer, not more, so the run still says 5.
 */
export const EPOCHS_NOT_SET_WITH_FLOOR =
  'The trainer takes 5 epochs and makes them longer when there are few images, so that it makes at least 500 training steps.';
export const EPOCHS_NOT_SET = 'The trainer decides how long to train.';

/** Under a chosen length that trains less than Automatic would. */
export const fewStepsWarning = (steps: number, automaticHasFloor: boolean): string =>
  `About ${steps} training steps.${automaticHasFloor ? ' Automatic makes at least 500.' : ''}`;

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
