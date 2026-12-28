/**
 * The scaling readers, tested directly.
 *
 * WHY THIS FILE EXISTS SEPARATELY from the dialog's render tests, which is a
 * finding rather than a preference: a `type="number"` input SANITISES a value
 * it cannot parse, so `e.target.value` is `""` for a half-typed "0." and the
 * mid-typing branch of `shouldCommitFloatDraft` is unreachable through the UI.
 * A render test that fires `change(box, '0.')` therefore proves nothing about
 * that branch, and a mutant that broke it stayed green against exactly such a
 * test. The branch is only observable here, so this is where it is asserted.
 *
 * The companion render tests still matter and are not duplicated here: they
 * cover what the readers CANNOT show, which is React writing an unchanged
 * controlled value back into the box.
 */
import {
  AUTOSCALING_TARGET_KEY,
  MAX_REPLICAS_MIN,
  MIN_REPLICAS_MIN,
  NUM_REPLICAS_MIN,
  TARGET_FLOOR_EXCLUSIVE,
  TARGET_STEP,
  readFloatInput,
  readIntInput,
  shouldCommitFloatDraft,
} from './scalingBounds';

describe('the bounds the worker was measured to accept', () => {
  it('names the live Ray key, not the one Ray retired', () => {
    expect(AUTOSCALING_TARGET_KEY).toBe('target_ongoing_requests');
  });

  it('floors a fixed replica count at 1, and min replicas at 0', () => {
    // The asymmetry is the point: the worker refuses num_replicas=0 outright,
    // and reaches the idle state through autoscaling_config.min_replicas=0.
    expect(NUM_REPLICAS_MIN).toBe(1);
    expect(MIN_REPLICAS_MIN).toBe(0);
    expect(MAX_REPLICAS_MIN).toBe(1);
  });

  it('bounds the target below but not at 1, and allows a decimal step', () => {
    expect(TARGET_FLOOR_EXCLUSIVE).toBe(0);
    // Without step="any" a browser's number input refuses decimals outright,
    // so the fractional values the worker accepts could not be typed.
    expect(TARGET_STEP).toBe('any');
  });
});

describe('readIntInput does NOT clamp', () => {
  // The whole reason this reader is not `logControlBounds.readCountInput`.
  it('returns an out-of-range number unchanged, so the validator can name it', () => {
    expect(readIntInput('0', MAX_REPLICAS_MIN, 4)).toBe(0);
    expect(readIntInput('-3', MIN_REPLICAS_MIN, 1)).toBe(-3);
    expect(readIntInput('0', NUM_REPLICAS_MIN, 2)).toBe(0);
  });

  it('keeps the previous value for anything that is not a number', () => {
    expect(readIntInput('', MAX_REPLICAS_MIN, 7)).toBe(7);
    expect(readIntInput('-', MIN_REPLICAS_MIN, 2)).toBe(2);
    expect(readIntInput('abc', NUM_REPLICAS_MIN, 3)).toBe(3);
  });

  it('keeps the previous value for a run of digits that overflows to Infinity', () => {
    // `Number.parseInt('9'.repeat(400), 10)` is Infinity, which is not NaN, so
    // an `!isNaN` check would forward it as a replica count.
    expect(readIntInput('9'.repeat(400), NUM_REPLICAS_MIN, 2)).toBe(2);
  });

  it('parses an ordinary value', () => {
    expect(readIntInput('5', NUM_REPLICAS_MIN, 1)).toBe(5);
  });
});

describe('readIntInput does NOT truncate', () => {
  // `parseInt` read 2.5 as 2 and 1e3 as 1, so a value Ray refuses
  // (`int_from_float`) was sent as a smaller whole number with no error.
  it('keeps a fractional value as typed, so the validator can refuse it', () => {
    expect(readIntInput('2.5', NUM_REPLICAS_MIN, 4)).toBe(2.5);
    expect(readIntInput('1.5', MIN_REPLICAS_MIN, 0)).toBe(1.5);
  });

  it('reads exponent notation as the number it means, not its leading digit', () => {
    expect(readIntInput('1e3', MAX_REPLICAS_MIN, 2)).toBe(1000);
  });
});

describe('readFloatInput keeps fractions and does NOT clamp', () => {
  it('keeps the fractional values the worker accepts', () => {
    expect(readFloatInput('0.5', TARGET_FLOOR_EXCLUSIVE, 2)).toBe(0.5);
    expect(readFloatInput('0.8', TARGET_FLOOR_EXCLUSIVE, 2)).toBe(0.8);
    expect(readFloatInput('1e-9', TARGET_FLOOR_EXCLUSIVE, 2)).toBe(1e-9);
  });

  it('returns an out-of-range number unchanged rather than hiding it', () => {
    expect(readFloatInput('0', TARGET_FLOOR_EXCLUSIVE, 2)).toBe(0);
    expect(readFloatInput('-2', TARGET_FLOOR_EXCLUSIVE, 2)).toBe(-2);
  });

  it('keeps the previous value for an empty or unparseable box', () => {
    expect(readFloatInput('', TARGET_FLOOR_EXCLUSIVE, 3)).toBe(3);
    expect(readFloatInput('abc', TARGET_FLOOR_EXCLUSIVE, 3)).toBe(3);
    expect(readFloatInput('Infinity', TARGET_FLOOR_EXCLUSIVE, 3)).toBe(3);
  });

  it('does not truncate, which is how the old parseInt lost 0.8', () => {
    expect(readFloatInput('0.8', TARGET_FLOOR_EXCLUSIVE, 2)).not.toBe(0);
  });
});

describe('shouldCommitFloatDraft tells a finished number from one being typed', () => {
  it('commits a complete number, INCLUDING an invalid one', () => {
    // 0 must commit. An earlier version required > 0 here, so a typed 0 never
    // reached the form state, the box reverted on blur, and the user was never
    // told the value was refused.
    expect(shouldCommitFloatDraft('0')).toBe(true);
    expect(shouldCommitFloatDraft('-2')).toBe(true);
    expect(shouldCommitFloatDraft('2')).toBe(true);
    expect(shouldCommitFloatDraft('0.5')).toBe(true);
    expect(shouldCommitFloatDraft('.5')).toBe(true);
    expect(shouldCommitFloatDraft('1e-9')).toBe(true);
  });

  it('does NOT commit a mid-typing state', () => {
    // Unreachable through a number input, which sanitises these to "", and so
    // only assertable here. Committing them would flash an error at someone on
    // their way to 0.5.
    expect(shouldCommitFloatDraft('0.')).toBe(false);
    expect(shouldCommitFloatDraft('.')).toBe(false);
    expect(shouldCommitFloatDraft('-')).toBe(false);
    expect(shouldCommitFloatDraft('')).toBe(false);
    expect(shouldCommitFloatDraft('   ')).toBe(false);
    expect(shouldCommitFloatDraft('1e')).toBe(false);
  });

  it('does not commit text that Number() would coerce', () => {
    // `Number('')` is 0 and `Number(' ')` is 0, so a bare isFinite check would
    // treat an empty box as a committed zero.
    expect(shouldCommitFloatDraft('abc')).toBe(false);
    expect(shouldCommitFloatDraft('Infinity')).toBe(false);
  });
});
