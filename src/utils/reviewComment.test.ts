import {
  ChecklistSection,
  MARK_LABEL,
  MARK_MEANING,
  Marks,
  generateReviewComment,
  nextMark,
  reviewCounts,
} from './reviewComment';

// Shaped on the real checklist: five sections, fifteen top-level items, some with sub-items.
// Three of them here is enough to show the behaviour; the count assertions use SECTIONS so they
// cannot drift from the fixture.
const SECTIONS: ChecklistSection[] = [
  {
    title: '1. Basic Information Completeness',
    items: [
      { label: 'Name is descriptive and follows convention', key: 'name_convention' },
      { label: 'License is specified', key: 'license_specified' },
      { label: 'Citation information with DOI/URL included', key: 'citation_complete' },
    ],
  },
  {
    title: '2. Documentation Quality',
    items: [
      {
        label: 'Description clearly explains model details',
        key: 'description_clear',
        subItems: [
          { label: "Model's purpose and use case", key: 'purpose_clear' },
          { label: 'Input data requirements', key: 'input_requirements' },
        ],
      },
    ],
  },
];

const TOTAL = SECTIONS.reduce((n, s) => n + s.items.length, 0);

describe('generateReviewComment', () => {
  // THE FAULT. The old generator listed every unticked item as a "Suggested Improvement", so a
  // reviewer with one complaint produced a list of fourteen demands and buried it.
  it('asks for nothing the reviewer did not mark as a problem', () => {
    const marks: Marks = { license_specified: 'problem' };
    const text = generateReviewComment(SECTIONS, marks);
    expect(text).toContain('### Problems to fix (1)');
    expect(text).toContain('License is specified');
    expect(text).not.toContain('Name is descriptive');
    expect(text).not.toContain('Citation information');
    expect(text).not.toContain('Suggested Improvements');
  });

  // The complaint was that the real problem was buried, so the problems go at the top.
  it('puts the problems before anything else', () => {
    const text = generateReviewComment(SECTIONS, {
      name_convention: 'ok',
      license_specified: 'problem',
    });
    expect(text.indexOf('### Problems to fix')).toBeLessThan(text.indexOf('### Checked and fine'));
  });

  it('separates fine, problem and not applicable', () => {
    const text = generateReviewComment(SECTIONS, {
      name_convention: 'ok',
      license_specified: 'problem',
      citation_complete: 'na',
    });
    expect(text).toContain('### Problems to fix (1)');
    expect(text).toContain('### Checked and fine (1)');
    expect(text).toContain('### Not applicable (1)');
  });

  // A reviewer who found nothing wrong should say so, not leave it to be inferred from a missing
  // section. The old output could not express this at all.
  it('says plainly when nothing was found wrong', () => {
    const text = generateReviewComment(SECTIONS, { name_convention: 'ok' });
    expect(text).toContain('No problems found in the items checked.');
    expect(text).not.toContain('### Problems to fix');
  });

  it('does not claim that when there is a problem', () => {
    const text = generateReviewComment(SECTIONS, { license_specified: 'problem' });
    expect(text).not.toContain('No problems found');
  });

  // THE HONEST COUNTERPART to no longer listing unmarked items: without this, a review of two
  // items reads exactly like a review of all fifteen.
  it('says how much of the checklist was actually reviewed', () => {
    const text = generateReviewComment(SECTIONS, { name_convention: 'ok' });
    expect(text).toContain(`1 of ${TOTAL} checklist items were reviewed.`);
  });

  it('says nothing about coverage when every item was marked', () => {
    const marks: Marks = {};
    SECTIONS.forEach(s => s.items.forEach(i => { marks[i.key] = 'ok'; }));
    const text = generateReviewComment(SECTIONS, marks);
    expect(text).not.toMatch(/checklist items were reviewed/);
  });

  it('carries sub-items under the item they belong to, by their own mark', () => {
    const text = generateReviewComment(SECTIONS, {
      description_clear: 'problem',
      purpose_clear: 'problem',
      input_requirements: 'ok',
    });
    expect(text).toContain('**Description clearly explains model details**');
    expect(text).toContain("  * Model's purpose and use case");
    // A sub-item marked fine under an item marked a problem is not listed as a problem.
    expect(text.split('### Checked and fine')[0]).not.toContain('Input data requirements');
  });

  // WHAT A REVIEWER MEASURED, and it is worse than the bug this row started from: with the parent
  // marked FINE and one part marked a problem, the comment said "No problems found in the items
  // checked" and the part was listed nowhere. The reviewer had marked a problem and the uploader
  // was told there were none. The reviewer's own example is covers: the images are fine and the
  // scale bars are missing. This fixture uses its own parent and sub keys for the same shape.
  it('asks for a part that is wrong even when the item as a whole is fine', () => {
    const text = generateReviewComment(SECTIONS, {
      description_clear: 'ok',
      input_requirements: 'problem',
    });
    expect(text).toContain('### Problems to fix (1)');
    expect(text).toContain('in these parts:');
    expect(text).toMatch(/\*\s+Input data requirements/i);
    expect(text).not.toContain('No problems found');
    // And it is not ALSO reported as fine, which would be two answers to one question.
    expect(text).not.toContain('### Checked and fine');
  });

  it('counts that part, so the footer cannot contradict the body', () => {
    const counts = reviewCounts(SECTIONS,
      { description_clear: 'ok', input_requirements: 'problem' });
    expect(counts.problems).toBe(1);
    expect(counts.ok).toBe(0);
  });

  // A REGRESSION THE SECOND REVIEW ROUND MEASURED, and it is the other half of the rule. Clearing
  // a parent's mark hides its sub-item controls and LEAVES their marks in state, so counting a
  // sub-item whose parent is unmarked posts a demand the reviewer can no longer see or clear. The
  // sequence: mark the item Fine, mark a part a Problem, then click Fine again to clear the item.
  it('asks for nothing when the item itself is unmarked, however its parts are marked', () => {
    expect(generateReviewComment(SECTIONS, { input_requirements: 'problem' })).toBe('');
    expect(reviewCounts(SECTIONS, { input_requirements: 'problem' }).problems).toBe(0);
  });

  // THE CONTROL. An item whose parts are all fine is still just fine, so the rule above cannot
  // have turned every item with sub-items into a problem.
  it('leaves an item alone when nothing under it is a problem', () => {
    const text = generateReviewComment(SECTIONS, {
      description_clear: 'ok',
      input_requirements: 'ok',
    });
    expect(text).toContain('### Checked and fine');
    expect(text).toContain('No problems found');
    expect(text).not.toContain('### Problems to fix');
    expect(reviewCounts(SECTIONS,
      { description_clear: 'ok', input_requirements: 'ok' }).problems).toBe(0);
  });

  it('names the section a problem came from, so it can be found', () => {
    const text = generateReviewComment(SECTIONS, { license_specified: 'problem' });
    expect(text).toContain('_(1. Basic Information Completeness)_');
  });

  it('includes the reviewer\'s own words', () => {
    const text = generateReviewComment(SECTIONS, {}, '  The weights do not load.  ');
    expect(text).toContain('### Additional comments');
    expect(text).toContain('The weights do not load.');
  });

  // AN EMPTY CHECKLIST MUST NOT POST A VERDICT. "## Review Summary" and nothing else reads as a
  // review that found nothing, from a reviewer who did not look.
  it('is empty when the reviewer marked nothing and wrote nothing', () => {
    expect(generateReviewComment(SECTIONS, {})).toBe('');
    expect(generateReviewComment(SECTIONS, {}, '   ')).toBe('');
    expect(generateReviewComment([], {})).toBe('');
  });

  it('is not empty when the reviewer wrote only prose', () => {
    expect(generateReviewComment(SECTIONS, {}, 'Looks good to me.')).toContain('Looks good to me.');
  });

  it('carries no em dash or en dash, since it is posted as a comment', () => {
    const text = generateReviewComment(SECTIONS, {
      name_convention: 'ok',
      license_specified: 'problem',
      citation_complete: 'na',
    }, 'A note.');
    expect(text).not.toMatch(/[—–]/);
  });
});

