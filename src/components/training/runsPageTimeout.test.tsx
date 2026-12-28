/**
 * What the runs page SAYS while the training service is not answering.
 *
 * THE MEASURED DEFECT. On the published page on 2026-12-07 at 18:02Z the runs
 * page showed "Loading runs..." and "0 runs" for over ten minutes while a run
 * was training. `list_training_sessions` against the same worker took more
 * than 45 s, then 64 s, then 21 s in that window, so the latency was the
 * trainer's. The page had one unbounded `await` and nothing that could end it:
 * a promise that neither resolves nor rejects reaches no `then` and no
 * `catch`, so the loading flag stayed set, no retry was queued and no error
 * was raised to show.
 *
 * WHY THIS IS A PAGE TEST AND NOT ONLY A POLLER TEST. `sessionPoller.test.ts`
 * proves the bound fires and is retried. It cannot prove any of that reaches a
 * reader. The container has to recognise the expiry as a TIMEOUT rather than
 * as an unreachable service, and the view has to have a sentence for it; a
 * poller that bounds correctly while the page still renders "Loading runs..."
 * is the defect, unchanged, with a passing test suite over it.
 *
 * The assertions are deliberately written as two absences and one presence.
 * The presence alone would pass on a page that said the service was slow AND
 * that there were no runs, which is the claim the page must not make while it
 * has read nothing.
 */

import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import TrainingRunsPanel from './TrainingRunsPanel';
import { TRAINING_CALL_TIMEOUT_MS } from '../../utils/callBound';

jest.mock('react-router-dom', () => ({
  ...jest.requireActual('react-router-dom'),
  useNavigate: () => jest.fn(),
}));

jest.mock('../colab/brokerApi', () => ({
  ...jest.requireActual('../colab/brokerApi'),
  listSplits: jest.fn(),
}));

jest.mock('../../utils/trainingServicePin', () => ({
  resolvePinnedTrainingService: jest.fn(),
}));

jest.mock('../colab/ExportModelDialog', () => ({
  __esModule: true,
  default: () => <div data-testid="export-dialog" />,
}));

const { listSplits } = jest.requireMock('../colab/brokerApi');
const { resolvePinnedTrainingService } = jest.requireMock('../../utils/trainingServicePin');

/** A service whose list call never settles, which is the measured shape. */
function neverAnsweringService() {
  let calls = 0;
  return {
    service: {
      list_training_sessions: () => {
        calls += 1;
        return new Promise<never>(() => {});
      },
    },
    callCount: () => calls,
  };
}

function renderPanel() {
  return render(
    <MemoryRouter>
      <TrainingRunsPanel
        artifactAlias="annotation-abc"
        server={{}}
        user={{ id: 'github|1' }}
        artifactManager={{}}
      />
    </MemoryRouter>,
  );
}

beforeEach(() => {
  jest.useFakeTimers();
  listSplits.mockResolvedValue([]);
});

afterEach(() => {
  jest.useRealTimers();
  jest.clearAllMocks();
});

