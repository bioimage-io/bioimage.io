import { ColouredLabelRef, LABEL_COLOUR_UNCOLOURED, inStoredOrder, labelColoursFor } from '../colab/labelColours';

/**
 * Drawn before the dataset's label order has arrived, and for a label past
 * the first eight. Grey, not a palette colour: a palette colour guessed from
 * an incomplete list could belong to another label, and a mask would then
 * change colour under the user's eyes.
 */
export const LABEL_COLOUR_PENDING = LABEL_COLOUR_UNCOLOURED;

/**
 * Give the page's labels the colours every page uses (see labelColours), and
 * put them in the dataset's stored order, so the number keys 1 to 8 go to the
 * eight labels that have a colour, key 1 to the first.
 *
 * `order` is the dataset's labels in the broker's stored order, or null while
 * it has not arrived; the labels then keep the order they came in. A label the
 * page knows but the broker does not list (a URL naming a label folder the
 * record lacks) is placed after the listed ones, by name, as on the dataset
 * page (see inStoredOrder), so it can never take a listed label's colour.
 * `labelsComplete` says `labels` is every label the files hold (after
 * discovery), so a label only the record lists is dropped from the order.
 */
export function withDatasetColours<T extends { id: string; color: string }>(
  labels: T[],
  order: readonly ColouredLabelRef[] | null,
  labelsComplete = false,
): T[] {
  if (!order) return labels.map((l) => ({ ...l, color: LABEL_COLOUR_PENDING }));
  const ordered = inStoredOrder(order, labels.map((l) => ({ name: l.id })), labelsComplete);
  const colours = labelColoursFor(ordered);
  const position = new Map(ordered.map((l, i) => [l.name, i]));
  return labels
    .map((l) => ({ ...l, color: colours[l.id] ?? LABEL_COLOUR_PENDING }))
    .sort((a, b) => (position.get(a.id) ?? 0) - (position.get(b.id) ?? 0));
}

/**
 * Whether the store already holds exactly these labels, in this order, with
 * these colours (behind any the user picked), so writing `next` would change nothing. The order counts as
 * well as the colours: the number keys follow it, and the order can change
 * while no colour does (every label past the eighth, or the order re-read).
 */
export function sameLabelColours(
  next: readonly { id: string; color: string }[],
  current: readonly { id: string; color: string; defaultColor?: string }[],
): boolean {
  return (
    next.length === current.length &&
    next.every((l, i) => l.id === current[i].id && l.color === (current[i].defaultColor ?? current[i].color))
  );
}
