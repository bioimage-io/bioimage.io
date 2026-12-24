import {
  bannerForRunFailure,
  isResultDecodeError,
  isRetryableResultError,
  GENERIC_RUN_FAILURE_MESSAGE,
  RETRY_RESULT_HINT,
  REPORT_RESULT_HINT,
  RUNTIME_STARTING_MESSAGE,
} from './runnerErrors';
// @ts-ignore -- npyResult.js is plain JS with JSDoc types, imported here on purpose.
import { npyToImJoy, resolveResultMember } from './npyResult';

/**
 * A result the page downloaded but cannot read must SAY SO, in the info panel.
 *
 * Before this, every one of these failures reached the visitor as the single fixed sentence
 * "Failed to run the model. See console for details.", and the message that named the actual
 * cause stayed in a console a visitor does not open. A changed result shape, a truncated
 * download, an expired link and a model that returned nothing were indistinguishable.
 *
 * WHY THIS FILE THROWS FOR REAL instead of asserting on literal strings. The classifier matches
 * on message text, because these failures have no error subclass to key on. Restating the
 * wording here would make the tests agree with the classifier while both disagreed with
 * npyResult.js, which is the one failure mode that matters: rename a message there and the
 * banner silently falls back to the generic line. So every case below drives the real
 * `npyToImJoy` or the real `resolveResultMember` and classifies whatever they actually throw.
 */

/** Build a valid little-endian .npy, so corrupting one field at a time is meaningful. */
const npy = (descr: string, shape: number[], payload: Uint8Array): Uint8Array => {
  const dict = `{'descr': '${descr}', 'fortran_order': False, 'shape': (${shape
    .map(String)
    .join(', ')}${shape.length === 1 ? ',' : ''}), }`;
  // The header is padded so that magic + version + length + header ends 64-byte aligned.
  const unpadded = 6 + 2 + 2 + dict.length + 1;
  const pad = (64 - (unpadded % 64)) % 64;
  const header = dict + ' '.repeat(pad) + '\n';
  const out = new Uint8Array(6 + 2 + 2 + header.length + payload.length);
  out.set([0x93, 0x4e, 0x55, 0x4d, 0x50, 0x59], 0); // \x93NUMPY
  out[6] = 1;
  out[7] = 0;
  new DataView(out.buffer).setUint16(8, header.length, true);
  for (let i = 0; i < header.length; i++) out[10 + i] = header.charCodeAt(i);
  out.set(payload, 10 + header.length);
  return out;
};

/** A real, decodable float32 result: three values, so a truncation is unambiguous. */
const validNpy = () => npy('<f4', [3], new Uint8Array(12));

/** Run `fn`, return the error it threw, and fail loudly if it threw nothing. */
const thrownBy = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (err) {
    return err;
  }
  throw new Error('expected this to throw, but it returned normally');
};

const thrownByAsync = async (fn: () => Promise<unknown>): Promise<unknown> => {
  try {
    await fn();
  } catch (err) {
    return err;
  }
  throw new Error('expected this to reject, but it resolved');
};

/** A fetch that gives this answer. Only the parts of a response that are read are there. */
const answering = (response: object) => (async () => response) as unknown as typeof fetch;

describe('CONTROL: the fixture is genuinely valid', () => {
  // Without this, every case below could be passing because the builder emits garbage and
  // npyToImJoy rejects everything handed to it.
  it('decodes, so each corruption below is the only thing wrong', () => {
    const arr = npyToImJoy(validNpy());
    expect(arr._rtype).toBe('ndarray');
    expect(arr._rdtype).toBe('float32');
    expect(arr._rshape).toEqual([3]);
  });
});

