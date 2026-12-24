import {
  bannerForRunFailure,
  describeUnusableOutput,
  GENERIC_RUN_FAILURE_MESSAGE,
  RUNTIME_STARTING_MESSAGE,
  UNUSABLE_OUTPUT_MARKER,
} from './runnerErrors';

/**
 * Covers which banner a failed run gets.
 *
 * This logic used to be an if/else chain inside ModelRunner's catch block, where nothing could
 * reach it: review round 1 of the unusable-output change measured that deleting the branch for an
 * unusable output left every unit test green while the page went back to blaming the model for a
 * run that had in fact succeeded. Lifting it into runnerErrors is what makes the cases below
 * possible, so these are the tests that mutation can see.
 *
 * The four fields are the exact arguments ModelRunner's setInfoPanel takes, in order
 * (message, waiting, error, notice). Asserting the whole tuple rather than just the message is
 * deliberate: it is how this file doubles as the proof that lifting the chain out changed no
 * behaviour. Before the change the three calls were
 *
 *     setInfoPanel(RUNTIME_STARTING_MESSAGE, false, false, true)
 *     setInfoPanel(<the error's own message>, false, true)      // notice defaulted to false
 *     setInfoPanel('Failed to run the model. See console for details.', false, true)
 *
 * and the expectations here are those same tuples with the defaults written out.
 */

const RUNTIME_ERROR = () => new Error('GPU runtime deployment is not available yet');

// A genuinely undecodable answer. This used to be a URL, which is no longer one: the page
// downloads a link now, so describeUnusableOutput returns null for it and every test built on
// that fixture asserted against `null` without noticing. An object that is missing the fields
// imjoyToTfjs reads is unusable for a reason that does not depend on any of that.
const unusableMessage = () =>
  describeUnusableOutput({ output0: { _rtype: 'ndarray' } }, 'output0') as string;

describe('bannerForRunFailure', () => {
  it('shows the runtime-still-starting notice, which is not an error', () => {
    expect(bannerForRunFailure(RUNTIME_ERROR())).toEqual({
      message: RUNTIME_STARTING_MESSAGE,
      waiting: false,
      error: false,
      notice: true,
    });
  });

  it('shows an unusable output as its own message, as an error and not a notice', () => {
    const msg = unusableMessage();
    expect(bannerForRunFailure(new Error(msg))).toEqual({
      message: msg,
      waiting: false,
      error: true,
      notice: false,
    });
    // The point of the whole change: the user is told what came back, not sent to the console.
    expect(bannerForRunFailure(new Error(msg)).message).toContain(UNUSABLE_OUTPUT_MARKER);
  });

  it('falls back to the generic line for an unrecognised failure', () => {
    expect(bannerForRunFailure(new Error('websocket closed unexpectedly'))).toEqual({
      message: GENERIC_RUN_FAILURE_MESSAGE,
      waiting: false,
      error: true,
      notice: false,
    });
  });

  it('sends a raw TypeError to the generic line, never to the unusable-output message', () => {
    // This is the exact error the fix replaces. If a future edit made the unusable-output
    // branch greedy, a decoder stack trace would be shown to a user as if it explained
    // something. That is the regression this case exists for.
    const banner = bannerForRunFailure(
      new TypeError('Cannot read properties of undefined (reading "length")'),
    );
    expect(banner.message).toBe(GENERIC_RUN_FAILURE_MESSAGE);
    expect(banner.message).not.toContain(UNUSABLE_OUTPUT_MARKER);
    expect(banner.notice).toBe(false);
  });

  it('handles a rejection that is not an Error at all', () => {
    // A rejection need not be an Error, and String(err) is what the user would otherwise see.
    const msg = unusableMessage();
    expect(bannerForRunFailure(msg).message).toBe(msg);
    expect(bannerForRunFailure(undefined).message).toBe(GENERIC_RUN_FAILURE_MESSAGE);
    expect(bannerForRunFailure(null).message).toBe(GENERIC_RUN_FAILURE_MESSAGE);
  });

  it('prefers the runtime notice when an error could match both, which documents the order', () => {
    // Not a real backend message, a guard on the precedence. Runtime-starting is transient and
    // worth retrying, so it must win over a decode complaint rather than depend on clause order.
    const both = new Error(
      `GPU runtime deployment is not available, and this page ${UNUSABLE_OUTPUT_MARKER}.`,
    );
    expect(bannerForRunFailure(both).notice).toBe(true);
    expect(bannerForRunFailure(both).message).toBe(RUNTIME_STARTING_MESSAGE);
  });

  it('never returns a waiting banner, because the run is over either way', () => {
    const cases = [
      RUNTIME_ERROR(),
      new Error(unusableMessage()),
      new Error('something else'),
      new TypeError('boom'),
    ];
    expect(cases).toHaveLength(4);
    for (const c of cases) {
      expect(bannerForRunFailure(c).waiting).toBe(false);
    }
  });
});
