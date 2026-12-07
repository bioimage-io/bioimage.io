import { annotatedCountOf, LabelTotals } from './datasetApi';

/**
 * The deterministic oracle for a crash that a mounting test could only catch
 * two runs in three.
 *
 * The bug was `totals && ... totals.annotatedStems.size`: the guard tests the
 * entry and then reaches through to a field the entry need not have, so
 * reading `.size` off undefined throws during render and the whole page goes
 * blank. It was written out three times in two files and wrong in two of
 * them.
 *
 * A mounting test did reproduce it, and that is how it was found, but as an
 * oracle it was useless: whether the crash happens depends on which effect
 * resolves first, so reintroducing the bug left the suite GREEN on two runs
 * out of three, and one of the three sites never went red at all. Measured,
 * by reintroducing each one and running three times. A pure function is
 * checkable without a race, which is most of the reason the three reads were
 * collapsed into one.
 */

const totals = (over: Partial<LabelTotals>): LabelTotals =>
  ({ totalAnnotations: 0, annotatedStems: new Set(), perStemCounts: {}, ...over } as LabelTotals);

describe('annotatedCountOf', () => {
  it('counts the stems when they are there', () => {
    expect(annotatedCountOf(totals({ annotatedStems: new Set(['a', 'b', 'c']) }))).toBe(3);
  });

  it('says 0, not null, for a label with totals and nothing annotated', () => {
    // The two must stay distinguishable: 0 is an answer, null is the absence
    // of one, and a caller deciding what to offer next needs to tell them
    // apart.
    expect(annotatedCountOf(totals({ annotatedStems: new Set() }))).toBe(0);
  });

  it('says null when there are no totals at all', () => {
    expect(annotatedCountOf(undefined)).toBeNull();
    expect(annotatedCountOf(null)).toBeNull();
  });

  it('says null, rather than throwing, when the entry has no annotatedStems', () => {
    // THE BUG, as one line. The entry exists, so every `totals && ...` guard
    // in the old code let execution through to `.size` on undefined.
    const broken = { totalAnnotations: 1, perStemCounts: {} } as unknown as LabelTotals;
    expect(() => annotatedCountOf(broken)).not.toThrow();
    expect(annotatedCountOf(broken)).toBeNull();
  });

  it('is the ONLY way this field is read outside its own module', () => {
    // The sweep, kept as a case, because three copies is how two of them came
    // to be wrong. If a fourth read appears this fails and points at it.
    //
    // Comments are stripped first: the files deliberately DISCUSS the old
    // expression, and a guard that cannot tell a comment from code would make
    // documenting the defect impossible.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const path = require('path');
    const dir = __dirname;
    const codeOnly = (src: string) =>
      src
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .split('\n')
        .map((line: string) => line.replace(/\/\/.*$/, ''))
        .join('\n');
    const offenders = fs
      .readdirSync(dir)
      .filter((f: string) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) && f !== 'datasetApi.ts')
      .filter((f: string) => /annotatedStems\s*\.\s*size/.test(codeOnly(fs.readFileSync(path.join(dir, f), 'utf8'))));
    expect(offenders).toEqual([]);
  });
});
