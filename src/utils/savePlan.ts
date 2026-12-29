/**
 * What Save does, in order, and what must be true before it starts.
 *
 * THE FAULT THIS EXISTS TO PREVENT: a Save is many steps, and one that fails half way must not
 * leave a broken model behind.
 *
 * Two things follow, and they are the whole point of this module:
 *
 *   THE DESCRIPTOR GOES LAST. It is the file that names every other file, so it is the one that
 *   decides what the model CLAIMS to contain. Upload it first and a failure leaves a descriptor
 *   promising files that never arrived, which is a broken model. Upload it last and a failure
 *   leaves the old descriptor, which still describes a set of files that are all present, because
 *   the new ones are additions the old descriptor never mentions. The model stays readable.
 *
 *   DELETES GO LAST OF ALL, after the descriptor. A delete cannot be rolled back by uploading
 *   something, so it is the least recoverable operation and belongs where the fewest steps can
 *   fail after it. Deleting before the descriptor is written would also leave the old descriptor
 *   naming a file that is already gone, which is the broken state the ordering avoids.
 *
 * Ordering is not the whole guarantee: it bounds the damage rather than removing it, and the
 * caller still has to discard on failure and verify. What this module does is make the order a
 * tested decision rather than the sequence someone happened to write the loop in.
 *
 * Pure: no Hypha, no React. The caller carries the plan out.
 */
import { Change, EditSession } from './editSession';

export type SaveStep =
  /** Open the artifact for writing. One of these, always first. */
  | { op: 'stage'; newVersion: boolean }
  /** Upload a file's bytes. `change` carries the File or the text. */
  | { op: 'upload'; path: string; change: Change }
  /** Carry a published file into a new version unchanged, because a new stage keeps only re-uploads. */
  | { op: 'carry'; path: string }
  /** Tell the server to drop a file. */
  | { op: 'remove'; path: string }
  /** Make it live. One of these, always last. */
  | { op: 'commit'; newVersion: boolean };

export interface SavePlanInput {
  session: EditSession;
  /** The descriptor's filename, `bioimageio.yaml` or the legacy `rdf.yaml`. */
  descriptorPath: string;
  /** Every path the published version currently has. Needed for the carry-over on a new version. */
  publishedPaths: ReadonlyArray<string>;
  /** Does this Save create a new version? Decided by the version rules, not here. */
  newVersion: boolean;
}

/**
 * The ordered steps.
 *
 * stage, then every non-descriptor upload, then the carry-overs, then the descriptor, then the
 * removals, then commit.
 */
export function savePlan(input: SavePlanInput): SaveStep[] {
  const { session, descriptorPath, publishedPaths, newVersion } = input;
  const changes = Object.values(session.changes);

  const steps: SaveStep[] = [{ op: 'stage', newVersion }];

  // A rename is an upload at the new path plus a removal of the old one. It is expanded here
  // rather than at the call site so the ordering rules apply to both halves: the new bytes land
  // before the descriptor, the removal after it.
  const uploads: Array<{ path: string; change: Change }> = [];
  const removals: string[] = [];
  for (const change of changes) {
    if (change.kind === 'delete') removals.push(change.path);
    else if (change.kind === 'rename') {
      uploads.push({ path: change.to, change });
      removals.push(change.path);
    } else uploads.push({ path: change.path, change });
  }

  const isDescriptor = (p: string) => p === descriptorPath;

  for (const u of uploads.filter((u2) => !isDescriptor(u2.path)).sort(byPath)) {
    steps.push({ op: 'upload', path: u.path, change: u.change });
  }

  // CARRY EVERY UNCHANGED FILE, and only on a new version. A new-version stage on Hypha keeps
  // ONLY the files re-uploaded into it, so anything not carried is silently dropped: that is the
  // measured behaviour behind the design's "must carry EVERY unchanged file". An in-place stage
  // keeps the version's existing files, so carrying there would re-upload for no reason.
  if (newVersion) {
    const touched = new Set<string>([...uploads.map((u) => u.path), ...removals]);
    for (const path of publishedPaths.filter((p) => !touched.has(p) && !isDescriptor(p)).sort()) {
      steps.push({ op: 'carry', path });
    }
  }

  for (const u of uploads.filter((u2) => isDescriptor(u2.path))) {
    steps.push({ op: 'upload', path: u.path, change: u.change });
  }
  // The descriptor has to exist in a new version even when the user did not edit it.
  if (newVersion && !uploads.some((u) => isDescriptor(u.path)) && publishedPaths.some(isDescriptor)) {
    steps.push({ op: 'carry', path: descriptorPath });
  }

  // NEVER FOR A NEW VERSION. What was not carried over is not in it, so there is nothing to remove. And
  // the server, asked to remove a file that is not in the new version, removes it from the PUBLISHED one:
  // measured, the weights of a version that people have cited were gone.
  if (!newVersion) {
    for (const path of removals.sort()) steps.push({ op: 'remove', path });
  }

  steps.push({ op: 'commit', newVersion });
  return steps;
}

