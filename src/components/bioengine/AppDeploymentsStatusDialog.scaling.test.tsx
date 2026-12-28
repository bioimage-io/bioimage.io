/**
 * The four scaling inputs as a USER meets them, driven through the real boxes.
 *
 * Driven rather than grepped because the defect here is invisible to a unit
 * test of the readers: handing a controlled numeric input an unchanged
 * value makes React write the old number straight back, so `readIntInput('')`
 * can return the previous value correctly and the box still refuse to clear.
 * Only `box.value` after `fireEvent.change` shows that, which is why every
 * assertion below reads the DOM rather than a return value.
 *
 * A SECOND DEFECT, found while measuring the first and bigger than it: the
 * dialog sent `target_num_ongoing_requests_per_replica`, the name Ray Serve
 * retired. The worker now refuses an unknown `autoscaling_config` key, so every
 * autoscaling save from this dialog failed. Before that validator existed it
 * was worse: Ray's pydantic model drops unknown keys silently, so the
 * deployment ran at Serve's default of 2 while the dialog displayed the user's
 * number. `saves the live Ray key` is that test, and it asserts on the payload
 * handed to `updateAppScaling`, because nothing rendered reveals it.
 *
 * MOUNTING. The scaling editor renders only when all three of these hold
 * (dialog source, the `scalingEnabled` guard): an `updateAppScaling` prop, a
 * `bioengineVersion` of at least 0.11.6, and at least one deployment that is
 * not `ProxyDeployment`. Miss any one and the section renders nothing, every
 * query here finds zero inputs, and the whole file passes vacuously. The first
 * test exists to fail loudly if that ever happens.
 */
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import AppDeploymentsStatusDialog from './AppDeploymentsStatusDialog';
import {
  AUTOSCALING_TARGET_KEY,
  MAX_REPLICAS_MIN,
  MIN_REPLICAS_MIN,
  NUM_REPLICAS_MIN,
} from './scalingBounds';

const DEPLOYMENT = 'Infer';
const DEAD_KEY = 'target_num_ongoing_requests_per_replica';

function mountDialog(scaling?: Record<string, unknown>) {
  const fetchApplicationStatus = jest.fn().mockResolvedValue({
    // `artifact_id` is load-bearing and was missing from the first draft of
    // this harness: `handleSaveScaling` returns early without it, so Save
    // appeared to do nothing and every payload assertion timed out rather
    // than failing on a wrong value.
    artifact_id: 'ws/test-app',
    deployments: { [DEPLOYMENT]: { logs: {}, replica_states: { RUNNING: 1 } } },
    ...(scaling ? { scaling } : {}),
  });
  const updateAppScaling = jest.fn().mockResolvedValue({});
  render(
    <AppDeploymentsStatusDialog
      isOpen
      onClose={() => {}}
      applicationId="app-1"
      bioengineVersion="0.16.164"
      fetchApplicationStatus={fetchApplicationStatus}
      updateAppScaling={updateAppScaling}
    />,
  );
  return { fetchApplicationStatus, updateAppScaling };
}

/** Wait for the first status load to finish, as the log-controls suite does. */
async function settled() {
  await waitFor(() => expect(screen.getByText('Replica scaling')).toBeTruthy());
  await waitFor(() =>
    expect(screen.queryAllByRole('button').some((b) => b.textContent === 'Refreshing')).toBe(false),
  );
}

/**
 * Locate a number box by its `min`. Throws rather than returning undefined, so
 * a missing input fails the test that wanted it instead of being skipped by an
 * optional-chained assertion.
 */
function boxWithMin(min: number): HTMLInputElement {
  const all = screen.queryAllByRole('spinbutton') as HTMLInputElement[];
  const hit = all.find((b) => b.getAttribute('min') === String(min));
  if (!hit) throw new Error(`no number input with min=${min}; found ${all.length} number inputs`);
  return hit;
}

function targetBox(): HTMLInputElement {
  const all = screen.queryAllByRole('spinbutton') as HTMLInputElement[];
  const hit = all.find((b) => b.getAttribute('step') === 'any');
  if (!hit) throw new Error(`no fractional input (step=any); found ${all.length} number inputs`);
  return hit;
}

