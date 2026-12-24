import React, { useEffect, useRef, useState } from 'react';

/**
 * A small "i" that reveals one explanation on CLICK, for the training pages.
 *
 * Why not `HintTooltip`, which already exists
 * -------------------------------------------
 * That one is hover-only: it reveals on `group-hover` and is
 * `pointer-events-none`, which is right for a one-line reason on a disabled
 * button. It is the wrong mechanism for help text, for two reasons a
 * click-through found. It cannot be reached by keyboard or on a touch screen,
 * so the help would be unavailable to anyone not using a mouse; and it stays
 * in the DOM at `opacity-0`, so there is no state in which the explanation is
 * closed as far as a reader or a test is concerned.
 *
 * This one is a real disclosure: closed until asked for, open until dismissed,
 * reachable by Tab and Enter, and ABSENT from the tree when closed rather than
 * transparent. The last part matters beyond tidiness: a guard that counts
 * visible help text cannot tell `opacity-0` from shown.
 *
 * Why it exists at all
 * --------------------
 * A click-through found permanent explanatory text under every one of seven
 * form fields, plus a paragraph above the split builder and another on the runs
 * page. All of it true, all of it read once and then re-read on every visit.
 * The review was one short sentence of visible text per section and the rest
 * behind an info button, so the rest needs somewhere to live.
 */

export interface InfoButtonProps {
  /** What the button explains. Plain text, or rich content for a list. */
  children: React.ReactNode;
  /** Names the thing being explained, for the button's accessible label. */
  label: string;
  /** Which side the panel opens towards, when the button sits near an edge. */
  align?: 'left' | 'right';
  className?: string;
}

const InfoButton: React.FC<InfoButtonProps> = ({ children, label, align = 'left', className }) => {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLSpanElement>(null);

  // Dismissal, both ways a reader expects. Bound only while open, so a page
  // with a dozen of these adds no listeners until one is actually used.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setOpen(false);
        // A dialog around it listens on the window, and would close as well.
        e.stopPropagation();
      }
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  return (
    <span ref={wrapRef} className={`relative inline-flex ${className ?? ''}`}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-label={`About ${label}`}
        className={`inline-flex items-center justify-center w-4 h-4 rounded-full border transition-[background-color,border-color,color,transform] duration-150 ease-out active:scale-[0.9] ${
          open
            ? 'border-purple-300 bg-purple-50 text-purple-600'
            : 'border-gray-300 bg-white text-gray-400 hover:border-purple-300 hover:text-purple-500'
        }`}
      >
        {/* SVG only, per the page's icon rule. A lowercase "i" as a glyph
            renders differently in every font stack the site is served with. */}
        <svg className="w-2.5 h-2.5" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="8" cy="3.6" r="1.1" fill="currentColor" />
          <path
            d="M8 6.6v6"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
          />
        </svg>
      </button>
      {open && (
        <span
          role="note"
          // `animate-scaleIn` is the site's own popover entrance (index.css):
          // 0.18s on a strong ease-out, from scale(0.95), never from 0, since
          // a panel that grows out of nothing reads as appearing from
          // somewhere other than the button. The origin class below anchors it
          // to the button's corner, which the keyframe does not set.
          className={`absolute top-full z-30 mt-1.5 w-60 rounded-lg border border-gray-200 bg-white px-3 py-2 text-[0.7rem] font-normal leading-relaxed text-gray-600 shadow-lg animate-scaleIn ${
            align === 'right' ? 'right-0 origin-top-right' : 'left-0 origin-top-left'
          }`}
        >
          {children}
        </span>
      )}
    </span>
  );
};

export default InfoButton;
