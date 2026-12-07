/**
 * What DISCOVERY publishes to the resolution, measured through the hook.
 *
 * WHY THIS IS A HOOK TEST AND NOT ANOTHER FIXTURE. The per-replica pin fix
 * changed the shape of `publishTrainingWorkers`, from one id per site to a list
 * per site. That makes a before-and-after comparison at THAT seam worthless as
 * evidence: a test that publishes `{denbi: [a, b]}` is red on the old sources
 * because the old check compares an ARRAY to a string and so drops every pin,
 * whatever the order and however many replicas there are. A review measured
 * exactly that and was right to refuse it: the red proved a type mismatch, not
 * the reported defect, and the same red appears on a ONE-replica case that
 * never broke anything.
 *
 * Discovery's own input shape did NOT change. `TrainingWorker[]` is the same on
 * both sides, so a case that enters here drives whichever grouping the tree has
 * -- the old inline first-wins reduce, or `replicasBySite` -- and the only
 * difference left between the two runs is the thing under test.
 *
 * It also covers the CALL SITE, which no other case does. A mutant putting the
 * first-wins reduce back where `publishTrainingWorkers(replicasBySite(...))` is
 * called passed the whole suite before this file existed: the pure function was
 * tested and the line that calls it was not.
 *
 * The approach, and the mocking detail below, are the reviewer's.
 */
import { renderHook, waitFor } from '@testing-library/react';
import {
  getPinnedTrainingServiceId,
  setTrainingSitePreference,
} from '../utils/trainingServicePin';
import { TRAINER_APP_ID, TRAINER_WORKSPACE } from '../components/training/trainingAllowList';
import { useTrainingWorkers } from './useTrainingWorkers';

// Two replicas of ONE site. `-aaa-` sorts before `-ggg-`, which matters only
// because an earlier version of the fix sorted each published list and so could
// not tell "any replica of the site" from "the first listed replica".
const DENBI = 'bioimage-io/bioengine-worker-denbi-aaa-bbb-ccc:model-finetune';
const DENBI_2 = 'bioimage-io/bioengine-worker-denbi-ggg-hhh-iii:model-finetune';
const PIN_KEY = 'bioimage_pinned_microsam_training_service_id';
const BASE_KEY = 'bioimage_pinned_training_service_base';

// EVERY NAME THE FACTORY BELOW TOUCHES IS `mock`-PREFIXED, and that is a hard
// requirement rather than a style: a `jest.mock` factory may only reference
// out-of-scope variables whose names start with `mock` (case insensitive),
// because the call is hoisted above the imports. It also cannot reach the
// allow-list constants at all, so it repeats them as literals, and the last
// case in this file is the guard that the two copies have not drifted.
const mockWorkerOf = (full: string) => `bioimage-io/${full.split(':')[0].split('/')[1]}`;

// THE ORDER DISCOVERY ANSWERS IN, which is the whole point of the fixture.
// Mutable so a case can set it before the hook mounts.
let mockDiscoveryOrder: string[] = [];

// PLAIN ASYNC FUNCTIONS, NOT `jest.fn`. This project's jest config resets mocks
// between cases, which wipes an implementation attached to a `jest.fn` inside a
// module factory and leaves the mock returning undefined. The hook would then
// take its catch branch and publish nothing, and every case here would fail for
// a reason that has nothing to do with the code under test.
jest.mock('../components/bioengine/workerDiscovery', () => ({
  discoverWorkersHttp: async () =>
    mockDiscoveryOrder.map((full) => ({
      id: mockWorkerOf(full),
      name: mockWorkerOf(full),
      description: '',
    })),
  fetchWorkerAppsHttp: async (workerId: string) => {
    const full = mockDiscoveryOrder.find((f) => mockWorkerOf(f) === workerId);
    if (!full) return [];
    return [
      {
        shortId: 'bioimage-io/model-finetune',
        fullId: full,
        appId: 'model-finetune',
        workspace: 'bioimage-io',
        workerId,
        status: 'RUNNING',
      },
    ];
  },
}));

describe('what discovery publishes for a site running two replicas', () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
    mockDiscoveryOrder = [];
  });

  afterEach(() => {
    window.localStorage.clear();
    window.sessionStorage.clear();
  });

  it('keeps a pin on the replica discovery did NOT list first', async () => {
    // THE REPORTED SEQUENCE, end to end through the code that does it.
    //
    // A run is pinned to DENBI. Discovery then answers with the OTHER replica
    // first, which is what first-wins stored, so the published map named
    // DENBI_2 and the pin on DENBI was read as a replica outside the allow-list
    // entirely. The next resolution moved to DENBI_2, and a status poll there
    // answers UNKNOWN for a session whose checkpoint only exists on DENBI.
    //
    // On the pre-fix sources this fails with `Received: null` because of the
    // ORDER, not because of the published shape: the fixture never names a
    // list, so there is no array-versus-string confound to explain it away.
    mockDiscoveryOrder = [DENBI_2, DENBI];
    setTrainingSitePreference('denbi'); // before the pin: it clears one
    window.sessionStorage.setItem(PIN_KEY, DENBI);
    window.sessionStorage.setItem(BASE_KEY, 'site:denbi');

    const { result } = renderHook(() => useTrainingWorkers());
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.workers.map((w) => w.serviceId).sort()).toEqual(
      [DENBI, DENBI_2].sort(),
    );

    expect(getPinnedTrainingServiceId()).toBe(DENBI);
  });

  it('keeps it in the other discovery order too, so neither replica is privileged', async () => {
    // The companion, and it is what rules out the type mismatch as the cause of
    // the red above rather than merely asserting that it is not: both cases use
    // the SAME fixture shape and differ only in the order, so a run in which
    // one is red and the other green can only be the order.
    mockDiscoveryOrder = [DENBI, DENBI_2];
    setTrainingSitePreference('denbi');
    window.sessionStorage.setItem(PIN_KEY, DENBI);
    window.sessionStorage.setItem(BASE_KEY, 'site:denbi');

    const { result } = renderHook(() => useTrainingWorkers());
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(getPinnedTrainingServiceId()).toBe(DENBI);
  });

  it('still drops a pin on a replica discovery does not list at all', async () => {
    // So the two cases above cannot be satisfied by never dropping a pin again.
    // A replica that is gone is gone, whatever it was pinned to.
    mockDiscoveryOrder = [DENBI_2];
    setTrainingSitePreference('denbi');
    window.sessionStorage.setItem(PIN_KEY, DENBI);
    window.sessionStorage.setItem(BASE_KEY, 'site:denbi');

    const { result } = renderHook(() => useTrainingWorkers());
    await waitFor(() => expect(result.current.loading).toBe(false));

    expect(getPinnedTrainingServiceId()).toBeNull();
  });
  it('repeats the REAL trainer workspace and app id in its fixture', () => {
    // The factory above cannot reference these constants, because jest hoists
    // the `jest.mock` call above the imports, so it carries literal copies. If
    // the allow-list is ever repointed, this case fails here and says so,
    // rather than the fixture quietly describing an application the hook
    // filters out and every case above going green on an empty worker list.
    expect(TRAINER_WORKSPACE).toBe('bioimage-io');
    expect(TRAINER_APP_ID).toBe('model-finetune');
  });
});