async function enableAutoscaling() {
  // `role="switch"`, not checkbox: the toggle is a button with aria-checked.
  const toggle = screen.getByRole('switch');
  expect(toggle.getAttribute('aria-checked')).toBe('false');
  fireEvent.click(toggle);
  await waitFor(() => expect(screen.getByText('Min replicas')).toBeTruthy());
}

async function showAdvanced() {
  fireEvent.click(screen.getByText('Show advanced'));
  await waitFor(() => expect(screen.getByText('Target ongoing requests / replica')).toBeTruthy());
}

function saveButton(): HTMLButtonElement {
  return screen.getByText('Save settings').closest('button') as HTMLButtonElement;
}

describe('the scaling editor renders at all', () => {
  it('shows the section and the fixed-replica box, so nothing below passes vacuously', async () => {
    mountDialog();
    await settled();
    expect(boxWithMin(NUM_REPLICAS_MIN)).toBeTruthy();
    expect(screen.getByText('Enable autoscaling')).toBeTruthy();
    expect(screen.getByRole('switch')).toBeTruthy();
  });
});

describe('an empty scaling box stays empty', () => {
  it('clears the FIXED replicas box without substituting a number', async () => {
    mountDialog();
    await settled();
    const box = boxWithMin(NUM_REPLICAS_MIN);
    fireEvent.change(box, { target: { value: '4' } });
    expect(box.value).toBe('4');
    fireEvent.change(box, { target: { value: '' } });
    // The old handler read `parseInt(e.target.value || '0', 10)`, so this box
    // showed 0. Without the draft layer it shows 4 again, because React writes
    // the unchanged committed value back. Empty is the only correct answer.
    expect(box.value).toBe('');
  });

  it('clears MIN replicas without substituting a number', async () => {
    mountDialog();
    await settled();
    await enableAutoscaling();
    const box = boxWithMin(MIN_REPLICAS_MIN);
    fireEvent.change(box, { target: { value: '2' } });
    expect(box.value).toBe('2');
    fireEvent.change(box, { target: { value: '' } });
    expect(box.value).toBe('');
  });

  it('clears MAX replicas without substituting a number', async () => {
    mountDialog();
    await settled();
    await enableAutoscaling();
    const box = boxWithMin(MAX_REPLICAS_MIN);
    fireEvent.change(box, { target: { value: '6' } });
    expect(box.value).toBe('6');
    fireEvent.change(box, { target: { value: '' } });
    // This one is the worst of the four to guess at. The old fallback put 1
    // here, which is also Ray's default, so the substitution was
    // indistinguishable from a real answer.
    expect(box.value).toBe('');
  });

  it('clears the TARGET box without substituting a number', async () => {
    mountDialog();
    await settled();
    await enableAutoscaling();
    await showAdvanced();
    const box = targetBox();
    fireEvent.change(box, { target: { value: '3' } });
    expect(box.value).toBe('3');
    fireEvent.change(box, { target: { value: '' } });
    expect(box.value).toBe('');
  });

  it('keeps the LAST COMMITTED number for sending while the box sits empty', async () => {
    // The display and the payload are allowed to disagree, and here they must:
    // an empty box is not 0 replicas, it is a user mid-edit. What leaves the
    // browser is the last number they actually chose.
    const { updateAppScaling } = mountDialog();
    await settled();
    const box = boxWithMin(NUM_REPLICAS_MIN);
    fireEvent.change(box, { target: { value: '4' } });
    fireEvent.change(box, { target: { value: '' } });
    expect(box.value).toBe('');
    fireEvent.click(saveButton());
    await waitFor(() => expect(updateAppScaling).toHaveBeenCalled());
    expect(updateAppScaling.mock.calls[0][0].scaling[DEPLOYMENT].num_replicas).toBe(4);
  });

  it('restores the committed number on blur, so the box does not stay blank', async () => {
    mountDialog();
    await settled();
    const box = boxWithMin(NUM_REPLICAS_MIN);
    fireEvent.change(box, { target: { value: '4' } });
    fireEvent.change(box, { target: { value: '' } });
    expect(box.value).toBe('');
    fireEvent.blur(box);
    await waitFor(() => expect(box.value).toBe('4'));
  });
});

