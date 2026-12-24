import { useAnnotationStore } from './annotationStore';

const s = () => useAnnotationStore.getState();
const dataset = (color = '#e69f00') => [
  { id: 'cells', name: 'cells', color }, { id: 'nuclei', name: 'nuclei', color: '#56b4e9' },
];
const colours = () => s().labels.map((l) => l.color);
/** The page is opened again: everything but the browser's storage is new. */
const reopen = (scope: string) => {
  useAnnotationStore.setState({ hiddenLabelsScope: null, ownColours: {}, labels: dataset(), activeLabel: dataset()[0] });
  s().scopeHiddenLabels(scope);
  s().setLabels(dataset(), dataset()[0]);
};

beforeEach(() => { localStorage.clear(); reopen('a'); });

it("lays the user's colour over the dataset's, for the active label too", () => {
  s().setOwnColour('cells', '#123456');
  expect(colours()).toEqual(['#123456', '#56b4e9']);
  expect(s().activeLabel).toMatchObject({ color: '#123456', defaultColor: '#e69f00' });
});

it('keeps it when the labels arrive again, and after a reload, in this dataset only', () => {
  s().setOwnColour('cells', '#123456');
  s().setLabels(dataset(), dataset()[0]);
  expect(colours()).toEqual(['#123456', '#56b4e9']);
  reopen('a');
  expect(colours()).toEqual(['#123456', '#56b4e9']);
  reopen('b');
  expect(colours()).toEqual(['#e69f00', '#56b4e9']);
});

it('goes back to the default, which is the one the dataset has now', () => {
  s().setOwnColour('cells', '#123456');
  s().setLabels(dataset('#009e73'), dataset('#009e73')[0]);
  s().setOwnColour('cells', null);
  expect(colours()).toEqual(['#009e73', '#56b4e9']);
  reopen('a');
  expect(s().ownColours).toEqual({});
});

it('is no edit: the labels keep their identity when nothing changes', () => {
  s().setOwnColour('cells', '#123456');
  const before = s().labels;
  s().setLabels(dataset(), dataset()[0]);
  expect(s().labels).toBe(before);
});

it('ignores a stored value that is no colour', () => {
  localStorage.setItem('bioimage-annotate-label-colours:a', JSON.stringify({ cells: 'red;', nuclei: 7 }));
  reopen('a');
  expect(colours()).toEqual(['#e69f00', '#56b4e9']);
});
