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
// The base id the pin was resolved from, so changing the override discards a
// pin that belongs to the previous service rather than reusing it blindly.
const PIN_BASE_KEY = 'bioimage_pinned_training_service_base';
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
 *     doing anyway, except now over the right set. Affinity is unaffected: the
 *     first call pins a replica for the rest of the tab.
 *  4. The unqualified default, reached only when discovery has published
 *     nothing (it has not run yet, or it failed). Resolving to the app's own
 *     name is a better answer there than refusing to resolve at all, and the
 *     start button is separately gated on knowing a target, so this path is
 *     for the calls that are not a start (status polling, listing sessions).
 */
export function getEffectiveTrainingServiceId(): string {
  const override = getTrainingServiceOverride();
  if (override) return override;
  const site = getTrainingSitePreference();
  if (site && WORKER_BY_SITE[site]) return WORKER_BY_SITE[site];
  const allowed = Object.keys(WORKER_BY_SITE)
    .sort()
    .map((key) => WORKER_BY_SITE[key]);
  if (allowed.length) return allowed[Math.floor(Math.random() * allowed.length)];
  return DEFAULT_TRAINING_SERVICE_ID;
}

/** The replica currently pinned, for display. `null` before the first call. */
export function getPinnedTrainingServiceId(): string | null {
  try {
    if (window.sessionStorage.getItem(PIN_BASE_KEY) !== getEffectiveTrainingServiceId()) {
      return null;
    }
    return window.sessionStorage.getItem(PIN_KEY);
  } catch {
    return null;
  }
}

function setPin(id: string, base: string): void {
  try {
    window.sessionStorage.setItem(PIN_KEY, id);
    window.sessionStorage.setItem(PIN_BASE_KEY, base);
  } catch {
    // sessionStorage unavailable. The in-flight call still works, but the pin
    // won't survive across page navigations.
  }
}

/** Forget the pinned replica so the next call re-resolves. */
export function clearTrainingServicePin(): void {
  try {
    window.sessionStorage.removeItem(PIN_KEY);
    window.sessionStorage.removeItem(PIN_BASE_KEY);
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
    setPin(id, base);
    console.log('[resolvePinnedTrainingService] Pinned fine-tuning replica:', id);
  }
  return svc;
}
