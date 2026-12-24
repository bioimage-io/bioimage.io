/**
 * Shared handling for the transient "GPU runtime is still starting" condition
 * the model-runner reports from its GPU methods (infer / test / validate).
 *
 * The backend calls an internal `_check_runtime_available()` guard at the top of
 * every GPU method and raises a RuntimeError whose message contains
 * {@link RUNTIME_STARTING_MARKER} when the runtime deployment has not finished
 * starting yet — expected right after the model-runner app is updated. The UI
 * translates this into the friendly {@link RUNTIME_STARTING_MESSAGE} instead of
 * surfacing the raw traceback.
 */

/** Substring present in the runner's error when the GPU runtime is not ready. */
export const RUNTIME_STARTING_MARKER = 'GPU runtime deployment is not available';

/** Friendly, non-alarming copy for the runtime-still-starting condition. */
export const RUNTIME_STARTING_MESSAGE =
  'The BioEngine is still starting up and will be available shortly. This is ' +
  'expected right after the model runner was updated. Please try again in a moment.';

/** True when an error (or error string) is the transient runtime-not-ready one. */
export const isRuntimeStartingError = (error: unknown): boolean => {
  const msg = error instanceof Error ? error.message : String(error);
  return msg.includes(RUNTIME_STARTING_MARKER);
};

/**
 * The runner answered, but the answer is not something this page can decode.
 *
 * This exists because the failure it replaces was a TypeError. `imjoyToTfjs` reads
 * `_rvalue.length` off whatever `submitTensor` hands it, so anything that is not an
 * inline imjoy ndarray threw "Cannot read properties of undefined (reading 'length')"
 * from inside a decoder, and the page showed "Failed to run the model. See console for
 * details." A user learned nothing, and neither did anyone reading the report: the
 * console line printed just above it was `Output tile shape: undefined`, which reads as
 * "the model returned nothing".
 *
 * It had returned something. Measured against affable-shark on 2026-12-07: the runner
 * replied `{ output0: "<presigned URL>" }`, and that URL served a gzipped .npy holding a
 * complete (1, 2, 256, 256) float32 result. The inference had succeeded and the client
 * was holding a link it never learned to follow. So the point of these messages is to
 * name WHAT came back, because "no output" and "a link to the output" need different
 * fixes and looked identical from the UI.
 */
export const UNUSABLE_OUTPUT_MARKER = 'could not read the result the BioEngine returned';

/** Opening sentence of every unusable-output message, and what the marker matches. */
const UNUSABLE_OUTPUT_PREFIX =
  `The model ran, but this page ${UNUSABLE_OUTPUT_MARKER}.`;

/** True when an error is the "answer arrived but is not decodable" one. */
export const isUnusableOutputError = (error: unknown): boolean => {
  const msg = error instanceof Error ? error.message : String(error);
  return msg.includes(UNUSABLE_OUTPUT_MARKER);
};

/** Copy for a failure this page cannot explain, which is the fallback and not a diagnosis. */
export const GENERIC_RUN_FAILURE_MESSAGE =
  'Failed to run the model. See console for details.';

/**
 * Result-decoding failures: the runner answered, the answer was fetched, and reading it failed.
 *
 * These messages are raised by `npyResult.js`, and every one of them already names what went
 * wrong. Until now none of them reached the page: the component's catch set one fixed string and
 * the specific message stayed in the console, so a changed result shape, a truncated download, an
 * expired link and a model that returned nothing all looked identical to a visitor.
 *
 * `submitTensor` is NOT a source of these. An earlier version of this list carried
 * "model returned no output named", which `submitTensor` used to throw. It no longer can:
 * `describeUnusableOutput` catches a missing or wrong-shaped answer first and raises its own
 * message, which `isUnusableOutputError` classifies on the branch above this one. The marker was
 * dead, and removing it changed no test.
 *
 * MATCHED ON MESSAGE TEXT, which is worth being honest about. There is no error subclass to key
 * on, so renaming one of these strings in `npyResult.js` silently drops it back to the generic
 * banner. The unit tests import the real throwing functions rather than restating their wording,
 * so a rename shows up as a red test rather than as a quiet regression.
 */
const RESULT_DECODE_MARKERS = [
  'model result is not a .npy file',
  'model result .npy has an unreadable header',
  'model result .npy has an unsupported dtype',
  'model result .npy is truncated',
  'could not download the model result',
  'model result is a string but not a download url',
];

/**
 * The subset of the above that a visitor should simply try again.
 *
 * A transfer that failed or arrived incomplete is usually transient, and a presigned link that
 * has expired is fixed by asking for a new one, which is what running again does.
 */
const RETRYABLE_DECODE_MARKERS = [
  'could not download the model result',
  'model result .npy is truncated',
  'model result is a string but not a download url',
];

const messageOf = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).toLowerCase();

/** True when an error is one of the result-decoding failures listed above. */
export const isResultDecodeError = (error: unknown): boolean => {
  const msg = messageOf(error);
  return RESULT_DECODE_MARKERS.some(m => msg.includes(m));
};

/** True when a result-decoding failure is worth retrying rather than reporting. */
export const isRetryableResultError = (error: unknown): boolean => {
  const msg = messageOf(error);
  return RETRYABLE_DECODE_MARKERS.some(m => msg.includes(m));
};

