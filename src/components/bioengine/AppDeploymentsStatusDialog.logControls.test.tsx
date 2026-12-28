/**
 * The log controls as a USER meets them, driven through the real inputs.
 *
 * WHY THIS FILE EXISTS. The first version of this change shipped with only a
 * unit test of the arithmetic plus greps over the dialog's source, and the
 * reason given for not rendering was wrong: a comment claimed the dialog
 * "needs a live Hypha service to render at all". It does not. It takes
 * `fetchApplicationStatus` as a PROP, so a jest mock mounts it with no service
 * and no network, which is what every test below does.
 *
 * That gap was not cosmetic. Driving the input is what exposes the defect the
 * unit test could not see: handing a controlled numeric input back an
 * UNCHANGED value makes React write the old number straight back into the box,
 * so clearing it was impossible. Rendering, reading 30 out of the box and
 * firing change('') left `box.value === "30"`. The `it` below named
 * "can be cleared" is that measurement, and it fails on the previous
 * implementation.
 *
 * Two notes on driving this dialog, both of which cost a run to find:
 *
 *  - the response is consumed as `status.deployments`, NOT keyed by
 *    application id, so a mock shaped `{'app-1': {...}}` mounts an empty
 *    dialog that renders no controls at all;
 *  - awaiting the mock having been CALLED is not awaiting the state settling.
 *    The controls do not exist while the top-level Refresh still reads
 *    "Refreshing", and a query made then finds zero inputs and the test passes
 *    vacuously. Every test waits for that label to clear first.
 */
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import AppDeploymentsStatusDialog from './AppDeploymentsStatusDialog';
import { LOG_TAIL_MIN, N_PREVIOUS_MIN } from './logControlBounds';

const DEPLOYMENT = 'Infer';

/**
 * `extra` carries SIBLING fields of `logs`, because that is where get_app_status
 * puts them. A review refused a head whose fixture put the stop count INSIDE
 * `logs`, copied from the proxy's source: AppsManager lifts it out before
 * returning, so the assertion passed against a shape no real reply has.
 */
function mountDialog(logs: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) {
  const fetchApplicationStatus = jest.fn().mockResolvedValue({
    deployments: { [DEPLOYMENT]: { logs, replica_states: { RUNNING: 1 }, ...extra } },
  });
  const view = render(
    <AppDeploymentsStatusDialog
      isOpen
      onClose={() => {}}
      applicationId="app-1"
      fetchApplicationStatus={fetchApplicationStatus}
    />,
  );
  return { fetchApplicationStatus, view };
}

async function settled() {
  await waitFor(() =>
    expect(screen.queryAllByRole('button').some((b) => b.textContent === 'Refreshing')).toBe(false),
  );
}

/** The two count boxes, told apart by the floor each one declares. */
function boxes() {
  const all = screen.queryAllByRole('spinbutton') as HTMLInputElement[];
  const logBox = all.find((b) => b.getAttribute('min') === String(LOG_TAIL_MIN));
  const prevBox = all.find((b) => b.getAttribute('min') === String(N_PREVIOUS_MIN));
  // A missing box would make every assertion below vacuous, so this is an
  // assertion and not a lookup.
  if (!logBox || !prevBox) {
    throw new Error(`expected both count boxes, found ${all.length}: ${all.map((b) => b.getAttribute('min')).join(',')}`);
  }
  return { logBox, prevBox, all };
}

function refreshLogs() {
  const btn = screen.queryAllByRole('button').find((b) => b.textContent?.includes('Refresh logs'));
  if (!btn) throw new Error('no "Refresh logs" button');
  fireEvent.click(btn);
  return btn;
}

