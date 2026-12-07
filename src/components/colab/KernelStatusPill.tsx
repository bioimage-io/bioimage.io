import React from 'react';

export type KernelStatus = 'idle' | 'busy' | 'starting' | 'error';

export interface KernelStatusPillProps {
  status?: KernelStatus | null;
}

/**
 * The in-browser kernel's status, shown only when it has something to say.
 *
 * A green "Ready" pill used to sit in the corner of three pages at all
 * times. The hands-on review found it on every one of them and had the same
 * objection each time: a person who has not asked for a kernel, and whose
 * next action does not need one, cannot act on "Ready". It is an answer to a
 * question nobody asked, in the most eye-catching colour on the page.
 *
 * Busy, Starting and Error are different. Each one explains something the
 * person can see happening, or something that has gone wrong, so each one is
 * still shown. Idle renders nothing.
 *
 * Written once here because the identical twenty-five lines were pasted into
 * two pages, which is how a change to one of them would have silently left
 * the other behind.
 */
const KernelStatusPill: React.FC<KernelStatusPillProps> = ({ status }) => {
  if (!status || status === 'idle') return null;

  const tone =
    status === 'busy'
      ? { box: 'bg-amber-50 border-amber-200', dot: 'bg-amber-500 animate-pulse', text: 'text-amber-700', label: 'Busy' }
      : status === 'starting'
        ? { box: 'bg-blue-50 border-blue-200', dot: 'bg-blue-500 animate-pulse', text: 'text-blue-700', label: 'Starting' }
        : { box: 'bg-red-50 border-red-200', dot: 'bg-red-500', text: 'text-red-700', label: 'Error' };

  return (
    <div
      data-testid="kernel-status"
      data-status={status}
      className={`inline-flex items-center gap-2 px-3 py-1.5 rounded-full border shadow-sm ${tone.box}`}
    >
      <div className={`w-2 h-2 rounded-full shadow-sm ${tone.dot}`} />
      <span className={`text-xs font-medium ${tone.text}`}>{tone.label}</span>
    </div>
  );
};

export default KernelStatusPill;
