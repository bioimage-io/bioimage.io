import { applyChange, emptySession, EditSession, PublishedFile } from './editSession';
import { publishSummary, PublishSummaryInput } from './publishSummary';

const MODEL: PublishedFile[] = [
  { path: 'bioimageio.yaml' },
  { path: 'documentation.md' },
  { path: 'cover.png' },
  { path: 'weights.pt' },
];

function stubFile(name: string, size = 10) {
  return { name, size };
}

function session(...changes: Parameters<typeof applyChange>[1][]): EditSession {
  return changes.reduce((s, c) => applyChange(s, c), emptySession());
}

function summarise(s: EditSession, extra: Partial<PublishSummaryInput> = {}) {
  return publishSummary({ session: s, published: MODEL, target: 'in-place', ...extra });
}

describe('publishSummary, what the confirmation dialog claims', () => {
  it('is null when nothing is held, so the dialog cannot open on an empty list', () => {
    expect(summarise(emptySession())).toBeNull();
  });

  it('is null when the only held change is a delete of a file the model does not have', () => {
    // Reachable: add a file in the browser, then remove it again before publishing. Nothing on
    // the published model changes, so there is nothing to confirm.
    const s = session({ kind: 'delete', path: 'scratch.txt' });
    expect(summarise(s)).toBeNull();
  });

  it('counts an edit to a published file as changed, not added', () => {
    const s = session({ kind: 'edit', path: 'documentation.md', content: 'new text' });
    const out = summarise(s)!;
    expect(out.changed).toEqual(['documentation.md']);
    expect(out.added).toEqual([]);
    expect(out.fileCount).toBe(1);
  });

  it('counts an edit to a path the model does not have as added', () => {
    const s = session({ kind: 'edit', path: 'notes.md', content: 'hello' });
    const out = summarise(s)!;
    expect(out.added).toEqual(['notes.md']);
    expect(out.changed).toEqual([]);
  });

  // THE CASE THE CLASSIFICATION EXISTS FOR. A user replacing the cover drops a file called
  // cover.png, which arrives as `add`. Calling it "added" would tell them the model is gaining a
  // file when it is losing its current cover.
  it('counts a dropped file whose name the model already has as changed', () => {
    const s = session({ kind: 'add', path: 'cover.png', file: stubFile('cover.png') });
    const out = summarise(s)!;
    expect(out.changed).toEqual(['cover.png']);
    expect(out.added).toEqual([]);
  });

  it('counts a dropped file with a new name as added', () => {
    const s = session({ kind: 'add', path: 'extra-cover.png', file: stubFile('extra-cover.png') });
    const out = summarise(s)!;
    expect(out.added).toEqual(['extra-cover.png']);
    expect(out.changed).toEqual([]);
  });

  it('counts a replace of a published file as changed', () => {
    const s = session({ kind: 'replace', path: 'weights.pt', file: stubFile('weights.pt', 1e9) });
    expect(summarise(s)!.changed).toEqual(['weights.pt']);
  });

  it('counts a delete of a published file as removed', () => {
    const s = session({ kind: 'delete', path: 'cover.png' });
    const out = summarise(s)!;
    expect(out.removed).toEqual(['cover.png']);
    expect(out.changed).toEqual([]);
    expect(out.added).toEqual([]);
  });

  it('reports a rename as a rename, with both paths', () => {
    const s = session({ kind: 'rename', path: 'rdf.yaml', to: 'bioimageio.yaml' });
    const out = summarise(s)!;
    expect(out.renamed).toEqual([{ from: 'rdf.yaml', to: 'bioimageio.yaml' }]);
    expect(out.groups.map((g) => g.paths)).toContainEqual(['rdf.yaml to bioimageio.yaml']);
  });

  it('adds up every kind into one file count', () => {
    const s = session(
      { kind: 'edit', path: 'documentation.md', content: 'x' },
      { kind: 'add', path: 'extra.png', file: stubFile('extra.png') },
      { kind: 'delete', path: 'cover.png' },
      { kind: 'rename', path: 'rdf.yaml', to: 'bioimageio.yaml' },
    );
    const out = summarise(s)!;
    expect(out.fileCount).toBe(4);
    expect(out.added).toEqual(['extra.png']);
    expect(out.changed).toEqual(['documentation.md']);
    expect(out.removed).toEqual(['cover.png']);
    expect(out.renamed).toHaveLength(1);
  });

  it('sorts each group so two runs of the same edit read the same', () => {
    const s = session(
      { kind: 'edit', path: 'zeta.md', content: 'x' },
      { kind: 'edit', path: 'alpha.md', content: 'y' },
    );
    expect(summarise(s)!.added).toEqual(['alpha.md', 'zeta.md']);
  });
});

