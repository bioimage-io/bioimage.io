import { create } from 'zustand';
import { isSessionHeld } from '../utils/sessionHold';
import { waitForConnection } from '../utils/serverPatience';
import { searchModels, reportAliasToModelAlias } from '../utils/modelSearch';
import { createCorpusLoader } from '../utils/corpusCache';
import { buildDefaultListingPage } from '../utils/defaultListingOrder';
import { hyphaWebsocketClient } from 'hypha-rpc';
// import { hRPC } from 'hypha';
import { ArtifactInfo } from '../types/artifact';
import { HYPHA_SERVER_URL } from '../config/hypha';

let pendingConnectPromise: Promise<any> | null = null;
let activeConnectKey: string | null = null;

// Guards for attemptReconnect(): one shared in-flight promise so concurrent
// callers (My Artifacts, Review, etc.) don't each fire their own reconnect,
// plus a cooldown timestamp so a burst of failures doesn't hammer the server.
let reconnectPromise: Promise<boolean> | null = null;
let lastReconnectAt = 0;
// Raised by every logout. What was started for the login before it compares
// this before it writes anything, so it can neither sign the user in again
// nor delete a login made since.
let signOuts = 0;
const RECONNECT_MAX_ATTEMPTS = 2;      // "once or twice" before logging out
const RECONNECT_RETRY_DELAY_MS = 1500; // brief backoff between the two attempts
const RECONNECT_HELD_DELAY_MS = 5000; // between attempts while something holds the session
const RECONNECT_COOLDOWN_MS = 8000;    // ignore repeat triggers within this window

// Read the cached login token, honoring its stored expiry. Mirrors
// LoginButton.getSavedToken so reconnection uses the same credential the
// initial auto-login used.
const getSavedToken = (): string | null => {
  const token = localStorage.getItem('token');
  if (token) {
    const expiry = localStorage.getItem('tokenExpiry');
    if (expiry && new Date(expiry) > new Date()) return token;
  }
  return null;
};

// Coarse websocket-connection health for the account-menu indicator.
//   connected    - live socket, RPC calls work
//   reconnecting - socket dropped, a proactive reconnect is in flight
//   disconnected - no live socket and no reconnect running (or session ended)
export type ConnectionStatus = 'connected' | 'reconnecting' | 'disconnected';

// Detach our on_disconnected handler from a server we are about to tear down
// on purpose (during a reconnect's stale-cleanup or on logout). hypha-rpc fires
// _handle_disconnected even on a clean close(1000), so without this an
// intentional disconnect would look like a dropped connection and kick off a
// spurious reconnect. Best-effort: internals may shift across hypha-rpc versions.
const detachDisconnectHandler = (server: any): void => {
  try {
    server?.rpc?._connection?.on_disconnected?.(null);
  } catch (err) {
    console.warn('Could not detach Hypha disconnect handler:', err);
  }
};


// Add a type for connection config
interface ConnectionConfig {
  server_url: string;
  token?: string;
  method_timeout?: number;
}

interface LoginConfig {
  server_url: string;
  login_callback?: (context: any) => void;
}

interface FilterOptions {
  type?: string;
  tags?: string[];
  manifest?: Record<string, string>;
  partnerLink?: string; // For keyword search by partner links (e.g., "stardist/stardist")
  partnerId?: string;   // The bare partner id, matched against tags as well as links
  partnerTags?: string[]; // Tags the partner DECLARES (biapy declares ["BiaPy"])
}

