import type VectorSource from 'ol/source/Vector';
import { importGeoJSON } from './exportAnnotation';
import { maskToGeoJSON } from '../../utils/maskImport';

const isJson = (file: File) => /\.(geo)?json$/i.test(file.name) || /json/i.test(file.type);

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
    label?: { id: string; color: string };
    /** Called once the file is known to be good, before the canvas changes. */
    beforeChange: () => void;
  },
): Promise<string> {
  const { source, width, height, label, beforeChange } = opts;
  if (isJson(file)) {
    const data = JSON.parse(await file.text());
    beforeChange();
    importGeoJSON(source, data, height, label);
    return 'GeoJSON loaded successfully';
  }
  if (!width || !height) throw new Error('Wait until the image has loaded.');
  const mask = await maskToGeoJSON(await file.arrayBuffer(), width, height);
  beforeChange();
  // A mask's own objects never overlap, and trimming them against each other
  // would move their edges. Only work already on the canvas needs it.
  const hasWork = source.getFeatures().some((f) => f.get('label') === label?.id);
  importGeoJSON(source, mask.geojson, height, label, { trimOverlaps: hasWork });
  const loaded = `Loaded ${mask.objects} ${mask.objects === 1 ? 'object' : 'objects'} from the mask.`;
  return mask.specks > 0
    ? `${loaded} Left out ${mask.specks} stray ${mask.specks === 1 ? 'mark' : 'marks'} of a few pixels.`
    : loaded;
}
