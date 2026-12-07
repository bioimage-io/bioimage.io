/**
 * Resolves the fine-tuning service (`bioimage-io/model-finetune`), pinning one
 * worker replica for the duration of the browser tab, and lets the user point
 * the whole fine-tuning UI at a different service id.
 *
 * Renamed from `microSamTrainingPin.ts`: model-finetune serves both micro-sam
 * and Cellpose fine-tuning, so nothing about this module is micro-sam specific
 * any more.
 *
 * Why a pin at all
 * ----------------
 * Inference (`infer`, `compute_embedding`, `get_onnx_model`) is stateless
 * across replicas, so `microSamService.ts`'s `resolveMicroSamService`
 * deliberately re-resolves via `select:min:get_load` on every call to spread
 * load across every worker (KTH + de.NBI) that registers `model-finetune`.
 *
 * Fine-tuning is the opposite: a session's store
 * (`~/.bioengine/micro_sam_sessions/<session_id>/status.json` + checkpoint)
 * lives on the *replica's* local disk, and `list_training_sessions` only
 * returns sessions on the worker it happens to land on. With load-balanced
 * resolution, `start_training` might land on worker A while the very next
 * `get_training_status` call lands on worker B and reports "no such session"
 * (`training.get_status` returns `{status: "UNKNOWN"}` for an unknown id, it
 * does not raise). So every fine-tuning call for a given training session must
 * be pinned to the same replica, and so must `resume_session_id`, which
 * resolves against that worker's disk too.
 *
 * Session-level scope (`sessionStorage`) for the pin is intentional: training
 * and its status polling stay on the same replica across page navigations
 * within a tab, each tab gets independent load-balancing, and the pin clears
 * when the tab closes.
 *
 * The override, by contrast, lives in `localStorage`: it is a deliberate
 * choice ("train on my own deployment of the app"), and having to re-enter it
 * in every tab would be a papercut. It is always visible in the UI with a
 * reset next to it, so it cannot silently outlive its usefulness.
 */
import { MICRO_SAM_SERVICE_ID } from './microSamService';

/** The service every fine-tuning call targets unless overridden. */
export const DEFAULT_TRAINING_SERVICE_ID = MICRO_SAM_SERVICE_ID;

// Kept at the historical name so an existing tab's pin survives the rename.
const PIN_KEY = 'bioimage_pinned_microsam_training_service_id';
/**
 * The user's DECLARED TARGET at the moment the pin was taken, so changing the
 * override or the site discards a pin that belongs to the previous target
 * rather than reusing it blindly.
 *
 * IT USED TO HOLD THE RESOLVED REPLICA ID, and that broke the pin in two ways
 * a review measured. The check was `stored !== getEffectiveTrainingServiceId()`,
 * a FRESH resolution, so the pin only counted when the resolution happened to
 * come back with the same answer twice:
 *
 *   - With two or more allow-listed sites and no site named, layer 3 drew a new
 *     replica at random on every call, so the comparison failed about (N-1)/N
 *     of the time. A start landed on A and the status polling went to A or B.
 *   - On a page that does not mount discovery (the runs page), `WORKER_BY_SITE`
 *     is empty, so the fresh resolution returned the UNQUALIFIED default while
 *     the stored value was a qualified replica. The pin was discarded on every
 *     reload and the call fell through to `mode: 'random'` over EVERY replica
 *     of the app, allow-listed or not. That was a regression: while this key
 *     held the constant default, a reload kept its pin.
 *
 * So it holds the target the USER chose, which does not move when discovery
 * state does. It still drops the pin when the target really changes, including
 * from another tab, because both inputs live in `localStorage`.
 */
const PIN_BASE_KEY = 'bioimage_pinned_training_service_base';
/**
 * The site layer 3 picked for this tab when the user named none.
 *
 * A SITE id, never a replica id, for the same reason `SITE_KEY` holds one: a
 * pod name must not outlive its pod. Session-scoped, so each tab gets its own
 * draw and the choice dies with the tab.
 */
