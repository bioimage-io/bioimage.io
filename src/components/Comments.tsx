import React, { createContext, useContext, useState, useEffect, useLayoutEffect, useRef } from 'react';
import { Comment, CommentsData } from '../types/comments';
import { useHyphaStore } from '../store/hyphaStore';
import { beginSending } from '../utils/sending';
import { v4 as uuidv4 } from 'uuid';
import ReviewWriter from './ReviewWriter';
import { ReviewChecklistState } from '../hooks/useReviewChecklist';
import { AuthorDisplay, authorDisplay, authorInitials, captureName } from '../utils/commentAuthor';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

interface CommentsProps {
  artifactId: string;
  /**
   * The checklist the panel beside the model is marking, when there is one. Passing it makes the
   * dialog this component opens the SAME checklist as the panel, so ticks made in either place
   * are one set of marks and the generated review carries all of them.
   */
  checklist?: ReviewChecklistState;
  /**
   * Lets the page open the dialog, for the panel's own button. Left out, the dialog is opened
   * only by the button in the comment box below and this component holds that state itself.
   */
  reviewWriterOpen?: boolean;
  onReviewWriterOpenChange?: (open: boolean) => void;
}

const markdownStyles = `
  .prose {
    font-size: 0.875rem;
  }
  .prose p {
    margin-top: 0.5em;
    margin-bottom: 0.5em;
  }
  .prose pre {
    background-color: #f3f4f6;
    padding: 0.5rem;
    border-radius: 0.375rem;
    overflow-x: auto;
  }
  .prose code {
    background-color: #f3f4f6;
    padding: 0.2em 0.4em;
    border-radius: 0.25rem;
    font-size: 0.875em;
  }
  .prose img {
    max-width: 100%;
    height: auto;
  }
  .prose a {
    color: #2563eb;
    text-decoration: underline;
  }
  .prose ul {
    list-style-type: disc;
    padding-left: 1.5em;
  }
  .prose ol {
    list-style-type: decimal;
    padding-left: 1.5em;
  }
  .prose blockquote {
    border-left: 4px solid #e5e7eb;
    padding-left: 1em;
    color: #6b7280;
  }
`;

/** One message for every way the upload can fail, so the promise it makes about the text being
 *  kept is the same promise every caller keeps. */
const uploadFailedMessage = 'Your comment was not saved. Check your connection and try again. '
  + 'The text is still in the box.';

/**
 * The avatar takes a RESOLVED author rather than a raw string, so it cannot take its initials
 * from an auth subject: `github|10427812` yielded "G" and looked like somebody's monogram.
 */
const UserIcon: React.FC<{ author: AuthorDisplay }> = ({ author }) => (
  <div
    className={`w-8 h-8 rounded-full flex items-center justify-center font-medium text-sm ${
      author.nameMissing ? 'bg-gray-100 text-gray-400' : 'bg-blue-100 text-blue-600'}`}
    title={author.identifier || undefined}
    aria-hidden="true"
  >
    {authorInitials(author)}
  </div>
);

const replyKey = (commentId: string) => `reply ${commentId}`;
const editKey = (commentId: string) => `edit ${commentId}`;

