import { act, renderHook, waitFor } from '@testing-library/react';
import { activeTrainingWorker, READ_LIMIT_MS, RETRY_MS, useTrainingWorkers } from './useTrainingWorkers';
import {
  getEffectiveTrainingServiceId,
  getPublishedTrainingWorkers,
  getPinnedTrainingServiceId,
  publishTrainingWorkers,
  resolvePinnedTrainingService,
  setTrainingServiceOverride,
  setTrainingSitePreference,
} from '../utils/trainingServicePin';

/**
 * A worker whose app list could not be read is UNKNOWN, not without a trainer.
 * It used to be skipped without a trace, so the page said "No site is
 * accepting training runs" while one was, and published that as fact.
 */
const DENBI = 'bioimage-io/bioengine-worker-denbi-5ccc8458bc-gmrt5-ffe7cb01:model-finetune';
const KTH = 'bioimage-io/bioengine-worker-kth-fc479b5fd-ccl4r-32f2d42a:model-finetune';
const PIN_KEY = 'bioimage_pinned_microsam_training_service_id';
const BASE_KEY = 'bioimage_pinned_training_service_base';

// Plain functions and `mock`-prefixed names: see useTrainingWorkers.publishing.test.tsx.
// Per worker, what each successive read answers: a service id, null for "no
// trainer here", or an Error. The last answer repeats.
let mockAnswers: Record<string, (string | null | Error)[]> = {};
let mockReads: Record<string, number> = {};
let mockListHangs = false;
let mockListFailures = 0;
let mockListReads = 0;
const mockNever = () => new Promise<never>(() => {});
jest.mock('../components/bioengine/workerDiscovery', () => ({
  discoverWorkersHttp: async () => {
    mockListReads += 1;
    if (mockListReads <= mockListFailures) throw new TypeError('Failed to fetch');
    return mockListHangs ? mockNever() : Object.keys(mockAnswers).map((id) => ({ id, name: id, description: '' }));
  },
  fetchWorkerAppsHttp: async (workerId: string) => {
    const n = mockReads[workerId] ?? 0;
    mockReads[workerId] = n + 1;
    const list = mockAnswers[workerId];
    const answer = list[Math.min(n, list.length - 1)];
    if (answer === 'hangs') return mockNever();
    if (answer instanceof Error) throw answer;
    if (!answer) return [];
    return [{ shortId: 'x', fullId: answer, appId: 'model-finetune', workspace: 'bioimage-io', workerId, status: 'RUNNING' }];
  },
}));

const DENBI_WORKER = 'bioimage-io/bioengine-worker-denbi-5ccc8458bc-gmrt5:bioengine-worker';
const KTH_WORKER = 'bioimage-io/bioengine-worker-kth-fc479b5fd-ccl4r:bioengine-worker';
const OTHER_WORKER = 'bioimage-io/bioengine-worker-elsewhere-a-b:bioengine-worker';
const OTHER = 'bioimage-io/bioengine-worker-elsewhere-a-b-11111111:model-finetune';
const down = new Error('HTTP 503');

/** Hypha as the resolution sees it: an unqualified name gets `first`, a full id gets itself. */
const server = (first: string) => ({ getService: async (id: string) => ({ id: id.includes(':') ? id : first }) });
const goesTo = async (first: string) => (await resolvePinnedTrainingService(server(first))).id;

const settle = async () => {
  const { result } = renderHook(() => useTrainingWorkers());
  await waitFor(() => expect(result.current.loading).toBe(false), { timeout: 4000 });
  return result.current;
};

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  publishTrainingWorkers({});
  mockAnswers = {};
  mockReads = {};
  mockListHangs = false;
  mockListFailures = 0;
  mockListReads = 0;
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});

it('says it could not read the sites, not that there are none, and publishes nothing', async () => {
  publishTrainingWorkers({ denbi: [DENBI] });
  mockAnswers = { [DENBI_WORKER]: [down], [KTH_WORKER]: [null] };
  const state = await settle();
  expect(state.workers).toEqual([]);
  expect(state.error).toBe('1 of 2 compute workers did not answer.');
  // Still what was known before, so a run reaches de.NBI.
  expect(getEffectiveTrainingServiceId()).toBe(DENBI);
});

