import VectorSource from 'ol/source/Vector';
import { importGeoJSON } from './exportAnnotation';
import { maskToGeoJSON } from '../../utils/maskImport';

const isJson = (file: File) => /\.(geo)?json$/i.test(file.name) || /json/i.test(file.type);

/**
 * The file without its empty shapes. GeoJSON allows a shape with no geometry,
 * but there is nothing to draw, and on the canvas it would break the next
 * action that compares masks.
 */
function withoutEmptyShapes(data: any): any {
  if (!Array.isArray(data?.features)) return data;
  const drawn = data.features.filter((f: any) => {
    const { geometry } = f ?? {};
    return !!geometry && !(Array.isArray(geometry.coordinates) && geometry.coordinates.length === 0);
  });
  if (data.features.length > 0 && drawn.length === 0) throw new Error('The file has no shapes to draw.');
  return { ...data, features: drawn };
}

/** The sentence for the first outline in the file that is no outline, or null. */
function brokenOutline(data: any): string | null {
  const features: any[] = Array.isArray(data?.features) ? data.features : [];
  for (let i = 0; i < features.length; i += 1) {
    const { type, coordinates } = features[i]?.geometry ?? {};
    const polygons = type === 'Polygon' ? [coordinates] : type === 'MultiPolygon' ? coordinates : [];
    for (const ring of (polygons ?? []).flat()) {
      const what = `Shape ${i + 1} of ${features.length} in the file is broken:`;
      if (!Array.isArray(ring) || ring.length < 4) return `${what} its outline has too few points.`;
      if (String(ring[0]) !== String(ring[ring.length - 1])) return `${what} its outline is not closed.`;
    }
  }
  return null;
}

/**
 * Import onto a copy first. An import can fail half way, with some shapes
 * already added and masks they lay on already cut. The canvas changes only
 * when all of it has worked.
 */
function importAtOnce(source: VectorSource, beforeChange: () => void, run: (copy: VectorSource) => void) {
  const before = source.getFeatures();
  const copy = new VectorSource();
  copy.addFeatures(before);
  try {
    run(copy);
    const after = copy.getFeatures();
    beforeChange();
    before.filter((f) => !after.includes(f)).forEach((f) => source.removeFeature(f));
    source.addFeatures(after.filter((f) => !before.includes(f)));
  } finally {
    // The masks are shared with the copy, which must stop listening to them.
    copy.clear();
  }
}

/**
 * Load a GeoJSON or mask image file onto the canvas as the active label's
 * masks, and return the sentence to show. Throws one that says why when the
 * file cannot be used, and has changed nothing then.
 */
export async function importAnnotationFile(
  file: File,
  opts: {
    source: VectorSource;
    width: number;
    height: number;
    label?: { id: string; color: string; defaultColor?: string };
    /** Called once the file is known to be good, before the canvas changes. */
    beforeChange: () => void;
  },
): Promise<string> {
  const { source, width, height, label, beforeChange } = opts;
  if (isJson(file)) {
    const data = JSON.parse(await file.text());
    const broken = brokenOutline(data);
    if (broken) throw new Error(broken);
    const shapes = withoutEmptyShapes(data);
    importAtOnce(source, beforeChange, (copy) => importGeoJSON(copy, shapes, height, label));
    return 'GeoJSON loaded successfully';
  }
  if (!width || !height) throw new Error('Wait until the image has loaded.');
  const mask = await maskToGeoJSON(await file.arrayBuffer(), width, height);
  // A mask's own objects never overlap, and trimming them against each other
  // would move their edges. Only work already on the canvas needs it.
  const hasWork = source.getFeatures().some((f) => f.get('label') === label?.id);
  importAtOnce(source, beforeChange, (copy) => importGeoJSON(copy, mask.geojson, height, label, { trimOverlaps: hasWork }));
  const loaded = `Loaded ${mask.objects} ${mask.objects === 1 ? 'object' : 'objects'} from the mask.`;
  return mask.specks > 0
    ? `${loaded} Left out ${mask.specks} stray ${mask.specks === 1 ? 'mark' : 'marks'} of a few pixels.`
    : loaded;
}
