/**
 * Where the partner list comes from.
 *
 * The rule under test, from the owner's ruling: the collection's published
 * config is the SOURCE OF TRUTH. The Hypha record is read only when the
 * collection config cannot be used at all, and the two are never merged.
 *
 * "Never merged" is the clause most likely to be broken by a well-meaning
 * later change, so it is asserted directly: a Pages list and a Hypha list that
 * share no ids, and the result must be exactly one of them.
 */
import { partnerService, partnersFromCollectionConfig } from './partnerService';
import { COLLECTION_CONFIG_URL, COLLECTION_PARTNERS_PATH } from '../config/collection';

jest.mock('../store/hyphaStore', () => ({
  useHyphaStore: {
    getState: () => ({
      markHyphaReachable: jest.fn(),
      markHyphaUnreachable: jest.fn(),
    }),
  },
}));

const pagesPartners = [
  { id: 'zero', name: 'ZeroCostDL4Mic', icon: 'zero.png', docs: 'https://example.invalid/zero' },
  { id: 'morphographx', name: 'MorphoGraphX', icon: 'mx.png', splash_subtitle: 'Tissue imaging' },
];

const hyphaPartners = [
  { id: 'onlyinhypha', name: 'Only In Hypha', icon: 'h.png' },
];

const collectionDocument = (partners: unknown) => ({
  collection_template: { config: { partners } },
});

const hyphaDocument = { manifest: { config: { partners: hyphaPartners } } };

const jsonResponse = (body: unknown) => ({ ok: true, status: 200, json: async () => body });

/**
 * A host that accepts the connection and then says nothing, which is NOT the
 * same as one that fails. `pages: undefined` above throws, so the fallback runs
 * straight away; this one never settles on its own. A real fetch behaves
 * exactly like this: it rejects such a request only when its signal aborts, so
 * the mock rejects only on abort too.
 */
const HANGS = Symbol('a request that is accepted and never answered');

/** Route each URL to its own answer, so neither source can stand in for the other. */
const routeFetch = (opts: { pages?: unknown; hypha?: unknown }) => {
  const fetchMock = jest.fn(async (url: string, init?: { signal?: AbortSignal }) => {
    if (url === COLLECTION_CONFIG_URL) {
      if (opts.pages === undefined) throw new Error('simulated network failure');
      if (opts.pages === HANGS) {
        return new Promise((_resolve, reject) => {
          const fail = () => {
            const err = new Error('The operation was aborted.');
            err.name = 'AbortError';
            reject(err);
          };
          if (init?.signal?.aborted) fail();
          init?.signal?.addEventListener('abort', fail);
        });
      }
      if (typeof opts.pages === 'function') return (opts.pages as () => any)();
      return jsonResponse(opts.pages);
    }
    if (opts.hypha === undefined) throw new Error('hypha unreachable');
    return jsonResponse(opts.hypha);
  });
  (global as any).fetch = fetchMock;
  return fetchMock;
};

