// The ordering the DEFAULT model listing relies on. The listing calls searchModels with an
// EMPTY query, which is the case none of modelSearch.test.ts covered: if that returned nothing
// the landing page would be blank, so it is pinned here before anything depends on it.

import { searchModels } from './modelSearch';
import { buildDefaultListingPage } from './defaultListingOrder';
const mk = (alias: string, extra: any = {}) => ({
  id: `bioimage-io/${alias}`, alias, type: 'model',
  manifest: { name: alias, status: 'accepted', ...extra },
  ...extra,
});
describe('the empty query, which the default listing now uses', () => {
  const a = mk('aaa'), b = mk('bbb'), c = mk('ccc');
  it('returns EVERY model, not none', () => {
    expect(searchModels([a, b, c], '').map(r => r.item.alias).sort()).toEqual(['aaa','bbb','ccc']);
  });
  it('orders by score descending', () => {
    const r = searchModels([a, b, c], '', { scores: { aaa: 1, bbb: 7, ccc: 4 } });
    expect(r.map(x => x.item.alias)).toEqual(['bbb','ccc','aaa']);
  });
  it('breaks a score tie by downloads, then by name', () => {
    const lo = { ...mk('lo'), download_count: 1 };
    const hi = { ...mk('hi'), download_count: 99 };
    const r = searchModels([lo, hi], '', { scores: { lo: 5, hi: 5 } });
    expect(r.map(x => x.item.alias)).toEqual(['hi','lo']);
  });
  it('CONTROL a real query still filters, so the empty case is not matching everything by accident', () => {
    const nuc = mk('nuc', { description: 'nuclei segmentation' });
    expect(searchModels([nuc, a], 'nuclei').map(x => x.item.alias)).toEqual(['nuc']);
  });
});

// The page the grid actually renders. Everything above tests the ORDERING; this tests the four
// decisions made on top of it, none of which fail loudly when they are wrong.
describe('buildDefaultListingPage', () => {
  // Six models, scored so the listing order is known and is NOT the input order.
  const models = ['aaa', 'bbb', 'ccc', 'ddd', 'eee', 'fff'].map(x => mk(x));
  const scores = { aaa: 1, bbb: 6, ccc: 5, ddd: 4, eee: 3, fff: 2 };
  const corpus = (reportCovers: Record<string, string[]> = {}) =>
    ({ models, scores, reportCovers });
  const order = ['bbb', 'ccc', 'ddd', 'eee', 'fff', 'aaa'];

  it('ranks the whole corpus before slicing, so page 1 is the top of the listing', () => {
    const { page } = buildDefaultListingPage(corpus(), 0, 2);
    expect(page.map(m => m.alias)).toEqual(['bbb', 'ccc']);
  });

  it('slices at the offset, and the pages concatenate back to the full order with no repeat', () => {
    const p1 = buildDefaultListingPage(corpus(), 0, 2).page.map(m => m.alias);
    const p2 = buildDefaultListingPage(corpus(), 2, 2).page.map(m => m.alias);
    const p3 = buildDefaultListingPage(corpus(), 4, 2).page.map(m => m.alias);
    expect([...p1, ...p2, ...p3]).toEqual(order);
    // The defect this whole change exists for: the server path returned 3 models twice and 3
    // never. A slice of one ranked list cannot, and this is what says so.
    expect(new Set([...p1, ...p2, ...p3]).size).toBe(6);
  });

  it('runs off the end without wrapping or padding', () => {
    const { page } = buildDefaultListingPage(corpus(), 4, 12);
    expect(page.map(m => m.alias)).toEqual(['fff', 'aaa']);
    expect(buildDefaultListingPage(corpus(), 99, 12).page).toEqual([]);
  });

  it('totalItems counts the WHOLE listing, not the page', () => {
    expect(buildDefaultListingPage(corpus(), 0, 2).totalItems).toBe(6);
    expect(buildDefaultListingPage(corpus(), 4, 2).totalItems).toBe(6);
  });

  it('totalItems excludes what the ranking drops, so pagination cannot promise a missing row', () => {
    // 'draft' taken from modelSearch's HIDDEN_STATUSES, not invented: an unknown status is
    // VISIBLE, so a made-up one would have made this assert the opposite of what it says.
    const hidden = mk('hid', { status: 'draft' });
    const { totalItems } = buildDefaultListingPage(
      { models: [...models, hidden], scores, reportCovers: {} }, 0, 12);
    expect(totalItems).toBe(6);
  });

  // THE CASE THAT FAILS SILENTLY. A lookup keyed on item.id instead of the alias would never
  // match, never throw, and simply serve every model's full-size cover.
  it('a report cover REPLACES the model manifest cover, keyed on the model alias', () => {
    const { page } = buildDefaultListingPage(
      corpus({ bbb: ['cover.thumbnail.jpg'] }), 0, 2);
    expect(page[0].alias).toBe('bbb');
    expect(page[0].manifest.covers).toEqual(['cover.thumbnail.jpg']);
  });

  it('a model with no report cover keeps its own, and the rest of the manifest survives either way', () => {
    const withCover = mk('bbb', { covers: ['cover.png'], name: 'Bee' });
    const { page } = buildDefaultListingPage(
      { models: [withCover, mk('ccc', { covers: ['own.png'] })], scores,
        reportCovers: { bbb: ['cover.thumbnail.jpg'] } }, 0, 2);
    expect(page[0].manifest.covers).toEqual(['cover.thumbnail.jpg']);
    expect(page[0].manifest.name).toBe('Bee'); // the override must not drop the rest
    expect(page[1].manifest.covers).toEqual(['own.png']);
  });

  it('does not mutate the cached corpus, which is shared across every query in the session', () => {
    const c = corpus({ bbb: ['cover.thumbnail.jpg'] });
    buildDefaultListingPage(c, 0, 6);
    expect(c.models.find(m => m.alias === 'bbb')!.manifest.covers).toBeUndefined();
  });

  it('CONTROL with no scores at all it still returns every model, rather than an empty grid', () => {
    const { page, totalItems } = buildDefaultListingPage(
      { models, scores: {}, reportCovers: {} }, 0, 12);
    expect(totalItems).toBe(6);
    expect(page).toHaveLength(6);
  });
});