export interface HyphaState {
  client: typeof hyphaWebsocketClient | null;
  server: any;
  setServer: (server: any) => void;
  user: any;
  setUser: (user: any) => void;
  isInitialized: boolean;
  setIsInitialized: (isInitialized: boolean) => void;
  resources: ArtifactInfo[];
  setResources: (resources: ArtifactInfo[]) => void;
  resourceType: string | null;
  setResourceType: (type: string | null) => void;
  fetchResources: (page: number, searchQuery?: string, filterOptions?: FilterOptions) => Promise<void>;
  resourceTypes: string[];
  setResourceTypes: (types: string[]) => void;
  page: number;
  itemsPerPage: number;
  totalItems: number;
  setTotalItems: (total: number) => void;
  artifactManager: any;
  isConnected: boolean;
  isConnecting: boolean;
  /**
   * A saved login is waiting to be tried, or is being tried, by the header's
   * auto-login. True from page load when a token is saved, false once that
   * attempt has ENDED, success or failure, and the token is gone if it failed.
   *
   * `isConnecting` cannot stand in for it: it is false before the attempt
   * starts, and a failed connect clears it before the rejected token is
   * removed. A page that waits on a saved login reads this flag instead, so it
   * is told when the wait is over and never reads storage itself.
   */
  autoLoginPending: boolean;
  setAutoLoginPending: (pending: boolean) => void;
  // Finer-grained health for the account-menu dot. `isConnected` stays the
  // canonical boolean other code reads; this is the 3-state UI signal.
  connectionStatus: ConnectionStatus;
  setConnectionStatus: (status: ConnectionStatus) => void;
  connect: (config: ConnectionConfig, opts?: { suppressBanner?: boolean; keepSession?: boolean }) => Promise<any>;
  isLoggingIn: boolean;
  isAuthenticated: boolean;
  login: (username: string, password: string) => Promise<void>;
  isLoggedIn: boolean;
  setLoggedIn: (status: boolean) => void;
  selectedResource: ArtifactInfo | null;
  setSelectedResource: (artifact: ArtifactInfo | null) => void;
  fetchResource: (id: string, version?: string) => Promise<void>;
  isLoading: boolean;
  error: string | null;
  myArtifactsPage: number;
  myArtifactsTotalItems: number;
  reviewArtifactsPage: number;
  reviewArtifactsTotalItems: number;
  // Count of models awaiting review (status 'in-review', excluding 'in-revision').
  // Shared so the dropdown badge and the review page stay in sync.
  pendingReviewCount: number;
  refreshPendingReviewCount: () => Promise<void>;
  setPendingReviewCount: (n: number) => void;
  setMyArtifactsPage: (page: number) => void;
  setMyArtifactsTotalItems: (total: number) => void;
  setReviewArtifactsPage: (page: number) => void;
  setReviewArtifactsTotalItems: (total: number) => void;
  logout: () => Promise<void>;

  // Hypha-reachability signal. Any service that observes a fetch failure
  // calls `markHyphaUnreachable`; the global <HyphaStatusBanner /> polls
  // for recovery and calls `markHyphaReachable` when the server is back.
  // Per-section components defer their own error UI to the banner.
  isHyphaUnreachable: boolean;
  hyphaUnreachableSince: number | null;
  hyphaUnreachableMessage: string | null;
  markHyphaUnreachable: (errorMessage?: string | null) => void;
  markHyphaReachable: () => void;

  // Global error dialog. User-initiated mutations (review actions, edits,
  // uploads, deletes) whose failure has no adequate inline surface call
  // `showError` to open a single shared <ErrorDialog /> mounted at the layout
  // root. The full error text (Hypha tracebacks are multi-line) is preserved
  // so the scrollable dialog body shows the whole thing. This is distinct from
  // the reachability banner: that is for "services are down", this is for a
  // specific action the user just took failing.
  errorDialog: { title: string; subtitle?: string; message: string } | null;
  showError: (title: string, error: unknown, subtitle?: string) => void;
  clearError: () => void;
  // Reconnect using the last-used token (reads from localStorage like LoginButton).
  reconnect: () => Promise<void>;
  // Resilient reconnection for when a live RPC call fails on a stale socket.
  // Retries the cached-token connect up to twice (deduped + rate-limited); if
  // it still fails, logs the user out so the UI shows the not-logged-in state.
  // Resolves true when a live connection is available afterwards.
  attemptReconnect: () => Promise<boolean>;
}

// The corpus the client-side search matches against lives in its own module, so its failure
// behaviour is testable: see src/utils/corpusCache.ts. The first version of this was inline
// here and cached an EMPTY corpus on an error response, which blanked every search for five
// minutes.
// Which fetch is allowed to publish its results.
//
// A grid fetch is async and several can be in flight at once: type a letter, click a tag, hit
// Back. Nothing stopped an older one from finishing last and overwriting a newer one's results,
// so the page could end up showing the answer to a question the user had already moved on from.
// Seen for real: a fresh load of ?tags=electron-microscopy displayed 185 items, the unfiltered
// count, because the initial fetch resolved after the filtered one.
//
// The grid does build an AbortController, but it was never handed to this function, so nothing
// was actually cancelled. Rather than thread a signal through every call site, each fetch takes
// a ticket and only the newest ticket may write. A late reply is then harmless instead of wrong.
let latestFetchTicket = 0;

