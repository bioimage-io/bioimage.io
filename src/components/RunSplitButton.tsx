import React, { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ChevronDownIcon, XMarkIcon } from '@heroicons/react/24/outline';
import HintTooltip from './HintTooltip';

/** What stands between the button and its arrow: how the last run ended, or that one is going on. */
export interface RunState {
  /** `old` is a result from before the last change. */
  kind: 'running' | 'passed' | 'failed' | 'old';
  text: string;
  /** Said to a screen reader instead of the text. */
  label: string;
  hint?: string;
  /** Opens the result, or the steps of the run that is going on. Without it there is nothing to open. */
  onOpen?: () => void;
}

interface RunSplitButtonProps {
  icon: React.ReactNode;
  label: string;
  onRun: () => void;
  disabled?: boolean;
  /** What it does, or why it cannot be pressed. Shown on the button and at the top of the dialog. */
  hint: string;
  state?: RunState | null;
  /** The heading of the dialog behind the arrow, and what the arrow is called. */
  dialogTitle: string;
  /** The button at the end of the dialog. */
  runLabel: string;
  children: React.ReactNode;
}

const NARROW = 640;
const WIDTH = 400;
const EASE = 'cubic-bezier(0.23, 1, 0.32, 1)';

const TONES: Record<RunState['kind'], string> = {
  running: 'text-blue-700 bg-blue-50 hover:bg-blue-100',
  passed: 'text-green-800 bg-green-50 hover:bg-green-100',
  failed: 'text-red-700 bg-red-50 hover:bg-red-100',
  old: 'text-gray-600 bg-gray-50 hover:bg-gray-100',
};
const SIGNS: Record<Exclude<RunState['kind'], 'running'>, string> = {
  passed: 'M5 13l4 4L19 7',
  failed: 'M6 18L18 6M6 6l12 12',
  old: 'M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z',
};

/**
 * One button that runs something, with the last result and an arrow for its dialog. Validate format and Test
 * model are both this.
 *
 * The dialog hangs under the button. On a phone it comes up from the lower edge, over the full width.
 */
