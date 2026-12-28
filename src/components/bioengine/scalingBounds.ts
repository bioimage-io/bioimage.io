/**
 * What the worker actually accepts for a deployment's scaling entry, and the
 * one key name Ray renamed.
 *
 * Separate from the dialog for the same reason `logControlBounds.ts` is: these
 * are claims about ANOTHER repository's validator, so they need somewhere a
 * test can reach without mounting a dialog, and somewhere the source of each
 * number is written down next to it.
 *
 * Every bound below was measured on 2026-12-07 against the BioEngine worker's
 * `bioengine/apps/manager.py` `_validate_scaling_map` and Ray 2.55.1's
 * `AutoscalingConfig`. Where the two disagree about who enforces a bound it is
 * noted, because it decides which error text a user sees.
 */

/**
 * THE KEY RAY RENAMED, and the reason this module exists at all.
 *
 * Ray Serve's steady-state target was `target_num_ongoing_requests_per_replica`
 * and is now `target_ongoing_requests`. The old name appears in ZERO files of
 * the vendored Ray tree.
 *
 * This matters more than a rename usually would, twice over:
 *
 *  1. `AutoscalingConfig` is a pydantic model that IGNORES keys it does not
 *     declare. So while the worker passed the old name through, the value was
 *     dropped and the deployment ran on Serve's default of 2, with a healthy
 *     status and the declared value still sitting in the manifest where every
 *     reader assumed it was in force. Eight call sites in the worker
 *     repository were doing exactly that.
 *  2. The worker now REFUSES an unknown `autoscaling_config` key rather than
 *     letting Serve drop it (`_validate_scaling_map`: "unknown
 *     autoscaling_config key(s) [...]; Ray Serve would drop them silently").
 *     So the old name no longer fails quietly: it fails the whole deploy.
 *
 * The dialog sent the old name on every autoscaling save, and read it back when
 * loading an existing config, so it also never displayed an app's real target.
 */
export const AUTOSCALING_TARGET_KEY = 'target_ongoing_requests';

/**
 * `num_replicas` floor. ONE, not zero.
 *
 * BioEngine refuses first, before Ray: "has num_replicas=0; must be >= 1."
 * Ray's own message is "num_replicas is expected to larger than 0".
 *
 * The dialog previously offered `min={0}` and said on screen that 0 "frees all
 * replicas and pauses the app". That is not a supported state by this route and
 * the save was refused. Scaling to nothing-but-registered is reached through
 * `autoscaling_config.min_replicas: 0` instead, which IS first-class in the
 * worker ("Zero replicas is the correct idle state under min_replicas: 0").
 */
export const NUM_REPLICAS_MIN = 1;

/**
 * `min_replicas` floor. ZERO is legitimate and is the idle state above.
 * Ray declares `ge=0`, default 1. A negative value is refused.
 */
export const MIN_REPLICAS_MIN = 0;

/**
 * `max_replicas` floor. Ray declares `gt=0`, default 1, so 0 is refused.
 *
 * The dialog's handler used to substitute 1 for an empty box. That is the one
 * substitution worth calling out rather than simply replacing: 1 is also Ray's
 * default, so the guess was indistinguishable from a real answer and hid a
 * refusal behind a plausible value.
 */
export const MAX_REPLICAS_MIN = 1;

/**
 * `target_ongoing_requests` is bounded BELOW but not at 1, and FRACTIONS ARE
 * ACCEPTED: 0.5 and 1e-9 are both taken, 0 and -2 are refused. Default 2, no
 * upper bound.
 *
 * So this field cannot be an integer input. The dialog used `parseInt` and
 * `min={1}`, which refused values the worker accepts and silently truncated the
 * ones a user typed: 0.8, which three of the worker's own apps declare, became
 * 0 and was then refused for being 0.
 *
 * Expressed as an exclusive floor because there is no smallest accepted value
 * to name. `STEP` is what lets a browser's number input offer decimals at all.
 */
export const TARGET_FLOOR_EXCLUSIVE = 0;
export const TARGET_STEP = 'any';

