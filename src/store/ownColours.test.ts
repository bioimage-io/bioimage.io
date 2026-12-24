import { readFileSync } from 'fs';
import { join } from 'path';
import VectorSource from 'ol/source/Vector';
import { replaceAiMasks } from '../components/annotate/aiMasks';
import { exportGeoJSON, importGeoJSON } from '../components/annotate/exportAnnotation';
import { sameLabelColours } from '../components/annotate/pageLabelColours';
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

describe("the colour in the saved files is the dataset's", () => {
  const src = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8');

  it('for masks of a model and of an imported file', () => {
    s().setOwnColour('cells', '#123456');
    const label = s().activeLabel!;
    const vs = new VectorSource();
    replaceAiMasks(vs, [{ coordinates: [[[0, 0], [5, 0], [5, 5], [0, 0]]] }], label);
    importGeoJSON(vs, exportGeoJSON(vs), 0, label, { trimOverlaps: false });
    const file = JSON.stringify(exportGeoJSON(vs));
    expect(vs.getFeatures()).toHaveLength(2);
    expect(file).not.toContain('#123456');
    expect(file.match(/"(edge|face)_color":"#e69f00"/g)).toHaveLength(4);
  });

  it('and wherever else a mask gets one', () => {
    for (const path of ['components/annotate/hooks/useDrawInteraction.ts', 'components/annotate/aiMasks.ts',
      'components/annotate/exportAnnotation.ts', 'pages/AnnotatePage.tsx']) {
      const written = src(path).match(/(edge|face)_color: .*/g) ?? [];
      expect(written.length).toBeGreaterThan(1);
      written.forEach((line) => expect(line).toContain('datasetColour('));
    }
  });
});

it("notices that the dataset's colour became the one the user had picked", () => {
  s().setOwnColour('cells', '#009e73');
  expect(sameLabelColours(dataset('#009e73'), s().labels)).toBe(false);
  expect(sameLabelColours(dataset(), s().labels)).toBe(true);
});
