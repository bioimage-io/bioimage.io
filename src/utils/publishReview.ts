import type { EditSession } from './editSession';
import type { FileStates } from './listArtifactFiles';
import { isInternalArtifactFile } from './internalFiles';

/** One row of the review: a file as it is now, and as the publish would leave it. */
export interface ReviewFile {
  path: string;
  status: 'added' | 'changed' | 'removed' | 'unchanged';
  isText: boolean;
  /** In bytes. Null when the file is not there, or when the server did not say. */
  sizeBefore: number | null;
  sizeAfter: number | null;
  /** What is sent, for a text. */
  after: string | Blob | null;
  note?: string;
}

/** Up to this size the lines of a text are compared without being asked for. Larger ones would hold up the page. */
export const COMPARE_AT_ONCE_BYTES = 500_000;
/** Up to this size the checksum of a file is worked out before the question. A larger one takes too long for that. */
export const CHECKSUM_AT_ONCE_BYTES = 20 * 1024 * 1024;
/** Stands in the yaml of the review where the checksum of a larger file will be. */
export const CHECKSUM_LATER = '(worked out during the publish)';

const sizeIn = (states: FileStates, path: string): number | null => {
  const size = Number.parseInt(states[path] ?? '', 10);
  return Number.isNaN(size) ? null : size;
};

export interface ReviewInput {
  session: EditSession;
  /** Every file as it is before the publish. */
  states: FileStates;
  descriptorPath: string;
  /** The yaml as it is before the publish, and as it is sent. Null when the model has none. */
  descriptorBefore: string | null;
  descriptorAfter: string | null;
  isTextFile: (path: string) => boolean;
  /** For a new version, which is a package of its own: the files that stay the same are listed as well, at the end. */
  withUnchanged?: boolean;
}

/** Every file this publish changes, the yaml first and the others by name. */
export function reviewFiles({ session, states, descriptorPath, descriptorBefore, descriptorAfter, isTextFile, withUnchanged = false }: ReviewInput): ReviewFile[] {
  const files: ReviewFile[] = [];
  const typed = session.changes[descriptorPath];
  if (descriptorAfter !== null && (typed || descriptorAfter !== descriptorBefore)) {
    const notes = [
      !typed || (typed.kind === 'edit' && typed.content !== descriptorAfter)
        ? 'It names the checksums of the other files, and they are brought up to date.' : '',
      descriptorAfter.includes(CHECKSUM_LATER) ? 'The checksum of a large file is worked out during the publish.' : '',
    ].filter(Boolean);
    files.push({
      path: descriptorPath,
      status: descriptorBefore === null ? 'added' : 'changed',
      isText: true,
      sizeBefore: sizeIn(states, descriptorPath),
      sizeAfter: new Blob([descriptorAfter]).size,
      after: descriptorAfter,
      ...(notes.length > 0 ? { note: notes.join(' ') } : {}),
    });
  }
  const others: ReviewFile[] = [];
  for (const change of Object.values(session.changes)) {
    if (change.path === descriptorPath && descriptorAfter !== null) continue;
    const before = change.path in states;
    const base = { path: change.path, isText: isTextFile(change.path), sizeBefore: sizeIn(states, change.path) };
    if (change.kind === 'delete') {
      if (before) others.push({ ...base, status: 'removed', sizeAfter: null, after: null });
    } else if (change.kind === 'rename') {
      others.push({ ...base, status: 'removed', sizeAfter: null, after: null, note: `Renamed to ${change.to}.` });
      others.push({ ...base, path: change.to, status: 'added', isText: false, sizeAfter: base.sizeBefore, sizeBefore: null, after: null, note: `Renamed from ${change.path}.` });
    } else {
      const after = change.kind === 'edit' ? change.content : change.file as unknown as Blob;
      others.push({
        ...base,
        status: before ? 'changed' : 'added',
        sizeAfter: typeof after === 'string' ? new Blob([after]).size : after.size,
        after,
      });
    }
  }
  const byName = (a: { path: string }, b: { path: string }) => (a.path < b.path ? -1 : 1);
  const changed = [...files, ...others.sort(byName)];
  if (!withUnchanged) return changed;
  const listed = new Set(changed.map(({ path }) => path));
  const unchanged = Object.keys(states).filter((path) => !listed.has(path) && !isInternalArtifactFile(path)).map((path): ReviewFile => {
    const size = sizeIn(states, path);
    return { path, status: 'unchanged', isText: isTextFile(path), sizeBefore: size, sizeAfter: size, after: null };
  });
  return [...changed, ...unchanged.sort(byName)];
}

export const isLargeText = ({ isText, sizeBefore, sizeAfter }: ReviewFile): boolean =>
  isText && Math.max(sizeBefore ?? 0, sizeAfter ?? 0) > COMPARE_AT_ONCE_BYTES;