const RunSplitButton: React.FC<RunSplitButtonProps> = ({
  icon, label, onRun, disabled = false, hint, state, dialogTitle, runLabel, children,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [place, setPlace] = useState<React.CSSProperties>({});
  const [isNarrow, setIsNarrow] = useState(false);
  const bar = useRef<HTMLDivElement>(null);
  const arrow = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const titleId = useId();

  const close = useCallback((backToArrow = true) => {
    setIsOpen(false);
    if (backToArrow) arrow.current?.focus();
  }, []);

  // Under the button, and moved back as far as it would run out of the window.
  useLayoutEffect(() => {
    if (!isOpen) return undefined;
    const settle = () => {
      const narrow = window.innerWidth < NARROW;
      setIsNarrow(narrow);
      if (narrow || !bar.current) return;
      const { left, bottom } = bar.current.getBoundingClientRect();
      const fits = Math.max(8, Math.min(left, document.documentElement.clientWidth - 8 - WIDTH));
      setPlace({ left: fits, top: bottom + 8, maxHeight: `calc(100vh - ${bottom + 24}px)`, width: WIDTH, transformOrigin: `${left - fits + 24}px top` });
    };
    settle();
    window.addEventListener('resize', settle);
    window.addEventListener('scroll', settle, true);
    return () => {
      window.removeEventListener('resize', settle);
      window.removeEventListener('scroll', settle, true);
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return undefined;
    panel.current?.focus();
    const onPointer = (event: MouseEvent) => {
      const target = event.target as Node;
      if (!panel.current?.contains(target) && !bar.current?.contains(target)) close(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      close();
    };
    document.addEventListener('mousedown', onPointer);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('mousedown', onPointer);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [isOpen, close]);

  /** The keyboard stays in the dialog while it is open. */
  const keepFocusInside = (event: React.KeyboardEvent) => {
    if (event.key !== 'Tab' || !panel.current) return;
    const stops = Array.from(panel.current.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), summary, a[href]'))
      .filter((stop) => stop.offsetParent !== null);
    if (stops.length === 0) return;
    const [first, last] = [stops[0], stops[stops.length - 1]];
    const isAtEdge = event.shiftKey ? document.activeElement === first || document.activeElement === panel.current : document.activeElement === last;
    if (!isAtEdge) return;
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  };

  return (
    <>
      <div
        ref={bar}
        role="group"
        aria-label={label}
        className="flex h-10 w-full rounded-md border border-gray-300 bg-white divide-x divide-gray-300 text-sm font-medium shadow-sm sm:w-auto"
      >
        <HintTooltip hint={isOpen ? undefined : hint} className="flex-1 sm:flex-none min-w-0">
          <button
            type="button"
            onClick={onRun}
            disabled={disabled}
            className="inline-flex flex-1 items-center justify-center gap-2 px-3 rounded-l-md text-gray-700 whitespace-nowrap transition-[background-color,transform] duration-150 ease-out enabled:active:scale-[0.98] enabled:hover:bg-gray-50 disabled:cursor-not-allowed disabled:text-gray-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500"
          >
            <span aria-hidden="true" className="flex-shrink-0 [&>svg]:h-[18px] [&>svg]:w-[18px]">{icon}</span>
            {label}
          </button>
        </HintTooltip>
        {state && (
          <HintTooltip hint={state.hint}>
          <button
            type="button"
            onClick={state.onOpen}
            disabled={!state.onOpen}
            aria-label={state.label}
            data-testid="run-state"
            className={`inline-flex items-center gap-1.5 px-2.5 whitespace-nowrap transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500 ${TONES[state.kind]}`}
          >
            {state.kind === 'running' ? (
              <svg className="h-4 w-4 animate-spin" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
              </svg>
            ) : (
              <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.25} d={SIGNS[state.kind]} />
              </svg>
            )}
            <span data-testid="run-state-text">{state.text}</span>
          </button>
          </HintTooltip>
        )}
        <button
          ref={arrow}
          type="button"
          onClick={() => (isOpen ? close() : setIsOpen(true))}
          aria-haspopup="dialog"
          aria-expanded={isOpen}
          aria-label={`${dialogTitle}: options`}
          className="inline-flex w-9 flex-shrink-0 items-center justify-center rounded-r-md text-gray-500 transition-colors duration-150 hover:bg-gray-50 hover:text-gray-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500"
        >
          <ChevronDownIcon
            aria-hidden="true"
            className={`h-4 w-4 stroke-2 ${isOpen ? 'rotate-180' : ''}`}
            style={{ transition: `transform 160ms ${EASE}` }}
          />
        </button>
      </div>
      {isOpen && createPortal(
        <>
          <style>{`
            @keyframes run-dialog-in { from { opacity: 0; transform: scale(0.97); } }
            @keyframes run-sheet-in { from { transform: translateY(100%); } }
            @keyframes run-fade-in { from { opacity: 0; } }
            .run-dialog { animation: run-dialog-in 160ms ${EASE}; }
            .run-sheet { animation: run-sheet-in 240ms cubic-bezier(0.32, 0.72, 0, 1); }
            .run-backdrop { animation: run-fade-in 160ms ease-out; }
            @media (prefers-reduced-motion: reduce) { .run-dialog, .run-sheet { animation: run-fade-in 120ms ease-out; } }
          `}</style>
          {isNarrow && <div className="run-backdrop fixed inset-0 z-[90] bg-black/40" aria-hidden="true" />}
          <div
            ref={panel}
            role="dialog"
            aria-modal={isNarrow}
            aria-labelledby={titleId}
            tabIndex={-1}
            onKeyDown={keepFocusInside}
            style={isNarrow ? undefined : place}
            className={`fixed z-[91] flex flex-col bg-white text-left focus:outline-none ${isNarrow
              ? 'run-sheet inset-x-0 bottom-0 max-h-[85vh] rounded-t-2xl shadow-2xl'
              : 'run-dialog rounded-xl border border-gray-200 shadow-xl'}`}
          >
            <div className="flex items-start justify-between gap-4 px-5 pt-4">
              <div>
                <h3 id={titleId} className="text-base font-semibold text-gray-900">{dialogTitle}</h3>
                <p className="mt-1 text-sm text-gray-500">{hint}</p>
              </div>
              <button
                type="button"
                onClick={() => close()}
                aria-label="Close"
                className="-mr-1.5 rounded-md p-1.5 text-gray-400 transition-colors duration-150 hover:bg-gray-100 hover:text-gray-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              >
                <XMarkIcon className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
            <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-4">{children}</div>
            <div className="flex justify-end border-t border-gray-100 px-5 py-3">
              <button
                type="button"
                disabled={disabled}
                onClick={() => { close(); onRun(); }}
                className="h-10 w-full rounded-md bg-blue-600 px-4 text-sm font-medium text-white transition-[background-color,transform] duration-150 ease-out enabled:hover:bg-blue-700 enabled:active:scale-[0.98] disabled:cursor-not-allowed disabled:bg-gray-100 disabled:text-gray-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 sm:w-auto"
              >
                {runLabel}
              </button>
            </div>
          </div>
        </>,
        document.body,
      )}
    </>
  );
};

export default RunSplitButton;
