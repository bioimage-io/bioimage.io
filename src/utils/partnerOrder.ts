/**
 * The order the partner row is drawn in.
 *
 * The row reshuffles itself on a timer, and two of the partners cannot sit next to each other:
 * "ZeroCostDL4Mic" and "DL4MicEverywhere" are both long enough that their labels run into one
 * another when they land side by side. They are matched by id rather than by display name,
 * because the name is free text in the collection config and can be edited without anyone
 * thinking about this file.
 *
 * THE ROW IS NOT A LOOP. PartnerScroll renders the list once, in a horizontally scrolling
 * container, so the last tile has no neighbour on its right and the first none on its left.
 * Only straight-line adjacency is repaired here. If the row is ever made to wrap around, the
 * pair would also have to be kept apart at the seam, and both this function and its test would
 * have to be changed together.
 */

/** The two partner ids that must not end up beside each other. */
export const KEEP_APART: readonly [string, string] = ['zero', 'dl4miceverywhere'];

/**
 * Move one of the pair so they are no longer neighbours, in place, and return the array.
 *
 * ONE SWAP, NOT A RETRY LOOP. Re-shuffling until the pair happens to fall apart has no bound on
 * how long it runs, and on a short list it can run for a very long time. This finds a single
 * position to swap into, which always exists for three items or more, so the work is the same
 * every time.
 *
 * It does nothing when the list does not hold both of them, or holds fewer than three items. In
 * a list of two there is no arrangement that keeps them apart, and silently dropping one would
 * be worse than showing both.
 */
export function separateAdjacentPair<T>(
  items: T[],
  idOf: (item: T) => string | undefined,
  pair: readonly [string, string] = KEEP_APART,
): T[] {
  if (items.length < 3) return items;

  const first = items.findIndex(item => idOf(item) === pair[0]);
  const second = items.findIndex(item => idOf(item) === pair[1]);
  if (first === -1 || second === -1) return items;

  const left = Math.min(first, second);
  const right = Math.max(first, second);
  if (right - left !== 1) return items;

  // Somewhere to put the right-hand one that is not beside the left-hand one. Failing that, do
  // the same for the left-hand one. For three items or more at least one of the two succeeds:
  // the only case where neither does needs both of them within one step of each end at once,
  // which cannot happen once there are three positions.
  const target = (anchor: number, moving: number): number =>
    items.findIndex((_, index) => index !== moving && Math.abs(index - anchor) > 1);

  let moving = right;
  let destination = target(left, right);
  if (destination === -1) {
    moving = left;
    destination = target(right, left);
  }
  if (destination === -1) return items;

  const held = items[moving];
  items[moving] = items[destination];
  items[destination] = held;
  return items;
}

/**
 * A Fisher-Yates shuffle, with the one pair that must not touch pulled apart afterwards.
 *
 * `random` is a parameter so a test can drive it with a seeded generator rather than hoping ten
 * thousand runs of the real one happen to produce the arrangement it is looking for.
 */
export function shufflePartnerOrder<T>(
  items: readonly T[],
  idOf: (item: T) => string | undefined,
  pair: readonly [string, string] = KEEP_APART,
  random: () => number = Math.random,
): T[] {
  const shuffled = [...items];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const held = shuffled[i];
    shuffled[i] = shuffled[j];
    shuffled[j] = held;
  }
  return separateAdjacentPair(shuffled, idOf, pair);
}
