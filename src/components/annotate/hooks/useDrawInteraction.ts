import { useCallback, useEffect, useRef, MutableRefObject } from 'react';
import { editPoints } from './pointEditing';
import Map from 'ol/Map';
import MapBrowserEvent from 'ol/MapBrowserEvent';
import VectorSource from 'ol/source/Vector';
import VectorLayer from 'ol/layer/Vector';
import Draw, { createBox } from 'ol/interaction/Draw';
import Modify from 'ol/interaction/Modify';
import DragPan from 'ol/interaction/DragPan';
import DragBox from 'ol/interaction/DragBox';
import { Style, Fill, Stroke, Circle as CircleStyle } from 'ol/style';
import { createEditingStyle } from 'ol/style/Style';
import type { FeatureLike } from 'ol/Feature';
import { getUid } from 'ol/util';
import Feature from 'ol/Feature';
import Collection from 'ol/Collection';
import GeoJSON from 'ol/format/GeoJSON';
import { Geometry, Polygon as OlPolygon, LineString as OlLineString, Circle as OlCircle } from 'ol/geom';
import * as turf from '@turf/turf';
import { datasetColour, useAnnotationStore, AnnotationTool, BRUSH_RADIUS_STEP } from '../../../store/annotationStore';
import { strokeGate, trackDraw } from '../strokeGate';

const HIGHLIGHT_STYLE = new Style({
  fill: new Fill({ color: 'rgba(255, 255, 0, 0.3)' }),
  stroke: new Stroke({ color: '#ffff00', width: 3 }),
});

// Round 33e: replicates OpenLayers' own default Draw sketch style exactly
// (the lasso freehand Draw has no `style` option, so it renders this same
// fill/stroke via ol's internal createEditingStyle()). Used for the brush's
// live-drawn union polygon so brush and lasso strokes are visually
// identical, not just similarly colored.
const BRUSH_STYLE = new Style({
  fill: new Fill({ color: 'rgba(255, 255, 255, 0.4)' }),
  stroke: new Stroke({ color: '#3399cc', width: 1.25 }),
});

// Same palette as BRUSH_STYLE, but with a heavier stroke so the brush-radius
// cursor circle stays readable against busy image content while the stroke
// it paints still matches the lasso exactly.
const BRUSH_CURSOR_STYLE = new Style({
  fill: new Fill({ color: 'rgba(255, 255, 255, 0.4)' }),
  stroke: new Stroke({ color: '#3399cc', width: 2 }),
});

const ERASER_STYLE = new Style({
  fill: new Fill({ color: 'rgba(255, 0, 0, 0.2)' }),
  stroke: new Stroke({ color: '#ff0000', width: 2, lineDash: [6, 4] }),
});

const EXPANDER_STYLE = new Style({
  fill: new Fill({ color: 'rgba(0, 200, 0, 0.2)' }),
  stroke: new Stroke({ color: '#00c800', width: 2, lineDash: [6, 4] }),
});

// The lasso cursor dot while the next stroke would expand the mask under it:
// OpenLayers' own editing dot (radius 6, white rim), recoloured to the
// expander green so it reads as the same action as EXPANDER_STYLE.
const EXPAND_POINT_STYLE = new Style({
  image: new CircleStyle({
    radius: 6,
    fill: new Fill({ color: '#00c800' }),
    stroke: new Stroke({ color: '#ffffff', width: 1.5 }),
  }),
  zIndex: Infinity,
});

const DEFAULT_SKETCH_STYLES: Record<string, Style[]> = createEditingStyle();

/**
 * Sketch style for the Draw Mask lasso: OpenLayers' default (blue) sketch for
 * a stroke that draws a new mask, the expander's green for one that expands
 * the mask it started in. Point is the cursor dot shown while hovering.
 */
function lassoSketchStyle(feature: FeatureLike, expand: boolean): Style | Style[] | undefined {
  const type = feature.getGeometry()?.getType();
  if (!type) return undefined;
  if (expand) return type === 'Point' ? EXPAND_POINT_STYLE : EXPANDER_STYLE;
  return DEFAULT_SKETCH_STYLES[type];
}

const CUTTER_STYLE = new Style({
  stroke: new Stroke({ color: '#ff9800', width: 2, lineDash: [8, 4] }),
});

const SAMBOX_STYLE = new Style({
  fill: new Fill({ color: 'rgba(0, 132, 255, 0.12)' }),
  stroke: new Stroke({ color: '#0084ff', width: 2, lineDash: [6, 4] }),
});

const geojsonFormat = new GeoJSON();

/**
 * Masks of several labels share the canvas (annotation is per image), and
 * masks of DIFFERENT labels may overlap. Every edit therefore acts on one
 * label's masks only. `labelId` null or undefined means every mask, which is
 * what a canvas holding a single label always did. A mask without a label
 * property counts as the given label.
 */
export function inLabel(feature: Feature<Geometry>, labelId?: string | null): boolean {
  if (!labelId) return true;
  const own = feature.get('label');
  return !own || own === labelId;
}

/**
 * Create a thin polygon buffer around a line in pixel coordinates.
 * This replaces turf.buffer which interprets coordinates as geographic degrees.
 */
function pixelBufferLine(
  lineCoords: number[][],
  bufferDistance: number,
): number[][] {
  const left: number[][] = [];
  const right: number[][] = [];

  for (let i = 0; i < lineCoords.length - 1; i++) {
    const [x1, y1] = lineCoords[i];
    const [x2, y2] = lineCoords[i + 1];
    const dx = x2 - x1;
    const dy = y2 - y1;
    const len = Math.sqrt(dx * dx + dy * dy);
    if (len === 0) continue;
    // Perpendicular normal
    const nx = (-dy / len) * bufferDistance;
    const ny = (dx / len) * bufferDistance;

    left.push([x1 + nx, y1 + ny]);
    left.push([x2 + nx, y2 + ny]);
    right.push([x1 - nx, y1 - ny]);
    right.push([x2 - nx, y2 - ny]);
  }

  right.reverse();
  const coords = [...left, ...right];
  if (coords.length > 0) coords.push(coords[0]); // close ring
  return coords;
}

function polygonCutWithBuffer(
  polygon: turf.Feature<turf.Polygon | turf.MultiPolygon>,
  line: turf.Feature<turf.LineString>,
  properties?: Record<string, any>,
): turf.Feature<turf.Polygon>[] | null {
  properties = properties || {};

  const polygonGeom = turf.getType(polygon);
  if ((polygonGeom !== 'Polygon' && polygonGeom !== 'MultiPolygon') || turf.getType(line) !== 'LineString') {
    return null;
  }

  const intersectPoints = turf.lineIntersect(polygon, line);
  if (intersectPoints.features.length < 2) return null;

  // Build a thin pixel-space buffer polygon around the cut line
  const lineCoords = turf.getCoords(line) as number[][];
  const bufferCoords = pixelBufferLine(lineCoords, 0.5);
  if (bufferCoords.length < 4) return null;

  const buffered = turf.polygon([bufferCoords]);

  const diff = turf.difference(turf.featureCollection([
    polygon as turf.Feature<turf.Polygon>,
    buffered,
  ]));
  if (!diff) return null;

  const results: turf.Feature<turf.Polygon>[] = [];
  if (diff.geometry.type === 'Polygon') {
    results.push(turf.polygon(diff.geometry.coordinates, properties));
  } else if (diff.geometry.type === 'MultiPolygon') {
    for (const coords of diff.geometry.coordinates) {
      results.push(turf.polygon(coords, properties));
    }
  }

  return results.length > 1 ? results : null;
}

