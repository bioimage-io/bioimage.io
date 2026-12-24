/**
 * Comparing the emoji an artifact was given with the one written in its rdf.yaml.
 *
 * This lives outside the editor component because the comparison, not the dialog, is where the
 * fault was: an artifact with NO emoji could not be saved at all. The stored side arrives already
 * coerced with `|| null`, the yaml side is `undefined` when the key is simply absent, and
 * `undefined !== null`, so every save on such an artifact was refused with a message asking for
 * the field to be set to the four-character string "null".
 *
 * WHAT COUNTS AS "NO EMOJI" IS DELIBERATELY NARROW: absent, null, and a string that is empty or
 * only whitespace. Anything else that is not a string, a number or an object or a list, is a
 * MISMATCH rather than an absence. Collapsing every non-string to "none" would widen the check
 * instead of repairing it: `id_emoji: 42` or `id_emoji: {a: 1}` would then save, the save path
 * spreads the yaml manifest over the stored one, and the value reaches the pages that render
 * `manifest.id_emoji` directly, where an object is the React error "Objects are not valid as a
 * React child" and a number is simply an emoji the contributor was never assigned.
 *
 * THE COMPARISON IS UNTRIMMED, for the same reason. `"🧪 "` with a trailing space is not the
 * emoji the artifact was given, and since the save stores what the yaml says, accepting it would
 * leave a stored `id_emoji` that differs from the assigned one. Whitespace is only ever read as
 * "no emoji", never trimmed away from a value that is then accepted.
 */

/** Absent, null, or a string carrying nothing but whitespace: the three ways of having no emoji. */
const isNoEmoji = (value: unknown): boolean =>
  value === undefined || value === null || (typeof value === 'string' && value.trim() === '');

/**
 * The emoji a side carries: the string itself, `null` for no emoji at all, and `INVALID` for a
 * value that is present but is not a string. `INVALID` never equals anything, including itself,
 * so a non-string always reads as a mismatch.
 */
const INVALID = Symbol('not a string');

const classify = (value: unknown): string | null | typeof INVALID => {
  if (isNoEmoji(value)) return null;
  return typeof value === 'string' ? value : INVALID;
};

/**
 * The emoji an artifact or a manifest actually carries, with the ways of carrying none collapsed
 * to `null`. A present value that is not a string is returned as `null` here as well, because a
 * caller asking "what emoji is this" has no string to show; use `emojiFieldError` to decide
 * whether a written value is acceptable.
 */
export const normaliseEmoji = (value: unknown): string | null => {
  const classified = classify(value);
  return typeof classified === 'string' ? classified : null;
};

/**
 * The message to show when the written emoji does not match the assigned one, or `null` when
 * they agree. `fieldLabel` names the field so the legacy `nickname_icon` can share this.
 *
 * The message never prints a JavaScript value: when there is no assigned emoji it asks for the
 * field to be REMOVED, which is a thing a person can do, rather than for the text "null".
 */
export const emojiFieldError = (
  assigned: unknown,
  written: unknown,
  fieldLabel: string,
): string | null => {
  const assignedEmoji = classify(assigned);
  const writtenEmoji = classify(written);
  // A stored value that is not a string cannot be named in a message and must not be blessed by
  // writing it back, so it is treated as no assigned emoji: the remedy is to remove the field.
  const assignedText = typeof assignedEmoji === 'string' ? assignedEmoji : null;
  if (writtenEmoji !== INVALID && assignedEmoji !== INVALID && writtenEmoji === assignedEmoji) {
    return null;
  }
  return assignedText
    ? `${fieldLabel} must be ${assignedText}, the emoji this artifact was given.`
    : `${fieldLabel} must be removed, because this artifact has no assigned emoji.`;
};
