import VectorSource from 'ol/source/Vector';
import UPNG from 'upng-js';
import Feature from 'ol/Feature';
import { Polygon } from 'ol/geom';
import { trimExistingMasks } from './hooks/useDrawInteraction';
import * as exporter from './exportAnnotation';
import { importAnnotationFile } from './importAnnotationFile';

/** jsdom's File cannot be read, so these carry the three things the importer uses. */
const file = (name: string, data: ArrayBuffer | string) =>
  ({
    name,
    type: '',
    text: async () => data as string,
    arrayBuffer: async () => data as ArrayBuffer,
  }) as unknown as File;

const png = (rows: string[]) => {
  const rgba = new Uint8Array(rows.length * rows[0].length * 4);
  rows.join('').split('').forEach((c, i) => rgba.set([c === '.' ? 0 : Number(c) * 50, 0, 0, 255], i * 4));
  return UPNG.encode([rgba.buffer], rows[0].length, rows.length, 0);
};
const MASK = png(['........', '.11..22.', '.11..22.', '........']);
const cells = { id: 'cells', color: '#e69f00' };

const load = async (f: File, source = new VectorSource(), size = { width: 8, height: 4 }) => {
  let undos = 0;
  const said = await importAnnotationFile(f, { source, ...size, label: cells, beforeChange: () => { undos += 1; } })
    .catch((e: Error) => `REFUSED ${e.message}`);
  return { said, undos, source };
};

it('loads a mask as the active label\'s objects, the right way up, as one undo step', async () => {
  const { said, undos, source } = await load(file('mask.png', MASK));
  expect(said).toBe('Loaded 2 objects from the mask.');
  expect(undos).toBe(1);
  const features = source.getFeatures();
  expect(features.map((f) => f.get('label'))).toEqual(['cells', 'cells']);
  // Rows 1 and 2 of 4 from the top are 1 to 3 from the bottom, where the canvas counts from.
  expect(features[0].getGeometry()!.getExtent()).toEqual([1, 1, 3, 3]);
});

it('changes nothing when the mask does not fit the image', async () => {
  const { said, undos, source } = await load(file('mask.png', MASK), new VectorSource(), { width: 9, height: 4 });
  expect(said).toBe('REFUSED This mask is 8 x 4 pixels, but the image is 9 x 4. They have to match.');
  expect(undos).toBe(0);
  expect(source.getFeatures()).toHaveLength(0);
});

it('adds to work already on the canvas', async () => {
  const { source } = await load(file('mask.png', MASK));
  await load(file('more.png', png(['........', '........', '........', '1111....'])), source);
  expect(source.getFeatures()).toHaveLength(3);
});

it('still loads GeoJSON', async () => {
  const geo = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[0, 0], [2, 0], [2, 2], [0, 0]]] } }] };
  const { said, source } = await load(file('a.geojson', JSON.stringify(geo)));
  expect(said).toBe('GeoJSON loaded successfully');
  expect(source.getFeatures()).toHaveLength(1);
});

describe('a GeoJSON file that is refused', () => {
  const square = (x: number) => [[x, 0], [x + 4, 0], [x + 4, 4], [x, 4], [x, 0]];
  const geojson = (...rings: number[][][]) => file('a.geojson', JSON.stringify({
    type: 'FeatureCollection',
    features: rings.map((ring) => ({ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } })),
  }));
  const shapes = (source: VectorSource) => source.getFeatures().map((f) => (f.getGeometry() as Polygon).getCoordinates());
  /** A canvas with one mask, and what a file with a good shape over it and then this ring does to it. */
  const importOver = async (ring: number[][]) => {
    const { source } = await load(geojson(square(0)));
    const mask = source.getFeatures()[0];
    const before = shapes(source);
    const result = await load(geojson(square(2), ring), source);
    return { ...result, mask, before };
  };

  it.each([
    ['has too few points', [[0, 0], [2, 0], [0, 0]], 'its outline has too few points.'],
    ['is not closed', [[0, 0], [2, 0], [2, 2], [0, 2]], 'its outline is not closed.'],
  ])('leaves the masks as they were when an outline %s', async (_what, ring, why) => {
    const t = await importOver(ring);
    expect(t.said).toBe(`REFUSED Shape 2 of 2 in the file is broken: ${why}`);
    expect(t.undos).toBe(0);
    expect(t.source.getFeatures()).toEqual([t.mask]);
    expect(shapes(t.source)).toEqual(t.before);
  });

  it('leaves them as they were when the import fails half way for another reason', async () => {
    const real = exporter.importGeoJSON;
    jest.spyOn(exporter, 'importGeoJSON').mockImplementation((...args) => { real(...args); throw new Error('half way'); });
    const { source } = await (async () => { const s = new VectorSource(); real(s, JSON.parse(await geojson(square(0)).text()), 4, cells); return { source: s }; })();
    const before = shapes(source);
    const { said, undos } = await load(geojson(square(2)), source);
    expect([said, undos]).toEqual(['REFUSED half way', 0]);
    expect(shapes(source)).toEqual(before);
    jest.restoreAllMocks();
  });

  it('keeps the masks a good file does not touch, as the same objects', async () => {
    const { source } = await load(geojson(square(0), square(20)));
    const [, far] = source.getFeatures().sort((a, b) => a.getGeometry()!.getExtent()[0] - b.getGeometry()!.getExtent()[0]);
    const { undos } = await load(geojson(square(2)), source);
    expect(undos).toBe(1);
    expect(source.getFeatures()).toHaveLength(3);
    expect(source.getFeatures()).toContain(far);
  });
});

