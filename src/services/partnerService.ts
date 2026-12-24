import { useHyphaStore } from '../store/hyphaStore';
import { HYPHA_SERVER_URL } from '../config/hypha';
import { COLLECTION_CONFIG_URL, COLLECTION_PARTNERS_PATH } from '../config/collection';

interface Partner {
  name: string;
  icon: string;
  link?: string;
  id: string;
  documentation?: string;
  git_repo?: string;
  tooltip?: string;
  /**
   * Hypha workspace the partner's resources live under, used to build the
   * `<workspace>/<id>` link a model declares to claim the partner. Absent for
   * every partner today, so callers must default it to the partner id. The
   * frontend reads it now so that adding it upstream needs no code change here.
   */
  workspace?: string;
  /**
   * Tags that identify this partner, as the partner declares them. NOT the same
   * as the id: biapy declares `["BiaPy"]`. Compare case-insensitively.
   */
  tags?: string[];
}

/**
 * One partner as both sources publish it. The two carry the SAME keys: measured
 * 2026-12-16 against the Pages config and the Hypha record, both give
 * background_image, default_type, docs, explore_button_text, icon, id, logo,
 * name, resource_types, splash_feature_list, splash_subtitle, splash_title and
 * tags. That is why one mapping serves both and neither source needs its own.
 */
interface RawPartner {
  name: string;
  icon: string;
  id: string;
  docs?: string;
  splash_subtitle?: string;
  workspace?: string;
  tags?: string[];
}

interface ManifestResponse {
  manifest: {
    documentation?: string;
    git_repo?: string;
    config: {
      docs?: string;
      partners: RawPartner[];
    };
  };
}

/** Which source the list on screen actually came from. */
export type PartnerSource = 'collection-pages' | 'hypha';

/**
 * How long to wait for the collection's published config before giving up on it
 * and reading the Hypha record instead.
 *
 * WHY A TIMEOUT AT ALL. A failed request and a hanging one are not the same
 * thing. `fetch` rejects on a refused connection or a DNS failure, so the
 * fallback runs; it does NOT reject on a host that accepts the connection and
 * then says nothing. A stalled CDN edge, a dropped route, or a network that
 * silently filters github.io leaves the promise pending for as long as the
 * browser's own connect timeout, which can be minutes, and for all of that time
 * the front page shows a loading spinner where the partner row should be. The
 * fallback cannot help, because it only runs once this settles.
 *
 * WHY FIVE SECONDS. This is a small JSON file on a CDN, fetched on the front
 * page while the rest of the page is already rendering. Waiting longer does not
 * make a stalled edge answer, and the cost of giving up early is a partner list
 * that may be a little stale, which is the fallback's whole purpose.
 */
const COLLECTION_CONFIG_TIMEOUT_MS = 5000;

const toPartner = (partner: RawPartner): Partner => ({
  name: partner.name,
  icon: partner.icon,
  id: partner.id,
  link: partner.docs,
  tooltip: partner.splash_subtitle || partner.name,
  // Passed through rather than derived. `workspace` is absent upstream
  // today; reading it here means adding it needs no code change.
  workspace: partner.workspace,
  tags: partner.tags
});

/**
 * Walk COLLECTION_PARTNERS_PATH and return the array, or null if anything along
 * the way is missing or is not what it should be.
 *
 * NULL RATHER THAN A THROW, and rather than an empty array. An empty array is a
 * valid answer meaning "this collection has no partners", and returning one for
 * a malformed document would wipe the partner row off the front page while
 * looking like a success. Null says "this source did not answer", which is what
 * sends the caller to the fallback.
 */
export const partnersFromCollectionConfig = (document: unknown): RawPartner[] | null => {
  let node: unknown = document;
  for (const key of COLLECTION_PARTNERS_PATH) {
    if (typeof node !== 'object' || node === null || !(key in (node as Record<string, unknown>))) {
      return null;
    }
    node = (node as Record<string, unknown>)[key];
  }
  if (!Array.isArray(node)) return null;
  // EVERY field RawPartner declares as required is checked, not just the id.
  // Checking the id alone was not enough: buildPartnerMap indexes each partner
  // by `name.toLowerCase()`, so one nameless entry threw a TypeError out of
  // fetchPartners, which killed the whole row AND skipped the fallback, because
  // the throw happens after this source has already been accepted. The icon is
  // the img src and alt text. A partner missing either is not usable, and the
  // point of returning null is to let the other source answer instead.
  const usable = (p: unknown): boolean =>
    !!p
    && typeof p === 'object'
    && typeof (p as RawPartner).id === 'string'
    && typeof (p as RawPartner).name === 'string'
    && typeof (p as RawPartner).icon === 'string';
  if (!node.every(usable)) return null;
  return node as RawPartner[];
};

