import { DatasetSnapshot, NEXT_STEP_LABEL, nextStepFor, visibleImageCount } from './datasetNextStep';

/**
 * A case per state, which is what the rule was asked for.
 *
 * The point of the function is that the dataset page's one primary action can
 * change later without anyone touching a layout. That only holds if the rule
 * is pinned here, so these cases are the contract and not a smoke test.
 */

/** Every count present and non-zero: a dataset past every earlier stage. */
const SETTLED: DatasetSnapshot = {
  role: 'owner',
  imageCount: 86,
  labelCount: 2,
  annotatedCount: 6,
  hasSplit: true,
};

const at = (over: Partial<DatasetSnapshot>): DatasetSnapshot => ({ ...SETTLED, ...over });

describe('what a dataset needs next', () => {
  it('asks for images first, because nothing else is possible without them', () => {
    expect(nextStepFor(at({ imageCount: 0 }))).toBe('add-images');
  });

  it('asks for a task once there are images and no labels', () => {
    expect(nextStepFor(at({ labelCount: 0 }))).toBe('add-labels');
  });

  it('asks for annotation once there is a label and nothing annotated', () => {
    expect(nextStepFor(at({ annotatedCount: 0, hasSplit: false }))).toBe('annotate');
  });

  it('asks for a data split once something is annotated', () => {
    expect(nextStepFor(at({ hasSplit: false }))).toBe('split');
  });

  it('asks for training once there is a split', () => {
    expect(nextStepFor(SETTLED)).toBe('train');
  });

  it('KEEPS asking for training after a model has been trained', () => {
    // The chain ends at train and does not consider previous runs, which is
    // deliberate twice over. Retraining on more annotations is the normal
    // loop, not a finished state. And the page has no cheap way to count
    // runs: both sources are gated on the training view being open, and one
    // walks every staged child of the collection. A rule that needed the
    // count would go quiet in exactly the state where it has most to say.
    expect(nextStepFor(at({ annotatedCount: 400 }))).toBe('train');
  });
});

describe('the earliest unmet step wins', () => {
  it('asks for images even when every later stage is also empty', () => {
    // The ordering case. With all five at zero a rule written as a set of
    // independent conditions could answer with any of them; this pins which.
    expect(
      nextStepFor({
        role: 'owner',
        imageCount: 0,
        labelCount: 0,
        annotatedCount: 0,
        hasSplit: false,
      }),
    ).toBe('add-images');
  });

  it('asks for a label before annotations, when both are missing', () => {
    expect(nextStepFor(at({ labelCount: 0, annotatedCount: 0 }))).toBe('add-labels');
  });

  it('is not fooled by a later stage being full', () => {
    expect(nextStepFor(at({ annotatedCount: 0, hasSplit: true }))).toBe('annotate');
  });
});

describe('a count that has not loaded is not a count of zero', () => {
  it.each([
    ['imageCount'],
    ['labelCount'],
    ['annotatedCount'],
    ['hasSplit'],
  ])('says nothing while %s is still absent', (field) => {
    expect(nextStepFor(at({ [field]: null } as Partial<DatasetSnapshot>))).toBe('unknown');
  });

  it('still answers an EARLIER step while a later count is absent', () => {
    // The other half, and the reason the checks are interleaved rather than
    // all done up front. With no images at all, "add images" is true whatever
    // the training-run count turns out to be, so waiting for it would leave
    // the emptiest possible dataset with no primary action.
    expect(nextStepFor(at({ imageCount: 0, annotatedCount: null }))).toBe('add-images');
    expect(nextStepFor(at({ labelCount: 0, annotatedCount: null }))).toBe('add-labels');
  });
});

describe('who is offered a next step', () => {
  it.each([['owner'], ['manager']])('offers one to a %s', (role) => {
    expect(nextStepFor(at({ role, imageCount: 0 } as Partial<DatasetSnapshot>))).toBe('add-images');
  });

  it.each([['annotator'], ['public'], ['none']])('offers none to a %s', (role) => {
    // Their page is the annotator's and its primary action is to annotate.
    expect(nextStepFor(at({ role, imageCount: 0 } as Partial<DatasetSnapshot>))).toBe('unknown');
  });
});

describe('the words of the button', () => {
  it('names the next step, without a dash or a semicolon', () => {
    expect(Object.values(NEXT_STEP_LABEL)).toHaveLength(6);
    Object.entries(NEXT_STEP_LABEL).forEach(([step, label]) => {
      expect(label).toMatch(step === 'adding-images' ? /^Adding images/ : /^Next: /);
      expect(label).not.toMatch(/[\u2013\u2014;]/);
    });
  });
});

describe('visibleImageCount', () => {
  it('counts a mounted folder\'s images, which are not in the cloud list yet', () => {
    // The case the strip got wrong: a dataset created from a folder has an
    // empty cloud list until its upload finishes, and it is not empty.
    expect(visibleImageCount([], [{ stem: 'a' }, { stem: 'b' }])).toBe(2);
  });

  it('counts both lists once the upload has started', () => {
    expect(visibleImageCount([{ stem: 'a' }], [{ stem: 'b' }])).toBe(2);
  });

  it('still answers 0 when BOTH are empty, so the add-images step survives', () => {
    // The control. "Never say 0" would satisfy the case above and would break
    // the one state the add-images step exists for.
    expect(visibleImageCount([], [])).toBe(0);
  });

  it('answers null for an unloaded cloud list rather than 0', () => {
    // 0 here would be the lie `unknown` exists to prevent: the page would tell
    // an owner to add images before it knows whether there are any.
    expect(visibleImageCount(null, [])).toBeNull();
    expect(visibleImageCount(null, [{ stem: 'a' }])).toBeNull();
  });
});

describe('while images are being added', () => {
  it('says images are coming rather than that there are none', () => {
    expect(nextStepFor(at({ imageCount: 0, addingImages: true }))).toBe('adding-images');
  });

  it('says so even before the cloud list has arrived', () => {
    expect(nextStepFor(at({ imageCount: null, addingImages: true }))).toBe('adding-images');
  });

  it('still says there are no images once nothing is in flight', () => {
    expect(nextStepFor(at({ imageCount: 0, addingImages: false }))).toBe('add-images');
    expect(nextStepFor(at({ imageCount: 0 }))).toBe('add-images');
  });

  it('changes nothing for a dataset that already has images', () => {
    expect(nextStepFor(at({ addingImages: true }))).toBe('train');
    expect(nextStepFor(at({ labelCount: 0, addingImages: true }))).toBe('add-labels');
  });

  it('offers no step to someone who cannot add images', () => {
    expect(nextStepFor(at({ role: 'annotator', imageCount: 0, addingImages: true }))).toBe('unknown');
  });
});
