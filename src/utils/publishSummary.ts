/**
 * What a publish is about to change, in the words the confirmation dialog shows.
 *
 * Pressing Publish opens a confirmation
 * dialog BEFORE anything is uploaded, it lists what will change (files added, changed, removed,
 * and whether this is an in-place publish or a new version), and it says that this cannot be
 * undone from the page. Where the new-version dialog already appears, the confirmation is folded
 * into it, so a user never answers two dialogs for one Publish.
 *
 * WHY IT IS A MODULE. The list is the only thing standing between a user and an irreversible
 * publish, so what it claims has to be true of what the save will actually do, and "true" here is
 * a property of a mapping from held changes to sentences. That is testable; the same logic written
 * inline in a 4000-line component is checkable only by opening the page with the right model in
 * the right state, which is the expensive thing.
 *
 * IT CLASSIFIES AGAINST THE PUBLISHED FILE LIST, NOT AGAINST THE CHANGE KIND ALONE. A dropped file
 * arrives as `add` whether or not the model already has that path, and a user who replaces an
 * existing cover by dropping a file with the same name is CHANGING it, not adding it. Reading the
 * published paths is what makes the sentence match what the user will see afterwards.
 *
 * Pure: no Hypha, no React, no clock.
 */
import { EditSession, PublishedFile } from './editSession';

export type PublishTargetKind = 'in-place' | 'new-version';

export interface PublishSummaryInput {
  session: EditSession;
  /** Every file the published version currently has. The baseline every change is measured against. */
  published: ReadonlyArray<PublishedFile>;
  target: PublishTargetKind;
  /**
   * The version this publish writes into: the published version's name for an in-place publish,
   * or the name the new version will carry. Null when it cannot be named, and then the sentence
   * leaves it out rather than printing a placeholder.
   */
  versionName?: string | null;
}

/** One line of the list, with the paths it covers so the dialog can show them. */
export interface PublishGroup {
  label: string;
  paths: string[];
}

export interface PublishSummary {
  /** Paths the model does not have yet. */
  added: string[];
  /** Paths it has, whose bytes or text change. */
  changed: string[];
  /** Paths it has, that go away. */
  removed: string[];
  renamed: Array<{ from: string; to: string }>;
  /** How many files this publish touches. Zero means there is nothing to publish. */
  fileCount: number;
  /** The list the dialog renders, in a fixed order, with empty groups left out. */
  groups: PublishGroup[];
  /** Which version the changes land in, and what that costs the current one. */
  targetLine: string;
  /** The warning, in one sentence. */
  cannotUndoLine: string;
}

/**
 * What a publish would do, or null when it would do nothing.
 *
 * NULL IS A GUARD AND NOT A CONVENIENCE. A confirmation dialog that lists no changes tells the
 * user nothing and still has a button that publishes, which is the accident this exists to
 * prevent. The caller shows the dialog only for a non-null summary, so "is there anything to
 * publish" has one answer in one place rather than one per call site.
 */
export function publishSummary(input: PublishSummaryInput): PublishSummary | null {
  const { session, published, target } = input;
  const publishedPaths = new Set(published.map((f) => f.path));

  const added: string[] = [];
  const changed: string[] = [];
  const removed: string[] = [];
  const renamed: Array<{ from: string; to: string }> = [];

  for (const change of Object.values(session.changes)) {
    switch (change.kind) {
      case 'delete':
        // A DELETE OF A PATH THE MODEL DOES NOT HAVE CHANGES NOTHING, so it is not listed. This
        // is reachable: a user can add a file in the browser and then remove it again before
        // publishing. Listing it would promise the reader that a file they can see on the model
        // is about to disappear, which is false.
        if (publishedPaths.has(change.path)) removed.push(change.path);
        break;
      case 'rename':
        renamed.push({ from: change.path, to: change.to });
        break;
      case 'edit':
      case 'add':
      case 'replace':
        if (publishedPaths.has(change.path)) changed.push(change.path);
        else added.push(change.path);
        break;
      default:
        break;
    }
  }

  added.sort();
  changed.sort();
  removed.sort();
  renamed.sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));

  const fileCount = added.length + changed.length + removed.length + renamed.length;
  if (fileCount === 0) return null;

  const groups: PublishGroup[] = [];
  if (added.length) groups.push({ label: `${countFiles(added.length)} added`, paths: added });
  if (changed.length) groups.push({ label: `${countFiles(changed.length)} changed`, paths: changed });
  if (removed.length) groups.push({ label: `${countFiles(removed.length)} removed`, paths: removed });
  if (renamed.length) {
    groups.push({
      label: `${countFiles(renamed.length)} renamed`,
      paths: renamed.map((r) => `${r.from} to ${r.to}`),
    });
  }

  return {
    added,
    changed,
    removed,
    renamed,
    fileCount,
    groups,
    targetLine: targetLine(target, input.versionName ?? null),
    // THE WORDING IS "FROM THIS PAGE" AND THAT PRECISION IS THE POINT. A published version can
    // still be dealt with by a maintainer through other routes, so claiming it can never be
    // undone would be false. What the user needs to know is that there is no undo HERE, which is
    // what has to be said.
    cannotUndoLine: 'This cannot be undone from this page.',
  };
}

function countFiles(n: number): string {
  return n === 1 ? '1 file' : `${n} files`;
}

function targetLine(target: PublishTargetKind, versionName: string | null): string {
  const named = versionName !== null && versionName.trim() !== '' ? versionName.trim() : null;
  if (target === 'new-version') {
    return named
      ? `They are published as a new version, ${named}. The version people have already downloaded `
        + 'and cited stays where it is.'
      : 'They are published as a new version of this model. The version people have already '
        + 'downloaded and cited stays where it is.';
  }
  return named
    ? `They are published into version ${named}, the one people are using now, and replace what is `
      + 'there.'
    : 'They are published into the version people are using now, and replace what is there.';
}
