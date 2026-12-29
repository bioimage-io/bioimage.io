/**
 * Carrying out a Save, and putting the model back when one fails halfway.
 *
 * SEPARATE FROM THE PLAN, and separate from the component, for one reason: this is the code whose
 * failure path matters most and which is hardest to reach. After a Save that fails half way the
 * published version has to be what it was before.
 *
 * You cannot test that by driving a browser into a mid-upload network failure. You can test it by
 * injecting the operations and making one of them throw, which is what this shape is for. The
 * component supplies real Hypha calls; the tests supply stubs that record and fail on demand.
 *
 * WHAT IT PROMISES, and what it does not. On failure it discards and then VERIFIES, and it reports
 * any file that is not as it was. It does not promise that every one is, because that depends on
 * the server. So the outcome carries `unrestored`, and a caller that finds it
 * non-empty must tell the user the published model may have changed, rather than reporting a
 * clean failure.
 */
import { SaveStep, pathsAtRisk } from './savePlan';
import { FileLike } from './editSession';

export interface SaveOps {
  stage(newVersion: boolean): Promise<void>;
  /** Upload the text of an edited file. */
  uploadText(path: string, content: string): Promise<void>;
  /** Upload a held File, streaming it. Must not read it whole. */
  uploadFile(path: string, file: FileLike): Promise<void>;
  /** Copy a published file into a new version unchanged. */
  carry(path: string): Promise<void>;
  remove(path: string): Promise<void>;
  commit(newVersion: boolean): Promise<void>;
  /**
   * The staged version was there before this Save, as one that is being prepared. The published files are
   * not touched by it, so after a failure it stays: throwing it away would lose somebody's work.
   */
  keepsStaged?: boolean;
  /** Throw away the staged changes, returning the version to its committed state. */
  discard(): Promise<void>;
  /**
   * Which of these paths are as they were before the Save, and which cannot be compared. Anything
   * in neither list is reported as changed.
   */
  verifyPublished(paths: string[]): Promise<{ restored: string[]; unchecked: string[] }>;
}

export interface SaveProgress {
  /** 1-based index of the step about to run. */
  step: number;
  total: number;
  /** Something a user can read, naming the file where there is one. */
  label: string;
}

export interface SaveOutcome {
  ok: boolean;
  /** How many steps finished. On success this equals the plan length. */
  completed: number;
  /** The step that threw, when one did. */
  failedStep?: SaveStep;
  error?: string;
  /** Present only on failure. */
  recovery?: {
    /** Nothing was thrown away, because the version was already being prepared. */
    kept?: boolean;
    /** Did the discard call itself succeed? */
    discarded: boolean;
    /** Why it did not, when it did not. */
    discardError?: string;
    /** Paths the Save had already written, so the ones whose restoration matters. */
    atRisk: string[];
    /** Of those, the ones NOT confirmed back to their published bytes. Empty is the good case. */
    unrestored: string[];
    /** Of those, the ones nothing is known about, for example a large binary file. */
    unchecked?: string[];
    /** Set when the verification itself could not run, which is not the same as nothing at risk. */
    verifyError?: string;
  };
}

export function describeStep(step: SaveStep): string {
  switch (step.op) {
    case 'stage': return step.newVersion ? 'Preparing a new version' : 'Preparing to save';
    case 'upload': return `Uploading ${step.path}`;
    case 'carry': return `Carrying over ${step.path}`;
    case 'remove': return `Removing ${step.path}`;
    case 'commit': return step.newVersion ? 'Publishing the new version' : 'Publishing the changes';
    default: return 'Saving';
  }
}

export async function runSavePlan(
  plan: ReadonlyArray<SaveStep>,
  ops: SaveOps,
  onProgress?: (p: SaveProgress) => void,
): Promise<SaveOutcome> {
  let completed = 0;

  for (let i = 0; i < plan.length; i += 1) {
    const step = plan[i];
    // Reported BEFORE the step runs, so the label names what is happening rather than what just
    // finished. On a slow weight upload the difference is the whole point of having progress.
    onProgress?.({ step: i + 1, total: plan.length, label: describeStep(step) });

    try {
      await runStep(step, ops);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      return { ok: false, completed, failedStep: step, error, ...(await recover(plan, completed, ops)) };
    }
    completed += 1;
  }

  return { ok: true, completed };
}

