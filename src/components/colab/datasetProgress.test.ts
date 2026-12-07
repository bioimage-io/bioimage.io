import { datasetProgress } from './datasetProgress';
import { labelProgress } from './labelProgress';

const set = (...stems: string[]) => new Set(stems);

describe('datasetProgress', () => {
  it('says nothing at all when the dataset has no labels', () => {
    for (const labels of [undefined, null, [], ['']]) {
      const p = datasetProgress({}, labels as any, 15);
      expect(p.sentence).toBeNull();
      expect(p.done).toBeNull();
      expect(p.percent).toBeNull();
      expect(p.labelCount).toBe(0);
      // The denominator is still known and still reported: it is the count of
      // labels that is missing, not the count of images.
      expect(p.total).toBe(15);
    }
  });

  it('is the same figure as the label sidebar when there is one label', () => {
    const stems = set('a', 'b', 'c');
    const p = datasetProgress({ cells: stems }, ['cells'], 10);
    const one = labelProgress(
      { totalAnnotations: 99, annotatedStems: stems, perStemCounts: {} },
      10,
    );
    expect(p.done).toBe(one.done);
    expect(p.percent).toBe(one.percent);
    expect(p.sentence).toBe(one.sentence);
    expect(p.sentence).toBe('3 of 10 images annotated');
    // One label needs no qualifier: "annotated" is unambiguous.
    expect(p.sentence).not.toContain('all');
  });

  it('counts an image only when EVERY label is annotated on it', () => {
    const p = datasetProgress(
      {
        cells: set('a', 'b', 'c', 'd'),
        nuclei: set('b', 'c', 'x'),
      },
      ['cells', 'nuclei'],
      10,
    );
    // Intersection is {b, c}. The union would be 5 and the per-label maximum
    // 4, and both would claim progress that nobody has made.
    expect(p.done).toBe(2);
    expect(p.percent).toBe(20);
    expect(p.labelCount).toBe(2);
  });

  it('says which bar the images cleared, once there is more than one label', () => {
    const p = datasetProgress(
      { cells: set('a', 'b'), nuclei: set('a', 'b'), debris: set('a', 'b') },
      ['cells', 'nuclei', 'debris'],
      4,
    );
    expect(p.sentence).toBe('2 of 4 images annotated for all 3 labels');
  });

  it('reaches 100% exactly when every image has every label', () => {
    const full = datasetProgress(
      { cells: set('a', 'b'), nuclei: set('a', 'b') },
      ['cells', 'nuclei'],
      2,
    );
    expect(full.percent).toBe(100);

    const oneShort = datasetProgress(
      { cells: set('a', 'b'), nuclei: set('a') },
      ['cells', 'nuclei'],
      2,
    );
    expect(oneShort.percent).toBe(50);
  });

  it('is unknown while any label is still in flight, not the part that arrived', () => {
    // `cells` has answered and `nuclei` has not. The intersection of what is
    // in hand is {a, b}, which would print "2 of 4" and then DROP when the
    // second label arrives. A progress figure that goes backwards is worse
    // than one that is briefly absent.
    const p = datasetProgress({ cells: set('a', 'b') }, ['cells', 'nuclei'], 4);
    expect(p.done).toBeNull();
    expect(p.percent).toBeNull();
    expect(p.sentence).toBeNull();
    // It still knows how many labels it is waiting on.
    expect(p.labelCount).toBe(2);
  });

  it('distinguishes a label that answered NOTHING from one that has not answered', () => {
    const answeredNothing = datasetProgress({ cells: set() }, ['cells'], 4);
    expect(answeredNothing.done).toBe(0);
    expect(answeredNothing.percent).toBe(0);
    expect(answeredNothing.sentence).toBe('0 of 4 images annotated');

    const notAnswered = datasetProgress({}, ['cells'], 4);
    expect(notAnswered.done).toBeNull();
    expect(notAnswered.sentence).toBeNull();
  });

  it('says nothing when there are no images to be a fraction of', () => {
    for (const total of [0, -3, NaN, Infinity]) {
      const p = datasetProgress({ cells: set('a') }, ['cells'], total);
      expect(p.sentence).toBeNull();
      expect(p.percent).toBeNull();
      expect(p.total).toBe(0);
      // `done` is still a real count: the numerator is known, there is just
      // nothing to divide it by.
      expect(p.done).toBe(1);
    }
  });

  it('agrees with itself whatever order the labels come in', () => {
    const stems = {
      cells: set('a', 'b', 'c'),
      nuclei: set('c', 'd'),
      debris: set('c'),
    };
    const forward = datasetProgress(stems, ['cells', 'nuclei', 'debris'], 6);
    const backward = datasetProgress(stems, ['debris', 'nuclei', 'cells'], 6);
    expect(forward.done).toBe(1);
    expect(backward).toEqual(forward);
  });

  it('ignores a label the dataset does not list, rather than counting it', () => {
    // A stale entry for a deleted label must not drag the intersection down.
    const p = datasetProgress(
      { cells: set('a', 'b'), removed: set() },
      ['cells'],
      4,
    );
    expect(p.done).toBe(2);
    expect(p.labelCount).toBe(1);
  });

  it('singularises the unit on a one-image dataset', () => {
    const p = datasetProgress({ cells: set('a') }, ['cells'], 1);
    expect(p.sentence).toBe('1 of 1 image annotated');
  });
});
