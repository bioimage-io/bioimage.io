import { instanceF1, pooledF1 } from './instanceF1';

/** A 1-row label image from a string: '.' is background, a digit an instance. */
const row = (s: string) => Int32Array.from(s.split('').map((c) => (c === '.' ? 0 : Number(c))));

describe('instanceF1', () => {
  it('scores a perfect match as 1, whatever the label numbers are', () => {
    const r = instanceF1(row('11..22..'), row('55..77..'));
    expect(r).toMatchObject({ tp: 2, fp: 0, fn: 0, f1: 1 });
  });

  it('counts a prediction overlapping less than half its union as a miss and a false positive', () => {
    // pred 1 covers 4 px, truth 1 covers 2 of them: IoU 2/4 = 0.5 -> match.
    expect(instanceF1(row('1111'), row('11..')).tp).toBe(1);
    // pred 1 covers 5 px, truth 2 of them: IoU 2/5 < 0.5 -> no match.
    const r = instanceF1(row('11111'), row('11...'));
    expect(r).toMatchObject({ tp: 0, fp: 1, fn: 1, f1: 0 });
  });

  it('matches one to one, so a merged prediction over two cells counts once', () => {
    // pred 1 spans both truths; IoU with each is 3/6 = 0.5, but it may match one.
    const r = instanceF1(row('111111'), row('111222'));
    expect(r).toMatchObject({ tp: 1, fp: 0, fn: 1 });
    expect(r.f1).toBeCloseTo(2 / 3);
  });

  it('gives F1 = 2TP / (2TP + FP + FN)', () => {
    // 2 true cells; 3 predictions, 1 matching.
    const r = instanceF1(row('11.2.3..'), row('11....44'));
    expect(r).toMatchObject({ tp: 1, fp: 2, fn: 1, nPred: 3, nTrue: 2 });
    expect(r.f1).toBeCloseTo(2 / 5);
  });

  it('has nothing to score for two empty images', () => {
    expect(instanceF1(row('....'), row('....')).f1).toBeNull();
  });

  it('refuses masks of different sizes rather than comparing them', () => {
    expect(() => instanceF1(row('11'), row('111'))).toThrow(/differ in size/);
  });
});

describe('pooledF1', () => {
  it('sums the counts before taking F1', () => {
    const a = instanceF1(row('11..22'), row('11..22')); // tp 2
    const b = instanceF1(row('1.....'), row('..33..')); // fp 1, fn 1
    const pooled = pooledF1([a, b]);
    expect(pooled).toMatchObject({ tp: 2, fp: 1, fn: 1 });
    expect(pooled.f1).toBeCloseTo(4 / 6);
  });

  it('is null when no image had anything to score', () => {
    expect(pooledF1([]).f1).toBeNull();
  });
});
