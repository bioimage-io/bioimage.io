import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';

/**
 * Whether the reader has asked for less motion.
 *
 * A hook and not a media query in the stylesheet, because the thing that moves here is inside an
 * SVG loaded through `<img>`, and page CSS does not reach into that. The `prefers-reduced-motion`
 * query written INSIDE the SVG does not do it either: measured by screenshotting the wheel three
 * times 700 ms apart with the preference emulated, and the pixels in the wheel's quadrant changed
 * every time, exactly as they did without it. So the choice has to be made out here, by handing
 * the `<img>` a different file.
 *
 * The FIRST value is read during render, not after mount. This app has no server render, so there
 * is no first-paint mismatch to protect against, and starting at `false` would hand a reader who
 * asked for less motion the spinning file for one commit before the swap. The effect is still
 * there, so the value tracks someone who changes the setting while the page is open.
 */
function readPrefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || !window.matchMedia) return false;
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(readPrefersReducedMotion);
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => setReduced(mq.matches);
    sync();
    // `addEventListener` is the current API, `addListener` the one older Safari has.
    if (mq.addEventListener) {
      mq.addEventListener('change', sync);
      return () => mq.removeEventListener('change', sync);
    }
    mq.addListener(sync);
    return () => mq.removeListener(sync);
  }, []);
  return reduced;
}

/**
 * The way in to the BioEngine from the Applications page.
 *
 * Applications are things you RUN, and the BioEngine is what runs them, so this page points at
 * the BioEngine page instead of offering the agent prompt the Models and Datasets pages offer.
 * `CopyAgentInstructions` hands an agent the `bioimageio-models` skill, which is about finding
 * and inspecting models; handing that to someone looking at applications sends them to the
 * wrong document. The two buttons are therefore alternatives on one page, never both.
 *
 * WHY THIS IS A LINK AND NOT A BUTTON. It navigates, so it is an anchor, and `react-router`'s
 * `Link` under the app's `HashRouter` renders `href="#/bioengine"`. That means middle click,
 * ctrl click and "copy link address" all work, which they do not on a button with an onClick.
 *
 * STYLING. A WHITE BUTTON WITH A GREY OUTLINE, the same treatment as the search box and the grey
 * AI instructions button beside it: `border-gray-200/70`, `bg-white/80`, the same shadow step,
 * transition, hover and press scale. An earlier version filled the button with the BioEngine
 * gradient and the owner turned it down, so the colour now lives in the TEXT and the chrome is
 * quiet. It is still the louder control of the two: `h-14` against that button's `h-12`, and a
 * 20px bold label against its 14px medium one.
 *
 * THE LABEL CARRIES THE BIOENGINE PAGE'S OWN GRADIENT, with its exact values:
 * `from-blue-600 via-purple-600 to-cyan-600`, clipped to the text, which is what
 * `BioEnginePageHeader.tsx` paints the word BioEngine with. Nothing is shifted a step this time,
 * and the reason is the SIZE. Measured over 400 interpolated points of that gradient on white, the
 * worst point is the cyan end at 3.35:1: under the 4.5:1 that body text needs, over the 3:1 that
 * WCAG 1.4.3 asks of LARGE text, which is 18.66px bold or more. The label is `text-xl font-bold`,
 * so 20px bold, which clears that bar with the page's palette untouched. A smaller label would
 * have to move the last stop to `cyan-700`, and that is the trade the earlier round made.
 *
 * NO BRIGHTNESS FILTER ON HOVER. The hover is the sibling button's: the border warms to
 * `blue-200/60`, the background goes to `white/90`, the shadow steps up. A `brightness()` filter
 * would multiply the gradient TEXT too and lighten it against white, which is the wrong direction
 * for contrast.
 *
 * THE WHEEL SPINS, which is what the owner asked for. The motion is a CSS keyframe animation
 * inside `bioengine-icon-spin.svg`, which is the shipped animated logo with the wordmark removed
 * and its SMIL rotate rewritten as that keyframe. The wheel's rim is a full circle and it turns
 * about its own centre, so nothing moves outside the box the icon already occupies and there is
 * no layout shift.
 *
 * THE WHEEL KEEPS ITS ORIGINAL COLOURS. The shipped `#448bff` wheel measures 3.29:1 against this
 * button's white, over the 3:1 that WCAG 1.4.11 asks of a graphic that carries meaning, so the
 * white recolour an earlier round needed for the gradient fill is gone and the artwork matches the
 * site's own `bioengine-icon.svg` again.
 *
 * REDUCED MOTION IS DONE BY SWAPPING THE FILE, and that is not belt and braces. The obvious
 * version, a `prefers-reduced-motion` media query inside the SVG, DOES NOT WORK through an
 * `<img>`: measured by screenshotting the wheel three times 700 ms apart with the preference
 * emulated, and the pixels in the wheel's quadrant changed on every pair, the same as without it.
 * `bioengine-icon-still.svg` is the same crop of the static twin the site already ships, and the
 * two render pixel-identical at rest at the same size, so the swap cannot shift or flash.
 *
 * The icon is DECORATIVE: `alt=""` plus `aria-hidden`, with the visible word carrying the
 * accessible name. Two reasons, and the second is not cosmetic. A screen reader would otherwise
 * read "BioEngine BioEngine", and the page test asserts that nothing on Applications has the alt
 * text `BioEngine`, which is how it still knows the old Launch BioEngine panel has not come back.
 */

