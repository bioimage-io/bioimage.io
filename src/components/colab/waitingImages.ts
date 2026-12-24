import { syncImageManifest, syncPendingImages } from './brokerApi';
import { setShared, uploadFromFolder, useMountedFolder } from '../../store/mountedFolder';
import type { LocalImage } from './folderMemory';

/** The service calls a provider's page offline after 120 s without a call. */
export const BEAT_MS = 4000;
const AFTER_ERROR_MS = 15000;
const AFTER_FAILED_UPLOAD_MS = 30000;
/** What the service takes at most. */
const MAX_NAMES = 5000;
/**
 * A name the service takes. One it refuses would refuse the whole list, and
 * with it every other image of the folder. It looks at the name without the
 * spaces around it.
 */
const canBeSent = (stem: string) =>
  stem.length <= 200 &&
  !['', '.', '..'].includes(stem.replace(/^[\s\u0085]+|[\s\u0085]+$/g, '')) &&
  // eslint-disable-next-line no-control-regex
  !/[/\\\u0000-\u001f]/.test(stem);

/** One per page load: two tabs of one provider each have their own folder. */
const PROVIDER_ID = `p-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;

/**
 * Calls `fn` every `ms`, also in a tab in the background, where the browser
 * slows the page's own timers to one a minute. The provider's tab usually is
 * in the background. A worker's timer is not slowed.
 */
export function startTicker(ms: number, fn: () => void): () => void {
  let interval: ReturnType<typeof setInterval> | undefined;
  const plain = () => {
    if (interval === undefined) interval = setInterval(fn, ms);
  };
  if (typeof Worker === 'undefined' || typeof URL.createObjectURL !== 'function') {
    plain();
    return () => clearInterval(interval);
  }
  const url = URL.createObjectURL(
    new Blob([`setInterval(() => postMessage(0), ${ms});`], { type: 'text/javascript' }),
  );
  let worker: Worker | null = null;
  try {
    worker = new Worker(url);
    worker.onmessage = fn;
    worker.onerror = plain;
  } catch {
    plain();
  }
  return () => {
    worker?.terminate();
    URL.revokeObjectURL(url);
    clearInterval(interval);
  };
}

/**
 * Tells the annotation service which images of the mounted folder are not
 * uploaded yet, and uploads the ones somebody opens. Nothing outside the list
 * this page sent can be asked for. Returns what ends it.
 *
 * With a service that has no such call it stops at once, and the page works as
 * before: only the provider can open those images.
 */
export function shareWaitingImages(server: any, artifactId: string): () => void {
  let sent: LocalImage[] | null = null;
  let known = false;
  let ended = false;
  let quietUntil = 0;
  let beat: Promise<void> | null = null;
  const wanted: LocalImage[] = [];
  let uploading = false;
  const failedUntil = new Map<string, number>();

  const upload = async () => {
    if (uploading) return;
    uploading = true;
    try {
      while (wanted.length > 0 && !ended) {
        const item = wanted[0];
        try {
          await uploadFromFolder(artifactId, item);
          await syncImageManifest(server, artifactId).catch((err) =>
            console.warn('[waitingImages] image manifest sync failed:', err),
          );
        } catch (err) {
          console.warn(`[waitingImages] could not upload ${item.stem}:`, err);
          failedUntil.set(item.stem, Date.now() + AFTER_FAILED_UPLOAD_MS);
        }
        wanted.shift();
      }
    } finally {
      uploading = false;
    }
  };

  const call = async () => {
    const { waiting } = useMountedFolder.getState();
    if (!waiting || Date.now() < quietUntil) return;
    try {
      const names = waiting === sent ? null : waiting.map((i) => i.stem).filter(canBeSent).slice(0, MAX_NAMES);
      const answer = await syncPendingImages(server, artifactId, PROVIDER_ID, names);
      if (!answer) {
        stopTicker();
        return;
      }
      known = true;
      if (ended) return;
      sent = answer.resend ? null : waiting;
      setShared(true);
      const now = Date.now();
      for (const stem of answer.requested ?? []) {
        const item = waiting.find((i) => i.stem === stem);
        if (!item || wanted.includes(item) || (failedUntil.get(stem) ?? 0) > now) continue;
        wanted.push(item);
      }
      void upload();
    } catch (err) {
      console.warn('[waitingImages] the annotation service did not answer:', err);
      sent = null;
      quietUntil = Date.now() + AFTER_ERROR_MS;
    }
  };
  const tick = () => {
    if (ended || beat) return;
    beat = call().finally(() => {
      beat = null;
    });
  };

  const stopTicker = startTicker(BEAT_MS, tick);
  tick();

  return () => {
    ended = true;
    stopTicker();
    setShared(false);
    // After a call still on its way, or that one would list the images again.
    void (beat ?? Promise.resolve()).then(() => {
      if (!known) return;
      syncPendingImages(server, artifactId, PROVIDER_ID, []).catch(() => {
        // The page then simply counts as offline after 120 s.
      });
    });
  };
}
