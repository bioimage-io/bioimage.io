/**
 * Turn a reviewer's checklist into the review they meant to write.
 *
 * WHAT WAS MEASURED. The checklist was a set of plain checkboxes and the generator treated every
 * UNTICKED box as a demand: `items.filter(item => !selected[item.key])` went straight into a
 * "Suggested Improvements" list. With 15 items that produces 15 demands from a reviewer who
 * ticked nothing, and it buries the one real problem among fourteen things nobody objected to.
 *
 * The cause is that one checkbox was carrying four different meanings at once:
 *
 *     ticked      this is fine
 *     unticked    this is a problem
 *                 ... or it does not apply to this model
 *                 ... or I have not looked at it yet
 *
 * So each item now carries its own mark, and ONLY an explicit `problem` becomes something the
 * uploader is asked to fix. An unmarked item says nothing, which is what a reviewer who has not
 * looked at it means.
 *
 * THE PROBLEMS GO FIRST in the generated text, for the same reason: the review's complaint was
 * that the real problem was buried, and a reader scanning a long comment reads the top of it.
 */

export type ItemMark = 'ok' | 'problem' | 'na';

export interface ChecklistItem {
  label: string;
  key: string;
  subItems?: Array<{ label: string; key: string }>;
}

export interface ChecklistSection {
  title: string;
  items: ChecklistItem[];
}

/** The mark for each key. A key that is absent is unmarked, which is not the same as 'ok'. */
export type Marks = Record<string, ItemMark | undefined>;

/** The three states, in the order the control offers them. */
export const MARK_ORDER: ItemMark[] = ['ok', 'problem', 'na'];

export const MARK_LABEL: Record<ItemMark, string> = {
  ok: 'Fine',
  problem: 'Problem',
  na: 'Not applicable',
};

/** What each state means, for a legend that stops the control being guessed at. */
export const MARK_MEANING: Record<ItemMark, string> = {
  ok: 'Checked, and it meets the requirement.',
  problem: 'Checked, and it needs fixing. Only these are asked of the uploader.',
  na: 'Does not apply to this model, so it is not reported either way.',
};

/** Cycle a mark: unmarked to Fine to Problem to Not applicable and back to unmarked. */
export function nextMark(current: ItemMark | undefined): ItemMark | undefined {
  if (current === undefined) return 'ok';
  const index = MARK_ORDER.indexOf(current);
  return index === MARK_ORDER.length - 1 ? undefined : MARK_ORDER[index + 1];
}

function markedSubItems(item: ChecklistItem, marks: Marks, mark: ItemMark): string[] {
  return (item.subItems || []).filter(sub => marks[sub.key] === mark).map(sub => sub.label);
}

/**
 * Does this item hold a sub-item the reviewer marked as a problem, and can they still SEE it?
 *
 * THE PARENT MUST BE MARKED, which is the same condition the dialog uses to show the sub-item
 * controls at all, and the reason is a regression a reviewer measured in the first version of this
 * rule. Clearing a parent's mark removes the parent's key and leaves the sub-item marks in state,
 * so the controls vanish while the marks remain. Counting those marks posted a demand the reviewer
 * could no longer see or clear: mark the covers Fine, mark the scale bars a Problem, then click
 * Fine again to clear the covers, and the generated review still asked for scale bars with every
 * visible control unmarked.
 *
 * So a part is only asked for while the item it belongs to is marked. The case this rule exists
 * for is untouched, because there the parent IS marked, just marked Fine or Not applicable.
 */
function hasProblemSubItem(item: ChecklistItem, marks: Marks): boolean {
  if (marks[item.key] === undefined) return false;
  return (item.subItems || []).some(sub => marks[sub.key] === 'problem');
}

/**
 * The items to list under one mark.
 *
 * A PROBLEM SUB-ITEM MAKES ITS PARENT A PROBLEM, whatever the parent's own mark, and that is a
 * correction of something worse than the bug this row started from. A reviewer measured it: with
 * `cover_quality: ok` and `scale_bars: problem`, which is an ordinary review (the covers are fine,
 * the scale bars are missing), the comment came out as "No problems found in the items checked"
 * with the covers under "Checked and fine" and the scale bars nowhere. The reviewer marked a
 * problem and the uploader was told there were none.
 *
 * The dialog shows the sub-item controls under a parent with ANY mark, on purpose, so that a
 * reviewer can say which part of an otherwise acceptable item is wrong. The comment has to carry
 * that, so an item is listed as a problem if it is marked one OR if any of its sub-items is, and
 * it is not repeated under "Checked and fine" in that case.
 */
