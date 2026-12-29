import { savePlan, saveBlockedBecause, pathsAtRisk, SaveStep } from './savePlan';
import { emptySession, applyChange, Change, FileLike } from './editSession';

const file = (name: string, size = 10): FileLike => ({ name, size });
const edit = (path: string, content: string): Change => ({ kind: 'edit', path, content });
const DESC = 'bioimageio.yaml';
const PUBLISHED = ['bioimageio.yaml', 'doc.md', 'weights.pt', 'cover.png'];

const session = (...changes: Change[]) =>
  changes.reduce((s, c) => applyChange(s, c), emptySession());

const ops = (steps: ReadonlyArray<SaveStep>) =>
  steps.map((s) => (s.op === 'stage' || s.op === 'commit' ? s.op : `${s.op}:${s.path}`));

describe('the descriptor goes LAST, which is the whole failure-safety argument', () => {
  it('uploads every other file before the descriptor', () => {
    const plan = savePlan({
      session: session(edit(DESC, 'name: x'), edit('doc.md', '# new')),
      descriptorPath: DESC,
      publishedPaths: PUBLISHED,
      newVersion: false,
    });
    const descAt = plan.findIndex((s) => s.op === 'upload' && s.path === DESC);
    const docAt = plan.findIndex((s) => s.op === 'upload' && s.path === 'doc.md');
    expect(docAt).toBeGreaterThanOrEqual(0);
    expect(descAt).toBeGreaterThan(docAt);
  });

  // The state the ordering exists to avoid: a descriptor that names a file which never arrived.
  it('so a failure before the descriptor leaves the OLD descriptor, which names only present files', () => {
    const plan = savePlan({
      session: session(edit(DESC, 'names cover2.png'), { kind: 'add', path: 'cover2.png', file: file('cover2.png') }),
      descriptorPath: DESC,
      publishedPaths: PUBLISHED,
      newVersion: false,
    });
    const descAt = plan.findIndex((s) => s.op === 'upload' && s.path === DESC);
    // Everything that can fail before the descriptor is an ADDITION the old descriptor never
    // mentions, so the model is still self-consistent at every one of those points.
    const before = plan.slice(0, descAt).filter((s) => s.op === 'upload');
    expect(before.map((s: any) => s.path)).toEqual(['cover2.png']);
    expect(PUBLISHED).not.toContain('cover2.png');
  });

  it('removals come AFTER the descriptor, because a delete cannot be undone by uploading', () => {
    const plan = savePlan({
      session: session(edit(DESC, 'x'), { kind: 'delete', path: 'doc.md' }),
      descriptorPath: DESC,
      publishedPaths: PUBLISHED,
      newVersion: false,
    });
    const descAt = plan.findIndex((s) => s.op === 'upload' && s.path === DESC);
    const rmAt = plan.findIndex((s) => s.op === 'remove' && s.path === 'doc.md');
    expect(rmAt).toBeGreaterThan(descAt);
  });

  it('stage is first and commit is last, always', () => {
    const plan = savePlan({
      session: session(edit('doc.md', 'x')),
      descriptorPath: DESC, publishedPaths: PUBLISHED, newVersion: false,
    });
    expect(plan[0].op).toBe('stage');
    expect(plan[plan.length - 1].op).toBe('commit');
    expect(plan.filter((s) => s.op === 'stage')).toHaveLength(1);
    expect(plan.filter((s) => s.op === 'commit')).toHaveLength(1);
  });
});

describe('a rename becomes an upload and a removal, on opposite sides of the descriptor', () => {
  it('writes the new path before the descriptor and removes the old one after', () => {
    const plan = savePlan({
      session: session({ kind: 'rename', path: 'doc.md', to: 'README.md' }, edit(DESC, 'x')),
      descriptorPath: DESC, publishedPaths: PUBLISHED, newVersion: false,
    });
    expect(ops(plan)).toEqual([
      'stage', 'upload:README.md', `upload:${DESC}`, 'remove:doc.md', 'commit',
    ]);
  });
});

