import React, { useEffect, useRef, useState } from 'react';
import Tooltip from '@mui/material/Tooltip';

export interface CopyIdProps {
  /** The identifier to put on the clipboard. */
  value: string;
  /** What it is, for the accessible name and the tooltip. */
  what?: string;
  className?: string;
}

/**
 * A small copy affordance for an identifier that used to be printed in full.
 *
 * The dataset page carried `annotation-mnxnayjn-gd8c` as a third line under
 * the title. Almost nobody reads it, and the people who do need it are
 * pasting it into an API call, which is a copy and not a read. So it moves
 * behind one icon: the tooltip shows it for anyone who wants to see it, and
 * a click puts it on the clipboard.
 *
 * The confirmation is the icon itself changing for a moment, rather than a
 * toast. A toast for a copy is a notification about something the person just
 * did deliberately.
 */
const CopyId: React.FC<CopyIdProps> = ({ value, what = 'identifier', className = '' }) => {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Clearing on unmount matters here: the dataset page swaps this subtree out
  // when the training view opens, and a pending timer would set state on an
  // unmounted component.
  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const copy = async () => {
    // `navigator.clipboard` is absent in any non-secure context and in older
    // browsers, so this is a real branch. It is written as an explicit check
    // rather than `navigator.clipboard?.writeText(value)`, because the
    // optional call resolves to undefined when the API is missing and the
    // line after it would then confirm a copy that never happened.
    const clipboard = navigator.clipboard;
    if (!clipboard?.writeText) {
      setCopied(false);
      return;
    }
    try {
      await clipboard.writeText(value);
      setCopied(true);
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(() => setCopied(false), 1600);
    } catch {
      // A refused clipboard must not look like a successful copy either.
      setCopied(false);
    }
  };

  return (
    <Tooltip title={copied ? 'Copied' : `Copy ${what}: ${value}`} placement="top" arrow>
      <button
        type="button"
        onClick={copy}
        aria-label={`Copy ${what}`}
        data-testid="copy-id"
        data-copied={copied ? 'true' : 'false'}
        className={`inline-flex items-center justify-center w-6 h-6 rounded-md text-gray-400 hover:text-gray-700 hover:bg-gray-100 transition-[transform,color,background-color] duration-150 active:scale-[0.97] motion-reduce:transition-none ${className}`}
      >
        {copied ? (
          <svg className="w-3.5 h-3.5 text-emerald-600" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
          </svg>
        ) : (
          <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              d="M8 16H6a2 2 0 01-2-2V6a2 2 0 012-2h8a2 2 0 012 2v2m-6 12h8a2 2 0 002-2v-8a2 2 0 00-2-2h-8a2 2 0 00-2 2v8a2 2 0 002 2z"
            />
          </svg>
        )}
      </button>
    </Tooltip>
  );
};

export default CopyId;