it('asks once more before saying so', async () => {
  mockAnswers = { [DENBI_WORKER]: [down, DENBI] };
  const state = await settle();
  expect(mockReads[DENBI_WORKER]).toBe(2);
  expect(state).toMatchObject({ error: null, incomplete: false });
  expect(state.workers.map((w) => w.serviceId)).toEqual([DENBI]);
});

it('still says there are none when every worker answered and none offers training', async () => {
  mockAnswers = { [DENBI_WORKER]: [null], [KTH_WORKER]: [null] };
  expect(await settle()).toMatchObject({ workers: [], error: null, incomplete: false });
  expect(mockReads).toEqual({ [DENBI_WORKER]: 1, [KTH_WORKER]: 1 });
});

describe('one worker read, another not', () => {
  it('keeps a run\'s own replica on the unread worker', async () => {
    publishTrainingWorkers({ denbi: [DENBI] });
    window.sessionStorage.setItem(PIN_KEY, DENBI);
    window.sessionStorage.setItem(BASE_KEY, 'auto');
    publishTrainingWorkers({ kth: [KTH] }, [DENBI_WORKER]);
    expect(getPinnedTrainingServiceId()).toBe(DENBI);
    // The same after a reload, when nothing was known before.
    publishTrainingWorkers({});
    publishTrainingWorkers({ kth: [KTH] }, [DENBI_WORKER]);
    expect(getPinnedTrainingServiceId()).toBe(DENBI);
  });

  // Through the hook, since the cases above say nothing about the line that calls it.
  it('offers the site it found, and keeps the run\'s own beside it', async () => {
    window.sessionStorage.setItem(PIN_KEY, DENBI);
    window.sessionStorage.setItem(BASE_KEY, 'auto');
    mockAnswers = { [DENBI_WORKER]: [down], [KTH_WORKER]: [KTH] };
    const state = await settle();
    // KTH was read. de.NBI is known only from the run's pin, and is shown too.
    expect(state.workers.map((w) => w.serviceId).sort()).toEqual([DENBI, KTH]);
    expect(state).toMatchObject({ error: null, incomplete: false });
    expect(getPinnedTrainingServiceId()).toBe(DENBI);
  });

  it('says one may be missing when nothing is known of the unread site', async () => {
    mockAnswers = { [DENBI_WORKER]: [down], [KTH_WORKER]: [KTH] };
    const state = await settle();
    expect(state.workers.map((w) => w.serviceId)).toEqual([KTH]);
    expect(state.incomplete).toBe(true);
  });

  it('does not say so for a worker that is no training site', async () => {
    mockAnswers = { [OTHER_WORKER]: [down], [KTH_WORKER]: [KTH] };
    expect(await settle()).toMatchObject({ error: null, incomplete: false });
  });

  it('keeps the site itself, when it was known, for whoever chose it', () => {
    setTrainingSitePreference('denbi');
    publishTrainingWorkers({ denbi: [DENBI] });
    publishTrainingWorkers({ kth: [KTH] }, [DENBI_WORKER]);
    expect(getEffectiveTrainingServiceId()).toBe(DENBI);
  });

  it('drops both once that worker has answered without a trainer', () => {
    publishTrainingWorkers({ denbi: [DENBI] });
    window.sessionStorage.setItem(PIN_KEY, DENBI);
    window.sessionStorage.setItem(BASE_KEY, 'auto');
    publishTrainingWorkers({ kth: [KTH] });
    expect(getPinnedTrainingServiceId()).toBeNull();
    expect(getEffectiveTrainingServiceId()).toBe(KTH);
  });
});

/** An unread worker must not loosen where a run may go, nor let the page name another site than it goes to. */
describe('where a run goes while a worker is unread', () => {
  beforeEach(() => jest.spyOn(console, 'log').mockImplementation(() => {}));

  it('is the site the user chose, though an early call was pinned elsewhere', async () => {
    setTrainingSitePreference('kth');
    expect(await goesTo(DENBI)).toBe(DENBI); // before anything was published
    publishTrainingWorkers({ kth: [KTH] }, [DENBI_WORKER]);
    expect(await goesTo(DENBI)).toBe(KTH);
  });

  it('stays within the allow-list', async () => {
    expect(await goesTo(OTHER)).toBe(OTHER);
    publishTrainingWorkers({ kth: [KTH] }, [OTHER_WORKER]);
    expect(await goesTo(OTHER)).toBe(KTH);
  });

  it('is the site the page names, when the chosen one was read before and cannot be now', async () => {
    setTrainingSitePreference('denbi');
    mockAnswers = { [DENBI_WORKER]: [DENBI, down], [KTH_WORKER]: [KTH] };
    await settle();
    const now = await settle();
    expect(activeTrainingWorker(now.workers, null, 'denbi')?.serviceId).toBe(DENBI);
    expect(await goesTo(KTH)).toBe(DENBI);
  });

  it('is not contradicted by the page when no site was chosen and a run is pinned to the unread one', async () => {
    window.sessionStorage.setItem(PIN_KEY, DENBI);
    window.sessionStorage.setItem(BASE_KEY, 'auto');
    mockAnswers = { [DENBI_WORKER]: [down], [KTH_WORKER]: [KTH] };
    const now = await settle();
    expect(await goesTo(KTH)).toBe(DENBI);
    expect([null, DENBI]).toContain(activeTrainingWorker(now.workers, null, null)?.serviceId ?? null);
  });
});

