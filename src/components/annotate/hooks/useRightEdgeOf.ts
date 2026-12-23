import { useEffect, useState } from 'react';

export const POLL_MS = 250;
/** 10 s of polling, then the fallback (or the last measurement) stays. */
export const POLL_LIMIT = 40;

/**
 * The right edge, in viewport pixels, of the first element matching
 * `selector`, kept current as that element resizes (a tool bar that
 * collapses or expands) and as the window resizes. `fallback` until the
 * element exists. Pass a `remountKey` that changes when the element is taken
 * away and put back, so that the new one is found and observed.
 *
 * Used to place a floating panel beside another one whose width depends on
 * its content, instead of guessing a fixed offset that the other panel's
 * width can overrun.
 */
export function useRightEdgeOf(selector: string, fallback: number, remountKey?: unknown): number {
  const [edge, setEdge] = useState(fallback);
  useEffect(() => {
    let el: Element | null = null;
    let ro: ResizeObserver | null = null;
    const measure = () => {
      if (!el || !el.isConnected) el = document.querySelector(selector);
      if (!el) return;
      const right = Math.round(el.getBoundingClientRect().right);
      setEdge((prev) => (prev === right ? prev : right));
    };
    measure();
    // The element may mount after this hook (it renders conditionally), so
    // poll briefly until it exists, then observe it. The poll gives up after
    // POLL_LIMIT tries: on a page that never renders the element it would
    // otherwise run for as long as the page is open.
    let tries = 0;
    const poll = window.setInterval(() => {
      tries += 1;
      measure();
      if (el && typeof ResizeObserver !== 'undefined' && !ro) {
        ro = new ResizeObserver(measure);
        ro.observe(el);
        window.clearInterval(poll);
      } else if (tries >= POLL_LIMIT) {
        window.clearInterval(poll);
      }
    }, POLL_MS);
    window.addEventListener('resize', measure);
    return () => {
      window.clearInterval(poll);
      window.removeEventListener('resize', measure);
      ro?.disconnect();
    };
  }, [selector, remountKey]);
  return edge;
}
