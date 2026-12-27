import {FlowSnapshot, flowStepPath, flowSteps, imagesAnnotatedForAnyLabel, offersNextTrain, recallFlowCounts, rememberFlowCounts } from './datasetFlow';

const at = (over: Partial<FlowSnapshot>): FlowSnapshot => ({
  here: 'data',
  imageCount: 10,
  labelCount: 2,
  annotatedCount: 4,
  hasFinishedRun: true,
  ...over,
});
const states = (s: FlowSnapshot) => flowSteps(s).map((x) => `${x.id}:${x.state}`);

describe('the five-step flow', () => {
  it('names the five steps in order', () => {
    expect(flowSteps(at({})).map((s) => s.label)).toEqual(['Data', 'Labels', 'Annotate', 'Train', 'Evaluate & export']);
  });

  it('a new empty dataset: only Data is usable, every later step is locked by the one before', () => {
    const s = flowSteps(at({ imageCount: 0, labelCount: 0, annotatedCount: 0, hasFinishedRun: false }));
    expect(s.map((x) => x.state)).toEqual(['active', 'locked', 'locked', 'locked', 'locked']);
    expect(s[1].lockedBy).toBe('data');
    expect(s[4].lockedBy).toBe('train');
  });

  it('images but no labels: Labels opens, Annotate stays locked', () => {
    expect(states(at({ here: 'labels', labelCount: 0, annotatedCount: 0, hasFinishedRun: false }))).toEqual([
      'data:done', 'labels:active', 'annotate:locked', 'train:locked', 'evaluate:locked',
    ]);
  });

  it('a finished run opens Evaluate & export, which is never done', () => {
    expect(states(at({ here: 'train' }))).toEqual(['data:done', 'labels:done', 'annotate:done', 'train:active', 'evaluate:open']);
  });

  it('marks the page you are on as active even when its step is done', () => {
    expect(flowSteps(at({ here: 'annotate' }))[2].state).toBe('active');
  });

  it('never locks a step on a count that has not loaded yet', () => {
    const s = flowSteps(at({ imageCount: null, labelCount: null, annotatedCount: null, hasFinishedRun: null }));
    // Not measured, so not claimed: neither done nor open, and never locked.
    expect(s.map((x) => x.state)).toEqual(['active', 'unknown', 'unknown', 'unknown', 'unknown']);
  });

  // The click-test note: Evaluate read "open" while Train was locked, and on
  // the training page where no run had been looked up.
  it('Evaluate is locked while Train is, even when runs were never looked up', () => {
    const s = flowSteps(at({ here: 'labels', labelCount: 0, annotatedCount: 0, hasFinishedRun: null }));
    expect(s.map((x) => x.state)).toEqual(['done', 'active', 'locked', 'locked', 'locked']);
    expect(s[4].lockedBy).toBe('train');
  });

  it('Evaluate is neutral, not open, when no one has checked for a finished run', () => {
    expect(states(at({ here: 'train', hasFinishedRun: null }))).toEqual([
      'data:done', 'labels:done', 'annotate:done', 'train:active', 'evaluate:unknown',
    ]);
  });

  it('a later step done before an earlier one still shows done (an imported run, say)', () => {
    expect(flowSteps(at({ annotatedCount: 0 }))[3].state).toBe('done');
  });
});

describe('counting images annotated for any label', () => {
  const totals = { er: { annotatedStems: new Set(['a', 'b']) }, mito: { annotatedStems: new Set(['b', 'c']) } };
  it('counts an image once however many labels it carries', () => {
    expect(imagesAnnotatedForAnyLabel([{ name: 'er' }, { name: 'mito' }], totals)).toBe(3);
  });
  it('is unknown until every label has reported', () => {
    expect(imagesAnnotatedForAnyLabel([{ name: 'er' }, { name: 'nucleus' }], totals)).toBeNull();
    expect(imagesAnnotatedForAnyLabel(null, totals)).toBeNull();
  });
  it('is zero for a dataset with no labels', () => {
    expect(imagesAnnotatedForAnyLabel([], {})).toBe(0);
  });
});

describe('where each step lives', () => {
  const ids = { artifactId: 'bioimage-io/annotation-x', alias: 'annotation-x', annotateQuery: (l: string) => `session_id=annotation-x&label=${l}` };
  it('sends Data and Labels to the dataset page, Train and Evaluate to the training pages', () => {
    expect(flowStepPath('data', ids, 'er')).toBe('/colab/annotation-x?show=data');
    expect(flowStepPath('labels', ids, 'er')).toBe('/colab/annotation-x?show=labels');
    expect(flowStepPath('train', ids, 'er')).toBe('/training/annotation-x/finetune');
    expect(flowStepPath('evaluate', ids, 'er')).toBe('/training/annotation-x/runs');
  });
  it('opens the annotator on a label, and nowhere without one', () => {
    expect(flowStepPath('annotate', ids, 'er')).toBe('/colab/annotate?session_id=annotation-x&label=er');
    expect(flowStepPath('annotate', ids, null)).toBe('/colab/annotation-x?show=annotate');
  });
});

describe('counts kept for the training pages', () => {
  beforeEach(() => window.sessionStorage.clear());

  it('recalls nothing for a dataset the page has not measured', () => {
    expect(recallFlowCounts('ds')).toEqual({ imageCount: null, labelCount: null, annotatedCount: null });
  });

  it('keeps only measured counts, and a later null never erases one', () => {
    rememberFlowCounts('ds', { imageCount: 12, labelCount: null, annotatedCount: null });
    rememberFlowCounts('ds', { imageCount: null, labelCount: 2, annotatedCount: 3 });
    expect(recallFlowCounts('ds')).toEqual({ imageCount: 12, labelCount: 2, annotatedCount: 3 });
    expect(recallFlowCounts('other')).toEqual({ imageCount: null, labelCount: null, annotatedCount: null });
  });

  it('survives a corrupt entry', () => {
    window.sessionStorage.setItem('colab-flow-counts:ds', '{not json');
    expect(recallFlowCounts('ds').imageCount).toBeNull();
  });
});

describe('the annotate page offers Next: Train', () => {
  it('to an owner or manager once something is annotated', () => {
    expect(offersNextTrain('owner', 1, false)).toBe(true);
    expect(offersNextTrain('manager', null, true)).toBe(true);
  });
  it('not before, and never to an annotator', () => {
    expect(offersNextTrain('owner', 0, false)).toBe(false);
    expect(offersNextTrain('owner', null, false)).toBe(false);
    expect(offersNextTrain('annotator', 5, true)).toBe(false);
    expect(offersNextTrain(null, 5, true)).toBe(false);
  });
});
