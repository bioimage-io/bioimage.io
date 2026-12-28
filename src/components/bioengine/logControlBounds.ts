/**
 * What the deployments dialog's log controls may send, and why.
 *
 * Extracted from the dialog so the arithmetic can be asserted directly, on
 * every boundary, without driving a form for each case. The dialog itself is
 * rendered in `AppDeploymentsStatusDialog.logControls.test.tsx`, which is where
 * the behaviour a USER sees is asserted. Both exist on purpose: this file
 * answers "what number comes out", that one answers "what is in the box".
 *
 * (An earlier version of this comment said the dialog "needs a live Hypha
 * service to render at all", and used that as the reason for extracting the
 * arithmetic. A review showed it is false: the dialog takes
 * `fetchApplicationStatus` as a PROP, so a mock mounts it with no service and
 * no network. The extraction is still worth having, for the reason above, but
 * it was never a substitute for rendering.)
 *
 * THE DEFECT THIS REPLACES. The two inputs read
 * `parseInt(e.target.value || '0', 10)`, so an EMPTY box became 0, and the
 * helper line beside them said, on screen, "Use -1 for all available logs or
 * all previous replicas". On `logs_tail` both of those values do something
 * other than what they read like:
 *
 *  - `logs_tail: 0` was forwarded to Ray's log agent as `lines=0`, which Ray
 *    treats as falsy and expands to a THOUSAND lines. So "none" was the single
 *    largest reply of any value. From worker 0.16.164 it returns no log text
 *    at all instead, with the replica still listed and its metadata intact.
 *    Both behaviours are defensible on their own. What is not defensible is
 *    that this dialog can talk to a worker on either side of that upgrade, so
 *    one value would mean two opposite things with nothing on screen to say
 *    which one the site in front of you has.
 *  - `logs_tail: -1` ("all available logs") read only the first chunk of the
 *    file, and from the START of it, so it returned the OLDEST output and
 *    silently dropped everything after; on a large log it failed outright with
 *    a decode error, returning no lines and no metadata keys at all. From
 *    worker 0.16.166 it returns the whole stream, capped at 4 MiB per stream:
 *    past that the oldest bytes are dropped and the first line says how many.
 *
 * NEITHER OF THOSE IS A FACT ABOUT `n_previous_replica`, and an earlier version
 * of this file treated them as though they were. It set that field's floor to 0
 * and claimed "nothing is lost that ever worked", which a review refuted by
 * reading the worker: `n_previous_replica: -1` takes `dead_replica_ids[::-1]`,
 * every dead replica, and works. Flooring the field at 0 withdrew a working
 * value for a reason that belonged to the other field. So the two floors are
 * now set from the two fields' own behaviour, which is the whole reason they
 * are separate constants.
 */

/**
 * The fewest log lines the control may ask for.
 *
 * 1 rather than 0 is the worker maintainer's own recommendation for a pane
 * that may reach either side of the 0.16.164 upgrade, and -1 is the value
 * measured as broken on this field. When every site has rolled past 0.16.164,
 * 0 becomes meaningful and offerable (the replica list and its states with no
 * log text, which is the cheap status reply) and this floor can drop to 0 with
 * a label saying so.
 */
export const LOG_TAIL_MIN = 1;

/**
 * The fewest previous replicas the control may ask for.
 *
 * -1, because -1 is a working value on this field and means "every stopped
 * replica": the worker's own code takes `dead_replica_ids[::-1]` for it. It is
 * the floor rather than a special case, so anything below it clamps up to it
 * instead of being refused.
 *
 * Note what 0 does on this field, because it is not "nothing" and an earlier
 * version of this file said it was "live replicas only": 0 reports the
 * `death_cause` of EVERY abnormally dead replica, without their logs, plus a
 * count of the deliberately stopped ones. That is a cheap status answer, not an
 * empty one, and the control now says so on screen.
 */
export const N_PREVIOUS_MIN = -1;

/**
 * One count input's committed value, or the value it already had.
 *
 * Returning the previous value for unparseable input is what keeps a number out
 * of the request that the user never asked for. It is NOT what makes the box
 * render empty: a controlled numeric input handed back an unchanged value has
 * the old number written straight back into it by React, so the box refused to
 * clear. Measured, not reasoned about: rendering the dialog, reading 30 from
 * the box, and firing `change('')` leaves `box.value === "30"`.
 *
 * What makes the box clearable is the DRAFT below, which holds the raw string
 * while the field is being edited. This function is the commit step.
 *
 * The clamp lives here and not only in the input's `min` attribute, because
 * `min` governs the stepper and form validation and does not stop a value
 * that is typed or pasted in.
 */
export function readCountInput(raw: string, min: number, previous: number): number {
  const parsed = Number.parseInt(raw, 10);
  // `Number.isFinite` and not `!Number.isNaN`, and the difference is
  // reachable rather than theoretical: a long enough run of digits overflows,
  // and `Number.parseInt('9'.repeat(400), 10)` is `Infinity`, which is not
  // NaN. A `!isNaN` check would forward that to the worker as a log-line
  // count. Pasting into the box is all it takes.
  if (!Number.isFinite(parsed)) return previous;
  return Math.max(min, parsed);
}

/**
 * What a count input should DISPLAY.
 *
 * `undefined` draft means "not being edited", so show the committed number.
 * An empty-string draft is a user who has cleared the box, and it must survive
 * as an empty box: that is the whole point of the draft, and it is the case the
 * previous version got wrong.
 */
export function countInputValue(draft: string | undefined, committed: number): string {
  return draft === undefined ? String(committed) : draft;
}

/**
 * Whether a raw draft string is worth committing yet.
 *
 * An empty box, a lone `-`, or anything else that does not parse is a user
 * mid-edit. The committed number stays where it was, so whatever is sent while
 * the box sits empty is the last number the user actually chose, not 0 and not
 * NaN.
 */
export function shouldCommitDraft(raw: string): boolean {
  return Number.isFinite(Number.parseInt(raw, 10));
}
