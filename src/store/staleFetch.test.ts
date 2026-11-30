// A slow earlier fetch must not overwrite a faster later one.
//
// The grid can have several fetches in flight: type a letter, click a tag, press Back. Nothing
// stopped an older one finishing last and publishing its results over a newer one's, so the page
// could show the answer to a question the user had already left. It was seen for real: a fresh
// load of `?tags=electron-microscopy` displayed 185 items, the UNFILTERED count, because the
// initial fetch resolved after the filtered one.
//
// The grid builds an AbortController but never hands it to the store, so nothing was cancelled.
// The store now gives each fetch a ticket and only the newest may write.
import { useHyphaStore } from './hyphaStore';

const items = (n: number, tag: string) =>
  Array.from({ length: n }, (_, i) => ({
    id: `bioimage-io/m${i}-${tag}`,
    manifest: { name: `${tag} ${i}`, status: 'published', tags: [tag] },
  }));

/** A fetch whose delay depends on the URL, so the call order and the RESOLVE order differ. */
function fetchWithDelays(plan: Array<{ match: string; delayMs: number; total: number; tag: string }>) {
  return jest.fn(async (url: string) => {
    const hit = plan.find((p) => String(url).includes(p.match));
    const { delayMs, total, tag } = hit || { delayMs: 0, total: 0, tag: 'none' };
    await new Promise((r) => setTimeout(r, delayMs));
    return {
      ok: true,
      json: async () => ({ items: items(Math.min(total, 12), tag), total }),
    } as any;
  });
}

describe('a superseded fetch cannot publish its results', () => {
  const realFetch = global.fetch;
  afterEach(() => { global.fetch = realFetch; });

  test('the SLOW first query loses to the fast second one', async () => {
    // First call asks for everything and takes 150 ms. Second asks for a filter and takes 10 ms.
    // Without the guard the first would land last and leave 185 on screen.
    global.fetch = fetchWithDelays([
      { match: 'FIRST', delayMs: 150, total: 185, tag: 'all' },
      { match: 'SECOND', delayMs: 10, total: 41, tag: 'filtered' },
    ]) as any;

    const store = useHyphaStore.getState();
    useHyphaStore.setState({ resourceType: 'FIRST' as any });
    const slow = store.fetchResources(1);
    // Let the first get underway, then supersede it.
    await new Promise((r) => setTimeout(r, 20));
    useHyphaStore.setState({ resourceType: 'SECOND' as any });
    const fast = store.fetchResources(1);

    await Promise.all([slow, fast]);
    await new Promise((r) => setTimeout(r, 250)); // well past the slow one's 150 ms

    expect(useHyphaStore.getState().totalItems).toBe(41);
  });

  test('CONTROL a single fetch still publishes, so the guard is not blocking everything', async () => {
    global.fetch = fetchWithDelays([
      { match: 'SECOND', delayMs: 5, total: 41, tag: 'filtered' },
    ]) as any;
    useHyphaStore.setState({ resourceType: 'SECOND' as any, totalItems: 0 });
    await useHyphaStore.getState().fetchResources(1);
    await new Promise((r) => setTimeout(r, 50));
    expect(useHyphaStore.getState().totalItems).toBe(41);
  });
});
