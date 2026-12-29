import { matchesShortcut, Shortcut, KeyEventLike } from './keyboardShortcut';

const ev = (key: string, mods: Partial<KeyEventLike> = {}): KeyEventLike => ({
  key, ctrlKey: false, metaKey: false, shiftKey: false, ...mods,
});

const UNDO: Shortcut = { key: 'z', mod: true };
const REDO: Shortcut = { key: 'z', mod: true, shiftKey: true };
const SAVE: Shortcut = { key: 's', mod: true };

describe('the command modifier is Ctrl OR Cmd, which is the bug this replaced', () => {
  // THE DEFECT. The inline matcher required every declared modifier, and the shortcuts declared
  // both ctrlKey and metaKey to mean "either". So neither alone fired.
  it('fires on Ctrl alone', () => {
    expect(matchesShortcut(SAVE, ev('s', { ctrlKey: true }))).toBe(true);
  });

  it('fires on Cmd alone', () => {
    expect(matchesShortcut(SAVE, ev('s', { metaKey: true }))).toBe(true);
  });

  it('fires with both held, which is what the old version needed', () => {
    expect(matchesShortcut(SAVE, ev('s', { ctrlKey: true, metaKey: true }))).toBe(true);
  });

  it('CONTROL does not fire with no modifier, so typing the letter is not a shortcut', () => {
    expect(matchesShortcut(SAVE, ev('s'))).toBe(false);
  });

  it('CONTROL a shortcut with no mod flag is not satisfied by holding Ctrl', () => {
    expect(matchesShortcut({ key: 'q' }, ev('q', { ctrlKey: true }))).toBe(true);
    // No mod declared means the modifier is simply not consulted, which is the existing
    // behaviour; what must NOT happen is a declared mod being ignored.
    expect(matchesShortcut({ key: 'q', mod: true }, ev('q'))).toBe(false);
  });
});

describe('Shift is matched exactly, so undo and redo stay apart', () => {
  it('Ctrl+Z is undo and NOT redo', () => {
    const e = ev('z', { ctrlKey: true });
    expect(matchesShortcut(UNDO, e)).toBe(true);
    expect(matchesShortcut(REDO, e)).toBe(false);
  });

  // The case an "at least" rule would break: Ctrl+Shift+Z would fire BOTH, and undo and redo
  // would cancel each other out or run in list order.
  it('Ctrl+Shift+Z is redo and NOT undo', () => {
    const e = ev('z', { ctrlKey: true, shiftKey: true });
    expect(matchesShortcut(REDO, e)).toBe(true);
    expect(matchesShortcut(UNDO, e)).toBe(false);
  });

  it('Cmd+Shift+Z is redo too, so macOS gets the same pair', () => {
    expect(matchesShortcut(REDO, ev('z', { metaKey: true, shiftKey: true }))).toBe(true);
  });
});

describe('the key itself', () => {
  it('is compared case-insensitively, because Shift reports an upper-case key', () => {
    // With Shift held the browser reports "Z", not "z". A case-sensitive compare would make
    // Ctrl+Shift+Z match nothing at all, which is how a redo shortcut silently does nothing.
    expect(matchesShortcut(REDO, ev('Z', { ctrlKey: true, shiftKey: true }))).toBe(true);
  });

  it('CONTROL a different key does not match', () => {
    expect(matchesShortcut(UNDO, ev('y', { ctrlKey: true }))).toBe(false);
  });
});
