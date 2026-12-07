import { splitValueFor, SPLIT_WORD, SPLIT_CYCLE_WORDS, SplitValue } from './splitAssignment';

/**
 * The two numbers a review found disagreeing, reproduced as the shape that
 * produced them: a committed split holding four train and one validation
 * image, and a sixth image nobody has assigned.
 *
 * The list read TRAIN (4), VALIDATION (1), UNUSED (1). The builder read "4
 * train, 1 validation, 6 unused", because it asked the staging map alone and
 * a committed row has no entry there.
 */
const COMMITTED = {
  train: ['a', 'b', 'c', 'd'],
  test: ['e'],
};
const ROWS = ['a', 'b', 'c', 'd', 'e', 'f'];

const countUnused = (
  activeSplit: typeof COMMITTED | null,
  assignment: Record<string, SplitValue>,
) => ROWS.filter((stem) => splitValueFor(stem, activeSplit, assignment) === 'unused').length;

describe('splitValueFor', () => {
  it('counts a committed row under its own split, not as unused', () => {
    // The defect, as a number. Six rows, five of them committed, so exactly
    // one is unused. The old count said six.
    expect(countUnused(COMMITTED, {})).toBe(1);
  });

  it('agrees with the list for every row, which is the point of sharing it', () => {
    const seen = ROWS.map((stem) => splitValueFor(stem, COMMITTED, {}));
    expect(seen).toEqual(['train', 'train', 'train', 'train', 'test', 'unused']);
  });

  it('lets a committed row win over a stale staged value', () => {
    // Staging is seeded from the displayed rows and a committed stem is
    // deliberately never written into it, but a stale entry must not be able
    // to move an image out of a split that is already saved: the split is
    // add-only, and the broker would refuse it anyway.
    expect(splitValueFor('a', COMMITTED, { a: 'unused' })).toBe('train');
    expect(splitValueFor('e', COMMITTED, { e: 'train' })).toBe('test');
  });

  it('reads the staged value when there is no committed split at all', () => {
    expect(splitValueFor('a', null, { a: 'train' })).toBe('train');
    expect(splitValueFor('b', undefined, { b: 'test' })).toBe('test');
    expect(splitValueFor('f', null, {})).toBe('unused');
    expect(countUnused(null, { a: 'train', b: 'test' })).toBe(4);
  });
});

describe('the words a reader sees', () => {
  it('calls the `test` split Validation, which is what the trainer does with it', () => {
    expect(SPLIT_WORD.test).toBe('Validation');
    expect(SPLIT_WORD.train).toBe('Train');
    expect(SPLIT_WORD.unused).toBe('Unused');
  });

  it('never shows the wire key to a reader', () => {
    // The badge used to render the key through a CSS `capitalize`, so a row
    // said "Test" directly under a header saying "VALIDATION (1)".
    for (const word of Object.values(SPLIT_WORD)) {
      expect(word.toLowerCase()).not.toBe('test');
    }
    expect(SPLIT_CYCLE_WORDS).not.toMatch(/\btest\b/);
    expect(SPLIT_CYCLE_WORDS).toContain('validation');
  });

  it('obeys the project rules for user-visible text', () => {
    for (const text of [...Object.values(SPLIT_WORD), SPLIT_CYCLE_WORDS]) {
      expect(text).not.toMatch(/—|–|;/);
    }
  });
});