describe('the runs page with a call that never answers', () => {
  it('stops saying "Loading runs..." once the bound expires, and says the service is slow', async () => {
    const { service } = neverAnsweringService();
    resolvePinnedTrainingService.mockResolvedValue(service);

    renderPanel();

    // Before the bound the page is still legitimately waiting, and saying so
    // is correct. This half also stops the case passing on a page that never
    // says "Loading runs..." at all.
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByText(/Loading runs/)).toBeInTheDocument();

    await act(async () => {
      jest.advanceTimersByTime(TRAINING_CALL_TIMEOUT_MS);
      await Promise.resolve();
    });

    // THE DEFECT, gone: the sentence that sat there for ten minutes.
    expect(screen.queryByText(/Loading runs/)).not.toBeInTheDocument();

    // Replaced by one that describes what is actually happening.
    expect(screen.getByTestId('runs-slow')).toBeInTheDocument();
    expect(screen.getByTestId('runs-slow-empty')).toBeInTheDocument();
    expect(screen.getByText(/taking longer than usual/)).toBeInTheDocument();

    // AND, the half that matters as much: no claim about what the list holds.
    // The page has read nothing, so it cannot say the list is empty.
    expect(screen.queryByText(/No training runs yet/)).not.toBeInTheDocument();
    expect(screen.queryByText(/have not started a run/)).not.toBeInTheDocument();
    // The header count is the same claim in two words: "0 runs" sat beside
    // "Loading runs..." in the measured screenshot.
    expect(screen.queryByText(/^0 runs$/)).not.toBeInTheDocument();
  });

  it('keeps trying rather than reporting a service it could not reach', async () => {
    const { service, callCount } = neverAnsweringService();
    resolvePinnedTrainingService.mockResolvedValue(service);

    renderPanel();
    await act(async () => {
      await Promise.resolve();
    });
    expect(callCount()).toBe(1);

    await act(async () => {
      jest.advanceTimersByTime(TRAINING_CALL_TIMEOUT_MS);
      await Promise.resolve();
    });
    // A bound expiring is not evidence the service is unreachable. The call
    // was accepted and may yet answer, so the page must not say it could not
    // be reached, which is a different and stronger claim.
    expect(screen.queryByText(/Could not reach the training service/)).not.toBeInTheDocument();

    // The retry delay. A page that bounded the call and then stopped would be
    // a new silent failure in place of the old one.
    await act(async () => {
      jest.advanceTimersByTime(5000);
      await Promise.resolve();
    });
    expect(callCount()).toBe(2);
  });

  it('says nothing about slowness when the service answers inside the bound', async () => {
    // The control. Without it, a page hardcoded to show the slow notice would
    // pass both cases above.
    resolvePinnedTrainingService.mockResolvedValue({
      list_training_sessions: () => Promise.resolve({}),
    });

    renderPanel();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.queryByTestId('runs-slow')).not.toBeInTheDocument();
    expect(screen.queryByTestId('runs-slow-empty')).not.toBeInTheDocument();
    // An empty list that WAS read is a thing the page may describe.
    expect(screen.getByText(/No training runs yet/)).toBeInTheDocument();
  });

  it('does not let a call that answers after its bound overwrite a newer list', async () => {
    // Call 1 hangs past the bound, call 2 (the retry) answers with two runs,
    // and only THEN does call 1 answer, with an older list of one. The page
    // must keep the newer list. Before the bound two calls could never be in
    // flight at once, so this overwrite is one the bound itself could add.
    const run = (id: string, at: number) => ({
      session_id: id,
      status: 'COMPLETED',
      label: 'annotation-abc/cells',
      created_at: at,
    });
    let answerFirst: (v: unknown) => void = () => {};
    let calls = 0;
    resolvePinnedTrainingService.mockResolvedValue({
      list_training_sessions: () => {
        calls += 1;
        if (calls === 1) {
          return new Promise((resolve) => {
            answerFirst = resolve;
          });
        }
        return Promise.resolve({
          r1: run('r1', 1764583200),
          r2: run('r2', 1764669600),
        });
      },
    });

    renderPanel();
    await act(async () => {
      await Promise.resolve();
    });
    await act(async () => {
      jest.advanceTimersByTime(TRAINING_CALL_TIMEOUT_MS);
      await Promise.resolve();
    });
    await act(async () => {
      jest.advanceTimersByTime(5000);
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    expect(calls).toBe(2);
    expect(screen.getByText(/^2 runs$/)).toBeInTheDocument();

    // The late answer of call 1, an older list.
    await act(async () => {
      answerFirst({ r1: run('r1', 1764583200) });
      for (let i = 0; i < 5; i += 1) await Promise.resolve();
    });
    expect(screen.getByText(/^2 runs$/)).toBeInTheDocument();
    expect(screen.queryByText(/^1 run$/)).not.toBeInTheDocument();
  });

  it('stops saying it keeps trying once polling has given up', async () => {
    const { service } = neverAnsweringService();
    resolvePinnedTrainingService.mockResolvedValue(service);

    renderPanel();
    // Far more bounds and retry delays than the poller allows before it stops.
    for (let i = 0; i < 12; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await act(async () => {
        jest.advanceTimersByTime(TRAINING_CALL_TIMEOUT_MS + 120000);
        await Promise.resolve();
        await Promise.resolve();
      });
    }
    expect(screen.getByText(/Reload the page to try again/)).toBeInTheDocument();
    expect(screen.queryByText(/keeps trying/)).not.toBeInTheDocument();
    expect(screen.queryByText(/still trying/)).not.toBeInTheDocument();
  });
});

describe('the run count the runs page is told', () => {
  it('is reported from a list that was read, and not before', async () => {
    const counts: number[] = [];
    let answer: (v: unknown) => void = () => {};
    resolvePinnedTrainingService.mockResolvedValue({
      list_training_sessions: () => new Promise((r) => { answer = r; }),
    });
    render(
      <MemoryRouter>
        <TrainingRunsPanel
          artifactAlias="annotation-abc"
          server={{}}
          user={{ id: 'github|1' }}
          artifactManager={{}}
          onRunCount={(n) => counts.push(n)}
        />
      </MemoryRouter>,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(counts).toEqual([]);
    await act(async () => answer({}));
    expect(counts).toEqual([0]);
  });
});