/**
 * Index a partner list by id, by name, and by name stripped of anything that is
 * not a letter or a digit, so a model declaring "ZeroCostDL4Mic" or
 * "zerocostdl4mic" finds the same partner.
 *
 * A free function returning a new map, rather than a method writing to the
 * instance, so that a list which cannot be indexed cannot leave a half-built
 * map or a populated cache behind. The caller swaps both fields only once this
 * has returned.
 */
const buildPartnerMap = (partners: Partner[]): Map<string, Partner> => {
  const map = new Map<string, Partner>();
  for (const partner of partners) {
    map.set(partner.id.toLowerCase(), partner);
    map.set(partner.name.toLowerCase(), partner);
    const cleanName = partner.name.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (cleanName) {
      map.set(cleanName, partner);
    }
  }
  return map;
};

class PartnerService {
  private partners: Partner[] | null = null;
  private partnerMap: Map<string, Partner> | null = null;
  private fetchPromise: Promise<Partner[]> | null = null;
  private lastSource: PartnerSource | null = null;

  async fetchPartners(): Promise<Partner[]> {
    // Return cached data if available
    if (this.partners) {
      return this.partners;
    }

    // Return existing promise if a fetch is already in progress
    if (this.fetchPromise) {
      return this.fetchPromise;
    }

    // Start a new fetch
    this.fetchPromise = this.doFetch();

    try {
      // The map is built BEFORE either field is assigned, so a list that cannot
      // be indexed leaves no trace. Assigning first and indexing second meant
      // that if the map threw, the rejection propagated while `this.partners`
      // already held the bad list, and every later getAllPartners() served it
      // from a cache the failed call had populated.
      const fetched = await this.fetchPromise;
      const map = buildPartnerMap(fetched);
      this.partners = fetched;
      this.partnerMap = map;
      return fetched;
    } finally {
      this.fetchPromise = null;
    }
  }

  /**
   * The collection's published config FIRST, the Hypha record as the fallback.
   *
   * WHY THIS ORDER. A partner is added by pull request to the collection repo,
   * and the merge republishes that config to GitHub Pages. Nothing copies it
   * into the Hypha record, so the Hypha list silently lags: on 2026-12-16 Pages
   * held 14 partners and Hypha held 13, the missing one having been merged
   * hours earlier.
   *
   * WHY THE FALLBACK STAYS. GitHub Pages is a third party and this is the front
   * page. If it is unreachable, serving a slightly stale partner row is a much
   * better failure than serving none.
   */
  private async doFetch(): Promise<Partner[]> {
    const fromPages = await this.fetchFromCollectionPages();
    if (fromPages) {
      this.lastSource = 'collection-pages';
      // eslint-disable-next-line no-console
      console.info(
        `[partnerService] ${fromPages.length} partner(s) from the collection config at ${COLLECTION_CONFIG_URL}`
      );
      return fromPages.map(toPartner);
    }
    this.lastSource = 'hypha';
    return this.fetchFromHypha();
  }