export { countInputValue, shouldCommitDraft } from './logControlBounds';

/**
 * Read an integer scaling input.
 *
 * DELIBERATELY NOT `logControlBounds.readCountInput`, which is the obvious
 * thing to reach for and is wrong here. That one ends `Math.max(min, parsed)`,
 * so it CLAMPS. Clamping is right for a log-line count, where the number only
 * shapes a query and the nearest legal value is a fine answer. It is wrong for
 * replica counts, because the clamp silently rewrites a refusal into a
 * plausible value:
 *
 *   typed `0` in max replicas -> clamped to 1 -> saved as 1
 *
 * and 1 is also Ray's default for that field, so the user cannot tell their
 * input was overruled. That is the exact substitution the worker's scaling
 * answer said to delete rather than keep ("coercing 0 to 1 matches Ray's
 * default and therefore hides a refusal behind a plausible value").
 *
 * So this reader PARSES and nothing more. An out-of-range number reaches the
 * form state, the validator names what is wrong with it, and Save stays
 * disabled until the user fixes it themselves. The floor is still passed in,
 * because the caller uses it for the input's `min` attribute and for the
 * message, but it is not applied here.
 *
 * NOR DOES IT TRUNCATE, for the same reason it does not clamp. It used to end
 * `Number.parseInt(raw, 10)`, which reads `2.5` as 2 and `1e3` as 1, so a
 * fractional replica count was sent as a smaller whole one with no error and
 * Save enabled. Ray refuses a fractional value for all three of these fields
 * (`int_from_float`), so truncating rewrote a refusal into a plausible value,
 * exactly as the clamp did. `Number` keeps what was typed: `2.5` stays 2.5 and
 * the validator says it must be a whole number, and `1e3` is read as the 1000
 * it means.
 *
 * `previous` is returned for anything unparseable, which keeps what WOULD BE
 * SENT where it was while the box is empty or half-typed. `Number.isFinite`
 * rather than `!Number.isNaN` for the reason the log reader documents: a long
 * enough run of digits parses to `Infinity`, which is not NaN.
 */
export function readIntInput(raw: string, _floor: number, previous: number): number {
  const trimmed = raw.trim();
  if (!trimmed) return previous;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return previous;
  return parsed;
}

/**
 * The same, for the one field that accepts fractions.
 *
 * Not the integer reader with a different floor: `parseInt` is integer-valued
 * by construction, so routing this field through it truncates 0.5 to 0, which
 * is how the old handler lost the fractional values the worker accepts.
 *
 * Like `readIntInput` above it does NOT enforce the floor. A typed 0 is a
 * number the user meant, and it belongs in the form state where the validator
 * can say what is wrong with it ("must be greater than 0"). Silently returning
 * the previous value instead would leave the box showing a figure the user did
 * not type and never explain why theirs vanished.
 */
export function readFloatInput(raw: string, _floorExclusive: number, previous: number): number {
  const trimmed = raw.trim();
  if (!trimmed) return previous;
  const parsed = Number(trimmed);
  if (!Number.isFinite(parsed)) return previous;
  return parsed;
}

/**
 * A complete decimal literal, used to tell a finished number from one still
 * being typed. Deliberately rejects a trailing "." and a lone "-" or ".".
 */
const COMPLETE_DECIMAL = /^-?(\d+(\.\d+)?|\.\d+)(e[-+]?\d+)?$/i;

/**
 * Whether a fractional draft is complete enough to commit.
 *
 * Note what this does NOT test: whether the number is in range. An earlier
 * version required `> 0` here, which meant a typed 0 was never committed, so
 * the box quietly reverted on blur and the user was never told their value was
 * refused. Range is the validator's job; this function only answers "has the
 * user finished typing a number".
 *
 * "0." and "." and "-" are mid-typing states, so they stay in the draft and
 * are resolved on blur. "0" is NOT a mid-typing state: it is a complete number
 * that happens to be invalid, and it commits so the error can be shown.
 */
export function shouldCommitFloatDraft(raw: string): boolean {
  return COMPLETE_DECIMAL.test(raw.trim());
}
