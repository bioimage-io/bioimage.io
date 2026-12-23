import { useEffect, useState } from 'react';
import {
  discoverWorkersHttp,
  fetchWorkerAppsHttp,
} from '../components/bioengine/workerDiscovery';
import {
  siteOfServiceId,
  TRAINER_APP_ID,
  TRAINER_WORKSPACE,
  TRAINING_SITES,
  TrainingSitePolicy,
} from '../components/training/trainingAllowList';
import { getPublishedTrainingWorkers, publishTrainingWorkers, runsOnOneOf } from '../utils/trainingServicePin';

/**
 * The workers that are ACTUALLY serving the trainer right now, narrowed to the
 * sites allowed to receive a run.
 *
 * Discovered, not configured. `trainingAllowList.ts` says which sites may
 * receive a run; this says which of them can, today, and the picker offers the
 * intersection. The separation is what stops the page offering a site that was
 * written down once and has not existed since.
 *
 * Over HTTP, not the websocket, for two reasons. `listServices` on a workspace
 * needs list permission there, which an ordinary signed-in user does not hold
 * on `bioimage-io`; and the HTTP route needs no session at all, so the list is
 * the same whether the reader has signed in yet. This is the route the
 * BioEngine pages already use for exactly that reason, and the two helpers are
 * theirs, imported rather than re-implemented.
 */

export interface TrainingWorker {
  /**
   * The deployment's own fully qualified service id, e.g.
   * `bioimage-io/bioengine-worker-denbi-bf49d4656-7lkzb-ffe7cb01:model-finetune`.
   *
   * Fully qualified ON PURPOSE. Choosing a worker has to mean choosing a
   * worker: an unqualified id load-balances, so a run and its status polling
   * could land on different replicas, and a fine-tuning session's checkpoint
   * only exists on the replica that produced it.
   */
  serviceId: string;
  site: TrainingSitePolicy;
  /** The worker's status for the app, when it reported one. */
  status?: string;
}

/**
 * WHICH worker a run started now would go to, or null when that is not
 * knowable here.
 *
 * Shared by the picker and by the page that says "Starting on <site>", because
 * those two must not be able to disagree: a start message naming a site the
 * call will not reach is worse than no message.
 *
 * THREE ANSWERS, in the order the resolution itself uses them, so this function
 * and `getEffectiveTrainingServiceId` cannot drift: a raw override names one
 * replica; a site preference names a site whose current replica is looked up
 * here from the live list; and with neither, one worker means that worker.
 *
 * Null is honest rather than a failure. With nothing preferred and more than
 * one worker up, the resolution draws one of the ALLOW-LISTED replicas itself
 * (layer 3) and remembers that choice for the tab, so the call does reach an
 * allowed worker, but which one is not this function's to know: the draw
 * happens in `getEffectiveTrainingServiceId` and is deliberately not mirrored
 * here, so there is one place that decides and no second copy to drift from it.
 * Returning null therefore means "no single worker is named by the user", not
 * "the call load-balances over everything" (which it did before layer 3, and
 * the docstring went on saying so for a round after it stopped being true).
 *
 * A review was also right that this used to be relied on as if null meant "the
 * call reaches the one allow-listed worker", which only held while no
 * DISALLOWED replica also served the trainer.
 */
export function activeTrainingWorker(
  workers: TrainingWorker[],
  override: string | null,
  sitePreference?: string | null,
): TrainingWorker | null {
  if (override) return workers.find((w) => w.serviceId === override) ?? null;
  if (sitePreference) {
    // Looked up, never remembered. The preference holds a SITE id; which
    // replica serves it is whatever discovery just said.
    const bySite = workers.find((w) => w.site.id === sitePreference);
    if (bySite) return bySite;
  }
  return workers.length === 1 ? workers[0] : null;
}

