// Helpers for the "request deletion" flow. Uploaders and reviewers cannot
// delete models outright (only site-admins can, and only via the Deletion
// Request page). Instead they MARK a model for deletion with a required
// reason; a site-admin later finalizes the actual delete.
//
// The mark is written into the STAGED manifest (never committed), so:
//   - the live/published version is never mutated,
//   - a published model under review doesn't get its pending staged edits
//     accidentally published,
//   - the mark is discoverable by reading the staged children of the collection.
// The reason is also appended to the model's comment thread (comments.json),
// matching "state a reason for deletion in the comments".

import { appendComment } from './commentThread';
import { RoleUser } from './roles';

export interface DeletionRequest {
  requested_by: string;
  requested_by_email?: string;
  reason: string;
  requested_at: number;
}

/** Read a valid (non-empty-reason) deletion request off an artifact, or null. */
export function getDeletionRequest(artifact: any): DeletionRequest | null {
  const r = artifact?.manifest?.request_deletion;
  if (r && typeof r.reason === 'string' && r.reason.trim()) {
    return r as DeletionRequest;
  }
  return null;
}

/**
 * Mark a model for deletion with a required reason. Stages the flag onto the
 * manifest (no commit) and appends the reason to the comment thread.
 * Throws if the reason is empty (the request is invalid without one).
 */
export async function requestDeletion(
  artifactManager: any,
  artifact: any,
  reason: string,
  user: RoleUser,
): Promise<void> {
  const trimmed = reason.trim();
  if (!trimmed) {
    throw new Error('A reason is required to request deletion.');
  }

  // Read the freshest full manifest (staged if present, else committed) so we
  // don't drop fields when replacing the staged manifest.
  let current: any;
  try {
    current = await artifactManager.read({ artifact_id: artifact.id, stage: true, _rkwargs: true });
  } catch {
    current = await artifactManager.read({ artifact_id: artifact.id, _rkwargs: true });
  }

  const manifest = {
    ...(current?.manifest || {}),
    request_deletion: {
      requested_by: user.id,
      requested_by_email: user.email,
      reason: trimmed,
      requested_at: Date.now(),
    } as DeletionRequest,
  };

  await artifactManager.edit({
    artifact_id: artifact.id,
    manifest,
    stage: true,
    _rkwargs: true,
  });

  try {
    await appendComment(artifactManager, artifact.id, `🗑️ Deletion requested: ${trimmed}`, user);
  } catch (e) {
    // Reason is still preserved on manifest.request_deletion; comment is a bonus.
    console.error('Failed to append deletion-request comment:', e);
  }
}

/**
 * Decline a deletion request with a required reason. Drops the
 * `manifest.request_deletion` flag (staged, never committed) and appends the
 * decline reason to the comment thread so the requester sees why it was denied.
 * Throws if the reason is empty.
 */
export async function declineDeletion(
  artifactManager: any,
  artifact: any,
  reason: string,
  user: RoleUser,
): Promise<void> {
  const trimmed = reason.trim();
  if (!trimmed) {
    throw new Error('A reason is required to decline a deletion request.');
  }

  // Read the freshest full manifest (staged if present, else committed) so we
  // don't drop fields when replacing the staged manifest.
  let current: any;
  try {
    current = await artifactManager.read({ artifact_id: artifact.id, stage: true, _rkwargs: true });
  } catch {
    current = await artifactManager.read({ artifact_id: artifact.id, _rkwargs: true });
  }

  const manifest = { ...(current?.manifest || {}) };
  delete manifest.request_deletion;

  await artifactManager.edit({
    artifact_id: artifact.id,
    manifest,
    stage: true,
    _rkwargs: true,
  });

  // The reason is kept nowhere else, so a failure is shown. Pressing the button again does no harm.
  await appendComment(artifactManager, artifact.id, `↩️ Deletion request declined: ${trimmed}`, user);
}
