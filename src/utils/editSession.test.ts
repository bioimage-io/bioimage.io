import {
  emptySession, applyChange, revertPath, undo, redo, discardAll,
  hasChanges, canUndo, canRedo, resultingPaths, inMemoryBytesOver,
  HISTORY_LIMIT, Change, FileLike, textContents, typeText, withFoldersOpened,
} from './editSession';

const file = (name: string, size = 10): FileLike => ({ name, size });
const edit = (path: string, content: string): Change => ({ kind: 'edit', path, content });

describe('the five change kinds the design names', () => {
  // The map this replaces was {[path]: string}, which could express only the first of these.
  it('holds a text edit, an add, a replace, a rename and a delete', () => {
    let s = emptySession();
    s = applyChange(s, edit('rdf.yaml', 'name: x'));
    s = applyChange(s, { kind: 'add', path: 'extra.png', file: file('extra.png') });
    s = applyChange(s, { kind: 'replace', path: 'weights.pt', file: file('weights.pt') });
    s = applyChange(s, { kind: 'rename', path: 'old.md', to: 'new.md' });
    s = applyChange(s, { kind: 'delete', path: 'stale.txt' });
    expect(Object.keys(s.changes).sort())
      .toEqual(['extra.png', 'old.md', 'rdf.yaml', 'stale.txt', 'weights.pt']);
    expect(s.changes['stale.txt'].kind).toBe('delete');
  });

  // THE REASON A DELETE IS A KIND AND NOT AN EMPTY STRING. In the old map an absent key meant
  // "unchanged", so a delete had nowhere to live, and an empty value would upload an empty file.
  it('a delete is distinguishable from an edit to empty text', () => {
    const deleted = applyChange(emptySession(), { kind: 'delete', path: 'a.txt' });
    const emptied = applyChange(emptySession(), edit('a.txt', ''));
    expect(deleted.changes['a.txt'].kind).toBe('delete');
    expect(emptied.changes['a.txt'].kind).toBe('edit');
    expect(deleted.changes['a.txt']).not.toEqual(emptied.changes['a.txt']);
  });

  // A File is a handle, so holding it costs nothing. This asserts the session never reads it.
  it('an added file is held BY REFERENCE, so nothing is read into memory', () => {
    const big = file('weights.pt', 4_000_000_000);
    const s = applyChange(emptySession(), { kind: 'add', path: 'weights.pt', file: big });
    const held = s.changes['weights.pt'];
    expect(held.kind).toBe('add');
    // The same object, not a copy and not bytes.
    expect(held.kind === 'add' && held.file).toBe(big);
    expect(inMemoryBytesOver(s, 200 * 1024 * 1024)).toEqual([]);
  });

  it('only a text edit can exceed the in-memory threshold', () => {
    let s = applyChange(emptySession(), edit('big.md', 'x'.repeat(500)));
    s = applyChange(s, { kind: 'add', path: 'huge.pt', file: file('huge.pt', 9e9) });
    expect(inMemoryBytesOver(s, 100)).toEqual(['big.md']);
    expect(inMemoryBytesOver(s, 1000)).toEqual([]);
  });
});

