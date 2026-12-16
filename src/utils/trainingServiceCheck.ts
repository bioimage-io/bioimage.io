/**
 * Check a fine-tuning service id before the picker switches to it.
 *
 * The picker used to store whatever was typed, so a typo surfaced only later,
 * as a capabilities read or a start that failed somewhere else on the page.
 * This resolves the id the same way a training call would and asks it for its
 * capabilities, which proves three things at once: something is registered
 * under the id, it is a fine-tuning service, and it answers.
 *
 * Resolution mirrors `resolvePinnedTrainingService`: a fully qualified id
 * (`workspace/client:service`) names one client and is resolved as given; an
 * unqualified one needs a `mode`, or Hypha refuses it when two replicas serve
 * it.
 */
import { hyphaErrorText } from '../components/colab/hyphaErrorText';
import type { TrainingCapabilities } from './trainingCapabilities';

export type ServiceCheck =
  | { ok: true; gpu: string | null }
  | { ok: false; cause: 'offline' | 'not_found' | 'not_finetune' | 'denied' | 'timeout' | 'other'; message: string };

/** Long enough for a cold replica, short enough that a dead id does not hang the form. */
export const SERVICE_CHECK_TIMEOUT_MS = 15000;

/** The card a fine-tuning service reported, e.g. "Tesla T4, 15 GB", or null if it reported none. */
export function describeServiceGpu(caps: TrainingCapabilities): string | null {
  const gpus = Object.values(caps.gpus ?? {}).filter((g) => g && g.available);
  const gpu = gpus[0];
  if (!gpu) return null;
  const name = gpu.device_name || 'GPU';
  return gpu.total_mb ? `${name}, ${Math.round(gpu.total_mb / 1024)} GB` : name;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('TimeoutError: no answer')), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

export async function checkTrainingService(
  server: any,
  id: string,
  timeoutMs = SERVICE_CHECK_TIMEOUT_MS,
): Promise<ServiceCheck> {
  if (!server || typeof server.getService !== 'function') {
    return { ok: false, cause: 'offline', message: 'Not connected to the server yet. Try again in a moment.' };
  }
  const target = id.trim();
  let svc: any;
  try {
    svc = await withTimeout(
      target.includes(':') ? server.getService(target) : server.getService(target, { mode: 'random' }),
      timeoutMs,
    );
  } catch (err) {
    return failure(err);
  }
  if (!svc || typeof svc.get_training_capabilities !== 'function') {
    return { ok: false, cause: 'not_finetune', message: 'This service is running, but it is not a fine-tuning service.' };
  }
  try {
    const caps = await withTimeout<TrainingCapabilities>(svc.get_training_capabilities(), timeoutMs);
    if (!caps || !Array.isArray(caps.models)) {
      return { ok: false, cause: 'not_finetune', message: 'This service answered, but not like a fine-tuning service.' };
    }
    return { ok: true, gpu: describeServiceGpu(caps) };
  } catch (err) {
    return failure(err);
  }
}

function failure(err: unknown): ServiceCheck {
  const raw = String((err as Error)?.message ?? err ?? '');
  if (/Service not found/i.test(raw)) {
    return { ok: false, cause: 'not_found', message: 'No service with this id is running.' };
  }
  if (/permission denied|access denied|not authori[sz]ed|forbidden/i.test(raw)) {
    return { ok: false, cause: 'denied', message: 'You do not have access to this service.' };
  }
  if (/^(TimeoutError|Method call time ?out)/i.test(raw.trim())) {
    return { ok: false, cause: 'timeout', message: 'The service did not answer in time. Try again.' };
  }
  return { ok: false, cause: 'other', message: hyphaErrorText(err) };
}
