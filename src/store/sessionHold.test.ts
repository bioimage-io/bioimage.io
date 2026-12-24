/** Somebody uploading must not be signed out by a dropped connection. An idle tab still is. */
import { useHyphaStore } from './hyphaStore';
import { holdSession, isSessionHeld } from '../utils/sessionHold';

const mockConnect = jest.fn();
jest.mock('hypha-rpc', () => ({
  hyphaWebsocketClient: { connectToServer: (...args: unknown[]) => mockConnect(...args) },
}));

const signIn = () => {
  localStorage.setItem('token', 't');
  localStorage.setItem('tokenExpiry', new Date(Date.now() + 3600e3).toISOString());
  useHyphaStore.setState({ isLoggedIn: true, isConnected: false, isConnecting: false, server: null, user: { id: 'me' } as any });
};

/** Lets the waits between attempts pass without waiting for them. */
const run = async (ms: number) => {
  for (let t = 0; t < ms; t += 500) {
    jest.advanceTimersByTime(500);
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  }
};

let clock = 1e12;
beforeEach(() => {
  // The installed types describe a newer jest than the one that runs.
  (jest.useFakeTimers as unknown as (kind: string) => void)('modern');
  // Past the cooldown left by the test before.
  jest.setSystemTime((clock += 1e6));
  ['error', 'warn', 'log'].forEach((m) => jest.spyOn(console, m as 'log').mockImplementation(() => {}));
  mockConnect.mockReset();
  signIn();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('keeps trying and stays signed in while an upload holds the session', async () => {
  const release = holdSession();
  mockConnect.mockRejectedValue(new Error('unreachable'));
  const attempt = useHyphaStore.getState().attemptReconnect();
  await run(60000);
  expect(mockConnect.mock.calls.length).toBeGreaterThan(5);
  expect(useHyphaStore.getState().isLoggedIn).toBe(true);
  expect(localStorage.getItem('token')).toBe('t');

  const manager = { put_file: jest.fn() };
  mockConnect.mockResolvedValue({ getService: async () => manager, config: { user: { id: 'me' } } });
  await run(10000);
  await expect(attempt).resolves.toBe(true);
  expect(useHyphaStore.getState().artifactManager).toBe(manager);
  release();
  expect(isSessionHeld()).toBe(false);
});

it('signs out after two attempts when nothing holds the session, as before', async () => {
  mockConnect.mockRejectedValue(new Error('unreachable'));
  const attempt = useHyphaStore.getState().attemptReconnect();
  await run(10000);
  await expect(attempt).resolves.toBe(false);
  expect(mockConnect).toHaveBeenCalledTimes(2);
  expect(useHyphaStore.getState().isLoggedIn).toBe(false);
});

it('releases only once however often it is asked', () => {
  const a = holdSession();
  const b = holdSession();
  a();
  a();
  expect(isSessionHeld()).toBe(true);
  b();
  expect(isSessionHeld()).toBe(false);
});

it.each([['a visitor without a login', false], ['somebody whose login has run out', true]])(
  'repairs a dropped connection after a login, also when %s lost it before',
  async (_, wasSignedIn) => {
    const server = { getService: async () => ({}), config: { user: { id: 'me' } }, disconnect: async () => {} };
    localStorage.clear();
    useHyphaStore.setState({ isLoggedIn: wasSignedIn, server: wasSignedIn ? server : null } as any);
    await expect(useHyphaStore.getState().attemptReconnect()).resolves.toBe(false);
    await run(60000);

    signIn();
    mockConnect.mockResolvedValue(server);
    const login = useHyphaStore.getState().connect({ server_url: 'https://x', token: 't' });
    await run(1000);
    await login;
    await run(60000);
    mockConnect.mockClear();

    useHyphaStore.setState({ isConnected: false, server: null });
    // Two callers at once share one attempt.
    const { attemptReconnect } = useHyphaStore.getState();
    const both = Promise.all([attemptReconnect(), attemptReconnect()]);
    await run(5000);
    await expect(both).resolves.toEqual([true, true]);
    expect(mockConnect).toHaveBeenCalledTimes(1);
  },
);

it('an attempt from before a logout does not make the next login connect twice', async () => {
  const release = holdSession();
  const server = { getService: async () => ({}), config: { user: { id: 'me' } }, disconnect: async () => {} };
  mockConnect.mockRejectedValue(new Error('unreachable'));
  const old = useHyphaStore.getState().attemptReconnect();
  await run(500); // It has failed once and waits for its next try.
  await useHyphaStore.getState().logout();

  signIn();
  mockConnect.mockReset();
  let answer: (value: unknown) => void = () => {};
  mockConnect.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
  const first = useHyphaStore.getState().attemptReconnect();
  await run(20000);
  await expect(old).resolves.toBe(false);
  const second = useHyphaStore.getState().attemptReconnect();
  await run(20000);
  expect(mockConnect).toHaveBeenCalledTimes(1);
  answer(server);
  await run(1000);
  await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
  release();
});
