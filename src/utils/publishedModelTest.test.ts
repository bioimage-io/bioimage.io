import { useToastStore } from '../store/toastStore';
import { RUNNER_SITES } from './bioengineService';
import {
  PUBLISHED_TEST_NOT_STARTED_MESSAGE,
  PUBLISHED_TEST_STARTED_MESSAGE,
  SUBMIT_TIMEOUT_MS,
  submitPublishedModelTest,
  testAfterPublishing,
} from './publishedModelTest';

const [KTH, DENBI] = RUNNER_SITES.map((site) => site.serviceId);
const never = () => new Promise<any>(() => {});

/** A connection on which each site answers with a runner, an error or never. */
const connection = (sites: Record<string, () => Promise<any>>) => ({
  getService: jest.fn((id: string) => sites[id]()),
});
const runnerThat = (test: jest.Mock) => async () => ({ test });

/** What the report of the test during review says. */
let reviewed: any;
const realFetch = global.fetch;

beforeEach(() => {
  reviewed = null;
  (global as any).fetch = jest.fn(async () => ({ ok: !!reviewed, json: async () => reviewed }));
  useToastStore.setState({ message: '', open: false });
  jest.spyOn(console, 'log').mockImplementation(() => {});
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => {
  jest.restoreAllMocks();
  global.fetch = realFetch;
});

describe('submitPublishedModelTest', () => {
  it('asks once for the published version, with the cache skipped, also without an earlier report', async () => {
    const test = jest.fn().mockResolvedValue('run-abc');
    const result = await submitPublishedModelTest(connection({ [KTH]: runnerThat(test), [DENBI]: runnerThat(test) }), 'affable-shark');

    expect(result).toEqual({ started: true, runId: 'run-abc' });
    expect(test).toHaveBeenCalledTimes(1);
    // No environment is named when nobody knows one: the runner then decides.
    expect(test).toHaveBeenCalledWith({ model_id: 'affable-shark', stage: false, cache: 'skip', _rkwargs: true });
  });

  it('tests in the environment of the review, a custom one at KTH only', async () => {
    const kth = jest.fn().mockResolvedValue('run-abc');
    const denbi = jest.fn().mockResolvedValue('run-def');
    const server = connection({ [KTH]: runnerThat(kth), [DENBI]: runnerThat(denbi) });

    reviewed = { test_environment: 'custom' };
    await submitPublishedModelTest(server, 'affable-shark');
    expect(server.getService.mock.calls.map(([id]) => id)).toEqual([KTH]);
    expect(kth.mock.calls[0][0].custom_environment).toBe(true);
    expect((global.fetch as jest.Mock).mock.calls[0][0]).toContain('/test-report-affable-shark/files/staged/');

    reviewed = { test_environment: 'standard' };
    await submitPublishedModelTest(server, 'affable-shark');
    expect(kth.mock.calls[1][0].custom_environment).toBe(false);
  });

  it.each([
    ['never answers', never],
    ['is down', async () => { throw new Error('service not found'); }],
  ])('takes the other site when one %s', async (_name, bad) => {
    const test = jest.fn().mockResolvedValue('run-abc');
    expect((await submitPublishedModelTest(connection({ [KTH]: bad, [DENBI]: runnerThat(test) }), 'x')).started).toBe(true);
    expect((await submitPublishedModelTest(connection({ [KTH]: runnerThat(test), [DENBI]: bad }), 'x')).started).toBe(true);
  });

  it('gives the reason instead of throwing', async () => {
    const down = async () => { throw new Error('service not found'); };
    const both = (test: jest.Mock) => connection({ [KTH]: runnerThat(test), [DENBI]: runnerThat(test) });
    const reason = async (server: any, id: any = 'x') => {
      const result = await submitPublishedModelTest(server, id);
      expect(result.started).toBe(false);
      return result.reason;
    };

    expect(await reason(null)).toBe('not connected to the server');
    expect(await reason(both(jest.fn()), null)).toBe('no model id');
    expect(await reason(connection({ [KTH]: down, [DENBI]: down }))).toContain('no model-runner answered: service not found');
    expect(await reason(both(jest.fn().mockRejectedValue(new Error('the runner is full'))))).toBe('the runner is full');
    // An older runner returns a result. Taken for a run id, it would claim a run that is not there.
    expect(await reason(both(jest.fn().mockResolvedValue({ status: 'passed' })))).toContain('not the async API');
    expect(await reason(both(jest.fn().mockResolvedValue('')))).toContain('not the async API');
  });

  it('gives up when no run id comes', async () => {
    jest.useFakeTimers();
    try {
      const pending = submitPublishedModelTest(connection({ [KTH]: never, [DENBI]: never }), 'x');
      jest.advanceTimersByTime(SUBMIT_TIMEOUT_MS);
      expect((await pending).reason).toBe('no run id within 20 seconds');
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('testAfterPublishing', () => {
  it('tests a model by its short id and says that a run started, for long enough to read', async () => {
    const test = jest.fn().mockResolvedValue('run-abc');
    await testAfterPublishing(connection({ [KTH]: runnerThat(test), [DENBI]: never }), { id: 'bioimage-io/affable-shark', manifest: { type: 'model' } });
    expect(test.mock.calls[0][0].model_id).toBe('affable-shark');
    expect(useToastStore.getState()).toMatchObject({ message: PUBLISHED_TEST_STARTED_MESSAGE, duration: 8000 });
  });

  it('logs why a run did not start, and claims none', async () => {
    await testAfterPublishing(null, { id: 'bioimage-io/affable-shark', manifest: { type: 'model' } });
    expect(useToastStore.getState().message).toBe(PUBLISHED_TEST_NOT_STARTED_MESSAGE);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('not connected to the server'));
  });

  it.each(['application', 'dataset', undefined])('leaves a %s alone', async (type) => {
    const server = connection({});
    await testAfterPublishing(server, { id: 'bioimage-io/an-app', manifest: { type } });
    expect(server.getService).not.toHaveBeenCalled();
    expect(useToastStore.getState().open).toBe(false);
  });
});

it('says what is true, in words that need no retry', () => {
  // The dash check reads literal arguments of showToast only, so it never sees these two.
  for (const message of [PUBLISHED_TEST_STARTED_MESSAGE, PUBLISHED_TEST_NOT_STARTED_MESSAGE]) {
    expect(message).toMatch(/^Published\. /);
    expect(message).not.toMatch(/[\u2013\u2014;]|nightly|fail|error/i);
  }
  expect(PUBLISHED_TEST_NOT_STARTED_MESSAGE).not.toContain('started');
});
