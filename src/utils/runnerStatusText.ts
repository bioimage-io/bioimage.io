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

export const runnerStartupStatus = (opts: {
  /** The model half of the setup has finished. */
  modelReady: boolean;
  /** How long the viewer has been loading, in whole seconds. */
  viewerWaitSeconds: number;
}): string => {
  if (!opts.modelReady) {
    return 'Connecting to the model runner and loading the image viewer.';
  }

  const elapsed = opts.viewerWaitSeconds > 0
    ? `Loading the image viewer, ${opts.viewerWaitSeconds}s so far.`
    : 'Loading the image viewer.';

  // "About a minute" was wrong and the measurements on this branch say so: at 1.5 Mbit/s Run
  // unlocked 73 to 95 s after the click across every saved pass. A minute and a half is the
  // honest figure, and a user told to expect a minute would read 90 s as a hang.
  const hint = opts.viewerWaitSeconds >= SLOW_LOAD_HINT_AFTER_SECONDS
    ? ' A first load takes a minute and a half or so on a slow connection, and is much faster afterwards.'
    : '';

  return `The model is ready. ${elapsed} Run unlocks when the viewer arrives, because the viewer holds the image a run is performed on.${hint}`;
};