/**
 * Every replica serving each site, by site id, in the shape the resolution
 * compares a pin against.
 *
 * EXPORTED AND PURE so the grouping can be stated directly, one call and one
 * assertion, without a mocked discovery module in the way.
 *
 * THAT IS A CONVENIENCE AND NOT THE COVERAGE. An earlier version of this
 * comment claimed the hook "cannot be mounted without a Hypha discovery
 * round-trip", and a review disproved it: `useTrainingWorkers.publishing.test.tsx`
 * mounts the hook with `workerDiscovery` mocked and measures the pin that
 * survives. That matters, because a test of this function alone says nothing
 * about the line that calls it. A mutant putting first-wins back AT THE CALL
 * SITE, publishing one-element lists so even the shape still matches, passed
 * every other case in the suite.
 *
 * ONE ENTRY PER REPLICA, not per site. The inline version kept first-wins, with
 * a comment claiming the sort in the hook made two replicas of one site resolve
 * deterministically. It does not: that sort orders by SITE only and is stable,
 * so within a site the order is whatever `discoverWorkersHttp` was handed, and
 * that applies no sort of its own. The consequence was not a wobbly choice but
 * a dropped pin, because the resolution compares a per-REPLICA pin against this
 * per-SITE map: the replica that did not win was treated as if it were outside
 * the allow-list, and a run's own replica could be abandoned mid-session.
 */
export function replicasBySite(workers: TrainingWorker[]): Record<string, string[]> {
  return workers.reduce<Record<string, string[]>>((acc, w) => {
    if (!acc[w.site.id]) acc[w.site.id] = [];
    acc[w.site.id].push(w.serviceId);
    return acc;
  }, {});
}

export interface TrainingWorkersState {
  workers: TrainingWorker[];
  loading: boolean;
  /**
   * Set when it is not known which sites accept runs: discovery failed, or no
   * site was found while some worker could not be read. The picker then says
   * so rather than "none".
   */
  error: string | null;
  /** Sites were found, but some worker could not be read, so one may be missing. */
  incomplete: boolean;
}

/** How long one read may take before the worker, or the list, counts as not answering. */
export const READ_LIMIT_MS = 20000;

class ReadLimitError extends Error {}

/** Runs one read, and gives up on it after `READ_LIMIT_MS`. */
function withLimit<T>(read: (signal: AbortSignal) => Promise<T>, outer: AbortSignal): Promise<T> {
  const inner = new AbortController();
  const stop = () => inner.abort();
  outer.addEventListener('abort', stop);
  let timer: ReturnType<typeof setTimeout>;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new ReadLimitError('The server did not answer in time.'));
      stop();
    }, READ_LIMIT_MS);
  });
  return Promise.race([read(inner.signal), limit]).finally(() => {
    clearTimeout(timer);
    outer.removeEventListener('abort', stop);
  });
}

/** How long to wait before a failed read is tried once more. */
export const RETRY_MS = 1000;

/** One read with its time limit, and one more after a failure that came quickly. */
async function readWithRetry<T>(read: (signal: AbortSignal) => Promise<T>, signal: AbortSignal): Promise<T> {
  try {
    return await withLimit(read, signal);
  } catch (err) {
    // One full wait is enough: asking a silent server again would double it.
    if (signal.aborted || err instanceof ReadLimitError) throw err;
    await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
    // The page may have been left during the pause.
    if (signal.aborted) throw err;
    return withLimit(read, signal);
  }
}

/**
 * Discover them once per mount.
 *
 * NOT cached across mounts, unlike capabilities: capabilities describe hardware
 * that does not change between two clicks, whereas which workers are up is
 * exactly the thing that does. One mount is one page view, which is a
 * reasonable freshness for a list the user is about to pick from.
 */
