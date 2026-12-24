/**
 * Who posted a comment, said in a way a reader recognises.
 *
 * WHAT WAS MEASURED, on the 27 stored review comments in the published collection. Every record
 * carries both `userId` and `userName`, and the two were cross-tabulated by SHAPE only:
 *
 *     userId shape                  userName shape                     entries
 *     provider id (`p|subject`)     identical to userId                  19
 *     auto-nickname                 human-looking                         5
 *     provider id                   human-looking                         2
 *     provider id                   email                                 1
 *
 * TWO THINGS FOLLOW, and only the second is a frontend fix.
 *
 * 1. On 19 of 27, `userName` IS the id. The display name was never captured when the comment was
 *    written, so there is nothing to read: rendering `userName` on those still prints an id. Those
 *    records can only be improved by rewriting them, which is the migration that moves comments
 *    out of the model package. This file does not pretend otherwise. It labels them rather than
 *    printing an auth subject as though it were somebody's name.
 *
 * 2. The capture is where the 19 came from: the write path stored `user.name || user.id`, so any
 *    account without a `name` had its id recorded as its display name, permanently. `captureName`
 *    adds the address as a middle step and, failing both, stores nothing rather than an id, so a
 *    later lookup can tell "no name" from "this is their name".
 */

export interface CommentLike {
  userId?: unknown;
  userName?: unknown;
}

export interface UserLike {
  id?: unknown;
  name?: unknown;
  email?: unknown;
}

/** Does this string look like an auth subject rather than a person's name? */
export function looksLikeAuthId(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const text = value.trim();
  if (!text) return false;
  // `github|12345`, `auth0|abc123`: a provider id.
  if (/^[a-z0-9_-]+\|.+$/i.test(text)) return true;
  // `glacier-gojirasaurus-34123849`: the auto-nickname shape, which is what the review saw.
  if (/^[a-z]+-[a-z]+-\d{4,}$/i.test(text)) return true;
  return false;
}

/** An email address, which is a usable identity even though it is not a display name. */
function asEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(text) ? text : null;
}

export interface AuthorDisplay {
  /** What to show. Never an auth subject presented as a name. */
  text: string;
  /** True when no real name was stored, so the UI can say so instead of implying one. */
  nameMissing: boolean;
  /** The id, for the title attribute, so the information is not lost. */
  identifier: string;
}

/**
 * The author of a stored comment, as the UI should show them.
 *
 * The order is a real name, then an address, then an honest admission. The admission matters:
 * printing `github|10427812` where a name belongs reads as a bug in the page, and tells the
 * reader nothing they can act on.
 */
export function authorDisplay(comment: CommentLike | null | undefined): AuthorDisplay {
  const id = typeof comment?.userId === 'string' ? comment.userId.trim() : '';
  const stored = typeof comment?.userName === 'string' ? comment.userName.trim() : '';

  if (stored && !looksLikeAuthId(stored) && stored !== id) {
    const email = asEmail(stored);
    return { text: email || stored, nameMissing: false, identifier: id };
  }
  const email = asEmail(stored) || asEmail(id);
  if (email) return { text: email, nameMissing: false, identifier: id };
  return { text: 'Name not recorded', nameMissing: true, identifier: id || stored };
}

/** Initials for the avatar, or a neutral mark when there is no name to take them from. */
export function authorInitials(display: AuthorDisplay): string {
  if (display.nameMissing) return '?';
  const words = display.text.split(/[\s@._-]+/).filter(Boolean);
  return words.slice(0, 2).map(word => word[0]!.toUpperCase()).join('') || '?';
}

/**
 * The display name to STORE when a comment is written.
 *
 * Returns '' rather than the id when there is neither a name nor an address, which is the whole
 * difference from the old `user.name || user.id`: an empty field says "not captured", and an id
 * in a name field is indistinguishable from somebody actually being called that.
 */
export function captureName(user: UserLike | null | undefined): string {
  const name = typeof user?.name === 'string' ? user.name.trim() : '';
  if (name && !looksLikeAuthId(name)) return name;
  const email = asEmail(user?.email);
  if (email) return email;
  return '';
}
