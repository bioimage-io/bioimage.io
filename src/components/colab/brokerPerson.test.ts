/**
 * A call that breaks with its connection is made again over the next one. That
 * may only happen for the person who started it. Over the real store and the
 * real calls; the server is a stand-in.
 */
import { useHyphaStore } from '../../store/hyphaStore';
import {
  classifyBrokerError, deleteDatasetRecord, deleteLabel, deleteSplit, getDatasetIndex, removeUser, requestAccess,
  resetBrokerServiceCache, setRole, withRetry,
} from './brokerApi';

const mockConnect = jest.fn();
jest.mock('hypha-rpc', () => ({ hyphaWebsocketClient: { connectToServer: (...a: unknown[]) => mockConnect(...a) } }));

/** Every call that reached the service, and as whom. */
let done: string[] = [];
/** The calls of the first person do not get an answer until this is called. Then their connection is gone. */
let breakConnection = () => {};
let hangs: Promise<void> | null = null;

const connectionOf = ({ token }: { token?: string }) => {
  const broker = new Proxy({}, {
    get: (_, name: string) => (name === 'then' ? undefined : async () => {
      if (hangs) {
        await hangs;
        throw new Error('Connection is closed');
      }
      done.push(`${name} as ${token ?? 'nobody'}`);
      return 'answer';
    }),
  });
  return {
    config: { user: token ? { id: token.split('.')[0], email: `${token.split('.')[0]}@x` } : { id: 'anonymous' } },
    getService: async () => broker,
    disconnect: async () => {},
  };
};
const store = () => useHyphaStore.getState();
const settle = async () => { for (let i = 0; i < 50; i += 1) await Promise.resolve(); };
const logIn = async (token: string) => {
  localStorage.setItem('token', token);
  localStorage.setItem('tokenExpiry', new Date(Date.now() + 3600e3).toISOString());
  await store().connect({ server_url: 'https://x', token });
};
const logOut = async () => {
  localStorage.clear();
  await store().logout();
};
/** Until now the calls hang. From now on the service answers. */
const lose = async () => {
  hangs = null;
  breakConnection();
  await settle();
};

let clock = 4e12;
beforeEach(async () => {
  // Past the pause that follows the reconnect of the test before.
  jest.spyOn(Date, 'now').mockImplementation(() => clock);
  clock += 1e6;
  ['log', 'warn', 'error', 'info'].forEach((m) => jest.spyOn(console, m as 'log').mockImplementation(() => {}));
  mockConnect.mockImplementation(async (config: any) => connectionOf(config));
  await logOut();
  resetBrokerServiceCache();
  done = [];
  hangs = new Promise((r) => { breakConnection = r; });
});
afterEach(() => { jest.restoreAllMocks(); });

// First in this file: afterwards somebody has been logged in.
it('is done for a visitor who logs in for the first time', async () => {
  await store().connect({ server_url: 'https://x' });
  const call = getDatasetIndex(store().server, 'd');
  await settle();
  await logIn('bob');
  await lose();
  await expect(call).resolves.toBe('answer');
  expect(done).toEqual(['get_dataset_index as bob']);
});

const actions: Array<[string, () => Promise<unknown>]> = [
  ['set_role', () => setRole(store().server, 'd', { email: 'c@x' }, 'manager')],
  ['remove_user', () => removeUser(store().server, 'd', { email: 'c@x' })],
  ['delete_label', () => deleteLabel(store().server, 'd', 'cells')],
  ['delete_split', () => deleteSplit(store().server, 'd', 'cells', 'default')],
  ['delete_dataset_record', () => deleteDatasetRecord(store().server, 'd')],
];

describe.each(actions)('%s, under way when the connection breaks', (name, act) => {
  it('is not done as another person, and says so', async () => {
    await logIn('ann');
    const call = act().catch((e) => e);
    await settle();
    await logOut();
    await logIn('bob');
    await lose();
    expect(((await call) as Error).message).toBe('This may not have been done, because somebody else logged in meanwhile. Check before you try again.');
    expect(done).toEqual([]);
  });

  it('is done for the same person after a new login', async () => {
    await logIn('ann.1');
    const call = act();
    await settle();
    await logOut();
    await logIn('ann.2');
    await lose();
    await expect(call).resolves.toBe('answer');
    expect(done).toEqual([`${name} as ann.2`]);
  });
});

it('is not done as another person when it was started after the logout of the first', async () => {
  await logIn('ann');
  // Something the page asked while she was there.
  const asked = getDatasetIndex(store().server, 'd').catch(() => {});
  await logOut();
  await store().connect({ server_url: 'https://x' });
  const call = setRole(store().server, 'd', { email: 'c@x' }, 'manager').catch((e) => e);
  await settle();
  await logIn('bob');
  await lose();
  expect((await call).message).toMatch(/^This may not have been done/);
  await asked;
  expect(done.filter((d) => d.startsWith('set_role'))).toEqual([]);
});

it('is not tried again a moment later either, where a call is retried after any error', async () => {
  await logIn('ann');
  const call = withRetry(() => requestAccess(store().server, 'd', 'annotator'), 3, 0).catch((e) => e);
  await settle();
  await logOut();
  await logIn('bob');
  await lose();
  const error = (await call) as Error;
  expect(error.message).toMatch(/^This may not have been done/);
  expect(classifyBrokerError(error)).toBe('unknown');
  expect(done).toEqual([]);
});

it('is not retried as another person who logs in between two tries', async () => {
  await logIn('ann');
  let tries = 0;
  const call = withRetry(async () => {
    tries += 1;
    if (tries > 1) return 'done';
    throw new Error('some hiccup');
  }, 3, 20).catch((e) => e);
  await settle();
  await logOut();
  await logIn('bob');
  expect((await call).message).toMatch(/^This may not have been done/);
  expect(tries).toBe(1);
});

it('is still retried after a logout, while nobody else is there', async () => {
  await logIn('ann');
  let tries = 0;
  const call = withRetry(async () => {
    tries += 1;
    if (tries > 1) return 'done';
    throw new Error('some hiccup');
  }, 3, 20);
  await settle();
  await logOut();
  await expect(call).resolves.toBe('done');
});
