import React from 'react';
import { act, render, renderHook, screen } from '@testing-library/react';
import { TRAINING_CALL_TIMEOUT_MS } from '../../utils/callBound';
import { resolvePinnedTrainingService } from '../../utils/trainingServicePin';
import RunStartPicker from './RunStartPicker';
import { useRunSources } from './useRunSources';

jest.mock('../../utils/trainingServicePin', () => ({
  resolvePinnedTrainingService: jest.fn(),
  subscribeTrainingTarget: () => () => {},
}));
jest.mock('./TrainingTargetPicker', () => () => null);
jest.mock('../../hooks/useTrainingWorkers', () => ({
  useTrainingWorkers: () => ({ workers: [], loading: false, error: null, incomplete: false }),
}));

const server = {};
const options = {
  enabled: true,
  server,
  user: null,
  artifactManager: null,
  capabilities: null,
  linkedRun: null,
  linkedExport: null,
};

const RUN = { checkpoint_available: true, status: 'COMPLETED', backend: 'cellpose', session_id: 'a-run' };

const tick = async (ms = 0) => {
  await act(async () => {
    jest.advanceTimersByTime(ms);
  });
  await act(async () => {});
};

const readWith = (list: () => Promise<unknown>) =>
  (resolvePinnedTrainingService as jest.Mock).mockResolvedValue({ list_training_sessions: list });

describe('useRunSources when the list cannot be read', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    jest.useFakeTimers();
    warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => {
    jest.useRealTimers();
    warn.mockRestore();
  });

  const mount = () => renderHook(() => useRunSources(options));

  it('stops loading at the bound and says the list was not read', async () => {
    readWith(() => new Promise(() => {}));
    const { result } = mount();
    await tick();
    await tick(TRAINING_CALL_TIMEOUT_MS - 1000);
    expect(result.current.runsLoading).toBe(true);
    expect(result.current.runsUnread).toBe(false);
    await tick(2000);
    expect(result.current.runsLoading).toBe(false);
    expect(result.current.runsUnread).toBe(true);
  });

  it('also when the service itself is never found', async () => {
    (resolvePinnedTrainingService as jest.Mock).mockReturnValue(new Promise(() => {}));
    const { result } = mount();
    await tick(TRAINING_CALL_TIMEOUT_MS);
    expect(result.current.runsLoading).toBe(false);
    expect(result.current.runsUnread).toBe(true);
  });

  it('says so when the call is refused', async () => {
    readWith(() => Promise.reject(new Error('no')));
    const { result } = mount();
    await tick();
    expect(result.current.runsUnread).toBe(true);
  });

  it('takes an answer that comes after the bound', async () => {
    let answer: (v: unknown) => void = () => {};
    readWith(() => new Promise((r) => { answer = r; }));
    const { result } = mount();
    await tick();
    await tick(TRAINING_CALL_TIMEOUT_MS);
    await act(async () => answer({ a: RUN }));
    expect(result.current.runsUnread).toBe(false);
    expect(result.current.runs.map((r) => r.session_id)).toEqual(['a-run']);
  });
});

describe('the picker with a list that was not read', () => {
  const picker = (unread: boolean) =>
    render(
      <RunStartPicker
        alias="annotation-abc"
        modelType="cpsam"
        onModelTypeChange={() => {}}
        trainingCapabilities={null}
        trainingCapabilitiesLoading={false}
        checkpointSource="base"
        onCheckpointSourceChange={() => {}}
        resumableSessions={[]}
        resumableSessionsLoading={false}
        resumableSessionsUnread={unread}
        resumeSessionId={null}
        onResumeSessionIdChange={() => {}}
        exportedCheckpoints={[]}
        exportedCheckpointsLoading={false}
        exportedCheckpointId={null}
        onExportedCheckpointIdChange={() => {}}
        initCheckpointSupported={false}
      />,
    );

  it('does not claim that there is no run', () => {
    picker(true);
    expect(screen.getByTestId('earlier-runs-unread')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Previous run' }).title).not.toMatch(/No finished run/);
  });

  it('does claim it for a list that was read and is empty', () => {
    picker(false);
    expect(screen.queryByTestId('earlier-runs-unread')).toBeNull();
    expect(screen.getByRole('button', { name: 'Previous run' }).title).toMatch(/No finished run/);
  });
});