describe('the log boxes, driven through the real inputs', () => {
  it('renders both count boxes with their own floors', async () => {
    mountDialog();
    await settled();
    const { logBox, prevBox, all } = boxes();
    expect(all).toHaveLength(2);
    expect(logBox.value).toBe('30');
    expect(prevBox.value).toBe('0');
  });

  it('CAN BE CLEARED, which the previous implementation made impossible', async () => {
    mountDialog();
    await settled();
    const { logBox } = boxes();
    expect(logBox.value).toBe('30');
    fireEvent.change(logBox, { target: { value: '' } });
    // The measurement that refused before: this read "30".
    expect(logBox.value).toBe('');
  });

  it('lets a cleared box be typed into again', async () => {
    mountDialog();
    await settled();
    const { logBox } = boxes();
    fireEvent.change(logBox, { target: { value: '' } });
    fireEvent.change(logBox, { target: { value: '7' } });
    expect(logBox.value).toBe('7');
  });

  it('sends the last chosen number while the box sits empty, never 0 or NaN', async () => {
    const { fetchApplicationStatus } = mountDialog();
    await settled();
    const { logBox } = boxes();
    fireEvent.change(logBox, { target: { value: '12' } });
    fireEvent.change(logBox, { target: { value: '' } });
    fetchApplicationStatus.mockClear();
    refreshLogs();
    await waitFor(() => expect(fetchApplicationStatus).toHaveBeenCalled());
    const sent = fetchApplicationStatus.mock.calls[0][0];
    expect(sent.logs_tail).toBe(12);
    expect(sent.logs_tail).toBeGreaterThanOrEqual(LOG_TAIL_MIN);
    expect(Number.isFinite(sent.logs_tail)).toBe(true);
  });

  it('clamps a typed zero up to the log floor once the box is left', async () => {
    const { fetchApplicationStatus } = mountDialog();
    await settled();
    const { logBox } = boxes();
    fireEvent.change(logBox, { target: { value: '0' } });
    fireEvent.blur(logBox);
    expect(logBox.value).toBe(String(LOG_TAIL_MIN));
    fetchApplicationStatus.mockClear();
    refreshLogs();
    await waitFor(() => expect(fetchApplicationStatus).toHaveBeenCalled());
    expect(fetchApplicationStatus.mock.calls[0][0].logs_tail).toBe(LOG_TAIL_MIN);
  });

  it('refuses -1 on the log field, where it is the broken value', async () => {
    const { fetchApplicationStatus } = mountDialog();
    await settled();
    const { logBox } = boxes();
    fireEvent.change(logBox, { target: { value: '-1' } });
    fireEvent.blur(logBox);
    expect(logBox.value).toBe(String(LOG_TAIL_MIN));
    fetchApplicationStatus.mockClear();
    refreshLogs();
    await waitFor(() => expect(fetchApplicationStatus).toHaveBeenCalled());
    expect(fetchApplicationStatus.mock.calls[0][0].logs_tail).toBe(LOG_TAIL_MIN);
  });

  it('KEEPS -1 on previous replicas, because it works on that field', async () => {
    // A review measured this against the worker: -1 takes
    // `dead_replica_ids[::-1]`, every dead replica. An earlier version of this
    // change floored the field at 0 and withdrew it.
    const { fetchApplicationStatus } = mountDialog();
    await settled();
    const { prevBox } = boxes();
    fireEvent.change(prevBox, { target: { value: '-1' } });
    fireEvent.blur(prevBox);
    expect(prevBox.value).toBe('-1');
    fetchApplicationStatus.mockClear();
    refreshLogs();
    await waitFor(() => expect(fetchApplicationStatus).toHaveBeenCalled());
    expect(fetchApplicationStatus.mock.calls[0][0].n_previous_replica).toBe(-1);
  });

  it('clamps below -1 up to -1 rather than refusing it', async () => {
    mountDialog();
    await settled();
    const { prevBox } = boxes();
    fireEvent.change(prevBox, { target: { value: '-5' } });
    fireEvent.blur(prevBox);
    expect(prevBox.value).toBe(String(N_PREVIOUS_MIN));
  });

  it('does not forward a pasted value that overflows to Infinity', async () => {
    const { fetchApplicationStatus } = mountDialog();
    await settled();
    const { logBox } = boxes();
    const overflowing = '9'.repeat(400);
    expect(Number.parseInt(overflowing, 10)).toBe(Infinity);
    fireEvent.change(logBox, { target: { value: overflowing } });
    fireEvent.blur(logBox);
    fetchApplicationStatus.mockClear();
    refreshLogs();
    await waitFor(() => expect(fetchApplicationStatus).toHaveBeenCalled());
    const sent = fetchApplicationStatus.mock.calls[0][0].logs_tail;
    expect(Number.isFinite(sent)).toBe(true);
    expect(sent).toBe(30);
  });

  it('says on screen what each field’s lowest value does', async () => {
    mountDialog();
    await settled();
    // Not a grep over the source: this is the rendered text, so a sentence
    // that never reaches the screen cannot satisfy it.
    expect(screen.getByText(/At least 1, counting back from the newest line/)).toBeTruthy();
    expect(
      screen.getByText(/0 asks for replicas that died unexpectedly and why, without their log/),
    ).toBeTruthy();
    expect(screen.getByText(/counts the ones stopped on purpose/)).toBeTruthy();
    expect(screen.getByText(/Use -1 for every\s+stopped replica, with logs/)).toBeTruthy();
  });

  it('ANNOUNCES each floor, not just shows it', async () => {
    // The visible text was already asserted above. This is the accessible
    // description, which is a different thing: the general hint tells the
    // reader that "each field says below it what its lowest value does", so a
    // description that omits the floor sentence points at text it never gives.
    mountDialog();
    await settled();
    const { logBox, prevBox } = boxes();
    const ids = (logBox.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
    expect(ids.length).toBeGreaterThan(1);
    const described = ids.map(id => document.getElementById(id)?.textContent ?? '').join(' ');
    expect(described).toMatch(/counting back from the newest line/);
    // every referenced id must actually exist, or the description is silent
    ids.forEach(id => expect(document.getElementById(id)).not.toBeNull());

    const prevIds = (prevBox.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean);
    const prevDescribed = prevIds.map(id => document.getElementById(id)?.textContent ?? '').join(' ');
    expect(prevDescribed).toMatch(/died unexpectedly and why/);
    prevIds.forEach(id => expect(document.getElementById(id)).not.toBeNull());
  });

  it('no longer tells the reader to pass -1 for logs', async () => {
    mountDialog();
    await settled();
    expect(screen.queryByText(/Use -1 for all available logs/)).toBeNull();
    expect(document.body.innerHTML).not.toContain('all available logs');
  });
});

/**
 * What a user actually MEETS at n_previous_replica = 0.
 *
 * A review refused the previous head here. The hint claimed "0 gives the reason
 * each stopped replica died", and the worker does send that reason, but the card
 * rendered only stdout and stderr, so the user got two empty panes and no cause.
 * The suite could not see it because the only assertion was that the SENTENCE
 * existed, never that it was TRUE. These cases assert the rendered payload, and
 * the shape below is the worker's own, read at bioengine origin/main:
 *
 *     logs[replica] = {stdout: [], stderr: [], death_cause: {reason, message},
 *                      logs_omitted: true}
 *     logs['_deliberately_stopped_replicas'] = <int>
 */
describe('what the replica cards say when a replica has died', () => {
  const DEAD = {
    'replica-aaa': {
      stdout: [],
      stderr: [],
      death_cause: { reason: 'OOM', message: 'Task was killed due to the node running low on memory' },
      logs_omitted: true,
    },
  };

  it('SHOWS THE CAUSE, which the refused head never rendered', async () => {
    mountDialog(DEAD);
    await settled();
    // The decisive assertion. On the refused head the payload arrived and the
    // card displayed two empty boxes, so this found nothing.
    expect(screen.getByText('Dead replica')).toBeTruthy();
    expect(screen.getByText('OOM')).toBeTruthy();
    expect(
      screen.getByText(/Task was killed due to the node running low on memory/),
    ).toBeTruthy();
  });

  it('says the log lines were not fetched instead of showing empty panes', async () => {
    mountDialog(DEAD);
    await settled();
    expect(screen.getByText(/Logs for this replica exist but were not fetched/)).toBeTruthy();
    // The empty stdout/stderr panes must be ABSENT, not merely empty: showing
    // them is what made a reported death look like a silent replica.
    expect(screen.queryByText('stdout')).toBeNull();
    expect(screen.queryByText('stderr')).toBeNull();
  });

  it('reads the stop count from the SIBLING field get_app_status actually sends', async () => {
    // The shape that matters: the count is beside `logs`, not inside it.
    mountDialog(DEAD, { deliberately_stopped_replicas: 3 });
    await settled();
    expect(screen.getByText(/3 replicas were stopped deliberately/)).toBeTruthy();
  });

  it('says nothing about deliberate stops when no count was sent', async () => {
    // An absent count means "none, OR not counted on this query". Rendering
    // "0 stopped on purpose" would report a deployment scaled down thirty times
    // as never scaled, so absence must render nothing at all.
    mountDialog(DEAD);
    await settled();
    // Scoped to the SUMMARY sentence. A bare /stopped on purpose/ also matches
    // the field hint, which is always on screen, so it could never be null.
    expect(screen.queryByText(/(was|were) stopped deliberately/)).toBeNull();
  });

  it('never cards the integer count, should a worker leave it inside the map', async () => {
    mountDialog({ ...DEAD, _deliberately_stopped_replicas: 2 });
    await settled();
    expect(screen.queryByText(/Replica: _deliberately_stopped_replicas/)).toBeNull();
  });

  it('warns when the worker could not look up the causes at all', async () => {
    mountDialog({}, { death_causes_unavailable: true });
    await settled();
    expect(screen.getByText(/An empty list here\s+does not mean nothing died/)).toBeTruthy();
  });

  it('does not claim the dead replicas are MISSING when they are listed', async () => {
    // The case a review refused. The flag is set for every n_previous_replica,
    // but only 0 skips the dead replicas. At -1 the proxy lists every one of
    // them and then fills death_cause from a per-actor lookup that fails too,
    // so they arrive LISTED WITH NO REASON. A notice saying they are missing
    // rather than unexplained is false exactly here.
    mountDialog(
      { 'replica-dead': { stdout: ['it was running'], stderr: [], death_cause: null } },
      { death_causes_unavailable: true },
    );
    await settled();

    // Reach the case the way a user does: ask for every stopped replica.
    const { prevBox } = boxes();
    fireEvent.change(prevBox, { target: { value: '-1' } });
    fireEvent.blur(prevBox);
    refreshLogs();
    await settled();

    // The replica IS on screen, so "missing from the list" would be false.
    expect(screen.getByText(/it was running/)).toBeTruthy();
    expect(screen.getByText(/An empty list here\s+does not mean nothing died/)).toBeTruthy();
    // The refuted wording, asserted absent rather than just hoping it changed.
    expect(document.body.innerHTML).not.toContain('missing from the list below rather than listed');
    // And the notice must admit the case that actually happened.
    expect(screen.getByText(/listed without a reason/)).toBeTruthy();
  });

  it('does not warn when the lookup succeeded', async () => {
    mountDialog(DEAD);
    await settled();
    expect(screen.queryByText(/does not mean nothing died/)).toBeNull();
  });

  it('still renders real log lines when the worker sent them', async () => {
    mountDialog({
      'replica-bbb': { stdout: ['hello from stdout'], stderr: ['and stderr'], timezone: 'CET' },
    });
    await settled();
    expect(screen.getByText(/hello from stdout/)).toBeTruthy();
    expect(screen.getByText(/and stderr/)).toBeTruthy();
    expect(screen.getByText('CET')).toBeTruthy();
    // No death was reported, so no death row may appear.
    expect(screen.queryByText('Dead replica')).toBeNull();
  });

  it('says that the cause is not available when the worker reported none', async () => {
    // The worker returns early rather than inventing an unexplained death per
    // replica when its cluster-wide lookup fails, so a null cause is a real case.
    mountDialog({ 'replica-ccc': { stdout: [], stderr: [], death_cause: null, logs_omitted: true } });
    await settled();
    expect(screen.getByText(/Logs for this replica exist but were not fetched/)).toBeTruthy();
    expect(screen.getByText(/The cause is no longer available/)).toBeTruthy();
  });
});
