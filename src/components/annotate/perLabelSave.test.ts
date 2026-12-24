import Feature from 'ol/Feature';
import { Polygon } from 'ol/geom';
import { groupByLabel, labelSnapshot, masksToClear, planPerLabelSave, sourceOf } from './perLabelSave';

const sq = (x: number, label?: string) => {
  const f = new Feature({ geometry: new Polygon([[[x, 0], [x + 5, 0], [x + 5, 5], [x, 5], [x, 0]]]) });
  if (label) f.set('label', label);
  return f;
};

describe('per-label save plan', () => {
  it('groups features by their label, unlabelled ones under the fallback', () => {
    const g = groupByLabel([sq(0, 'er'), sq(10, 'mito'), sq(20)], 'er');
    expect(g.get('er')).toHaveLength(2);
    expect(g.get('mito')).toHaveLength(1);
  });

  it('writes a new label, and does not rewrite an untouched restored one', () => {
    const er = [sq(0, 'er')];
    const plan = planPerLabelSave({
      current: new Map([['er', er], ['mito', [sq(10, 'mito')]]]),
      restored: new Map([['er', labelSnapshot([sq(0, 'er')])]]),
      markedEmpty: new Set(),
    });
    expect(Array.from(plan.keys())).toEqual(['mito']);
  });

  it('rewrites a restored label whose masks changed', () => {
    const plan = planPerLabelSave({
      current: new Map([['er', [sq(0, 'er'), sq(30, 'er')]]]),
      restored: new Map([['er', labelSnapshot([sq(0, 'er')])]]),
      markedEmpty: new Set(),
    });
    expect(plan.get('er')).toHaveLength(2);
  });

  it('writes an empty annotation for a restored label the user cleared', () => {
    const plan = planPerLabelSave({
      current: new Map(),
      restored: new Map([['er', labelSnapshot([sq(0, 'er')])]]),
      markedEmpty: new Set(),
    });
    expect(plan.get('er')).toEqual([]);
  });

  it('writes an empty annotation only for a label marked none, not for every label', () => {
    const plan = planPerLabelSave({ current: new Map(), restored: new Map(), markedEmpty: new Set(['golgi']) });
    expect(Array.from(plan.entries())).toEqual([['golgi', []]]);
  });

  it('writes nothing when nothing changed (control)', () => {
    const plan = planPerLabelSave({
      current: new Map([['er', [sq(0, 'er')]]]),
      restored: new Map([['er', labelSnapshot([sq(0, 'er')])]]),
      markedEmpty: new Set(),
    });
    expect(plan.size).toBe(0);
  });

  it('Clear All on one label leaves another restored label out of the next save', () => {
    const canvas = [sq(0, 'er'), sq(10, 'mito')];
    const restored = new Map([
      ['er', labelSnapshot([sq(0, 'er')])],
      ['mito', labelSnapshot([sq(10, 'mito')])],
    ]);
    const cleared = new Set(masksToClear(canvas, 'er'));
    const left = canvas.filter((f) => !cleared.has(f));
    const plan = planPerLabelSave({ current: groupByLabel(left, 'er'), restored, markedEmpty: new Set() });
    expect(Array.from(plan.entries())).toEqual([['er', []]]);
  });

  it('Clear All counts an unlabelled mask as the active label', () => {
    expect(masksToClear([sq(0), sq(10, 'mito')], 'er')).toHaveLength(1);
  });
});

it('saves every mask in the colour of its label, whatever it had on the canvas', () => {
  const grey = new Feature({ geometry: new Polygon([[[0, 0], [1, 0], [1, 1], [0, 0]]]), label: 'a', edge_color: '#9ca3af', face_color: '#9ca3af' });
  const [copy] = sourceOf([grey], '#e69f00').getFeatures();
  expect([copy.get('edge_color'), copy.get('face_color'), copy.get('label')]).toEqual(['#e69f00', '#e69f00', 'a']);
  expect(grey.get('edge_color')).toBe('#9ca3af');
  expect(sourceOf([grey]).getFeatures()[0].get('edge_color')).toBe('#9ca3af');
});
