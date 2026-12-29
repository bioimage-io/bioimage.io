/**
 * Who is told that a model has saved changes that are not published.
 *
 * The rule: on bioimage.io a
 * signed-in EDITOR of the model sees the saved, unpublished changes and is told plainly that they
 * are unpublished. An anonymous visitor and a signed-in non-editor see the published model and are
 * told nothing, because to them the unpublished work does not exist.
 *
 * WHY THIS IS A PURE FUNCTION AND NOT A TERNARY IN THE MARKUP. The thing that must never happen is
 * the non-editor branch returning anything at all, and that is a property worth a test with a name.
 * A condition buried in JSX is tested only by somebody opening the page as the right kind of user,
 * which is the one thing that is expensive to do.
 */

/** Said in every notice, once and in the same words: the details are the published ones, a file may not be. */
export const FILES_MAY_BE_CHANGED = 'Some of its files may already be the changed ones.';

export interface UnpublishedChangesNotice {
  /** Short label, the marker itself. */
  heading: string;
  /** What it means for what other people see. */
  body: string;
  /** The link out of the notice, to the other view of the same model. */
  actionLabel: string;
  /** Which version the action switches to. */
  actionTarget: 'staged' | 'published';
  /**
   * What the editor is offered about the staged state itself.
   *
   * Empty for an editor returning to their own saved work, where the offers belong on the edit
   * page they are about to open. Non-empty only when the staged edit was NOT started here, which
   * is the case the design names: a model left staged by an API user or by the old flow, where
   * the editor needs a way to deal with it without first adopting it as their own.
   */
  offers: StagedOffer[];
}

export interface ViewerState {
  /** Is this viewer allowed to edit THIS model? False for anonymous and for a signed-in stranger. */
  canEdit: boolean;
  /** Does the model have an open staged edit on the server? */
  hasStagedEdit: boolean;
  /** Is the page currently showing the staged version rather than the published one? */
  viewingStaged: boolean;
  /**
   * Did THIS browser session start that staged edit?
   *
   * The distinction the design asks for: a model "already found staged" was left that way by
   * something else, an API user or the flow this page used to have, and the editor who opens it
   * has no idea what is in it. That is a different situation from an editor returning to work
   * they saved themselves, and it wants different offers, so it is a separate fact rather than
   * something inferred from `hasStagedEdit`.
   *
   * ABSENT MEANS "CANNOT TELL", AND THEN NOTHING IS CLAIMED. An existing test caught the first
   * version of this treating absent as "not started here", which makes the notice say the changes
   * "were not made in this browser". That is a statement about provenance, and asserting it
   * without knowing can be simply false for an editor who saved them minutes earlier. So the
   * found-staged wording and its offers require an explicit `false`, which pushes the
   * determination to the component, where the fact actually lives.
   */
  startedHere?: boolean;
}

/** What a notice lets the editor do about the staged state, beyond navigating to it. */
export type StagedOffer = 'publish' | 'discard';

/**
 * The notice to show, or null for no notice at all.
 *
 * Null is the correct answer for every non-editor, INCLUDING on a staged URL. Somebody who is not
 * an editor must not learn from this page that unpublished work exists, so a staged view they
 * cannot read is not labelled as one.
 */
export function unpublishedChangesNotice(viewer: ViewerState): UnpublishedChangesNotice | null {
  if (!viewer.canEdit) return null;

  // A STAGED EDIT NOBODY HERE STARTED. The wording cannot say "changes you saved", because the
  // editor did not save them and may never have seen them. Saying so is the point: it is the
  // difference between "your draft is waiting" and "this model was left mid-edit by something
  // else", and only the second one needs to offer a way out.
  const foundStaged = viewer.hasStagedEdit && viewer.startedHere === false;

  if (viewer.viewingStaged) {
    return {
      heading: 'Unpublished changes',
      body: foundStaged
        ? 'You are looking at unpublished changes that were left on this model. They were not '
          + `made in this browser, so check them before publishing. ${FILES_MAY_BE_CHANGED}`
        : 'You are looking at changes you saved but did not publish. People who are not '
          + `editors of this model see the published details instead. ${FILES_MAY_BE_CHANGED}`,
      actionLabel: 'See the published version',
      actionTarget: 'published',
      offers: foundStaged ? ['publish', 'discard'] : [],
    };
  }

  if (!viewer.hasStagedEdit) return null;

  return {
    heading: 'Unpublished changes',
    body: foundStaged
      ? 'This model was left with unpublished changes that were not made in this browser. The '
        + `details on this page are the published ones, which is what everyone else sees. ${FILES_MAY_BE_CHANGED}`
      : 'This model has changes you saved but did not publish. The details on this page are '
        + `the published ones, which is what everyone else sees. ${FILES_MAY_BE_CHANGED}`,
    actionLabel: 'See the unpublished changes',
    actionTarget: 'staged',
    offers: foundStaged ? ['publish', 'discard'] : [],
  };
}
