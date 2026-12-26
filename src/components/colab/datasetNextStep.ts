import { BrokerRole } from './brokerApi';

/**
 * What a dataset needs next, as one pure function.
 *
 * The dataset page shows ONE primary action, chosen from the dataset's state
 * rather than configured. The rule lives here, on its own, so it can be read,
 * tested per state, and changed later without touching a layout.
 *
 * It is deliberately total and deliberately boring: no fetching, no React, no
 * date arithmetic, no defaults invented inside it. Everything it decides on is
 * an argument.
 */

export type NextStepId =
  | 'add-images'
  /** Images are on their way (a folder mounting, picked files uploading, or a linked image not listed yet). */
  | 'adding-images'
  | 'add-labels'
  | 'annotate'
  | 'split'
  | 'train'
  /** Not enough is loaded yet to say. The page shows no primary action. */
  | 'unknown';

/**
 * A count the page has not loaded yet is `null`, NOT 0.
 *
 * This distinction is the whole reason `unknown` exists. Every one of these
 * arrives from a separate broker or artifact call, so during the first paint
 * most of them are absent, and 0 would be a lie that reads as a decision: a
 * dataset whose image count has not arrived would be told to add images, and
 * the primary button would change under the user's cursor a moment later.
 */
/**
 * How many images a dataset HAS, from the two lists the page holds.
 *
 * It holds them separately: `cloud` is what the artifact stores, `local` is a
 * mounted folder's files that have not been uploaded yet. A dataset created
 * from a folder has an empty cloud list for as long as the upload takes, and
 * reading only that list made the page tell a new owner "this dataset has no
 * images yet" and offer a second directory picker, on the first screen of the
 * flow, while "Unmount folder" and "Upload all" sat beside it.
 *
 * `null` in, `null` out: an unloaded cloud list is still unknown, and
 * answering 0 for it is the lie `unknown` exists to prevent.
 */
export function visibleImageCount(
  cloud: { stem: string }[] | null,
  local: { stem: string }[],
): number | null {
  if (cloud === null) return null;
  return cloud.length + local.length;
}

export interface DatasetSnapshot {
  /** The viewer's role. Only an owner or a manager is offered a next step. */
  role: BrokerRole;
  /** Images in the dataset. */
  imageCount: number | null;
  /** Labels defined on the dataset. A dataset with none cannot be annotated. */
  labelCount: number | null;
  /** Images carrying at least one annotation, for any label. */
  annotatedCount: number | null;
  /** Whether the dataset has a data split. */
  hasSplit: boolean | null;
  /**
   * Images are being added right now: a folder is mounting (or waiting for
   * the kernel that mounts it), picked files are uploading, or a linked image
   * is not listed yet. Until that
   * finishes the image count is 0 because the images have not been listed
   * yet, not because the dataset has none.
   */
  addingImages?: boolean;
}

/**
 * The order of the flow: images, labels, annotations, a data split, training.
 *
 * Inviting others is not a step of it. One person can go the whole way alone,
 * so it stays an offer ("Share") and never stands in the way.
 */
export const nextStepFor = (snapshot: DatasetSnapshot): NextStepId => {
  const { role, imageCount, labelCount, annotatedCount, hasSplit, addingImages } = snapshot;

  // An annotator or a visitor is not offered a configuration step. Their page
  // is the annotator's, and its primary action is to annotate.
  if (role !== 'owner' && role !== 'manager') return 'unknown';

  // Resolved in the ruling's order, and each step is decided only once the
  // count it depends on has arrived. A later count being absent does not
  // block an earlier step: if there are no images, "add images" is true
  // whatever the training-run count turns out to be.
  // A mount in flight lists its folder only at the very end, so for the
  // whole mount the count reads 0 and "this dataset has no images yet" would
  // be said to an owner who has just picked a folder full of them. Once the
  // dataset has images, adding more changes nothing about the next step.
  if (addingImages && (imageCount === null || imageCount === 0)) return 'adding-images';

  if (imageCount === null) return 'unknown';
  if (imageCount === 0) return 'add-images';

  if (labelCount === null) return 'unknown';
  if (labelCount === 0) return 'add-labels';

  if (annotatedCount === null) return 'unknown';
  if (annotatedCount === 0) return 'annotate';

  if (hasSplit === null) return 'unknown';
  if (!hasSplit) return 'split';

  // Also after a run. Training again on more annotations is the normal loop.
  return 'train';
};

/** What the one button says for each step. `unknown` has no button. */
export const NEXT_STEP_LABEL: Record<Exclude<NextStepId, 'unknown'>, string> = {
  'add-images': 'Next: add images',
  'adding-images': 'Adding images...',
  'add-labels': 'Next: add labels',
  annotate: 'Next: annotate',
  split: 'Next: create a data split',
  train: 'Next: train',
};