const AUTO_SITE_KEY = 'bioimage_training_auto_site';
const OVERRIDE_KEY = 'bioimage_training_service_override';
/**
 * The SITE the user picked, by site id, never by replica id.
 *
 * A review found the first version of the site chips writing the chosen
 * worker's fully qualified id into the OVERRIDE above, which is
 * `bioimage-io/bioengine-worker-denbi-<replicaset>-<pod>-<suffix>:model-finetune`.
 * That is a Kubernetes pod name with no expiry attached, so one ordinary click
 * pinned one pod for good: after a restart or a redeploy the stored id names
 * nothing, the chips show "running on a service set under Advanced" to someone
 * who only ever clicked a chip, and the start call throws on a dead id.
 *
 * So what persists is the site ('denbi'), and the replica is looked up fresh
 * from discovery every time through `WORKER_BY_SITE` below. A pod id now
 * cannot outlive the pod.
 */
const SITE_KEY = 'bioimage_training_site';

type Listener = () => void;
const listeners = new Set<Listener>();

/**
 * Which replica currently serves each allow-listed site, by site id.
 *
 * IN MEMORY ON PURPOSE, and this is the other half of the fix above. It is
 * published by discovery (`useTrainingWorkers`) and is therefore always as
 * fresh as the last `list_services` call. Persisting it would reintroduce
 * exactly the stale-pod-id defect that the site key exists to avoid, and
 * there is nothing to persist anyway: a reload re-runs discovery.
 */
let WORKER_BY_SITE: Record<string, string> = {};

/**
 * Tell this module which replica serves each site right now.
 *
 * Deliberately does NOT notify listeners. This is a derived fact arriving from
 * discovery, not a user's choice, and waking every picker on each poll would
 * re-render the UI on a timer. The notification belongs to
 * `setTrainingSitePreference` and `setTrainingServiceOverride`, which are the
 * two things a person actually does.
 */
export function publishTrainingWorkers(bySite: Record<string, string>): void {
  WORKER_BY_SITE = { ...bySite };
}

