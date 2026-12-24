// A CLOSED footer tooltip must not hang off the side of the page.
//
// WHY THIS IS NOT A COSMETIC TEST. The tooltips are `opacity-0` and `pointer-events-none` when
// closed, but they are still laid out, so they still count towards the document's scroll width.
// The clamp used to run only on hover and focus, which left every closed tooltip at its
// unclamped centred position. Measured in a real browser on a model page at a 390px viewport:
// the de.NBI tooltip's box ended at x=439 while closed, the document's scrollWidth was 439
// against a 390 viewport, and so every page carrying this footer scrolled sideways by 49px. The
// cause is invisible until hovered, which is what made it survive this long.
//
// WHAT THIS CANNOT SEE: jsdom does not lay anything out, so it cannot measure a real scroll
// width. `getBoundingClientRect` is stubbed below to return the box the browser actually
// reported, and what is asserted is that the component RESPONDS to that box on mount, without
// anybody hovering. The end-to-end number (scrollWidth equal to the viewport) is a browser
// measurement, taken against an unchanged control that still reads 439.
import React from 'react';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import Footer from './Footer';

// The box the browser really reported for the overflowing tooltip at a 390px viewport.
const OVERFLOWING_BOX = { left: 119, right: 439, width: 320, top: 0, bottom: 40, height: 40, x: 119, y: 0 };

const stubRects = (box: typeof OVERFLOWING_BOX) => {
  const original = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function () {
    return { ...box, toJSON: () => box } as DOMRect;
  };
  return () => { Element.prototype.getBoundingClientRect = original; };
};

const renderFooter = () => render(<MemoryRouter><Footer /></MemoryRouter>);

describe('the footer hover texts, while CLOSED', () => {
  let restore: () => void;
  const originalWidth = window.innerWidth;

  beforeEach(() => {
    // What a phone reports. `innerWidth` has grown with the tooltip that sticks out, to 431, and
    // the width of the page is still 390. A clamp against the first leaves the overflow in place.
    Object.defineProperty(window, 'innerWidth', { value: 431, configurable: true, writable: true });
    Object.defineProperty(document.documentElement, 'clientWidth', { value: 390, configurable: true });
  });

  afterEach(() => {
    if (restore) restore();
    Object.defineProperty(window, 'innerWidth', { value: originalWidth, configurable: true, writable: true });
    delete (document.documentElement as any).clientWidth;
  });

  it('are pulled back inside the viewport on mount, with nobody hovering', () => {
    restore = stubRects(OVERFLOWING_BOX);
    renderFooter();

    const tips = screen.getAllByRole('tooltip');
    expect(tips.length).toBeGreaterThan(0);

    // 8px margin: shift = (390 - 8) - 439 = -57. The exact number matters less than the sign and
    // that it is not the untouched centred value, which is what the bug looked like.
    tips.forEach((tip) => {
      expect(tip.style.transform).toBe('translateX(calc(-50% + -57px))');
      expect(tip.style.transform).not.toBe('translateX(-50%)');
    });
  });

  it('are left centred when they already fit, so the clamp does not move what it need not', () => {
    // CONTROL. Without this, a clamp that shifted everything unconditionally would pass the case
    // above while dragging tooltips that were already fine.
    const FITS = { ...OVERFLOWING_BOX, left: 40, right: 360, width: 320, x: 40 };
    restore = stubRects(FITS);
    renderFooter();

    screen.getAllByRole('tooltip').forEach((tip) => {
      expect(tip.style.transform).toBe('translateX(calc(-50% + 0px))');
    });
  });

  it('are re-clamped when the window is resized', () => {
    // A phone rotating, or a desktop window being narrowed, changes which tooltips overflow.
    // Without the resize listener the page starts scrolling sideways again and stays that way.
    const FITS = { ...OVERFLOWING_BOX, left: 40, right: 360, width: 320, x: 40 };
    restore = stubRects(FITS);
    renderFooter();
    screen.getAllByRole('tooltip').forEach((tip) => {
      expect(tip.style.transform).toBe('translateX(calc(-50% + 0px))');
    });

    // Now make every box overflow and tell the page the viewport changed.
    restore();
    restore = stubRects(OVERFLOWING_BOX);
    window.dispatchEvent(new Event('resize'));

    screen.getAllByRole('tooltip').forEach((tip) => {
      expect(tip.style.transform).toBe('translateX(calc(-50% + -57px))');
    });
  });
});
