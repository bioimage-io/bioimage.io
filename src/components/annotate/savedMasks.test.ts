import { readFileSync } from 'fs';
import { join } from 'path';
import * as turf from '@turf/turf';
import Feature from 'ol/Feature';
import GeoJSON from 'ol/format/GeoJSON';
import { Polygon } from 'ol/geom';
import VectorSource from 'ol/source/Vector';
import { useAnnotationStore } from '../../store/annotationStore';
import { REPLACEABLE } from './aiMasks';
import { withRetry } from '../colab/brokerApi';
import { addStoredMasks, findHiddenSaves, replaceQuestion } from './savedMasks';

const REFUSED = "PermissionError: User 'x' has role 'public' on 'y'; 'annotator' or higher is required.";
const answers: Record<string, () => Promise<{ exists: boolean }>> = {
  stored: async () => ({ exists: true }),
  nothing: async () => ({ exists: false }),
  broken: async () => { throw new Error('Failed to fetch'); },
  refused: async () => { throw new Error(REFUSED); },
};
const find = (labels: string[], read: string[]) => findHiddenSaves(labels, new Set(read), (l) => answers[l]());

it('finds the labels a save would replace unseen', async () => {
  expect(await find(['stored', 'nothing', 'broken', 'refused'], [])).toEqual({ stored: ['stored'], unknown: ['broken'] });
});

it('asks nothing about a label that was read', async () => {
  expect(await find(['stored', 'broken'], ['stored', 'broken'])).toEqual({ stored: [], unknown: [] });
});

it('says what a save would replace, and is silent when it is nothing', () => {
  const nameOf = (l: string) => l.toUpperCase();
  expect(replaceQuestion({ stored: ['a', 'b'], unknown: [] }, nameOf))
    .toBe('Your saved masks for A, B on this image are not shown here. If you save now, what you see on the image replaces them.');
  expect(replaceQuestion({ stored: [], unknown: ['c'] }, nameOf))
    .toBe('The page could not check whether you have saved masks for C on this image. If you do, saving now replaces them.');
  expect(replaceQuestion({ stored: [], unknown: [] }, nameOf)).toBeNull();
});

it('tries a failed broker call three times, and a refused one once', async () => {
  const failing = jest.fn(answers.broken);
  await expect(withRetry(failing, 3, 0)).rejects.toThrow('Failed to fetch');
  expect(failing).toHaveBeenCalledTimes(3);
  const refused = jest.fn(answers.refused);
  await expect(withRetry(refused, 3, 0)).rejects.toThrow(REFUSED);
  expect(refused).toHaveBeenCalledTimes(1);
});