/** Subscribe to training-target changes so every mounted picker re-reads. */
export function subscribeTrainingTarget(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The user's custom service id, or `null` when the default is in use. */
export function getTrainingServiceOverride(): string | null {
  try {
    const value = window.localStorage.getItem(OVERRIDE_KEY);
    return value && value.trim() ? value.trim() : null;
  } catch {
    return null;
  }
}

/**
 * Point the fine-tuning UI at another service id. Pass `null` (or an empty
 * string) to go back to the default.
 *
 * Always drops the replica pin: the old pin names a client of the *previous*
 * service, so reusing it would silently keep training where it was.
 */
export function setTrainingServiceOverride(id: string | null): void {
  const next = id && id.trim() ? id.trim() : null;
  try {
    if (next) window.localStorage.setItem(OVERRIDE_KEY, next);
    else window.localStorage.removeItem(OVERRIDE_KEY);
  } catch {
    // localStorage unavailable (private mode, embedded contexts). The
    // override then only applies to calls made before the next reload.
  }
  clearTrainingServicePin();
  listeners.forEach((listener) => listener());
}

/** The site the user picked, by site id, or `null` for no preference. */
export function getTrainingSitePreference(): string | null {
  try {
    const value = window.localStorage.getItem(SITE_KEY);
    return value && value.trim() ? value.trim() : null;
  } catch {
    return null;
  }
}

/**
 * Send training runs to a named SITE. Pass `null` to go back to no preference.
 *
 * Drops the replica pin for the same reason the override does: the old pin
 * names a replica of the previous site, so keeping it would silently train
 * where the user just said not to.
 */
export function setTrainingSitePreference(id: string | null): void {
  const next = id && id.trim() ? id.trim() : null;
  try {
    if (next) window.localStorage.setItem(SITE_KEY, next);
    else window.localStorage.removeItem(SITE_KEY);
  } catch {
    // localStorage unavailable. The choice then lasts until the next reload.
  }
  clearTrainingServicePin();
  listeners.forEach((listener) => listener());
}

/**
 * The id `resolvePinnedTrainingService` will resolve.
 *
 * THREE LAYERS, most specific first, and the middle one is what makes the
 * allow-list more than decoration. A review found that with no override the
 * resolution fell through to the unqualified `bioimage-io/model-finetune` with
 * `mode: 'random'`, which picks among EVERY replica serving that app in the
 * workspace, allow-listed or not. So the page could say "Starting on
 * Berzelius" while the call landed somewhere else, and the chips were correct
 * only by the coincidence of there being exactly one replica.
 *
 *  1. The developer override, a raw id typed under Advanced. Always wins.
 *  2. The current replica of the preferred site, looked up from discovery.
 *     Resolves to one named client, so `mode` never applies and the run goes
 *     where the UI says it goes.
 *  3. A replica of SOME allow-listed site, when the user has named none. This
 *     layer is the one the review's fix actually turns on. Naming no site is
 *     the ordinary case (nobody has to click a chip), so without it the
 *     allow-list would still be decoration for most users: the fall-through
 *     below picks among EVERY replica serving the app, allow-listed or not.
 *     Random among the allowed ones, which is what the unqualified name was
 *     doing anyway, except now over the right set.
 *
 *     DRAWN ONCE PER TAB, not once per call. A review measured that drawing on
 *     every call cost exactly the affinity this whole module exists to provide:
 *     16 of 20 follow-up calls after a start reached the other replica. The
 *     choice is remembered as a SITE in `AUTO_SITE_KEY` and re-resolved through
 *     discovery, so it follows a restart the way a named site does and still
 *     cannot pin a dead pod. It is redrawn only when the remembered site stops
 *     having a replica.
 *  4. The unqualified default, reached only when discovery has published
 *     nothing (it has not run yet, or it failed). Resolving to the app's own
 *     name is a better answer there than refusing to resolve at all, and the
 *     start button is separately gated on knowing a target, so this path is
 *     for the calls that are not a start (status polling, listing sessions).
 *
 * NOT A PURE GETTER, despite the name: layer 3 WRITES the drawn site to
 * `sessionStorage` the first time it draws, and it is called on every
 * resolution, including ones that end up using an existing pin. That is the
 * mechanism of "drawn once per tab" rather than an accident, but a caller
 * expecting a read-only accessor should know the first call has an effect.
 */
export function getEffectiveTrainingServiceId(): string {
  const override = getTrainingServiceOverride();
  if (override) return override;
  const site = getTrainingSitePreference();
  if (site && WORKER_BY_SITE[site]) return WORKER_BY_SITE[site];
  const sites = Object.keys(WORKER_BY_SITE).sort();
  if (sites.length) {
    const remembered = readAutoSite();
    if (remembered && WORKER_BY_SITE[remembered]) return WORKER_BY_SITE[remembered];
    const picked = sites[Math.floor(Math.random() * sites.length)];
    writeAutoSite(picked);
    return WORKER_BY_SITE[picked];
  }
  return DEFAULT_TRAINING_SERVICE_ID;
}

function readAutoSite(): string | null {
  try {
    const value = window.sessionStorage.getItem(AUTO_SITE_KEY);
    return value && value.trim() ? value.trim() : null;
  } catch {
    // sessionStorage unavailable. Layer 3 then redraws per call, which is the
    // old behaviour: worse affinity, but still inside the allow-list.
    return null;
  }
}

function writeAutoSite(site: string): void {
  try {
    window.sessionStorage.setItem(AUTO_SITE_KEY, site);
  } catch {
    // ignore, see readAutoSite
  }
}

/**
 * The target the USER declared, as a key the pin can be compared against.
 *
 * Deliberately independent of discovery and of any replica id: it answers "has
 * the person changed where training should go", and nothing else. That is the
 * only question `PIN_BASE_KEY` was ever meant to answer, and keying it on a
 * resolved replica made it answer "did the resolution come back the same twice",
 * which is a different and much shakier question.
 */
function getTrainingTargetKey(): string {
  const override = getTrainingServiceOverride();
  if (override) return `override:${override}`;
  const site = getTrainingSitePreference();
  if (site) return `site:${site}`;
  return 'auto';
}

/**
 * Is a stored pin still a replica this target is allowed to use?
 *
 * THE DECLARED TARGET IS NOT ENOUGH ON ITS OWN, and a review measured why. The
 * base key answers "has the person changed where training should go", which is
 * exactly what it should answer, but a pin can become wrong without the person
 * changing anything: it can have been taken BEFORE discovery published.
 *
 * That is the ordinary path, not an edge case. `useTrainingCapabilities` mounts
 * ahead of `useTrainingWorkers`, and the landing page, the runs page, the runs
 * panel and the dataset overview never mount discovery at all. So layer 4 runs
 * with an empty `WORKER_BY_SITE`, resolves the unqualified app name with
 * `mode: 'random'` over EVERY replica serving it, allow-listed or not, and
 * `setPin` stores that replica under the `auto` (or `site:<x>`) base. Discovery
 * then publishes, the base still matches, and the start reuses a replica that
 * was never in the allow-list. Measured at 300 trials: a start landed off the
 * allow-list 103 times with no site named, and with 'berzelius' named it landed
 * off Berzelius 186 times while the page said "Starting on Berzelius".
 *
 * So this is the R3-1 defect one layer down: the resolver was fixed and the pin
 * carried the old behaviour forward.
 *
 * The check is deliberately scoped so it cannot undo the two fixes above it:
 *
 *  - An OVERRIDE is the user naming a replica outright. The allow-list is not
 *    theirs to apply to it.
 *  - An EMPTY map means discovery has published nothing, so there is no
 *    allow-list to check against. Dropping the pin here is precisely the
 *    runs-page regression a review already refused: that page never mounts
 *    discovery, so every reload would discard its pin.
 *  - A NAMED site narrows to that one site's current replica, because "the pin
 *    is in the allow-list" is too weak when the user has said which site.
 */
function isPinWithinTarget(pinned: string): boolean {
  if (getTrainingServiceOverride()) return true;
  const sites = Object.keys(WORKER_BY_SITE);
  if (!sites.length) return true;
  const site = getTrainingSitePreference();
  if (site) return WORKER_BY_SITE[site] === pinned;
  return sites.map((key) => WORKER_BY_SITE[key]).indexOf(pinned) !== -1;
}

/** The replica currently pinned, for display. `null` before the first call. */
export function getPinnedTrainingServiceId(): string | null {
  try {
    if (window.sessionStorage.getItem(PIN_BASE_KEY) !== getTrainingTargetKey()) {
      return null;
    }
    const pinned = window.sessionStorage.getItem(PIN_KEY);
    if (!pinned) return null;
    return isPinWithinTarget(pinned) ? pinned : null;
  } catch {
    return null;
  }
}

function setPin(id: string): void {
  try {
    window.sessionStorage.setItem(PIN_KEY, id);
    window.sessionStorage.setItem(PIN_BASE_KEY, getTrainingTargetKey());
  } catch {
    // sessionStorage unavailable. The in-flight call still works, but the pin
    // won't survive across page navigations.
  }
}

/**
 * Forget the pinned replica so the next call re-resolves.
 *
 * Also forgets layer 3's remembered site, because the two are one decision:
 * after the user clears a preference, keeping the previous automatic draw would
 * send the run to a site they have just stopped asking for.
 */
export function clearTrainingServicePin(): void {
  try {
    window.sessionStorage.removeItem(PIN_KEY);
    window.sessionStorage.removeItem(PIN_BASE_KEY);
    window.sessionStorage.removeItem(AUTO_SITE_KEY);
  } catch {
    // ignore
  }
}

/**
 * Resolve a fine-tuning service handle, pinning the worker replica for the
 * rest of this tab's session. Hypha service handles can expire mid-session, so
 * callers should call this *per RPC* rather than caching the returned handle.
 *
 * A fully qualified override (`<workspace>/<client>:model-finetune`) resolves
 * to exactly that replica, so the pin is a no-op for it. An unqualified one
 * still gets pinned, which is what makes session affinity hold either way.
 *
 * @param server  An already-connected hypha-rpc server proxy.
 * @returns       The remote service proxy from ``server.getService``.
 * @throws        Re-throws the underlying ``getService`` error when no
 *                replica can be found.
 */
export async function resolvePinnedTrainingService(server: any): Promise<any> {
  if (!server || typeof server.getService !== 'function') {
    throw new Error('resolvePinnedTrainingService: invalid server proxy');
  }
  const base = getEffectiveTrainingServiceId();
  const pinned = getPinnedTrainingServiceId();
  if (pinned) {
    try {
      return await server.getService(pinned);
    } catch (err) {
      console.warn(
        '[resolvePinnedTrainingService] Pinned id no longer reachable, re-resolving:',
        (err as Error)?.message || err,
      );
      clearTrainingServicePin();
    }
  }
  // `mode` only means anything for an unqualified name, where more than one
  // replica can answer. A fully qualified id (`workspace/client:service`)
  // already names one client, so it is resolved as given.
  const svc = base.includes(':')
    ? await server.getService(base)
    : await server.getService(base, { mode: 'random' });
  const id = (svc && (svc as any).id) as string | undefined;
  if (id) {
    setPin(id);
    console.log('[resolvePinnedTrainingService] Pinned fine-tuning replica:', id);
  }
  return svc;
}
