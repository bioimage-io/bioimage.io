import React, { useEffect, useRef } from 'react';

interface FileNoticeProps {
  title: string;
  text: string;
  /** A failure is announced to screen readers, and can be tried again. */
  onRetry?: () => void;
  /** Leaves the page where it is. For a file that nobody has asked for by a click. */
  keepScroll?: boolean;
}

/**
 * What a page says in place of a file it has nothing to show for.
 *
 * On the edit page, with a long file list, the page is scrolled down when a file near its end is chosen, and the top of
 * the content is behind the site header. So this brings itself into view when it appears.
 */
const FileNotice: React.FC<FileNoticeProps> = ({ title, text, onRetry, keepScroll = false }) => {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!keepScroll) box.current?.scrollIntoView?.({ block: 'nearest' });
    // Only when it appears.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="py-20 px-6 flex flex-col items-center text-center">
      <div ref={box} role={onRetry ? 'alert' : undefined} className="scroll-mt-24 flex flex-col items-center">
        <div className="text-xl font-semibold text-gray-900 mb-2">{title}</div>
        <p className="text-gray-600 max-w-md">{text}</p>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="mt-6 px-4 py-2 rounded-md font-medium bg-blue-600 text-white hover:bg-blue-700"
          >
            Try again
          </button>
        )}
      </div>
    </div>
  );
};

export default FileNotice;
