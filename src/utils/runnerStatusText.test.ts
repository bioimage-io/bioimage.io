import { offersViewerRetry, runnerStartupStatus, SLOW_LOAD_HINT_AFTER_SECONDS } from './runnerStatusText';

describe('runnerStartupStatus', () => {
  it('says both halves are starting before the model is ready', () => {
    const text = runnerStartupStatus({ modelReady: false, viewerWaitSeconds: 0 });
    expect(text).toMatch(/model runner/i);
    expect(text).toMatch(/image viewer/i);
    // The old line claimed ImageJ specifically, which is the viewer only. Before the model
    // resolves, both are still going.
    expect(text).not.toMatch(/the model is ready/i);
  });

  it('says the model is ready while the viewer is still loading', () => {
    const text = runnerStartupStatus({ modelReady: true, viewerWaitSeconds: 0 });
    expect(text).toMatch(/the model is ready/i);
    expect(text).toMatch(/loading the image viewer/i);
    // Why Run is still locked, which is the question this line exists to answer.
    expect(text).toMatch(/run unlocks when the viewer arrives/i);
  });

  it('reports elapsed seconds once there are any', () => {
    expect(runnerStartupStatus({ modelReady: true, viewerWaitSeconds: 7 })).toMatch(/7s so far/);
    expect(runnerStartupStatus({ modelReady: true, viewerWaitSeconds: 41 })).toMatch(/41s so far/);
    // Zero seconds reads as a stopped clock, so it is left out rather than shown as "0s".
    expect(runnerStartupStatus({ modelReady: true, viewerWaitSeconds: 0 })).not.toMatch(/0s/);
  });

  // THE THRESHOLD IS PINNED TO SECONDS, NOT TO THE CONSTANT.
  //
  // The relative test below passes for ANY value of SLOW_LOAD_HINT_AFTER_SECONDS, including 0,
  // because it asks for one second either side of whatever the constant happens to be. Measured:
  // setting the constant to 0 left all five cases green. These two fix the behaviour a reader
  // actually gets.
  it('says nothing about a slow connection during a normal fast load', () => {
    expect(runnerStartupStatus({ modelReady: true, viewerWaitSeconds: 5 }))
      .not.toMatch(/slow connection/i);
  });

  it('has said it by the time the wait is half a minute', () => {
    expect(runnerStartupStatus({ modelReady: true, viewerWaitSeconds: 30 }))
      .toMatch(/slow connection/i);
  });

  it('holds the slow-connection sentence back until the wait is actually long', () => {
    const early = runnerStartupStatus({
      modelReady: true,
      viewerWaitSeconds: SLOW_LOAD_HINT_AFTER_SECONDS - 1,
    });
    const late = runnerStartupStatus({
      modelReady: true,
      viewerWaitSeconds: SLOW_LOAD_HINT_AFTER_SECONDS,
    });
    expect(early).not.toMatch(/slow connection/i);
    expect(late).toMatch(/slow connection/i);
    // And it does not promise a minute, which the measurements contradict: every saved pass at
    // 1.5 Mbit/s unlocked Run between 73 and 95 s after the click.
    expect(late).not.toMatch(/about a minute/i);
    // And it says the cost is paid once, which is the measured behaviour: 93.5 s cold against
    // 13.7 s warm at the same throttled rate.
    expect(late).toMatch(/faster afterwards/i);
  });

  it('follows the punctuation rules for user-visible copy in every phase', () => {
    const phases = [
      runnerStartupStatus({ modelReady: false, viewerWaitSeconds: 0 }),
      runnerStartupStatus({ modelReady: true, viewerWaitSeconds: 0 }),
      runnerStartupStatus({ modelReady: true, viewerWaitSeconds: 5 }),
      runnerStartupStatus({ modelReady: true, viewerWaitSeconds: 300 }),
      runnerStartupStatus({ modelReady: true, viewerWaitSeconds: 0, viewerFailed: true }),
    ];
    for (const text of phases) {
      expect(text).not.toContain('—');
      expect(text).not.toContain('–');
      expect(text).not.toContain(';');
    }
  });
});

it('asks to keep the viewer in view, since it may not load otherwise', () => {
  expect(runnerStartupStatus({ modelReady: true, viewerWaitSeconds: 5 })).toMatch(/keep it in view/i);
});

it('says that the viewer did not load only when it gave up, and shows no running clock then', () => {
  const failed = runnerStartupStatus({ modelReady: true, viewerWaitSeconds: 0, viewerFailed: true });
  expect(failed).toMatch(/did not load/i);
  expect(failed).not.toMatch(/so far/i);
  expect(runnerStartupStatus({ modelReady: true, viewerWaitSeconds: 170 })).not.toMatch(/did not load/i);
});

describe('offersViewerRetry', () => {
  it('waits out a normal start, which was measured at up to 25 s', () => {
    expect(offersViewerRetry({ modelReady: true, viewerWaitSeconds: 30 })).toBe(false);
    expect(offersViewerRetry({ modelReady: true, viewerWaitSeconds: 60 })).toBe(true);
  });

  it('offers it at once when the viewer gave up', () => {
    expect(offersViewerRetry({ modelReady: true, viewerWaitSeconds: 0, viewerFailed: true })).toBe(true);
  });

  it('offers nothing while the model is what is missing', () => {
    expect(offersViewerRetry({ modelReady: false, viewerWaitSeconds: 60 })).toBe(false);
  });
});
