// The cases a review named for the corpus cache, including the regression it caught: an error
// response used to be cached, so one failed fetch emptied every search for five minutes.
import { createCorpusLoader } from './corpusCache';

const okBody = (items: any[]) => ({ ok: true, json: async () => ({ items }) });
const failBody = () => ({ ok: false, json: async () => ({}) });

const MODELS = [{ alias: 'affable-shark', manifest: { name: 'Nuclei' } }];
const REPORTS = [{ alias: 'test-report-affable-shark', manifest: { score: 7 } }];

const strip = (a: string) => a.replace(/^test-report-/, '');

function loaderWith(responses: Array<(url: string) => any>) {
  let call = 0;
  const urls: string[] = [];
  const fetchImpl = async (url: string) => {
    urls.push(url);
    const r = responses[Math.min(call, responses.length - 1)];
    if (url.includes('reports')) { /* same handler decides */ }
    const out = r(url);
    if (url.includes('reports')) call += 1; // advance once per PAIR
    return out;
  };
  return {
    urls,
    loader: createCorpusLoader({
      modelsUrl: 'https://x/models',
      scoresUrl: 'https://x/reports',
      reportAliasToModelAlias: strip,
      fetchImpl: fetchImpl as any,
    }),
  };
}

describe('a good load is cached, and scores are re-keyed', () => {
  test('second call makes no further requests', async () => {
    const { loader, urls } = loaderWith([(u) => (u.includes('reports') ? okBody(REPORTS) : okBody(MODELS))]);
    const a = await loader.get();
    const after1 = urls.length;
    const b = await loader.get();
    expect(a.models).toHaveLength(1);
    expect(a.scores['affable-shark']).toBe(7); // the prefix was stripped
    expect(b).toBe(a);
    expect(urls.length).toBe(after1); // nothing fetched the second time
  });
});

describe('a FAILURE is never cached', () => {
  test('a failed model fetch raises, and the NEXT call fetches again and succeeds', async () => {
    // The regression: the old inline cache stored `models = []` on an error response, so every
    // search returned nothing for the full five minutes instead of the next query retrying.
    let attempt = 0;
    const urls: string[] = [];
    const fetchImpl = async (url: string) => {
      urls.push(url);
      if (url.includes('reports')) return okBody(REPORTS) as any;
      attempt += 1;
      return (attempt === 1 ? failBody() : okBody(MODELS)) as any;
    };
    const loader = createCorpusLoader({
      modelsUrl: 'https://x/models',
      scoresUrl: 'https://x/reports',
      reportAliasToModelAlias: strip,
      fetchImpl: fetchImpl as any,
    });

    await expect(loader.get()).rejects.toThrow(/could not fetch/);
    const corpus = await loader.get(); // must retry, not serve a cached empty
    expect(corpus.models).toHaveLength(1);
  });

  test('CONTROL an empty-but-OK response IS cached, so this is about failure and not emptiness', async () => {
    let calls = 0;
    const fetchImpl = async (url: string) => {
      calls += 1;
      return (url.includes('reports') ? okBody(REPORTS) : okBody([])) as any;
    };
    const loader = createCorpusLoader({
      modelsUrl: 'https://x/models',
      scoresUrl: 'https://x/reports',
      reportAliasToModelAlias: strip,
      fetchImpl: fetchImpl as any,
    });
    await loader.get();
    const after = calls;
    await loader.get();
    expect(calls).toBe(after); // a legitimately empty collection is still a good answer
  });

  test('a failed SCORE fetch still returns models, and is not cached', async () => {
    let scoreCalls = 0;
    const fetchImpl = async (url: string) => {
      if (url.includes('reports')) { scoreCalls += 1; return (scoreCalls === 1 ? failBody() : okBody(REPORTS)) as any; }
      return okBody(MODELS) as any;
    };
    const loader = createCorpusLoader({
      modelsUrl: 'https://x/models',
      scoresUrl: 'https://x/reports',
      reportAliasToModelAlias: strip,
      fetchImpl: fetchImpl as any,
    });
    const first = await loader.get();
    expect(first.models).toHaveLength(1);   // the page still works
    expect(first.scores).toEqual({});       // just without ranking help
    const second = await loader.get();      // not cached, so it retries
    expect(second.scores['affable-shark']).toBe(7);
  });
});

describe('two queries starting together share one fetch', () => {
  test('a concurrent pair makes one round of requests, not two', async () => {
    let calls = 0;
    const fetchImpl = async (url: string) => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 20));
      return (url.includes('reports') ? okBody(REPORTS) : okBody(MODELS)) as any;
    };
    const loader = createCorpusLoader({
      modelsUrl: 'https://x/models',
      scoresUrl: 'https://x/reports',
      reportAliasToModelAlias: strip,
      fetchImpl: fetchImpl as any,
    });
    const [a, b] = await Promise.all([loader.get(), loader.get()]);
    expect(a).toBe(b);
    expect(calls).toBe(2); // one models + one reports, not four
  });
});

describe('the TTL expires', () => {
  test('after the window it fetches again', async () => {
    let calls = 0;
    let clock = 1000;
    const fetchImpl = async (url: string) => {
      calls += 1;
      return (url.includes('reports') ? okBody(REPORTS) : okBody(MODELS)) as any;
    };
    const loader = createCorpusLoader({
      modelsUrl: 'https://x/models',
      scoresUrl: 'https://x/reports',
      reportAliasToModelAlias: strip,
      fetchImpl: fetchImpl as any,
      now: () => clock,
      ttlMs: 1000,
    });
    await loader.get();
    const after = calls;
    clock += 1500;
    await loader.get();
    expect(calls).toBeGreaterThan(after);
  });
});

// The default model listing orders through this corpus instead of asking the server for a page
// of reports, so the report's grid-ready covers have to survive the trip.
describe('report covers are carried alongside the scores', () => {
  test('a cover named by the report is exposed under the MODEL alias', async () => {
    const reports = [{
      alias: 'test-report-affable-shark',
      manifest: { score: 7, covers: ['cover.thumbnail.jpg'] },
    }];
    const { loader } = loaderWith([(url: string) =>
      okBody(url.includes('reports') ? reports : MODELS)]);
    const corpus = await loader.get();
    // keyed by the model alias, not the report alias, or the card cannot find it
    expect(corpus.reportCovers).toEqual({ 'affable-shark': ['cover.thumbnail.jpg'] });
    expect(corpus.scores).toEqual({ 'affable-shark': 7 });
  });

  test('a report with no covers contributes no entry, so the model manifest is used as is', async () => {
    const { loader } = loaderWith([(url: string) =>
      okBody(url.includes('reports') ? REPORTS : MODELS)]);
    const corpus = await loader.get();
    expect(corpus.reportCovers).toEqual({});
  });

  test('an empty covers array is not an entry either', async () => {
    const reports = [{ alias: 'test-report-affable-shark', manifest: { score: 7, covers: [] } }];
    const { loader } = loaderWith([(url: string) =>
      okBody(url.includes('reports') ? reports : MODELS)]);
    expect((await loader.get()).reportCovers).toEqual({});
  });

  // The degradation has to match `scores`: a listing that cannot read the reports still works
  // and simply uses whatever the model's own manifest names.
  test('a failed report fetch leaves covers empty rather than undefined', async () => {
    const { loader } = loaderWith([(url: string) =>
      url.includes('reports') ? failBody() : okBody(MODELS)]);
    const corpus = await loader.get();
    expect(corpus.reportCovers).toEqual({});
    expect(corpus.models).toHaveLength(1);
  });
});
