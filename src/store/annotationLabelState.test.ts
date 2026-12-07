import { useAnnotationStore, Label } from './annotationStore';

/**
 * `setLabels` must not replace a label object with an identical one.
 *
 * The regression this closes, which a review caught. The annotation page calls
 * `setLabels` TWICE for the same label: once synchronously from the `?label=`
 * query parameter, then again when label discovery answers. Before this, the
 * second call always produced a fresh `activeLabel` object, even when every
 * field was the same.
 *
 * That matters because `activeLabel` is a hook dependency on the page. A new
 * identity invalidated `restoreSavedAnnotation`, which `loadImageByStem`
 * depends on, which the no-deep-link effect depends on, and that effect only
 * marks itself done once an image has finished opening. So on a large image,
 * which takes seconds and is exactly what this work is about, discovery
 * landing mid-load re-fired the effect, picked a different image at random,
 * and abandoned the first fetch.
 *
 * Before the label state was wired up at all, `activeLabel` never changed, so
 * none of this could happen. Making it real is what exposed the chain.
 *
 * Every case below pairs the no-change assertion with a control that DOES
 * change, because "nothing is ever replaced" would satisfy the first half and
 * be a different, worse bug.
 */

const LABEL: Label = {
  id: 'cells', name: 'cells', color: '#16a34a', guide: 'Outline each cell.', guideState: 'loaded',
};

const freshCopy = (over: Partial<Label> = {}): Label => ({ ...LABEL, ...over });

const setUp = (labels: Label[], active: Label | null) => {
  useAnnotationStore.setState({ labels, activeLabel: active });
};

describe('setLabels keeps identity when nothing changed', () => {
  it('leaves activeLabel the SAME object when the second call says the same thing', () => {
    setUp([LABEL], LABEL);
    const before = useAnnotationStore.getState().activeLabel;

    // A different object with identical fields, which is exactly what the
    // page's second call produces.
    useAnnotationStore.getState().setLabels([freshCopy()], freshCopy());

    expect(useAnnotationStore.getState().activeLabel).toBe(before);
  });

  it('leaves the labels array the SAME object too', () => {
    setUp([LABEL], LABEL);
    const before = useAnnotationStore.getState().labels;

    useAnnotationStore.getState().setLabels([freshCopy()], freshCopy());

    expect(useAnnotationStore.getState().labels).toBe(before);
  });

  it('DOES replace activeLabel when the colour changes', () => {
    // The control. Without it, a `setLabels` that ignored its arguments
    // entirely would pass both cases above.
    setUp([LABEL], LABEL);
    const before = useAnnotationStore.getState().activeLabel;

    useAnnotationStore.getState().setLabels([freshCopy({ color: '#e11d48' })], freshCopy({ color: '#e11d48' }));

    const after = useAnnotationStore.getState().activeLabel;
    expect(after).not.toBe(before);
    expect(after?.color).toBe('#e11d48');
  });

  it('DOES replace activeLabel when the guide arrives', () => {
    // The real second call on a dataset whose label HAS a description: the
    // first pass has no guide, discovery brings one. This must get through,
    // or the panel would never show it.
    const urlOnly = freshCopy({ guide: '', guideState: 'loading' });
    setUp([urlOnly], urlOnly);

    useAnnotationStore.getState().setLabels([freshCopy()], freshCopy());

    const after = useAnnotationStore.getState().activeLabel;
    expect(after?.guide).toBe('Outline each cell.');
    expect(after?.guideState).toBe('loaded');
  });

  it('DOES replace activeLabel when only guideState changes', () => {
    // guideState alone decides which of three sentences the user is shown, so
    // a comparison that skipped this field would leave the wrong one on
    // screen: "could not be loaded" on a guide that had in fact loaded empty.
    const pending = freshCopy({ guide: '', guideState: 'loading' });
    const loaded = freshCopy({ guide: '', guideState: 'loaded' });
    setUp([pending], pending);

    useAnnotationStore.getState().setLabels([loaded], loaded);

    expect(useAnnotationStore.getState().activeLabel?.guideState).toBe('loaded');
  });

  it('DOES replace the list when a label is added', () => {
    const other: Label = { id: 'nucleus', name: 'nucleus', color: '#2563eb', guide: '', guideState: 'loaded' };
    setUp([LABEL], LABEL);
    const before = useAnnotationStore.getState().labels;

    useAnnotationStore.getState().setLabels([freshCopy(), other], freshCopy());

    expect(useAnnotationStore.getState().labels).not.toBe(before);
    expect(useAnnotationStore.getState().labels).toHaveLength(2);
  });
});