async function runStep(step: SaveStep, ops: SaveOps): Promise<void> {
  switch (step.op) {
    case 'stage':
      return ops.stage(step.newVersion);
    case 'upload': {
      const change = step.change;
      if (change.kind === 'edit') return ops.uploadText(step.path, change.content);
      if (change.kind === 'add' || change.kind === 'replace') return ops.uploadFile(step.path, change.file);
      // A rename's upload carries no bytes of its own: the file already exists at the old path,
      // so the caller copies it. Routed through `carry` rather than invented here.
      if (change.kind === 'rename') return ops.carry(step.path);
      throw new Error(`cannot upload a ${change.kind} change`);
    }
    case 'carry':
      return ops.carry(step.path);
    case 'remove':
      return ops.remove(step.path);
    case 'commit':
      return ops.commit(step.newVersion);
    default:
      throw new Error(`unknown save step`);
  }
}

/**
 * Put the published version back, and say honestly how far that got.
 *
 * THE VERIFICATION IS THE POINT. Calling discard and reporting success would be the same mistake
 * as a check that cannot fail, so the result is checked rather than assumed. A failure here is
 * reported, not thrown, because the Save has already failed and losing the recovery's own outcome
 * would leave the user with no idea whether the public model changed.
 */
async function recover(
  plan: ReadonlyArray<SaveStep>,
  completed: number,
  ops: SaveOps,
): Promise<{ recovery: NonNullable<SaveOutcome['recovery']> }> {
  if (ops.keepsStaged) return { recovery: { kept: true, discarded: false, atRisk: [], unrestored: [] } };
  const atRisk = pathsAtRisk(plan, completed);

  let discarded = false;
  let discardError: string | undefined;
  try {
    await ops.discard();
    discarded = true;
  } catch (err) {
    discardError = err instanceof Error ? err.message : String(err);
  }

  // NOTHING WRITTEN MEANS NOTHING TO VERIFY, and that is a real case rather than a shortcut: a
  // Save that fails on its stage step has touched no file, so there is nothing whose restoration
  // could be in doubt.
  if (atRisk.length === 0) {
    return { recovery: { discarded, discardError, atRisk, unrestored: [] } };
  }

  let unrestored: string[] = atRisk;
  let unchecked: string[] = [];
  let verifyError: string | undefined;
  try {
    const seen = await ops.verifyPublished(atRisk);
    unchecked = seen.unchecked;
    unrestored = atRisk.filter((p) => !seen.restored.includes(p) && !unchecked.includes(p));
  } catch (err) {
    // A verification that could not run leaves EVERY at-risk path unconfirmed. Treating an
    // unreachable check as "all fine" is the exact failure this function exists to avoid, so the
    // pessimistic answer is kept and the reason is reported alongside it.
    verifyError = err instanceof Error ? err.message : String(err);
  }

  return { recovery: { discarded, discardError, atRisk, unrestored, unchecked, verifyError } };
}

/**
 * What to tell the user after a failed Save.
 *
 * Kept here rather than in the component so the wording is decided once, next to the outcome it
 * describes. The distinction it has to carry: a failure where the published model is confirmed
 * unchanged is an inconvenience, and one where it is not is something the user must act on.
 */
export function describeFailure(outcome: SaveOutcome): string {
  if (outcome.ok) return '';
  const what = outcome.error || 'the save failed';
  const r = outcome.recovery;
  if (r?.kept) {
    return `${what}. The published model is unchanged. The version you are preparing is still there, so you can publish it again.`;
  }
  if (!r || r.atRisk.length === 0) {
    return `${what}. Nothing was written, so the published model is unchanged.`;
  }
  const unchecked = r.unchecked ?? [];
  if (r.unrestored.length === 0 && unchecked.length === 0) {
    return `${what}. The changes were rolled back and the published files were checked, so the published model is unchanged.`;
  }
  const found: string[] = [];
  if (r.unrestored.length > 0) {
    const why = r.verifyError
      ? 'the check could not be completed'
      : (r.discarded ? 'the rollback did not restore them' : 'the rollback itself failed');
    found.push(`These files may have changed on the published model because ${why}: ${r.unrestored.join(', ')}.`);
  }
  if (unchecked.length > 0) {
    found.push(`${r.discarded ? 'The changes were rolled back' : 'The rollback failed'}, but these files could not be checked: ${unchecked.join(', ')}.`);
  }
  return `${what}. ${found.join(' ')} Reload the model page to see its current state before editing again.`;
}
