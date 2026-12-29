/**
 * When a model was last written to, in the words the published view shows.
 *
 * WHY THIS EXISTS, and it is not decoration. An in-place Save rewrites the files inside the
 * published version and adds no version: the version's own created_at never moves, and the
 * record's `last_modified` is the one field that does. So a contributor who edits, publishes and
 * then looks at the page sees the version he had, dated when he first published, and reads that
 * as "my edit did not take". The write was not lost and the read was not stale; the page simply
 * showed him nothing that had changed.
 *
 * `last_modified` is therefore the only honest "something moved" the published view can show, and
 * showing it is what keeps a correct in-place save from reading as a failed one.
 *
 * IT IS A MODULE, NOT A LINE IN THE COMPONENT, because the cases that matter are the ones a
 * browser run will not produce on demand: a missing field, a zero, a value in milliseconds
 * instead of seconds. Those are cheap to assert here and expensive to stage on a page.
 *
 * Pure: no React, no Hypha. The clock is only read through the value handed in.
 */

/**
 * Hypha records these as epoch SECONDS, which is why every call site multiplies by 1000
 * (`ArtifactDetails.tsx` and `ArtifactFiles.tsx` both do). A value handed in as milliseconds
 * would format as a date in the far future rather than failing, so it is rejected instead: see
 * `FAR_FUTURE_SECONDS` below.
 */
const SECONDS_TO_MS = 1000;

/**
 * Anything past this is not a timestamp in seconds, it is a timestamp in milliseconds handed in
 * by mistake. 2286-11-20 is where a millisecond value from the 1970s lands when it is read as
 * seconds, and no real `last_modified` is going to be beyond it.
 */
const FAR_FUTURE_SECONDS = 10_000_000_000;

/**
 * The formatted date, or null when there is nothing trustworthy to show.
 *
 * NULL IS A GUARD, NOT A CONVENIENCE. The caller renders the line only for a non-null result, so
 * a model whose record carries no `last_modified` shows no line at all rather than a line reading
 * "Invalid Date" or "1 January 1970". A wrong date here is worse than no date, because the whole
 * point of the line is to be the thing the user checks after a save.
 */
export function formatLastUpdated(epochSeconds: number | null | undefined): string | null {
  if (epochSeconds === null || epochSeconds === undefined) return null;
  if (typeof epochSeconds !== 'number' || !Number.isFinite(epochSeconds)) return null;
  if (epochSeconds <= 0) return null;
  if (epochSeconds >= FAR_FUTURE_SECONDS) return null;

  const d = new Date(epochSeconds * SECONDS_TO_MS);
  if (Number.isNaN(d.getTime())) return null;

  return d.toLocaleDateString('en-US', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/**
 * Did the record move since the moment handed in?
 *
 * The published view uses this to tell a page the user has just saved from a page he merely
 * opened. `before` is the `last_modified` the page held before the save ran, and `after` is the
 * one read back afterwards.
 *
 * EQUAL COUNTS AS NOT MOVED. A server whose clock resolution leaves the two equal is reported as
 * unchanged, which understates rather than overstates: the line is still shown, and only the
 * "just saved" emphasis is withheld. Claiming a move that did not happen is the failure mode this
 * whole row exists to remove, so the tie goes the quiet way.
 */
export function lastUpdatedMoved(
  before: number | null | undefined,
  after: number | null | undefined,
): boolean {
  if (typeof before !== 'number' || !Number.isFinite(before)) return false;
  if (typeof after !== 'number' || !Number.isFinite(after)) return false;
  return after > before;
}
