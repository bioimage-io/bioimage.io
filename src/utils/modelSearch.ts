// Word-based model search.
//
// WHAT WAS WRONG. The previous search lowercased the whole query and asked whether that one
// string appeared in the alias, name, description or any tag:
//
//     alias.includes(q) || name.includes(q) || description.includes(q) || tags.some(t => t.includes(q))
//
// So a two-word query could only match a model that contained those words adjacently, in that
// order. Measured against the live collection on 2026-11-28: "nuclei" found 40 models and
// "nuclei light" found 0, as did "light nuclei" and "mitochondria em". The words were not the
// problem; treating them as a phrase was. Authors were not searched at all, and results came back
// in creation order with no notion of a better or worse match.
//
// WHAT THIS DOES. The query is split into words and EVERY word must match SOMEWHERE in the
// record, in any order and in any field. A word matches a field word exactly, or as a prefix, or
// with one typo once it is long enough to make that safe. Each match contributes to a relevance
// score weighted by where it was found, and results are ordered by relevance, then by how well
// the model tests, then by downloads.
//
// Downloads are deliberately a weak signal: the count is inflated by internal fetches, so it
// breaks ties rather than driving the order.

/** A model record as the collection returns it. Only the fields search reads are named. */
export interface SearchableModel {
  id?: string;
  alias?: string;
  download_count?: number;
  manifest?: {
    name?: string;
    description?: string;
    tags?: unknown[];
    authors?: Array<{ name?: string; github_user?: string }>;
    links?: unknown[];
    status?: string;
  };
}

export interface SearchOptions {
  /** model id or alias to compatibility score, e.g. the test-reports score. Higher is better. */
  scores?: Record<string, number>;
  /** tags that must ALL be present. Several tags AND together. */
  tags?: string[];
  /** partner match: a declared link, or one of the partner's tags. */
  partnerLink?: string;
  partnerTags?: string[];
  partnerId?: string;
}

export interface Scored<T> {
  item: T;
  relevance: number;
  compatibility: number;
  downloads: number;
}

/** Statuses never shown in the public grid. */
export const HIDDEN_STATUSES = ['draft', 'in-review', 'in-revision'];

/**
 * Field weights. A name hit means more than a description hit.
 *
 * `links` is in here for a measured reason. The partner filter accepts a model that merely
 * DECLARES a partner link, while free text used to read only name, description, tags and alias.
 * That is the whole of the reported complaint that searching a partner's name finds far fewer
 * models than clicking that partner: measured on the live collection, "ilastik" as free text
 * found 10 while the ilastik partner filter found 32. Searching the links closes that gap
 * instead of leaving two answers to the same question.
 */
const WEIGHT = { name: 10, tags: 7, alias: 6, links: 5, authors: 4, description: 2 } as const;

/** How the word matched, as a multiplier on the field weight. */
const KIND = { exact: 1.0, prefix: 0.6, fuzzy: 0.3 } as const;

/** A word must be at least this long before a one-character typo is forgiven. */
export const MIN_FUZZY_LENGTH = 4;

/**
 * Add or remove one tag from the active selection.
 *
 * Here rather than inline in the grid so the behaviour can be tested: the bug it replaces was
 * a handler that returned `[tag]`, discarding whatever was already selected, which is why only
 * one tag could ever be filtered on.
 */
export function toggleTag(selected: string[], tag: string): string[] {
  return selected.includes(tag) ? selected.filter((t) => t !== tag) : [...selected, tag];
}

/**
 * A test report's alias is the model's alias behind a `test-report-` prefix, so a score map
 * built from reports must be re-keyed before the matcher can find it.
 *
 * This is a function, and tested, because getting it wrong is silent: the lookup simply misses
 * and the compatibility tier of the ranking stops contributing without any error. That happened
 * -- 185 reports all carrying a score, and 0 of 185 models finding theirs.
 */
export function reportAliasToModelAlias(alias: string): string {
  return (alias || '').replace(/^test-report-/, '');
}

