/**
 * The masks a full-image run puts on the canvas. The next run or refinement
 * for the same label replaces them. A mask the user has changed loses this mark
 * (see useDrawInteraction.ts), so it is theirs and stays.
 */

import Feature from 'ol/Feature';
import GeoJSON from 'ol/format/GeoJSON';
import { Polygon as OlPolygon } from 'ol/geom';
import VectorSource from 'ol/source/Vector';
import { datasetColour, UndoSnapshot, useAnnotationStore } from '../../store/annotationStore';
import { excludeAgainstMaskPolygons, inLabel, snapshotMaskPolygons } from './hooks/useDrawInteraction';

export const REPLACEABLE = '_cellpose_preview';

const format = new GeoJSON();

/** Everything on the canvas, in the form an undo step holds. */
export const canvasState = (vs: VectorSource): string => format.writeFeatures(vs.getFeatures());

/** What the last run or refinement left: the canvas, and the undo step to before it. */
export interface LastRun {
  state: string;
  step: UndoSnapshot | undefined;
}

const newestStep = () => {
  const { undoStack } = useAnnotationStore.getState();
  return undoStack[undoStack.length - 1];
};

/** To be called right after a run's masks went in. */
export const lastRun = (vs: VectorSource): LastRun => ({ state: canvasState(vs), step: newestStep() });

/**
 * Make the undo step for the masks about to go in. Moving a slider several
 * times in a row shares one, so a single undo goes back to before the run. That
 * holds only while the step is still there and nothing else has changed.
 * Otherwise one undo would take the user's own work with it.
 */
export function makeUndoStep(vs: VectorSource, last: LastRun | null, refining: boolean): void {
  const state = canvasState(vs);
  const step = newestStep();
  const shared = refining && last !== null && step !== undefined && step === last.step && state === last.state;
  if (!shared) useAnnotationStore.getState().pushUndo({ geojson: state });
}

/** Put a run's masks in for one label, in place of the ones the last run left. */
export function replaceAiMasks(
  vs: VectorSource,
  polygons: { coordinates: number[][][] }[],
  label: { id: string; color: string; defaultColor?: string } | null | undefined,
): number {
  // By their mark, not by identity: an undo puts copies on the canvas.
  vs.getFeatures()
    .filter((f) => f.get(REPLACEABLE) && f.get('label') === label?.id)
    .forEach((f) => vs.removeFeature(f));

  // No pixel may belong to two masks of one label.
  const existing = snapshotMaskPolygons(vs.getFeatures().filter((f) => inLabel(f, label?.id)));
  let added = 0;
  for (const { coordinates } of polygons) {
    for (const geometry of excludeAgainstMaskPolygons(new OlPolygon(coordinates), existing)) {
      const feature = new Feature({ geometry });
      // Stamped with the label being annotated, like a drawn mask, so Save
      // files it under that label (masks are saved per label).
      feature.setProperties({
        label: label?.id,
        edge_color: label ? datasetColour(label) : '#0084ff',
        face_color: label ? datasetColour(label) : '#0084ff',
        edge_width: 2,
        [REPLACEABLE]: true,
      });
      vs.addFeature(feature);
      added += 1;
    }
  }
  return added;
}
