import {
  LABEL_COLOUR_PALETTE,
  MAX_LABELS_PER_DATASET,
  MAX_SHOWN_LABELS,
  canShowAnother,
  inStoredOrder,
  labelColourIndexes,
  labelColoursFor,
  needsOutline,
  overCapCountNote,
} from './labelColours';

describe('labelColours', () => {
  it('the palette holds exactly as many distinct colours as labels may be shown', () => {
    expect(LABEL_COLOUR_PALETTE).toHaveLength(MAX_SHOWN_LABELS);
    expect(new Set(LABEL_COLOUR_PALETTE).size).toBe(MAX_SHOWN_LABELS);
  });

  const names = (...n: string[]) => n.map((name) => ({ name }));

  it('gives a dataset of eight labels eight distinct palette colours, in stored order', () => {
    const colours = labelColoursFor(names('a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'));
    expect(Object.values(colours)).toEqual([...LABEL_COLOUR_PALETTE]);
  });

  it('depends on the stored order only, not on which labels a page has loaded', () => {
    const all = labelColoursFor(names('er', 'mito', 'nucleus'));
    expect(labelColoursFor(names('er', 'mito', 'nucleus'))).toEqual(all);
    // A new label takes the next free colour and moves nobody.
    const more = labelColoursFor(names('er', 'mito', 'nucleus', 'golgi'));
    expect(more.er).toBe(all.er);
    expect(more.nucleus).toBe(all.nucleus);
    expect(more.golgi).toBe(LABEL_COLOUR_PALETTE[3]);
  });

  it('keeps a stored colour_index and gives the others the indexes it leaves free', () => {
    const idx = labelColourIndexes([
      { name: 'old', colour_index: 2 },
      { name: 'a' },
      { name: 'b' },
      { name: 'c' },
    ]);
    expect(idx).toEqual({ old: 2, a: 0, b: 1, c: 3 });
  });

  it('a deleted indexed label frees its index and moves no other label', () => {
    const before = labelColourIndexes([
      { name: 'a', colour_index: 0 },
      { name: 'b', colour_index: 1 },
      { name: 'c', colour_index: 2 },
    ]);
    const after = labelColourIndexes([{ name: 'a', colour_index: 0 }, { name: 'c', colour_index: 2 }, { name: 'd' }]);
    expect(after.c).toBe(before.c);
    expect(after.d).toBe(1);
  });

  it('ignores an invalid or duplicate stored index', () => {
    const idx = labelColourIndexes([
      { name: 'a', colour_index: 1 },
      { name: 'b', colour_index: 1 },
      { name: 'c', colour_index: 9 },
      { name: 'd', colour_index: '0' },
    ]);
    expect(new Set(Object.values(idx)).size).toBe(4);
    expect(idx.a).toBe(1);
  });

  // Lead ruling: a dataset from before the cap draws labels past the eighth
  // grey, rather than repeating a colour another label has.
  it('gives no colour to a label past the eighth in stored order', () => {
    const idx = labelColourIndexes(names('1', '2', '3', '4', '5', '6', '7', '8', '9', '10'));
    expect(new Set(['1', '2', '3', '4', '5', '6', '7', '8'].map((n) => idx[n])).size).toBe(8);
    expect(idx['9']).toBeUndefined();
    expect(idx['10']).toBeUndefined();
    expect(labelColoursFor(names('1', '2', '3', '4', '5', '6', '7', '8', '9'))['9']).toBeUndefined();
  });

  it('orders by the record, keeps its colour_index, and puts file-only labels last by name', () => {
    const merged = inStoredOrder(
      [{ name: 'cells', colour_index: 4 }, { name: 'background' }],
      [{ name: 'zeta', description: '' }, { name: 'background', description: 'bg' }, { name: 'alpha', description: '' }, { name: 'cells', description: 'c' }],
    );
    expect(merged.map((l) => l.name)).toEqual(['cells', 'background', 'alpha', 'zeta']);
    expect(merged[0]).toMatchObject({ description: 'c', colour_index: 4 });
    expect(labelColourIndexes(merged).cells).toBe(4);
  });

  // A label the record lists but the files lack (left behind
  // by a delete) took one of the eight colours, and key 8 then fell on grey.
  it('drops a label only the record lists once the files are the whole listing', () => {
    const order = ['gone', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'].map((name) => ({ name }));
    const files = ['b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'].map((name) => ({ name, description: '' }));
    const complete = inStoredOrder(order, files, true);
    expect(complete.map((l) => l.name)).toEqual(['b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']);
    const colours = labelColoursFor(complete);
    expect(colours.i).toBe(LABEL_COLOUR_PALETTE[7]);
    expect(new Set(Object.values(colours)).size).toBe(8);
  });

  it('keeps the record\'s places while the page knows only some labels', () => {
    const order = [{ name: 'a' }, { name: 'b' }, { name: 'c' }];
    expect(inStoredOrder(order, [{ name: 'c', description: '' }]).map((l) => l.name)).toEqual(['a', 'b', 'c']);
    expect(labelColoursFor(inStoredOrder(order, [{ name: 'c', description: '' }])).c).toBe(LABEL_COLOUR_PALETTE[2]);
  });

  it('states the real count in the over-cap note for someone who cannot remove labels', () => {
    expect(overCapCountNote(11)).toBe('11 labels: only the first 8 get a colour and a key.');
  });

  it('refuses a ninth shown label', () => {
    expect(canShowAnother(['1', '2', '3', '4', '5', '6', '7'])).toBe(true);
    expect(canShowAnother(['1', '2', '3', '4', '5', '6', '7', '8'])).toBe(false);
  });

  it('has one distinct colour for every label a dataset can hold', () => {
    expect(new Set(LABEL_COLOUR_PALETTE).size).toBe(MAX_LABELS_PER_DATASET);
    expect(MAX_SHOWN_LABELS).toBe(MAX_LABELS_PER_DATASET);
    // Black is left out: it vanishes on dark fluorescence images.
    expect(LABEL_COLOUR_PALETTE).not.toContain('#000000');
  });

  it('outlines white and near-white colours only', () => {
    expect(needsOutline('#ffffff')).toBe(true);
    expect(needsOutline('#fafafa')).toBe(true);
    expect(LABEL_COLOUR_PALETTE.filter(needsOutline)).toEqual(['#ffffff']);
    expect(needsOutline('not a colour')).toBe(false);
  });

});

describe('a colour the owner chose', () => {
  it('goes before the palette, and leaves the colours of the others alone', () => {
    const labels = [{ name: 'a' }, { name: 'b', colour: '#ABCDEF' }, { name: 'c' }];
    expect(labelColoursFor(labels)).toEqual({ ...labelColoursFor(labels.map(({ name }) => ({ name }))), b: '#abcdef' });
  });

  it('is kept with the stored order, and anything that is no colour is ignored', () => {
    const ordered = inStoredOrder([{ name: 'a', colour: '#112233' }, { name: 'b', colour: 'red' }], [{ name: 'b' }, { name: 'a' }]);
    expect(labelColoursFor(ordered)).toEqual({ a: '#112233', b: LABEL_COLOUR_PALETTE[1] });
  });
});
