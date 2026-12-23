import { readFileSync } from 'fs';
import { join } from 'path';
import Feature from 'ol/Feature';
import GeoJSON from 'ol/format/GeoJSON';
import { Polygon } from 'ol/geom';
import VectorSource from 'ol/source/Vector';
import { useAnnotationStore } from '../../store/annotationStore';
import { canvasState, LastRun, lastRun, makeUndoStep, replaceAiMasks, REPLACEABLE } from './aiMasks';
import { trimExistingMasks } from './hooks/useDrawInteraction';

/**
 * Seen on the live page: 26 Cellpose masks, one circle drawn by hand, one
 * refinement. The first undo took the circle away together with the
 * refinement, because a refinement never made an undo step of its own.
 */

const NUCLEUS = { id: 'nucleus', color: '#e69f00' };
const MEMBRANE = { id: 'membrane', color: '#56b4e9' };
const square = (x: number, y: number, size = 10) =>
  [[[x, y], [x + size, y], [x + size, y + size], [x, y + size], [x, y]]];
const run = (...squares: number[][][][]) => squares.map((coordinates) => ({ coordinates }));

/** The page's use of the module: one canvas, its undo stack, runs and refinements. */
function canvas() {
  const vs = new VectorSource();
  const store = useAnnotationStore.getState;
  useAnnotationStore.setState({ undoStack: [], canUndo: false });
  let last: LastRun | null = null;
  const put = (polygons: ReturnType<typeof run>, refining: boolean, label = NUCLEUS) => {
    makeUndoStep(vs, last, refining);
    replaceAiMasks(vs, polygons, label);
    last = lastRun(vs);
  };
  return {
    vs,
    steps: () => store().undoStack.length,
    put,
    draw: (coordinates: number[][][], label = NUCLEUS) => {
      store().pushUndo({ geojson: canvasState(vs) });
      const feature = new Feature({ geometry: new Polygon(coordinates), label: label.id });
      vs.addFeature(feature);
      trimExistingMasks(feature.getGeometry()!, vs, feature, label.id);
    },
    undo: () => { vs.clear(); vs.addFeatures(new GeoJSON().readFeatures(store().popUndo()!.geojson)); },
    /** Left edge of each mask, by who made it. */
    ai: (label = NUCLEUS) => xs(vs, label.id, true),
    own: (label = NUCLEUS) => xs(vs, label.id, false),
  };
}
const xs = (vs: VectorSource, label: string, ai: boolean) => vs.getFeatures()
  .filter((f) => f.get('label') === label && !!f.get(REPLACEABLE) === ai)
  .map((f) => f.getGeometry()!.getExtent()[0]).sort((a, b) => a - b);

it('takes back only the refinement, and keeps a mask drawn before it', () => {
  const c = canvas();
  c.put(run(square(0, 0), square(20, 0)), false);
  c.draw(square(50, 50));
  c.put(run(square(0, 0)), true);
  expect([c.ai(), c.own()]).toEqual([[0], [50]]);
  c.undo();
  expect([c.ai(), c.own()]).toEqual([[0, 20], [50]]);
  c.undo();
  expect([c.ai(), c.own()]).toEqual([[0, 20], []]);
  c.undo();
  expect([c.ai(), c.own()]).toEqual([[], []]);
});

it('makes one undo step for a run and the refinements right after it', () => {
  const c = canvas();
  c.draw(square(50, 50));
  c.put(run(square(0, 0)), false);
  c.put(run(square(0, 0), square(20, 0)), true);
  c.put(run(square(20, 0)), true);
  expect(c.steps()).toBe(2);
  c.undo();
  expect([c.ai(), c.own()]).toEqual([[], [50]]);
});

it('keeps the drawn mask when a run is undone and then refined', () => {
  const c = canvas();
  c.draw(square(50, 50));
  c.put(run(square(0, 0)), false);
  c.undo();
  c.put(run(square(0, 0)), true);
  c.undo();
  expect([c.ai(), c.own()]).toEqual([[], [50]]);
});

it.each([1, 5, 9])('keeps %i drawn masks when a run found nothing, was undone, and is then refined', (n) => {
  const c = canvas();
  for (let i = 0; i < n; i += 1) c.draw(square(100 + i * 20, 50));
  const drawn = c.own();
  c.put(run(), false);
  c.undo();
  c.put(run(square(0, 0)), true);
  expect([c.ai(), c.own()]).toEqual([[0], drawn]);
  c.undo();
  expect([c.ai(), c.own()]).toEqual([[], drawn]);
});

it('still replaces the masks of the last run after an undo put copies of them back', () => {
  const c = canvas();
  c.put(run(square(0, 0), square(20, 0)), false);
  c.draw(square(50, 50));
  c.undo();
  c.put(run(square(0, 0)), true);
  expect([c.ai(), c.own()]).toEqual([[0], []]);
});

it('leaves a mask the user has changed, and makes no second one over it', () => {
  const c = canvas();
  c.put(run(square(0, 0), square(20, 0)), false);
  c.draw(square(5, 0)); // cuts the first one to its left half
  expect([c.ai(), c.own()]).toEqual([[20], [0, 5]]);
  c.put(run(square(0, 0)), true);
  expect([c.ai(), c.own()]).toEqual([[], [0, 5]]);
});

it('leaves the masks of another label alone', () => {
  const c = canvas();
  c.put(run(square(0, 0)), false);
  c.put(run(square(0, 0), square(20, 0)), false, MEMBRANE);
  expect([c.ai(), c.ai(MEMBRANE)]).toEqual([[0], [0, 20]]);
});

it('takes back only the refinement after a mask was moved by hand, which makes no undo step', () => {
  const c = canvas();
  c.draw(square(50, 50));
  c.put(run(square(0, 0)), false);
  c.vs.getFeatures().find((f) => !f.get(REPLACEABLE))!.getGeometry()!.translate(10, 0);
  c.put(run(square(20, 0)), true);
  c.undo();
  expect([c.ai(), c.own()]).toEqual([[0], [60]]);
});

it('drops the mark of a mask whose corner point the user moves', () => {
  const hook = readFileSync(join(__dirname, 'hooks/useDrawInteraction.ts'), 'utf8');
  expect(hook).toMatch(/modify\.on\('modifyend', \(e\) => e\.features\.forEach\(\(f\) => f\.unset\('_cellpose_preview'\)\)\);/);
});

describe('the annotate page', () => {
  const page = readFileSync(join(__dirname, '../../pages/AnnotatePage.tsx'), 'utf8');

  it('asks for the undo step before the masks go in, and remembers the canvas after', () => {
    expect(page).toMatch(/if \(vs\) makeUndoStep\(vs, lastRunRef\.current, livePreviewReady\);\s*const n = applyPolygonsAsPreview\(/);
    expect(page).toMatch(/replaceAiMasks\(vs, polygons, useAnnotationStore\.getState\(\)\.activeLabel\);\s*lastRunRef\.current = lastRun\(vs\);/);
  });

  it('offers no refinement of one label for another', () => {
    expect(page).toMatch(/shownRunRef\.current = null;\s*setLivePreviewReady\(false\);\s*setHasCellposeResult\(false\);\s*\}, \[activeLabelId\]\);/);
  });
});
