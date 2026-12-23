import type Collection from 'ol/Collection';
import type Feature from 'ol/Feature';
import { Polygon } from 'ol/geom';
import Modify from 'ol/interaction/Modify';
import { unByKey } from 'ol/Observable';
import type VectorSource from 'ol/source/Vector';
import { useAnnotationStore } from '../../../store/annotationStore';

const newestStep = () => useAnnotationStore.getState().undoStack.slice(-1)[0];

type Rings = number[][][];
const outlinesOf = (features: Collection<Feature>): (Rings | null)[] => features.getArray().map((f) => {
  const geometry = f.getGeometry();
  return geometry instanceof Polygon ? geometry.getCoordinates() : null;
});
const lengthOf = (ring: number[][]) => ring.slice(1)
  .reduce((sum, [x, y], i) => sum + Math.hypot(x - ring[i][0], y - ring[i][1]), 0);

/**
 * Whether two outlines look the same: every point is still there, and any new
 * one lies on the line. The area would not do, since a point can move a long
 * way without changing it.
 */
function looksTheSame(before: Rings | null, after: Rings | null): boolean {
  if (!before || !after || before.length !== after.length) return false;
  return before.every((ring, i) => {
    const points = new Set(after[i].map(String));
    return ring.every((point) => points.has(String(point)))
      && Math.abs(lengthOf(ring) - lengthOf(after[i])) < 1e-6;
  });
}

/**
 * Moving, adding and removing the edge points of the selected masks.
 * `saveUndo` runs before the first change, so one undo takes back this edit
 * and not the action before it.
 */
export function editPoints(
  source: VectorSource,
  selected: Collection<Feature>,
  saveUndo: () => void,
): { modify: Modify; stop: () => void } {
  const modify = new Modify({ features: selected });
  let step: ReturnType<typeof newestStep> | undefined;
  let before: (Rings | null)[] = [];
  modify.on('modifystart', (e) => {
    saveUndo();
    step = newestStep();
    before = outlinesOf(e.features);
  });
  modify.on('modifyend', (e) => {
    // A click near the edge, as when selecting masks to merge, only adds a
    // point on the line. That is no change to see, so none to undo.
    if (outlinesOf(e.features).every((outline, i) => looksTheSame(before[i], outline))) {
      if (step && newestStep() === step) useAnnotationStore.getState().popUndo();
      return;
    }
    // Changed by hand, so no longer an AI mask the next run may replace.
    e.features.forEach((f) => f.unset('_cellpose_preview'));
  });
  // An undo puts copies on the canvas. The masks they replace must leave the
  // selection, or their points could still be dragged with nothing visible.
  const key = source.on('removefeature', (e) => {
    if (e.feature) selected.remove(e.feature as Feature);
  });
  return { modify, stop: () => unByKey(key) };
}