describe('reviewCounts', () => {
  it('counts each state, with unmarked separate from fine', () => {
    expect(reviewCounts(SECTIONS, { name_convention: 'ok', license_specified: 'problem' }))
      .toEqual({ problems: 1, ok: 1, na: 0, unmarked: TOTAL - 2 });
  });

  it('counts an empty checklist as entirely unmarked', () => {
    expect(reviewCounts(SECTIONS, {}))
      .toEqual({ problems: 0, ok: 0, na: 0, unmarked: TOTAL });
  });
});

describe('nextMark', () => {
  // The control has to be able to get back to saying nothing, or a mis-click is unrecoverable.
  it('cycles through the three states and back to unmarked', () => {
    expect(nextMark(undefined)).toBe('ok');
    expect(nextMark('ok')).toBe('problem');
    expect(nextMark('problem')).toBe('na');
    expect(nextMark('na')).toBeUndefined();
  });
});

describe('the words the control shows', () => {
  it('has a label and a meaning for every state', () => {
    (['ok', 'problem', 'na'] as const).forEach(mark => {
      expect(MARK_LABEL[mark]).toBeTruthy();
      expect(MARK_MEANING[mark]).toBeTruthy();
      expect(MARK_LABEL[mark]).not.toMatch(/[—–;]/);
      expect(MARK_MEANING[mark]).not.toMatch(/[—–;]/);
    });
  });

  it('says that only problems are asked of the uploader', () => {
    expect(MARK_MEANING.problem).toMatch(/Only these are asked of the uploader/);
  });
});
