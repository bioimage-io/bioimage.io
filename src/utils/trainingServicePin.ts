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
import { siteOfServiceId, TRAINER_APP_ID } from '../components/training/trainingAllowList';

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
/**
 * WHICH REPLICA of the resolved site this tab uses, when the site has more
 * than one.
 *
 * A replica id, which every other persisted key here deliberately refuses to
 * hold, so the reason this one may is worth stating. The objection to storing a
 * replica is that a pod name must not OUTLIVE its pod: `SITE_KEY` and
 * `AUTO_SITE_KEY` are read back after a restart, so a pod id in either of them
 * names nothing and the call throws on a dead id.
 *
 * This value is never trusted on its own. It is used only when it is still a
 * MEMBER of the resolved site's currently published replica list, so a replica
 * that has gone away is redrawn on the first resolution after discovery stops
 * listing it. It is also session-scoped, so it dies with the tab rather than
 * persisting across reloads the way a site preference does.
 *
 * Its job is affinity WITHIN a site, which is the same job layer 3's remembered
 * site does ACROSS sites: a fine-tuning session's checkpoint exists only on the
 * replica that produced it, so a status poll that drifts to the other replica of
 * one site answers UNKNOWN for a run that is in fact progressing.
 */
const AUTO_REPLICA_KEY = 'bioimage_training_auto_replica';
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
 * EVERY replica currently serving each allow-listed site, by site id.
 *
 * IN MEMORY ON PURPOSE, and this is the other half of the fix above. It is
 * published by discovery (`useTrainingWorkers`) and is therefore always as
 * fresh as the last `list_services` call. Persisting it would reintroduce
 * exactly the stale-pod-id defect that the site key exists to avoid, and
 * there is nothing to persist anyway: a reload re-runs discovery.
 *
 * A LIST PER SITE, and it held one id per site until a review pointed out what
 * that costs. The allow-list is per SITE; a pin is per REPLICA. Comparing the
 * pin against one id per site means that when a site runs two replicas, the one
 * that is not in the map is treated as if it were outside the allow-list
 * entirely: a VALID pin on the run's own replica is discarded, the next
 * resolution moves to the other replica, and the status poll answers UNKNOWN
 * for a session whose checkpoint lives on the replica it just left.
 *
 * Every site runs exactly one replica today, so that is hardening against a
 * second replica being added rather than a live fault. What made it worth doing
 * now is that the failure is silent and reads as a trainer bug rather than a
 * routing one.
 */
let WORKER_BY_SITE: Record<string, string[]> = {};

/**
 * Tell this module which replicas serve each site right now.
 *
 * Deliberately does NOT notify listeners. This is a derived fact arriving from
 * discovery, not a user's choice, and waking every picker on each poll would
 * re-render the UI on a timer. The notification belongs to
 * `setTrainingSitePreference` and `setTrainingServiceOverride`, which are the
 * two things a person actually does.
 *
 * Normalises rather than storing what it was handed, for two reasons that are
 * both about a later reader not having to know discovery's habits:
 *
 *  - A SITE WITH NO REPLICA IS NOT A SITE. `Object.keys(WORKER_BY_SITE).length`
 *    is how the rest of this module asks "has discovery published anything
 *    yet", and a key mapping to an empty list would answer yes while offering
 *    nothing to resolve, so layer 3 would pick that site and return
 *    `undefined`. Such keys are dropped.
 *  - DUPLICATES AND BLANKS ARE DROPPED. A duplicate would double one replica's
 *    share of the within-site draw, and a blank would resolve to an id
 *    `getService` cannot use.
 *
 * THE ORDER IS LEFT ALONE, which was a decision and not an omission. An earlier
 * version of this sorted each list, on the reasoning that discovery's order
 * within a site is whatever Hypha returned (`discoverWorkersHttp` applies no
 * sort, and the stable sort in `useTrainingWorkers` orders only by site) and a
 * canonical set means nothing can come to depend on it. The mutation harness
 * showed what that actually bought: with the list sorted, a test cannot tell
 * "any replica of the site is honoured" from "the first listed replica is
 * honoured", because the pinned id happened to sort first. A mutant that
 * reduced the check back to the first element survived, with nothing red.
 * Nothing downstream reads position, so keeping the order given costs nothing
 * and lets the reported sequence be reproduced as reported.
 */
