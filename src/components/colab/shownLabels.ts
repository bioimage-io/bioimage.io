import { canShowAnother } from './labelColours';

export interface ShownState {
  /** Labels overlaid on the image, in the order they were shown. */
  shown: string[];
  /** The label the per-label panels follow. */
  selected: string;
}

/**
 * What a click on a label row does:
 * - a hidden label is shown and followed (refused at the shown-label cap),
 * - a shown label that is not followed becomes the followed one,
 * - the followed label is hidden, and the last label still shown is followed.
 */
export function clickLabelRow(state: ShownState, label: string): ShownState {
  const { shown, selected } = state;
  if (shown.includes(label) && selected !== label) return { shown, selected: label };
  if (shown.includes(label)) {
    const next = shown.filter((l) => l !== label);
    return { shown: next, selected: next.length > 0 ? next[next.length - 1] : selected };
  }
  if (!canShowAnother(shown)) return state;
  return { shown: [...shown, label], selected: label };
}