describe('publishSummary, the words', () => {
  const oneEdit = session({ kind: 'edit', path: 'documentation.md', content: 'x' });

  it('pluralises a single file as "1 file"', () => {
    expect(summarise(oneEdit)!.groups[0].label).toBe('1 file changed');
  });

  it('pluralises two files as "2 files"', () => {
    const s = session(
      { kind: 'edit', path: 'documentation.md', content: 'x' },
      { kind: 'edit', path: 'cover.png', content: 'y' },
    );
    expect(summarise(s)!.groups[0].label).toBe('2 files changed');
  });

  it('leaves out the groups with nothing in them', () => {
    const labels = summarise(oneEdit)!.groups.map((g) => g.label);
    expect(labels).toEqual(['1 file changed']);
  });

  it('lists added, then changed, then removed, then renamed', () => {
    const s = session(
      { kind: 'rename', path: 'rdf.yaml', to: 'bioimageio.yaml' },
      { kind: 'delete', path: 'cover.png' },
      { kind: 'edit', path: 'documentation.md', content: 'x' },
      { kind: 'add', path: 'extra.png', file: stubFile('extra.png') },
    );
    expect(summarise(s)!.groups.map((g) => g.label)).toEqual([
      '1 file added', '1 file changed', '1 file removed', '1 file renamed',
    ]);
  });

  it('says the in-place publish replaces the version people are using, and names it', () => {
    const out = summarise(oneEdit, { versionName: '0.1.0' })!;
    expect(out.targetLine).toContain('version 0.1.0');
    expect(out.targetLine).toContain('replace what is there');
  });

  it('leaves the version out rather than printing a placeholder when it is not known', () => {
    const out = summarise(oneEdit, { versionName: null })!;
    expect(out.targetLine).toContain('the version people are using now');
    expect(out.targetLine).not.toMatch(/null|undefined|version\s*\./);
  });

  it('treats a blank version name as not known', () => {
    const out = summarise(oneEdit, { versionName: '   ' })!;
    expect(out.targetLine).toBe(summarise(oneEdit, { versionName: null })!.targetLine);
  });

  it('says a new version is new and that the current one stays', () => {
    const out = summarise(oneEdit, { target: 'new-version', versionName: '0.2.0' })!;
    expect(out.targetLine).toContain('new version, 0.2.0');
    expect(out.targetLine).toContain('stays where it is');
    expect(out.targetLine).not.toContain('replace what is there');
  });

  it('says plainly that there is no undo from this page', () => {
    expect(summarise(oneEdit)!.cannotUndoLine).toBe('This cannot be undone from this page.');
  });

  // THE REPOSITORY'S PUNCTUATION RULE, asserted here rather than left to the repo-wide checker,
  // because every string this module returns renders in a dialog.
  it('uses no em dash, en dash or semicolon in anything it returns', () => {
    const s = session(
      { kind: 'edit', path: 'documentation.md', content: 'x' },
      { kind: 'add', path: 'extra.png', file: stubFile('extra.png') },
      { kind: 'delete', path: 'cover.png' },
      { kind: 'rename', path: 'rdf.yaml', to: 'bioimageio.yaml' },
    );
    const strings: string[] = [];
    for (const target of ['in-place', 'new-version'] as const) {
      for (const versionName of [null, '0.2.0']) {
        const out = publishSummary({ session: s, published: MODEL, target, versionName })!;
        strings.push(out.targetLine, out.cannotUndoLine, ...out.groups.map((g) => g.label));
      }
    }
    // A control: the assertion below can fail, so a pass means the strings were really read.
    expect(strings.length).toBeGreaterThan(10);
    for (const text of strings) {
      expect(text).not.toContain('—');
      expect(text).not.toContain('–');
      expect(text).not.toContain(';');
    }
  });
});