function olFeatureToTurf(feature: Feature<Geometry>): turf.Feature<turf.Polygon> | null {
  const geojson = geojsonFormat.writeFeatureObject(feature);
  if (geojson.geometry.type !== 'Polygon') return null;
  return geojson as turf.Feature<turf.Polygon>;
}

function turfFeatureToOl(turfFeature: turf.Feature<turf.Polygon>, properties: Record<string, any>): Feature<OlPolygon> {
  // Every edit but moving a corner point builds its masks here. An edited AI mask is the user's from then
  // on, so the next run must not replace it (see aiMasks.ts).
  const { _cellpose_preview: _replaceable, ...own } = properties;
  const geojson = { ...turfFeature, properties: own };
  return geojsonFormat.readFeature(geojson) as Feature<OlPolygon>;
}

/**
 * Clip a turf polygon to the image extent [0, 0, imageWidth, imageHeight].
 */
function clipToImageBounds(
  turfPoly: turf.Feature<turf.Polygon>,
  imageWidth: number,
  imageHeight: number,
): turf.Feature<turf.Polygon> | null {
  const bounds = turf.polygon([[
    [0, 0], [imageWidth, 0], [imageWidth, imageHeight], [0, imageHeight], [0, 0],
  ]]);
  const clipped = turf.intersect(turf.featureCollection([turfPoly, bounds]));
  if (!clipped) return null;
  if (clipped.geometry.type === 'Polygon') {
    return clipped as turf.Feature<turf.Polygon>;
  }
  // If MultiPolygon, take the largest piece
  if (clipped.geometry.type === 'MultiPolygon') {
    let maxArea = 0;
    let best: number[][] | null = null;
    for (const coords of clipped.geometry.coordinates) {
      const p = turf.polygon(coords);
      const a = turf.area(p);
      if (a > maxArea) { maxArea = a; best = coords; }
    }
    if (best) return turf.polygon(best);
  }
  return null;
}

/** True when a keydown's target is a text-entry element, so global keyboard
 *  shortcuts (zoom, brush radius) don't fire while the user is typing. */
