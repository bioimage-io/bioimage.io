/**
 * How wide the model runner's host has to be before its menu bar is reachable.
 *
 * The runner opens ij.imjoy.io in an iframe. That page is cross-origin, so nothing here can
 * restyle its menu bar, reflow it, or wrap it: the only lever on this side is how much width the
 * frame is given and whether the space around it can be scrolled.
 *
 * MEASURED at a 390 px viewport, the narrowest phone this site is checked at. The host was
 * 336 px wide, its right edge at 363, and the File item sat at x 453 with its right edge at 474.
 * So File was 90 px past the edge of the frame, with no scroller anywhere in the ancestry: there
 * was no gesture, at any zoom, that would reach it. The menu was not merely cramped, it was
 * unreachable, which is what made it a defect rather than a rough edge.
 *
 * 520 gives the 474 px the menu actually needs plus 46 px of slack, so a slightly wider menu in a
 * later ImageJ.JS release does not silently reintroduce the same failure. It is a MINIMUM, not a
 * width: above it the host still fills its container, so nothing changes on a desktop.
 *
 * WHY THE BOX AROUND IT DOES NOT SCROLL. It did, and a phone still could not reach File. ImageJ
 * scrolls whatever is around it while it starts, which left File, Edit and Image off the left edge,
 * and a swipe never comes back out of its page, so nobody could undo that. So the box is clipped,
 * which nothing can scroll, and two buttons outside the frame say which side of it is shown. At the
 * left side every menu from File to Window is in view on a 390 px phone.
 */
export const RUNNER_MIN_WIDTH_PX = 520;

export type RunnerSide = 'left' | 'right';

/**
 * Where the host sits in the box around it. A percentage of `left` is of that box, so this is 0
 * whenever the host fits, on either side.
 */
export const runnerHostOffset = (side: RunnerSide): string =>
  side === 'right' ? `min(0px, calc(100% - ${RUNNER_MIN_WIDTH_PX}px))` : '0px';

/**
 * Whether a viewport is narrow enough that the host will be wider than it, and the container
 * therefore has to offer its other side. Exported for the test rather than used at runtime: a
 * container query in index.css shows the buttons, which needs no JavaScript.
 */
export const runnerHostOverflows = (viewportWidth: number): boolean =>
  viewportWidth < RUNNER_MIN_WIDTH_PX;

/**
 * How much of the image viewer has to be in the window while it starts.
 *
 * A browser may pause a frame of another site that is out of view. Measured on emulated phones up
 * to 732 px high: the viewer began just below the window, never finished starting, and Run stayed
 * locked until somebody happened to scroll down. The text above it also grows while it loads, by
 * up to 144 px on a 390 px wide phone, so a viewer that is only just in view does not stay there.
 */
export const VIEWER_ROOM_PX = 200;

/** Whether the page has to move for the viewer to start, from where its card is in the window. */
export const viewerIsOutOfView = (cardTop: number, windowHeight: number): boolean =>
  cardTop > windowHeight - VIEWER_ROOM_PX;