describe('a decoding failure reaches the info panel instead of the console', () => {
  // `says` pins WHICH failure each corruption actually produces. Without it all four cases
  // would pass even if every corruption threw the same error, because the classifier accepts
  // any of the six markers. Measured, not assumed: these four strings were read back off the
  // real npyToImJoy before being written here.
  const cases: Array<{
    what: string;
    make: () => unknown;
    retryable: boolean;
    says: string;
  }> = [
    {
      what: 'bad magic bytes, which is a result that is not a .npy at all',
      make: () => {
        const b = validNpy();
        b[1] = 0x00; // corrupt the "N" of \x93NUMPY
        return thrownBy(() => npyToImJoy(b));
      },
      retryable: false,
      says: 'not a .npy file (bad magic bytes)',
    },
    {
      what: 'an unreadable header',
      make: () => {
        const b = validNpy();
        // Overwrite the start of the header dict with text no parser can read.
        for (let i = 0; i < 8; i++) b[10 + i] = 0x3f; // "????????"
        return thrownBy(() => npyToImJoy(b));
      },
      retryable: false,
      says: 'unreadable header',
    },
    {
      what: 'a dtype this page has no reader for',
      make: () => thrownBy(() => npyToImJoy(npy('<c16', [2], new Uint8Array(32)))),
      retryable: false,
      says: 'unsupported dtype (<c16)',
    },
    {
      what: 'a truncated payload, which is a transfer that stopped early',
      make: () => {
        const full = validNpy();
        return thrownBy(() => npyToImJoy(full.slice(0, full.length - 4)));
      },
      retryable: true,
      says: 'is truncated',
    },
  ];

  cases.forEach(({ what, make, retryable, says }) => {
    it(`names ${what}`, () => {
      const err = make();
      expect(err).toBeInstanceOf(Error);
      const raw = (err as Error).message;

      // 0. It is the failure this case meant to cause, and not a different one.
      expect(raw).toContain(says);

      // 1. It is recognised as a decoding failure at all.
      expect(isResultDecodeError(err)).toBe(true);

      // 2. The banner carries the real message, not the generic sentence.
      const banner = bannerForRunFailure(err);
      expect(banner.message).toContain(raw);
      expect(banner.message).not.toBe(GENERIC_RUN_FAILURE_MESSAGE);
      expect(banner.error).toBe(true);
      expect(banner.notice).toBe(false);

      // 3. And it tells the visitor which of the two things to do.
      expect(isRetryableResultError(err)).toBe(retryable);
      expect(banner.message).toContain(retryable ? RETRY_RESULT_HINT : REPORT_RESULT_HINT);
      expect(banner.message).not.toContain(retryable ? REPORT_RESULT_HINT : RETRY_RESULT_HINT);
    });
  });

  it('names a download that failed, and says to try again', async () => {
    const err = await thrownByAsync(() =>
      resolveResultMember('https://example.invalid/out.npy', answering({
        ok: false,
        status: 503,
      })),
    );
    expect(isResultDecodeError(err)).toBe(true);
    expect(isRetryableResultError(err)).toBe(true);
    const banner = bannerForRunFailure(err);
    // The status is the part that distinguishes an expired link from a server having a bad day.
    expect(banner.message).toContain('503');
    expect(banner.message).toContain(RETRY_RESULT_HINT);
  });

  it('names a string that is not a link at all, and offers the retry', async () => {
    const err = await thrownByAsync(() => resolveResultMember('ERROR: model crashed'));
    expect(isResultDecodeError(err)).toBe(true);
    const banner = bannerForRunFailure(err);
    // What arrived is quoted back, which is the only clue to what the backend did instead.
    expect(banner.message).toContain('ERROR: model crashed');
    // Which ADVICE this case gets is a decision recorded on the row, so it is pinned here.
    // Without this, moving the case between retryable and reportable changes what a visitor is
    // told and no test notices: the reviewer measured exactly that, by dropping the marker and
    // watching all 73 cases still pass.
    expect(isRetryableResultError(err)).toBe(true);
    expect(banner.message).toContain(RETRY_RESULT_HINT);
  });

  /**
   * A REQUEST THAT NEVER GETS A RESPONSE, which is the commonest way a download fails.
   *
   * A dropped connection, a reset mid-transfer, a DNS failure and an error response without CORS
   * headers all REJECT rather than resolving with `ok: false`, and the browser raises them as
   * TypeError. Nothing matched that, so the single most likely transient failure, the one the
   * retry advice exists for, reached the visitor as the generic sentence. That is the original
   * complaint, surviving inside the change meant to answer it.
   */
  it('names a download that never got a response, and offers the retry', async () => {
    const err = await thrownByAsync(() =>
      resolveResultMember('https://example.invalid/out.npy', () => {
        throw new TypeError('Failed to fetch');
      }),
    );
    expect(isResultDecodeError(err)).toBe(true);
    expect(isRetryableResultError(err)).toBe(true);
    const banner = bannerForRunFailure(err);
    expect(banner.message).not.toBe(GENERIC_RUN_FAILURE_MESSAGE);
    expect(banner.message).toContain('connection to the server failed');
    expect(banner.message).toContain(RETRY_RESULT_HINT);
    // The browser's own wording is for the console, not for the panel: it differs between
    // browsers and can carry a URL or a traceback fragment.
    expect(banner.message).not.toContain('Failed to fetch');
  });

  it('names a transfer that stopped after the response began', async () => {
    const err = await thrownByAsync(() =>
      resolveResultMember('https://example.invalid/out.npy', answering({
        ok: true,
        status: 200,
        arrayBuffer: async () => {
          throw new TypeError('network error');
        },
      })),
    );
    expect(isResultDecodeError(err)).toBe(true);
    expect(isRetryableResultError(err)).toBe(true);
    const banner = bannerForRunFailure(err);
    // Distinct from the case above on purpose: the server DID answer, so saying the connection
    // failed would be wrong.
    expect(banner.message).toContain('stopped before it finished');
    expect(banner.message).not.toContain('connection to the server failed');
  });

  it('calls a download cut off inside the first bytes truncated, not unreadable', () => {
    // Enough for the magic bytes and no more. Reading the header length off a DataView this
    // short threw RangeError("Offset is outside the bounds of the DataView"), which matched no
    // marker and landed on the generic banner, even though the cause is the same truncation the
    // full-length check reports properly.
    const stub = validNpy().slice(0, 8);
    const err = thrownBy(() => npyToImJoy(stub));
    expect((err as Error).message).toContain('is truncated');
    expect(isResultDecodeError(err)).toBe(true);
    expect(bannerForRunFailure(err).message).not.toBe(GENERIC_RUN_FAILURE_MESSAGE);
  });

  it('calls a header cut off part way truncated too', () => {
    // Past the prelude, so the length is readable, but the header it promises is not all there.
    const stub = validNpy().slice(0, 20);
    const err = thrownBy(() => npyToImJoy(stub));
    expect((err as Error).message).toContain('is truncated');
    expect(isResultDecodeError(err)).toBe(true);
  });
});

