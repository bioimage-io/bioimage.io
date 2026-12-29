/**
 * What Publish Changes does, and what it says before doing it.
 *
 * THE RULES, which replaced an earlier design where a weight change bumped the
 * version by itself:
 *
 *   1. A new artifact version is created ONLY when the `version` field in the descriptor has
 *      changed in the draft. Unchanged means the edits are applied in place.
 *   2. Creating one is always confirmed in a dialog that says plainly that this publishes a new
 *      model version. With no weight change the dialog ALSO carries the recommendations about when
 *      a new version is the right choice; with a weight change it does not, because the strongest
 *      reason for one is already met.
 *   3. A changed weight file with an unchanged version does NOT publish. The same dialog opens with
 *      all changes, says why it cannot go on, and recommends the next major version.
 *   4. Whatever creates a new version carries every unchanged file of the previous one over,
 *      because a new version in Hypha keeps only the files re-uploaded into it.
 *
 * WHY THIS IS A MODULE AND NOT FOUR CONDITIONS IN THE PUBLISH HANDLER. The rules are a decision
 * table over two booleans and a version string, and the hard part is which of four things happens
 * and what the user is told in each. That is exactly what can be read off a test, and it is
 * exactly what nobody can see by reading a handler that also moves bytes. The handler is left with
 * one job: carry out the decision.
 *
 * It decides nothing about WHO sees a saved change; that is utils/unpublishedChanges.
 */
import { nextMajorVersion } from './versionBump';
import { compareVersions, latestVersion } from './versionOrder';

export type PublishAction =
  /** The version did not change and no weight did: commit the staged edit where it is. */
  | 'publish-in-place'
  /** The version changed: confirm, then create a new version carrying every unchanged file. */
  | 'new-version'
  /** A weight changed with no version bump: publish nothing and ask for the bump. */
  | 'refuse-until-bumped';

export interface PublishDecision {
  action: PublishAction;
  /** Is a dialog shown before anything is published? False only for the in-place path. */
  needsConfirmation: boolean;
  /** Does that dialog carry the when-to-create-a-new-version guidance? Rule 2. */
  showRecommendations: boolean;
  /** The heading. */
  title: string;
  /** What the dialog says about where the changes go. Empty when that is not decided yet. */
  body: string;
  /** What is wrong with the version. A lower one is allowed all the same, a wrong version may need it. */
  caution: string | null;
  /** True when nothing can be published before the version is another one. */
  isBlocked: boolean;
  /** The button that goes ahead. */
  confirmLabel: string;
}

export interface PublishInput {
  /** The `version` field of the published descriptor. */
  publishedVersion?: string | null;
  /** The `version` field in the draft, which is what the user may have bumped. */
  draftVersion?: string | null;
  /** Did this edit replace a model weight file? */
  weightChanged: boolean;
  /** Versions the model already has, so a suggestion cannot collide with one. */
  existingVersions?: Array<string | null | undefined>;
}

function clean(value: unknown): string {
  return String(value ?? '').trim();
}

/** What to say about a version that does not come after the ones that are out, or null when it does. */
function versionCaution(draft: string, existing: Array<string | null | undefined>): string | null {
  const latest = latestVersion(existing);
  const move = compareVersions(draft, latest);
  if (move === null) {
    return `Version ${draft} cannot be compared with the versions this model already has. Please check that it is the one you mean.`;
  }
  if (move < 0) {
    return `Version ${draft} is LOWER than version ${latest}, which this model already has. Go on only if you mean to correct a wrong version.`;
  }
  return move === 0
    ? `Version ${draft} is the same as version ${latest}, only written in another way. Please check that it is the one you mean.`
    : null;
}

/**
 * The decision, from the two facts that drive it.
 *
 * A MISSING DRAFT VERSION IS NOT A CHANGE. A descriptor with no `version` field, or one this code
 * could not read, must not be treated as "the version changed": that would create a version on
 * every publish of a model that never had one. The comparison is between two cleaned strings, and
 * an empty draft version means unchanged.
 */
export function publishDecision(input: PublishInput): PublishDecision {
  const published = clean(input.publishedVersion);
  const draft = clean(input.draftVersion);
  const versionChanged = draft !== '' && draft !== published;

  if (versionChanged) {
    return {
      action: 'new-version',
      needsConfirmation: true,
      // Rule 2: the recommendations are for the user who has NOT changed a weight file, because
      // they are the one who may not need a new version at all.
      showRecommendations: !input.weightChanged,
      title: 'Publish a new model version?',
      body: `Version ${draft} is published as a new version.${published ? ` Version ${published} stays as it is.` : ''}`,
      caution: published ? versionCaution(draft, [published, ...(input.existingVersions ?? [])]) : null,
      isBlocked: false,
      confirmLabel: `Publish version ${draft}`,
    };
  }

  if (input.weightChanged) {
    const example = nextMajorVersion(published, input.existingVersions);
    return {
      action: 'refuse-until-bumped',
      needsConfirmation: true,
      showRecommendations: false,
      title: 'Publish these changes?',
      body: '',
      caution: 'The weights have changed, so this model needs a higher version number. '
        + `We recommend a new major version${example ? `, for example ${example}` : ''}.`,
      isBlocked: true,
      confirmLabel: 'Publish',
    };
  }

  // IN PLACE, AND IT IS CONFIRMED. Pressing Publish opens a confirmation dialog before anything is uploaded, so nothing
  // publishes by accident. This branch used to return no dialog at all, on the reasoning that a
  // confirmation on every publish trains the user to click through it. What changed is what
  // Publish now DOES: under the hold-until-Publish design it is the single irreversible step for
  // the whole edit, not one of several saves on the way there, and the page offers no undo for it.
  //
  // The dialog it drives is the same one the new-version path uses, so there is
  // one dialog for one Publish, never two. What will change is listed by
  // utils/publishSummary rather than here, because this module knows the version outcome and that
  // one knows the files.
  return {
    action: 'publish-in-place',
    needsConfirmation: true,
    showRecommendations: false,
    title: 'Publish these changes?',
    body: 'Your changes are held in this browser. Publishing uploads them and makes them public.',
    caution: null,
    isBlocked: false,
    confirmLabel: 'Publish',
  };
}