/** Appended to a retryable decoding failure. */
export const RETRY_RESULT_HINT =
  'The model itself ran, so this is a problem collecting its result. Try running it again, and ' +
  'report it if it keeps happening.';

/** Appended to a decoding failure that running again will not change. */
export const REPORT_RESULT_HINT =
  'The model itself ran, so this is a problem reading its result rather than a problem with the ' +
  'model. Please report it.';

/** The four arguments the model page's info panel takes, decided from the error alone. */
export interface RunFailureBanner {
  message: string;
  waiting: boolean;
  error: boolean;
  notice: boolean;
}

/**
 * Choose the banner for a failed run.
 *
 * This is here rather than inline in the component because it is policy, not presentation, and
 * inline it could not be tested: review round 1 of the unusable-output change measured that
 * deleting the branch which routes an unusable-output error to its own message left every unit
 * test green, while the page went back to blaming the model for a run that had succeeded.
 *
 * The ordering is deliberate. Runtime-starting is checked first because it is transient and not a
 * fault, then unusable-output, which is a success the page cannot read. Anything else falls back
 * to the generic line, and that fallback is what must catch a raw TypeError: showing a decoder's
 * stack trace to a user tells them nothing.
 *
 * Cancellation is NOT handled here. The caller returns early for it, because a cancelled run also
 * has to keep the progress dialog on its terminal state, which is more than a banner choice.
 */
export const bannerForRunFailure = (error: unknown): RunFailureBanner => {
  if (isRuntimeStartingError(error)) {
    return { message: RUNTIME_STARTING_MESSAGE, waiting: false, error: false, notice: true };
  }
  if (isUnusableOutputError(error)) {
    // Already written to name what came back, so show it as it stands.
    return {
      message: error instanceof Error ? error.message : String(error),
      waiting: false,
      error: true,
      notice: false,
    };
  }
  if (isResultDecodeError(error)) {
    // These name their own cause, so the message is shown as it stands and only the advice is
    // added. The advice is the part a visitor acts on: whether to press Run again or to tell
    // somebody, which the old fixed banner could not express at all.
    const raw = error instanceof Error ? error.message : String(error);
    const hint = isRetryableResultError(error) ? RETRY_RESULT_HINT : REPORT_RESULT_HINT;
    return { message: `${raw} ${hint}`, waiting: false, error: true, notice: false };
  }
  return { message: GENERIC_RUN_FAILURE_MESSAGE, waiting: false, error: true, notice: false };
};

/** The fields `imjoyToTfjs` requires on an inline imjoy ndarray. */
const IMJOY_NDARRAY_FIELDS = ['_rvalue', '_rdtype', '_rshape'];

const quoteNames = (names: string[]): string =>
  names.length ? names.map(n => `"${n}"`).join(', ') : 'nothing';

/**
 * Describe a runner result this page cannot decode, or return null when it can.
 *
 * Deliberately NOT a type guard on the happy path: the caller keeps using the value it
 * already has, so a decode that works is untouched by this check.
 *
 * @param result the whole `status.result` dict the runner replied with
 * @param key    the output name taken from the model description, e.g. "output0"
 */
export const describeUnusableOutput = (result: unknown, key: string): string | null => {
  if (result === null || result === undefined) {
    return `${UNUSABLE_OUTPUT_PREFIX} It returned no outputs at all.`;
  }
  if (typeof result !== 'object') {
    return (
      `${UNUSABLE_OUTPUT_PREFIX} It returned a single ${typeof result} where a set of ` +
      `named outputs was expected.`
    );
  }

  const bag = result as Record<string, unknown>;
  if (!(key in bag)) {
    return (
      `${UNUSABLE_OUTPUT_PREFIX} This model declares an output named "${key}", and the ` +
      `BioEngine returned ${quoteNames(Object.keys(bag))} instead.`
    );
  }

  const value = bag[key];
  if (value === null || value === undefined) {
    return `${UNUSABLE_OUTPUT_PREFIX} The output named "${key}" came back empty.`;
  }
  // A STRING IS NOT JUDGED HERE, and this is the one case that changed when this work was
  // rebuilt. It used to return "this page cannot download a linked result yet", which was
  // true when it was written and is now false: the page follows the link, in
  // `resolveResultMember`. Judging the string here failed a run that was about to succeed,
  // and main's own test for a URL-delivered result measured exactly that. Whether a string
  // is usable is therefore decided by trying it, and the decode errors that come back from
  // that attempt are classified by `isResultDecodeError` below.
  if (typeof value === 'string') {
    return null;
  }
  if (typeof value !== 'object') {
    return (
      `${UNUSABLE_OUTPUT_PREFIX} The output named "${key}" came back as a ` +
      `${typeof value} rather than as image data.`
    );
  }

  const holder = value as Record<string, unknown>;
  const missing = IMJOY_NDARRAY_FIELDS.filter(f => holder[f] === undefined);
  if (missing.length) {
    return (
      `${UNUSABLE_OUTPUT_PREFIX} The output named "${key}" is missing the ` +
      `${missing.length === 1 ? 'field' : 'fields'} ${quoteNames(missing)} that this ` +
      `page needs to read image data.`
    );
  }

  return null;
};
