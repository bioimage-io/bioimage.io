/** What a box belongs to, in the coordinates of the window. */
export interface Anchor {
  top: number;
  bottom: number;
  /** The middle of it, from left to right. */
  center: number;
}

export interface PlacedBox {
  top: number;
  left: number;
  /** Where the arrow goes, from the left edge of the box, so that it points at the anchor. */
  arrow: number;
  below: boolean;
}

const MARGIN = 8;
/** Less at the top, where a few pixels decide whether a box still fits above its anchor. */
const MARGIN_TOP = 4;
const GAP = 10;

const within = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high));

/**
 * Where to put a box that hangs over something, so that all of it is in the window.
 *
 * Above the anchor and centred on it. Near an edge it moves in, and the arrow moves back. When it
 * would come to lie on the anchor itself, which then could not be clicked, it goes below.
 */
export function placeBox(
  anchor: Anchor,
  box: { width: number; height: number },
  screen: { width: number; height: number },
): PlacedBox {
  const left = within(anchor.center - box.width / 2, MARGIN, screen.width - box.width - MARGIN);
  const arrow = within(anchor.center - left, 16, box.width - 16);
  const above = Math.max(MARGIN_TOP, anchor.top - GAP - box.height);
  if (above + box.height <= anchor.top) return { top: above, left, arrow, below: false };
  return { top: within(anchor.bottom + GAP, MARGIN, screen.height - box.height - MARGIN), left, arrow, below: true };
}
