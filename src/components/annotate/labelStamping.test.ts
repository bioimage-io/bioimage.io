import VectorSource from 'ol/source/Vector';
import { importGeoJSON } from './exportAnnotation';
import { toAnnotationLabels, colorForLabel } from './datasetLabels';
import { useAnnotationStore } from '../../store/annotationStore';

/**
 * The main claim of this change, end to end: a feature carries the DATASET's
 * label, not a hardcoded one.
 *
 * This was the defect. The store's label state was three demo values with no
 * setter, and the only caller of `setActiveLabel` was a panel nothing mounted,
 * so `activeLabel` was permanently the first default and every feature went
 * into storage as `label: "cell"` with the colour `#0084ff`, in every dataset,
 * whatever the label actually was. Nothing on screen showed it: the header read
 * the query parameter directly, the save path keys its directory on that same
 * parameter, and the trainer's rasteriser assigns instance ids from document
 * order and ignores feature properties. It was wrong in the stored data.
 *
 * So the chain under test is deliberately the REAL one, with no stubs in the
 * middle: what `discoverLabels` returns, through `toAnnotationLabels`, through
 * the actual store, out of `activeLabel`, into the actual `importGeoJSON`, and
 * onto a feature whose properties are then read back.
 *
 * The old hardcoded values are asserted ABSENT as well as the new ones present.
 * Asserting only the new label would also pass on a build that stamped both.
 */

const OLD_HARDCODED_ID = 'cell';
const OLD_HARDCODED_COLOR = '#0084ff';

const squareAt = (x: number): any => ({
  type: 'Feature',
  properties: { label: 'whatever the file said', edge_color: '#ff00ff' },
  geometry: {
    type: 'Polygon',
    coordinates: [
      [
        [x, 0],
        [x + 10, 0],
        [x + 10, 10],
        [x, 10],
        [x, 0],
      ],
    ],
  },
});

const collection = (n: number): any => ({
  type: 'FeatureCollection',
  features: Array.from({ length: n }, (_, i) => squareAt(i * 20)),
});

/** Push a discovered listing through the real mapping and the real store. */
const activateFromDataset = (labelName: string, description: string) => {
  const mapped = toAnnotationLabels([{ name: labelName, description }], labelName);
  useAnnotationStore.getState().setLabels(mapped.labels, mapped.active);
  return useAnnotationStore.getState().activeLabel;
};

describe('a feature is stamped with the dataset label, not a hardcoded one', () => {
  it('carries the label name and its derived colour', () => {
    const active = activateFromDataset('mitochondria', 'Outline each one.');
    expect(active?.id).toBe('mitochondria');

    const source = new VectorSource();
    // trimOverlaps off: the trimming path is not what this is about, and it
    // rewrites geometry, which would make the assertions below depend on it.
    importGeoJSON(source, collection(1), 100, active!, { trimOverlaps: false });

    const features = source.getFeatures();
    expect(features).toHaveLength(1);
    const props = features[0].getProperties();

    expect(props.label).toBe('mitochondria');
    expect(props.edge_color).toBe(colorForLabel('mitochondria'));
    expect(props.face_color).toBe(colorForLabel('mitochondria'));

    // The defect, asserted absent at the place it used to appear.
    expect(props.label).not.toBe(OLD_HARDCODED_ID);
    expect(props.edge_color).not.toBe(OLD_HARDCODED_COLOR);
  });

  it('overwrites whatever the imported file claimed', () => {
    // The fixture's features arrive carrying their own label and colour. An
    // import that trusted the file would put another dataset's label into this
    // one, so the stamp has to win.
    const active = activateFromDataset('nucleus', '');
    const source = new VectorSource();
    importGeoJSON(source, collection(1), 100, active!, { trimOverlaps: false });

    const props = source.getFeatures()[0].getProperties();
    expect(props.label).toBe('nucleus');
    expect(props.edge_color).not.toBe('#ff00ff');
  });

  it('stamps EVERY feature, not just the first', () => {
    const active = activateFromDataset('membrane', '');
    const source = new VectorSource();
    importGeoJSON(source, collection(4), 100, active!, { trimOverlaps: false });

    const stamped = source.getFeatures().map((f) => f.getProperties().label);
    expect(stamped).toEqual(['membrane', 'membrane', 'membrane', 'membrane']);
  });

  it('gives two different datasets two different stamps', () => {
    // The thing the old behaviour could not do: the same code path, run for
    // two datasets, has to produce two different answers. A test on one label
    // alone passes on a build that hardcodes that label.
    const first = activateFromDataset('mitochondria', '');
    const sourceA = new VectorSource();
    importGeoJSON(sourceA, collection(1), 100, first!, { trimOverlaps: false });

    const second = activateFromDataset('golgi', '');
    const sourceB = new VectorSource();
    importGeoJSON(sourceB, collection(1), 100, second!, { trimOverlaps: false });

    const a = sourceA.getFeatures()[0].getProperties();
    const b = sourceB.getFeatures()[0].getProperties();
    expect(a.label).toBe('mitochondria');
    expect(b.label).toBe('golgi');
    expect(a.label).not.toBe(b.label);
  });
});