export function publishTrainingWorkers(
  bySite: Record<string, string[]>,
  /** Workers whose app list could not be read, by worker id. What they serve is unknown, not gone. */
  unreadWorkers: readonly string[] = [],
): void {
  const next: Record<string, string[]> = {};
  Object.keys(bySite).forEach((site) => {
    const replicas: string[] = [];
    (bySite[site] || []).forEach((id) => {
      const trimmed = typeof id === 'string' ? id.trim() : '';
      if (trimmed && replicas.indexOf(trimmed) === -1) replicas.push(trimmed);
    });
    if (replicas.length) next[site] = replicas;
  });
  // What was known about a worker that did not answer this time stays known:
  // the replicas published before, and the one a run is pinned to, which after
  // a reload is all there is. It goes into THE MAP, under its own site, and not
  // past the checks on it: the site choice and the allow-list then apply to it
  // like to any other replica, and the page, which shows this map, cannot name
  // one site while the run goes to another.
  // The pin can name another app, one set by hand under Advanced: not a trainer.
  const pin = getPinnedTrainingServiceId();
  const pinned = pin?.endsWith(`:${TRAINER_APP_ID}`) ? pin : null;
  [...allPublishedReplicas(), ...(pinned ? [pinned] : [])].forEach((id) => {
    const site = siteOfServiceId(id);
    if (!site || !site.trains || !runsOnOneOf(id, unreadWorkers)) return;
    if ((next[site.id] || []).indexOf(id) === -1) next[site.id] = [...(next[site.id] || []), id];
  });
  WORKER_BY_SITE = next;
}

/** Every replica a run may go to right now, which is what the page must show. */
export function getPublishedTrainingWorkers(): string[] {
  return allPublishedReplicas();
}

/** `workspace/client:service` to `workspace/client`. */
const clientOf = (id: string): string => id.split(':')[0];

/**
 * Whether a service runs on one of these workers. A worker's apps connect as
 * `<worker client>-<suffix>`, so its own client id is the start of theirs.
 */
export function runsOnOneOf(serviceId: string, workers: readonly string[]): boolean {
  const client = clientOf(serviceId);
  return workers.some((w) => client === clientOf(w) || client.startsWith(`${clientOf(w)}-`));
}

/** The replicas serving one site right now, or an empty list. */
function replicasOfSite(site: string): string[] {
  return WORKER_BY_SITE[site] || [];
}

/**
 * Every published replica, across every site.
 *
 * Written as a loop rather than `Object.values(...).flat()` on purpose: this
 * file is compiled for the browsers in the project's browserslist, and
 * `Array.prototype.flat` is an instance method that react-scripts does not
 * polyfill.
 */
function allPublishedReplicas(): string[] {
  const out: string[] = [];
  Object.keys(WORKER_BY_SITE).forEach((site) => {
    WORKER_BY_SITE[site].forEach((id) => out.push(id));
  });
  return out;
}

/**
 * Which replica of `site` this tab resolves to, remembered for the tab.
 *
 * Returns null when the site has no replica published, which is how both
 * callers below distinguish "this site cannot serve a run right now" from a
 * resolved id, rather than returning `undefined` and letting it reach
 * `getService`.
 *
 * The remembered replica is honoured ONLY while it is still listed for this
 * site. That one condition carries three cases at once: a replica that was
 * replaced by a restart is redrawn, a remembered replica belonging to a
 * different site (another tab changed the preference, which lives in
 * `localStorage`) is not reused, and a site that shrinks back to one replica
 * resolves to the survivor.
 *
 * The first draw is RANDOM rather than the first listed replica, for the same
 * reason layer 3 draws a site at random: taking `replicas[0]` everywhere would
 * send every tab's runs to one replica, so adding a second replica to a site
 * would add capacity that nothing ever reaches.
 */
