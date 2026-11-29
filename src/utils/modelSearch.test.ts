// Tests for word-based model search.
//
// The first five groups are the reported defects, each written so it FAILS against the old
// whole-string behaviour and passes against the new one. The last group is the part that is easy
// to get wrong in the other direction: a looser matcher that returns everything would satisfy
// every "finds it" assertion above, so absence is asserted too.
import {
  reportAliasToModelAlias,
  toggleTag,
  searchModels,
  relevanceOf,
  tokenize,
  withinOneEdit,
  MIN_FUZZY_LENGTH,
  SearchableModel,
} from './modelSearch';

const model = (
  alias: string,
  name: string,
  description = '',
  tags: string[] = [],
  authors: Array<{ name?: string; github_user?: string }> = [],
  extra: Partial<SearchableModel> = {},
): SearchableModel => ({
  id: `bioimage-io/${alias}`,
  alias,
  manifest: { name, description, tags, authors },
  ...extra,
});

const NUCLEI_LIGHT = model(
  'affable-shark',
  'NucleiSegmentationBoundaryModel',
  'Nucleus segmentation for fluorescence microscopy',
  ['nuclei', 'light-microscopy', 'segmentation'],
  [{ name: 'Constantin Pape' }],
);
const MITO_EM = model(
  'powerful-fish',
  'MitoNet',
  'Mitochondria instance segmentation',
  ['mitochondria', 'electron-microscopy'],
  [{ name: 'Ryan Conrad' }],
);
const UNRELATED = model('chatty-frog', 'StarDist', 'Object detection with star-convex shapes', [
  'stardist',
]);

const ALL = [NUCLEI_LIGHT, MITO_EM, UNRELATED];
const aliasesFor = (q: string, opts = {}) =>
  searchModels(ALL, q, opts).map((s) => s.item.alias);

describe('words are matched independently, in any order', () => {
  // The reported bug: "nuclei light" returned 0 because the two words never appear adjacently.
  test('a two-word query matches a model carrying both words in different fields', () => {
    expect(aliasesFor('nuclei light')).toContain('affable-shark');
  });

  test('and the reverse order gives the same model', () => {
    expect(aliasesFor('light nuclei')).toContain('affable-shark');
  });

  test('"mitochondria em" style queries match across tag and description', () => {
    expect(aliasesFor('mitochondria segmentation')).toContain('powerful-fish');
  });

  test('CONTROL every word must land, so one bad word empties the result', () => {
    // This is what keeps the search an AND. Without it, "nuclei zzzz" would still return
    // the nuclei model and the matcher would be an OR wearing an AND's clothes.
    expect(aliasesFor('nuclei zzzzzz')).toEqual([]);
  });
});

describe('authors are searchable, which they were not before', () => {
  test('by surname', () => {
    expect(aliasesFor('pape')).toContain('affable-shark');
  });
  test('CONTROL an author who wrote neither model matches nothing', () => {
    expect(aliasesFor('nobody')).toEqual([]);
  });
});

describe('small typos and partial words', () => {
  test('one transposed letter still finds it', () => {
    expect(aliasesFor('nuclie')).toContain('affable-shark');
  });
  test('a prefix finds it', () => {
    expect(aliasesFor('mitoch')).toContain('powerful-fish');
  });
  test('CONTROL a short word is NOT fuzzed, or two letters would match everything', () => {
    // "em" is 2 characters, under the fuzzy floor, so it must not reach "el" or any other
    // two-letter near miss. Asserted because this is the failure mode of naive fuzziness.
    expect(MIN_FUZZY_LENGTH).toBeGreaterThan(2);
    expect(withinOneEdit('em', 'el')).toBe(true); // it IS one edit apart ...
    expect(aliasesFor('em')).toEqual([]); // ... and still must not match
  });
  test('CONTROL a long word two edits away does not match', () => {
    expect(aliasesFor('nuclxyz')).toEqual([]);
  });
});

describe('ranking: relevance, then compatibility, then downloads', () => {
  const a = model('aaa-one', 'Nuclei model', 'x', ['nuclei'], [], { download_count: 1 });
  const b = model('bbb-two', 'Nuclei model', 'x', ['nuclei'], [], { download_count: 500 });

  test('downloads break a tie when relevance and compatibility are equal', () => {
    expect(searchModels([a, b], 'nuclei').map((s) => s.item.alias)).toEqual(['bbb-two', 'aaa-one']);
  });

  test('compatibility OUTRANKS downloads, so a well-tested model beats a popular one', () => {
    const ranked = searchModels([a, b], 'nuclei', { scores: { 'aaa-one': 7 } });
    expect(ranked.map((s) => s.item.alias)).toEqual(['aaa-one', 'bbb-two']);
  });

  test('a name hit outranks a description-only hit', () => {
    const named = model('named-hit', 'Mitochondria', '');
    const described = model('desc-hit', 'Something', 'mitochondria somewhere in the text');
    expect(searchModels([described, named], 'mitochondria').map((s) => s.item.alias)).toEqual([
      'named-hit',
      'desc-hit',
    ]);
  });
});

