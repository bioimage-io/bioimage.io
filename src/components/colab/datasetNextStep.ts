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
  | 'define-task'
  | 'invite'
  | 'annotate'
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
  /** People with access besides the owner: managers plus annotators. */
  collaboratorCount: number | null;
  /** Images carrying at least one annotation, for the selected label. */
  annotatedCount: number | null;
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
 * The order is the ruling of 2026-12-07: add images, then define the task,
 * then invite, then train.
 *
 * ONE STEP IS NOT IN THAT RULING AND IS HERE ANYWAY: `annotate`, for a dataset
 * that has images, a task and people but no annotations yet. Offering Train
 * there is a dead end, because training on nothing is refused downstream, and
 * the ruling's chain has no entry for that state. Recorded on the row rather
 * than slipped in: if it should instead fall through to `train`, deleting the
 * clause and its two cases is the whole change.
 */
export const nextStepFor = (snapshot: DatasetSnapshot): NextStepId => {
  const { role, imageCount, labelCount, collaboratorCount, annotatedCount, addingImages } = snapshot;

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
  if (labelCount === 0) return 'define-task';

  if (collaboratorCount === null) return 'unknown';
  if (collaboratorCount === 0) return 'invite';

  if (annotatedCount === null) return 'unknown';
  if (annotatedCount === 0) return 'annotate';

  // The chain ends here, as ruled.
  //
  // An earlier version had a sixth input, the number of training runs, and a
  // `done` outcome for a dataset that already had one. Wiring it is what
  // showed it was wrong. The page has no cheap way to know: both existing
  // sources are gated on the training view being open, and one of them walks
  // every staged child of the collection because staged artifacts are not
  // server-side indexed. Passing `null` would have been truthful and would
  // have suppressed the primary action in exactly the state where "train" is
  // the most useful thing to say.
  //
  // It was also answering the wrong question. Retraining on more annotations
  // is the normal loop, not a finished state, so a previous run is no reason
  // to stop suggesting it.
  return 'train';
};

export interface NextStep {
  id: NextStepId;
  /** The button's label. */
  label: string;
  /** Why this is the step, shown beside the button. */
  reason: string;
}

/**
 * The copy for each step, kept beside the rule so a new step cannot be added
 * without words for it.
 *
 * `unknown` has no button, so it is absent here and `describeNextStep`
 * returns null for it. A caller that renders `step.label` unconditionally
 * would crash on the first paint, which is the failure this shape makes
 * impossible.
 *
 * No em dashes, no semicolons: these strings render to a user.
 */
const COPY: Record<Exclude<NextStepId, 'unknown'>, Omit<NextStep, 'id'>> = {
  'add-images': {
    label: 'Add images',
    reason: 'This dataset has no images yet.',
  },
  // Its button is never pressable. It stays in place, rather than vanishing,
  // so the strip does not jump when the images arrive.
  'adding-images': {
    label: 'Adding images...',
    reason: 'Your images are being added. They will appear here when they are ready.',
  },
  'define-task': {
    label: 'Define the task',
    reason: 'There are images but no labels, so nobody can annotate yet.',
  },
  invite: {
    label: 'Invite annotators',
    reason: 'Only you have access to this dataset.',
  },
  annotate: {
    label: 'Start annotating',
    reason: 'Nothing has been annotated yet.',
  },
  train: {
    // The page has no strip for this one: its two buttons are in the row below.
    label: 'Create data split',
    reason: 'There are annotations to train on.',
  },
};

export const describeNextStep = (snapshot: DatasetSnapshot): NextStep | null => {
  const id = nextStepFor(snapshot);
  if (id === 'unknown') return null;
  return { id, ...COPY[id] };
};
