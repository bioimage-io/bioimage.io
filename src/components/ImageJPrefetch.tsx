import React, { useEffect, useState } from 'react';
import { IMAGEJ_VIEWER_URL, shouldPrefetchImageJ } from '../utils/imagejPrefetch';

/**
 * Starts fetching the model runner's image viewer while the reader is still reading the record.
 *
 * WHY AN IFRAME AND NOT A LINK HINT. What this warms is not a list of URLs anyone here can write
 * down: ij.imjoy.io pulls the CheerpJ runtime over many requests that its own scripts decide on at
 * run time. `<link rel="prefetch">` would fetch the HTML document and none of the runtime. Letting
 * the page actually run is the only way to populate the cache, so this mounts the same page the
 * runner will open, off screen.
 *
 * WHAT IT COSTS, because this is a download the user did not ask for. Measured in a frame-only
 * pass that never clicks Run: about 2.75 MiB of third-party transfer (2,883,526 to 2,883,590 bytes
 * at 30, 120 and 240 second dwells), of which 2.16 MiB is the CheerpJ runtime CDN. The ramp
 * finishes between 15 and 30 seconds of reading and then stops: a longer dwell buys nothing. That
 * 2.16 MiB is 16.5% of the 13,748,782 bytes the same host delivers during a real boot, so the head
 * start is a fixed one, not a growing one. Plus the CPU of a JVM booting in a hidden frame. It is
 * spent only for a signed-in reader looking at a model that can actually be run (see
 * shouldPrefetchImageJ), and the frame is thrown away the moment the real runner window opens,
 * since by then the cache has what it needed.
 *
 * It is deliberately NOT sandboxed. The prefetch is worthless unless the page's scripts run, and
 * the runner embeds this very page with no sandbox already, so a sandbox here would buy nothing
 * and break the fetch.
 */
interface ImageJPrefetchProps {
  /** The record on screen is a model. */
  isModel: boolean;
  /** The same condition that enables the Run Model button. */
  canRun: boolean;
  isLoggedIn: boolean;
  /**
   * The real viewer window EXISTS, not merely that the panel has been opened. Standing down at
   * the click would cancel every request this frame still had in flight, and on a cold cache at
   * 1.5 Mbit/s that is most of them: the window arrives about 90 s after the click.
   */
  runnerAlreadyOpen: boolean;
}

const ImageJPrefetch: React.FC<ImageJPrefetchProps> = ({
  isModel,
  canRun,
  isLoggedIn,
  runnerAlreadyOpen,
}) => {
  // Started is sticky against FLICKER, not against navigation. `canRun` goes false and true
  // again while a record loads, and restarting the fetch there would throw away what has
  // arrived. But a record that is not a model, and a reader who is not signed in, can never
  // press Run, and the promise made above is that such a visitor pays nothing: those two tear
  // the frame down instead, so a prefetch begun on a model does not keep booting a hidden JVM
  // after the reader navigates to a dataset or signs out.
  const [started, setStarted] = useState(false);

  useEffect(() => {
    if (shouldPrefetchImageJ({ isModel, canRun, isLoggedIn, runnerAlreadyOpen })) {
      setStarted(true);
      return;
    }
    if (!isModel || !isLoggedIn) setStarted(false);
  }, [isModel, canRun, isLoggedIn, runnerAlreadyOpen]);

  if (!started || runnerAlreadyOpen) return null;

  return (
    <iframe
      title="Image viewer prefetch"
      src={IMAGEJ_VIEWER_URL}
      aria-hidden="true"
      tabIndex={-1}
      data-testid="imagej-prefetch"
      // Off screen rather than display:none, so the frame is unambiguously allowed to load. It
      // takes no space in the layout and cannot be reached by the pointer or the keyboard.
      style={{
        position: 'absolute',
        width: 1,
        height: 1,
        left: -10000,
        top: 0,
        border: 0,
        opacity: 0,
        pointerEvents: 'none',
      }}
    />
  );
};

export default ImageJPrefetch;
