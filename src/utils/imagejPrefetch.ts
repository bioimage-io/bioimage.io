/**
 * Where the model runner's image viewer comes from, and whether it is worth fetching it before
 * the user asks for it.
 *
 * The runner opens https://ij.imjoy.io/ in a window. That page boots ImageJ on the CheerpJ
 * runtime, and the boot is the slow part of opening the runner: measured at 1440x900 against a
 * local build with the connection throttled to 1.5 Mbit/s, the Run control unlocked 93.5 s after
 * Open on a cold cache and 13.7 s on a warm one. The viewer supplies the image a run is performed
 * on, so Run cannot be unlocked without it; what CAN be done is to start fetching it while the
 * reader is still reading, so the cache is warm by the time they press Open.
 *
 * This module holds the decision and the URL. The iframe that does the fetching is
 * ImageJPrefetch.tsx, and the runner window is created in ModelRunner.tsx. All three use the URL
 * from here so a change of viewer cannot leave a prefetch pointing at the old one.
 */

/** The ImageJ.JS page the runner opens, and therefore the page worth warming. */
export const IMAGEJ_VIEWER_URL = 'https://ij.imjoy.io/';

/**
 * A connection the browser reports as metered or as very slow. Prefetching costs about 2.75 MiB of
 * third-party transfer, measured in a frame-only pass that never opens the runner, so on a
 * connection the user is paying for by the megabyte it is a cost with no guaranteed benefit: it
 * only pays off if they go on to open the runner. See ImageJPrefetch.tsx for the measurement.
 *
 * `navigator.connection` is not in every browser and is not in the DOM typings this repository
 * compiles against, so it is read defensively and an absent API means "no reason to hold back".
 */
export const connectionDiscouragesPrefetch = (nav: Navigator = navigator): boolean => {
  const connection = (nav as unknown as {
    connection?: { saveData?: boolean; effectiveType?: string };
  }).connection;
  if (!connection) return false;
  if (connection.saveData === true) return true;
  return connection.effectiveType === 'slow-2g' || connection.effectiveType === '2g';
};

/**
 * Whether to start the prefetch at all.
 *
 * Every condition here is one the Run control itself requires, so a visitor who could not press
 * Run never pays for the download:
 *
 *  - `isModel`, because only a model record has a runner.
 *  - `canRun`, the same flag that enables the Run Model button on the record page. A model with no
 *    inference report, or one that needs its own software environment, cannot be run here.
 *  - `isLoggedIn`, because the runner refuses to open for an anonymous viewer.
 *  - `runnerAlreadyOpen`, because once the real window exists it is doing this fetch for real and
 *    a second copy would compete with it for the same bandwidth.
 */
export const shouldPrefetchImageJ = (opts: {
  isModel: boolean;
  canRun: boolean;
  isLoggedIn: boolean;
  runnerAlreadyOpen: boolean;
  nav?: Navigator;
}): boolean => {
  if (!opts.isModel || !opts.canRun || !opts.isLoggedIn) return false;
  if (opts.runnerAlreadyOpen) return false;
  return !connectionDiscouragesPrefetch(opts.nav ?? navigator);
};
