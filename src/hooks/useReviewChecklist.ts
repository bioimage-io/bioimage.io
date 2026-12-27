import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChecklistSection, ItemMark, Marks, ReviewCounts, reviewCounts } from '../utils/reviewComment';
import { REVIEW_SECTIONS } from '../utils/reviewChecklist';

export interface ReviewChecklistState {
  sections: ChecklistSection[];
  marks: Marks;
  setMark: (key: string, mark: ItemMark | undefined) => void;
  reset: () => void;
  counts: ReviewCounts;
  /** Top-level items the reviewer has marked, under any of the three marks. */
  checked: number;
  /** Top-level items in total. Sub-items are not counted: they qualify a parent. */
  total: number;
  additionalComments: string;
  /** Whether there is a mark or a text that has not become a review yet. */
  isUnderway: boolean;
  setAdditionalComments: (value: string) => void;
}

/**
 * One checklist, shared by the panel beside the model and the dialog that writes the review.
 *
 * WHERE THIS IS CALLED DECIDES WHAT SURVIVES. A reviewer moves between the Files tab and the
 * Review tab while working through the list, and the Review tab is unmounted whenever they do.
 * So the owner of this state has to sit above that switch (today: the edit page), not inside the
 * review tab, or every tick is lost on the way to look at a file and back.
 *
 * It is deliberately NOT persisted across a reload. A tick is a judgement about the model as it
 * was when the reviewer looked at it, and an uploader can change the model while the review is
 * open. Restoring yesterday's ticks against today's files would make a review assert things
 * nobody checked, which is worse than asking for the work again.
 */
export function useReviewChecklist(
  /**
   * The artifact these marks belong to. Passing it clears them when the page moves to a
   * different model without being unmounted. The edit page of today is made anew for every
   * model, so there it changes nothing. Leaving them would carry one model's conclusions onto
   * another's review, which is the very thing the paragraph above refuses to do across a reload.
   */
  artifactId?: string,
  sections: ChecklistSection[] = REVIEW_SECTIONS,
): ReviewChecklistState {
  const [marks, setMarks] = useState<Marks>({});
  const [additionalComments, setAdditionalComments] = useState('');
  const markedFor = useRef<string | undefined>(artifactId);

  useEffect(() => {
    if (markedFor.current === artifactId) return;
    markedFor.current = artifactId;
    setMarks({});
    setAdditionalComments('');
  }, [artifactId]);

  const setMark = useCallback((key: string, mark: ItemMark | undefined) => {
    setMarks(prev => {
      const next = { ...prev };
      if (mark === undefined) delete next[key];
      else next[key] = mark;
      return next;
    });
  }, []);

  const reset = useCallback(() => {
    setMarks({});
    setAdditionalComments('');
  }, []);

  const counts = useMemo(() => reviewCounts(sections, marks), [sections, marks]);
  const total = counts.problems + counts.ok + counts.na + counts.unmarked;
  const checked = total - counts.unmarked;

  return {
    sections,
    marks,
    setMark,
    reset,
    counts,
    checked,
    total,
    additionalComments,
    isUnderway: Object.keys(marks).length > 0 || additionalComments.trim() !== '',
    setAdditionalComments,
  };
}