function byPath(a: { path: string }, b: { path: string }): number {
  return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
}

/** Why a Save must not start. `null` means it may. */
export type SaveBlock =
  | { reason: 'nothing-to-save' }
  /** Someone else changed the model since this edit began. */
  | { reason: 'changed-elsewhere'; startedAt: number; nowAt: number };

/**
 * Check the preconditions, in the order a user would want to be told about them.
 *
 * THE CONCURRENCY CHECK IS A COMPARISON, NOT A LOCK. Hypha offers nothing to hold, so this reads
 * `last_modified` and compares it with the value when editing began. It cannot prevent a write
 * that lands between the check and the upload; it catches the ordinary case, which is two people
 * editing the same model minutes apart, and the design asks to warn rather than to block.
 *
 * A MISSING OR UNREADABLE TIMESTAMP DOES NOT BLOCK. Treating "cannot tell" as "changed" would
 * refuse every Save on a server that stops reporting the field, which is a worse failure than the
 * race it guards against. It returns null and the caller proceeds, which is the same thing the
 * code did before this check existed.
 */
export function saveBlockedBecause(
  session: EditSession,
  startedAtLastModified: number | null | undefined,
  currentLastModified: number | null | undefined,
): SaveBlock | null {
  if (Object.keys(session.changes).length === 0) return { reason: 'nothing-to-save' };
  // null and undefined are rejected BEFORE coercion, because `Number(null)` is 0, which is
  // finite. Coercing first made a missing timestamp read as "changed from 0 to whatever it is
  // now" and blocked the Save it was supposed to let through. `Number(undefined)` is NaN, so
  // only one of the two sides failed, which is exactly the asymmetry that hides this.
  if (startedAtLastModified == null || currentLastModified == null) return null;
  const started = Number(startedAtLastModified);
  const now = Number(currentLastModified);
  if (!Number.isFinite(started) || !Number.isFinite(now)) return null;
  if (now !== started) return { reason: 'changed-elsewhere', startedAt: started, nowAt: now };
  return null;
}

/**
 * The paths a failed Save may already have written, given how far it got.
 *
 * Used to say what has to be checked after the recovery discard, so the verification names files
 * rather than asserting "it looks fine". `completed` is the number of steps that finished.
 */
export function pathsAtRisk(plan: ReadonlyArray<SaveStep>, completed: number): string[] {
  const touched = new Set<string>();
  for (const step of plan.slice(0, Math.max(0, completed))) {
    if (step.op === 'upload' || step.op === 'remove') touched.add(step.path);
  }
  // `Array.from` rather than `[...touched]`, for the reason given at the same shape in
  // editSession.ts: spreading a Set is TS2802 under this project's compiler target.
  return Array.from(touched).sort();
}