describe('undo and redo', () => {
  it('undoes three steps and redoes one', () => {
    let s = emptySession();
    s = applyChange(s, edit('a', '1'));
    s = applyChange(s, edit('b', '2'));
    s = applyChange(s, edit('c', '3'));
    s = applyChange(s, edit('d', '4'));
    expect(Object.keys(s.changes).sort()).toEqual(['a', 'b', 'c', 'd']);

    s = undo(undo(undo(s)));
    expect(Object.keys(s.changes).sort()).toEqual(['a']);

    s = redo(s);
    expect(Object.keys(s.changes).sort()).toEqual(['a', 'b']);
  });

  it('keeps at least the 30 steps the design asks for', () => {
    let s = emptySession();
    for (let i = 0; i < 40; i += 1) s = applyChange(s, edit(`f${i}`, 'x'));
    for (let i = 0; i < 30; i += 1) s = undo(s);
    // 40 changes, 30 undone, so 10 remain. If the history were shorter than 30 this would hold
    // more than 10, because the early steps would have been dropped.
    expect(Object.keys(s.changes)).toHaveLength(10);
    expect(HISTORY_LIMIT).toBeGreaterThanOrEqual(30);
  });

  it('a new change clears the redo stack, so an undone branch is not reachable', () => {
    let s = applyChange(applyChange(emptySession(), edit('a', '1')), edit('b', '2'));
    s = undo(s);
    expect(canRedo(s)).toBe(true);
    s = applyChange(s, edit('c', '3'));
    expect(canRedo(s)).toBe(false);
    expect(Object.keys(s.changes).sort()).toEqual(['a', 'c']);
  });

  it('undo at the start and redo at the end are no-ops, not crashes', () => {
    const empty = emptySession();
    expect(undo(empty)).toBe(empty);
    expect(redo(empty)).toBe(empty);
    expect(canUndo(empty)).toBe(false);
  });

  // MONACO FIRES A CHANGE FOR TEXT THAT ENDS UP IDENTICAL. Without this, one word typed and
  // corrected would spend the whole history, and three steps back would land somewhere
  // the user never was.
  it('re-recording identical content is not a history step', () => {
    let s = applyChange(emptySession(), edit('a', 'same'));
    const after = applyChange(s, edit('a', 'same'));
    expect(after).toBe(s);
    expect(after.past).toHaveLength(1);
  });

  it('CONTROL different content on the same path IS a step', () => {
    const s = applyChange(emptySession(), edit('a', 'one'));
    const after = applyChange(s, edit('a', 'two'));
    expect(after).not.toBe(s);
    expect(after.past).toHaveLength(2);
    expect(undo(after).changes['a']).toEqual(edit('a', 'one'));
  });

  // Two different File objects are two different user actions even if name and size match.
  it('CONTROL picking a different file of the same name IS a step', () => {
    const first = file('cover.png', 100);
    const second = file('cover.png', 100);
    let s = applyChange(emptySession(), { kind: 'replace', path: 'cover.png', file: first });
    s = applyChange(s, { kind: 'replace', path: 'cover.png', file: second });
    expect(s.past).toHaveLength(2);
    const back = undo(s).changes['cover.png'];
    expect(back.kind === 'replace' && back.file).toBe(first);
  });
});

describe('typing', () => {
  const type = (s: ReturnType<typeof emptySession>, texts: string[], start = 0, gap = 100) =>
    texts.reduce((now, text, i) => typeText(now, 'a.md', text, 'as published', start + i * gap), s);

  it('is one step while it goes on, and another one after a pause', () => {
    let s = type(emptySession(), ['o', 'on', 'one']);
    s = type(s, ['one ', 'one t', 'one two'], 5000);
    expect(s.past).toHaveLength(2);
    expect(textContents(undo(s))['a.md']).toBe('one');
    expect(hasChanges(undo(undo(s)))).toBe(false);
    expect(textContents(redo(undo(s)))['a.md']).toBe('one two');
  });

  it('does not push a deleted file out of the history', () => {
    const deleted = applyChange(emptySession(), { kind: 'delete', path: 'keep.txt' });
    let s = type(deleted, Array.from({ length: 600 }, (_, i) => 'x'.repeat(i + 1)));
    expect(s.past.length).toBeLessThan(30);
    while (canUndo(s)) s = undo(s);
    expect(hasChanges(s)).toBe(false);
  });

  it('starts a new step after an undo, and after another change', () => {
    const undone = undo(type(emptySession(), ['one']));
    expect(typeText(undone, 'a.md', 'two', null, 10).past).toHaveLength(1);
    const between = applyChange(type(emptySession(), ['one']), { kind: 'delete', path: 'b' });
    expect(typeText(between, 'a.md', 'one!', null, 200).past).toHaveLength(3);
  });

  it('back to the published text leaves nothing to publish, and that can be undone too', () => {
    const s = type(emptySession(), ['one', 'as published'], 0, 5000);
    expect(hasChanges(s)).toBe(false);
    expect(textContents(undo(s))['a.md']).toBe('one');
  });
});

describe('deleting a folder', () => {
  it('means every file in it, and only those', () => {
    const s = applyChange(emptySession(), { kind: 'delete', path: 'folder' });
    const opened = withFoldersOpened(s, ['folder/a.txt', 'folder/deep/b.txt', 'folder2/c.txt', 'keep.txt']);
    expect(Object.keys(opened.changes).sort()).toEqual(['folder/a.txt', 'folder/deep/b.txt']);
  });
  it('leaves the deletion of a file as it is', () => {
    const s = applyChange(emptySession(), { kind: 'delete', path: 'keep.txt' });
    expect(withFoldersOpened(s, ['keep.txt', 'keep.txt/odd']).changes).toEqual(s.changes);
  });
});

