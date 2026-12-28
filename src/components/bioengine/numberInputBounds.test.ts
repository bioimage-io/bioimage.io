/**
 * What the wizard's number boxes commit, asserted on the arithmetic directly.
 *
 * This file answers "what number comes out". `BioEngineGuide.numberBounds.test.tsx`
 * answers the different and more important question: can a user get an
 * out-of-range value into the command by typing into the rendered page. Both
 * exist on purpose. A handler test alone proves the coercion and says nothing
 * about reachability, and reachability is the whole claim of the row this fixes.
 *
 * Every expectation below was run against the OLD code first, and the ones that
 * describe the defect failed there, so none of them is a tautology written
 * after the fact.
 */
import {
  WIZARD_BOUNDS,
  boundedInputValue,
  commitBoundedInt,
  commitOptionalBoundedInt,
} from './numberInputBounds';

// Read from the shipped table, not copied out of it. An arm that spelled out
// `64` would go red the day the product raises the CPU ceiling, on a change
// that is correct, and the cheap way to clear that is to edit the number
// without reading the arm. The expectations below are written as properties of
// whatever range is declared.
const CPUS = WIZARD_BOUNDS.cpus;
const GPUS = WIZARD_BOUNDS.gpus;
const MEMORY = WIZARD_BOUNDS.memory;

describe('commitBoundedInt', () => {
  describe('the defect: a value outside the range used to reach the command', () => {
    it('clamps a negative up to the floor', () => {
      // `parseInt('-5') || 1` was -5, because -5 is truthy. The worker refuses a
      // head CPU count that is not above 0 in single-machine mode, and raises
      // that refusal after authentication, so this one cost a login and a wait.
      expect(commitBoundedInt('-5', CPUS)).toBe(CPUS.min);
      expect(commitBoundedInt('-1', GPUS)).toBe(GPUS.min);
    });

    it('clamps a value above the ceiling down to it', () => {
      expect(commitBoundedInt('999', CPUS)).toBe(CPUS.max);
      expect(commitBoundedInt('100', GPUS)).toBe(GPUS.max);
      expect(commitBoundedInt('99999', MEMORY)).toBe(MEMORY.max);
    });

    it('reads the WHOLE string, so 1e3 is a thousand and not a one', () => {
      // `parseInt('1e3', 10)` stops at the `e` and returns 1, which is truthy,
      // so the old fallback did not fire: the user asked for 1000 and silently
      // got 1. In a memory field that is a plausible thing to type.
      expect(commitBoundedInt('1e3', MEMORY)).toBe(MEMORY.max);
      // 1e1 is 10, which is inside every range here, so this half shows the
      // exponent being READ rather than merely being clamped away.
      expect(commitBoundedInt('1e1', CPUS)).toBe(10);
    });

    it('rounds a decimal rather than truncating it', () => {
      // `parseInt('3.7')` was 3. Rounding is the honest reading of 3.7 in an
      // integer field, and the box is normalised on blur so the user sees it.
      expect(commitBoundedInt('3.7', CPUS)).toBe(4);
      expect(commitBoundedInt('3.2', CPUS)).toBe(3);
      expect(commitBoundedInt('0.4', GPUS)).toBe(GPUS.min);
    });
  });

  describe('what already worked, which the fix must not break', () => {
    it('an empty box lands on the floor', () => {
      expect(commitBoundedInt('', CPUS)).toBe(CPUS.min);
      expect(commitBoundedInt('', GPUS)).toBe(GPUS.min);
      expect(commitBoundedInt('   ', CPUS)).toBe(CPUS.min);
    });

    it('zero lands on the floor, which is zero itself where zero is allowed', () => {
      expect(commitBoundedInt('0', CPUS)).toBe(CPUS.min);
      expect(commitBoundedInt('0', GPUS)).toBe(GPUS.min);
      expect(commitBoundedInt('0', MEMORY)).toBe(MEMORY.min);
    });

    it('text that is not a number at all lands on the floor', () => {
      expect(commitBoundedInt('abc', CPUS)).toBe(CPUS.min);
      expect(commitBoundedInt('-', CPUS)).toBe(CPUS.min);
      expect(commitBoundedInt('.', GPUS)).toBe(GPUS.min);
    });

    it('an in-range value is returned unchanged', () => {
      expect(commitBoundedInt('4', CPUS)).toBe(4);
      expect(commitBoundedInt('24', MEMORY)).toBe(24);
    });

    it('the bounds themselves are allowed, so the range is inclusive', () => {
      expect(commitBoundedInt(String(CPUS.min), CPUS)).toBe(CPUS.min);
      expect(commitBoundedInt(String(CPUS.max), CPUS)).toBe(CPUS.max);
      expect(commitBoundedInt(String(GPUS.min), GPUS)).toBe(GPUS.min);
      expect(commitBoundedInt(String(GPUS.max), GPUS)).toBe(GPUS.max);
    });
  });

  it('an overflowing run of digits does not become Infinity in the command', () => {
    // Reachable by pasting, not theoretical: `Number('1'.repeat(400))` is
    // `Infinity`, which is NOT NaN, so a `!isNaN` guard would forward it.
    // `Math.min(max, Infinity)` would land on the ceiling by accident; it is
    // treated as unparseable instead, which is the same answer for a different
    // and deliberate reason.
    expect(Number.isFinite(Number('1'.repeat(400)))).toBe(false);
    expect(commitBoundedInt('1'.repeat(400), CPUS)).toBe(CPUS.min);
  });

  it('never returns a value outside the bounds, over a swept range of inputs', () => {
    // A property rather than another table: the cases above name the inputs I
    // thought of, and this one covers the ones I did not.
    const raws = ['-1000', '-1', '0', '1', '7', '63', '64', '65', '1000', '3.5', '1e9', 'x', ''];
    for (const bounds of [CPUS, GPUS, MEMORY]) {
      for (const raw of raws) {
        const value = commitBoundedInt(raw, bounds);
        expect(Number.isInteger(value)).toBe(true);
        expect(value).toBeGreaterThanOrEqual(bounds.min);
        expect(value).toBeLessThanOrEqual(bounds.max);
      }
    }
  });
});