describe('partnersFromCollectionConfig', () => {
  it('reads the list at collection_template.config.partners', () => {
    expect(COLLECTION_PARTNERS_PATH).toEqual(['collection_template', 'config', 'partners']);
    expect(partnersFromCollectionConfig(collectionDocument(pagesPartners))).toHaveLength(2);
  });

  it('refuses a document whose path is missing, rather than returning an empty list', () => {
    expect(partnersFromCollectionConfig({})).toBeNull();
    expect(partnersFromCollectionConfig({ collection_template: {} })).toBeNull();
    expect(partnersFromCollectionConfig({ collection_template: { config: {} } })).toBeNull();
  });

  it('refuses a partners value that is not an array', () => {
    expect(partnersFromCollectionConfig(collectionDocument({ zero: {} }))).toBeNull();
    expect(partnersFromCollectionConfig(collectionDocument('zero,fiji'))).toBeNull();
    expect(partnersFromCollectionConfig(collectionDocument(null))).toBeNull();
  });

  it('refuses a list holding an entry with no id, since it could not be indexed or linked', () => {
    expect(partnersFromCollectionConfig(collectionDocument([{ name: 'No id' }]))).toBeNull();
    expect(partnersFromCollectionConfig(collectionDocument([null]))).toBeNull();
  });

  it('refuses an entry with no name, which the partner map indexes by', () => {
    // One good entry alongside the bad one, so this cannot pass by rejecting
    // every list. The name is what buildPartnerMap lowercases, and reading it
    // off an entry that has none used to throw out of fetchPartners and take
    // the whole row with it instead of falling back.
    expect(
      partnersFromCollectionConfig(
        collectionDocument([
          { id: 'a', name: 'A', icon: 'a.png' },
          { id: 'noname', icon: 'x.png' },
        ])
      )
    ).toBeNull();
    expect(
      partnersFromCollectionConfig(collectionDocument([{ id: 'a', name: 42, icon: 'a.png' }]))
    ).toBeNull();
  });

  it('refuses an entry with no icon, which is the img src and the alt text', () => {
    expect(
      partnersFromCollectionConfig(
        collectionDocument([
          { id: 'a', name: 'A', icon: 'a.png' },
          { id: 'noicon', name: 'No icon' },
        ])
      )
    ).toBeNull();
  });

  it('accepts a genuinely empty list, which means a collection with no partners', () => {
    expect(partnersFromCollectionConfig(collectionDocument([]))).toEqual([]);
  });
});

