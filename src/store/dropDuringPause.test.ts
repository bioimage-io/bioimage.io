/** A connection that drops in the pause after a reconnect is repaired too, once the pause is over. */
import { useHyphaStore } from './hyphaStore';

const mockConnect = jest.fn();
jest.mock('hypha-rpc', () => ({
  hyphaWebsocketClient: { connectToServer: (...args: unknown[]) => mockConnect(...args) },
}));

/** The last connection made, to be dropped as the network drops it. */
let drop = () => {};
const server = () => {
  const connection = { on_disconnected: (handler: () => void) => { drop = handler; } };
  return { getService: async () => ({}), config: { user: { id: 'me' } }, disconnect: async () => {}, rpc: { _connection: connection } };
};
const store = () => useHyphaStore.getState();
const run = async (ms: number) => {
  for (let t = 0; t < ms; t += 500) {
    jest.advanceTimersByTime(500);
    for (let i = 0; i < 20; i += 1) await Promise.resolve();
  }
};
const logIn = async () => {
  localStorage.setItem('token', 't');
  localStorage.setItem('tokenExpiry', new Date(Date.now() + 3600e3).toISOString());
  await store().connect({ server_url: 'https://x', token: 't' });
};

let clock = 5e12;
beforeEach(async () => {
  (jest.useFakeTimers as unknown as (kind: string) => void)('modern');
  jest.setSystemTime((clock += 1e6));
  ['error', 'warn', 'log'].forEach((m) => jest.spyOn(console, m as 'log').mockImplementation(() => {}));
  mockConnect.mockImplementation(async () => server());
  localStorage.clear();
  await store().logout();
  // An attempt that finds no login. The pause of 8 s begins.
  await expect(store().attemptReconnect()).resolves.toBe(false);
  await logIn();
  mockConnect.mockClear();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it('makes one new connection, and not before the pause is over', async () => {
  await run(2000);
  drop();
  expect(store().connectionStatus).toBe('reconnecting');
  await run(3000);
  expect(mockConnect).not.toHaveBeenCalled();
  await run(5000);
  expect(mockConnect).toHaveBeenCalledTimes(1);
  expect(store()).toMatchObject({ isConnected: true, connectionStatus: 'connected', isLoggedIn: true });
});

it('leaves a connection alone that was made during the pause', async () => {
  drop();
  await run(1000);
  await store().connect({ server_url: 'https://x', token: 'new' });
  expect(mockConnect).toHaveBeenCalledTimes(1);
  await run(20000);
  expect(mockConnect).toHaveBeenCalledTimes(1);
  expect(store()).toMatchObject({ isConnected: true, connectionStatus: 'connected' });
});

it('does nothing after a logout in the pause', async () => {
  drop();
  await run(1000);
  localStorage.clear();
  await store().logout();
  await run(20000);
  expect(mockConnect).not.toHaveBeenCalled();
  expect(store().connectionStatus).toBe('disconnected');
});

it('answers at once in the pause when there is no login to connect with', async () => {
  localStorage.clear();
  await store().logout();
  await expect(store().attemptReconnect()).resolves.toBe(false);
});