describe('commitOptionalBoundedInt', () => {
  const MAX_WORKERS = WIZARD_BOUNDS.slurmMaxWorkers;

  it('keeps an empty box empty, because empty means "let the worker choose"', () => {
    // Collapsing this to the floor would silently change the command from
    // omitting --max-workers to pinning it at one worker.
    expect(commitOptionalBoundedInt('', MAX_WORKERS)).toBe('');
    expect(commitOptionalBoundedInt('  ', MAX_WORKERS)).toBe('');
  });

  it('clamps everything else exactly as the required fields do', () => {
    expect(commitOptionalBoundedInt('-5', MAX_WORKERS)).toBe(MAX_WORKERS.min);
    expect(commitOptionalBoundedInt('999', MAX_WORKERS)).toBe(MAX_WORKERS.max);
    expect(commitOptionalBoundedInt('10', MAX_WORKERS)).toBe(10);
  });

  it('text that is not a number lands on the floor, NOT on empty', () => {
    // Worth its own case: 'abc' is not a user asking for the default, it is a
    // user who typed something unusable, and turning it into an omitted flag
    // would be a different command from the one they can see.
    expect(commitOptionalBoundedInt('abc', MAX_WORKERS)).toBe(MAX_WORKERS.min);
  });
});

describe('boundedInputValue', () => {
  it('shows the committed number when the field is not being edited', () => {
    expect(boundedInputValue(undefined, 4)).toBe('4');
    expect(boundedInputValue(undefined, '')).toBe('');
  });

  it('shows an empty draft as an empty box, which is what makes it clearable', () => {
    // The measured failure this exists for: a controlled numeric input handed
    // back an unchanged value has the old number written straight back in by
    // React, so backspace on `4` leaves `4`. The component test drives that
    // through a real box.
    expect(boundedInputValue('', 4)).toBe('');
  });

  it('shows a part-typed draft verbatim, so the clamp does not fight the typist', () => {
    // Without this, typing `65535` into a box with a ceiling of 65535 clamps
    // every intermediate keystroke, and a lower ceiling rewrites the box
    // character by character.
    expect(boundedInputValue('6', 10001)).toBe('6');
    expect(boundedInputValue('-', 4)).toBe('-');
    expect(boundedInputValue('3.', 4)).toBe('3.');
  });
});

describe('WIZARD_BOUNDS', () => {
  it('declares a sane, finite range for every field', () => {
    // Reading the table rather than pinning its numbers means an arm can no
    // longer notice a ceiling being moved. This is what replaces that: a range
    // may MOVE, deliberately, but it may not become infinite, inverted or
    // fractional, and that is what a clamp being quietly disabled looks like.
    const names = Object.keys(WIZARD_BOUNDS);
    expect(names.length).toBe(10);
    for (const name of names) {
      const { min, max } = WIZARD_BOUNDS[name as keyof typeof WIZARD_BOUNDS];
      expect(Number.isInteger(min)).toBe(true);
      expect(Number.isInteger(max)).toBe(true);
      expect(min).toBeGreaterThanOrEqual(0);
      expect(max).toBeGreaterThan(min);
    }
  });

  /**
   * WHICH fields may have a floor of zero, and which may not.
   *
   * The arm above deliberately reads the table instead of pinning its numbers,
   * so a ceiling can be moved without a test saying no. That has a cost a
   * reviewer measured: lowering the head CPU floor from 1 to 0 keeps every
   * other case in both files green, because they all derive their expectations
   * from the same table. The clamp would then be doing its job perfectly and
   * letting through the one value the worker refuses.
   *
   * So the floors are pinned HERE, by meaning rather than by number, as a
   * partition that has to cover every field. Each side is a claim about the
   * worker, not about the wizard, which is why it is worth a literal:
   *
   *  - zero is a REQUEST: no GPU at all, or "work the memory out yourself".
   *  - zero is a REFUSAL: no CPU, no shared memory, no worker, port 0. The
   *    head CPU count is the one with a named consequence, since the worker
   *    rejects a count that is not above zero only AFTER authenticating, so
   *    the user pays a login and a wait to be told.
   *
   * A deliberate change to either side is one line here, with the reason it
   * changed. That is the difference between a pin and a guard.
   */
  it('zero is a floor only where zero is a value a user can mean', () => {
    const ZERO_IS_MEANINGFUL: Array<keyof typeof WIZARD_BOUNDS> = ['gpus', 'slurmDefaultNumGpus', 'memory'];
    const ZERO_IS_REFUSED: Array<keyof typeof WIZARD_BOUNDS> = [
      'cpus',
      'shmSizeGb',
      'slurmDefaultNumCpus',
      'slurmDefaultMemPerCpu',
      'slurmMaxWorkers',
      'slurmMinGpuPower',
      'clientServerPort',
    ];

    // The partition is total, so a new field cannot slip in unclassified.
    expect([...ZERO_IS_MEANINGFUL, ...ZERO_IS_REFUSED].sort()).toEqual(Object.keys(WIZARD_BOUNDS).sort());

    for (const name of ZERO_IS_MEANINGFUL) {
      expect(WIZARD_BOUNDS[name].min).toBe(0);
    }
    for (const name of ZERO_IS_REFUSED) {
      expect(WIZARD_BOUNDS[name].min).toBeGreaterThanOrEqual(1);
    }
  });
});
