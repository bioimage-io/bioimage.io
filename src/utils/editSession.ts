/**
 * The edits a user has made to a published model in the BROWSER, before Save.
 *
 * WHY THIS IS A MODULE AND NOT MORE STATE IN Edit.tsx. The component is 4066 lines and already
 * held edits in a `{[path]: string}` map. That map cannot express four of the five change kinds
 * an edit needs, and it has two faults that only show up in a browser:
 *
 *   IT CANNOT HOLD A LARGE FILE. The values are strings, so a dropped weight file has to be read
 *   into memory to go in the map. A multi-GB weight then costs that much RAM, which the design
 *   explicitly forbids. A `File` is a handle to bytes on the user's disk and costs nothing until
 *   read, so an added or replaced file is stored AS the File and streamed at Save.
 *
 *   IT CANNOT SAY "DELETED". An absent key means "unchanged", so there is nowhere to record that
 *   the user removed a file. Deleting by writing an empty string would upload an empty file.
 *
 * So a change is a tagged record rather than a string, and the session is the map of them plus an
 * undo/redo history. Everything here is pure: no Hypha, no React, no clock. That is what lets the
 * decision table be tested, and the component is left to carry it out.
 */

/** A file as the published model has it, which is the state an edit is measured against. */
export interface PublishedFile {
  path: string;
}

/** One change to one path. The `kind` is what Save and undo both switch on. */
export type Change =
  /** A text file edited in memory. `content` is the whole new text. */
  | { kind: 'edit'; path: string; content: string }
  /** A file that did not exist, added by reference. `file` is a browser File, not its bytes. */
  | { kind: 'add'; path: string; file: FileLike }
  /** An existing file whose bytes are replaced, by reference. */
  | { kind: 'replace'; path: string; file: FileLike }
  /** A file moved to a new path. `path` is the ORIGINAL, `to` the new one. */
  | { kind: 'rename'; path: string; to: string }
  /** A file removed. Nothing is uploaded; Save tells the server to drop it. */
  | { kind: 'delete'; path: string };

/**
 * The part of a browser File this module needs.
 *
 * Declared structurally rather than as the DOM `File` so these tests run under Node without a DOM,
 * and so a caller can pass a stub. `size` is kept because the design wants a warning only when
 * something would really be read into memory, and that decision needs the size without reading it.
 */
export interface FileLike {
  name: string;
  size: number;
}

export interface EditSession {
  /** Changes by the path they apply to, newest wins. */
  readonly changes: Readonly<Record<string, Change>>;
  /** Past states, oldest first. The last entry is what one undo returns to. */
  readonly past: ReadonlyArray<Readonly<Record<string, Change>>>;
  /** States undone, for redo. Cleared by any new change. */
  readonly future: ReadonlyArray<Readonly<Record<string, Change>>>;
  /** The typing that is going on, when the last step was typing. What follows soon joins that step. */
  readonly typing?: { path: string; since: number; last: number };
}

/**
 * How many steps of history to keep.
 *
 * The design says "at least 30". The cap exists because each entry is a snapshot of the change
 * map, and an unbounded history on a page someone leaves open all day grows without a reason to
 * stop. A step of typing is a few seconds long, so this is at least several minutes of typing without
 * a pause.
 */
export const HISTORY_LIMIT = 200;

/** Typing goes on as one step until there is a pause, or until the step gets too long to take back at once. */
const TYPING_PAUSE_MS = 1000;
const TYPING_STEP_MS = 3000;

export function emptySession(): EditSession {
  return { changes: {}, past: [], future: [] };
}

/** Is there anything to lose by leaving, or to send at Save? */
export function hasChanges(s: EditSession): boolean {
  return Object.keys(s.changes).length > 0;
}

export function canUndo(s: EditSession): boolean {
  return s.past.length > 0;
}

export function canRedo(s: EditSession): boolean {
  return s.future.length > 0;
}

/**
 * Record a change, pushing the previous state onto the history.
 *
 * A NEW CHANGE CLEARS THE REDO STACK, which is what every editor does: once you branch off an
 * undone state, the states you had undone are no longer reachable from where you are.
 *
 * The history is only pushed when the change actually CHANGES something. Monaco fires a change
 * event for an edit that restores the previous text, so an edit whose content equals what is already
 * recorded is a no-op rather than a history step.
 */
export function applyChange(s: EditSession, change: Change): EditSession {
  const existing = s.changes[change.path];
  if (existing && sameChange(existing, change)) return s;

  const next: Record<string, Change> = { ...s.changes, [change.path]: change };
  return {
    changes: next,
    past: [...s.past, s.changes].slice(-HISTORY_LIMIT),
    future: [],
  };
}

/**
 * Drop the change on one path, as a history step.
 *
 * This is "revert this file", not "delete this file": it returns the path to its published state.
 * Reverting a path that carries no change is a no-op and does NOT consume a history step, so a
 * stray revert cannot push a real edit out of a full history.
 */
export function revertPath(s: EditSession, path: string): EditSession {
  if (!s.changes[path]) return s;
  const next = { ...s.changes };
  delete next[path];
  return {
    changes: next,
    past: [...s.past, s.changes].slice(-HISTORY_LIMIT),
    future: [],
  };
}

