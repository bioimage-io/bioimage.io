import { LABEL_COLOUR_PENDING, withDatasetColours } from './pageLabelColours';
import { LABEL_COLOUR_PALETTE, labelColoursFor } from '../colab/labelColours';

const page = (...ids: string[]) => ids.map((id) => ({ id, color: '#000000' }));
const colourOf = (labels: { id: string; color: string }[], id: string) => labels.find((l) => l.id === id)?.color;

describe('annotation page label colours', () => {
  // The click-test failure: the dataset page showed "background" orange, the
  // annotate page then showed it sky blue and gave orange to "cells".
  const stored = [{ name: 'background' }, { name: 'cells' }, { name: 'nuclei' }];

  it('matches the dataset page for every label, whichever label the page opens on', () => {
    const overview = labelColoursFor(stored);
    for (const pageOrder of [page('cells', 'background', 'nuclei'), page('nuclei', 'cells', 'background')]) {
      const coloured = withDatasetColours(pageOrder, stored);
      for (const l of coloured) expect(l.color).toBe(overview[l.id]);
    }
    expect(overview.background).toBe(LABEL_COLOUR_PALETTE[0]);
  });

  it('a page that knows only the URL label still gives it its dataset colour', () => {
    expect(colourOf(withDatasetColours(page('cells'), stored), 'cells')).toBe(LABEL_COLOUR_PALETTE[1]);
  });

  it('draws grey, not a guessed palette colour, before the stored order arrives', () => {
    const coloured = withDatasetColours(page('cells'), null);
    expect(coloured[0].color).toBe(LABEL_COLOUR_PENDING);
    expect(LABEL_COLOUR_PALETTE).not.toContain(LABEL_COLOUR_PENDING);
  });

  it('puts the labels in stored order, so key 1 is the first coloured label', () => {
    const coloured = withDatasetColours(page('nuclei', 'background', 'cells'), stored);
    expect(coloured.map((l) => l.id)).toEqual(['background', 'cells', 'nuclei']);
  });

  it('draws a label past the eighth grey, and after the coloured ones', () => {
    const nine = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i'].map((name) => ({ name }));
    const coloured = withDatasetColours(page('i', 'a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'), nine);
    expect(coloured[8]).toMatchObject({ id: 'i', color: LABEL_COLOUR_PENDING });
    expect(new Set(coloured.slice(0, 8).map((l) => l.color)).size).toBe(8);
  });

  it('puts a label the broker does not list after the listed ones', () => {
    const coloured = withDatasetColours(page('stray', 'background', 'cells'), stored);
    expect(colourOf(coloured, 'stray')).toBe(LABEL_COLOUR_PALETTE[3]);
    expect(colourOf(coloured, 'background')).toBe(LABEL_COLOUR_PALETTE[0]);
  });
});
