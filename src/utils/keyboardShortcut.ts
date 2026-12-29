/**
 * Does a key event match a declared shortcut?
 *
 * EXTRACTED BECAUSE THE INLINE VERSION WAS WRONG, and wrong in a way nothing could notice. It was
 * three conditions in an `if` inside a component, and it read:
 *
 *     e.key === s.key && (!s.ctrlKey || e.ctrlKey) && (!s.metaKey || e.metaKey)
 *
 * with the two shortcuts that used it declared `{ ctrlKey: true, metaKey: true }` to mean "Ctrl on
 * Windows and Linux, Cmd on macOS". That shape requires EVERY declared modifier, so it meant Ctrl
 * AND Cmd. Measured on the deployed logic: Ctrl+S alone did not fire, Cmd+S alone did not fire,
 * only Ctrl+Cmd+S did. The same was true of the validate shortcut. Neither had ever worked as
 * intended, and no test existed to say so because the matcher was not reachable from one.
 *
 * So the modifier is now ONE flag whose meaning is an OR, and the matcher is a function with its
 * own cases.
 */

export interface Shortcut {
  /** Lower-case key name, compared case-insensitively against the event. */
  key: string;
  /** The platform command modifier: Ctrl on Windows and Linux, Cmd on macOS. Either satisfies it. */
  mod?: boolean;
  /**
   * Must Shift be down?
   *
   * MATCHED EXACTLY, not "at least". Absent means Shift must NOT be held, which is what keeps
   * Ctrl+Z and Ctrl+Shift+Z apart: with an at-least rule, pressing Ctrl+Shift+Z would fire undo
   * as well as redo and the two would cancel out, or run in whichever order the list happened to
   * be in.
   */
  shiftKey?: boolean;
}

/** The fields of a KeyboardEvent this needs, so the tests need no DOM. */
export interface KeyEventLike {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey?: boolean;
}

export function matchesShortcut(shortcut: Shortcut, event: KeyEventLike): boolean {
  if (event.key.toLowerCase() !== shortcut.key.toLowerCase()) return false;
  if (shortcut.mod && !(event.ctrlKey || event.metaKey)) return false;
  // AltGr is Ctrl and Alt together on Windows, and types letters.
  if (event.altKey) return false;
  if (Boolean(shortcut.shiftKey) !== event.shiftKey) return false;
  return true;
}
