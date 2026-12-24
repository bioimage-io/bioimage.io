import React from 'react';
import { ItemMark, MARK_LABEL, MARK_MEANING, MARK_ORDER } from '../utils/reviewComment';

/** The dot colour for a mark, shared by the legend and the control so they cannot drift. */
export function markDotClass(mark: ItemMark): string {
  if (mark === 'ok') return 'bg-green-500';
  if (mark === 'problem') return 'bg-red-500';
  return 'bg-gray-400';
}

/**
 * One item's mark: three buttons rather than a cycling control.
 *
 * A cycling control is fewer pixels and makes a reviewer press up to three times to reach the
 * state they want, with no way to see the states they are cycling through. Three buttons say
 * what the options are, and each one has its own accessible name, since "Fine" repeated fifteen
 * times down a dialog tells a screen reader nothing about which item it belongs to.
 *
 * Lives here rather than in the dialog because the panel beside the model renders the same
 * control. One copy, so the dialog and the panel cannot disagree about what a mark looks like
 * or what it is called out loud.
 */
export const MarkControl: React.FC<{
  itemKey: string;
  label: string;
  mark: ItemMark | undefined;
  onSet: (key: string, mark: ItemMark | undefined) => void;
}> = ({ itemKey, label, mark, onSet }) => (
  // inline-flex, not flex. As a block it filled the column, so the border ran on past the third
  // button and left an empty bordered strip beside it. The group should be as wide as the three
  // buttons and no wider, in the panel and in the dialog alike.
  <div className="inline-flex w-fit shrink-0 rounded-md border border-gray-300 overflow-hidden" role="group" aria-label={`Mark for: ${label}`}>
    {MARK_ORDER.map(option => {
      const active = mark === option;
      return (
        <button
          key={option}
          type="button"
          aria-pressed={active}
          aria-label={`${MARK_LABEL[option]}: ${label}`}
          title={MARK_MEANING[option]}
          onClick={() => onSet(itemKey, active ? undefined : option)}
          className={`px-2 py-0.5 text-xs transition-colors duration-150 ease-out border-r border-gray-300 last:border-r-0 active:scale-[0.97]
            ${active
              ? option === 'ok'
                ? 'bg-green-100 text-green-800 font-medium'
                : option === 'problem'
                  ? 'bg-red-100 text-red-800 font-medium'
                  : 'bg-gray-200 text-gray-700 font-medium'
              : 'bg-white text-gray-500 hover:bg-gray-50'}`}
        >
          {MARK_LABEL[option]}
        </button>
      );
    })}
  </div>
);

/** What the three marks mean, in one line, for whichever surface is showing the checklist. */
export const MarkLegend: React.FC<{ className?: string }> = ({ className }) => (
  <div className={className}>
    {MARK_ORDER.map(mark => (
      <span key={mark} title={MARK_MEANING[mark]}>
        <span className={`inline-block w-2 h-2 rounded-full mr-1 ${markDotClass(mark)}`} />
        {MARK_LABEL[mark]}
      </span>
    ))}
  </div>
);
