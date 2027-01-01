import { v4 as uuidv4 } from 'uuid';
import { Comment, CommentsData } from '../types/comments';
import { RoleUser } from './roles';

/**
 * Does an error of `get_file` say that the file is not there, and not that it could not be read?
 *
 * The server maps every error of the storage to "does not exist", also an expired credential or an
 * overloaded storage. Only the storage's own "404" line tells them apart, so both are needed. In doubt
 * the answer is no: a failure taken for an absence loses the comments of other people.
 */
export function isMissingFileError(error: unknown): boolean {
  const message = String((error as Error)?.message ?? error).toLowerCase();
  if (!message) return false;
  // The server said, in words, that the artifact does not hold this path.
  const saysAbsentFromArtifact = message.includes('does not exist in the artifact');
  // And the underlying object-store probe really was a not-found, rather than a 403 or a 5xx
  // that the server funnelled into the same FileNotFoundError.
  const probeWasNotFound =
    message.includes('(404)') ||
    message.includes('not found') ||
    message.includes('nosuchkey');
  return saysAbsentFromArtifact && probeWasNotFound;
}

/**
 * Add one comment to the thread of a draft. Throws when the thread could not be read or saved,
 * because the file is replaced as a whole.
 */
export async function appendComment(
  artifactManager: any,
  artifactId: string,
  content: string,
  user: RoleUser,
): Promise<void> {
  let comments: Comment[] = [];
  try {
    const url = await artifactManager.get_file({
      artifact_id: artifactId,
      file_path: 'comments.json',
      version: 'stage',
      _rkwargs: true,
    });
    const response = await fetch(url);
    if (!response.ok) throw new Error(`the comments answered ${response.status}`);
    const data: CommentsData = await response.json();
    if (!Array.isArray(data?.comments)) throw new Error('the comments hold no list');
    comments = data.comments;
  } catch (error) {
    if (!isMissingFileError(error)) {
      throw new Error(`The comments could not be read. (${(error as Error)?.message ?? error})`);
    }
  }

  const body: CommentsData = {
    comments: [...comments, {
      id: uuidv4(),
      content,
      userId: user.id,
      userName: user.email || user.id,
      createdAt: new Date().toISOString(),
    }],
    lastUpdated: new Date().toISOString(),
  };
  const putUrl = await artifactManager.put_file({
    artifact_id: artifactId,
    file_path: 'comments.json',
    _rkwargs: true,
  });
  const saved = await fetch(putUrl, {
    method: 'PUT',
    body: JSON.stringify(body, null, 2),
    headers: { 'Content-Type': '' }, // the storage refuses a signed upload with a type
  });
  if (!saved.ok) throw new Error(`The comment could not be saved. (${saved.status})`);
}