describe('reverting one path', () => {
  it('returns that path to published and leaves the others', () => {
    let s = applyChange(applyChange(emptySession(), edit('a', '1')), edit('b', '2'));
    s = revertPath(s, 'a');
    expect(Object.keys(s.changes)).toEqual(['b']);
    expect(undo(s).changes['a']).toEqual(edit('a', '1'));
  });

  // A full history plus stray reverts was the way a real edit could be pushed out of reach.
  it('CONTROL reverting an unchanged path consumes no history step', () => {
    const s = applyChange(emptySession(), edit('a', '1'));
    const after = revertPath(s, 'never-touched');
    expect(after).toBe(s);
  });
});

describe('discard', () => {
  it('clears the changes AND the history, so Discard cannot be undone', () => {
    let s = applyChange(applyChange(emptySession(), edit('a', '1')), edit('b', '2'));
    s = discardAll();
    expect(hasChanges(s)).toBe(false);
    expect(canUndo(s)).toBe(false);
    expect(canRedo(s)).toBe(false);
  });
});

describe('what the model will look like after Save', () => {
  const published = [{ path: 'rdf.yaml' }, { path: 'doc.md' }, { path: 'weights.pt' }];

  it('adds, deletes and renames are reflected; an edit does not change the path set', () => {
    let s = applyChange(emptySession(), edit('rdf.yaml', 'name: x'));
    s = applyChange(s, { kind: 'add', path: 'cover.png', file: file('cover.png') });
    s = applyChange(s, { kind: 'delete', path: 'doc.md' });
    s = applyChange(s, { kind: 'rename', path: 'weights.pt', to: 'weights/model.pt' });
    expect(resultingPaths(published, s)).toEqual(['cover.png', 'rdf.yaml', 'weights/model.pt']);
  });

  it('CONTROL with no changes the paths are exactly the published ones', () => {
    expect(resultingPaths(published, emptySession())).toEqual(['doc.md', 'rdf.yaml', 'weights.pt']);
  });

  // The case this exists for: a rename or delete can leave the descriptor naming a missing file,
  // and the caller needs the resulting set to notice.
  it('a renamed file is gone from its old path, which is how a dangling reference is caught', () => {
    const s = applyChange(emptySession(), { kind: 'rename', path: 'weights.pt', to: 'w2.pt' });
    expect(resultingPaths(published, s)).not.toContain('weights.pt');
    expect(resultingPaths(published, s)).toContain('w2.pt');
  });
});

describe('immutability, because the component will hold these in React state', () => {
  it('applying a change does not mutate the session it was given', () => {
    const before = applyChange(emptySession(), edit('a', '1'));
    const snapshot = JSON.stringify(before.changes);
    applyChange(before, edit('b', '2'));
    undo(before);
    revertPath(before, 'a');
    expect(JSON.stringify(before.changes)).toBe(snapshot);
  });
});

describe('textContents, the view the component reads', () => {
  it('gives the held text for edited files', () => {
    let s = applyChange(emptySession(), edit('a.md', '# a'));
    s = applyChange(s, edit('b.yaml', 'name: b'));
    expect(textContents(s)).toEqual({ 'a.md': '# a', 'b.yaml': 'name: b' });
  });

  // A caller asking "what text does this path hold" must get nothing for a change that has no
  // text, rather than something that looks like content.
  it('omits adds, replaces, renames and deletes, which have no text', () => {
    let s = applyChange(emptySession(), { kind: 'add', path: 'new.png', file: file('new.png') });
    s = applyChange(s, { kind: 'replace', path: 'w.pt', file: file('w.pt') });
    s = applyChange(s, { kind: 'rename', path: 'old.md', to: 'new.md' });
    s = applyChange(s, { kind: 'delete', path: 'gone.txt' });
    expect(textContents(s)).toEqual({});
  });

  it('CONTROL an empty session yields an empty map, not undefined', () => {
    expect(textContents(emptySession())).toEqual({});
  });

  // The component tests `map[path]` for truthiness in places, so an edit to empty text must still
  // appear as a key rather than vanishing from the view.
  it('an edit to empty text is still present as a key', () => {
    const s = applyChange(emptySession(), edit('a.md', ''));
    expect(Object.keys(textContents(s))).toEqual(['a.md']);
    expect(textContents(s)['a.md']).toBe('');
  });

  it('follows undo, because it is derived and not stored', () => {
    const s = applyChange(applyChange(emptySession(), edit('a', '1')), edit('a', '2'));
    expect(textContents(s)['a']).toBe('2');
    expect(textContents(undo(s))['a']).toBe('1');
  });
});
