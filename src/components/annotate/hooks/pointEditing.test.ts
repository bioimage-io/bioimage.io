import { readFileSync } from 'fs';
import { join } from 'path';
import Collection from 'ol/Collection';
import Feature from 'ol/Feature';
import GeoJSON from 'ol/format/GeoJSON';
import { Polygon } from 'ol/geom';
import { ModifyEvent } from 'ol/interaction/Modify';
import VectorSource from 'ol/source/Vector';
import { useAnnotationStore } from '../../../store/annotationStore';
import { editPoints } from './pointEditing';

/**
 * Seen on the live page: a circle drawn by hand, one point of it moved, one
 * undo. The whole circle was gone, and the handle of the point stayed.
 */

const format = new GeoJSON();
const SQUARE = [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]];
/** As drawn, with one more point on its upper edge. */
const POINT_ADDED = [[[0, 0], [4, 0], [10, 0], [10, 10], [0, 10], [0, 0]]];
/** As far from (0, 0) and (10, 10) together as the corner (10, 0) is. */
const ON_ELLIPSE = [5 + Math.SQRT1_2 * 5 + 2.5 * Math.sqrt(3), 5 + Math.SQRT1_2 * 5 - 2.5 * Math.sqrt(3)];
const SPIKED = [[[0, 0], [30, -5], [10, 10], [0, 10], [0, 0]]];

const setup = () => {
  const mask = new Feature({ geometry: new Polygon(SQUARE), label: 'cells', _cellpose_preview: true });
  const other = new Feature({ geometry: new Polygon(SQUARE), label: 'cells', _cellpose_preview: true });
  const source = new VectorSource();
  source.addFeatures([mask, other]);
  const selected = new Collection<Feature>([mask]);
  const store = useAnnotationStore.getState;
  useAnnotationStore.setState({ undoStack: [], canUndo: false });
  const editing = editPoints(source, selected, () => store().pushUndo({ geojson: format.writeFeatures(source.getFeatures()) }));
  const edit = (to: number[][][]) => {
    const tell = (type: any) => editing.modify.dispatchEvent(new ModifyEvent(type, new Collection([mask]), null as any));
    tell('modifystart');
    (mask.getGeometry() as Polygon).setCoordinates(to);
    tell('modifyend');
  };
  const undo = () => { source.clear(); source.addFeatures(format.readFeatures(store().popUndo()!.geojson)); };
  return { mask, other, source, selected, editing, edit, drag: () => edit(SPIKED), undo, steps: () => store().undoStack.length };
};
const shapes = (source: VectorSource) => source.getFeatures().map((f) => (f.getGeometry() as Polygon).getCoordinates());

it('gives back the mask as it was before the point moved, with one undo', () => {
  const t = setup();
  t.drag();
  expect(t.steps()).toBe(1);
  expect(shapes(t.source)).toContainEqual(SPIKED);
  t.undo();
  expect(shapes(t.source)).toEqual([SQUARE, SQUARE]);
});

it('makes no undo step for a click that only adds a point on the edge', () => {
  const t = setup();
  t.edit(POINT_ADDED);
  expect(t.steps()).toBe(0);
  expect(t.mask.get('_cellpose_preview')).toBe(true);
  t.drag();
  t.edit([[...SPIKED[0].slice(0, 2), [20, 2.5], ...SPIKED[0].slice(2)]]);
  expect(t.steps()).toBe(1);
});

it.each([
  ['a corner moved so that the area stays the same', [[[0, 0], [10, 0], [13, 7], [0, 10], [0, 0]]]],
  ['a corner moved so that the outline stays as long', [[[0, 0], ON_ELLIPSE, [10, 10], [0, 10], [0, 0]]]],
  ['a new point pulled a little off the line', [[[0, 0], [4, -0.5], [10, 0], [10, 10], [0, 10], [0, 0]]]],
  ['a new point pulled along the line past its end', [[[0, 0], [14, 0], [10, 0], [10, 10], [0, 10], [0, 0]]]],
])('makes one undo step for %s', (_what, to) => {
  const t = setup();
  t.edit(to);
  expect(t.steps()).toBe(1);
  expect(t.mask.get('_cellpose_preview')).toBeUndefined();
  t.undo();
  expect(shapes(t.source)).toEqual([SQUARE, SQUARE]);
});

it('is what the Select tool uses', () => {
  const hook = readFileSync(join(__dirname, 'useDrawInteraction.ts'), 'utf8');
  expect(hook).toMatch(/const \{ modify, stop \} = editPoints\(vectorSource, selectedFeatures, saveUndo\);\s*extraCleanups\.push\(stop\);/);
  expect(hook).not.toMatch(/new Modify\(/);
});

it('selects nothing that is no longer on the canvas', () => {
  const t = setup();
  t.drag();
  t.undo();
  expect(t.selected.getLength()).toBe(0);
});

it('keeps the rest of the selection when one mask is removed', () => {
  const t = setup();
  t.selected.push(t.other);
  t.source.removeFeature(t.mask);
  expect(t.selected.getArray()).toEqual([t.other]);
});

it('makes the changed mask the user\'s, and no other', () => {
  const t = setup();
  t.drag();
  expect([t.mask.get('_cellpose_preview'), t.other.get('_cellpose_preview')]).toEqual([undefined, true]);
});

it('leaves the canvas alone once stopped', () => {
  const t = setup();
  t.editing.stop();
  t.source.removeFeature(t.mask);
  expect(t.selected.getLength()).toBe(1);
});
