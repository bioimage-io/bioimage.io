import { evaluateHeldOut, resizeLabelsNearest } from './heldOutEvaluation';

const img = (width: number, height: number, labels: number[]) => ({ width, height, labels: Int32Array.from(labels) });

describe('resizeLabelsNearest', () => {
  it('scales a label image up without inventing labels', () => {
    const out = resizeLabelsNearest(img(2, 1, [1, 2]), 4, 2);
    expect(Array.from(out)).toEqual([1, 1, 2, 2, 1, 1, 2, 2]);
  });
  it('copies an image that is already the right size', () => {
    expect(Array.from(resizeLabelsNearest(img(2, 1, [3, 0]), 2, 1))).toEqual([3, 0]);
  });
});

describe('evaluateHeldOut', () => {
  // Two held-out images, two cells each. The base model finds one cell per
  // image, the fine-tuned run finds both.
  // Plain fakes, not jest.fn: this repo resets mock implementations before
  // every test, which would leave a jest.fn here returning undefined.
  const truth = img(4, 1, [1, 1, 2, 2]);
  const calls: [string, string | null][] = [];
  const deps = {
    truth: async () => truth,
    segment: async (stem: string, session: string | null) => {
      calls.push([stem, session]);
      return session === null ? img(4, 1, [1, 1, 0, 0]) : img(2, 1, [5, 6]);
    },
  };

  it('scores the base model and the run on the same images, and says how many', async () => {
    const r = await evaluateHeldOut(['a', 'b'], 'run-1', deps);
    expect(r.n).toBe(2);
    expect(r.base).toMatchObject({ tp: 2, fp: 0, fn: 2 });
    expect(r.base.f1).toBeCloseTo(4 / 6);
    // The run's mask came back at half size and is scored at the annotation's.
    expect(r.tuned).toMatchObject({ tp: 4, fp: 0, fn: 0, f1: 1 });
    expect(calls).toEqual([['a', null], ['a', 'run-1'], ['b', null], ['b', 'run-1']]);
  });

  it('has nothing to say about no images', async () => {
    const r = await evaluateHeldOut([], 'run-1', deps);
    expect(r).toMatchObject({ n: 0 });
    expect(r.tuned.f1).toBeNull();
  });
});