describe('a GeoJSON file with empty shapes', () => {
  const shape = (geometry: unknown) => ({ type: 'Feature', properties: {}, geometry });
  const square = (x: number) => shape({ type: 'Polygon', coordinates: [[[x, 0], [x + 4, 0], [x + 4, 4], [x, 4], [x, 0]]] });
  const geojson = (...features: unknown[]) => file('a.geojson', JSON.stringify({ type: 'FeatureCollection', features }));
  const NONE = shape(null);

  it.each([
    ['at the start', [NONE, square(0), square(10)]],
    ['in the middle', [square(0), NONE, square(10)]],
    ['at the end', [square(0), square(10), NONE]],
    ['of an empty polygon', [square(0), shape({ type: 'Polygon', coordinates: [] }), square(10)]],
  ])('loads the others when one is %s, and a mask can be drawn over them', async (_where, features) => {
    const { said, source } = await load(geojson(...features));
    expect(said).toBe('GeoJSON loaded successfully');
    expect(source.getFeatures()).toHaveLength(2);
    const drawn = new Feature({ geometry: new Polygon([[[2, 0], [6, 0], [6, 4], [2, 4], [2, 0]]]), label: 'cells' });
    source.addFeature(drawn);
    trimExistingMasks(drawn.getGeometry()!, source, drawn, 'cells');
    expect(source.getFeatures().map((f) => (f.getGeometry() as Polygon).getArea()).sort()).toEqual([16, 16, 8]);
  });

  it('says so when it has nothing else', async () => {
    const { said, undos } = await load(geojson(NONE));
    expect([said, undos]).toEqual(['REFUSED The file has no shapes to draw.', 0]);
  });
});

it('stops listening to the masks through its copy once an import is over', async () => {
  const geo = (x: number) => file('a.geojson', JSON.stringify({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [[[x, 0], [x + 4, 0], [x + 4, 4], [x, 0]]] } }] }));
  const { source } = await load(geo(0));
  const mask = source.getFeatures()[0];
  const listeners = () => ['change', 'propertychange'].map((type) => mask.getListeners(type)?.length);
  const before = listeners();
  await load(geo(20), source);
  expect(source.getFeatures()).toContain(mask);
  expect(listeners()).toEqual(before);
});

it('loads shapes with ids that are on the image already, instead of only cutting the masks below them', async () => {
  const square = (id: unknown, x: number) => ({ type: 'Feature', id, properties: {}, geometry: { type: 'Polygon', coordinates: [[[x, 0], [x + 4, 0], [x + 4, 4], [x, 4], [x, 0]]] } });
  const twice = file('a.geojson', JSON.stringify({ type: 'FeatureCollection', features: [square('cell-1', 0), square('cell-1', 10), square(7, 20)] }));
  const areas = (source: VectorSource) => source.getFeatures().map((f) => (f.getGeometry() as Polygon).getArea());
  const { source } = await load(twice);
  expect(areas(source)).toEqual([16, 16, 16]);
  await load(twice, source);
  expect(areas(source)).toEqual([16, 16, 16]);
});