describe('an out-of-range number is REFUSED VISIBLY, not silently corrected', () => {
  // The reason these exist: the obvious reader to reuse here was the log
  // controls' `readCountInput`, which ends `Math.max(min, parsed)`. Clamping is
  // right for a log-line count and wrong for a replica count, because a typed 0
  // in max replicas would become 1, which is also Ray's default, so the user
  // could not tell their value had been overruled. Each test below asserts BOTH
  // that the box still shows what was typed AND that Save is blocked.

  it('keeps a typed 0 in MAX replicas visible and blocks Save', async () => {
    mountDialog();
    await settled();
    await enableAutoscaling();
    const box = boxWithMin(MAX_REPLICAS_MIN);
    fireEvent.change(box, { target: { value: '0' } });
    // Not '1'. A clamp here is the "guess dressed as a default" this field had.
    expect(box.value).toBe('0');
    await waitFor(() => expect(screen.getByText('Max replicas must be at least 1.')).toBeTruthy());
    expect(saveButton().disabled).toBe(true);
  });

  it('keeps a typed negative MIN replicas visible and blocks Save', async () => {
    mountDialog();
    await settled();
    await enableAutoscaling();
    const box = boxWithMin(MIN_REPLICAS_MIN);
    fireEvent.change(box, { target: { value: '-1' } });
    expect(box.value).toBe('-1');
    await waitFor(() => expect(screen.getByText('Min replicas must be 0 or more.')).toBeTruthy());
    expect(saveButton().disabled).toBe(true);
  });

  it('keeps a typed 0 in the TARGET box visible and blocks Save', async () => {
    mountDialog();
    await settled();
    await enableAutoscaling();
    await showAdvanced();
    const box = targetBox();
    fireEvent.change(box, { target: { value: '0' } });
    // 0 is a COMPLETE number that happens to be invalid, so it must commit and
    // raise the error rather than sit in the draft and vanish on blur.
    expect(box.value).toBe('0');
    await waitFor(() =>
      expect(screen.getByText('Target ongoing requests must be greater than 0. Fractions are allowed.')).toBeTruthy(),
    );
    expect(saveButton().disabled).toBe(true);
  });

  it('does not fight a user typing a decimal in the TARGET box', async () => {
    // READ THIS BEFORE TRUSTING THIS TEST TO COVER MID-TYPING. It does not.
    //
    // A `type="number"` input sanitises any value it cannot parse, so firing
    // change with "0." hands the component `""`, not "0.". The mid-typing
    // branch of `shouldCommitFloatDraft` is therefore UNREACHABLE from here: a
    // mutant that made it commit half-typed input left this test green. That
    // branch is asserted directly in `scalingBounds.test.ts` instead.
    //
    // What this test does cover, which the reader unit tests cannot: that
    // getting to a valid decimal through the real box leaves no error behind
    // and leaves Save usable.
    mountDialog();
    await settled();
    await enableAutoscaling();
    await showAdvanced();
    const box = targetBox();
    fireEvent.change(box, { target: { value: '0.' } });
    expect(screen.queryByText(/Target ongoing requests must be greater than 0/)).toBeNull();
    fireEvent.change(box, { target: { value: '0.5' } });
    expect(box.value).toBe('0.5');
    expect(screen.queryByText(/Target ongoing requests must be greater than 0/)).toBeNull();
    expect(saveButton().disabled).toBe(false);
  });

  it('refuses a FIXED count of 0 visibly, with the message naming the real idle route', async () => {
    mountDialog();
    await settled();
    const box = boxWithMin(NUM_REPLICAS_MIN);
    fireEvent.change(box, { target: { value: '0' } });
    expect(box.value).toBe('0');
    await waitFor(() =>
      expect(
        screen.getByText('Replicas must be 1 or more. To idle an app, turn on autoscaling and set min replicas to 0.'),
      ).toBeTruthy(),
    );
    expect(saveButton().disabled).toBe(true);
  });
});

