/**
 * Can a user get an out-of-range number into the command the wizard tells them
 * to copy and run?
 *
 * THIS IS THE CLAIM, and it is why these cases drive the rendered page rather
 * than calling the setters. `numberInputBounds.test.ts` proves the arithmetic;
 * it cannot prove reachability, and reachability was the open half of the
 * report. On `<input type="number">`, `min` and `max` govern the spinner and
 * the element's validity state, and this component reads validity nowhere, so
 * "the attribute is there" has never been evidence that a typed or pasted value
 * is stopped.
 */
import React from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import BioEngineGuide from './BioEngineGuide';
import { useHyphaStore } from '../../store/hyphaStore';
import { WIZARD_BOUNDS } from './numberInputBounds';

// The shipped table, not a copy of its numbers: an arm spelling out `64` would
// go red on a deliberate ceiling change. `numberInputBounds.test.ts` carries
// the arm that the table itself stays sane.
const B = WIZARD_BOUNDS;

jest.mock('../../store/hyphaStore');

beforeEach(() => {
  // Signed out, so nothing in this component reaches for a token or a server.
  // The wizard renders and generates its command either way: that is the point
  // of the page, and it is what makes this testable without a live Hypha.
  (useHyphaStore as unknown as jest.Mock).mockReturnValue({
    server: null,
    isLoggedIn: false,
    user: null,
  });
});

/** `?mode=human` selects the wizard; without it the page shows the agent panel. */
const openWizard = () =>
  render(
    <MemoryRouter initialEntries={['/bioengine/worker-setup?mode=human']}>
      <BioEngineGuide />
    </MemoryRouter>,
  );

/**
 * The number box belonging to a visible label.
 *
 * Climbs from the label to the nearest ancestor holding a number input, because
 * these labels carry no `htmlFor` and several of them sit beside an info
 * popover rather than directly beside their input.
 *
 * ASSERTS THAT THE ANCESTOR HOLDS EXACTLY ONE. Without that, a label whose own
 * block has no input would climb to the surrounding grid and silently return a
 * NEIGHBOURING field's box, and every assertion below would then be measuring
 * the wrong input while passing.
 */
const boxFor = (labelText: string): HTMLInputElement => {
  const label = screen.getByText(labelText, { selector: 'label' });
  let node: HTMLElement | null = label;
  while (node) {
    const found = node.querySelectorAll('input[type="number"]');
    if (found.length === 1) return found[0] as HTMLInputElement;
    if (found.length > 1) {
      throw new Error(`"${labelText}" climbed to a block holding ${found.length} number boxes`);
    }
    node = node.parentElement;
  }
  throw new Error(`no number box near the label "${labelText}"`);
};

/** Everything the page currently shows in a command block. */
const commandText = (): string =>
  Array.from(document.querySelectorAll('pre'))
    .map(pre => pre.textContent || '')
    .join('\n');

/** Type a value into a box the way a user does, then leave the field. */
const enter = async (box: HTMLInputElement, value: string) => {
  await userEvent.clear(box);
  if (value !== '') await userEvent.type(box, value);
  fireEvent.blur(box);
};

/**
 * Put a whole value in at once, the way a PASTE does, then leave the field.
 *
 * NOT THE SAME TEST AS `enter`, and the difference is what the reported defect
 * actually needed. Measured by reverting the component to origin/main and
 * re-running: typing `-5` with `enter` passes there, because the intermediate
 * `-` goes through `parseInt('-') || 1` and becomes `1`, so the `5` lands on
 * `1` and the box ends up holding `15`. A negative never reaches the command
 * by typing. It reaches it by pasting, where the whole string arrives in one
 * change event, and that is the case the row reported. An arm that only typed
 * would have been green on the broken code and green on the fixed code.
 */
const pasteInto = (box: HTMLInputElement, value: string) => {
  fireEvent.change(box, { target: { value } });
  fireEvent.blur(box);
};

/** Switch the wizard to the SLURM mode, where the per-worker fields live. */
const chooseSlurm = async () => {
  const radio = document.querySelector('input[type="radio"][value="slurm"]');
  expect(radio).not.toBeNull();
  await userEvent.click(radio as HTMLElement);
};