export function tokenize(query: string | undefined | null): string[] {
  return (query || '')
    .toLowerCase()
    .split(/[^a-z0-9+.#]+/i)
    .map((w) => w.trim())
    .filter(Boolean);
}

/**
 * True when ONE edit turns `a` into `b`: an insert, a delete, a substitute, or a swap of two
 * neighbouring characters.
 *
 * The swap is included deliberately. Transposing two letters is the commonest typing mistake,
 * and in plain edit-distance terms it costs TWO edits, so a one-edit test without this case
 * rejects exactly the typo users make most ("nuclie" for "nuclei"). That is Damerau's
 * correction to Levenshtein rather than a loosening of the threshold: everything two genuine
 * edits apart is still refused.
 */
export function withinOneEdit(a: string, b: string): boolean {
  if (a === b) return true;
  const la = a.length;
  const lb = b.length;
  if (Math.abs(la - lb) > 1) return false;

  // One swap of adjacent characters, same length.
  if (la === lb) {
    const diff: number[] = [];
    for (let k = 0; k < la; k += 1) {
      if (a[k] !== b[k]) diff.push(k);
      if (diff.length > 2) return false;
    }
    if (diff.length === 2 && diff[1] === diff[0] + 1
        && a[diff[0]] === b[diff[1]] && a[diff[1]] === b[diff[0]]) {
      return true;
    }
  }
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < la && j < lb) {
    if (a[i] === b[j]) {
      i += 1;
      j += 1;
      continue;
    }
    edits += 1;
    if (edits > 1) return false;
    if (la === lb) {
      i += 1;
      j += 1;
    } else if (la > lb) {
      i += 1;
    } else {
      j += 1;
    }
  }
  if (i < la || j < lb) edits += 1;
  return edits <= 1;
}

/** Best match of one query word against one field's text. 0 when it does not match. */
function matchField(token: string, text: string): number {
  if (!text) return 0;
  const words = text.toLowerCase().split(/[^a-z0-9+.#]+/i).filter(Boolean);
  let best = 0;
  for (const w of words) {
    if (w === token) return KIND.exact;
    if (w.startsWith(token)) {
      best = Math.max(best, KIND.prefix);
      continue;
    }
    // A typo is only forgiven on words long enough that it is not a coincidence, and only
    // when the lengths are close, so "em" never fuzzes into half the collection.
    if (token.length >= MIN_FUZZY_LENGTH && withinOneEdit(token, w)) {
      best = Math.max(best, KIND.fuzzy);
    }
  }
  return best;
}

function fieldsOf(item: SearchableModel): Array<[keyof typeof WEIGHT, string]> {
  const m = item.manifest || {};
  const alias = (item.alias || (item.id || '').split('/').pop() || '').replace(/-/g, ' ');
  const authors = (m.authors || [])
    .map((a) => [a?.name, a?.github_user].filter(Boolean).join(' '))
    .join(' ');
  const tags = (m.tags || []).map((t) => String(t)).join(' ');
  // Links are URL-ish or "<partner>/<repo>" shaped, so the separators are split into word
  // boundaries. Without that, "ilastik" would not match "ilastik/ilastik" as a whole word.
  const links = (m.links || []).map((l) => String(l).replace(/[/:._-]+/g, ' ')).join(' ');
  return [
    ['name', m.name || ''],
    ['tags', tags],
    ['alias', alias],
    ['links', links],
    ['authors', authors],
    ['description', m.description || ''],
  ];
}

/**
 * Relevance of one record for one set of query words.
 * Returns null when any word matches nothing, which is what makes the search an AND.
 */
export function relevanceOf(item: SearchableModel, tokens: string[]): number | null {
  if (!tokens.length) return 0;
  const fields = fieldsOf(item);
  let total = 0;
  for (const token of tokens) {
    let bestForToken = 0;
    for (const [field, text] of fields) {
      const kind = matchField(token, text);
      if (kind > 0) bestForToken = Math.max(bestForToken, kind * WEIGHT[field]);
    }
    if (bestForToken === 0) return null; // every word must land somewhere
    total += bestForToken;
  }
  return total;
}

/** Does this record satisfy the tag and partner filters? */
export function passesFilters(item: SearchableModel, opts: SearchOptions): boolean {
  const m = item.manifest || {};
  const tags = (m.tags || []).map((t) => String(t).toLowerCase());
  const wanted = (opts.tags || []).map((t) => String(t).toLowerCase());
  // Several tags AND together, so selecting two narrows rather than widens.
  if (wanted.length && !wanted.every((t) => tags.includes(t))) return false;

  if (opts.partnerLink) {
    const links = (m.links || []).map((l) => String(l).toLowerCase());
    const wantLink = opts.partnerLink.toLowerCase();
    const wantTags = (opts.partnerTags && opts.partnerTags.length
      ? opts.partnerTags
      : [opts.partnerId || '']
    )
      .map((t) => String(t).toLowerCase())
      .filter(Boolean);
    if (!links.includes(wantLink) && !wantTags.some((t) => tags.includes(t))) return false;
  }
  return true;
}

/**
 * Search and rank. Order: relevance, then compatibility, then downloads, then name, so the
 * result is stable and does not shuffle between identical queries.
 */
export function searchModels<T extends SearchableModel>(
  items: T[],
  query: string | undefined | null,
  opts: SearchOptions = {},
): Array<Scored<T>> {
  const tokens = tokenize(query);
  const scores = opts.scores || {};
  const out: Array<Scored<T>> = [];

  for (const item of items) {
    if (HIDDEN_STATUSES.includes(String(item.manifest?.status))) continue;
    if (!passesFilters(item, opts)) continue;
    const relevance = relevanceOf(item, tokens);
    if (relevance === null) continue;
    const alias = item.alias || (item.id || '').split('/').pop() || '';
    out.push({
      item,
      relevance,
      compatibility: scores[alias] ?? scores[item.id || ''] ?? 0,
      downloads: Number(item.download_count) || 0,
    });
  }

  out.sort((a, b) => {
    if (b.relevance !== a.relevance) return b.relevance - a.relevance;
    if (b.compatibility !== a.compatibility) return b.compatibility - a.compatibility;
    if (b.downloads !== a.downloads) return b.downloads - a.downloads;
    const an = a.item.manifest?.name || a.item.alias || '';
    const bn = b.item.manifest?.name || b.item.alias || '';
    return String(an).localeCompare(String(bn));
  });
  return out;
}
