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
 * Null has one meaning and it is honest: with no override the call resolves the
 * unqualified `bioimage-io/model-finetune`, which load-balances. With exactly
 * one worker serving it that IS that worker; with several, nothing here knows
 * which will answer, so nothing is claimed.
 */
export function activeTrainingWorker(
  workers: TrainingWorker[],
  override: string | null,
): TrainingWorker | null {
  if (override) return workers.find((w) => w.serviceId === override) ?? null;
  return workers.length === 1 ? workers[0] : null;
}

export interface TrainingWorkersState {
  workers: TrainingWorker[];
  loading: boolean;
  /** Set when discovery failed. The picker then says so rather than "none". */
  error: string | null;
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
  });

  useEffect(() => {
    const controller = new AbortController();
    let active = true;

    (async () => {
      try {
        const discovered = await discoverWorkersHttp(TRAINER_WORKSPACE, controller.signal);
        // One worker's apps failing must not hide the others, so the results
        // are settled rather than awaited together.
        const perWorker = await Promise.allSettled(
          discovered.map((w) =>
            fetchWorkerAppsHttp(w.id, TRAINER_WORKSPACE, controller.signal),
          ),
        );
        if (!active) return;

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
        // Stable order, by the allow-list's own order, so the picker does not
        // reshuffle between two page views. Discovery order is Hypha's and is
        // not promised to be anything.
        workers.sort(
          (a, b) =>
            TRAINING_SITES.findIndex((s) => s.id === a.site.id) -
            TRAINING_SITES.findIndex((s) => s.id === b.site.id),
        );
        setState({ workers, loading: false, error: null });
      } catch (err) {
        if (!active || controller.signal.aborted) return;
        console.error('[useTrainingWorkers] discovery failed', err);
        setState({
          workers: [],
          loading: false,
          error:
            (err as Error)?.message ||
            'Could not read the list of workers that accept training runs.',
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