describe('CONTROLS: the classifier does not swallow everything', () => {
  it('leaves an unrelated failure on the generic banner', () => {
    // The TypeError this whole change exists to stop showing. It must NOT be dressed up as a
    // diagnosis: a decoder stack trace tells a visitor nothing.
    const err = new TypeError("Cannot read properties of undefined (reading 'length')");
    expect(isResultDecodeError(err)).toBe(false);
    expect(bannerForRunFailure(err).message).toBe(GENERIC_RUN_FAILURE_MESSAGE);
  });

  it('keeps the runtime-starting notice ahead of the decode branch', () => {
    // Ordering matters: this one is transient and not a fault, so it stays an amber notice even
    // though its text would never match a decode marker anyway.
    const err = new Error('GPU runtime deployment is not available yet');
    const banner = bannerForRunFailure(err);
    expect(banner.message).toBe(RUNTIME_STARTING_MESSAGE);
    expect(banner.notice).toBe(true);
    expect(banner.error).toBe(false);
  });

  it('does not call an empty or absent rejection a decoding failure', () => {
    expect(isResultDecodeError(undefined)).toBe(false);
    expect(isResultDecodeError(null)).toBe(false);
    expect(isResultDecodeError('')).toBe(false);
  });
});

describe('the added copy follows the user-visible punctuation rules', () => {
  it('carries no em dash, no en dash and no semicolon', () => {
    const copy = [RETRY_RESULT_HINT, REPORT_RESULT_HINT];
    expect(copy).toHaveLength(2);
    for (const m of copy) {
      expect(m).not.toContain('—');
      expect(m).not.toContain('–');
      expect(m).not.toContain(';');
    }
  });

  it('says something different in each, so the distinction is visible', () => {
    expect(RETRY_RESULT_HINT).not.toBe(REPORT_RESULT_HINT);
    expect(RETRY_RESULT_HINT.toLowerCase()).toContain('again');
  });

  /**
   * The RAW messages are visitor-visible now too, and nothing checked them.
   *
   * They were written for a console, where the punctuation rules do not apply, and this change
   * moves them into the info panel, where they do. The repository's own gate does not catch
   * this: measured by probe, an em dash planted in one of the exported hints above leaves
   * `check-ui-text` at exit 0 reporting "no banned dashes", because it reports JSX text and
   * allow-listed attributes rather than string constants in a helper. So this is the only thing
   * enforcing the rule for them.
   *
   * Collected by THROWING for real, not by restating the wording, so a reworded message is
   * checked as reworded rather than silently dropping out of the list.
   */
  it('holds the raw decode messages to the same rules, since they now render too', async () => {
    const full = validNpy();
    const bad = validNpy();
    bad[1] = 0x00;
    const header = validNpy();
    for (let i = 0; i < 8; i++) header[10 + i] = 0x3f;

    const messages = [
      (thrownBy(() => npyToImJoy(bad)) as Error).message,
      (thrownBy(() => npyToImJoy(header)) as Error).message,
      (thrownBy(() => npyToImJoy(npy('<c16', [2], new Uint8Array(32)))) as Error).message,
      (thrownBy(() => npyToImJoy(full.slice(0, full.length - 4))) as Error).message,
      (thrownBy(() => npyToImJoy(full.slice(0, 8))) as Error).message,
      (
        (await thrownByAsync(() =>
          resolveResultMember('https://example.invalid/o.npy', answering({
            ok: false,
            status: 403,
          })),
        )) as Error
      ).message,
      ((await thrownByAsync(() => resolveResultMember('not a url'))) as Error).message,
      (
        (await thrownByAsync(() =>
          resolveResultMember('https://example.invalid/o.npy', () => {
            throw new TypeError('Failed to fetch');
          }),
        )) as Error
      ).message,
    ];

    // The denominator, so a list that silently stopped collecting cannot pass vacuously.
    expect(messages).toHaveLength(8);
    for (const m of messages) {
      expect(m.length).toBeGreaterThan(0);
      expect(m).not.toContain('\u2014');
      expect(m).not.toContain('\u2013');
      expect(m).not.toContain(';');
    }
  });

  it('flattens and caps what it echoes back from the backend', async () => {
    // The non-URL case quotes what arrived, and what arrived can be a traceback. A panel is not
    // a log: it is reduced to one line, stripped of control characters and capped.
    const nasty = 'Traceback (most recent call last):\n  File "x.py", line 1\n\tRuntimeError\u0007 ' + 'x'.repeat(300);
    const err = (await thrownByAsync(() => resolveResultMember(nasty))) as Error;
    expect(err.message).not.toContain('\n');
    expect(err.message).not.toContain('\t');
    expect(err.message).not.toContain('\u0007');
    // Prefix plus at most 80 characters of the value.
    expect(err.message.length).toBeLessThanOrEqual(
      'Model result is a string but not a download URL: '.length + 80,
    );
  });
});
