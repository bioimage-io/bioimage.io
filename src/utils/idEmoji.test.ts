/**
 * The emoji check that stopped an artifact without an emoji from being saved at all.
 *
 * Measured on the live site before the fix: a draft whose manifest had no `id_emoji` could not be
 * saved from the editor, and the refusal asked for the field to be set to "null". The two cases
 * that matter are therefore the ABSENT/ABSENT pair, which must be accepted, and the MISMATCHED
 * pair, which must still be refused, so the check is repaired rather than deleted.
 */
import { normaliseEmoji, emojiFieldError } from './idEmoji';

const FIELD = "The 'id_emoji' field";

describe('normaliseEmoji', () => {
  it('treats the three ways of having no emoji as the same', () => {
    expect(normaliseEmoji(undefined)).toBeNull();
    expect(normaliseEmoji(null)).toBeNull();
    expect(normaliseEmoji('')).toBeNull();
    expect(normaliseEmoji('   ')).toBeNull();
  });

  it('keeps an emoji EXACTLY, padding included, because the save stores what the yaml says', () => {
    expect(normaliseEmoji('\u{1F9EA}')).toBe('\u{1F9EA}');
    expect(normaliseEmoji(' \u{1F42C} ')).toBe(' \u{1F42C} ');
  });

  it('has no string to report for a non-string', () => {
    // It reports null, but that does NOT mean such a value is acceptable: whether it may be
    // SAVED is `emojiFieldError`'s decision, and the cases below show it is refused.
    expect(normaliseEmoji(42)).toBeNull();
    expect(normaliseEmoji({})).toBeNull();
    expect(normaliseEmoji(['\u{1F9EA}'])).toBeNull();
  });
});

describe('emojiFieldError', () => {
  it('accepts an artifact with no emoji and a manifest with no emoji, which is the save that was refused', () => {
    // Exactly the pair the editor produced: the stored side coerced to null by `|| null`, the
    // yaml side absent and so undefined.
    expect(emojiFieldError(null, undefined, FIELD)).toBeNull();
    expect(emojiFieldError(undefined, undefined, FIELD)).toBeNull();
    expect(emojiFieldError(null, '', FIELD)).toBeNull();
  });

  it('accepts a manifest that carries the emoji the artifact was given', () => {
    expect(emojiFieldError('\u{1F9EA}', '\u{1F9EA}', FIELD)).toBeNull();
  });

  it('still refuses a manifest that carries a DIFFERENT emoji', () => {
    const error = emojiFieldError('\u{1F9EA}', '\u{1F42C}', FIELD);
    expect(error).toBe(`${FIELD} must be \u{1F9EA}, the emoji this artifact was given.`);
  });

  it('still refuses a manifest that drops the emoji the artifact has', () => {
    const error = emojiFieldError('\u{1F9EA}', undefined, FIELD);
    expect(error).toBe(`${FIELD} must be \u{1F9EA}, the emoji this artifact was given.`);
  });

  it('refuses an emoji added to an artifact that has none, and asks for a removal, not for "null"', () => {
    const error = emojiFieldError(null, '\u{1F42C}', FIELD);
    expect(error).toBe(`${FIELD} must be removed, because this artifact has no assigned emoji.`);
  });

  it('never prints the text null, whichever side is missing', () => {
    const messages = [
      emojiFieldError(null, '\u{1F42C}', FIELD),
      emojiFieldError(undefined, '\u{1F42C}', FIELD),
      emojiFieldError('\u{1F9EA}', undefined, FIELD),
      emojiFieldError('\u{1F9EA}', null, FIELD),
    ].filter((m): m is string => m !== null);
    expect(messages).toHaveLength(4);
    for (const message of messages) {
      expect(message).not.toMatch(/null|undefined/);
    }
  });

  it('refuses a value that is not a string, rather than reading it as no emoji at all', () => {
    // THE WIDENING THIS CASE EXISTS TO CATCH. Collapsing every non-string to "no emoji" would
    // let `id_emoji: 42` and `id_emoji: {a: 1}` save on an artifact that has no emoji, and the
    // save path writes the yaml value onto the record: an object then reaches the pages that
    // render `manifest.id_emoji` directly, which is the React error "Objects are not valid as a
    // React child", and a number becomes an emoji the contributor was never assigned.
    expect(emojiFieldError(null, 42, FIELD)).toBe(
      `${FIELD} must be removed, because this artifact has no assigned emoji.`,
    );
    expect(emojiFieldError(null, { a: 1 }, FIELD)).toBe(
      `${FIELD} must be removed, because this artifact has no assigned emoji.`,
    );
    expect(emojiFieldError(null, ['\u{1F9EA}'], FIELD)).not.toBeNull();
    expect(emojiFieldError(null, true, FIELD)).not.toBeNull();
    expect(emojiFieldError('\u{1F9EA}', 42, FIELD)).toBe(
      `${FIELD} must be \u{1F9EA}, the emoji this artifact was given.`,
    );
    expect(emojiFieldError('\u{1F9EA}', { a: 1 }, FIELD)).not.toBeNull();
  });

  it('refuses a stored value that is not a string too, instead of blessing it', () => {
    // Both sides carrying the same broken value still refuses, and asks for a removal, because
    // accepting it would write that value back onto the record.
    expect(emojiFieldError(42, 42, FIELD)).toBe(
      `${FIELD} must be removed, because this artifact has no assigned emoji.`,
    );
  });

  it('refuses a padded emoji, because the padded string is what would be stored', () => {
    expect(emojiFieldError('\u{1F9EA}', '\u{1F9EA} ', FIELD)).toBe(
      `${FIELD} must be \u{1F9EA}, the emoji this artifact was given.`,
    );
    expect(emojiFieldError('\u{1F9EA}', ' \u{1F9EA}', FIELD)).not.toBeNull();
    // Whitespace alone is still read as no emoji, which is the one place padding is tolerated:
    // it means the field is empty, not that it carries a different value.
    expect(emojiFieldError(null, '   ', FIELD)).toBeNull();
    expect(emojiFieldError('\u{1F9EA}', '   ', FIELD)).toBe(
      `${FIELD} must be \u{1F9EA}, the emoji this artifact was given.`,
    );
  });

  it('names whichever field it was asked about, so the legacy icon field can share it', () => {
    const legacy = "Legacy nickname field 'config.bioimageio.nickname_icon'";
    expect(emojiFieldError('\u{1F9EA}', '\u{1F42C}', legacy)).toBe(
      `${legacy} must be \u{1F9EA}, the emoji this artifact was given.`,
    );
  });
});