  /**
   * Returns null on ANY problem rather than throwing, because every problem
   * here has the same remedy: use the other source. Distinguishing a 404 from a
   * DNS failure would change nothing a caller does.
   *
   * It deliberately does NOT touch the Hypha reachability flags. This request
   * never went near Hypha, so it is evidence about GitHub and nothing else, and
   * marking Hypha reachable on the strength of it would clear a banner that is
   * telling the truth. The banner runs its own two-leg probe for that.
   */
  private async fetchFromCollectionPages(): Promise<RawPartner[] | null> {
    // AbortController rather than AbortSignal.timeout, which jsdom does not
    // provide, so the timeout can be driven by a test as well as by a browser.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), COLLECTION_CONFIG_TIMEOUT_MS);
    try {
      const response = await fetch(COLLECTION_CONFIG_URL, { signal: controller.signal });
      if (!response.ok) {
        // eslint-disable-next-line no-console
        console.warn(
          `[partnerService] collection config returned HTTP ${response.status}, falling back to Hypha`
        );
        return null;
      }
      const partners = partnersFromCollectionConfig(await response.json());
      if (!partners) {
        // eslint-disable-next-line no-console
        console.warn(
          `[partnerService] collection config has no usable ${COLLECTION_PARTNERS_PATH.join('.')}, falling back to Hypha`
        );
        return null;
      }
      return partners;
    } catch (err) {
      // An abort arrives here as an exception like any other network failure,
      // and it is treated the same way: this source did not answer, so use the
      // other one. The message says which it was, because a timeout and a
      // refused connection point at different things when someone debugs it.
      const reason =
        controller.signal.aborted
          ? `no answer within ${COLLECTION_CONFIG_TIMEOUT_MS} ms`
          : err instanceof Error
            ? err.message
            : 'unknown error';
      // eslint-disable-next-line no-console
      console.warn(
        `[partnerService] collection config unreachable (${reason}), falling back to Hypha`
      );
      return null;
    } finally {
      // Cleared on every path, including the successful one, so a resolved
      // request does not leave a timer running for five seconds.
      clearTimeout(timer);
    }
  }

  /**
   * THE HYPHA COPY OF THE PARTNER LIST MAY BE STALE, and that is the whole
   * reason it is the fallback and not the source. Partners are added by pull
   * request to the collection repository; nothing copies a merged partner into
   * this record, so it drifts behind by however long it has been since someone
   * last updated it by hand. Measured 2026-12-16: this record held 13 partners
   * while the collection's published config held 14.
   *
   * It is read only when the collection config cannot be reached at all, and
   * the two lists are never merged. A stale row of partner logos beats an empty
   * one, which is the only reason to read it; it is not a second opinion.
   *
   * This is the partner list only. The reviewer roster is read from Hypha
   * elsewhere, where permissions are enforced, and must stay there.
   */
  private async fetchFromHypha(): Promise<Partner[]> {
    try {
      const response = await fetch(`${HYPHA_SERVER_URL}/bioimage-io/artifacts/bioimage.io`);
      if (!response.ok) {
        throw new Error(`Hypha returned HTTP ${response.status}`);
      }
      const data: ManifestResponse = await response.json();
      // Any successful round-trip to Hypha is enough to clear a stale
      // "unreachable" flag — the banner relies on this signal as well as
      // its own probe loop.
      useHyphaStore.getState().markHyphaReachable();
      // eslint-disable-next-line no-console
      console.info(
        `[partnerService] ${data.manifest.config.partners.length} partner(s) from the Hypha record (fallback)`
      );
      return data.manifest.config.partners.map(toPartner);
    } catch (err) {
      useHyphaStore.getState().markHyphaUnreachable(
        err instanceof Error ? err.message : 'Failed to fetch partners'
      );
      throw err;
    }
  }

  getPartnerByName(name: string): Partner | undefined {
    if (!this.partnerMap) return undefined;

    const searchName = name.toLowerCase();

    // Try exact match first
    let partner = this.partnerMap.get(searchName);
    if (partner) return partner;

    // Try without special characters
    const cleanName = searchName.replace(/[^a-z0-9]/g, '');
    partner = this.partnerMap.get(cleanName);
    if (partner) return partner;

    // Try partial match (search name contains partner name or vice versa)
    for (const [key, value] of this.partnerMap.entries()) {
      if (key.includes(searchName) || searchName.includes(key)) {
        return value;
      }
    }

    return undefined;
  }

  getPartnerIcon(name: string): string | undefined {
    const partner = this.getPartnerByName(name);
    return partner?.icon;
  }

  getAllPartners(): Partner[] {
    return this.partners || [];
  }

  /**
   * Which source the cached list came from, or null before the first fetch.
   * Exposed so a test can assert the fallback was really exercised rather than
   * inferring it from a list length that both sources could produce.
   */
  getLastSource(): PartnerSource | null {
    return this.lastSource;
  }

  clearCache() {
    this.partners = null;
    this.partnerMap = null;
    this.fetchPromise = null;
    this.lastSource = null;
  }
}

// Export a singleton instance
export const partnerService = new PartnerService();
export type { Partner };