export function useTrainingWorkers(): TrainingWorkersState {
  const [state, setState] = useState<TrainingWorkersState>({
    workers: [],
    loading: true,
    error: null,
    incomplete: false,
  });

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    (async () => {
      try {
        const discovered = await readWithRetry((s) => discoverWorkersHttp(TRAINER_WORKSPACE, s), controller.signal);
        // One worker's apps failing must not hide the others, so the results
        // are settled rather than awaited together.
        const perWorker = await Promise.allSettled(
          discovered.map((w) =>
            readWithRetry((s) => fetchWorkerAppsHttp(w.id, TRAINER_WORKSPACE, s), controller.signal),
          ),
        );
        if (!active) return;

        // A worker that did not answer is UNKNOWN, not without a trainer.
        const unread = discovered.filter((_, i) => perWorker[i].status === 'rejected').map((w) => w.id);
        if (unread.length) console.warn('[useTrainingWorkers] could not read the apps of', unread);

        const workers: TrainingWorker[] = [];
        for (const result of perWorker) {
          if (result.status !== 'fulfilled') continue;
          for (const app of result.value) {
            // EXACTLY the trainer. The same worker also serves
            // `model-finetune-soup`, which is a different application with a
            // different API, and a prefix match would have offered it as a
            // place to send a run.
            if (app.appId !== TRAINER_APP_ID) continue;
            const site = siteOfServiceId(app.fullId);
            // Not allow-listed, or allow-listed as not accepting runs.
            if (!site || !site.trains) continue;
            if (workers.some((w) => w.serviceId === app.fullId)) continue;
            workers.push({ serviceId: app.fullId, site, status: app.status });
          }
        }
        // HAND THE RESOLUTION THE LIVE MAP. This is what turns the site
        // preference into a fully qualified id at call time, so a run reaches
        // the site the chips show and a stored preference cannot name a pod
        // that has since been replaced. Publishing it here, where discovery
        // already is, keeps the lookup synchronous everywhere else.
        //
        // EVERY REPLICA OF EACH SITE, not the first one that answered. Which
        // replica of a site a run uses is the resolution's choice, made once
        // per tab, and it needs the whole set to choose from. See
        // `replicasBySite` for what the per-site version of this cost.
        if (workers.length === 0 && unread.length > 0) {
          // Not published, for the reason given below for a failed discovery.
          setState({
            workers: [],
            loading: false,
            error: `${unread.length} of ${discovered.length} compute workers did not answer.`,
            incomplete: false,
          });
          return;
        }
        publishTrainingWorkers(replicasBySite(workers), unread);
        // SHOWN FROM THE SAME MAP A RUN IS SENT BY, which can hold more than was
        // read now: what is known of a worker that did not answer. A list of
        // its own here named one site while the run went to another.
        const shown = getPublishedTrainingWorkers().flatMap((serviceId): TrainingWorker[] => {
          const read = workers.find((w) => w.serviceId === serviceId);
          const site = siteOfServiceId(serviceId);
          return read ? [read] : site ? [{ serviceId, site, status: 'UNKNOWN' }] : [];
        });
        // Stable order, by the allow-list's own order, so the picker does not
        // reshuffle between two page views. Discovery order is Hypha's and is
        // not promised to be anything.
        shown.sort(
          (a, b) =>
            TRAINING_SITES.findIndex((s) => s.id === a.site.id) -
            TRAINING_SITES.findIndex((s) => s.id === b.site.id),
        );
        setState({
          workers: shown,
          loading: false,
          error: null,
          // A training site's worker that did not answer and is not shown.
          incomplete: unread.some(
            (id) => siteOfServiceId(id)?.trains && !shown.some((w) => runsOnOneOf(w.serviceId, [id])),
          ),
        });
      } catch (err) {
        if (!active || controller.signal.aborted) return;
        console.error('[useTrainingWorkers] discovery failed', err);
        // NOT cleared on failure. An empty map would make every call fall
        // through to the load-balanced default, which is the behaviour the
        // site preference exists to replace, and a failed poll is not news
        // that the site went away.
        setState({
          workers: [],
          loading: false,
          error:
            (err as Error)?.message ||
            'Could not read the list of workers that accept training runs.',
          incomplete: false,
        });
      }
    })();

    return () => {
      active = false;
      controller.abort();
    };
  }, []);

  return state;
}
