import { runSavePlan, SaveOps, describeFailure, describeStep } from './runSavePlan';
import { savePlan } from './savePlan';
import { emptySession, applyChange, Change, FileLike } from './editSession';

const file = (name: string, size = 10): FileLike => ({ name, size });
const edit = (path: string, content: string): Change => ({ kind: 'edit', path, content });
const DESC = 'bioimageio.yaml';
const PUBLISHED = ['bioimageio.yaml', 'doc.md', 'weights.pt'];

const session = (...cs: Change[]) => cs.reduce((s, c) => applyChange(s, c), emptySession());

/** Recording stub ops. `failOn` makes one operation throw, which is the case that matters. */
function stubOps(opts: { failOn?: string; discardThrows?: boolean; verifyThrows?: boolean; restores?: string[]; unchecked?: string[] } = {}) {
  const calls: string[] = [];
  const act = async (label: string) => {
    calls.push(label);
    if (opts.failOn === label) throw new Error(`network died during ${label}`);
  };
  const ops: SaveOps = {
    stage: (nv) => act(`stage:${nv}`),
    uploadText: (p) => act(`uploadText:${p}`),
    uploadFile: (p) => act(`uploadFile:${p}`),
    carry: (p) => act(`carry:${p}`),
    remove: (p) => act(`remove:${p}`),
    commit: (nv) => act(`commit:${nv}`),
    discard: async () => {
      calls.push('discard');
      if (opts.discardThrows) throw new Error('discard refused');
    },
    verifyPublished: async (paths) => {
      calls.push(`verify:${paths.join(',')}`);
      if (opts.verifyThrows) throw new Error('could not read the published files');
      // By default everything is restored, as measured.
      return { restored: opts.restores === undefined ? paths : opts.restores, unchecked: opts.unchecked ?? [] };
    },
  };
  return { ops, calls };
}

const plan = () => savePlan({
  session: session(
    edit('doc.md', '# new'),
    { kind: 'replace', path: 'weights.pt', file: file('weights.pt', 2e9) },
    edit(DESC, 'name: x'),
  ),
  descriptorPath: DESC,
  publishedPaths: PUBLISHED,
  newVersion: false,
});

describe('a Save that works', () => {
  it('runs every step in the plan order, descriptor last', async () => {
    const { ops, calls } = stubOps();
    const outcome = await runSavePlan(plan(), ops);
    expect(outcome.ok).toBe(true);
    expect(outcome.completed).toBe(plan().length);
    expect(calls).toEqual([
      'stage:false', 'uploadText:doc.md', 'uploadFile:weights.pt', `uploadText:${DESC}`, 'commit:false',
    ]);
    // No recovery ran, so neither of these was called.
    expect(calls).not.toContain('discard');
  });

  it('reports progress before each step, naming the file', async () => {
    const { ops } = stubOps();
    const seen: string[] = [];
    await runSavePlan(plan(), ops, (p) => seen.push(`${p.step}/${p.total} ${p.label}`));
    expect(seen).toEqual([
      '1/5 Preparing to save',
      '2/5 Uploading doc.md',
      '3/5 Uploading weights.pt',
      `4/5 Uploading ${DESC}`,
      '5/5 Publishing the changes',
    ]);
  });

  it('a held File is streamed through uploadFile, never through uploadText', async () => {
    const { ops, calls } = stubOps();
    await runSavePlan(plan(), ops);
    expect(calls).toContain('uploadFile:weights.pt');
    expect(calls).not.toContain('uploadText:weights.pt');
  });
});

