/**
 * What the worker setup wizard's number boxes may put into the generated
 * command, and why that is not the same question as what `min` and `max` say.
 *
 * THE DEFECT THIS REPLACES. Nine `<input type="number">` fields in
 * `BioEngineGuide.tsx` carried `min` and `max`, and eight of their handlers
 * ignored both:
 *
 *     onChange={(e) => setCpus(parseInt(e.target.value) || 1)}
 *
 * On `<input type="number">`, `min` and `max` constrain the SPINNER and the
 * element's own validity state. They do not stop a typed or pasted value from
 * reaching `onChange`, and the wizard reads no validity anywhere: no
 * `checkValidity`, no `reportValidity`, no `required`, no form submission. So
 * the bounds were decoration, and whatever the handler committed went into the
 * command the user is told to copy and run.
 *
 * Measured on the four inputs that matter, rather than reasoned about:
 *
 *     ""    -> the fallback (1 or 0)      "abc" -> the fallback
 *     "0"   -> the fallback               "-5"  -> -5     REACHED THE COMMAND
 *     "999" -> 999   REACHED THE COMMAND  "3.7" -> 3      silently truncated
 *     "1e3" -> 1     silently became 1, not 1000
 *
 * Only the out-of-range side was broken: empty and zero happened to be caught,
 * because 0 is falsy and every fallback was the field's floor. That is luck,
 * not design, and the `|| fallback` idiom usually carries the opposite hazard.
 *
 * `-5` has a named consequence rather than merely looking odd. The worker
 * refuses a head CPU count that is not above 0 in `--mode single-machine`, and
 * it raises that refusal AFTER authentication, not while parsing arguments. So
 * the user copies the command, runs it, completes an interactive login or
 * supplies a token, waits, and only then learns the number was never usable. A
 * user without a token stops at the login prompt and never sees the message at
 * all. The wizard is the only place that can catch it early.
 *
 * `1e3` deserves its own line: `parseInt` stops at the `e` and yields `1`,
 * which is truthy, so the fallback does not fire and the user silently gets 1
 * where they asked for 1000. In a memory field that is a plausible thing to
 * type. `Number` is used below precisely because it reads the whole string.
 */

/** The inclusive range a wizard number box may commit. */
export interface Bounds {
  readonly min: number;
  readonly max: number;
}

/**
 * The integer a bounded field commits for a raw box value.
 *
 * ALWAYS IN RANGE, by construction, so no caller has to remember to clamp. A
 * value below the floor clamps up, above the ceiling clamps down, and anything
 * that is not a number at all lands on the floor, which is what the old
 * `parseInt(v) || 1` idiom already did for an empty or unparseable box. That
 * part was not broken and is deliberately kept: an empty box commits the floor
 * rather than the previous value, so the command on screen never carries a
 * number nobody can see the origin of.
 *
 * `Number`, NOT `Number.parseInt`, and the difference is the `1e3` case above.
 * `Number('1e3')` is 1000, which then clamps to the field's ceiling and is
 * shown back in the box; `parseInt('1e3', 10)` is 1, which looks deliberate and
 * is not.
 *
 * `Math.round`, not truncation, for `3.7`. These are integer fields (cores,
 * GPUs, gigabytes), and rounding is reported back into the box on blur, so a
 * typed `3.7` becomes a visible `4` rather than a silent `3`.
 *
 * `Number.isFinite` and not `!Number.isNaN`: `Number('1e999')` is `Infinity`,
 * which is not NaN, and `Math.min(max, Infinity)` would be the ceiling, which
 * is arguably fine but arrives by accident. Infinity is treated as "not a
 * number the user meant" and lands on the floor with every other unparseable
 * entry.
 */
export function commitBoundedInt(raw: string, { min, max }: Bounds): number {
  const trimmed = raw.trim();
  // Explicit, though `Number('')` is 0 and 0 would clamp to the floor anyway
  // for every field here: the floors are 0 or 1. Written out so that a field
  // with a negative floor cannot silently start treating an empty box as 0.
  if (trimmed === '') return min;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return min;
  return Math.min(max, Math.max(min, Math.round(parsed)));
}