describe('several tags AND together', () => {
  test('two tags narrow to the model carrying both', () => {
    expect(aliasesFor('', { tags: ['nuclei', 'segmentation'] })).toEqual(['affable-shark']);
  });
  test('CONTROL a tag pair no model holds returns nothing', () => {
    expect(aliasesFor('', { tags: ['nuclei', 'electron-microscopy'] })).toEqual([]);
  });
});

describe('hidden statuses never appear', () => {
  test('a draft is excluded even when it matches perfectly', () => {
    const draft = model('secret-draft', 'Nuclei', '', ['nuclei']);
    draft.manifest!.status = 'draft';
    expect(searchModels([draft], 'nuclei')).toEqual([]);
  });
});

describe('the helpers themselves', () => {
  test('tokenize splits on punctuation and keeps version-ish characters', () => {
    expect(tokenize('Nuclei, light-microscopy  3D')).toEqual(['nuclei', 'light', 'microscopy', '3d']);
  });
  test('an empty query matches everything that passes the filters', () => {
    expect(relevanceOf(NUCLEI_LIGHT, [])).toBe(0);
    expect(aliasesFor('').length).toBe(3);
  });
  test('withinOneEdit covers insert, delete and substitute, and refuses two', () => {
    expect(withinOneEdit('nuclei', 'nuclie')).toBe(true);
    expect(withinOneEdit('nuclei', 'nucle')).toBe(true);
    expect(withinOneEdit('nuclei', 'nucleii')).toBe(true);
    expect(withinOneEdit('nuclei', 'nuxxei')).toBe(false);
  });
});

describe('toggleTag: several tags can be active at once', () => {
  test('adds a tag to an existing selection instead of replacing it', () => {
    // The defect: the old handler returned [tag], so a second click dropped the first tag
    // and only one could ever be filtered on.
    expect(toggleTag(['nuclei'], 'segmentation')).toEqual(['nuclei', 'segmentation']);
  });
  test('clicking an active tag removes it', () => {
    expect(toggleTag(['nuclei', 'segmentation'], 'nuclei')).toEqual(['segmentation']);
  });
  test('CONTROL it does not mutate the array it was given', () => {
    const before = ['nuclei'];
    toggleTag(before, 'segmentation');
    expect(before).toEqual(['nuclei']);
  });
  test('CONTROL toggling twice returns to the starting selection', () => {
    const once = toggleTag(['a', 'b'], 'c');
    expect(toggleTag(once, 'c')).toEqual(['a', 'b']);
  });
});

describe('a score map built from test reports reaches the models', () => {
  // The defect this covers was silent: scores were keyed `test-report-affable-shark` while the
  // matcher looked up `affable-shark`, so EVERY lookup missed and compatibility ranking stopped
  // working with no error anywhere. The unit tests could not see it because they passed a
  // `scores` map already keyed by model alias, never exercising the derivation.
  test('strips the test-report prefix', () => {
    expect(reportAliasToModelAlias('test-report-affable-shark')).toBe('affable-shark');
  });
  test('leaves a plain model alias alone', () => {
    expect(reportAliasToModelAlias('affable-shark')).toBe('affable-shark');
  });
  test('only strips it at the START', () => {
    expect(reportAliasToModelAlias('model-test-report-thing')).toBe('model-test-report-thing');
  });

  test('END TO END: a report-keyed map really ranks a model above a more-downloaded one', () => {
    // Built the way the store builds it, from report aliases, so the derivation is in the path.
    const reports = [{ alias: 'test-report-well-tested', score: 7 }];
    const scores: Record<string, number> = {};
    for (const r of reports) scores[reportAliasToModelAlias(r.alias)] = r.score;

    const wellTested = model('well-tested', 'Nuclei model', '', ['nuclei'], [], { download_count: 1 });
    const popular = model('popular', 'Nuclei model', '', ['nuclei'], [], { download_count: 900 });
    const ranked = searchModels([popular, wellTested], 'nuclei', { scores });
    expect(ranked.map((r) => r.item.alias)).toEqual(['well-tested', 'popular']);
    // CONTROL: with the prefix left on, the lookup misses and downloads decide instead.
    const broken: Record<string, number> = { 'test-report-well-tested': 7 };
    const brokenRank = searchModels([popular, wellTested], 'nuclei', { scores: broken });
    expect(brokenRank.map((r) => r.item.alias)).toEqual(['popular', 'well-tested']);
  });
});
