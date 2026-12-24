import type { DatasetIndex, ImageUrl } from '../colab/brokerApi';

/**
 * Images that wait in a folder mounted in the provider's browser. They are
 * part of the dataset for an annotator, but uploaded only when somebody opens
 * one: the page asks the broker, the broker tells the provider's page, and that
 * page uploads the image.
 */

/** Where to read an image that is there. */
type ReadyUrl = Exclude<ImageUrl, { kind: 'pending' }>;

export type WaitingReason = 'offline' | 'late' | 'busy' | 'stopped';

export class WaitingImageError extends Error {
  constructor(readonly reason: WaitingReason, message: string) {
    super(message);
    this.name = 'WaitingImageError';
  }
}

const OFFLINE = "This image is on the provider's computer, which is not connected now. Try again later.";
const OFFLINE_MINE = 'This image is not uploaded yet. Mount the folder again on the dataset page to open it.';
const LATE = "The image has not arrived from the provider's computer. Try again in a moment.";
const LATE_MINE = 'The image has not been uploaded. Keep the dataset page with the mounted folder open, then try again.';

const BUSY = 'You are waiting for several images already. Try again when one of them has arrived.';

export const WAITING_TEXT = "Getting this image from the provider's computer...";

/** How often to look, and when to stop. */
const POLL_MS = 2000;
/** The page that uploads it may be in the background, where a browser slows it
 *  to about one call a minute. */
const GIVE_UP_MS = 100_000;

interface Service {
  getImageUrl: (stem: string) => Promise<ImageUrl>;
  requestPendingImage: (stem: string) => Promise<{ state: 'pending' | 'uploaded'; online: boolean }>;
}

/**
 * The image's url, once the image is there. Asks for it when it waits, and
 * looks again until it has arrived. `onWaiting` is called once if it has to
 * wait. Throws a `WaitingImageError` that says what to do when it will not come.
 */
export async function imageUrlWhenHere(
  service: Service,
  stem: string,
  { isManager, signal, onWaiting, pollMs = POLL_MS, giveUpMs = GIVE_UP_MS }: {
    /** Whether the caller could be the provider, who can do something about it. */
    isManager: () => boolean;
    signal: AbortSignal;
    onWaiting: () => void;
    pollMs?: number;
    giveUpMs?: number;
  },
): Promise<ReadyUrl> {
  let url = await service.getImageUrl(stem);
  if (url.kind !== 'pending') return url;
  const offline = () => new WaitingImageError('offline', isManager() ? OFFLINE_MINE : OFFLINE);
  if (!url.online) throw offline();
  try {
    if (!(await service.requestPendingImage(stem)).online) throw offline();
  } catch (err) {
    if (/too_many_requests/.test(String((err as Error)?.message))) throw new WaitingImageError('busy', BUSY);
    throw err;
  }
  onWaiting();
  const deadline = Date.now() + giveUpMs;
  for (;;) {
    await pause(pollMs, signal);
    if (signal.aborted) throw new WaitingImageError('stopped', 'This image is not uploaded yet.');
    try {
      url = await service.getImageUrl(stem);
      if (url.kind !== 'pending') return url;
      if (!url.online) throw offline();
    } catch (err) {
      // The service may have been restarted and hear from the provider's page
      // again in a few seconds. Only time tells that apart from a real fault.
      if (err instanceof WaitingImageError || Date.now() >= deadline) throw err;
    }
    if (Date.now() >= deadline) throw new WaitingImageError('late', isManager() ? LATE_MINE : LATE);
  }
}

const pause = (ms: number, signal: AbortSignal) => new Promise<void>((resolve) => {
  if (signal.aborted) { resolve(); return; }
  const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
  const timer = setTimeout(done, ms);
  signal.addEventListener('abort', done);
});

export type NextImage =
  | { stem: string }
  | { none: 'empty' | 'waiting' | 'done'; message: string; total: number; annotated: number };

const images = (n: number) => `${n} image${n === 1 ? '' : 's'}`;

/**
 * The next image this person has not annotated for this label: one that is
 * uploaded, at random, else one that waits on a connected computer. Without
 * any, what to tell them.
 */
export function nextImage(index: DatasetIndex, label: string, random: () => number = Math.random): NextImage {
  const mine = index.my_annotations[label] ?? {};
  const waiting = index.pending_images ?? [];
  const pick = (stems: string[]) => {
    const open = stems.filter((stem) => !mine[stem]);
    return open.length > 0 ? { stem: open[Math.floor(random() * open.length)] } : null;
  };
  const found = pick(index.images.map((i) => i.stem)) ?? pick(waiting.filter((w) => w.online).map((w) => w.stem));
  if (found) return found;

  const counts = { total: index.images.length + waiting.length, annotated: Object.keys(mine).length };
  // A visitor is told only how many wait.
  const offline = waiting.length || index.pending_count || 0;
  if (offline > 0) {
    const verb = offline === 1 ? 'is' : 'are';
    const done = index.images.length > 0 ? `You have annotated every uploaded image for "${label}". ` : '';
    return {
      ...counts,
      none: 'waiting',
      message: `${done}${images(offline)} ${verb} on the provider's computer, not uploaded yet. ${
        index.pending_images ? 'It is not connected now.' : 'Log in to open them.'}`,
    };
  }
  if (index.images.length === 0) return { ...counts, none: 'empty', message: 'This dataset has no images yet.' };
  return { ...counts, none: 'done', message: `You have annotated all ${images(index.images.length)} for "${label}".` };
}
