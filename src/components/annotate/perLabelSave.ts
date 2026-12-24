import VectorSource from 'ol/source/Vector';
import Feature from 'ol/Feature';
import { Geometry } from 'ol/geom';
import GeoJSON from 'ol/format/GeoJSON';

/**
 * Annotation is per IMAGE: one image is annotated for several labels in one
 * session, and every feature carries the label it was drawn for. A save writes
 * one (geojson, png) pair PER LABEL, because storage is per label.
 *
 * A label is written when, and only when, its masks on this image differ from
 * what was there when the image opened:
 * - it has masks now that differ from the restored ones (or nothing was
 *   restored for it), or
 * - it was restored with masks and now has none (the user removed them), or
 * - the user marked it "none in this image" (an explicit empty annotation,
 *   so an image that has none of a structure can still count as done).
 * An untouched label is NOT rewritten, so opening and saving an image does
 * not add a new save for every label it already had.
 */

const fmt = new GeoJSON();

/** The label a feature belongs to; a feature without one belongs to `fallback`. */
export function featureLabel(feature: Feature<Geometry>, fallback: string): string {
  const v = feature.get('label');
  return typeof v === 'string' && v ? v : fallback;
}

export function groupByLabel(features: Feature<Geometry>[], fallback: string): Map<string, Feature<Geometry>[]> {
  const out = new Map<string, Feature<Geometry>[]>();
  for (const f of features) {
    const l = featureLabel(f, fallback);
    const list = out.get(l);
    if (list) list.push(f);
    else out.set(l, [f]);
  }
  return out;
}

/**
 * A comparable fingerprint of one label's masks: their geometries, in a
 * stable order. Properties are left out on purpose (colours change with the
 * picker and are not part of the annotation).
 */
export function labelSnapshot(features: Feature<Geometry>[]): string {
  const geoms = features
    .map((f) => {
      const g = f.getGeometry();
      return g ? JSON.stringify(fmt.writeGeometryObject(g)) : '';
    })
    .filter(Boolean)
    .sort();
  return geoms.join('\n');
}

export interface SavePlanInput {
  /** Current masks of each label on this image. */
  current: Map<string, Feature<Geometry>[]>;
  /** Snapshot of each label restored when the image opened. */
  restored: Map<string, string>;
  /** Labels the user marked "none in this image". */
  markedEmpty: Set<string>;
}

/** Labels to write, each with the masks to write (possibly none). */
export function planPerLabelSave({ current, restored, markedEmpty }: SavePlanInput): Map<string, Feature<Geometry>[]> {
  const plan = new Map<string, Feature<Geometry>[]>();
  const labels = new Set<string>([
    ...Array.from(current.keys()),
    ...Array.from(restored.keys()),
    ...Array.from(markedEmpty),
  ]);
  for (const label of Array.from(labels)) {
    const features = current.get(label) ?? [];
    if (features.length > 0) {
      if (labelSnapshot(features) !== restored.get(label)) plan.set(label, features);
      continue;
    }
    // No masks now.
    const hadMasks = !!restored.get(label);
    if (markedEmpty.has(label) || hadMasks) plan.set(label, []);
  }
  return plan;
}

/**
 * The masks Clear All removes: only the active label's. Clearing every label
 * would also empty labels restored from earlier saves, and the next save would
 * then overwrite each of them with an empty annotation.
 */
export function masksToClear(features: Feature<Geometry>[], activeLabel: string): Feature<Geometry>[] {
  return features.filter((f) => featureLabel(f, activeLabel) === activeLabel);
}

/**
 * A throwaway source holding just these features, for the exporters. All of
 * them in the label's colour: a mask that was put back before the colours of
 * the dataset were known still holds a placeholder.
 */
export function sourceOf(features: Feature<Geometry>[], colour?: string): VectorSource {
  const vs = new VectorSource();
  vs.addFeatures(features.map((f) => {
    const copy = f.clone();
    if (colour) copy.setProperties({ edge_color: colour, face_color: colour });
    return copy;
  }));
  return vs;
}