/** Switch to the external-cluster mode, the only one with the port field. */
const chooseExternal = async () => {
  const radio = document.querySelector('input[type="radio"][value="external-cluster"]');
  expect(radio).not.toBeNull();
  await userEvent.click(radio as HTMLElement);
};

/** A cluster address, so the generated manifest is the one a user would run. */
const nameACluster = async () => {
  const address = screen.getByPlaceholderText(/^ray:\/\//);
  await userEvent.type(address, 'ray://head.example:10001');
};

/**
 * Open the "Advanced Options" disclosure, where the port lives.
 *
 * Found by `aria-expanded` and asserted to have actually opened, rather than
 * clicked hopefully: a disclosure that silently failed to open would make
 * `boxFor` throw with a message about a missing label, which reads like the
 * field was removed rather than like the test driving the page wrong. The first
 * version of this helper matched on a selector list that did not include the
 * heading's tag, clicked nothing, and did exactly that.
 */
const openAdvanced = async () => {
  const toggles = Array.from(document.querySelectorAll('button[aria-expanded]'))
    .filter(b => /Advanced Options/i.test(b.textContent || ''));
  expect(toggles.length).toBeGreaterThan(0);
  const collapsed = toggles.find(b => b.getAttribute('aria-expanded') === 'false');
  if (collapsed) await userEvent.click(collapsed as HTMLElement);
  expect(
    Array.from(document.querySelectorAll('button[aria-expanded]'))
      .filter(b => /Advanced Options/i.test(b.textContent || ''))
      .every(b => b.getAttribute('aria-expanded') === 'true'),
  ).toBe(true);
};

/**
 * The port argument's value in the generated Kubernetes manifest, or null.
 *
 * External-cluster mode emits YAML, not a shell line, so the flag and its value
 * are two separate list items. Matching the PAIR rather than the digits on
 * their own: `65535` appears elsewhere in that manifest (it is also the
 * `runAsUser` of `nobody`), so a bare substring check would pass on a manifest
 * carrying no port argument at all.
 *
 * The capture is `[^"]*`, not `\d+`, so a manifest carrying a NEGATIVE port
 * reports that value rather than reporting "no port argument": the two have
 * different causes and a test that confuses them sends the reader looking in
 * the wrong place.
 */
const portArg = (text: string): string | null => {
  const m = text.match(/"--client-server-port"\s*\n\s*-\s*"([^"]*)"/);
  return m ? m[1] : null;
};

