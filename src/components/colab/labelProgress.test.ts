import { LabelTotals } from './datasetApi';
import { labelProgress } from './labelProgress';

const totals = (over: Partial<LabelTotals>): LabelTotals =>
  ({ totalAnnotations: 0, annotatedStems: new Set(), perStemCounts: {}, ...over } as LabelTotals);

describe('how far a label has got', () => {
  it('counts IMAGES annotated, not annotation files saved', () => {
    // The defect this module exists for. Two users annotating the same three
    // images produce six files and three annotated images. The sidebar used
    // to print the 6 beside a percentage derived from the 3.
    const t = totals({ totalAnnotations: 6, annotatedStems: new Set(['a', 'b', 'c']) });
    const p = labelProgress(t, 15);
    expect(p.done).toBe(3);
    expect(p.sentence).toBe('3 of 15 images annotated');
    expect(p.sentence).not.toContain('6');
  });

  it('puts the denominator and the unit in the sentence', () => {
    expect(labelProgress(totals({ annotatedStems: new Set(['a', 'b']) }), 15).sentence).toBe(
      '2 of 15 images annotated',
    );
  });

  it('says image, not images, when there is one', () => {
    expect(labelProgress(totals({ annotatedStems: new Set(['a']) }), 1).sentence).toBe(
      '1 of 1 image annotated',
    );
  });

  it('says 0 of n when the label exists and nothing is annotated', () => {
    // Not null. The owner asked a question with an answer, and the answer is
    // zero. This is the case the primary-action rule calls `annotate`.
    const p = labelProgress(totals({ annotatedStems: new Set() }), 15);
    expect(p.done).toBe(0);
    expect(p.percent).toBe(0);
    expect(p.sentence).toBe('0 of 15 images annotated');
  });

  it('says nothing at all while the totals have not arrived', () => {
    // And the control beside it, so this case cannot pass vacuously: the same
    // image count WITH totals does produce a sentence.
    expect(labelProgress(undefined, 15).sentence).toBeNull();
    expect(labelProgress(null, 15).sentence).toBeNull();
    expect(labelProgress(totals({ annotatedStems: new Set() }), 15).sentence).not.toBeNull();
  });

  it('leaves the NUMBERS unknown too, not just the sentence', () => {
    // Added because a mutant returning `done ?? 0` survived the case above:
    // every assertion was on `sentence`, so a caller reading `done` could be
    // told zero images are annotated when nothing is known yet. That is the
    // same absent-is-not-zero defect the primary-action rule exists to avoid,
    // one field over.
    for (const absent of [undefined, null]) {
      const p = labelProgress(absent, 15);
      expect(p.done).toBeNull();
      expect(p.percent).toBeNull();
      expect(p.total).toBe(15);
    }
  });

  it('says nothing when there are no images to be a denominator', () => {
    const p = labelProgress(totals({ annotatedStems: new Set() }), 0);
    expect(p.total).toBe(0);
    expect(p.percent).toBeNull();
    expect(p.sentence).toBeNull();
  });

  it('does not divide by a negative or fractional image count', () => {
    expect(labelProgress(totals({ annotatedStems: new Set(['a']) }), -3).sentence).toBeNull();
    expect(labelProgress(totals({ annotatedStems: new Set(['a']) }), 2.7).sentence).toBe(
      '1 of 2 images annotated',
    );
  });

  it('survives a totals entry that has no annotatedStems', () => {
    // The render-time crash from the sibling module, asserted here too,
    // because this is now the call site the page reaches first.
    const broken = { totalAnnotations: 4 } as unknown as LabelTotals;
    expect(() => labelProgress(broken, 15)).not.toThrow();
    expect(labelProgress(broken, 15).sentence).toBeNull();
  });

  it('rounds the percentage and keeps it in step with the sentence', () => {
    const p = labelProgress(totals({ annotatedStems: new Set(['a', 'b', 'c']) }), 7);
    expect(p.percent).toBe(43);
    expect(p.sentence).toBe('3 of 7 images annotated');
  });

  it('keeps the punctuation this repository forbids out of the sentence', () => {
    for (const n of [1, 2, 15, 86]) {
      const s = labelProgress(totals({ annotatedStems: new Set(['a']) }), n).sentence!;
      expect(s).not.toMatch(/[—–;·]/);
    }
  });

  it('leaves example images out of both the count and the total', () => {
    // An example shows annotators what the label means; it is not progress.
    const t = totals({ annotatedStems: new Set(['a', 'b', 'c']) });
    const p = labelProgress(t, 10, new Set(['a', 'z']));
    expect(p.done).toBe(2);
    expect(p.total).toBe(8);
    expect(p.sentence).toBe('2 of 8 images annotated');
  });

  it('is unchanged when there are no examples (control)', () => {
    const t = totals({ annotatedStems: new Set(['a', 'b', 'c']) });
    expect(labelProgress(t, 10, new Set()).sentence).toBe(labelProgress(t, 10).sentence);
    expect(labelProgress(t, 10).sentence).toBe('3 of 10 images annotated');
  });
});