function itemsWith(sections: ChecklistSection[], marks: Marks, mark: ItemMark) {
  return sections.flatMap(section =>
    section.items
      .filter(item => {
        const own = marks[item.key];
        const subProblem = hasProblemSubItem(item, marks);
        if (mark === 'problem') return own === 'problem' || subProblem;
        // An item with a problem sub-item belongs in ONE list, the one that asks for something.
        return own === mark && !subProblem;
      })
      .map(item => ({ section: section.title, item })));
}

export interface ReviewCounts {
  problems: number;
  ok: number;
  na: number;
  unmarked: number;
}

/** How the checklist was filled in, for a summary line and for the dialog's own footer. */
export function reviewCounts(sections: ChecklistSection[], marks: Marks): ReviewCounts {
  let problems = 0;
  let ok = 0;
  let na = 0;
  let unmarked = 0;
  sections.forEach(section => section.items.forEach(item => {
    const mark = marks[item.key];
    // THE SAME RULE AS THE LISTS, or the footer says "this review asks for nothing" over a body
    // that asks for something. That is what a reviewer measured: problems read 0 while a
    // sub-item was marked a problem.
    if (mark === 'problem' || hasProblemSubItem(item, marks)) problems += 1;
    else if (mark === 'ok') ok += 1;
    else if (mark === 'na') na += 1;
    else unmarked += 1;
  }));
  return { problems, ok, na, unmarked };
}

/**
 * The review comment.
 *
 * Returns '' when the reviewer marked nothing and wrote nothing, so an empty checklist cannot
 * post an empty review that reads as a verdict.
 */
export function generateReviewComment(
  sections: ChecklistSection[],
  marks: Marks,
  additionalComments: string = '',
): string {
  const problems = itemsWith(sections, marks, 'problem');
  const fine = itemsWith(sections, marks, 'ok');
  const notApplicable = itemsWith(sections, marks, 'na');
  const extra = (additionalComments || '').trim();
  const counts = reviewCounts(sections, marks);

  if (problems.length === 0 && fine.length === 0 && notApplicable.length === 0 && !extra) {
    return '';
  }

  const lines: string[] = ['## Review Summary', ''];

  // A reviewer who found nothing wrong should say so plainly rather than leave it to be inferred
  // from the absence of a section.
  if (problems.length === 0 && (fine.length > 0 || notApplicable.length > 0)) {
    lines.push('No problems found in the items checked.', '');
  }

  if (problems.length > 0) {
    lines.push(`### Problems to fix (${problems.length})`);
    problems.forEach(({ section, item }) => {
      // WHEN ONLY A PART IS WRONG, SAY SO. The item reaches this list either because the reviewer
      // marked it a problem or because one of its parts is, and those are different messages to
      // an uploader: the second one is not a rejection of the whole item.
      const ownMark = marks[item.key];
      const partOnly = ownMark !== 'problem';
      lines.push(partOnly
        ? `* **${item.label}** _(${section})_, in these parts:`
        : `* **${item.label}** _(${section})_`);
      markedSubItems(item, marks, 'problem').forEach(label => lines.push(`  * ${label}`));
    });
    lines.push('');
  }

  if (fine.length > 0) {
    lines.push(`### Checked and fine (${fine.length})`);
    fine.forEach(({ item }) => {
      lines.push(`* ${item.label}`);
      markedSubItems(item, marks, 'ok').forEach(label => lines.push(`  * ${label}`));
    });
    lines.push('');
  }

  if (notApplicable.length > 0) {
    lines.push(`### Not applicable (${notApplicable.length})`);
    notApplicable.forEach(({ item }) => lines.push(`* ${item.label}`));
    lines.push('');
  }

  if (extra) {
    lines.push('### Additional comments', extra, '');
  }

  // Saying how much was looked at is the honest counterpart to no longer listing unmarked items:
  // without it, a review of 2 items reads exactly like a review of all 15.
  if (counts.unmarked > 0) {
    const total = counts.problems + counts.ok + counts.na + counts.unmarked;
    lines.push(`_${total - counts.unmarked} of ${total} checklist items were reviewed._`);
  }

  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n';
}
