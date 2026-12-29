/** The `staging` of an artifact, as reading it with version 'stage' gives it. */
export type Staging = ReadonlyArray<{ path?: string; _remove?: boolean; _intent?: string }> | null | undefined;

/**
 * May the server be asked to delete this file?
 *
 * In a new version that is being prepared, only when the file is in it. Asked for one that is not there,
 * the server says yes and deletes the file from the PUBLISHED version with the next commit. That is not a
 * rare state: a second click, a second tab, or another try after a lost answer all ask for a file that is
 * gone already. In every other state the delete is about the version it is meant for.
 */
export function canRemoveFile(staging: Staging, path: string): boolean {
  return !isPreparingNew(staging) || isInPreparedVersion(staging, path);
}

const isPreparingNew = (staging: Staging) => (staging ?? []).some((entry) => entry._intent === 'new_version');

/** Is a new version being prepared, and is this file in it? */
export function isInPreparedVersion(staging: Staging, path: string): boolean {
  return isPreparingNew(staging) && (staging ?? []).some((entry) => entry.path === path && !entry._remove);
}