describe('a fractional replica count is REFUSED VISIBLY, not truncated', () => {
  // Ray refuses a fractional num_replicas, min_replicas or max_replicas
  // (`int_from_float`). The integer reader used to end `parseInt`, so a typed
  // 2.5 showed no error, left Save enabled, and was sent as 2. Each case types
  // into the real box and asserts the value survives blur, the error is
  // named, and Save is blocked.

  it('FIXED replicas: 2.5 stays 2.5 and blocks Save', async () => {
    mountDialog();
    await settled();
    const box = boxWithMin(NUM_REPLICAS_MIN);
    fireEvent.change(box, { target: { value: '2.5' } });
    expect(box.value).toBe('2.5');
    await waitFor(() => expect(screen.getByText('Replicas must be a whole number.')).toBeTruthy());
    expect(saveButton().disabled).toBe(true);
    fireEvent.blur(box);
    await waitFor(() => expect(box.value).toBe('2.5'));
    expect(saveButton().disabled).toBe(true);
  });

  it('MIN replicas: 1.5 stays 1.5 and blocks Save', async () => {
    mountDialog();
    await settled();
    await enableAutoscaling();
    const box = boxWithMin(MIN_REPLICAS_MIN);
    fireEvent.change(box, { target: { value: '1.5' } });
    expect(box.value).toBe('1.5');
    await waitFor(() => expect(screen.getByText('Min replicas must be a whole number.')).toBeTruthy());
    expect(saveButton().disabled).toBe(true);
    fireEvent.blur(box);
    await waitFor(() => expect(box.value).toBe('1.5'));
    expect(saveButton().disabled).toBe(true);
  });

  it('MAX replicas: 2.5 stays 2.5 and blocks Save', async () => {
    mountDialog();
    await settled();
    await enableAutoscaling();
    const box = boxWithMin(MAX_REPLICAS_MIN);
    fireEvent.change(box, { target: { value: '2.5' } });
    expect(box.value).toBe('2.5');
    await waitFor(() => expect(screen.getByText('Max replicas must be a whole number.')).toBeTruthy());
    expect(saveButton().disabled).toBe(true);
    fireEvent.blur(box);
    await waitFor(() => expect(box.value).toBe('2.5'));
    expect(saveButton().disabled).toBe(true);
  });

  it('MAX replicas: 1e3 is sent as 1000, not as its leading digit', async () => {
    // `parseInt('1e3')` is 1, which is also Ray's default for this field, so
    // the old reader turned a request for a thousand replicas into the
    // default without a word.
    const { updateAppScaling } = mountDialog();
    await settled();
    await enableAutoscaling();
    const box = boxWithMin(MAX_REPLICAS_MIN);
    fireEvent.change(box, { target: { value: '1e3' } });
    expect(screen.queryByText(/Max replicas must/)).toBeNull();
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    fireEvent.click(saveButton());
    await waitFor(() => expect(updateAppScaling).toHaveBeenCalled());
    const entry = updateAppScaling.mock.calls[0][0].scaling[DEPLOYMENT];
    expect(entry.autoscaling_config.max_replicas).toBe(1000);
  });
});

describe('min > max cannot be submitted', () => {
  it('shows the error and disables Save', async () => {
    mountDialog();
    await settled();
    await enableAutoscaling();
    fireEvent.change(boxWithMin(MIN_REPLICAS_MIN), { target: { value: '5' } });
    fireEvent.change(boxWithMin(MAX_REPLICAS_MIN), { target: { value: '2' } });
    await waitFor(() =>
      expect(screen.getByText('Max replicas must be greater than or equal to min replicas.')).toBeTruthy(),
    );
    // A message beside a live Save button would not satisfy "cannot be
    // submitted", so the button state is the assertion that matters.
    expect(saveButton().disabled).toBe(true);
  });

  it('ACCEPTS min == max, because the worker does', async () => {
    // The worker's own message says "greater than or equal to", and min=max=3
    // was measured as accepted. A form that refused it would be inventing a
    // rule rather than mirroring one.
    const { updateAppScaling } = mountDialog();
    await settled();
    await enableAutoscaling();
    fireEvent.change(boxWithMin(MIN_REPLICAS_MIN), { target: { value: '3' } });
    fireEvent.change(boxWithMin(MAX_REPLICAS_MIN), { target: { value: '3' } });
    await waitFor(() => expect(saveButton().disabled).toBe(false));
    expect(screen.queryByText(/greater than or equal to min replicas/)).toBeNull();
    fireEvent.click(saveButton());
    await waitFor(() => expect(updateAppScaling).toHaveBeenCalled());
  });
});