const corpusLoader = createCorpusLoader({
  modelsUrl: `${HYPHA_SERVER_URL}/bioimage-io/artifacts/bioimage.io/children?pagination=true&limit=2000&stage=false&filters=${encodeURIComponent(JSON.stringify({ type: 'model' }))}&order_by=created_at>`,
  scoresUrl: `${HYPHA_SERVER_URL}/bioimage-io/artifacts/test-reports/children?pagination=true&limit=2000&filters=${encodeURIComponent(JSON.stringify({ type: 'published-model' }))}`,
  reportAliasToModelAlias,
});

let latestFetch = 0;

export const useHyphaStore = create<HyphaState>((set, get) => ({
  client: hyphaWebsocketClient,
  server: null,
  user: null,
  isInitialized: false,
  resources: [],
  resourceType: 'model',
  resourceTypes: [],
  page: 1,
  itemsPerPage: 12,
  totalItems: 0,
  artifactManager: null,
  isConnected: false,
  isConnecting: false,
  autoLoginPending: getSavedToken() !== null,
  setAutoLoginPending: (pending: boolean) => set({ autoLoginPending: pending }),
  connectionStatus: 'disconnected',
  isLoggingIn: false,
  isAuthenticated: false,
  isLoggedIn: false,
  selectedResource: null,
  isLoading: false,
  error: null,
  isHyphaUnreachable: false,
  hyphaUnreachableSince: null,
  hyphaUnreachableMessage: null,
  markHyphaUnreachable: (errorMessage?: string | null) => set(state =>
    state.isHyphaUnreachable
      ? (errorMessage && errorMessage !== state.hyphaUnreachableMessage
          ? { hyphaUnreachableMessage: errorMessage }
          : state)
      : {
          isHyphaUnreachable: true,
          hyphaUnreachableSince: Date.now(),
          hyphaUnreachableMessage: errorMessage ?? null,
        }
  ),
  markHyphaReachable: () => set(state =>
    state.isHyphaUnreachable
      ? { isHyphaUnreachable: false, hyphaUnreachableSince: null, hyphaUnreachableMessage: null }
      : state
  ),
  errorDialog: null,
  showError: (title: string, error: unknown, subtitle?: string) => set({
    errorDialog: {
      title,
      subtitle,
      // Preserve the full error text. Hypha errors surface as Error instances
      // whose `message` carries the whole server traceback; anything else is
      // stringified so the dialog never shows an empty body.
      message:
        error instanceof Error
          ? error.message
          : typeof error === 'string'
            ? error
            : (() => {
                try {
                  return JSON.stringify(error, null, 2);
                } catch {
                  return String(error);
                }
              })(),
    },
  }),
  clearError: () => set(state => (state.errorDialog ? { errorDialog: null } : state)),
  reconnect: async () => {
    const savedToken = getSavedToken();
    // Without a valid cached credential we cannot restore the AUTHENTICATED
    // session. Connecting anonymously (token undefined) would succeed and leave
    // the user "connected but logged out" with a dead Login button (handleLogin
    // short-circuits on isConnected), recoverable only by a page refresh.
    // Instead present a clean logged-out state so the Login button works again.
    if (!savedToken) {
      set({ connectionStatus: 'disconnected' });
      await get().logout();
      return;
    }
    set({ connectionStatus: 'reconnecting' });
    // Reset dedup keys so connect() doesn't short-circuit when the WS
    // dropped but the config looks identical to the last successful run.
    activeConnectKey = null;
    pendingConnectPromise = null;
    // suppressBanner: a live-session reconnect drives the account-menu dot,
    // not the "services unreachable" banner.
    await get().connect({
      server_url: HYPHA_SERVER_URL,
      token: savedToken,
      method_timeout: 300,
    }, { suppressBanner: true });
  },
  attemptReconnect: async (): Promise<boolean> => {
    // Dedup concurrent callers onto one in-flight reconnect.
    if (reconnectPromise) return reconnectPromise;
    // Rate-limit: after a recent attempt, don't fire again; report the
    // current connection state instead so a burst of failing RPC calls
    // doesn't trigger a storm of reconnects.
    const cooldown = RECONNECT_COOLDOWN_MS - (Date.now() - lastReconnectAt);
    // A second drop right after an attempt is not left without one: nothing
    // else would try again, and the page would say "reconnecting" for good. It
    // waits for the rest of the pause. Without a login there is nothing to try.
    if (cooldown > 0 && (get().isConnected || !(isSessionHeld() || getSavedToken()))) {
      return get().isConnected;
    }

    const began = signOuts;
    const running = (async () => {
      // Show the reconnecting state as soon as an attempt actually starts.
      set({ connectionStatus: 'reconnecting' });
      try {
        if (cooldown > 0) {
          await waitForConnection(cooldown);
          // Somebody has connected meanwhile, by a login for example.
          if (get().isConnected) return true;
        }
        for (let attempt = 1; attempt <= RECONNECT_MAX_ATTEMPTS || isSessionHeld(); attempt++) {
          if (signOuts !== began) return false;
          const savedToken = getSavedToken();
          // No valid cached token -> nothing to reconnect with; fall through
          // to the logout below so the UI clearly shows "not logged in".
          if (!savedToken) break;
          try {
            // Reset dedup keys so connect() actually rebuilds the socket even
            // though the config looks identical to the last successful run.
            activeConnectKey = null;
            pendingConnectPromise = null;
            // suppressBanner: keep the websocket-drop recovery on the dot, not
            // the "services unreachable" banner (which owns the REST path).
            await get().connect({
              server_url: HYPHA_SERVER_URL,
              token: savedToken,
              method_timeout: 300,
            }, { suppressBanner: true, keepSession: isSessionHeld() });
            return true; // reconnected; connect() refreshed server + artifactManager
          } catch (err) {
            if (signOuts !== began) return false;
            console.warn(`Hypha reconnect attempt ${attempt} failed:`, err);
            if (isSessionHeld()) {
              await waitForConnection(RECONNECT_HELD_DELAY_MS);
            } else if (attempt < RECONNECT_MAX_ATTEMPTS) {
              await new Promise(resolve => setTimeout(resolve, RECONNECT_RETRY_DELAY_MS));
            }
          }
        }
        if (signOuts !== began) return false;
        // Reconnection failed (or no valid token). Log the user out and drop
        // the stale token so the app presents a clean not-logged-in state
        // instead of a stuck error.
        set({ connectionStatus: 'disconnected' });
        localStorage.removeItem('token');
        localStorage.removeItem('tokenExpiry');
        lastReconnectAt = Date.now();
        await get().logout();
        return false;
      } finally {
        // After a logout the time belongs to the next login.
        if (signOuts === began) lastReconnectAt = Date.now();
      }
    })();
    reconnectPromise = running;
    // Only its own: a logout may have cleared it, and it may be the next
    // login's by now. Not from inside the attempt: without a token that logs
    // out and ends before the line above has stored it, and the finished
    // attempt would answer every later caller.
    const forget = () => { if (reconnectPromise === running) reconnectPromise = null; };
    running.then(forget, forget);
    return running;
  },
  myArtifactsPage: 1,
  myArtifactsTotalItems: 0,
  reviewArtifactsPage: 1,
  reviewArtifactsTotalItems: 0,
  pendingReviewCount: 0,
  setServer: (server) => set({ server }),
  setConnectionStatus: (status) => set({ connectionStatus: status }),
  setUser: (user) => set({ user }),
  setIsInitialized: (isInitialized) => set({ isInitialized }),
  setResources: (resources) => set({ resources }),
  setResourceType: (type) => {
    set({ resourceType: type });
    // Automatically fetch resources when type changes
    get().fetchResources(get().page);
  },
  setResourceTypes: (types) => {
    set((state) => ({
      resourceTypes: types,
      page: 1  // Reset page to 1 when filter changes
    }));
  },
  setTotalItems: (total) => set({ totalItems: total }),
  setLoggedIn: (status: boolean) => set({ isLoggedIn: status }),
  setSelectedResource: (artifact) => set({ selectedResource: artifact }),
  connect: async (config: ConnectionConfig, opts?: { suppressBanner?: boolean; keepSession?: boolean }) => {
    const connectKey = `${config.server_url}|${config.token || ''}`;
    const currentState = get();

    if (currentState.server && currentState.isConnected && activeConnectKey === connectKey) {
      return currentState.server;
    }

    if (pendingConnectPromise) {
      return pendingConnectPromise;
    }

    set({ isConnecting: true, error: null });

    const began = signOuts;
    pendingConnectPromise = (async () => {
      try {
        const latestState = get();
        if (latestState.server && typeof latestState.server.disconnect === 'function') {
          // Detach first so this deliberate teardown doesn't trip the
          // on_disconnected handler into a spurious reconnect.
          detachDisconnectHandler(latestState.server);
          try {
            await latestState.server.disconnect();
          } catch (disconnectError) {
            console.warn('Failed to disconnect stale Hypha connection:', disconnectError);
          }
        }

        const client = hyphaWebsocketClient;
        const server = await client.connectToServer(config);

        if (!server) {
          throw new Error('Failed to connect to server');
        }

        const artifactManager = await server.getService('public/artifact-manager');

        if (signOuts !== began) {
          detachDisconnectHandler(server);
          void Promise.resolve(server.disconnect?.()).catch(() => undefined);
          throw new Error('Signed out while connecting.');
        }
        const isAuthenticated = !!config.token;

        activeConnectKey = connectKey;
        set({
          client,
          server,
          artifactManager,
          isConnected: true,
          connectionStatus: 'connected',
          isAuthenticated,
          isLoggedIn: isAuthenticated,
          user: server.config.user,
          isInitialized: true,
          isConnecting: false
        });
        // A successful websocket connect is the strongest signal that
        // Hypha is back; clear any stale unreachable flag the partner
        // fetch (or another caller) may have set.
        get().markHyphaReachable();

        // Watch for this socket dropping. hypha-rpc auto-reconnects on an
        // UNEXPECTED close, but silently gives up in backgrounded tabs once
        // its throttled token-refresh has let the reconnection token expire;
        // and it fires _handle_disconnected on a clean close. Either way we
        // want to flip the dot to reconnecting and proactively re-establish.
        try {
          const conn = (server as any)?.rpc?._connection;
          if (conn && typeof conn.on_disconnected === 'function') {
            conn.on_disconnected(() => {
              // Ignore drops from a server we've already replaced, or while a
              // connect is mid-flight (that flow owns the state).
              if (get().server !== server || get().isConnecting) return;
              if (getSavedToken()) {
                set({ isConnected: false, connectionStatus: 'reconnecting' });
                void get().attemptReconnect();
              } else {
                set({ isConnected: false, connectionStatus: 'disconnected' });
              }
            });
          }
        } catch (hookErr) {
          console.warn('Could not attach Hypha disconnect handler:', hookErr);
        }

        return server;
      } catch (error) {
        // The state belongs to what came after the logout.
        if (signOuts !== began) throw error;
        console.error('Failed to connect to Hypha:', error);
        activeConnectKey = null;
        if (opts?.keepSession) {
          // Not reachable right now, and somebody is in the middle of something. Only the
          // connection is gone: who they are and the page they are on stay as they were.
          set({ isConnected: false, isConnecting: false });
          throw error;
        }
        set({
          client: null,
          server: null,
          artifactManager: null,
          isConnected: false,
          isAuthenticated: false,
          isLoggedIn: false,
          user: null,
          isInitialized: false,
          isConnecting: false,
          error: (error instanceof Error) ? error.message : 'Connection failed'
        });
        // A live-session reconnect (suppressBanner) drives the account-menu
        // dot only; its terminal state is owned by attemptReconnect. A cold
        // connect failure still raises the "services unreachable" banner, the
        // same as a REST outage, on pages that don't hit a hard-coded endpoint.
        if (!opts?.suppressBanner) {
          set({ connectionStatus: 'disconnected' });
          get().markHyphaUnreachable(
            error instanceof Error ? error.message : 'Failed to connect to Hypha'
          );
        }
        throw error;
      } finally {
        if (signOuts === began) pendingConnectPromise = null;
      }
    })();

    return pendingConnectPromise;
  },
  fetchResources: async (page: number, searchQuery?: string, filterOptions?: FilterOptions) => {
    const ticket = ++latestFetchTicket;
    const isStale = () => ticket !== latestFetchTicket;
    set({ isLoading: true });
    try {
      console.log('Fetching resources for page:', page, searchQuery);
      const offset = (page - 1) * get().itemsPerPage;

      const resourceType = get().resourceType;
      const hasQuery = !!(searchQuery && searchQuery.trim());
      const hasFilters = !!(
        (filterOptions?.tags && filterOptions.tags.length) ||
        filterOptions?.partnerLink ||
        filterOptions?.manifest
      );

      // BROWSE MODE — the public models grid is sourced from the MODEL collection and ranked by
      // the same corpus and the same ordering the search path uses below, with each model's
      // `score` read from the test-reports collection. A card renders the report's grid-ready
      // `covers` path when the report names one, and the model's own manifest otherwise.
      //
      // THE INCLUSION RULE CHANGED HERE, deliberately, and it is invisible today. This used to
      // ask the reports collection and filter on the artifact `type: "published-model"` that
      // the model-runner sets when it writes a report (flipped on accept — see
      // ReviewArtifacts.handleAccept), so appearing in the grid REQUIRED that report to exist.
      // Membership is now every non-hidden model of type `model`, which is what search has
      // always shown. The two sets are identical as measured: 185 visible models and 185
      // published-model reports, the same 185. Where they can differ is a model accepted before
      // its report lands. It now appears, at score 0, rather than being missing from the grid
      // until the model-runner catches up, and that is the intended behaviour.
      //
      // The ordering and the slice are in utils/defaultListingOrder, so that both can be tested
      // without a store and a server.
      if (resourceType === 'model' && !hasQuery && !hasFilters) {
        // ONE CORPUS AND ONE ORDERING, the same ones the search path uses below.
        //
        // This used to ask the reports collection for a page, server-ordered by
        // `manifest.score>,manifest.metadata_completeness>`, and build each card from the
        // REPORT's manifest. That worked, and the order it produced was already score-first:
        // the premise that this path asked for newest-first was wrong, measured on the live
        // collection before this change. What was real is that the ordering existed twice and
        // the two could drift, which is what this removes.
        //
        // AND IT FIXES A REAL DEFECT, which is the part worth keeping. Ties are resolved per
        // REQUEST, so offset paging over the server's order is not a stable enumeration of the
        // collection. Walking all 16 pages of 12 as the old code did, measured today:
        //
        //     3 models came back TWICE     venomous-swan, resourceful-otter,
        //                                  self-disciplined-honeybee
        //     3 models never came back     calm-otter, serious-lobster, stupendous-blowfish
        //
        // So three published models could not be reached by browsing at all. Ranking the whole
        // corpus once and slicing it cannot do that, because the slice comes out of one list.
        //
        // WHAT ELSE CHANGES VISIBLY, measured over all 185 rather than assumed. The first page
        // holds the same 12 models, and their order differs only inside an exact tie: three
        // models share score 7.75 AND metadata completeness 0.75, and two of them swap. Across
        // the whole listing 73 of 185 positions differ, with a largest shift of 11, because the
        // two orders agree on score and disagree after it (the server used metadata
        // completeness, searchModels uses downloads then name). The sequence of SCORES is
        // byte-identical in both orders, so nothing crosses a score boundary: every move is
        // inside a tie group, of which there are 104 distinct scores across 185 models.
        //
        // COST: one request of 12 items becomes the whole corpus, 185 models plus 185 reports,
        // and is then free for the rest of the session because the corpus is cached.
        //
        // Only the no-query listing applies the report's covers, which is deliberate: the
        // search results page already uses the model's own covers today, and making it match
        // is a real improvement but a change of its own. The asymmetry is recorded here so the
        // next reader knows it is a scope boundary and not an oversight.
        const corpus = await corpusLoader.get();
        const { page, totalItems } = buildDefaultListingPage(corpus, offset, get().itemsPerPage);
        if (isStale()) return; // a newer query has started; this reply is history
        set({ resources: page, totalItems, isLoading: false });
        return;
      }

      // SEARCH MODE for models — fetch committed models and filter client-side by
      // name / description / tags AND the alias (nickname), so a model is findable
      // by its memorable id, which the server keyword index does not cover. This
      // sources from the model collection (rich data) and surfaces any published
      // model. partnerLink searches fall through to the keyword path below.
      // Partner searches take this client-side path too. They used to fall
      // through to the server keyword path, which matches the declared `links`
      // string and nothing else, and a partner whose models never declared that
      // link returned an empty page. Measured on the live collection: ZERO
      // models carry a `biapy` link and 50 carry it as a TAG, so the links-only
      // filter could not have worked for BiaPy however it was spelled.
      //
      // Nils's decision: links OR tags, accepting that a tagged model shows on a
      // partner page without having formally claimed the partner. Both halves
      // are evaluated here because Hypha cannot OR across two filter keys in one
      // query (same-key filters are AND, and a top-level $or throws), so merging
      // client-side is the only way to express it.
      // Tags go down this path too. They used to fall through to the server filter, which
      // sends them as KEYWORDS: measured, "electron-microscopy" alone and
      // "electron-microscopy,segmentation" both returned 41 models, while the number carrying
      // BOTH tags is 15. So a second tag silently did nothing. The client path ANDs them.
      const hasTags = !!(filterOptions?.tags && filterOptions.tags.length);
      if (resourceType === 'model' && (hasQuery || hasTags || filterOptions?.partnerLink)) {
        // Matching and ranking live in src/utils/modelSearch.ts so they can be tested
        // without a store or a network. See that file for why the old whole-string
        // `includes` could not match a two-word query.
        const { models, scores } = await corpusLoader.get();

        const ranked = searchModels(models, searchQuery, {
          scores,
          tags: filterOptions?.tags as string[] | undefined,
          partnerLink: filterOptions?.partnerLink,
          partnerTags: filterOptions?.partnerTags,
          partnerId: filterOptions?.partnerId,
        });
        if (isStale()) return; // a newer query has started; this reply is history
        set({
          resources: ranked.slice(offset, offset + get().itemsPerPage).map(r => r.item),
          totalItems: ranked.length,
          isLoading: false
        });
        return;
      }

      // Construct the base URL. Order by newest first; `manifest.score` was a
      // remnant of when test results lived in the artifact and is unset on
      // ~every model, so it produced an effectively-random order — dropped.
      let url = `${HYPHA_SERVER_URL}/bioimage-io/artifacts/bioimage.io/children?pagination=true&offset=${offset}&limit=${get().itemsPerPage}&stage=false&order_by=created_at>`;

      // Prepare filters object
      const filters: any = {};

      // Add type filter if resourceType is specified
      if (get().resourceType) {
        filters.type = get().resourceType;
      }

      // Add any additional manifest filters
      if (filterOptions?.manifest) {
        filters.manifest = {
          ...filters.manifest,
          ...filterOptions.manifest
        };
      }

      // Add filters to URL if any exist
      if (Object.keys(filters).length > 0) {
        url += `&filters=${encodeURIComponent(JSON.stringify(filters))}`;
      }

      // Combine search query with tags and partner links as keywords
      let keywords = [];
      if (searchQuery) {
        keywords.push(...searchQuery.split(' ').map(k => k.trim()));
      }
      if (filterOptions?.tags) {
        keywords.push(...filterOptions.tags);
      }
      // Add partner link filter as a keyword search
      // This searches for models where the links array contains the partner link (e.g., "ilastik/ilastik")
      if (filterOptions?.partnerLink) {
        keywords.push(filterOptions.partnerLink);
      }

      // Add combined keywords to URL if any exist
      if (keywords.length > 0) {
        url += `&keywords=${encodeURIComponent(keywords.join(','))}`;
      }

      const response = await fetch(url);
      const data = await response.json();

      // Hide models that aren't approved for the public zoo: drafts, those under
      // review, or sent back for revision. Everything else stays visible —
      // `published` and legacy no-status models. Deletion is a separate
      // request_deletion field (a deletion-requested model keeps its published
      // status and stays visible until an admin removes it). Hypha filters have
      // no negation operator, so this is done client-side (a handful of items).
      const HIDDEN_GRID_STATUSES = ['draft', 'in-review', 'in-revision'];
      const visibleItems = (data.items || []).filter(
        (it: any) => !HIDDEN_GRID_STATUSES.includes(it?.manifest?.status)
      );

      if (isStale()) return; // a newer query has started; this reply is history
      set({
        resources: visibleItems,
        totalItems: data.total || 0,
        isLoading: false
      });
    } catch (error) {
      console.error('Error fetching resources:', error);
      if (isStale()) return; // do not report a superseded fetch's failure over a live one
      set({
        isLoading: false,
        error: (error instanceof Error) ? error.message : 'Failed to fetch resources'
      });
    }
  },
  fetchResource: async (id: string, version?: string) => {
    latestFetch += 1;
    const thisFetch = latestFetch;
    // Somebody has gone on to another record. An answer that comes late is not for the page they are on.
    const isOutdated = () => latestFetch !== thisFetch;
    set({ isLoading: true, selectedResource: null, error: null });
    try {
      // Split on the FIRST slash only. A plain `split('/')` silently dropped
      // everything past the second segment, so a malformed id resolved to some
      // other artifact's URL instead of failing.
      const separator = id.indexOf('/');
      const workspace = separator === -1 ? 'bioimage-io' : id.slice(0, separator);
      const artifactName = separator === -1 ? id : id.slice(separator + 1);

      const url = `${HYPHA_SERVER_URL}/${workspace}/artifacts/${artifactName}` + (version ? `?version=${version}` : '');

      const response = await fetch(url);
      if (isOutdated()) return;
      if (!response.ok) {
        throw new Error(`Failed to fetch artifact: ${artifactName} ${version ? `version: ${version}` : ''}`);
      }

      const data = await response.json();
      if (isOutdated()) return;
      set({ selectedResource: data, isLoading: false });
    } catch (error) {
      if (isOutdated()) return;
      console.error('Error fetching artifact:', error);
      set({
        isLoading: false,
        error: error instanceof Error ? error.message : 'An unknown error occurred',
        selectedResource: null
      });
    }
  },
  login: async (username: string, password: string) => {
    const state = get();

    if (state.isLoggingIn || state.isAuthenticated) {
      return;
    }

    set({ isLoggingIn: true });

    try {
      const client = hyphaWebsocketClient;

      // First step: Get the token through login
      const loginConfig: LoginConfig = {
        server_url: HYPHA_SERVER_URL,
      };

      const token = await client.login(loginConfig);
      if (!token) {
        throw new Error('Login failed - no token received');
      }

      // Use the new connect function with the token
      await get().connect({
        server_url: HYPHA_SERVER_URL,
        token: token,
        method_timeout: 300
      });

      // Set both isAuthenticated and isLoggedIn to true after successful login
      set({
        isAuthenticated: true,
        isLoggedIn: true
      });

    } catch (error) {
      console.error('Login failed:', error);
      set({
        isAuthenticated: false,
        isConnected: false,
        isLoggedIn: false,
        user: null
      });
      throw error;
    } finally {
      set({ isLoggingIn: false });
    }
  },
  setMyArtifactsPage: (page) => set({ myArtifactsPage: page }),
  setMyArtifactsTotalItems: (total) => set({ myArtifactsTotalItems: total }),
  setReviewArtifactsPage: (page) => set({ reviewArtifactsPage: page }),
  setReviewArtifactsTotalItems: (total) => set({ reviewArtifactsTotalItems: total }),

  // Recount models awaiting review (status 'in-review', NOT 'in-revision').
  // Staged manifests aren't keyword-indexed, so list the staged children and read
  // each staged manifest individually (same approach the review page uses).
  refreshPendingReviewCount: async () => {
    const am = get().artifactManager;
    if (!am) return;
    try {
      const resp = await am.list({
        parent_id: 'bioimage-io/bioimage.io',
        stage: true,
        limit: 1000,
        pagination: true,
        _rkwargs: true,
      });
      const items: any[] = resp?.items ?? [];
      const reads = await Promise.all(
        items.map(async (a: any) => {
          try {
            return await am.read({ artifact_id: a.id, stage: true, _rkwargs: true });
          } catch {
            return null;
          }
        })
      );
      set({ pendingReviewCount: reads.filter((a: any) => a?.manifest?.status === 'in-review').length });
    } catch (err) {
      console.error('Error refreshing pending-review count:', err);
    }
  },
  setPendingReviewCount: (n) => set({ pendingReviewCount: n }),
  logout: async () => {
    const currentServer = get().server;
    // Signed out from here on. Closing the connection can take a while, and a
    // login made meanwhile must not be undone by it.
    signOuts += 1;
    reconnectPromise = null;
    pendingConnectPromise = null;
    activeConnectKey = null;
    set({
      client: hyphaWebsocketClient,
      server: null,
      artifactManager: null,
      isConnected: false,
      connectionStatus: 'disconnected',
      isAuthenticated: false,
      isLoggedIn: false,
      user: null,
      isInitialized: false,
      isConnecting: false,
      error: null
    });
    if (currentServer && typeof currentServer.disconnect === 'function') {
      // Detach first so this deliberate teardown doesn't trip the
      // on_disconnected handler into a spurious reconnect.
      detachDisconnectHandler(currentServer);
      try {
        await currentServer.disconnect();
      } catch (disconnectError) {
        console.warn('Failed to disconnect from Hypha during logout:', disconnectError);
      }
    }
  },
}));

// Test seam. Playwright specs stub the connection (a fake artifact manager and
// a fake user) so reviewer-only UI can be rendered deterministically without a
// live Hypha session or live collection state. CRA inlines NODE_ENV at build
// time, so this block is dead code in a production bundle and is dropped by the
// minifier.
if (process.env.NODE_ENV !== 'production') {
  (window as any).__hyphaStore = useHyphaStore;
}