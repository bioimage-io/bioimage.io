import React from 'react';

/** How the one way forward looks on every page of the flow. */
export const NEXT_STEP_CLASS =
  'inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg bg-purple-600 px-4 py-2 text-sm font-semibold text-white shadow-sm '
  + 'transition-[transform,background-color] duration-150 hover:bg-purple-700 active:scale-[0.97] '
  + 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-purple-600 '
  + 'disabled:cursor-default disabled:opacity-60 disabled:active:scale-100 motion-reduce:transition-none';

export interface NextStepButtonProps {
  /** What it does: "Next: annotate". */
  label: string;
  onClick: () => void;
  /** Only while something is loading or being saved, which the label then says. */
  busy?: boolean;
  testId?: string;
}

/**
 * The one purple button of a page, at the right end of the step bar. It leads
 * to the next step, or to what is still missing for it. It is never grey for a
 * reason the reader has to find.
 */
const NextStepButton: React.FC<NextStepButtonProps> = ({ label, onClick, busy = false, testId }) => (
  <button type="button" onClick={onClick} disabled={busy} data-testid={testId} className={NEXT_STEP_CLASS}>
    {label}
    {!busy && (
      <svg className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.5" viewBox="0 0 24 24" aria-hidden="true">
        <path d="M9 5l7 7-7 7" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    )}
  </button>
);

export default NextStepButton;