describe('the bounds match what the worker accepts', () => {
  it('floors a FIXED replica count at 1, because the worker refuses 0', async () => {
    // "has num_replicas=0; must be >= 1." The dialog used to offer min=0 and
    // promise on screen that 0 "frees all replicas and pauses the app".
    mountDialog();
    await settled();
    expect(boxWithMin(NUM_REPLICAS_MIN).getAttribute('min')).toBe('1');
    expect(screen.queryByText(/frees all replicas and pauses the app/)).toBeNull();
  });

  it('keeps 0 available for MIN replicas, which is the real idle state', async () => {
    mountDialog();
    await settled();
    await enableAutoscaling();
    expect(boxWithMin(MIN_REPLICAS_MIN).getAttribute('min')).toBe('0');
  });

  it('floors MAX replicas at 1, because Ray declares gt=0', async () => {
    mountDialog();
    await settled();
    await enableAutoscaling();
    expect(boxWithMin(MAX_REPLICAS_MIN).getAttribute('min')).toBe('1');
  });

  it('ACCEPTS A FRACTIONAL target, which parseInt used to truncate', async () => {
    // 0.8 is not hypothetical: the worker accepts 0.5 and 1e-9. The old input
    // was parseInt with min=1, so it truncated 0.8 to 0 and then refused it.
    const { updateAppScaling } = mountDialog();
    await settled();
    await enableAutoscaling();
    await showAdvanced();
    const box = targetBox();
    fireEvent.change(box, { target: { value: '0.8' } });
    expect(box.value).toBe('0.8');
    fireEvent.click(saveButton());
    await waitFor(() => expect(updateAppScaling).toHaveBeenCalled());
    const entry = updateAppScaling.mock.calls[0][0].scaling[DEPLOYMENT].autoscaling_config;
    expect(entry[AUTOSCALING_TARGET_KEY]).toBe(0.8);
  });
});

describe('the Ray key the dialog sends', () => {
  it('SAVES the live key, not the one Ray retired', async () => {
    const { updateAppScaling } = mountDialog();
    await settled();
    await enableAutoscaling();
    fireEvent.click(saveButton());
    await waitFor(() => expect(updateAppScaling).toHaveBeenCalled());
    const entry = updateAppScaling.mock.calls[0][0].scaling[DEPLOYMENT].autoscaling_config;
    expect(entry).toBeTruthy();
    expect(Object.keys(entry)).toContain(AUTOSCALING_TARGET_KEY);
    // Absent, not merely accompanied: the worker refuses ANY unknown key, so
    // sending both names would fail the whole deploy just as the old one did.
    expect(Object.keys(entry)).not.toContain(DEAD_KEY);
  });

  it('sends EXACTLY ONE of num_replicas and autoscaling_config', async () => {
    // The worker refuses both-or-neither. This is Ray's exclusivity, and a
    // form that always posted all four fields could never succeed.
    const { updateAppScaling } = mountDialog();
    await settled();
    fireEvent.change(boxWithMin(NUM_REPLICAS_MIN), { target: { value: '2' } });
    fireEvent.click(saveButton());
    await waitFor(() => expect(updateAppScaling).toHaveBeenCalled());
    const entry = updateAppScaling.mock.calls[0][0].scaling[DEPLOYMENT];
    expect(Object.keys(entry)).toContain('num_replicas');
    expect(Object.keys(entry)).not.toContain('autoscaling_config');
  });

  it('still DISPLAYS a target saved under the retired key by an older build', async () => {
    // The read path is the other half. Dropping the old name outright would
    // show the default of 2 for an app whose config says 7, which is the same
    // class of silent wrongness as the write defect.
    mountDialog({
      [DEPLOYMENT]: { autoscaling_config: { min_replicas: 1, max_replicas: 4, [DEAD_KEY]: 7 } },
    });
    await settled();
    await showAdvanced();
    expect(targetBox().value).toBe('7');
  });

  it('prefers the live key when a config carries both', async () => {
    mountDialog({
      [DEPLOYMENT]: {
        autoscaling_config: {
          min_replicas: 1,
          max_replicas: 4,
          [DEAD_KEY]: 7,
          [AUTOSCALING_TARGET_KEY]: 3,
        },
      },
    });
    await settled();
    await showAdvanced();
    expect(targetBox().value).toBe('3');
  });
});
