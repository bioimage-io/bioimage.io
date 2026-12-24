import {
  describeUnusableOutput,
  isUnusableOutputError,
  UNUSABLE_OUTPUT_MARKER,
  RETRY_RESULT_HINT,
  REPORT_RESULT_HINT,
} from './runnerErrors';

/**
 * Covers the path that used to reach the user as
 * `TypeError: Cannot read properties of undefined (reading "length")`, thrown from
 * inside `imjoyToTfjs` and shown as "Failed to run the model. See console for details."
 *
 * The case that produced it, measured against affable-shark on 2026-12-07: the runner
 * replied `{ output0: "<presigned URL>" }` and that URL served a gzipped .npy holding a
 * complete (1, 2, 256, 256) float32 result. So the run had SUCCEEDED and the client was
 * holding a link it never learned to follow. The console line printed just before the
 * crash was `Output tile shape: undefined`, which reads as "the model returned nothing"
 * and sent the first reader looking for a missing output.
 *
 * Every case below therefore asserts on WHICH shape arrived, not merely that something
 * was rejected. A check that only said "unusable" would have been satisfied by the
 * TypeError it replaces.
 */

const KEY = 'output0';

/** A minimally valid inline imjoy ndarray, the shape `imjoyToTfjs` can decode. */
const usableNdarray = () => ({
  _rtype: 'ndarray',
  _rdtype: 'float32',
  _rshape: [1, 1, 4, 4],
  _rvalue: new Uint8Array(64),
});

describe('describeUnusableOutput', () => {
  it('passes a decodable inline ndarray, returning null', () => {
    // The control. Without it, a function that rejected everything would pass every
    // other case in this file.
    expect(describeUnusableOutput({ [KEY]: usableNdarray() }, KEY)).toBeNull();
  });

  // INVERTED ON PURPOSE, and the inversion is the point. This used to assert that a URL was
  // described as an unreadable stored result, which was correct when the page could not follow
  // a link. It can now, so a string is deliberately NOT judged here: it is judged by trying to
  // download it, and the failures from that attempt are classified by isResultDecodeError.
  // Leaving the old assertion in place would have locked in a guard that fails a succeeding run.
  it('does not judge a URL, because the page follows links now', () => {
    const msg = describeUnusableOutput(
      { [KEY]: 'https://example.invalid/s3/temp/abc.npy?X-Amz-Signature=redacted' },
      KEY,
    );
    expect(msg).toBeNull();
  });

  // A string that is NOT a link is also left to the downloader, which has the better message for
  // it ("is a string but not a download URL: ..."), including the first 80 characters of what
  // actually arrived. Two places describing the same value would drift apart.
  it('does not judge a non-URL string either, leaving it to the downloader', () => {
    expect(describeUnusableOutput({ [KEY]: 'not a url at all' }, KEY)).toBeNull();
  });

  it('lists the keys that DID arrive when the declared output name is absent', () => {
    const msg = describeUnusableOutput({ mask: usableNdarray(), extra: 1 }, KEY);
    expect(msg).toContain(UNUSABLE_OUTPUT_MARKER);
    expect(msg).toContain('"mask"');
    expect(msg).toContain('"extra"');
    // Naming the wanted key is what turns this into a report somebody can act on.
    expect(msg).toContain(`"${KEY}"`);
  });

  it('reports an empty bag of outputs without inventing a key', () => {
    const msg = describeUnusableOutput({}, KEY);
    expect(msg).toContain(UNUSABLE_OUTPUT_MARKER);
    expect(msg).toContain('nothing');
  });

  it('covers the output present but null, which is the literal no-output case', () => {
    const msg = describeUnusableOutput({ [KEY]: null }, KEY);
    expect(msg).toContain('came back empty');
  });

  it('reports a whole result that is not a bag of outputs', () => {
    expect(describeUnusableOutput(42, KEY)).toContain('a single number');
    expect(describeUnusableOutput(null, KEY)).toContain('no outputs at all');
    expect(describeUnusableOutput(undefined, KEY)).toContain('no outputs at all');
  });

  it('names exactly which ndarray fields are missing, in singular and plural', () => {
    const one = { ...usableNdarray() } as Record<string, unknown>;
    delete one._rshape;
    const msgOne = describeUnusableOutput({ [KEY]: one }, KEY);
    expect(msgOne).toContain('"_rshape"');
    expect(msgOne).toContain('the field ');
    expect(msgOne).not.toContain('"_rvalue"');

    // _rvalue alone is the field whose absence threw the original TypeError.
    const msgTwo = describeUnusableOutput({ [KEY]: { _rdtype: 'float32' } }, KEY);
    expect(msgTwo).toContain('the fields ');
    expect(msgTwo).toContain('"_rvalue"');
    expect(msgTwo).toContain('"_rshape"');
  });

  it('rejects a non-object output such as a number', () => {
    expect(describeUnusableOutput({ [KEY]: 7 }, KEY)).toContain('as a number');
  });
});

describe('isUnusableOutputError', () => {
  it('recognises the error the runner path throws, so the UI can show its text', () => {
    // Not a URL fixture: a link is downloaded now, so it is not an unusable output at all.
    const msg = describeUnusableOutput({ [KEY]: { _rtype: 'ndarray' } }, KEY);
    expect(isUnusableOutputError(new Error(msg as string))).toBe(true);
    // A plain string reaches this helper too, because a rejection is not always an Error.
    expect(isUnusableOutputError(msg)).toBe(true);
  });

  it('does not claim unrelated failures, which would hide real tracebacks', () => {
    // The specific one that must stay on the generic banner: the bug being fixed.
    expect(
      isUnusableOutputError(
        new Error('Cannot read properties of undefined (reading "length")'),
      ),
    ).toBe(false);
    expect(isUnusableOutputError(new Error('GPU runtime deployment is not available'))).toBe(
      false,
    );
    expect(isUnusableOutputError(undefined)).toBe(false);
  });
});

describe('the messages are user-visible copy, so the punctuation rules apply', () => {
  it('carries no em dash, no en dash and no semicolon', () => {
    const messages = [
      describeUnusableOutput(null, KEY),
      describeUnusableOutput(42, KEY),
      describeUnusableOutput({}, KEY),
      describeUnusableOutput({ other: 1 }, KEY),
      describeUnusableOutput({ [KEY]: null }, KEY),
      describeUnusableOutput({ [KEY]: 7 }, KEY),
      describeUnusableOutput({ [KEY]: { _rdtype: 'float32' } }, KEY),
      // The two sentences appended to a result-decoding failure. They go into the same info
      // panel as everything above, so they are held to the same rules. The URL fixture that
      // used to sit in this list is gone: it returns null now and the filter would drop it.
      RETRY_RESULT_HINT,
      REPORT_RESULT_HINT,
    ].filter((m): m is string => typeof m === 'string');

    // Assert the denominator too: a filter that silently emptied would pass vacuously.
    expect(messages).toHaveLength(9);
    for (const m of messages) {
      expect(m).not.toContain('—');
      expect(m).not.toContain('–');
      expect(m).not.toContain(';');
    }
  });
});
