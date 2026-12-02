// The corpus the client-side model search matches against: every model, plus the per-model
// score from the test-reports collection.
//
// WHY IT IS CACHED. The search needs both lists in full for every settled query. Fetched afresh
// each time they measured 4.4 s and 9.7 s, so roughly 14 s of network per query, while the
// matching itself takes 3 to 23 ms.
//
// WHY IT IS IN ITS OWN FILE. The first version of this cache lived inline in the store and had
// two faults that a review caught, both of which are only testable if the fetching is separable
// from the store:
//
//   1. It never checked `resp.ok`. An error response cached an EMPTY corpus for the full five
//      minutes, so every search returned nothing for five minutes. Before the cache existed,
//      the next query simply retried. A cache that remembers failures is worse than no cache.
//   2. Two queries starting together both fetched, because nothing shared the in-flight work.

export interface Corpus {
  models: any[];
  scores: Record<string, number>;
  /**
   * Grid-ready cover paths from the test report, by model alias.
   *
   * WHY THESE ARE CARRIED SEPARATELY. A model's own manifest names its full-size cover
   * (`cover.png`); the report names the thumbnail the model-runner produced for a grid
   * (`cover.thumbnail.jpg`). Measured across all 185 published models: the two agree on
   * description, id_emoji and tags, and differ on covers for 66, always in that one shape.
   * The card renders the path verbatim rather than guessing a `.thumbnail` variant, so a listing
   * built from the model's manifest alone would quietly load 66 full-size images.
   *
   * Empty when the reports could not be read, which is the same degradation as `scores`: the
   * listing still works and simply uses whatever the model's manifest names.
   */
  reportCovers: Record<string, string[]>;
}

export const CORPUS_TTL_MS = 5 * 60 * 1000;

type FetchLike = (url: string) => Promise<{ ok: boolean; json: () => Promise<any> }>;

export interface CorpusLoader {
  get: () => Promise<Corpus>;
  /** Testing seam: forget everything, including any in-flight request. */
  reset: () => void;
}

export function createCorpusLoader(opts: {
  modelsUrl: string;
  scoresUrl: string;
  /** report alias to model alias, injected so this file does not import the matcher. */
  reportAliasToModelAlias: (alias: string) => string;
  fetchImpl?: FetchLike;
  now?: () => number;
  ttlMs?: number;
}): CorpusLoader {
  const doFetch: FetchLike = opts.fetchImpl || ((u: string) => fetch(u) as any);
  const now = opts.now || (() => Date.now());
  const ttl = opts.ttlMs ?? CORPUS_TTL_MS;

  let cached: { at: number; corpus: Corpus } | null = null;
  let inFlight: Promise<Corpus> | null = null;

  const load = async (): Promise<Corpus> => {
    // Both lists are independent, so they go together rather than one after the other. Serially
    // they measured 4.4 s then 9.7 s on the first query.
    const [modelsRes, scoresRes] = await Promise.allSettled([
      doFetch(opts.modelsUrl),
      doFetch(opts.scoresUrl),
    ]);

    if (modelsRes.status !== 'fulfilled' || !modelsRes.value.ok) {
      // Raise rather than cache nothing. The caller sees the failure and the next query retries.
      throw new Error('model search: could not fetch the model list');
    }
    const models = (await modelsRes.value.json()).items || [];

    // Scores are a ranking refinement, not the result set: a failure here degrades the order
    // and must not empty the page. It is still not cached as a success, so the next load
    // retries it.
    let scores: Record<string, number> = {};
    let reportCovers: Record<string, string[]> = {};
    let scoresOk = false;
    if (scoresRes.status === 'fulfilled' && scoresRes.value.ok) {
      try {
        for (const r of ((await scoresRes.value.json()).items || [])) {
          const alias = opts.reportAliasToModelAlias(r.alias || (r.id || '').split('/').pop() || '');
          const sc = Number(r.manifest?.score);
          if (alias && !Number.isNaN(sc)) scores[alias] = sc;
          // Read from the same response rather than a second request: this loop already has
          // every report manifest in hand, and the covers are one field away from the score.
          const covers = r.manifest?.covers;
          if (alias && Array.isArray(covers) && covers.length) reportCovers[alias] = covers;
        }
        scoresOk = true;
      } catch {
        scores = {};
        reportCovers = {};
      }
    }
    if (!scoresOk) {
      // eslint-disable-next-line no-console
      console.warn('model search: compatibility scores unavailable, ranking without them');
    }

    const corpus: Corpus = { models, scores, reportCovers };
    // Only a FULLY good load is remembered. A partial one is returned but not cached, so the
    // next query tries again instead of being stuck with a degraded ranking for five minutes.
    if (scoresOk) cached = { at: now(), corpus };
    return corpus;
  };

  return {
    get: () => {
      if (cached && now() - cached.at < ttl) return Promise.resolve(cached.corpus);
      if (inFlight) return inFlight; // one fetch serves everyone waiting
      inFlight = load().finally(() => { inFlight = null; });
      return inFlight;
    },
    reset: () => { cached = null; inFlight = null; },
  };
}
