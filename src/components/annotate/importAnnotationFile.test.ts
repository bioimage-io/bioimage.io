import VectorSource from 'ol/source/Vector';
import UPNG from 'upng-js';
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
