import { annotateMoreToEvaluate, heldOutStems, onlyHeldOutLeft, planAutoDistribute } from './heldOut';

const keepOrder = <T,>(xs: readonly T[]) => [...xs];

describe('heldOutStems', () => {
  it('is the annotated images in neither the train nor the validation list', () => {
    expect(heldOutStems(['a', 'b', 'c', 'd', 'e'], { train: ['a', 'b'], test: ['c'] })).toEqual(['d', 'e']);
  });
  it('is every annotated image when there is no split', () => {
    expect(heldOutStems(['a', 'b'], null)).toEqual(['a', 'b']);
  });
});

describe('annotateMoreToEvaluate', () => {
  it('asks for the images missing below four, and nothing from four on', () => {
    expect(annotateMoreToEvaluate(1)).toBe(3);
    expect(annotateMoreToEvaluate(4)).toBe(0);
    expect(annotateMoreToEvaluate(9)).toBe(0);
  });
});

describe('planAutoDistribute', () => {
  const ann = (...s: string[]) => new Set(s);

  it('leaves two annotated images unused and splits the rest', () => {
    const plan = planAutoDistribute(['a', 'b', 'c', 'd', 'e', 'f'], ann('a', 'b', 'c', 'd', 'e', 'f'), 0, 75, keepOrder);
    expect(Object.entries(plan).filter(([, v]) => v === 'unused').map(([k]) => k)).toEqual(['a', 'b']);
    // 4 left at 75%: 3 train, 1 validation.
    expect(Object.values(plan).filter((v) => v === 'train')).toHaveLength(3);
    expect(Object.values(plan).filter((v) => v === 'test')).toHaveLength(1);
  });

  it('holds nothing out below four annotated images', () => {
    const plan = planAutoDistribute(['a', 'b', 'c'], ann('a', 'b', 'c'), 0, 50, keepOrder);
    expect(Object.values(plan)).not.toContain('unused');
  });

  it('holds out only an annotated image, never an unannotated one', () => {
    const plan = planAutoDistribute(['x', 'y', 'a', 'b'], ann('a', 'b', 'c', 'd'), 0, 50, keepOrder);
    expect(plan.a).toBe('unused');
    expect(plan.b).toBe('unused');
    expect(plan.x).not.toBe('unused');
  });

  it('counts images already outside the split towards the two', () => {
    const plan = planAutoDistribute(['a', 'b', 'c'], ann('a', 'b', 'c', 'z'), 1, 100, keepOrder);
    expect(Object.values(plan).filter((v) => v === 'unused')).toHaveLength(1);
  });
});

describe('onlyHeldOutLeft', () => {
  const annotated = new Set(['a', 'b', 'c', 'd', 'e', 'f']);
  it('counts the images left when all of them are being held out', () => {
    expect(onlyHeldOutLeft(['e', 'f'], annotated, 0)).toBe(2);
    expect(onlyHeldOutLeft(['f'], annotated, 1)).toBe(1);
  });
  it('is 0 while there is something to assign, or nothing left at all', () => {
    expect(onlyHeldOutLeft(['d', 'e', 'f'], annotated, 0)).toBe(0);
    expect(onlyHeldOutLeft([], annotated, 0)).toBe(0);
    // Below four annotated images nothing is held out.
    expect(onlyHeldOutLeft(['a', 'b'], new Set(['a', 'b']), 0)).toBe(0);
  });
});