const OpenBioEngineButton: React.FC = () => {
  const [tipOpen, setTipOpen] = useState(false);
  const tipRef = useRef<HTMLDivElement | null>(null);
  const reducedMotion = usePrefersReducedMotion();

  // Keep the hover text inside the viewport. Start centred, measure, then shift back by the
  // overflow. Same approach as Footer.tsx and CopyAgentInstructions.tsx, and it matters MORE
  // here: this button sits further left than that one, so a tooltip centred on it hangs off the
  // left edge by more, and a max-width alone does not move a box back onto the page.
  const clampTip = useCallback(() => {
    const tip = tipRef.current;
    if (!tip) return;
    tip.style.transform = 'translateX(-50%)';
    const margin = 8;
    const box = tip.getBoundingClientRect();
    let shift = 0;
    if (box.left < margin) {
      shift = margin - box.left;
    } else if (box.right > window.innerWidth - margin) {
      shift = window.innerWidth - margin - box.right;
    }
    tip.style.transform = `translateX(calc(-50% + ${Math.round(shift)}px))`;
  }, []);

  const openTip = useCallback(() => {
    setTipOpen(true);
    clampTip();
  }, [clampTip]);

  const closeTip = useCallback(() => setTipOpen(false), []);

  // Every sentence a visitor READS here is written as JSX text rather than pulled from a
  // constant, for the reason spelled out in CopyAgentInstructions.tsx: `npm run check-ui-text`
  // reads JSX text only, so copy parked in a module constant is invisible to the dash gate.
  return (
    <div
      className="relative inline-block"
      onMouseEnter={openTip}
      onMouseLeave={closeTip}
      onFocus={openTip}
      onBlur={closeTip}
    >
      <Link
        to="/bioengine"
        data-testid="open-bioengine"
        aria-describedby="open-bioengine-tip"
        className="h-14 inline-flex items-center justify-center gap-2.5 whitespace-nowrap rounded-lg border border-gray-200/70 bg-white/80 px-5 min-[1120px]:px-4 shadow-sm backdrop-blur-sm transition-all duration-300 hover:border-blue-200/60 hover:bg-white/90 hover:shadow-md active:scale-[0.97] motion-reduce:transition-none focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-300/50"
      >
        <img
          src={reducedMotion ? '/static/img/bioengine-icon-still.svg' : '/static/img/bioengine-icon-spin.svg'}
          data-testid="open-bioengine-wheel"
          data-spinning={reducedMotion ? 'false' : 'true'}
          alt=""
          aria-hidden="true"
          className="h-8 w-8 shrink-0"
        />
        {/*
          The page header's exact gradient, clipped to the glyphs, with `tracking-tight` from that
          same heading. 20px bold, which is what puts this text over the WCAG large-text bar, as
          the note above explains.
        */}
        <span className="bg-gradient-to-r from-blue-600 via-purple-600 to-cyan-600 bg-clip-text text-xl font-bold tracking-tight text-transparent">
          BioEngine
        </span>
      </Link>
      <div
        ref={tipRef}
        id="open-bioengine-tip"
        role="tooltip"
        style={{ transform: 'translateX(-50%)' }}
        className={`${tipOpen ? 'opacity-100' : 'opacity-0'} transition-opacity pointer-events-none absolute bottom-full left-1/2 mb-3 px-4 py-3 bg-gray-900/90 backdrop-blur-sm text-white text-xs rounded-xl shadow-xl w-max max-w-[min(20rem,calc(100vw-2rem))] whitespace-normal text-left leading-snug z-20 border border-gray-700/50`}
      >
        <span data-tip-text>
          Run and deploy applications and models in the cloud.
        </span>
        <div className="absolute top-full left-1/2 transform -translate-x-1/2 border-4 border-transparent border-t-gray-900/90" />
      </div>
    </div>
  );
};

export default OpenBioEngineButton;