/**
 * The same, for a field whose EMPTY box is a meaningful committed value.
 *
 * Two of the nine are like this, and they are not an inconsistency. "Max
 * Workers" and "Ray Client Server Port" leave their flag out of the command
 * entirely when they are empty, so the worker picks. Collapsing an empty box to
 * the floor there would silently change the command from "you choose" to
 * "exactly one worker" or "port 1".
 */
export function commitOptionalBoundedInt(raw: string, bounds: Bounds): number | '' {
  return raw.trim() === '' ? '' : commitBoundedInt(raw, bounds);
}

/**
 * The same, for a field where a number below the range means "off".
 *
 * The lowest GPU power is one: whoever types 0 wants no limit. Raised to the
 * floor of 1 W it would switch the worker's power check on, which replaces the
 * ordinary check for idle GPUs, and hardly any GPU draws less than 1 W.
 */
export function commitOffOrBoundedInt(raw: string, bounds: Bounds): number | '' {
  return Number(raw) >= bounds.min ? commitOptionalBoundedInt(raw, bounds) : '';
}

/**
 * What a bounded box should DISPLAY.
 *
 * `undefined` draft means "not being edited", so show the committed value. Any
 * other draft is the raw string the user is part way through typing, and it has
 * to survive verbatim.
 *
 * WITHOUT THIS THE BOX CANNOT BE CLEARED, and that is measured rather than
 * assumed: a controlled numeric input handed back an unchanged value has the
 * old number written straight back into it by React, so pressing backspace on
 * `4` leaves `4` in the box. The same thing happened on the deployments
 * dialog's log controls and needed the same draft layer. It also matters for
 * the clamp: without a draft, typing `65535` into a box with a ceiling of 65535
 * clamps every intermediate keystroke, so `6` becomes `6`, `65` becomes `65`,
 * and a ceiling lower than the target fights the user character by character.
 *
 * The draft is dropped on blur, so the box then shows exactly the number the
 * command carries. That is the whole point of rounding and clamping being
 * visible rather than silent.
 */
export function boundedInputValue(draft: string | undefined, committed: number | ''): string {
  return draft === undefined ? String(committed) : draft;
}

/**
 * The range each number box may commit, in ONE place.
 *
 * These were already written on the inputs as `min` and `max` attributes and
 * ignored by eight of the nine handlers; see this file's header for what those
 * attributes do and do not do. Naming them here keeps the attribute and the
 * clamp from drifting apart, because both now read the same constant.
 *
 * EXPORTED so the tests read this object rather than their own copy of the
 * numbers. An arm that spelled out `64` would fail the day the product raises
 * the CPU ceiling, on a change that is deliberate and correct, and the cheapest
 * way to clear that failure is to edit the number without reading why it is
 * there. The arms assert the clamping PROPERTY against whatever is declared
 * here, plus one arm that the declarations themselves are sane.
 *
 * The numbers are the ones the wizard already displayed, unchanged, with one
 * addition: the Ray client server port had no bounds at all, and 1 to 65535 is
 * the range a TCP port can take.
 */
export const WIZARD_BOUNDS = {
  clientServerPort: { min: 1, max: 65535 },
  slurmDefaultNumCpus: { min: 1, max: 128 },
  slurmDefaultNumGpus: { min: 0, max: 16 },
  slurmDefaultMemPerCpu: { min: 1, max: 128 },
  slurmMaxWorkers: { min: 1, max: 64 },
  slurmMinGpuPower: { min: 1, max: 1000 },
  shmSizeGb: { min: 1, max: 256 },
  cpus: { min: 1, max: 64 },
  gpus: { min: 0, max: 16 },
  memory: { min: 0, max: 512 },
} as const;
