import React, { useEffect, useId, useRef, useState } from 'react';
import { CONTINUE_ACTION } from './trainingVocabulary';

export interface ContinueToTrainingProps {
  /** Why it cannot continue yet, in a few words; null when it can. */
  blocked: string | null;
  onContinue: () => void;
  /** Whether a reason is being shown. Which one is `blocked` at that moment, and it can change meanwhile. */
  onHint?: (shown: boolean) => void;
  className: string;
  /** For the wrapper, e.g. full width. */
  wrapperClassName?: string;
  /** Show the reason above the button, where the box below it would cut it off. */
  hintAbove?: boolean;
}

/**
 * The way from a data split to the Train page.
 *
 * Blocked, it stays reachable and says why. A `disabled` button gets no focus
 * and no tap, so only a mouse would ever learn the reason. `aria-disabled`
 * keeps it announced as disabled, and the handler refuses the click.
 */
const ContinueToTraining: React.FC<ContinueToTrainingProps> = ({
  blocked,
  onContinue,
  onHint,
  className,
  wrapperClassName = '',
  hintAbove = false,
}) => {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [tapped, setTapped] = useState(false);
  const wrap = useRef<HTMLSpanElement>(null);
  const reasonId = useId();
  const shown = blocked !== null && (hovered || focused || tapped);

  const report = useRef(onHint);
  report.current = onHint;
  useEffect(() => {
    report.current?.(shown);
  }, [shown]);

  useEffect(() => {
    if (!shown) return undefined;
    const hide = () => {
      setHovered(false);
      setFocused(false);
      setTapped(false);
    };
    const onDown = (e: Event) => {
      if (!wrap.current?.contains(e.target as Node)) hide();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') hide();
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [shown]);

  return (
    <span
      ref={wrap}
      className={`relative inline-flex ${wrapperClassName}`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      <button
        type="button"
        aria-disabled={blocked !== null}
        aria-describedby={blocked !== null ? reasonId : undefined}
        onFocus={() => setFocused(true)}
        onBlur={() => {
          setFocused(false);
          setTapped(false);
        }}
        onClick={() => {
          if (blocked !== null) setTapped(true);
          else onContinue();
        }}
        className={`${className} ${blocked !== null ? 'opacity-50 cursor-not-allowed' : 'active:scale-[0.97]'}`}
      >
        {CONTINUE_ACTION}
      </button>
      {blocked !== null && (
        <span id={reasonId} className="sr-only">
          {blocked}
        </span>
      )}
      {shown && (
        <span
          aria-hidden="true"
          data-testid="continue-hint"
          className={`pointer-events-none absolute right-0 z-30 w-max max-w-[15rem] ${
            hintAbove ? 'bottom-full mb-2 origin-bottom-right' : 'top-full mt-2 origin-top-right'
          } animate-scaleIn rounded-md bg-gray-900 px-2.5 py-1.5 text-xs leading-snug text-white shadow-lg motion-reduce:animate-none`}
        >
          {blocked}
        </span>
      )}
    </span>
  );
};

export default ContinueToTraining;