describe('stored masks that come late', () => {
  const circle = (x: number, y: number, r: number) => {
    const ring = Array.from({ length: 64 }, (_, i) => [x + r * Math.cos(i * Math.PI / 32), y + r * Math.sin(i * Math.PI / 32)]);
    return new Polygon([[...ring, ring[0]]]);
  };
  const canvas = (shapes: Polygon[], props = {}) => {
    const vs = new VectorSource();
    vs.addFeatures(shapes.map((geometry) => new Feature({ geometry, label: 'cells', ...props })));
    return vs;
  };
  const areas = (vs: VectorSource, ai: boolean) => vs.getFeatures()
    .filter((f) => !!f.get(REPLACEABLE) === ai).map((f) => Math.round((f.getGeometry() as Polygon).getArea()));
  const format = new GeoJSON();
  beforeEach(() => useAnnotationStore.setState({ undoStack: [], canUndo: false }));

  it('come back whole under the masks of a Cellpose run, on the canvas and in the undo steps', () => {
    const at = [50, 150, 250];
    const stored = canvas(at.map((x) => circle(x, 50, 20)));
    // The run found the same three a little larger, and one more.
    const vs = canvas([...at.map((x) => circle(x, 50, 21)), circle(350, 50, 20)], { [REPLACEABLE]: true });
    useAnnotationStore.getState().pushUndo({ geojson: format.writeFeatures(vs.getFeatures()) });
    expect(addStoredMasks(vs, [{ labelId: 'cells', masks: stored }])).toBe(3);
    const step = canvas([]);
    step.addFeatures(format.readFeatures(useAnnotationStore.getState().undoStack[0].geojson));
    for (const c of [vs, step]) expect([areas(c, false), areas(c, true)]).toEqual([[1255, 1255, 1255], [1255]]);
  });

  it('give way instead after one undo, so masks redrawn by hand are not lost', () => {
    const at = [50, 150, 250];
    const redrawn = at.map((x) => circle(x + 1, 50, 20));
    const vs = canvas(redrawn);
    const nuclei = new VectorSource();
    nuclei.addFeature(new Feature({ geometry: circle(50, 150, 20), label: 'nuclei' }));
    expect(addStoredMasks(vs, [
      { labelId: 'cells', masks: canvas([...at, 350].map((x) => circle(x, 50, 20))) },
      { labelId: 'nuclei', masks: nuclei },
    ])).toBe(3);
    expect(vs.getFeatures()).toHaveLength(5);

    const back = format.readFeatures(useAnnotationStore.getState().popUndo()!.geojson) as Feature<Polygon>[];
    const shapes = back.map((f) => JSON.stringify(f.getGeometry()!.getCoordinates()));
    redrawn.forEach((shape) => expect(shapes).toContain(JSON.stringify(shape.getCoordinates())));
    expect(back.map((f) => f.get('label')).sort()).toEqual(['cells', 'cells', 'cells', 'cells', 'nuclei']);
  });

  it('make no undo step when nothing gave way', () => {
    addStoredMasks(canvas([circle(50, 50, 20)]), [{ labelId: 'cells', masks: canvas([circle(150, 50, 20)]) }]);
    expect(useAnnotationStore.getState().undoStack).toHaveLength(0);
  });

  it('cut a mask that only overlaps them, and leave one that only touches or is of another label', () => {
    const square = (x: number) => new Polygon([[[x, 0], [x + 10, 0], [x + 10, 10], [x, 10], [x, 0]]]);
    const vs = canvas([square(7), square(-10)]);
    const other = new Feature({ geometry: square(0), label: 'nuclei' });
    vs.addFeature(other);
    expect(addStoredMasks(vs, [{ labelId: 'cells', masks: canvas([square(0)]) }])).toBe(1);
    expect(areas(vs, false).sort()).toEqual([100, 100, 100, 70]);
    expect(vs.getFeatures()).toContain(other);
  });

  it('are fast to place with 300 masks on each side and ten undo steps', () => {
    const grid = (r: number, shift: number) => Array.from({ length: 300 }, (_, i) => circle(25 + (i % 20) * 50 + shift, 25 + Math.floor(i / 20) * 50, r));
    const vs = canvas(grid(20, 5));
    const geojson = format.writeFeatures(vs.getFeatures());
    for (let i = 0; i < 10; i += 1) useAnnotationStore.getState().pushUndo({ geojson });
    const compared = jest.spyOn(turf, 'booleanIntersects');
    addStoredMasks(vs, [{ labelId: 'cells', masks: canvas(grid(20, 0)) }]);
    // Each mask against the few near it, once, and not again for every step.
    expect(compared.mock.calls.length).toBeLessThanOrEqual(1200);
  });
});

describe('the annotate page', () => {
  const page = readFileSync(join(__dirname, '../../pages/AnnotatePage.tsx'), 'utf8');

  it('asks before the first write, and writes nothing when it asks', () => {
    const save = page.slice(page.indexOf('const handleSave = useCallback('));
    expect(save).toMatch(/if \(!\(await mayWrite\(currentImageStem, Array\.from\(plan\.keys\(\)\), agreed\)\)\) \{\s*removeBanner\(saveBannerId\);\s*return;/);
    expect(save.indexOf('await mayWrite(')).toBeLessThan(save.indexOf('service.getSaveUrls('));
    // A click event passed on as the argument would count as an agreement.
    expect(page).toMatch(/onSave=\{\(\) => handleSave\(\)\}/);
    expect(page).toMatch(/\{replaceSavedDialog\}/);
    expect(page).toMatch(/savedMasksPageRef\.current = \{\s*reopen: \(\) => \{ if \(currentImageStem\) loadImageByStem\(currentImageStem\); \},\s*save: handleSave,/);
  });

  it('takes the last image, its masks and its name away in one step, once the next one has opened', () => {
    const start = page.indexOf('const loadImageByStem = useCallback(');
    const load = page.slice(start, page.indexOf('await restoreSavedAnnotation(', start));
    const step = load.slice(load.lastIndexOf('await '));
    for (const line of ['vs.clear();', 'forgetSavedMasks();', 'setCurrentImageStem(stem);', 'setImageInfo(displayUrl,']) {
      expect(load.split(line)).toHaveLength(2);
      expect(step).toContain(line);
    }
    // Not for a load the user has switched away from.
    expect(step.indexOf('mySeq !== imageLoadSeqRef.current')).toBeLessThan(step.indexOf('vs.clear();'));
  });

  it('drops a read that still runs once a save is done', () => {
    expect(page).toMatch(/savedMasksSaved\(\);\s*hasUnsavedRef\.current = false;/);
  });

  it('records each label as it is written, in case a later one fails', () => {
    expect(page).toMatch(/await throwIfUploadFailed\(pngRes, 'mask image'\);[\s\S]{0,250}readRef\.current\.set\(label, labelSnapshot\(features\)\);/);
  });

  it('places masks by the size of the image that is open', () => {
    expect(page).toMatch(/image: loadedSource && loadedSource\.stem === currentImageStem\s*\? \{ stem: loadedSource\.stem, height: loadedSource\.handle\.height \}\s*: null,/);
  });
});
