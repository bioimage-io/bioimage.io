import { RefObject, useCallback, useLayoutEffect, useRef, useState } from 'react';

/**
 * The floor, a few lines of text. It has to stay below what a laptop window leaves at 200% zoom
 * (about 150 to 200 px): a floor above the space there is puts the caret under the window again.
 */
export const MIN_FILL_HEIGHT_PX = 140;

/** The height that makes an element starting at `top` end at the bottom of the window. */
export function fillHeight(top: number, windowHeight: number, min = MIN_FILL_HEIGHT_PX): number {
  return Math.max(min, Math.floor(windowHeight - top));
}

/**
 * Size an element to end exactly at the bottom of the window, whatever is stacked above it.
 *
 * The code editor used to be `100vh` minus a fixed number of pixels, a guess at the toolbars above
 * it. Those toolbars wrap onto more rows as the window narrows, so the guess was wrong by 19 px at
 * 1440 wide and by 67 px at 1100. The editor scrolls its own lines and believes all of them are on
 * screen, so near the end of a file it put the caret below the window, where nobody could see it.
 *
 * `above` is an element whose height can change without this component rendering, such as a
 * toolbar with its own state. The page body is watched too, for things outside this component's
 * tree that push it down, such as a site-wide banner. `below` is something that has to stay on
 * screen under the element. Without room for it the page scrolls, and a caret on the first line can
 * then end up under the site header.
 */
export function useFillToWindowBottom<T extends HTMLElement>(
  above?: RefObject<HTMLElement>,
  below?: RefObject<HTMLElement>,
) {
  const ref = useRef<T>(null);
  const [height, setHeight] = useState<number | undefined>(undefined);
  const measured = useRef<number | undefined>(undefined);

  const measure = useCallback(() => {
    const el = ref.current;
    if (!el) return;
    // Measured from the top of the PAGE, so a page that happens to be scrolled does not grow it.
    const reserved = below?.current?.offsetHeight ?? 0;
    const next = fillHeight(el.getBoundingClientRect().top + window.scrollY, window.innerHeight - reserved);
    // Compared here and not left to React, which renders for the same number too while another update waits.
    if (next === measured.current) return;
    measured.current = next;
    setHeight(next);
  }, [below]);

  // After every render, because what sits above can appear or disappear with one. The same number again
  // is not set, so this settles rather than loops.
  useLayoutEffect(() => {
    measure();
    window.addEventListener('resize', measure);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(document.body);
    if (above?.current) observer?.observe(above.current);
    if (below?.current) observer?.observe(below.current);
    return () => {
      window.removeEventListener('resize', measure);
      observer?.disconnect();
    };
  });

  return { ref, height };
}
