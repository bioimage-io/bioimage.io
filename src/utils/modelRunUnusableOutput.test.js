import * as tf from '@tensorflow/tfjs-core';
import { ModelRunnerEngine } from './modelRun';
import { UNUSABLE_OUTPUT_MARKER } from './runnerErrors';

/**
 * Covers the CALL PATH that was changed, not the message helper.
 *
 * Why this file exists separately from runnerUnusableOutput.test.ts: that one proves
 * describeUnusableOutput classifies a response correctly, and it would stay green if the guard
 * that CALLS it were deleted. Review round 1 of this change measured exactly that gap: no unit
 * test imported modelRun.js or ModelRunner.tsx at all, so turning `if (unusable)` into
 * `if (false && unusable)` left every test passing while the page went straight back to
 * `TypeError: Cannot read properties of undefined (reading "length")` out of imjoyToTfjs.
 *
 * So the assertions here are about submitTensor's REJECTION, reached through the real
 * tfjsToImJoy and the real describeUnusableOutput, with only the runner itself stubbed. The
 * stub is the one thing that has to be fake: the real executor needs a GPU worker.
 *
 * The measured case being locked in: the worker answered `{ output0: "<presigned URL>" }` for
 * affable-shark on 2026-12-07, a link to a gzipped .npy holding a complete (1, 2, 256, 256)
 * float32 result. Inference had SUCCEEDED and the client was holding a URL it never learned to
 * follow.
 */

const RDF = {
  inputs: [{ id: 'input0', data: { type: 'float32' } }],
  outputs: [{ id: 'output0' }],
};

const OUTPUT_KEY = 'output0';

/** The shape imjoyToTfjs can actually decode, so the control is a real control. */
const usableNdarray = () => ({
  _rtype: 'ndarray',
  _rdtype: 'float32',
  _rshape: [1, 1, 2, 2],
  _rvalue: new Uint8Array(16),
});

const engineAnswering = (result) => {
  const engine = new ModelRunnerEngine('https://example.invalid');
  engine.rdf = RDF;
  engine.inputEndianness = '<';
  engine.modelId = 'affable-shark';
  engine.bioengineExecutor = { execute: jest.fn().mockResolvedValue(result) };
  return engine;
};

const tile = () => tf.zeros([1, 1, 2, 2], 'float32');

/** Capture the rejection itself, so its TYPE can be asserted and not just its text. */
const rejectionFrom = async (engine) => {
  try {
    await engine.submitTensor(tile());
  } catch (err) {
    return err;
  }
  throw new Error('submitTensor resolved, but this case requires it to reject');
};

let errorSpy;
beforeEach(() => {
  // The guard logs the response keys on purpose. Keep the suite output readable, but assert
  // against the spy below rather than discarding what it was told.
  errorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  errorSpy.mockRestore();
});

describe('submitTensor, the path the fix guards', () => {
  it('CONTROL: a decodable ndarray is returned untouched, so the guard rejects nothing valid', async () => {
    // Without this, a guard that threw on every response would satisfy every other case here.
    const value = usableNdarray();
    const engine = engineAnswering({ [OUTPUT_KEY]: value });
    await expect(engine.submitTensor(tile())).resolves.toBe(value);
    expect(errorSpy).not.toHaveBeenCalled();
  });

  /**
   * A URL ANSWER MUST NOT BE REJECTED. This case asserts the opposite of what it used to.
   *
   * When it was written, the page could not follow a link, so the guard rejecting one was the
   * fix. The page can follow it now (`resolveResultMember`), so a guard that still fired here
   * would fail a run that succeeds, which is a worse bug than the one it was built for. It was
   * measured rather than reasoned about: with the guard still judging strings, main's own
   * "returns the decoded array" case went red.
   *
   * It is kept, inverted, rather than deleted, because this is precisely the boundary the two
   * changes meet at and it should be pinned by a test rather than left to whoever reads the
   * guard next.
   */
  it('passes a URL answer through to be downloaded, rather than rejecting it', async () => {
    const engine = engineAnswering({
      [OUTPUT_KEY]: 'https://example.invalid/s3/tmp/out.npy?X-Amz-Signature=redacted',
    });
    // The download itself is stubbed: what matters here is that the guard let it get this far.
    global.fetch = jest.fn().mockRejectedValue(new Error('network stubbed off'));
    const err = await rejectionFrom(engine);

    // It still rejects, because the stub refuses the download. The point is WHICH failure:
    // the fetch was attempted, so the value reached the downloader instead of being judged
    // unreadable before anything tried to read it.
    expect(global.fetch).toHaveBeenCalledWith(
      'https://example.invalid/s3/tmp/out.npy?X-Amz-Signature=redacted',
    );
    expect(err.message).not.toContain(UNUSABLE_OUTPUT_MARKER);
    // It fails as a DOWNLOAD failure, not as an unusable output, which is the distinction this
    // case exists for. The stub's own wording ("network stubbed off") is deliberately not
    // asserted: resolveResultMember replaces a rejected fetch with its own sentence, because the
    // browser's text varies and can carry a URL or a traceback, and this message is shown to a
    // visitor. The raw error goes to the console instead.
    expect(err.message).toContain('Could not download the model result');
  });

  it('rejects when the declared output is present but undefined, the literal no-output case', async () => {
    // Round 1 noted this had no case of its own: only null was covered.
    const engine = engineAnswering({ [OUTPUT_KEY]: undefined });
    const err = await rejectionFrom(engine);

    expect(err).not.toBeInstanceOf(TypeError);
    expect(err.message).toContain(UNUSABLE_OUTPUT_MARKER);
    expect(err.message).toContain('came back empty');
  });

  it('rejects when the declared output name is absent, naming what did arrive', async () => {
    const engine = engineAnswering({ mask: usableNdarray() });
    const err = await rejectionFrom(engine);

    expect(err).not.toBeInstanceOf(TypeError);
    expect(err.message).toContain(UNUSABLE_OUTPUT_MARKER);
    expect(err.message).toContain('"mask"');
    expect(err.message).toContain(`"${OUTPUT_KEY}"`);
  });

  it('rejects an ndarray missing the field whose absence caused the original TypeError', async () => {
    const broken = usableNdarray();
    delete broken._rvalue;
    const engine = engineAnswering({ [OUTPUT_KEY]: broken });
    const err = await rejectionFrom(engine);

    expect(err).not.toBeInstanceOf(TypeError);
    expect(err.message).toContain('"_rvalue"');
  });

  it('logs the response keys for whoever reads the console after the banner', async () => {
    const engine = engineAnswering({ mask: usableNdarray(), extra: 1 });
    await rejectionFrom(engine);

    expect(errorSpy).toHaveBeenCalled();
    const logged = errorSpy.mock.calls.map((c) => c.map(String).join(' ')).join(' | ');
    expect(logged).toContain('mask');
    expect(logged).toContain(OUTPUT_KEY);
  });

  it('asks the runner exactly once per tile, so a rejection is not a retry loop', async () => {
    const engine = engineAnswering({ [OUTPUT_KEY]: 'https://example.invalid/a.npy' });
    await rejectionFrom(engine);
    expect(engine.bioengineExecutor.execute).toHaveBeenCalledTimes(1);
  });
});