describe('partnerService.fetchPartners', () => {
  beforeEach(() => {
    partnerService.clearCache();
    jest.restoreAllMocks();
    jest.spyOn(console, 'info').mockImplementation(() => {});
    jest.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('uses the collection config when it answers', async () => {
    routeFetch({ pages: collectionDocument(pagesPartners), hypha: hyphaDocument });
    const partners = await partnerService.fetchPartners();
    expect(partners.map((p) => p.id)).toEqual(['zero', 'morphographx']);
    expect(partnerService.getLastSource()).toBe('collection-pages');
  });

  it('never merges the two lists', async () => {
    routeFetch({ pages: collectionDocument(pagesPartners), hypha: hyphaDocument });
    const partners = await partnerService.fetchPartners();
    // The Hypha list shares no id with the Pages list, so a merge would show.
    expect(partners.map((p) => p.id)).not.toContain('onlyinhypha');
    expect(partners).toHaveLength(2);
  });

  it('does not even request Hypha while the collection config is answering', async () => {
    const fetchMock = routeFetch({ pages: collectionDocument(pagesPartners), hypha: hyphaDocument });
    await partnerService.fetchPartners();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe(COLLECTION_CONFIG_URL);
  });

  it('falls back to Hypha when the collection config is unreachable', async () => {
    routeFetch({ pages: undefined, hypha: hyphaDocument });
    const partners = await partnerService.fetchPartners();
    expect(partners.map((p) => p.id)).toEqual(['onlyinhypha']);
    expect(partnerService.getLastSource()).toBe('hypha');
  });

  it('falls back to Hypha when the collection config is accepted but never answers', async () => {
    // THE CASE THAT A FAILED REQUEST DOES NOT COVER. route.abort and a thrown
    // fetch both settle, so the fallback runs; a stalled CDN edge settles
    // nothing, and without a timeout fetchPartners stays pending for as long
    // as the browser allows while the front page shows a spinner.
    jest.useFakeTimers();
    try {
      routeFetch({ pages: HANGS, hypha: hyphaDocument });
      const pending = partnerService.fetchPartners();

      // Pending before the timeout, so the assertion below is about the
      // timeout firing and not about the request having quietly failed.
      let settled = false;
      pending.then(
        () => {
          settled = true;
        },
        () => {
          settled = true;
        }
      );
      await Promise.resolve();
      expect(settled).toBe(false);

      jest.advanceTimersByTime(5000);
      const partners = await pending;
      expect(partners.map((p) => p.id)).toEqual(['onlyinhypha']);
      expect(partnerService.getLastSource()).toBe('hypha');
    } finally {
      jest.useRealTimers();
    }
  });

  it('falls back to Hypha when one collection partner has no name, and caches nothing', async () => {
    routeFetch({
      pages: collectionDocument([
        { id: 'a', name: 'A', icon: 'a.png' },
        { id: 'noname', icon: 'x.png' },
      ]),
      hypha: hyphaDocument,
    });
    const partners = await partnerService.fetchPartners();
    expect(partners.map((p) => p.id)).toEqual(['onlyinhypha']);
    expect(partnerService.getLastSource()).toBe('hypha');
    // The rejected list must not survive in the cache. It used to: the field
    // was assigned before the map was built, so the throw left the bad list
    // behind for every later reader.
    expect(partnerService.getAllPartners().map((p) => p.id)).toEqual(['onlyinhypha']);
  });

  it('leaves the cache empty when the list it fetched cannot be indexed', async () => {
    // THE HYPHA LIST IS NOT VALIDATED, deliberately: it is our own record, and
    // the Pages validation exists to choose between two sources, which does not
    // apply once the fallback is the only one left. So this is the path where
    // an unindexable list can still reach buildPartnerMap, and it is what pins
    // the ordering: build the map first, assign the cache only if that worked.
    routeFetch({ pages: undefined, hypha: { manifest: { config: { partners: [{ id: 'bad' }] } } } });
    await expect(partnerService.fetchPartners()).rejects.toThrow(TypeError);
    // The failed call must not have populated the cache on its way out.
    expect(partnerService.getAllPartners()).toEqual([]);
  });

  it('falls back to Hypha on a non-200 from the collection config', async () => {
    // THE 404 BODY IS A VALID COLLECTION DOCUMENT ON PURPOSE. With an empty
    // body this case passes whether or not the status is checked, because the
    // empty body fails to parse and sends it to the fallback anyway. Measured:
    // deleting the `response.ok` guard left all 13 cases green until this body
    // was made parseable. A GitHub Pages 404 really does serve a body, so a
    // service that ignores the status can serve its contents.
    routeFetch({
      pages: () => ({
        ok: false,
        status: 404,
        json: async () => collectionDocument([{ id: 'from404', name: 'From A 404', icon: 'x.png' }]),
      }),
      hypha: hyphaDocument,
    });
    const partners = await partnerService.fetchPartners();
    expect(partners.map((p) => p.id)).toEqual(['onlyinhypha']);
    expect(partners.map((p) => p.id)).not.toContain('from404');
    expect(partnerService.getLastSource()).toBe('hypha');
  });

  it('falls back to Hypha on a malformed collection config', async () => {
    routeFetch({ pages: { collection_template: { config: {} } }, hypha: hyphaDocument });
    const partners = await partnerService.fetchPartners();
    expect(partners.map((p) => p.id)).toEqual(['onlyinhypha']);
    expect(partnerService.getLastSource()).toBe('hypha');
  });

  it('maps docs to link and splash_subtitle to tooltip from the collection config', async () => {
    routeFetch({ pages: collectionDocument(pagesPartners), hypha: hyphaDocument });
    const partners = await partnerService.fetchPartners();
    const zero = partners.find((p) => p.id === 'zero');
    const mx = partners.find((p) => p.id === 'morphographx');
    expect(zero?.link).toBe('https://example.invalid/zero');
    expect(mx?.tooltip).toBe('Tissue imaging');
    // No splash_subtitle, so the tooltip falls back to the name.
    expect(zero?.tooltip).toBe('ZeroCostDL4Mic');
  });

  it('propagates the failure when BOTH sources are down, rather than showing an empty row', async () => {
    routeFetch({ pages: undefined, hypha: undefined });
    await expect(partnerService.fetchPartners()).rejects.toThrow();
  });
});