function chooseReplica(site: string): string | null {
  const replicas = replicasOfSite(site);
  if (!replicas.length) return null;
  const remembered = readAutoReplica();
  if (remembered && replicas.indexOf(remembered) !== -1) return remembered;
  const picked = replicas[Math.floor(Math.random() * replicas.length)];
  writeAutoReplica(picked);
  return picked;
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
 *  2. A current replica of the preferred site, looked up from discovery.
 *     Resolves to one named client, so `mode` never applies and the run goes
 *     where the UI says it goes. When the site publishes more than one replica,
 *     `chooseReplica` draws one and remembers it for the tab, so naming a site
 *     does not cost the affinity that naming nothing gets from layer 3.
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
 * `sessionStorage` the first time it draws, layer 2 and layer 3 both write the
 * drawn REPLICA, and it is called on every resolution, including ones that end
 * up using an existing pin. That is the mechanism of "drawn once per tab"
 * rather than an accident, but a caller expecting a read-only accessor should
 * know the first call has an effect.
 */
export function getEffectiveTrainingServiceId(): string {
  const override = getTrainingServiceOverride();
  if (override) return override;
  const site = getTrainingSitePreference();
  if (site) {
    const atNamedSite = chooseReplica(site);
    if (atNamedSite) return atNamedSite;
  }
  const sites = Object.keys(WORKER_BY_SITE).sort();
  if (sites.length) {
    const remembered = readAutoSite();
    if (remembered) {
      const atRememberedSite = chooseReplica(remembered);
      if (atRememberedSite) return atRememberedSite;
    }
    const picked = sites[Math.floor(Math.random() * sites.length)];
    writeAutoSite(picked);
    const atPickedSite = chooseReplica(picked);
    if (atPickedSite) return atPickedSite;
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

function readAutoReplica(): string | null {
  try {
    const value = window.sessionStorage.getItem(AUTO_REPLICA_KEY);
    return value && value.trim() ? value.trim() : null;
  } catch {
    // sessionStorage unavailable. The replica is then redrawn per call within
    // the resolved site, which is worse affinity but still inside the
    // allow-list, exactly as for the site above.
    return null;
  }
}

function writeAutoReplica(id: string): void {
  try {
    window.sessionStorage.setItem(AUTO_REPLICA_KEY, id);
  } catch {
    // ignore, see readAutoReplica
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
 *  - A NAMED site narrows to that site's current replicas, because "the pin is
 *    in the allow-list" is too weak when the user has said which site.
 *
 * MEMBERSHIP, NOT IDENTITY, and that is this function's own fix. It used to
 * compare the pin against ONE id per site, so a site's second replica was
 * indistinguishable from a replica outside the allow-list: the pin on the
 * replica that is actually running the session was discarded, and the status
 * poll moved to the other replica, which answers UNKNOWN for a session whose
 * checkpoint it does not have. The allow-list is per site and a pin is per
 * replica, so the comparison has to be "is this one of that site's replicas".
 */
function isPinWithinTarget(pinned: string): boolean {
  if (getTrainingServiceOverride()) return true;
  const sites = Object.keys(WORKER_BY_SITE);
  if (!sites.length) return true;
  const site = getTrainingSitePreference();
  if (site) return replicasOfSite(site).indexOf(pinned) !== -1;
  return allPublishedReplicas().indexOf(pinned) !== -1;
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
 * Also forgets layer 3's remembered site AND the remembered replica, because
 * the three are one decision: after the user clears a preference, keeping the
 * previous automatic draw would send the run to a site they have just stopped
 * asking for, and keeping the remembered replica would do the same one level
 * down. Leaving the replica behind would be harmless but confusing rather than
 * wrong, since it is only ever used while it is still listed for the resolved
 * site, and that is a property worth not having to rely on here.
 */
export function clearTrainingServicePin(): void {
  try {
    window.sessionStorage.removeItem(PIN_KEY);
    window.sessionStorage.removeItem(PIN_BASE_KEY);
    window.sessionStorage.removeItem(AUTO_SITE_KEY);
    window.sessionStorage.removeItem(AUTO_REPLICA_KEY);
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