describe('the wizard cannot put an out-of-range number into the copyable command', () => {
  it('PREMISE: the wizard renders, with its number boxes and a command', async () => {
    // Every assertion below is about what a command does NOT contain, and a
    // page that failed to render satisfies all of them while measuring
    // nothing.
    openWizard();
    expect(document.querySelectorAll('input[type="number"]').length).toBeGreaterThanOrEqual(4);
    expect(commandText()).toContain('--head-num-cpus');
  });

  describe('single-machine head resources', () => {
    it.each([
      ['CPU Cores', '-5', B.cpus],
      ['CPU Cores', '999', B.cpus],
      ['GPUs', '-1', B.gpus],
      ['GPUs', '99', B.gpus],
      ['Memory (GB)', '-20', B.memory],
      ['Memory (GB)', '99999', B.memory],
    ])('%s typed as %s commits a value inside its declared range', async (label, typed, bounds) => {
      openWizard();
      const box = boxFor(label as string);
      await enter(box, typed as string);
      const committed = Number(box.value);
      const { min, max } = bounds as { min: number; max: number };
      expect(Number.isInteger(committed)).toBe(true);
      expect(committed).toBeGreaterThanOrEqual(min);
      expect(committed).toBeLessThanOrEqual(max);
    });

    it('a negative head CPU count never reaches the command', async () => {
      // The one with a named consequence: the worker refuses a head CPU count
      // that is not above 0 in single-machine mode, and raises the refusal
      // AFTER authentication. So this value costs a login and a wait before it
      // says anything.
      openWizard();
      await enter(boxFor('CPU Cores'), '-5');
      expect(commandText()).toContain(`--head-num-cpus ${B.cpus.min}`);
      expect(commandText()).not.toContain('--head-num-cpus -5');
    });

    it('a PASTED negative head CPU count never reaches the command', async () => {
      // The reported case, reproduced the way it was reported. On the broken
      // code this is the one that puts `--head-num-cpus -5` in the command,
      // and the worker refuses it only after a login and a wait.
      openWizard();
      const box = boxFor('CPU Cores');
      pasteInto(box, '-5');
      expect(box.value).toBe(String(B.cpus.min));
      expect(commandText()).toContain(`--head-num-cpus ${B.cpus.min}`);
      expect(commandText()).not.toContain('--head-num-cpus -5');
    });

    it('a PASTED over-ceiling CPU count never reaches the command', async () => {
      openWizard();
      const box = boxFor('CPU Cores');
      pasteInto(box, '999');
      expect(box.value).toBe(String(B.cpus.max));
      expect(commandText()).not.toContain('999');
    });

    it('a PASTED 1e3 in the memory box is a thousand, clamped, not a one', async () => {
      openWizard();
      const box = boxFor('Memory (GB)');
      pasteInto(box, '1e3');
      expect(box.value).toBe(String(B.memory.max));
      expect(commandText()).toContain(`--head-memory-in-gb ${B.memory.max}`);
    });

    it('a PASTED 3.7 in the CPU box becomes a visible 4, not a silent 3', async () => {
      openWizard();
      const box = boxFor('CPU Cores');
      pasteInto(box, '3.7');
      expect(box.value).toBe('4');
      expect(commandText()).toContain('--head-num-cpus 4');
    });

    it('an over-ceiling memory value never reaches the command', async () => {
      openWizard();
      await enter(boxFor('Memory (GB)'), '99999');
      expect(commandText()).toContain(`--head-memory-in-gb ${B.memory.max}`);
      expect(commandText()).not.toContain('99999');
    });

    it('1e3 in the memory box is a thousand, clamped, and NOT a one', async () => {
      // `parseInt('1e3', 10)` is 1, which is truthy, so the old fallback did
      // not fire and the user silently got 1 GB where they asked for 1000.
      openWizard();
      const box = boxFor('Memory (GB)');
      await enter(box, '1e3');
      expect(box.value).toBe(String(B.memory.max));
      expect(commandText()).toContain(`--head-memory-in-gb ${B.memory.max}`);
      expect(commandText()).not.toContain('--head-memory-in-gb 1 ');
    });

    it('3.7 in the CPU box becomes a VISIBLE 4, not a silent 3', async () => {
      openWizard();
      const box = boxFor('CPU Cores');
      await enter(box, '3.7');
      // The box is normalised on blur, so what the command carries is also
      // what the user can see. That is the half the row asked for: the old
      // truncation to 3 was not wrong so much as unannounced.
      expect(box.value).toBe('4');
      expect(commandText()).toContain('--head-num-cpus 4');
    });

    it('a cleared box can be emptied while typing, and settles on the floor', async () => {
      // Both halves in one case. A controlled numeric input handed back an
      // unchanged value has the old number written straight back in by React,
      // so without a draft layer backspace leaves the number in place. The
      // command must still never carry an empty or NaN value.
      openWizard();
      const box = boxFor('CPU Cores');
      await userEvent.clear(box);
      expect(box.value).toBe('');
      expect(commandText()).toContain(`--head-num-cpus ${B.cpus.min}`);
      fireEvent.blur(box);
      expect(box.value).toBe(String(B.cpus.min));
    });

    it('typing a long number is not rewritten character by character', async () => {
      // Without the draft, each keystroke commits and the committed value is
      // written back into the box, so a ceiling below the target rewrites the
      // field as you type and the number you meant is unreachable.
      openWizard();
      const box = boxFor('Memory (GB)');
      await userEvent.clear(box);
      await userEvent.type(box, '256');
      expect(box.value).toBe('256');
      fireEvent.blur(box);
      expect(box.value).toBe('256');
      expect(commandText()).toContain('--head-memory-in-gb 256');
      expect(256).toBeLessThanOrEqual(B.memory.max);
    });

    it('an in-range value is left exactly alone', async () => {
      // A negative control on all of the above: if the clamp were firing on
      // ordinary input this would fail, and every "it is in range" assertion
      // would be passing for the wrong reason.
      openWizard();
      const box = boxFor('CPU Cores');
      await enter(box, '12');
      expect(box.value).toBe('12');
      expect(commandText()).toContain('--head-num-cpus 12');
    });

    it('the Shared Memory box clamps too, on the runtimes that show it', async () => {
      openWizard();
      const box = boxFor('Shared Memory Size (GB)');
      await enter(box, '9999');
      expect(box.value).toBe(String(B.shmSizeGb.max));
      expect(commandText()).toContain(`--shm-size=${B.shmSizeGb.max}g`);
    });
  });

  describe('SLURM per-worker resources', () => {
    it('CPU Cores per Worker clamps, and the clamped value reaches the script', async () => {
      openWizard();
      await chooseSlurm();
      const box = boxFor('CPU Cores per Worker');
      await enter(box, '500');
      expect(box.value).toBe(String(B.slurmDefaultNumCpus.max));
      expect(commandText()).toContain(`--default-num-cpus ${B.slurmDefaultNumCpus.max}`);
    });

    it('GPUs per Worker clamps a negative up to zero', async () => {
      openWizard();
      await chooseSlurm();
      const box = boxFor('GPUs per Worker');
      await enter(box, '-3');
      expect(box.value).toBe(String(B.slurmDefaultNumGpus.min));
      expect(commandText()).toContain(`--default-num-gpus ${B.slurmDefaultNumGpus.min}`);
    });

    it('a PASTED negative GPU count is clamped too', async () => {
      openWizard();
      await chooseSlurm();
      const box = boxFor('GPUs per Worker');
      pasteInto(box, '-3');
      expect(box.value).toBe(String(B.slurmDefaultNumGpus.min));
      expect(commandText()).not.toContain('--default-num-gpus -3');
    });

    it('Memory per CPU clamps above its ceiling', async () => {
      openWizard();
      await chooseSlurm();
      const box = boxFor('Memory per CPU (GB)');
      await enter(box, '1000');
      expect(box.value).toBe(String(B.slurmDefaultMemPerCpu.max));
      expect(commandText()).toContain(`--default-mem-in-gb-per-cpu ${B.slurmDefaultMemPerCpu.max}`);
    });

    it('Max Workers keeps an EMPTY box empty, because empty omits the flag', async () => {
      // The one field where clamping an empty box to the floor would change
      // the command's meaning: from "the worker chooses" to "exactly one".
      openWizard();
      await chooseSlurm();
      const box = boxFor('Max Workers');
      await enter(box, '');
      expect(box.value).toBe('');
      expect(commandText()).not.toContain('--max-workers');
    });

    it('Max Workers still clamps a number that is out of range', async () => {
      openWizard();
      await chooseSlurm();
      const box = boxFor('Max Workers');
      await enter(box, '900');
      expect(box.value).toBe(String(B.slurmMaxWorkers.max));
      expect(commandText()).toContain(`--max-workers ${B.slurmMaxWorkers.max}`);
    });
  });

  describe('the Ray client server port, which had no bounds at all', () => {
    /**
     * This field only exists in the external-cluster mode, behind Advanced, so
     * every case here calls `chooseExternal` and `openAdvanced` (both hoisted
     * to module scope, because the per-field table below reaches this field
     * the same way).
     *
     * Worth saying rather than just doing: the first version of these three
     * cases opened Advanced in the DEFAULT mode, where there is also an
     * "Advanced Options" disclosure, and failed with "unable to find the label"
     * — which reads like the field was deleted rather than like the test
     * standing in the wrong room.
     */

    it('now carries a port range on the element, where it had none', async () => {
      openWizard();
      await chooseExternal();
      await openAdvanced();
      const box = boxFor('Ray Client Server Port');
      expect(box.getAttribute('min')).toBe(String(B.clientServerPort.min));
      expect(box.getAttribute('max')).toBe(String(B.clientServerPort.max));
    });

    it('clamps a value above the highest number a TCP port can take', async () => {
      openWizard();
      await chooseExternal();
      await nameACluster();
      await openAdvanced();
      const box = boxFor('Ray Client Server Port');
      await enter(box, '99999');
      expect(box.value).toBe(String(B.clientServerPort.max));
      expect(portArg(commandText())).toBe(String(B.clientServerPort.max));
      expect(commandText()).not.toContain('99999');
    });

    it('keeps an empty box empty, because empty means "use the default"', async () => {
      openWizard();
      await chooseExternal();
      await nameACluster();
      await openAdvanced();
      const box = boxFor('Ray Client Server Port');
      // Shown to reach the command FIRST, so the absence below is a real
      // removal rather than a flag this mode never emits anyway.
      await enter(box, '20001');
      expect(portArg(commandText())).toBe('20001');
      await enter(box, '');
      expect(box.value).toBe('');
      expect(portArg(commandText())).toBeNull();
      expect(commandText()).not.toContain('--client-server-port');
    });
  });

  /**
   * EVERY field, in BOTH directions, read back out of the command.
   *
   * WHY THIS EXISTS, because the cases above look like they already cover it
   * and they do not. A reviewer measured round 1: replacing ONE field's
   * handler with a HALF clamp (the direction that field has no arm for, with
   * `min`/`max` left on the element) leaves every case green. Reproduced
   * before changing anything, eight such mutants, six survived: Shared Memory,
   * SLURM CPU Cores, SLURM Memory per CPU, Max Workers and the port had
   * above-ceiling arms only, and head GPUs had a below-floor arm only. A half
   * clamp is the ORIGINAL defect with one direction kept, so it is the
   * regression most likely to come back, and it was invisible.
   *
   * Two choices in here are worth stating rather than leaving to be inferred.
   *
   * The below-floor value is `-5` for every field, not `min - 1`. `min - 1` is
   * `0` for the six fields with a floor of one, and `0` is ZERO-y: the old
   * handlers were `parseInt(v) || 1`, where `0 || 1` is already `1`, so a
   * pasted `0` lands on the floor on the broken code too and the arm proves
   * nothing. `-5` is strictly below all nine declared floors, so one value
   * covers both floor families, and it adds no mutant that a `0` arm would
   * catch and it would miss.
   *
   * The assertion reads the field's value back OUT of the command rather than
   * asking whether some substring is present. A substring check passes for the
   * wrong reason when the digits appear elsewhere in the same text (`65535` is
   * also the `runAsUser` of `nobody` in the generated manifest), and it cannot
   * tell "clamped correctly" from "the flag is gone".
   *
   * For head GPUs and head Memory the floor is zero and the flag is OMITTED at
   * zero, so on the below-floor arm the command says nothing either way and it
   * is `box.value` that discriminates: a half clamp leaves `-5` visible in the
   * box while the flag is absent in both cases. Said out loud because a reader
   * could otherwise believe the command half is doing work there.
   */
  describe('every field, in both directions, measured on the command', () => {
    type BoundedField = keyof typeof WIZARD_BOUNDS;

    interface FieldCase {
      field: BoundedField;
      label: string;
      /** Put the page in the mode where this box is rendered. */
      reach: () => Promise<void>;
      /** This field's value as the command carries it, or null if no flag. */
      read: (text: string) => string | null;
      /**
       * Committed values at which this field's flag is legitimately DROPPED.
       * `--head-num-gpus` is omitted at 0, so "no flag" is the right answer
       * there rather than a missing one.
       */
      flagDroppedAt?: number[];
      /** A number below the range leaves the flag out instead of being raised to it. */
      offBelowFloor?: boolean;
    }

    const shellArg = (flag: string) => (text: string): string | null => {
      const m = text.match(new RegExp(`${flag} (-?\\d+)`));
      return m ? m[1] : null;
    };

    const inDefaultMode = async () => {};
    const inSlurmMode = async () => {
      await chooseSlurm();
    };
    const inExternalModeAdvanced = async () => {
      await chooseExternal();
      await nameACluster();
      await openAdvanced();
    };

    const CASES: FieldCase[] = [
      { field: 'cpus', label: 'CPU Cores', reach: inDefaultMode, read: shellArg('--head-num-cpus') },
      {
        field: 'gpus',
        label: 'GPUs',
        reach: inDefaultMode,
        read: shellArg('--head-num-gpus'),
        flagDroppedAt: [0],
      },
      {
        field: 'memory',
        label: 'Memory (GB)',
        reach: inDefaultMode,
        read: shellArg('--head-memory-in-gb'),
        flagDroppedAt: [0],
      },
      {
        field: 'shmSizeGb',
        label: 'Shared Memory Size (GB)',
        reach: inDefaultMode,
        read: text => {
          const m = text.match(/--shm-size=(-?\d+)g/);
          return m ? m[1] : null;
        },
      },
      {
        field: 'slurmDefaultNumCpus',
        label: 'CPU Cores per Worker',
        reach: inSlurmMode,
        read: shellArg('--default-num-cpus'),
      },
      {
        field: 'slurmDefaultNumGpus',
        label: 'GPUs per Worker',
        reach: inSlurmMode,
        read: shellArg('--default-num-gpus'),
      },
      {
        field: 'slurmDefaultMemPerCpu',
        label: 'Memory per CPU (GB)',
        reach: inSlurmMode,
        read: shellArg('--default-mem-in-gb-per-cpu'),
      },
      {
        field: 'slurmMaxWorkers',
        label: 'Max Workers',
        reach: inSlurmMode,
        read: shellArg('--max-workers'),
      },
      {
        field: 'slurmMinGpuPower',
        label: 'Minimum GPU Power (W)',
        reach: inSlurmMode,
        read: shellArg('--gpu-min-power-watts'),
        offBelowFloor: true,
      },
      {
        field: 'clientServerPort',
        label: 'Ray Client Server Port',
        reach: inExternalModeAdvanced,
        read: portArg,
      },
    ];

    it('PREMISE: the table covers every field the shipped bounds declare', () => {
      // Without this, a tenth field added to WIZARD_BOUNDS gets no arms at all
      // and the suite below silently shrinks rather than failing.
      expect(CASES.map(c => c.field).sort()).toEqual(Object.keys(WIZARD_BOUNDS).sort());
    });

    for (const c of CASES) {
      const { min, max } = WIZARD_BOUNDS[c.field];
      const directions: Array<[string, string, number]> = [
        ['below every floor', '-5', min],
        ['above its ceiling', String(max + 1), max],
      ];
      if (c.offBelowFloor) {
        directions.shift();
        it.each(['0', '-5', '0.4'])(`${c.label}: %s means off, not the lowest value`, async (typed) => {
          openWizard();
          await c.reach();
          const box = boxFor(c.label);
          pasteInto(box, typed);
          expect(box.value).toBe('');
          expect(c.read(commandText())).toBeNull();
        });
      }
      for (const [what, pasted, clamped] of directions) {
        it(`${c.label}: a pasted ${pasted} (${what}) cannot reach the command`, async () => {
          openWizard();
          await c.reach();
          const box = boxFor(c.label);
          pasteInto(box, pasted);
          // What the user can SEE, which is the half that discriminates for
          // the two fields whose flag is dropped at their floor.
          expect(box.value).toBe(String(clamped));
          const expected = (c.flagDroppedAt || []).includes(clamped) ? null : String(clamped);
          expect(c.read(commandText())).toBe(expected);
        });
      }
    }
  });

  it('EVERY number box on the page declares both bounds', async () => {
    // The row found eight of nine handlers ignoring their bounds; this arm is
    // the other direction, so a field ADDED later without a range is caught by
    // the suite rather than by a user running the command.
    openWizard();
    await chooseSlurm();
    const boxes = Array.from(document.querySelectorAll('input[type="number"]'));
    expect(boxes.length).toBeGreaterThan(0);
    const unbounded = boxes
      .filter(b => b.getAttribute('min') === null || b.getAttribute('max') === null)
      .map(b => (b as HTMLInputElement).outerHTML.slice(0, 120));
    expect(unbounded).toEqual([]);
    // And every rendered range is one the table declares, so the attribute and
    // the clamp cannot drift apart: that drift IS the defect this row fixed,
    // in its original form of bounds on the element and none in the handler.
    const declared = new Set(
      Object.values(B).map(({ min, max }) => `${min}..${max}`),
    );
    const rendered = boxes.map(b => `${b.getAttribute('min')}..${b.getAttribute('max')}`);
    expect(rendered.filter(r => !declared.has(r))).toEqual([]);
  });
});
