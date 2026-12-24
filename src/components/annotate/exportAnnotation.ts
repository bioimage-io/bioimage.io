import { datasetColour } from '../../store/annotationStore';
import VectorSource from 'ol/source/Vector';
import GeoJSON from 'ol/format/GeoJSON';
import Feature from 'ol/Feature';
import { Geometry, Polygon as OlPolygon } from 'ol/geom';
import { trimExistingMasks } from './hooks/useDrawInteraction';
import UPNG from 'upng-js';

const geojsonFormat = new GeoJSON();

/** Export features as a GeoJSON FeatureCollection */
export function exportGeoJSON(vectorSource: VectorSource, imageHeight?: number): object {
  const features = vectorSource.getFeatures();
  
  if (imageHeight !== undefined) {
    const clonedFeatures = features.map(f => {
      const clone = f.clone();
      const geom = clone.getGeometry();
      if (geom) {
        geom.scale(1, -1, [0, 0]);
        geom.translate(0, imageHeight);
      }
      return clone;
    });
    return JSON.parse(geojsonFormat.writeFeatures(clonedFeatures));
  }
  
  return JSON.parse(geojsonFormat.writeFeatures(features));
}

/**
 * Import features from a GeoJSON FeatureCollection.
 *
 * `trimOverlaps` (default true) resolves each imported polygon against the
 * ones already on the canvas, exactly as the drawing tool does. That is right
 * for a user importing an outside file onto work in progress, and WRONG when
 * reloading an annotation this app saved: trimming is not identity-preserving,
 * so a round trip silently rewrites the user's masks. Measured on a 9-feature
 * saved file, re-importing it produced 10 features on the canvas, because
 * trimming split one mask whose edge touched another. Saving from that state
 * would then store the drifted version. Pass `{ trimOverlaps: false }` to
 * reproduce a stored annotation as-is.
 */
export function importGeoJSON(
  vectorSource: VectorSource,
  geojsonData: any,
  imageHeight: number,
  defaultLabel?: { id: string; color: string; defaultColor?: string },
  options?: { trimOverlaps?: boolean }
): void {
  const trimOverlaps = options?.trimOverlaps !== false;
  if (!geojsonData || geojsonData.type !== 'FeatureCollection' || !Array.isArray(geojsonData.features)) {
    throw new Error('Invalid format: file must be a GeoJSON FeatureCollection');
  }

  const features = geojsonFormat.readFeatures(geojsonData) as Feature<Geometry>[];
  
  if (features.length === 0) {
    throw new Error('GeoJSON file contains no features');
  }

  for (const feature of features) {
    // An id says which shape it was in its file. A canvas takes each id only
    // once and drops the next one without a word, after it has cut the masks
    // below it. So loading a file twice would leave nothing.
    feature.setId(undefined);
    const geom = feature.getGeometry();
    if (geom) {
      geom.scale(1, -1, [0, 0]);
      geom.translate(0, imageHeight);
    }
    
    // Strip all existing properties (like edge_color from the file) except the geometry
    const geomName = feature.getGeometryName();
    for (const key of feature.getKeys()) {
      if (key !== geomName) {
        feature.unset(key);
      }
    }

    // Force the active label's styling
    if (defaultLabel) {
      feature.setProperties({
        label: defaultLabel.id,
        edge_color: datasetColour(defaultLabel),
        face_color: datasetColour(defaultLabel),
        edge_width: 2,
      });
    }

    // Add them individually like the drawing tool
    vectorSource.addFeature(feature);

    // Trim existing masks so this new one overlays them correctly
    if (trimOverlaps && geom && geom.getType() === 'Polygon') {
      trimExistingMasks(geom as OlPolygon, vectorSource, feature, defaultLabel?.id);
    }
  }
}

/**
 * Render an instance segmentation PNG from polygon features.
 * Each mask gets a unique integer label (1, 2, 3, ...).
 * Later features overwrite earlier ones where they overlap.
 * Background = 0.
 * Returns a Blob of a 16-bit-depth PNG encoded as an 8-bit RGBA PNG
 * where R,G channels store the 16-bit label (R=high byte, G=low byte).
 */
export function renderInstanceSegmentationPNG(
  vectorSource: VectorSource,
  width: number,
  height: number,
): Blob {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;

  // Label buffer: uint16 per pixel
  const labelBuffer = new Uint16Array(width * height);

  const features = vectorSource.getFeatures();

  features.forEach((feature, index) => {
    const label = index + 1; // 1-based
    const geom = feature.getGeometry();
    if (!geom || geom.getType() !== 'Polygon') return;

    const polygon = geom as OlPolygon;
    const rings = polygon.getCoordinates();

    // Draw polygon to a temporary canvas to get a pixel mask
    const tempCanvas = document.createElement('canvas');
    tempCanvas.width = width;
    tempCanvas.height = height;
    const tempCtx = tempCanvas.getContext('2d')!;

    tempCtx.fillStyle = 'white';
    // OL uses bottom-left origin; canvas uses top-left. Flip Y.
    for (const ring of rings) {
      tempCtx.beginPath();
      for (let i = 0; i < ring.length; i++) {
        const x = ring[i][0];
        const y = height - ring[i][1]; // flip Y
        if (i === 0) tempCtx.moveTo(x, y);
        else tempCtx.lineTo(x, y);
      }
      tempCtx.closePath();
    }
    // Use evenodd to handle holes correctly
    tempCtx.fill('evenodd');

    const imageData = tempCtx.getImageData(0, 0, width, height);
    const pixels = imageData.data;

    // Write label to buffer where temp canvas is white
    for (let i = 0; i < width * height; i++) {
      // Check red channel (any non-zero means inside polygon)
      if (pixels[i * 4] > 0) {
        labelBuffer[i] = label;
      }
    }
  });

  // Encode labelBuffer into RGBA image:
  // R = high byte of label, G = low byte, B = 0, A = 255
  const outputData = ctx.createImageData(width, height);
  const out = outputData.data;
  for (let i = 0; i < width * height; i++) {
    const label = labelBuffer[i];
    out[i * 4] = (label >> 8) & 0xff;     // R = high byte
    out[i * 4 + 1] = label & 0xff;         // G = low byte
    out[i * 4 + 2] = 0;                    // B = 0
    out[i * 4 + 3] = 255;                  // A = opaque
  }

  // Use upng-js to encode the RGBA array into a 3-channel (RGB) PNG.
  // UPNG automatically drops the alpha channel since all pixels are opaque (A=255).
  const pngBuffer = UPNG.encode([outputData.data.buffer], width, height, 0);
  return new Blob([pngBuffer], { type: 'image/png' });
}

/** Trigger a file download in the browser */
export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    URL.revokeObjectURL(url);
    document.body.removeChild(a);
  }, 0);
}

/** Download a JSON object as a file */
export function downloadJSON(data: object, filename: string) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  downloadBlob(blob, filename);
}