describe('the list of workers', () => {
  it('is read once more when the first read fails', async () => {
    mockListFailures = 1;
    mockAnswers = { [DENBI_WORKER]: [DENBI] };
    const state = await settle();
    expect(mockListReads).toBe(2);
    expect(state).toMatchObject({ error: null });
    expect(state.workers.map((w) => w.serviceId)).toEqual([DENBI]);
  });

  it('is not read a third time, and the failure is said', async () => {
    jest.spyOn(console, 'error').mockImplementation(() => {});
    mockListFailures = 9;
    const state = await settle();
    expect(mockListReads).toBe(2);
    expect(state).toMatchObject({ workers: [], error: 'Failed to fetch' });
  });
});

it('sends no second request when the page was left during the pause', async () => {
  jest.useFakeTimers();
  try {
    mockListFailures = 9;
    const flush = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
    const { unmount } = renderHook(() => useTrainingWorkers());
    await flush();
    expect(mockListReads).toBe(1);
    act(() => { jest.advanceTimersByTime(RETRY_MS / 2); });
    unmount();
    act(() => { jest.advanceTimersByTime(RETRY_MS * 5); });
    await flush();
    expect(mockListReads).toBe(1);
  } finally {
    jest.useRealTimers();
  }
});

describe('a read that never answers', () => {
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => { jest.useRealTimers(); });

  const flush = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
  const afterTheLimit = async () => {
    const { result } = renderHook(() => useTrainingWorkers());
    await flush();
    act(() => { jest.advanceTimersByTime(READ_LIMIT_MS - 1); });
    await flush();
    expect(result.current.loading).toBe(true);
    act(() => { jest.advanceTimersByTime(1); });
    await flush();
    return result.current;
  };

  it('ends as not known when one worker stays silent, without asking it twice', async () => {
    mockAnswers = { [DENBI_WORKER]: ['hangs'], [KTH_WORKER]: [null] };
    expect(await afterTheLimit()).toMatchObject({
      loading: false, workers: [], error: '1 of 2 compute workers did not answer.',
    });
    expect(mockReads[DENBI_WORKER]).toBe(1);
  });

  it('still shows the sites that did answer', async () => {
    mockAnswers = { [DENBI_WORKER]: ['hangs'], [KTH_WORKER]: [KTH] };
    const state = await afterTheLimit();
    expect(state.workers.map((w) => w.serviceId)).toEqual([KTH]);
    expect(state).toMatchObject({ loading: false, error: null, incomplete: true });
  });

  it('ends as not known when the list of workers itself never comes', async () => {
    mockListHangs = true;
    expect(await afterTheLimit()).toMatchObject({
      loading: false, workers: [], error: 'The server did not answer in time.',
    });
    expect(mockListReads).toBe(1);
  });
});

describe('another app set by hand under Advanced', () => {
  const SOUP = DENBI.replace(':model-finetune', ':model-finetune-soup');
  const pinSoup = async () => {
    setTrainingServiceOverride(SOUP);
    await resolvePinnedTrainingService(server(SOUP));
    publishTrainingWorkers({ kth: [KTH] }, [DENBI_WORKER]);
  };

  it('is not listed as a training site', async () => {
    await pinSoup();
    expect(getPublishedTrainingWorkers()).toEqual([KTH]);
  });

  it('gets no run once it is cleared and its site is chosen', async () => {
    await pinSoup();
    setTrainingServiceOverride(null);
    setTrainingSitePreference('denbi');
    expect(await goesTo(KTH)).not.toBe(SOUP);
  });
});