describe('a Save that fails halfway', () => {
  it('stops, discards, and VERIFIES the files it had already written', async () => {
    const { ops, calls } = stubOps({ failOn: `uploadText:${DESC}` });
    const outcome = await runSavePlan(plan(), ops);

    expect(outcome.ok).toBe(false);
    // stage, doc.md and weights.pt finished; the descriptor threw.
    expect(outcome.completed).toBe(3);
    expect(outcome.failedStep?.op).toBe('upload');
    expect(outcome.recovery?.discarded).toBe(true);
    // The two files already written are the ones whose restoration matters.
    expect(outcome.recovery?.atRisk).toEqual(['doc.md', 'weights.pt']);
    expect(outcome.recovery?.unrestored).toEqual([]);
    // And it really did both, in that order.
    expect(calls.slice(-2)).toEqual(['discard', 'verify:doc.md,weights.pt']);
  });

  it('does NOT run the rest of the plan after a failure', async () => {
    const { ops, calls } = stubOps({ failOn: 'uploadText:doc.md' });
    await runSavePlan(plan(), ops);
    expect(calls).not.toContain('commit:false');
    expect(calls).not.toContain('uploadFile:weights.pt');
  });

  // THE CASE THAT MUST NOT BE REPORTED AS CLEAN. If discard leaves a file changed, the public
  // model has changed and the user has to know.
  it('names the files the rollback did not restore', async () => {
    const { ops } = stubOps({ failOn: `uploadText:${DESC}`, restores: ['doc.md'] });
    const outcome = await runSavePlan(plan(), ops);
    expect(outcome.recovery?.unrestored).toEqual(['weights.pt']);
    expect(describeFailure(outcome)).toContain('weights.pt');
    expect(describeFailure(outcome)).toMatch(/may have changed/i);
  });

  it('does not call a file changed that it could not check', async () => {
    const { ops } = stubOps({ failOn: `uploadText:${DESC}`, restores: ['doc.md'], unchecked: ['weights.pt'] });
    const outcome = await runSavePlan(plan(), ops);
    expect(outcome.recovery?.unrestored).toEqual([]);
    expect(describeFailure(outcome)).toMatch(/could not be checked: weights\.pt/);
    expect(describeFailure(outcome)).not.toMatch(/may have changed/);
  });

  it('leaves a version alone that was being prepared before, and says that it is still there', async () => {
    const { ops, calls } = stubOps({ failOn: `uploadText:${DESC}` });
    const outcome = await runSavePlan(plan(), { ...ops, keepsStaged: true });
    expect(outcome.ok).toBe(false);
    expect(calls).not.toContain('discard');
    expect(describeFailure(outcome)).toMatch(/published model is unchanged.*still there/);
  });

  // A verification that cannot run is NOT a pass. Treating an unreachable check as "all fine" is
  // the exact failure this module exists to avoid.
  it('a verification that throws leaves every at-risk path unconfirmed', async () => {
    const { ops } = stubOps({ failOn: `uploadText:${DESC}`, verifyThrows: true });
    const outcome = await runSavePlan(plan(), ops);
    expect(outcome.recovery?.unrestored).toEqual(['doc.md', 'weights.pt']);
    expect(outcome.recovery?.verifyError).toMatch(/could not read/i);
    expect(describeFailure(outcome)).toMatch(/the check could not be completed/i);
  });

  it('a discard that itself fails is reported, and the paths stay unconfirmed', async () => {
    const { ops } = stubOps({ failOn: `uploadText:${DESC}`, discardThrows: true, restores: [] });
    const outcome = await runSavePlan(plan(), ops);
    expect(outcome.recovery?.discarded).toBe(false);
    expect(outcome.recovery?.discardError).toMatch(/discard refused/i);
    expect(describeFailure(outcome)).toMatch(/the rollback itself failed/i);
  });

  // Failing at the first step has written nothing, so there is nothing whose restoration could be
  // in doubt. Reporting "files may have changed" here would be a false alarm.
  it('CONTROL a failure at the stage step has nothing at risk and says so', async () => {
    const { ops, calls } = stubOps({ failOn: 'stage:false' });
    const outcome = await runSavePlan(plan(), ops);
    expect(outcome.completed).toBe(0);
    expect(outcome.recovery?.atRisk).toEqual([]);
    expect(outcome.recovery?.unrestored).toEqual([]);
    expect(calls).not.toContain('verify:');
    expect(describeFailure(outcome)).toMatch(/nothing was written/i);
  });

  // A removal is a write too, so a failure after one puts that path at risk.
  it('counts a completed removal as at risk', async () => {
    const p = savePlan({
      session: session(edit(DESC, 'x'), { kind: 'delete', path: 'doc.md' }),
      descriptorPath: DESC, publishedPaths: PUBLISHED, newVersion: false,
    });
    const { ops } = stubOps({ failOn: 'commit:false' });
    const outcome = await runSavePlan(p, ops);
    expect(outcome.recovery?.atRisk).toEqual([DESC, 'doc.md']);
  });
});

describe('what the user is told', () => {
  it('a clean rollback is reported as the model being unchanged', async () => {
    const { ops } = stubOps({ failOn: `uploadText:${DESC}` });
    const outcome = await runSavePlan(plan(), ops);
    const msg = describeFailure(outcome);
    expect(msg).toMatch(/published model is unchanged/i);
    expect(msg).not.toMatch(/may have changed/i);
  });

  it('CONTROL a successful save has nothing to say', async () => {
    const { ops } = stubOps();
    expect(describeFailure(await runSavePlan(plan(), ops))).toBe('');
  });

  it('step labels name the file, and distinguish a new version', () => {
    expect(describeStep({ op: 'stage', newVersion: true })).toMatch(/new version/i);
    expect(describeStep({ op: 'commit', newVersion: false })).toMatch(/publishing the changes/i);
    expect(describeStep({ op: 'remove', path: 'a.txt' })).toContain('a.txt');
  });
});
