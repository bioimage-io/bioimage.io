/**
 * The default models grid: one page of it, built from the cached corpus.
 *
 * WHY THIS IS A FUNCTION AND NOT FOUR LINES IN THE STORE. The store's job on this path is to
 * await the corpus and hand the result to `set()`. Everything between those two is a decision
 * that can be wrong without anything going red: which ordering is used, where the page starts
 * and ends, what `totalItems` counts, and which key the report covers are looked up under.
 *
 * THE KEY IS THE PART THAT CANNOT BE SEEN BY LOOKING. `reportCovers` is keyed by MODEL alias,
 * built in corpusCache from the report alias. Looking it up by `item.id` instead would compile,
 * would never throw, and would simply never match: the grid would fall back to each model's own
 * manifest and put 66 full-size covers on the landing page in place of the thumbnails the
 * model-runner produced. There is no error and no visible breakage in a test that only checks
 * ordering, which is why that case is asserted explicitly in defaultListingOrder.test.ts.
 */
import { searchModels } from './modelSearch';
import type { Corpus } from './corpusCache';

export interface DefaultListingPage {
  /** The models for this page, in listing order, with report covers applied. */
  page: any[];
  /** The size of the WHOLE ranked listing, not of this page: what pagination counts. */
  totalItems: number;
}

/**
 * Rank the whole corpus once, then slice.
 *
 * Ranking before slicing is what makes paging a stable enumeration. The server path this
 * replaced resolved ties per REQUEST, so walking the pages returned three models twice and
 * three not at all. A slice of one ranked list cannot do that.
 */
export function buildDefaultListingPage(
  corpus: Corpus,
  offset: number,
  pageSize: number,
): DefaultListingPage {
  const ranked = searchModels(corpus.models, '', { scores: corpus.scores });
  const page = ranked.slice(offset, offset + pageSize).map((r) => {
    const item: any = r.item;
    // KEEP THE REPORT'S GRID-READY COVERS. The model's own manifest names the full-size cover
    // and the report names the thumbnail built for a grid: measured, they differ on 66 of 185,
    // always `cover.png` against `cover.thumbnail.jpg`. The card renders the path verbatim, so
    // taking the model's manifest unchanged would load the full-size image for all 66.
    const alias = item.alias || (item.id || '').split('/').pop() || '';
    const covers = corpus.reportCovers[alias];
    return covers ? { ...item, manifest: { ...(item.manifest || {}), covers } } : item;
  });
  return { page, totalItems: ranked.length };
}