/**
 * Text typed into a file. What is typed without a pause is one step, so that undo takes back a phrase
 * and not a letter, and typing does not push a deleted file out of the history.
 *
 * `published` is the text the model has. Typed back to it, the file is not changed any more.
 */
export function typeText(s: EditSession, path: string, content: string, published: string | null, now: number): EditSession {
  const after = content === published
    ? revertPath(s, path)
    : applyChange(s, { kind: 'edit', path, content });
  if (after === s) return s;
  const { typing } = s;
  const goesOn = typing?.path === path && s.future.length === 0
    && now - typing.last < TYPING_PAUSE_MS && now - typing.since < TYPING_STEP_MS;
  return goesOn
    ? { ...s, changes: after.changes, typing: { ...typing!, last: now } }
    : { ...after, typing: { path, since: now, last: now } };
}

/**
 * The deletion of a folder as the deletion of every file in it.
 *
 * The page shows a folder as one entry and the server only knows files.
 */
export function withFoldersOpened(s: EditSession, paths: ReadonlyArray<string>): EditSession {
  const changes: Record<string, Change> = {};
  for (const change of Object.values(s.changes)) {
    const inside = change.kind === 'delete' && !paths.includes(change.path)
      ? paths.filter((path) => path.startsWith(`${change.path}/`))
      : [];
    if (inside.length === 0) changes[change.path] = change;
    inside.forEach((path) => { changes[path] = s.changes[path] ?? { kind: 'delete', path }; });
  }
  return { ...s, changes };
}

export function undo(s: EditSession): EditSession {
  if (!canUndo(s)) return s;
  const previous = s.past[s.past.length - 1];
  return {
    changes: previous,
    past: s.past.slice(0, -1),
    future: [s.changes, ...s.future].slice(0, HISTORY_LIMIT),
  };
}

export function redo(s: EditSession): EditSession {
  if (!canRedo(s)) return s;
  const [next, ...rest] = s.future;
  return {
    changes: next,
    past: [...s.past, s.changes].slice(-HISTORY_LIMIT),
    future: rest,
  };
}

/**
 * Throw everything away.
 *
 * Returns a fresh session rather than clearing in place, and deliberately drops the history too:
 * Discard is not an edit, so being able to undo it would make "nothing on Hypha to undo" false in
 * the only sense the user cares about.
 */
export function discardAll(): EditSession {
  return emptySession();
}

function sameChange(a: Change, b: Change): boolean {
  if (a.kind !== b.kind) return false;
  if (a.kind === 'edit' && b.kind === 'edit') return a.content === b.content;
  if (a.kind === 'rename' && b.kind === 'rename') return a.to === b.to;
  if ((a.kind === 'add' || a.kind === 'replace') && (b.kind === 'add' || b.kind === 'replace')) {
    // Two different File objects are two different changes even with the same name and size: the
    // user may have picked a different file that happens to match both. Identity is the only
    // honest comparison, and it errs toward recording a step rather than swallowing one.
    return a.file === b.file;
  }
  return a.kind === 'delete' && b.kind === 'delete';
}

/**
 * The paths the model will have after these changes, given what it has now.
 *
 * Used to tell the user what Save will produce, and by the descriptor check: a rename or a delete
 * can leave the descriptor naming a file that will not be there.
 */
export function resultingPaths(published: ReadonlyArray<PublishedFile>, s: EditSession): string[] {
  const paths = new Set(published.map((f) => f.path));
  for (const change of Object.values(s.changes)) {
    if (change.kind === 'delete') paths.delete(change.path);
    else if (change.kind === 'add' || change.kind === 'replace') paths.add(change.path);
    else if (change.kind === 'rename') {
      paths.delete(change.path);
      paths.add(change.to);
    }
  }
  // `Array.from` rather than `[...paths]`: spreading a Set needs downlevelIteration under this
  // project's compiler target, and the type gate reports it as TS2802. The runtime behaviour is
  // the same either way, which is why this only shows up as a type error.
  return Array.from(paths).sort();
}

/**
 * The text content of every edited text file, by path.
 *
 * A VIEW, not the state. The component reads held text in about twenty-five places, all of them
 * expecting `map[path]` to be a string, and the session is the source of truth underneath. Deriving
 * this lets the session carry all five change kinds without retyping every read site, and keeps one
 * source of truth rather than a session plus a parallel map that can drift.
 *
 * Only the `edit` kind appears. An added or replaced file has no text to show (it is a File on
 * disk), and a delete or a rename has no content at all, so a caller asking "what text does this
 * path hold" gets nothing for them, which is the honest answer.
 */
export function textContents(s: EditSession): Record<string, string> {
  const out: Record<string, string> = {};
  for (const change of Object.values(s.changes)) {
    if (change.kind === 'edit') out[change.path] = change.content;
  }
  return out;
}

/**
 * Would carrying out these changes read anything large into memory?
 *
 * Returns the paths that would, which is empty for every change held by reference. Only a text
 * `edit` holds bytes in memory, so only its content length counts. The threshold is the design's:
 * warn about a real in-memory read, not about a dropped file.
 */
export function inMemoryBytesOver(s: EditSession, thresholdBytes: number): string[] {
  const over: string[] = [];
  for (const change of Object.values(s.changes)) {
    if (change.kind === 'edit' && change.content.length > thresholdBytes) over.push(change.path);
  }
  return over.sort();
}