function isTypingTarget(e: KeyboardEvent): boolean {
  const target = e.target as HTMLElement | null;
  if (!target) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

/**
 * Build a circular polygon in pixel space (the same coordinate system as the
 * rest of this file's turf helpers). Manual ring generation, not
 * turf.circle, since turf.circle assumes geographic-degree units.
 */
function createPixelCircle(cx: number, cy: number, radius: number, segments = 32): turf.Feature<turf.Polygon> {
  const coords: number[][] = [];
  for (let i = 0; i < segments; i++) {
    const theta = (i / segments) * 2 * Math.PI;
    coords.push([cx + radius * Math.cos(theta), cy + radius * Math.sin(theta)]);
  }
  // Close the ring with an exact copy of the first point. Recomputing the
  // last point via trigonometry (theta = 2*PI) is not guaranteed to be
  // bit-identical to the first (e.g. Math.sin(2*PI) is ~-2.4e-16, not 0),
  // and turf.polygon requires an exactly closed ring.
  coords.push([...coords[0]]);
  return turf.polygon([coords]);
}

/** Reduce a Polygon/MultiPolygon down to its largest single ring. */
function largestPolygon(geometry: turf.Polygon | turf.MultiPolygon): turf.Feature<turf.Polygon> | null {
  if (geometry.type === 'Polygon') return turf.polygon(geometry.coordinates);
  let maxArea = 0;
  let best: number[][][] | null = null;
  for (const coords of geometry.coordinates) {
    const p = turf.polygon(coords);
    const a = turf.area(p);
    if (a > maxArea) { maxArea = a; best = coords; }
  }
  return best ? turf.polygon(best) : null;
}

/**
 * The mask a Draw Mask stroke starting at `coord` should expand, or null when
 * the stroke should draw a new mask.
 *
 * - "Inside" is the rendered polygon: a point in a hole is outside the mask
 *   (OpenLayers' polygon hit test honours interior rings).
 * - Every mask counts, whatever its label. The expanded mask keeps its own
 *   label.
 * - Masks are kept disjoint (trimExistingMasks), so normally at most one hit.
 *   If saved data overlaps anyway, the topmost wins: the layer has no custom
 *   renderOrder, so OpenLayers draws features in creation (uid) order.
 */
export function findMaskAtCoordinate(
  vectorSource: VectorSource,
  coord: number[],
  exclude?: Feature<Geometry> | null,
  labelId?: string | null,
): Feature<Geometry> | null {
  let best: Feature<Geometry> | null = null;
  let bestUid = -1;
  for (const f of vectorSource.getFeaturesAtCoordinate(coord)) {
    if (f === exclude || f.getGeometry()?.getType() !== 'Polygon' || !inLabel(f, labelId)) continue;
    const uid = Number(getUid(f));
    if (uid > bestUid) { best = f; bestUid = uid; }
  }
  return best;
}

type MapPointerEvents = {
  on: (type: string, listener: (e: MapBrowserEvent) => void) => void;
  un: (type: string, listener: (e: MapBrowserEvent) => void) => void;
};

/**
 * Wire up circular brush painting on the map: a cursor circle that follows
 * the pointer at the current brush radius, and dabs fired on drag
 * (pointerdown starts a stroke, pointermove while held keeps dabbing,
 * pointerup ends it). DragPan is temporarily disabled so a brush stroke
 * doesn't pan the map. Returns a cleanup function undoing all of it.
 */
function setupBrushPainting(
  map: Map,
  radiusRef: MutableRefObject<number>,
  cursorStyle: Style | ((coord: number[], altKey: boolean) => Style),
  onStrokeStart: (coord: number[], altKey: boolean) => void,
  onDab: (coord: number[]) => void,
  onStrokeEnd?: () => void,
): {
  cleanup: () => void;
  setCursorRadius: (radius: number) => void;
  /** Re-resolve a function cursorStyle at the last pointer position, e.g.
   *  when a modifier key changes without the pointer moving. */
  refreshCursorStyle: (altKey: boolean) => void;
} {
  const dragPan = map.getInteractions().getArray().find((i) => i instanceof DragPan) as DragPan | undefined;
  dragPan?.setActive(false);

  const cursorSource = new VectorSource();
  const cursorFeature = new Feature(new OlCircle([0, 0], radiusRef.current));
  let lastCoord: number[] | null = null;
  const applyCursorStyle = (altKey: boolean) => {
    if (typeof cursorStyle !== 'function') return;
    if (lastCoord) cursorFeature.setStyle(cursorStyle(lastCoord, altKey));
  };
  if (typeof cursorStyle === 'function') {
    // Hidden until the first pointer event gives the style a position.
    cursorFeature.setStyle(new Style({}));
  } else {
    cursorFeature.setStyle(cursorStyle);
  }
  cursorSource.addFeature(cursorFeature);
  const cursorLayer = new VectorLayer({ source: cursorSource });
  map.addLayer(cursorLayer);

  let painting = false;

  const updateCursor = (coord: number[], altKey: boolean) => {
    lastCoord = coord;
    const geom = cursorFeature.getGeometry() as OlCircle;
    geom.setCenter(coord);
    geom.setRadius(radiusRef.current);
    applyCursorStyle(altKey);
  };
  const altOf = (e: MapBrowserEvent<UIEvent>) => !!(e.originalEvent as MouseEvent).altKey;

  const rawMap = map as unknown as MapPointerEvents;

  const onDown = (e: MapBrowserEvent<UIEvent>) => {
    painting = true;
    strokeGate.begin();
    onStrokeStart(e.coordinate, altOf(e));
    onDab(e.coordinate);
    updateCursor(e.coordinate, altOf(e));
  };
  const onMove = (e: MapBrowserEvent<UIEvent>) => {
    updateCursor(e.coordinate, altOf(e));
    if (painting) onDab(e.coordinate);
  };
  const onUp = () => {
    if (!painting) return;
    painting = false;
    strokeGate.end();
    onStrokeEnd?.();
  };

  rawMap.on('pointerdown', onDown);
  map.on('pointermove', onMove);
  window.addEventListener('pointerup', onUp);

  return {
    cleanup: () => {
      rawMap.un('pointerdown', onDown);
      strokeGate.end();
      map.un('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      map.removeLayer(cursorLayer);
      dragPan?.setActive(true);
    },
    // Lets a brushRadius-keyed effect resize the cursor immediately (e.g.
    // via keyboard/buttons) instead of waiting for the next pointer move.
    setCursorRadius: (radius: number) => {
      (cursorFeature.getGeometry() as OlCircle).setRadius(radius);
    },
    refreshCursorStyle: applyCursorStyle,
  };
}

function saveSnapshot(vectorSource: VectorSource): string {
  const features = vectorSource.getFeatures();
  return geojsonFormat.writeFeatures(features);
}

function restoreSnapshot(vectorSource: VectorSource, geojson: string) {
  vectorSource.clear();
  const features = geojsonFormat.readFeatures(geojson);
  vectorSource.addFeatures(features);
}

function applyCutLine(lineGeom: OlLineString, vectorSource: VectorSource, labelId?: string | null) {
  const lineGeoJSON = geojsonFormat.writeGeometryObject(lineGeom);
  const turfLine = turf.lineString((lineGeoJSON as any).coordinates);

  const featuresToRemove: Feature<Geometry>[] = [];
  const featuresToAdd: Feature<Geometry>[] = [];

  vectorSource.getFeatures().forEach((existingFeature) => {
    if (!inLabel(existingFeature, labelId)) return;
    const turfPoly = olFeatureToTurf(existingFeature);
    if (!turfPoly) return;

    try {
      const cutPieces = polygonCutWithBuffer(turfPoly, turfLine, existingFeature.getProperties());
      if (cutPieces && cutPieces.length > 1) {
        featuresToRemove.push(existingFeature);
        cutPieces.forEach((cutPoly) => {
          const props = existingFeature.getProperties();
          delete props.geometry;
          featuresToAdd.push(turfFeatureToOl(cutPoly, props));
        });
      }
    } catch (err) {
      console.warn('Polygon cut failed for a feature:', err);
    }
  });

  featuresToRemove.forEach((f) => vectorSource.removeFeature(f));
  featuresToAdd.forEach((f) => vectorSource.addFeature(f));
}

function applyEraser(eraserGeom: OlPolygon, vectorSource: VectorSource, labelId?: string | null) {
  const eraserGeoJSON = geojsonFormat.writeGeometryObject(eraserGeom);
  const turfEraser = turf.polygon((eraserGeoJSON as any).coordinates);

  const featuresToRemove: Feature<Geometry>[] = [];
  const featuresToAdd: Feature<Geometry>[] = [];

  vectorSource.getFeatures().forEach((existingFeature) => {
    if (!inLabel(existingFeature, labelId)) return;
    const turfPoly = olFeatureToTurf(existingFeature);
    if (!turfPoly) return;

    try {
      if (!turf.booleanIntersects(turfPoly, turfEraser)) return;

      const diff = turf.difference(turf.featureCollection([turfPoly, turfEraser]));
      if (diff) {
        featuresToRemove.push(existingFeature);
        const props = existingFeature.getProperties();
        delete props.geometry;

        if (diff.geometry.type === 'Polygon') {
          featuresToAdd.push(turfFeatureToOl(diff as turf.Feature<turf.Polygon>, props));
        } else if (diff.geometry.type === 'MultiPolygon') {
          diff.geometry.coordinates.forEach((coords) => {
            const poly = turf.polygon(coords);
            featuresToAdd.push(turfFeatureToOl(poly, props));
          });
        }
      } else {
        featuresToRemove.push(existingFeature);
      }
    } catch (err) {
      console.warn('Eraser failed for a feature:', err);
    }
  });

  featuresToRemove.forEach((f) => vectorSource.removeFeature(f));
  featuresToAdd.forEach((f) => vectorSource.addFeature(f));
}

/**
 * Union a drawn area into an existing mask. With `targetFeature` (a Draw Mask
 * stroke that started inside that mask) only that mask grows. Without one,
 * or if it has since left the source, the topmost mask the area touches
 * grows, as the Expand Mask tool always did.
 */
function applyExpander(
  expanderGeom: OlPolygon,
  vectorSource: VectorSource,
  imageWidth: number,
  imageHeight: number,
  targetFeature?: Feature<Geometry> | null,
  labelId?: string | null,
) {
  const expanderGeoJSON = geojsonFormat.writeGeometryObject(expanderGeom);
  let turfExpander = turf.polygon((expanderGeoJSON as any).coordinates);

  // Clamp the brush stroke to the image extent so it can never expand a mask
  // past the image boundary.
  if (imageWidth > 0 && imageHeight > 0) {
    const clipped = clipToImageBounds(turfExpander, imageWidth, imageHeight);
    if (!clipped) return;
    turfExpander = clipped;
  }

  // Find all features that intersect the drawn area
  const intersecting: { feature: Feature<Geometry>; turfPoly: turf.Feature<turf.Polygon> }[] = [];

  vectorSource.getFeatures().forEach((existingFeature) => {
    if (!inLabel(existingFeature, labelId)) return;
    const turfPoly = olFeatureToTurf(existingFeature);
    if (!turfPoly) return;
    try {
      if (turf.booleanIntersects(turfPoly, turfExpander)) {
        intersecting.push({ feature: existingFeature, turfPoly });
      }
    } catch {
      // skip
    }
  });

  if (intersecting.length === 0) return;

  // Expand the requested mask when it is still there, else the first
  // intersecting feature (topmost), by unioning with the drawn polygon.
  const target = intersecting.find((i) => i.feature === targetFeature) ?? intersecting[0];
  try {
    const united = turf.union(turf.featureCollection([target.turfPoly, turfExpander]));
    if (!united) return;

    const props = target.feature.getProperties();
    delete props.geometry;

    vectorSource.removeFeature(target.feature);

    let newFeature: Feature<Geometry> | null = null;
    if (united.geometry.type === 'Polygon') {
      newFeature = turfFeatureToOl(united as turf.Feature<turf.Polygon>, props);
    } else if (united.geometry.type === 'MultiPolygon') {
      // Take the largest polygon piece
      let maxArea = 0;
      let bestCoords: number[][][] | null = null;
      for (const coords of united.geometry.coordinates) {
        const p = turf.polygon(coords);
        const a = turf.area(p);
        if (a > maxArea) { maxArea = a; bestCoords = coords; }
      }
      if (bestCoords) {
        newFeature = turfFeatureToOl(turf.polygon(bestCoords), props);
      }
    }

    if (newFeature) {
      vectorSource.addFeature(newFeature);
      // Trim other masks so no overlap
      const geom = newFeature.getGeometry() as OlPolygon;
      if (geom) {
        trimExistingMasks(geom, vectorSource, newFeature, labelId);
      }
    }
  } catch (err) {
    console.warn('Expander failed for a feature:', err);
  }
}

/**
 * Trim all existing features so they don't overlap with the given polygon.
 * Each pixel should belong to at most one mask.
 */
export function trimExistingMasks(
  newPoly: OlPolygon,
  vectorSource: VectorSource,
  excludeFeature?: Feature<Geometry>,
  labelId?: string | null,
) {
  const newGeoJSON = geojsonFormat.writeGeometryObject(newPoly);
  const turfNew = turf.polygon((newGeoJSON as any).coordinates);

  const featuresToRemove: Feature<Geometry>[] = [];
  const featuresToAdd: Feature<Geometry>[] = [];

  vectorSource.getFeatures().forEach((existingFeature) => {
    if (!inLabel(existingFeature, labelId)) return;
    if (excludeFeature && existingFeature === excludeFeature) return;
    const turfPoly = olFeatureToTurf(existingFeature);
    if (!turfPoly) return;

    try {
      if (!turf.booleanIntersects(turfPoly, turfNew)) return;

      const diff = turf.difference(turf.featureCollection([turfPoly, turfNew]));
      const props = existingFeature.getProperties();
      delete props.geometry;

      featuresToRemove.push(existingFeature);
      if (diff) {
        if (diff.geometry.type === 'Polygon') {
          featuresToAdd.push(turfFeatureToOl(diff as turf.Feature<turf.Polygon>, props));
        } else if (diff.geometry.type === 'MultiPolygon') {
          diff.geometry.coordinates.forEach((coords) => {
            featuresToAdd.push(turfFeatureToOl(turf.polygon(coords), props));
          });
        }
      }
    } catch (err) {
      console.warn('Trim failed for a feature:', err);
    }
  });

  featuresToRemove.forEach((f) => vectorSource.removeFeature(f));
  featuresToAdd.forEach((f) => vectorSource.addFeature(f));
}

/**
 * Precompute turf polygons for a snapshot of vector-source features, so a
 * batch of exclusion checks (e.g. one per AI-segmented instance) doesn't
 * re-derive the same existing-mask geometry on every call.
 */
export function snapshotMaskPolygons(features: Feature<Geometry>[]): turf.Feature<turf.Polygon>[] {
  const polys: turf.Feature<turf.Polygon>[] = [];
  for (const f of features) {
    const p = olFeatureToTurf(f);
    if (p) polys.push(p);
  }
  return polys;
}

/**
 * Subtract already-existing mask area from a newly proposed polygon, so an
 * AI-produced mask is excluded against existing annotations rather than
 * overwriting them (unlike the manual draw tools, where the new shape wins
 * and existing masks get trimmed via trimExistingMasks above). Returns the
 * remaining OL polygon pieces: none if fully covered, more than one if the
 * subtraction splits the shape.
 */
export function excludeAgainstMaskPolygons(
  newPoly: OlPolygon,
  existingPolys: turf.Feature<turf.Polygon>[],
): OlPolygon[] {
  const newGeoJSON = geojsonFormat.writeGeometryObject(newPoly);
  let remaining: turf.Feature<turf.Polygon | turf.MultiPolygon> | null = turf.polygon(
    (newGeoJSON as any).coordinates,
  );

  for (const existing of existingPolys) {
    if (!remaining) break;
    try {
      if (!turf.booleanIntersects(remaining, existing)) continue;
      remaining = turf.difference(turf.featureCollection([remaining, existing]));
    } catch (err) {
      console.warn('Exclude-against-existing failed for a feature:', err);
    }
  }

  if (!remaining) return [];
  if (remaining.geometry.type === 'Polygon') {
    return [geojsonFormat.readGeometry(remaining.geometry) as OlPolygon];
  }
  if (remaining.geometry.type === 'MultiPolygon') {
    return remaining.geometry.coordinates.map(
      (coords) => geojsonFormat.readGeometry({ type: 'Polygon', coordinates: coords }) as OlPolygon,
    );
  }
  return [];
}

export interface DrawInteractionOptions {
  /** The image on the map. The tool is attached again when it changes. */
  imageUrl?: string | null;
  /** Invoked with an OL-space box extent [minX, minY, maxX, maxY] (display
   *  pixels) when the user finishes drawing an AI-box. The page owns the
   *  μSAM decode, undo snapshot, and committed feature. */
  onSamBox?: (extent: number[]) => void;
  /** Whether the μSAM service itself is reachable. When false the box tool
   *  is fully inert (its shortcut is a no-op) since opening the model
   *  dialog would not help. */
  microSamAvailable?: boolean;
  /** True once the decoder and this image's embedding are both ready for the
   *  currently selected model. The box-draw interaction only installs, and
   *  the shortcut only activates the tool directly, once this is true
   *  (round 34 rework: interactive segmentation is impossible until ready). */
  aiBoxReady?: boolean;
  /** Opens the Interactive Segmentation model dialog. Invoked by the
   *  keyboard shortcut instead of activating the tool when the service is
   *  available but not yet `aiBoxReady`. */
  onOpenSamBoxConfig?: () => void;
  /** Invoked with a short message when a user action fails silently and
   *  needs a brief toast (e.g. merging masks that don't touch). */
  onToast?: (message: string) => void;
}

export function useDrawInteraction(
  mapRef: MutableRefObject<Map | null>,
  vectorSourceRef: MutableRefObject<VectorSource | null>,
  options?: DrawInteractionOptions,
) {
  const interactionRefs = useRef<{
    draw: Draw | null;
    modify: Modify | null;
    dragBox: DragBox | null;
    /** Set while a brush-mode painting interaction is active; lets the
     *  brushRadius effect below push a live cursor resize without waiting
     *  for the next pointer move. */
    brushCursorSetRadius: ((radius: number) => void) | null;
  }>({ draw: null, modify: null, dragBox: null, brushCursorSetRadius: null });

  // Keep the box callback + availability in refs so the interaction effect does
  // not re-run (and tear down the active Draw) when the page re-renders.
  const onSamBoxRef = useRef<DrawInteractionOptions['onSamBox']>(options?.onSamBox);
  onSamBoxRef.current = options?.onSamBox;
  const microSamAvailableRef = useRef<boolean>(!!options?.microSamAvailable);
  microSamAvailableRef.current = !!options?.microSamAvailable;
  const aiBoxReadyRef = useRef<boolean>(!!options?.aiBoxReady);
  aiBoxReadyRef.current = !!options?.aiBoxReady;
  const onOpenSamBoxConfigRef = useRef<DrawInteractionOptions['onOpenSamBoxConfig']>(options?.onOpenSamBoxConfig);
  onOpenSamBoxConfigRef.current = options?.onOpenSamBoxConfig;
  const onToastRef = useRef<DrawInteractionOptions['onToast']>(options?.onToast);
  onToastRef.current = options?.onToast;

  const selectedFeaturesRef = useRef<Collection<Feature<Geometry>>>(new Collection());

  const activeTool = useAnnotationStore((s) => s.activeTool);
  const setActiveTool = useAnnotationStore((s) => s.setActiveTool);
  const activeLabel = useAnnotationStore((s) => s.activeLabel);
  const activeLabelRef = useRef(activeLabel);
  activeLabelRef.current = activeLabel;

  const imageWidth = useAnnotationStore((s) => s.imageWidth);
  const imageHeight = useAnnotationStore((s) => s.imageHeight);

  const pushUndo = useAnnotationStore((s) => s.pushUndo);
  const popUndo = useAnnotationStore((s) => s.popUndo);

  const drawMode = useAnnotationStore((s) => s.drawMode);
  const brushRadius = useAnnotationStore((s) => s.brushRadius);
  const brushRadiusRef = useRef(brushRadius);
  brushRadiusRef.current = brushRadius;

  // Resize the live brush cursor as soon as brushRadius changes (buttons,
  // arrow keys, or a value restored from localStorage), not only on the next
  // pointermove. No-op when no brush interaction is currently active.
  useEffect(() => {
    interactionRefs.current.brushCursorSetRadius?.(brushRadius);
  }, [brushRadius]);
  const increaseBrushRadius = useAnnotationStore((s) => s.increaseBrushRadius);
  const decreaseBrushRadius = useAnnotationStore((s) => s.decreaseBrushRadius);

  // Pressing Expand Mask (button or "A") with 2+ masks selected merges them
  // via geometric union instead of switching into the expander tool. Reads
  // `selectedFeaturesRef` directly rather than `activeTool`, since only the
  // select tool ever populates it and every other tool switch clears it (see
  // the tool-switch effect below) — so a length >= 2 is already proof the
  // user is mid-selection. A `turf.union` over disjoint polygons yields a
  // MultiPolygon, which doubles as the touching check: no separate adjacency
  // pass needed.
  const attemptExpanderOrMerge = useCallback(() => {
    const selectedFeatures = selectedFeaturesRef.current;
    const vectorSource = vectorSourceRef.current;

    if (selectedFeatures.getLength() >= 2 && vectorSource) {
      const features = selectedFeatures.getArray().slice();
      const turfPolys = features
        .map((f) => olFeatureToTurf(f))
        .filter((p): p is turf.Feature<turf.Polygon> => !!p);
      if (turfPolys.length !== features.length) return;

      let unioned: turf.Feature<turf.Polygon | turf.MultiPolygon> | null = null;
      try {
        unioned = turf.union(turf.featureCollection(turfPolys));
      } catch (err) {
        console.warn('[Expander] Merge failed:', err);
        return;
      }
      if (!unioned) return;

      if (unioned.geometry.type === 'MultiPolygon') {
        onToastRef.current?.('Selected masks do not touch, so they cannot be merged.');
        return;
      }

      pushUndo({ geojson: saveSnapshot(vectorSource) });

      const props = features[0].getProperties();
      delete props.geometry;
      features.forEach((f) => vectorSource.removeFeature(f));
      const mergedFeature = turfFeatureToOl(unioned as turf.Feature<turf.Polygon>, props);
      vectorSource.addFeature(mergedFeature);
      mergedFeature.setStyle(HIGHLIGHT_STYLE);
      selectedFeatures.clear();
      selectedFeatures.push(mergedFeature);
      console.log('[Expander] Merged', features.length, 'selected masks');
      return;
    }

    setActiveTool('expander');
  }, [pushUndo, setActiveTool, vectorSourceRef]);

  // Undo handler (Ctrl+Z)
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === 'z') {
        e.preventDefault();
        const vectorSource = vectorSourceRef.current;
        if (!vectorSource) return;
        const snapshot = popUndo();
        if (snapshot) {
          restoreSnapshot(vectorSource, snapshot.geojson);
        }
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [popUndo, vectorSourceRef]);

  // Tool shortcuts
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      // Don't trigger shortcuts when typing in input fields
      const tag = (e.target as HTMLElement)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;

      const key = e.key.toLowerCase();
      const shortcutMap: Record<string, AnnotationTool> = {
        m: 'move',
        s: 'select',
        d: 'polygon',
        b: 'sambox',
        c: 'cutter',
        e: 'eraser',
        a: 'expander',
      };
      const tool = shortcutMap[key];
      if (tool) {
        if (tool === 'sambox') {
          // The AI-box tool is fully unusable when μSAM is offline; do nothing.
          if (!microSamAvailableRef.current) return;
          // Reachable but the decoder + this image's embedding aren't ready
          // yet: open the model dialog (where preparation happens) instead
          // of silently activating a tool that can't respond to a box.
          if (!aiBoxReadyRef.current) {
            e.preventDefault();
            onOpenSamBoxConfigRef.current?.();
            return;
          }
        }
        e.preventDefault();
        if (tool === 'expander') {
          attemptExpanderOrMerge();
        } else {
          setActiveTool(tool);
        }
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [setActiveTool, attemptExpanderOrMerge]);

  // Keyboard zoom: +/= (or numpad +) zooms in, - (or numpad -) zooms out, 0
  // recenters to fit the whole image, matching the zoom buttons and reset
  // view action.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (isTypingTarget(e)) return;
      const map = mapRef.current;
      if (!map) return;
      const view = map.getView();

      if (e.key === '+' || e.key === '=' || e.code === 'NumpadAdd') {
        e.preventDefault();
        view.animate({ zoom: (view.getZoom() ?? 0) + 1, duration: 200 });
      } else if (e.key === '-' || e.code === 'NumpadSubtract') {
        e.preventDefault();
        view.animate({ zoom: (view.getZoom() ?? 0) - 1, duration: 200 });
      } else if (e.key === '0' && imageWidth > 0 && imageHeight > 0) {
        e.preventDefault();
        view.fit([0, 0, imageWidth, imageHeight], { padding: [40, 40, 40, 40], duration: 300 });
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [mapRef, imageWidth, imageHeight]);

  // Brush radius arrow keys, active only while in brush mode. Relies on OS
  // key-repeat to drive resizing while held (no `e.repeat` filtering), and
  // accelerates to a bigger step after ~1s of continuous hold so dragging
  // across the full 5-150px range doesn't feel sluggish.
  useEffect(() => {
    if (drawMode !== 'brush') return;
    const HOLD_ACCEL_MS = 1000;
    const holdRef = { key: null as string | null, start: 0 };

    const handler = (e: KeyboardEvent) => {
      if (isTypingTarget(e)) return;
      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      e.preventDefault();

      if (!e.repeat || holdRef.key !== e.key) {
        holdRef.key = e.key;
        holdRef.start = Date.now();
      }
      const held = Date.now() - holdRef.start;
      const step = held > HOLD_ACCEL_MS ? BRUSH_RADIUS_STEP * 2 : BRUSH_RADIUS_STEP;

      if (e.key === 'ArrowUp') increaseBrushRadius(step);
      else decreaseBrushRadius(step);
    };
    const keyupHandler = (e: KeyboardEvent) => {
      if (holdRef.key === e.key) holdRef.key = null;
    };
    document.addEventListener('keydown', handler);
    document.addEventListener('keyup', keyupHandler);
    return () => {
      document.removeEventListener('keydown', handler);
      document.removeEventListener('keyup', keyupHandler);
    };
  }, [drawMode, increaseBrushRadius, decreaseBrushRadius]);

  useEffect(() => {
    const map = mapRef.current;
    const vectorSource = vectorSourceRef.current;
    if (!map || !vectorSource) return;

    // Remove previous interactions
    const refs = interactionRefs.current;
    // A tool switch mid-stroke never sees drawend, so the gate is closed here.
    strokeGate.end();
    if (refs.draw) { map.removeInteraction(refs.draw); refs.draw = null; }
    if (refs.modify) { map.removeInteraction(refs.modify); refs.modify = null; }
    if (refs.dragBox) { map.removeInteraction(refs.dragBox); refs.dragBox = null; }

    // Panning is disabled by brush strokes and by select-mode box selection;
    // reset it here so switching to any other tool always restores it.
    const dragPanInteraction = map.getInteractions().getArray().find((i) => i instanceof DragPan) as DragPan | undefined;
    dragPanInteraction?.setActive(true);

    // Clear selection styling
    const selectedFeatures = selectedFeaturesRef.current;
    selectedFeatures.forEach((f) => f.setStyle(undefined as any));
    selectedFeatures.clear();

    const saveUndo = () => {
      pushUndo({ geojson: saveSnapshot(vectorSource) });
    };

    let keyHandler: ((e: KeyboardEvent) => void) | null = null;
    const extraCleanups: (() => void)[] = [];

    switch (activeTool) {
      case 'move':
        break;

      case 'select': {
        // Click-to-select with Shift for multi-select
        const clickHandler = (e: MapBrowserEvent) => {
          const multiSelect = e.originalEvent.shiftKey;

          if (!multiSelect) {
            // Clear previous selection
            selectedFeatures.forEach((f) => f.setStyle(undefined as any));
            selectedFeatures.clear();
          }

          // Find the topmost feature at the click point
          map.forEachFeatureAtPixel(e.pixel, (feature) => {
            // Only the active label's masks are selectable (and so deletable
            // or mergeable): other labels on the canvas are for reference.
            if (feature instanceof Feature && inLabel(feature, activeLabelRef.current?.id)) {
              // If already selected and multi-select, deselect it
              if (multiSelect) {
                let alreadySelected = false;
                selectedFeatures.forEach((f) => {
                  if (f === feature) alreadySelected = true;
                });
                if (alreadySelected) {
                  selectedFeatures.remove(feature);
                  feature.setStyle(undefined as any);
                  console.log('[Select] Deselected feature');
                  return true;
                }
              }
              selectedFeatures.push(feature);
              feature.setStyle(HIGHLIGHT_STYLE);
              console.log('[Select] Selected feature (' + selectedFeatures.getLength() + ' total)');
              return true; // stop after first hit
            }
            return false;
          });
        };
        map.on('singleclick', clickHandler);

        // Drag-to-box-select: disable panning so a drag on empty space draws
        // a selection box instead of moving the image. A drag that starts on
        // an existing feature is left to Modify (vertex editing) or the
        // click handler above, not turned into a box.
        dragPanInteraction?.setActive(false);

        let boxSelectShiftHeld = false;
        const dragBox = new DragBox({
          condition: (e) => {
            const hitFeatures = vectorSource.getFeaturesAtCoordinate(e.coordinate);
            if (hitFeatures.length > 0) return false;
            boxSelectShiftHeld = e.originalEvent.shiftKey;
            return true;
          },
        });
        dragBox.on('boxend', () => {
          if (!boxSelectShiftHeld) {
            selectedFeatures.forEach((f) => f.setStyle(undefined as any));
            selectedFeatures.clear();
          }
          const extent = dragBox.getGeometry().getExtent();
          vectorSource.forEachFeatureIntersectingExtent(extent, (feature) => {
            if (!(feature instanceof Feature) || !inLabel(feature, activeLabelRef.current?.id)) return;
            let alreadySelected = false;
            selectedFeatures.forEach((f) => {
              if (f === feature) alreadySelected = true;
            });
            if (alreadySelected) return;
            selectedFeatures.push(feature);
            feature.setStyle(HIGHLIGHT_STYLE);
          });
          console.log('[Select] Box-selected (' + selectedFeatures.getLength() + ' total)');
        });
        map.addInteraction(dragBox);
        refs.dragBox = dragBox;

        // Modify selected features. Added after DragBox so it is checked
        // first on pointer-down (OpenLayers dispatches interactions in
        // reverse of the order they were added), letting a drag that starts
        // on a selected mask's vertex still modify it instead of starting a
        // box.
        const { modify, stop } = editPoints(vectorSource, selectedFeatures, saveUndo);
        extraCleanups.push(stop);
        map.addInteraction(modify);
        refs.modify = modify;

        // Delete selected features with Delete/Backspace
        keyHandler = (e: KeyboardEvent) => {
          if (e.key === 'Delete' || e.key === 'Backspace') {
            if (selectedFeatures.getLength() > 0) {
              e.preventDefault();
              saveUndo();
              // A copy, since a removed mask leaves the selection at once.
              const doomed = selectedFeatures.getArray().slice();
              doomed.forEach((f) => vectorSource.removeFeature(f));
              console.log('[Select] Deleted', doomed.length, 'features');
              selectedFeatures.clear();
            }
          }
        };
        document.addEventListener('keydown', keyHandler);

        // Store click handler for cleanup
        const cleanupClick = () => map.un('singleclick', clickHandler);
        const origCleanup = refs as any;
        origCleanup._cleanupClick = cleanupClick;
        break;
      }

      case 'polygon': {
        // Draw Mask picks draw or expand from where the stroke STARTS: inside
        // a mask it expands that mask, outside it draws a new one. Holding Alt
        // always draws a new mask, and the Expand Mask tool always expands.
        // The cursor (lasso dot, brush circle) is green while the next stroke
        // would expand and blue while it would draw.
        let altHeld = false;
        let refreshForAlt: (() => void) | null = null;
        const onAltKey = (e: KeyboardEvent) => {
          if (e.key !== 'Alt' || altHeld === (e.type === 'keydown')) return;
          altHeld = e.type === 'keydown';
          refreshForAlt?.();
        };
        const onBlur = () => {
          if (!altHeld) return;
          altHeld = false;
          refreshForAlt?.();
        };
        window.addEventListener('keydown', onAltKey);
        window.addEventListener('keyup', onAltKey);
        window.addEventListener('blur', onBlur);
        // The masks under a STILL pointer change too: a finished stroke, an
        // undo, a delete. Re-resolve the cursor then as well, or it keeps the
        // colour of the masks that were there before (a second click in the
        // same spot would expand while the cursor still said draw).
        const onMasksChanged = () => refreshForAlt?.();
        vectorSource.on('addfeature', onMasksChanged);
        vectorSource.on('removefeature', onMasksChanged);
        vectorSource.on('changefeature', onMasksChanged);
        vectorSource.on('clear', onMasksChanged);
        extraCleanups.push(() => {
          window.removeEventListener('keydown', onAltKey);
          window.removeEventListener('keyup', onAltKey);
          window.removeEventListener('blur', onBlur);
          vectorSource.un('addfeature', onMasksChanged);
          vectorSource.un('removefeature', onMasksChanged);
          vectorSource.un('changefeature', onMasksChanged);
          vectorSource.un('clear', onMasksChanged);
        });

        if (drawMode === 'brush') {
          let strokeUnion: turf.Feature<turf.Polygon | turf.MultiPolygon> | null = null;
          let liveFeature: Feature<OlPolygon> | null = null;
          let painting = false;
          let strokeTarget: Feature<Geometry> | null = null;

          const updateLivePreview = () => {
            if (!strokeUnion) return;
            const poly = largestPolygon(strokeUnion.geometry);
            if (!poly) return;
            const olGeom = geojsonFormat.readGeometry(poly.geometry) as OlPolygon;
            if (!liveFeature) {
              liveFeature = new Feature<OlPolygon>(olGeom);
              liveFeature.setStyle(strokeTarget ? EXPANDER_STYLE : BRUSH_STYLE);
              vectorSource.addFeature(liveFeature);
            } else {
              liveFeature.setGeometry(olGeom);
            }
          };

          const finalizeStroke = () => {
            painting = false;
            const target = strokeTarget;
            strokeTarget = null;
            if (!strokeUnion) return;
            const label = activeLabelRef.current;
            let poly = largestPolygon(strokeUnion.geometry);
            if (liveFeature) {
              vectorSource.removeFeature(liveFeature);
              liveFeature = null;
            }
            if (poly && target) {
              // applyExpander clips to the image itself.
              const olPoly = geojsonFormat.readGeometry(poly.geometry) as OlPolygon;
              applyExpander(olPoly, vectorSource, imageWidth, imageHeight, target, activeLabelRef.current?.id);
              console.log('[Draw] Brush stroke expanded the mask it started in');
              strokeUnion = null;
              return;
            }
            if (poly && imageWidth > 0 && imageHeight > 0) {
              poly = clipToImageBounds(poly, imageWidth, imageHeight) || poly;
            }
            if (poly) {
              const newFeature = turfFeatureToOl(poly, {
                label: label.id,
                edge_color: datasetColour(label),
                face_color: datasetColour(label),
                edge_width: 2,
              });
              vectorSource.addFeature(newFeature);
              trimExistingMasks(newFeature.getGeometry() as OlPolygon, vectorSource, newFeature, activeLabelRef.current?.id);
              console.log('[Draw] Brush-created polygon with label:', label.id);
            }
            strokeUnion = null;
          };

          const maskToExpandAt = (coord: number[], alt: boolean) =>
            alt ? null : findMaskAtCoordinate(vectorSource, coord, liveFeature, activeLabelRef.current?.id);

          const polygonBrush = setupBrushPainting(
            map,
            brushRadiusRef,
            (coord, alt) => {
              const expand = painting ? !!strokeTarget : !!maskToExpandAt(coord, alt || altHeld);
              return expand ? EXPANDER_STYLE : BRUSH_CURSOR_STYLE;
            },
            (coord, alt) => {
              strokeTarget = maskToExpandAt(coord, alt || altHeld);
              painting = true;
              saveUndo();
            },
            (coord) => {
              const dab = createPixelCircle(coord[0], coord[1], brushRadiusRef.current);
              strokeUnion = strokeUnion
                ? (turf.union(turf.featureCollection([strokeUnion, dab])) as typeof strokeUnion) ?? strokeUnion
                : dab;
              updateLivePreview();
            },
            finalizeStroke,
          );
          (refs as any)._cleanupBrush = polygonBrush.cleanup;
          refs.brushCursorSetRadius = polygonBrush.setCursorRadius;
          refreshForAlt = () => { if (!painting) polygonBrush.refreshCursorStyle(altHeld); };
          break;
        }

        // Lasso. No `source` on the Draw: drawend decides whether the sketch
        // becomes a new feature or is unioned into the mask it started in.
        let drawing = false;
        let hoverTarget: Feature<Geometry> | null = null;
        let strokeTarget: Feature<Geometry> | null = null;
        let lastCoord: number[] | null = null;
        const draw = new Draw({
          type: 'Polygon',
          freehand: true,
          style: (feature) => lassoSketchStyle(feature, drawing ? !!strokeTarget : !!hoverTarget),
        });
        const altOf = (e: MapBrowserEvent) => !!(e.originalEvent as MouseEvent).altKey || altHeld;
        // Map listeners run before interactions see the event, so the target
        // is settled before Draw starts the sketch on the same pointerdown.
        const onLassoMove = (e: MapBrowserEvent) => {
          lastCoord = e.coordinate;
          if (!drawing) hoverTarget = altOf(e) ? null : findMaskAtCoordinate(vectorSource, e.coordinate, null, activeLabelRef.current?.id);
        };
        const onLassoDown = (e: MapBrowserEvent) => {
          lastCoord = e.coordinate;
          strokeTarget = altOf(e) ? null : findMaskAtCoordinate(vectorSource, e.coordinate, null, activeLabelRef.current?.id);
        };
        const rawMap = map as unknown as MapPointerEvents;
        map.on('pointermove', onLassoMove);
        rawMap.on('pointerdown', onLassoDown);
        extraCleanups.push(() => {
          map.un('pointermove', onLassoMove);
          rawMap.un('pointerdown', onLassoDown);
        });
        refreshForAlt = () => {
          if (drawing || !lastCoord) return;
          hoverTarget = altHeld ? null : findMaskAtCoordinate(vectorSource, lastCoord, null, activeLabelRef.current?.id);
          // Restyle the hover dot without waiting for the pointer to move.
          draw.getOverlay().getSource()?.changed();
        };
        draw.on('drawabort', () => {
          drawing = false;
          strokeTarget = null;
        });
        draw.on('drawstart', () => {
          drawing = true;
          saveUndo();
        });
        draw.on('drawend', (e) => {
          drawing = false;
          const target = strokeTarget;
          strokeTarget = null;
          if (target) {
            applyExpander(e.feature.getGeometry() as OlPolygon, vectorSource, imageWidth, imageHeight, target, activeLabelRef.current?.id);
            console.log('[Draw] Lasso stroke expanded the mask it started in');
            return;
          }
          const label = activeLabelRef.current;
          e.feature.setProperties({
            label: label.id,
            edge_color: datasetColour(label),
            face_color: datasetColour(label),
            edge_width: 2,
          });

          // Clip polygon to image bounds
          if (imageWidth > 0 && imageHeight > 0) {
            const turfPoly = olFeatureToTurf(e.feature);
            if (turfPoly) {
              const clipped = clipToImageBounds(turfPoly, imageWidth, imageHeight);
              if (clipped) {
                const clippedOl = geojsonFormat.readGeometry(clipped.geometry) as OlPolygon;
                e.feature.setGeometry(clippedOl);
              }
            }
          }

          // Add it, then trim overlapping masks so each pixel belongs to one mask.
          const drawnFeature = e.feature;
          vectorSource.addFeature(drawnFeature);
          const geom = drawnFeature.getGeometry() as OlPolygon;
          if (geom) {
            trimExistingMasks(geom, vectorSource, drawnFeature, activeLabelRef.current?.id);
          }

          console.log('[Draw] Created polygon with label:', label.id);
        });
        trackDraw(draw);
        map.addInteraction(draw);
        refs.draw = draw;
        break;
      }

      case 'sambox': {
        // Box-prompt tool: draw a rectangle, hand its extent to the page for a
        // local μSAM ONNX decode. No `source` so the box itself is transient
        // (the page adds the resulting mask feature). Defense in depth: only
        // installs once the decoder + this image's embedding are ready, even
        // if `activeTool` became 'sambox' through some path other than the
        // shortcut/click guards above (round 34: must be impossible, not
        // just discouraged, to draw a box before the tool can respond).
        if (!aiBoxReadyRef.current) break;
        const draw = new Draw({
          type: 'Circle',
          geometryFunction: createBox(),
          freehand: true,
          style: SAMBOX_STYLE,
        });
        draw.on('drawend', (e) => {
          const geom = e.feature.getGeometry();
          if (!geom) return;
          const extent = geom.getExtent();
          onSamBoxRef.current?.(extent);
          console.log('[SamBox] Box drawn, extent:', extent);
        });
        trackDraw(draw);
        map.addInteraction(draw);
        refs.draw = draw;
        break;
      }

      case 'cutter': {
        const draw = new Draw({
          type: 'LineString',
          freehand: true,
          style: CUTTER_STYLE,
        });
        draw.on('drawend', (e) => {
          saveUndo();
          const lineGeom = e.feature.getGeometry() as OlLineString;
          applyCutLine(lineGeom, vectorSource, activeLabelRef.current?.id);
          console.log('[Cutter] Applied cut line');
        });
        trackDraw(draw);
        map.addInteraction(draw);
        refs.draw = draw;
        break;
      }

      case 'eraser': {
        if (drawMode === 'brush') {
          const eraserBrush = setupBrushPainting(
            map,
            brushRadiusRef,
            ERASER_STYLE,
            saveUndo,
            (coord) => {
              const dab = createPixelCircle(coord[0], coord[1], brushRadiusRef.current);
              const olPoly = geojsonFormat.readGeometry(dab.geometry) as OlPolygon;
              applyEraser(olPoly, vectorSource, activeLabelRef.current?.id);
            },
          );
          (refs as any)._cleanupBrush = eraserBrush.cleanup;
          refs.brushCursorSetRadius = eraserBrush.setCursorRadius;
          break;
        }
        const draw = new Draw({
          type: 'Polygon',
          freehand: true,
          style: ERASER_STYLE,
        });
        draw.on('drawend', (e) => {
          saveUndo();
          const eraserGeom = e.feature.getGeometry() as OlPolygon;
          applyEraser(eraserGeom, vectorSource, activeLabelRef.current?.id);
          console.log('[Eraser] Applied eraser');
        });
        trackDraw(draw);
        map.addInteraction(draw);
        refs.draw = draw;
        break;
      }

      case 'expander': {
        if (drawMode === 'brush') {
          const expanderBrush = setupBrushPainting(
            map,
            brushRadiusRef,
            EXPANDER_STYLE,
            saveUndo,
            (coord) => {
              const dab = createPixelCircle(coord[0], coord[1], brushRadiusRef.current);
              const olPoly = geojsonFormat.readGeometry(dab.geometry) as OlPolygon;
              applyExpander(olPoly, vectorSource, imageWidth, imageHeight, null, activeLabelRef.current?.id);
            },
          );
          (refs as any)._cleanupBrush = expanderBrush.cleanup;
          refs.brushCursorSetRadius = expanderBrush.setCursorRadius;
          break;
        }
        const draw = new Draw({
          type: 'Polygon',
          freehand: true,
          style: EXPANDER_STYLE,
        });
        draw.on('drawend', (e) => {
          saveUndo();
          const expanderGeom = e.feature.getGeometry() as OlPolygon;
          applyExpander(expanderGeom, vectorSource, imageWidth, imageHeight, null, activeLabelRef.current?.id);
          console.log('[Expander] Applied expander');
        });
        trackDraw(draw);
        map.addInteraction(draw);
        refs.draw = draw;
        break;
      }
    }

    return () => {
      strokeGate.end();
      if (refs.draw) { map.removeInteraction(refs.draw); refs.draw = null; }
      if (refs.modify) { map.removeInteraction(refs.modify); refs.modify = null; }
      if (refs.dragBox) { map.removeInteraction(refs.dragBox); refs.dragBox = null; }
      if ((refs as any)._cleanupClick) { (refs as any)._cleanupClick(); (refs as any)._cleanupClick = null; }
      if ((refs as any)._cleanupBrush) { (refs as any)._cleanupBrush(); (refs as any)._cleanupBrush = null; }
      refs.brushCursorSetRadius = null;
      if (keyHandler) document.removeEventListener('keydown', keyHandler);
      extraCleanups.forEach((fn) => fn());
      // Clear selection styles on cleanup
      selectedFeatures.forEach((f) => f.setStyle(undefined as any));
      selectedFeatures.clear();
    };
    // `imageUrl`, because every image gets a map of its own. The size alone does
    // not tell: the next image usually has the same.
  }, [activeTool, mapRef, vectorSourceRef, pushUndo, options?.imageUrl, imageWidth, imageHeight, drawMode, options?.aiBoxReady]);

  return { selectedFeatures: selectedFeaturesRef, attemptExpanderOrMerge };
}
