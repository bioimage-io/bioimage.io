/**
 * How to show a filename stem in a narrow column without hiding the part
 * that tells one row from the next.
 *
 * The dataset this was found on has stems like
 * `C2_0_0_0_BF_LED_matrix_full_BC`, `C2_0_0_0_BF_LED_matrix_full_BL`,
 * `C2_0_0_0_BF_LED_matrix_full_BR`. They differ in the LAST TWO characters,
 * and the list truncated from the right, so fifteen rows read
 * `C2_0_0_0_BF_LED_matrix_full...` and the one thing a person needs in order
 * to choose was the one thing cut off.
 *
 * So the stem is split: a head that may be truncated, and a tail that never
 * is. CSS does the truncation, which is why this returns two strings rather
 * than an ellipsised one: a character count here would have to guess the
 * column's pixel width and would be wrong at every other zoom level.
 */

/** How many trailing characters are always kept. */
export const STEM_TAIL = 10;

export interface StemParts {
  /** The leading part. May be visually truncated. */
  head: string;
  /** The trailing part. Must always be rendered in full. */
  tail: string;
}

export const stemParts = (stem: string, tailLength: number = STEM_TAIL): StemParts => {
  const s = stem ?? '';
  const keep = Math.max(0, Math.floor(tailLength));
  // A stem short enough to fit is not worth splitting: a head of '' would
  // make the layout jump between rows for no gain.
  if (keep === 0 || s.length <= keep) return { head: s, tail: '' };
  return { head: s.slice(0, s.length - keep), tail: s.slice(s.length - keep) };
};
