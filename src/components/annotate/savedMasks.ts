/**
 * Stored masks that are not on the canvas yet: how they get there without
 * touching what the user drew meanwhile, and how Save notices the ones that
 * never got there.
 */

import Feature from 'ol/Feature';
import GeoJSON from 'ol/format/GeoJSON';
import { Geometry, Polygon as OlPolygon } from 'ol/geom';
import VectorSource from 'ol/source/Vector';
import { useAnnotationStore } from '../../store/annotationStore';
import { isPermissionRefusal } from '../colab/brokerApi';
import { excludeAgainstMaskPolygons, inLabel, snapshotMaskPolygons } from './hooks/useDrawInteraction';

const format = new GeoJSON();

/**
 * A mask of which less than this share is left is the same object as the
 * one it lay on, so nothing of it stays. A smaller piece of a mask that
 * does stay is a sliver.
 */
const SAME_OBJECT = 0.5;
const SLIVER = 0.05;

/**
 * What is left of a mask next to others: null when it touches none of them. A
 * shape that cannot be worked out, such as a broken one from an imported file,
 * counts as touching none, so that it cannot keep the stored masks away.
 */
function roomFor(mask: OlPolygon, others: VectorSource): OlPolygon[] | null {
  try {
    return cutBy(mask, others);
  } catch (err) {
    console.warn('[AnnotatePage] Could not compare a mask with the stored ones:', err);
    return null;
  }
}

function cutBy(mask: OlPolygon, others: VectorSource): OlPolygon[] | null {
  const near = snapshotMaskPolygons(others.getFeaturesInExtent(mask.getExtent()));
  if (near.length === 0) return null;
  const area = mask.getArea();
  const pieces = excludeAgainstMaskPolygons(mask, near);
  const left = pieces.reduce((sum, piece) => sum + piece.getArea(), 0);
  // They were near, not on each other.
  if (area - left < 1e-6 * area) return null;
  return left < SAME_OBJECT * area ? [] : pieces.filter((piece) => piece.getArea() >= SLIVER * area);
}

export interface StoredLabel {
  labelId: string;
  masks: VectorSource;
}

/**
 * Bring stored masks back to a canvas that has been worked on without them.
 * They come back exactly as they are stored, and a mask added meanwhile, by
 * hand or by a model, gives way where it overlaps them, since no pixel may
 * belong to two masks of one label.
 *
 * The same happens in every undo step. An undo to a step without the stored
 * masks would look like the user had removed them, and the next save would
 * store that.
 *
 * What was added exists nowhere but here. So when any of it had to give way,
 * one undo brings it back whole, and the stored masks give way instead.
 *
 * Returns how many of the masks on the canvas had to give way.
 */
export function addStoredMasks(vs: VectorSource, stored: StoredLabel[]): number {
  const before = vs.getFeatures().map((f) => f.clone());

  // The undo steps hold the same masks over and over.
  const known = stored.map(() => new Map<string, OlPolygon[] | null>());
  const bringBack = (canvas: VectorSource): number => {
    let gaveWay = 0;
    stored.forEach(({ labelId, masks }, i) => {
      canvas.getFeatures().filter((f) => inLabel(f, labelId)).forEach((mask) => {
        const geometry = mask.getGeometry();
        if (!(geometry instanceof OlPolygon)) return;
        const key = JSON.stringify(geometry.getCoordinates());
        if (!known[i].has(key)) known[i].set(key, roomFor(geometry, masks));
        const pieces = known[i].get(key);
        if (!pieces) return;
        gaveWay += 1;
        canvas.removeFeature(mask);
        canvas.addFeatures(cutTo(mask, pieces));
      });
      canvas.addFeatures(masks.getFeatures().map((f) => f.clone()));
    });
    return gaveWay;
  };

  const gaveWay = bringBack(vs);
  const store = useAnnotationStore.getState();
  if (store.undoStack.length > 0) {
    useAnnotationStore.setState({
      undoStack: store.undoStack.map((step) => {
        const canvas = new VectorSource();
        canvas.addFeatures(format.readFeatures(step.geojson) as Feature<Geometry>[]);
        bringBack(canvas);
        return { ...step, geojson: format.writeFeatures(canvas.getFeatures()) };
      }),
    });
  }
  if (gaveWay > 0) {
    const asAdded = [...before];
    stored.forEach(({ labelId, masks }) => {
      const added = new VectorSource();
      added.addFeatures(before.filter((f) => inLabel(f, labelId)));
      masks.getFeatures().forEach((mask) => {
        const geometry = mask.getGeometry();
        const pieces = geometry instanceof OlPolygon ? roomFor(geometry, added) : null;
        asAdded.push(...(pieces ? cutTo(mask, pieces) : [mask]));
      });
    });
    store.pushUndo({ geojson: format.writeFeatures(asAdded) });
  }
  return gaveWay;
}

function cutTo(mask: Feature<Geometry>, pieces: OlPolygon[]): Feature<Geometry>[] {
  return pieces.map((piece) => {
    const feature = mask.clone();
    feature.setGeometry(piece.clone());
    return feature;
  });
}

export interface HiddenSaves {
  /** Labels with a stored annotation the page does not show. */
  stored: string[];
  /** Labels for which the page could not find out. */
  unknown: string[];
}

/**
 * Which of the labels about to be written would replace something the user
 * cannot see. `read` holds every label whose stored annotation was read, so
 * the rest failed, is still loading, or was found after the image opened.
 */
export async function findHiddenSaves(
  toWrite: string[],
  read: { has: (label: string) => boolean },
  lookUp: (label: string) => Promise<{ exists?: boolean } | null>,
): Promise<HiddenSaves> {
  const hidden: HiddenSaves = { stored: [], unknown: [] };
  await Promise.all(toWrite.filter((label) => !read.has(label)).map(async (label) => {
    try {
      if ((await lookUp(label))?.exists) hidden.stored.push(label);
    } catch (err) {
      // Someone who may not annotate here has nothing stored. The save itself
      // gives the answer to them.
      if (!isPermissionRefusal(String((err as Error)?.message ?? err))) hidden.unknown.push(label);
    }
  }));
  return hidden;
}

/** What Save asks first, or null when it replaces nothing unseen. */
export function replaceQuestion(hidden: HiddenSaves, nameOf: (label: string) => string): string | null {
  const names = (labels: string[]) => labels.map(nameOf).join(', ');
  const parts: string[] = [];
  if (hidden.stored.length > 0) {
    parts.push(`Your saved masks for ${names(hidden.stored)} on this image are not shown here. If you save now, what you see on the image replaces them.`);
  }
  if (hidden.unknown.length > 0) {
    parts.push(`The page could not check whether you have saved masks for ${names(hidden.unknown)} on this image. If you do, saving now replaces them.`);
  }
  return parts.length > 0 ? parts.join(' ') : null;
}