const CommentItem: React.FC<{
  comment: Comment;
  onReply: (commentId: string) => void;
  replyTo: string | null;
  onCancelReply: () => void;
  // Both report whether the save landed. They used to return void, so the reply box was emptied
  // and the editor closed even when nothing had been uploaded.
  onAddComment: (content: string, parentId?: string) => Promise<boolean>;
  onEditComment: (commentId: string, content: string) => Promise<boolean>;
  /** The texts being written in this thread, by `replyKey` and `editKey`. */
  texts: Record<string, string>;
  onText: (key: string, text: string | null) => void;
  /** Drops a text that is saved, unless somebody has typed on since. */
  onTextSaved: (key: string, saved: string) => void;
  level?: number;
  isLastReply?: boolean;
  comments: Comment[];
}> = ({ comment, onReply, replyTo, onCancelReply, onAddComment, onEditComment, texts, onText, onTextSaved, level = 0, isLastReply = false, comments }) => {
  const newReply = texts[replyKey(comment.id)] ?? '';
  const setNewReply = (text: string) => onText(replyKey(comment.id), text);
  const [isSubmitting, setIsSubmitting] = useState(false);
  // The editor is open for as long as there is a text in it, also an empty one.
  const editedContent = texts[editKey(comment.id)];
  const isEditing = editedContent !== undefined;
  const setEditedContent = (text: string | null) => onText(editKey(comment.id), text);
  const { user } = useHyphaStore();

  const isCommentAuthor = user?.id === comment.userId;
  
  // Check if this is the last comment/reply from the current user
  const isLastUserComment = () => {
    if (!user) return false;

    if (level === 0) {
      // For top-level comments
      const userComments = comments.filter(c => c.userId === user.id);
      return userComments.length > 0 && userComments[userComments.length - 1].id === comment.id;
    } else {
      // For replies
      const parentComment = comments.find(c => c.id === comment.parentId);
      if (!parentComment?.replies) return false;
      const userReplies = parentComment.replies.filter(r => r.userId === user.id);
      return userReplies.length > 0 && userReplies[userReplies.length - 1].id === comment.id;
    }
  };

  const canEdit = isCommentAuthor && isLastUserComment();

  // Resolved once, so the avatar, the byline and the reply prompt cannot disagree about who this
  // is.
  const author = authorDisplay(comment);

  const handleSubmitEdit = async () => {
    if (!editedContent?.trim()) return;
    setIsSubmitting(true);
    const saved = await onEditComment(comment.id, editedContent);
    setIsSubmitting(false);
    // The editor closes ONLY on success, so a failed edit keeps the new text where it can be
    // retried instead of collapsing back to the old text with an error beside it.
    if (saved) onTextSaved(editKey(comment.id), editedContent);
  };

  const handleSubmitReply = async () => {
    if (!newReply.trim()) return;
    setIsSubmitting(true);
    const saved = await onAddComment(newReply, comment.parentId || comment.id);
    // Cleared ONLY on success, for the reason the error message gives: the text is still in the
    // box. Releasing the button either way is what makes a retry possible.
    if (saved) onTextSaved(replyKey(comment.id), newReply);
    setIsSubmitting(false);
  };

  const showReplyButton = 
    (level === 0 && (!comment.replies || comment.replies.length === 0)) || // Show on top level only if no replies
    (level === 1 && isLastReply); // Show on the last reply in a thread

  const isReplyBoxVisible = replyTo === comment.id;

  return (
    <div className="bg-white rounded-lg p-2 group">
      <div className="flex gap-2">
        <UserIcon author={author} />
        <div className="flex-1">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              {/* A name, an address, or an honest admission. NEVER an auth subject dressed as a
                  name: measured on the stored threads, 19 of 27 records have no display name at
                  all, and printing the id there reads as a fault in the page. */}
              <span
                className={`text-sm ${author.nameMissing ? 'text-gray-500 italic' : 'font-medium'}`}
                title={author.identifier || undefined}
                data-testid="comment-author"
              >
                {author.text}
              </span>
              <span className="text-gray-500 text-xs">
                {new Date(comment.createdAt).toLocaleString()}
              </span>
            </div>
            <div className="flex items-center gap-2 opacity-0 group-hover:opacity-100 transition-opacity">
              {canEdit && (
                <button
                  onClick={() => setEditedContent(isEditing ? null : comment.content)}
                  className="text-gray-500 text-xs hover:text-gray-700 flex items-center gap-1"
                >
                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                  </svg>
                  Edit
                </button>
              )}
              {showReplyButton && (
                <button
                  onClick={() => onReply(comment.id)}
                  className="text-blue-600 text-xs hover:text-blue-700 flex items-center gap-1"
                >
                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 10h10a8 8 0 018 8v2M3 10l6 6m-6-6l6-6" />
                  </svg>
                  Reply
                </button>
              )}
            </div>
          </div>

          {isEditing ? (
            <div className="mt-1">
              <textarea
                value={editedContent}
                onChange={(e) => setEditedContent(e.target.value)}
                className="w-full min-h-[60px] p-2 text-sm border rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
              />
              <div className="flex justify-end gap-2 mt-2">
                <button
                  onClick={() => setEditedContent(null)}
                  className="px-3 py-1 text-xs text-gray-600 hover:text-gray-700"
                >
                  Cancel
                </button>
                <button
                  onClick={handleSubmitEdit}
                  disabled={!editedContent.trim() || editedContent === comment.content}
                  className="px-3 py-1 text-xs bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-300 disabled:cursor-not-allowed"
                >
                  Save
                </button>
              </div>
            </div>
          ) : (
            <div className="mt-0.5 text-sm text-gray-700">
              <ReactMarkdown 
                className="prose"
                remarkPlugins={[remarkGfm]}
              >
                {comment.content}
              </ReactMarkdown>
            </div>
          )}

          {/* Replies */}
          {level === 0 && comment.replies && comment.replies.length > 0 && (
            <div className="ml-2 mt-2 space-y-2 border-l border-gray-100 pl-2">
              {comment.replies.map((reply, index) => (
                <CommentItem 
                  key={reply.id} 
                  comment={{...reply, parentId: comment.id}}
                  onReply={onReply}
                  replyTo={replyTo}
                  onCancelReply={onCancelReply}
                  onAddComment={onAddComment}
                  onEditComment={onEditComment}
                  texts={texts}
                  onText={onText}
                  onTextSaved={onTextSaved}
                  level={1}
                  isLastReply={index === comment.replies?.length - 1}
                  comments={comments}
                />
              ))}
            </div>
          )}

          {/* Reply input box */}
          {isReplyBoxVisible && (
            <div className="mt-3 bg-gray-50 rounded-lg p-3">
              {isSubmitting ? (
                <div className="flex justify-center py-4">
                  <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-blue-600"></div>
                </div>
              ) : (
                <>
                  <div className="flex items-center mb-2">
                    <span className="text-xs text-gray-500">
                      Replying to {author.text}
                    </span>
                    <button
                      onClick={onCancelReply}
                      className="ml-2 text-xs text-red-600 hover:text-red-700"
                    >
                      Cancel
                    </button>
                  </div>
                  <div className="flex gap-3">
                    <div className="flex-shrink-0">
                      {user && (
                        <UserIcon
                          author={authorDisplay({ userId: user.id, userName: captureName(user) })}
                        />
                      )}
                    </div>
                    <div className="flex-1 flex flex-col gap-3">
                      <textarea
                        value={newReply}
                        onChange={(e) => setNewReply(e.target.value)}
                        placeholder="Write a reply..."
                        className="w-full min-h-[80px] p-2 text-sm border rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                      />
                      <div className="flex justify-end">
                        <button
                          onClick={handleSubmitReply}
                          disabled={!newReply.trim()}
                          className="px-4 py-1.5 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-300 disabled:cursor-not-allowed flex items-center gap-1"
                        >
                          <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
                          </svg>
                          Reply
                        </button>
                      </div>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

/**
 * Whether an error thrown by `get_file` means the file is simply not in the artifact yet,
 * as opposed to a failure that leaves the thread unknown.
 *
 * It has to be decided from the message, because the artifact manager raises one
 * `RemoteException` type for everything. Measured against the live service (hypha 0.21.136) on
 * 2026-12-15, a missing file raises a 2019-character message carrying BOTH of these:
 *
 *   botocore.exceptions.ClientError: An error occurred (404) when calling the HeadObject
 *       operation: Not Found
 *   FileNotFoundError: File 'comments.json' does not exist in the artifact.
 *
 * while a readable file returns a URL and does not throw at all.
 *
 * BOTH HALVES ARE REQUIRED, and that is the whole point rather than belt and braces. The
 * server maps the HeadObject probe to that FileNotFoundError inside a bare
 * `except ClientError:`, so EVERY botocore client error arrives with the same final line: a
 * 403 from expired or rotated S3 credentials, a 500 InternalError, a 503 SlowDown once
 * botocore's own retries are exhausted. Keying on the FileNotFoundError tail alone would
 * classify all of those as "no comments yet", draw an empty thread with a working composer,
 * and let the next post replace the file. That is precisely the data loss this whole change
 * exists to stop, merely moved from the fetch to the HeadObject. Only the botocore status
 * line distinguishes them, so it has to be consulted.
 *
 * Matching on the lowercased message is the convention already used for artifact-manager
 * errors elsewhere here (see `withStageRetry` in components/colab/datasetApi.ts).
 *
 * It errs toward "something went wrong", deliberately and in the only safe direction. A
 * failure misread as an absence loses comments other people wrote. An absence misread as a
 * failure only asks the first commenter on a fresh model to reload. So if the message ever
 * stops carrying the botocore line, this returns false and the first comment on an empty
 * thread is refused until the matcher is updated. That is a worse first-comment experience
 * and not a loss of anyone's work, which is the trade this is meant to make.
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

/** What somebody has under way about one model. */
interface Underway {
  draft: string;
  /** Replies and edits, see `replyKey` and `editKey`. */
  texts: Record<string, string>;
  /** What stood in each of them when it was opened. An edit begins with the comment as it was posted. */
  opened: Record<string, string>;
  replyTo: string | null;
  isSubmitting: boolean;
  /** A failed save, which used to be logged only, so a comment vanished silently. */
  saveError: string | null;
}

const NOTHING_UNDERWAY: Underway = { draft: '', texts: {}, opened: {}, replyTo: null, isSubmitting: false, saveError: null };

/**
 * All that the comments hold: the thread, what is under way about each model, and which load counts.
 *
 * A page that shows one model after the other has to own it, see `CommentsHeldContext`. A text whose save
 * failed is then still there when somebody comes back. And a save that ends late is in the thread they see:
 * the next comment replaces the whole file, and would take the late one away.
 */
export function useCommentsHeld() {
  const [comments, setComments] = useState<Comment[]>([]);
  const [underway, setUnderway] = useState<Record<string, Underway>>({});
  const [isLoading, setIsLoading] = useState(true);
  // A reason the thread is not here, shown instead of spinning for ever. Separate from
  // `isLoading` because "still connecting" and "it did not work" need different words.
  const [loadError, setLoadError] = useState<string | null>(null);
  const loadedFor = useRef<string | null>(null);
  const latestLoad = useRef(0);
  const shownArtifact = useRef<string | null>(null);
  return {
    comments, setComments, underway, setUnderway, isLoading, setIsLoading, loadError, setLoadError,
    loadedFor, latestLoad, shownArtifact,
  };
}

/** Whether there is text of a comment, a reply or an edit that has not been posted, about any model. */
export const hasTextUnderway = ({ underway }: Pick<ReturnType<typeof useCommentsHeld>, 'underway'>): boolean =>
  Object.values(underway).some(({ draft, texts, opened }) => draft.trim() !== ''
    || Object.entries(texts).some(([key, text]) => text.trim() !== '' && text !== opened[key]));

/** Given by a page that stays while the comments under it come and go. Without it they hold their own. */
export const CommentsHeldContext = createContext<ReturnType<typeof useCommentsHeld> | null>(null);

const Comments: React.FC<CommentsProps> = ({
  artifactId,
  checklist,
  reviewWriterOpen,
  onReviewWriterOpenChange,
}) => {
  const ownHeld = useCommentsHeld();
  const {
    comments, setComments, underway, setUnderway, isLoading, setIsLoading, loadError, setLoadError,
    loadedFor, latestLoad, shownArtifact,
  } = useContext(CommentsHeldContext) ?? ownHeld;
  // Kept for each model, because the page can move on to another one. A save
  // that comes back late then ends what was under way for its own model, and no text is lost.
  const { draft, texts, replyTo, isSubmitting, saveError } = underway[artifactId] ?? NOTHING_UNDERWAY;
  const update = (change: Partial<Underway> | ((now: Underway) => Partial<Underway>)) =>
    setUnderway((all) => {
      const now = all[artifactId] ?? NOTHING_UNDERWAY;
      return { ...all, [artifactId]: { ...now, ...(typeof change === 'function' ? change(now) : change) } };
    });
  const setReplyTo = (id: string | null) => update({ replyTo: id });
  const setText = (key: string, text: string | null) => update((now) => {
    const { [key]: before, ...others } = now.texts;
    return {
      texts: text === null ? others : { ...others, [key]: text },
      ...(before === undefined && text !== null && key.startsWith('edit ') ? { opened: { ...now.opened, [key]: text } } : {}),
    };
  });
  const dropSavedText = (key: string, saved: string) => update((now) => {
    const { [key]: text, ...others } = now.texts;
    return text === saved ? { texts: others } : {};
  });
  const { artifactManager, user } = useHyphaStore();
  // Controlled when the page passes the pair in, so the panel beside the model can open this
  // dialog, and uncontrolled otherwise, so the comment box's own button still works wherever
  // the panel is not rendered.
  const [ownShowReviewWriter, setOwnShowReviewWriter] = useState(false);
  const showReviewWriter = reviewWriterOpen ?? ownShowReviewWriter;
  const setShowReviewWriter = onReviewWriterOpenChange ?? setOwnShowReviewWriter;

  // `loadedFor`: which artifact's thread is actually in hand: read and parsed, or known not to exist yet. Not
  // state: nothing renders from it, and it must be readable by the load that sets it without
  // adding a render pass. Nothing is saved unless it names the current artifact, because a save
  // replaces the whole file.
  //
  // It exists so that the loading state is shown only when there is nothing to show. The load
  // effect re-runs whenever `artifactManager` changes IDENTITY, and a reconnect replaces that
  // object, so showing the loading state on every load unmounted a thread that was already on
  // screen. Whoever was writing lost the box from under the cursor, on the dropped-connection
  // path where the save-failure message promises that the text is still in it.
  //
  // `latestLoad`: loads overlap. A reconnect starts one while another is still out, and so does moving to another
  // model. Only the latest may say what the page shows. A comment that was saved outdates every load
  // that is still out as well, because that one may have looked before the save.
  //
  // `shownArtifact`: the model on the page now, for a save that comes back after somebody has moved on.
  shownArtifact.current = artifactId;

  // Shown anew, after a look at the files for example, what is in hand may be old: others write as well,
  // and a post replaces the whole file. So nothing counts as in hand until it has been read again. What is
  // under way stays. Before the first paint, so that the old thread is never offered.
  useLayoutEffect(() => {
    loadedFor.current = null;
    setIsLoading(true);
    setLoadError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // artifactManager IS A DEPENDENCY, and leaving it out was the bug. The store connects
  // asynchronously, so on a direct load or a reload this effect ran once with the manager still
  // null, `loadComments` returned at its guard without clearing `isLoading`, and the effect never
  // ran again because nothing it depended on changed: "Loading comments..." for ever. Reaching
  // the page through the queue's Review button worked only because the store was already
  // connected by then. Measured in the review: 3 of 3 direct loads hung, 2 of 2 via the button
  // took about a second.
  useEffect(() => {
    loadComments();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [artifactId, artifactManager]);

  // And if it never arrives, say so rather than spinning. Without this the fix above still
  // leaves a signed-out or disconnected reader watching the same forever-spinner, which is the
  // complaint rather than the mechanism.
  useEffect(() => {
    if (artifactManager) return;
    const timer = setTimeout(() => {
      // A thread that is on the screen stays there, with every half-written reply in it.
      if (loadedFor.current !== artifactId) {
        setIsLoading(false);
        setLoadError('Comments could not be loaded, because this page is not connected to the '
          + 'server. Reload the page, and sign in if you are not already.');
      }
    }, 15000);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [artifactId, artifactManager]);

  const loadComments = async () => {
    // Still connecting. `isLoading` deliberately stays true: this IS loading, and the effect
    // above re-runs the moment the manager arrives.
    if (!artifactManager) return;
    setLoadError(null);
    // Back to loading, but ONLY when this artifact's thread has never been loaded. Two
    // failures meet here and the condition is what separates them.
    //
    // Without any of this: the 15 s message clears isLoading to show itself, so a manager
    // arriving afterwards resumed with it already false. The thread rendered as EMPTY, with a
    // working Post button, while comments.json was still being fetched, and a comment posted in
    // that window was saved over a thread read as empty. Other people's review comments, gone,
    // silently.
    //
    // Setting it unconditionally instead: the effect re-runs on every change of
    // `artifactManager` identity, and a reconnect replaces that object, so a live thread was
    // unmounted behind the loading line and every half-written reply and edit went with it.
    //
    // So it is shown when there is nothing in hand to show, and not otherwise. A reload of a
    // thread already on screen stays silent and keeps the drafts.
    if (loadedFor.current !== artifactId) setIsLoading(true);
    latestLoad.current += 1;
    const thisLoad = latestLoad.current;
    const outdated = () => latestLoad.current !== thisLoad;

    try {
      // Try to get comments.json
      const url = await artifactManager.get_file({
        artifact_id: artifactId,
        file_path: 'comments.json',
        version: 'stage',
        _rkwargs: true
      });

      // A URL was minted, so there IS a comments.json. Whatever goes wrong from here on is a
      // failure to read it and never an absence.
      const response = await fetch(url);
      if (!response.ok) throw new Error(`comments.json answered ${response.status}`);
      const data: CommentsData = await response.json();
      if (!Array.isArray(data?.comments)) throw new Error('comments.json holds no list of comments');
      if (outdated()) return;
      setComments(data.comments);
      loadedFor.current = artifactId;
    } catch (error) {
      if (outdated()) return;
      if (isMissingFileError(error)) {
        // No comments yet. A real, empty thread, so the first comment can still be posted.
        setComments([]);
        loadedFor.current = artifactId;
      } else {
        console.error('Could not load comments:', error);
        // With the thread already on screen, this was a reload after a reconnect. What is shown
        // stays, with every half-written reply in it. Otherwise nobody knows what the thread
        // holds, so it is not shown as empty and nothing can be posted over it.
        if (loadedFor.current !== artifactId) {
          setLoadError('Comments could not be loaded. Reload the page to try again.');
        }
      }
    } finally {
      if (!outdated()) setIsLoading(false);
    }
  };

  /** Whether the save landed. A verdict rather than a throw, because both callers plain-await
   *  it with no try, so a throw would leave `isSubmitting` stuck and the button dead. */
  const writeComments = async (updatedComments: Comment[]): Promise<boolean> => {
    if (!artifactManager) {
      update({ saveError: 'Your comment was not saved, because this page is not connected to the '
        + 'server. Reload the page and try again.' });
      return false;
    }

    // A second barrier in front of a write that replaces the whole file. The page offers no way to
    // post while the thread is not in hand, so this is for whatever way is added next.
    if (loadedFor.current !== artifactId) {
      update({ saveError: 'Your comment was not saved, because the existing comments could not be loaded. '
        + 'Reload the page and try again.' });
      return false;
    }

    const commentsData: CommentsData = {
      comments: updatedComments,
      lastUpdated: new Date().toISOString()
    };

    try {
      // Get presigned URL for upload
      const presignedUrl = await artifactManager.put_file({
        artifact_id: artifactId,
        file_path: 'comments.json',
        _rkwargs: true
      });

      // Upload the comments
      const response = await fetch(presignedUrl, {
        method: 'PUT',
        body: JSON.stringify(commentsData, null, 2),
        headers: {
          'Content-Type': '' // workaround for s3
        }
      });

      // fetch does NOT throw on a 4xx or 5xx, so without this the catch below never runs and
      // an upload the object store rejected is reported as saved. That is the realistic
      // failure here: an expired or forbidden presigned URL, or an S3 5xx.
      if (!response.ok) {
        console.error('Error saving comments: upload responded', response.status);
        update({ saveError: uploadFailedMessage });
        return false;
      }

      // Saved to the model it was written for. If another one is on the page by now, its thread and
      // its load are left alone.
      if (shownArtifact.current === artifactId) {
        latestLoad.current += 1;
        setComments(updatedComments);
        // The thread is in hand with that, and the load that would have ended the waiting is outdated.
        loadedFor.current = artifactId;
        setLoadError(null);
        setIsLoading(false);
      }
      update({ saveError: null });
      return true;
    } catch (error) {
      // SHOWN, not only logged. A comment that failed to save used to disappear with the thread
      // looking unchanged, so the writer had no way to know it had not been posted.
      console.error('Error saving comments:', error);
      update({ saveError: uploadFailedMessage });
      return false;
    }
  };

  const saveComments = async (updatedComments: Comment[]): Promise<boolean> => {
    const endSending = beginSending();
    try {
      return await writeComments(updatedComments);
    } finally {
      endSending();
    }
  };

  const addComment = async (content: string, parentId?: string): Promise<boolean> => {
    if (!content.trim() || !user) return false;

    update({ isSubmitting: true });

    const comment: Comment = {
      id: uuidv4(),
      content: content,
      userId: user.id,
      // NOT `user.name || user.id`. That is how 19 of the 27 stored comments ended up with an
      // auth subject recorded as their author's display name, permanently and invisibly: an id
      // in a name field cannot be told apart from somebody actually being called that. An empty
      // field says "not captured" and can be filled in later.
      userName: captureName(user),
      createdAt: new Date().toISOString(),
      parentId: parentId
    };

    // Built WITHOUT touching anything already in `comments`. A spread copies the array and not
    // the comments in it, so assigning `replies` on one of them used to change the object the
    // thread is rendering from, and a reply whose upload then failed still appeared as posted.
    // Replacing the parent with a new object leaves the rendered state alone until a save lands.
    const updatedComments = parentId
      ? comments.map(c => (
          c.id === parentId
            ? { ...c, replies: [...(c.replies || []), comment] }
            : c
        ))
      : [...comments, comment];

    const saved = await saveComments(updatedComments);
    // The box is cleared ONLY on success. On a failure the text stays, which is what the error
    // message promises, and the button is released either way so a failed attempt can be retried.
    update(saved ? { isSubmitting: false, draft: '', replyTo: null } : { isSubmitting: false });
    return saved;
  };

  const editComment = async (commentId: string, newContent: string): Promise<boolean> => {
    if (!user) return false;

    // Same reason as addComment: the old version assigned `content` on the comment the thread is
    // rendering from, so a failed edit showed the new text as if it had been saved. This rebuilds
    // the branch that changed and leaves the rendered state untouched until the save lands.
    const mine = (c: Comment) => c.id === commentId && c.userId === user.id;
    let found = false;

    const updatedComments = comments.map(c => {
      if (mine(c)) {
        found = true;
        return { ...c, content: newContent };
      }
      if (c.replies?.some(mine)) {
        found = true;
        return {
          ...c,
          replies: c.replies.map(r => (mine(r) ? { ...r, content: newContent } : r))
        };
      }
      return c;
    });

    // Not the caller's own comment, or no longer in the thread. Nothing was uploaded, so there is
    // nothing to report as saved.
    if (!found) return false;

    return await saveComments(updatedComments);
  };

  // Add handler for review submission
  const handleReviewSubmit = (reviewComment: string) => {
    // Append the review comment to existing content with a newline
    update(({ draft: before }) => ({
      draft: (before.trim() ? before.trim() + '\n\n' : '') + reviewComment,
    }));
    setShowReviewWriter(false);
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <div className="text-gray-500">Loading comments...</div>
      </div>
    );
  }

  // A reason, where the forever-spinner used to be. Reached when the page never connected.
  if (loadError) {
    return (
      <div
        data-testid="comments-load-error"
        role="alert"
        className="flex items-center justify-center h-full p-4"
      >
        <p className="max-w-sm text-center text-sm text-red-900">{loadError}</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      {saveError && (
        <div
          data-testid="comments-save-error"
          role="alert"
          className="mb-2 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-900"
        >
          {saveError}
        </div>
      )}
      <style>{markdownStyles}</style>
      <div className="flex items-center gap-2 mb-4">
        {/* Add comment icon */}
        <svg className="w-5 h-5 text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 8h10M7 12h4m1 8l-4-4H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-3l-4 4z" />
        </svg>
        <h3 className="text-lg font-medium text-gray-900">Comments</h3>
      </div>
      <div className="flex-1 overflow-y-auto">
        <div className="p-3 space-y-2">
          {comments.length === 0 ? (
            <div className="text-center text-gray-500 py-4 text-sm">
              No comments yet. Be the first to comment!
            </div>
          ) : (
            <div className="space-y-2">
              {comments.map((comment) => (
                <CommentItem 
                  key={comment.id} 
                  comment={comment} 
                  onReply={(commentId) => setReplyTo(commentId)}
                  replyTo={replyTo}
                  onCancelReply={() => {
                    // The text goes with the box. Nobody could see any more what the page asks about.
                    if (replyTo) setText(replyKey(replyTo), null);
                    setReplyTo(null);
                  }}
                  onAddComment={addComment}
                  onEditComment={editComment}
                  texts={texts}
                  onText={setText}
                  onTextSaved={dropSavedText}
                  comments={comments}
                />
              ))}
            </div>
          )}

          {/* Input box */}
          {!replyTo && (
            <div className="bg-white rounded-lg shadow-sm border border-gray-200 p-3 mt-2">
              {isSubmitting ? (
                <div className="flex justify-center py-6">
                  <div className="animate-spin rounded-full h-6 w-6 border-b-2 border-blue-600"></div>
                </div>
              ) : (
                <div className="flex gap-3">
                  <div className="flex-shrink-0">
                    {user && (
                      <UserIcon
                        author={authorDisplay({ userId: user.id, userName: captureName(user) })}
                      />
                    )}
                  </div>
                  <div className="flex-1 flex flex-col gap-3">
                    <textarea
                      value={draft}
                      onChange={(e) => update({ draft: e.target.value })}
                      placeholder="Write a comment..."
                      className="w-full min-h-[80px] p-2 text-sm border rounded-lg focus:ring-2 focus:ring-blue-500 focus:border-blue-500"
                    />
                    <div className="flex justify-between">
                      {/* Review Helper Button */}
                      <button
                        onClick={() => setShowReviewWriter(true)}
                        className="px-4 py-1.5 text-sm bg-gray-100 text-gray-700 rounded-lg hover:bg-gray-200 flex items-center gap-1"
                      >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
                        </svg>
                        Review Checklist
                      </button>

                      <button
                        onClick={() => addComment(draft)}
                        disabled={!draft.trim()}
                        className="px-4 py-1.5 text-sm bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:bg-gray-300 disabled:cursor-not-allowed flex items-center gap-1"
                      >
                        <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" />
                        </svg>
                        Post
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Add ReviewWriter dialog */}
      <ReviewWriter
        isOpen={showReviewWriter}
        onClose={() => setShowReviewWriter(false)}
        onSubmit={handleReviewSubmit}
        checklist={checklist}
      />
    </div>
  );
};

export default Comments; 