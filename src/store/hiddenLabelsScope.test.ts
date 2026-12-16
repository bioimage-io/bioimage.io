import { useAnnotationStore } from './annotationStore';

describe('hidden labels belong to one dataset', () => {
  it('keeps the set within a dataset and empties it for the next one', () => {
    const s = () => useAnnotationStore.getState();
    s().scopeHiddenLabels('dataset-a');
    s().toggleLabelHidden('cells');
    s().scopeHiddenLabels('dataset-a');
    expect(s().hiddenLabels).toEqual(['cells']);
    s().scopeHiddenLabels('dataset-b');
    expect(s().hiddenLabels).toEqual([]);
  });
});
