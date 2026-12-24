/**
 * What the model runner's status line says while it is starting up.
 *
 * The panel used to show one sentence, "Initializing ImageJ.JS...", from the first moment of the
 * setup until both halves of it were done. That was the only thing a user saw for 93.5 s on a cold
 * cache at 1.5 Mbit/s, with no indication that the model itself was long since ready, that the
 * wait was for a third-party viewer, or that it was progressing at all.
 *
 * Kept as a pure function so the wording can be read and tested without a browser.
 */

/**
 * After this many seconds of waiting, add the sentence about a slow connection. Before it, a
 * normal fast load would be telling everyone about a problem they do not have.
 */
export const SLOW_LOAD_HINT_AFTER_SECONDS = 20;

/**
 * After this many seconds the page offers to load the viewer again. A normal start takes 8 to 25 s.
 * On a slow connection a healthy first load takes longer than this, so the page only offers it and
 * does not say that anything failed. Loading again is cheap: the viewer's own page keeps the files
 * that have arrived.
 */
export const VIEWER_RETRY_AFTER_SECONDS = 45;

interface ViewerWait {
  /** The model half of the setup has finished. */
  modelReady: boolean;
  /** How long the viewer has been loading, in whole seconds. */
  viewerWaitSeconds: number;
  /** The viewer gave up. Nothing goes on until it is loaded again. */
  viewerFailed?: boolean;
}

export const offersViewerRetry = (wait: ViewerWait): boolean =>
  wait.modelReady && (!!wait.viewerFailed || wait.viewerWaitSeconds >= VIEWER_RETRY_AFTER_SECONDS);

export const runnerStartupStatus = (wait: ViewerWait): string => {
  if (!wait.modelReady) {
    return 'Connecting to the model runner and loading the image viewer.';
  }
  if (wait.viewerFailed) {
    return 'The model is ready, but the image viewer did not load. Run unlocks when the viewer arrives.';
  }

  const elapsed = wait.viewerWaitSeconds > 0
    ? `Loading the image viewer, ${wait.viewerWaitSeconds}s so far.`
    : 'Loading the image viewer.';

  // "About a minute" was wrong and the measurements say so: at 1.5 Mbit/s Run unlocked 73 to 95 s
  // after the click. A user told to expect a minute would read 90 s as a hang.
  const hint = wait.viewerWaitSeconds >= SLOW_LOAD_HINT_AFTER_SECONDS
    ? ' A first load can take a minute and a half on a slow connection. It is faster afterwards.'
    : '';

  // In view, because a browser may stop a frame of another site that is not. And short, because
  // this text stands above the viewer and pushes it down.
  return `The model is ready. ${elapsed} Run unlocks when the viewer arrives. Keep it in view until then.${hint}`;
};