describe('a new version must carry every unchanged file', () => {
  // The measured Hypha behaviour behind this: a NEW-VERSION stage keeps only what is re-uploaded.
  it('carries the files it does not touch, and the descriptor too when unedited', () => {
    const plan = savePlan({
      session: session(edit('doc.md', '# new')),
      descriptorPath: DESC, publishedPaths: PUBLISHED, newVersion: true,
    });
    expect(ops(plan)).toEqual([
      'stage', 'upload:doc.md', 'carry:cover.png', 'carry:weights.pt', `carry:${DESC}`, 'commit',
    ]);
  });

  it('does not carry a file it is about to delete, or one it is replacing', () => {
    const plan = savePlan({
      session: session({ kind: 'delete', path: 'cover.png' }, { kind: 'replace', path: 'weights.pt', file: file('w') }),
      descriptorPath: DESC, publishedPaths: PUBLISHED, newVersion: true,
    });
    const carried = plan.filter((s) => s.op === 'carry').map((s: any) => s.path);
    expect(carried).not.toContain('cover.png');
    expect(carried).not.toContain('weights.pt');
    expect(carried).toContain('doc.md');
  });

  it('never asks for a removal, which would hit the version that is out', () => {
    const plan = savePlan({
      session: session({ kind: 'delete', path: 'weights.pt' }, { kind: 'rename', path: 'doc.md', to: 'README.md' }),
      descriptorPath: DESC, publishedPaths: PUBLISHED, newVersion: true,
    });
    expect(plan.filter((s) => s.op === 'remove')).toEqual([]);
    expect(plan.filter((s) => s.op === 'carry').map((s: any) => s.path)).toEqual(['cover.png', DESC]);
  });

  // CONTROL. An in-place stage keeps the version's own files, so carrying would re-upload for
  // nothing. If this ever starts carrying, every in-place Save gets slower for no benefit.
  it('CONTROL an IN-PLACE save carries nothing', () => {
    const plan = savePlan({
      session: session(edit('doc.md', 'x')),
      descriptorPath: DESC, publishedPaths: PUBLISHED, newVersion: false,
    });
    expect(plan.filter((s) => s.op === 'carry')).toHaveLength(0);
  });
});

describe('what must be true before Save starts', () => {
  it('refuses when there is nothing to save', () => {
    expect(saveBlockedBecause(emptySession(), 100, 100)).toEqual({ reason: 'nothing-to-save' });
  });

  it('warns when someone else changed the model since editing began', () => {
    const s = session(edit('doc.md', 'x'));
    expect(saveBlockedBecause(s, 100, 140)).toEqual({ reason: 'changed-elsewhere', startedAt: 100, nowAt: 140 });
  });

  it('allows the ordinary case where nothing moved', () => {
    expect(saveBlockedBecause(session(edit('doc.md', 'x')), 100, 100)).toBeNull();
  });

  // A server that stops reporting last_modified must not make every Save impossible. "Cannot
  // tell" is a worse thing to treat as "changed" than the race it would be guarding against.
  it('CONTROL an unreadable timestamp does not block, on either side', () => {
    const s = session(edit('doc.md', 'x'));
    expect(saveBlockedBecause(s, null, 100)).toBeNull();
    expect(saveBlockedBecause(s, 100, undefined)).toBeNull();
    expect(saveBlockedBecause(s, NaN, 100)).toBeNull();
  });

  // ORDER OF REPORTING: an empty session with a changed timestamp is "nothing to save", because
  // telling someone their edit clashed when they have no edit is nonsense.
  it('CONTROL nothing-to-save wins over a changed timestamp', () => {
    expect(saveBlockedBecause(emptySession(), 100, 999)).toEqual({ reason: 'nothing-to-save' });
  });
});

describe('naming what a failed Save may already have written', () => {
  const plan = savePlan({
    session: session(edit('doc.md', 'a'), { kind: 'add', path: 'new.png', file: file('new.png') }, edit(DESC, 'x'), { kind: 'delete', path: 'cover.png' }),
    descriptorPath: DESC, publishedPaths: PUBLISHED, newVersion: false,
  });

  it('nothing is at risk before any step completes', () => {
    expect(pathsAtRisk(plan, 0)).toEqual([]);
    // stage alone writes no file
    expect(pathsAtRisk(plan, 1)).toEqual([]);
  });

  it('names exactly the files written so far, so the recovery check can be specific', () => {
    expect(ops(plan)).toEqual([
      'stage', 'upload:doc.md', 'upload:new.png', `upload:${DESC}`, 'remove:cover.png', 'commit',
    ]);
    expect(pathsAtRisk(plan, 2)).toEqual(['doc.md']);
    expect(pathsAtRisk(plan, 3)).toEqual(['doc.md', 'new.png']);
    expect(pathsAtRisk(plan, 5)).toEqual([DESC, 'cover.png', 'doc.md', 'new.png']);
  });

  it('CONTROL a completed count past the end does not throw or invent paths', () => {
    expect(pathsAtRisk(plan, 99)).toEqual([DESC, 'cover.png', 'doc.md', 'new.png']);
    expect(pathsAtRisk(plan, -1)).toEqual([]);
  });
});
