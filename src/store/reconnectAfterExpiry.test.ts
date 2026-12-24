/** A reconnect that finds no valid login must not switch off every later one. */
import { useHyphaStore } from './hyphaStore';

const mockConnect = jest.fn();
jest.mock('hypha-rpc', () => ({
  hyphaWebsocketClient: { connectToServer: (...args: unknown[]) => mockConnect(...args) },
}));
const server = () => ({ getService: async () => ({}), config: { user: { id: 'me' } }, disconnect: async () => undefined });
const login = async () => {
  localStorage.setItem('token', 't');
  localStorage.setItem('tokenExpiry', new Date(Date.now() + 3600e3).toISOString());
  await useHyphaStore.getState().connect({ server_url: 'https://hypha.aicell.io', token: 't' } as any);
};
const later = (ms: number) => { const n = Date.now() + ms; jest.spyOn(Date, 'now').mockReturnValue(n); };

beforeEach(() => {
  ['error', 'warn', 'log'].forEach((m) => jest.spyOn(console, m as 'log').mockImplementation(() => {}));
  mockConnect.mockImplementation(async () => server());
});
afterEach(() => { jest.restoreAllMocks(); localStorage.clear(); });

it('control: reconnects after a drop when the login was always valid', async () => {
  await login();
  const before = mockConnect.mock.calls.length;
  await expect(useHyphaStore.getState().attemptReconnect()).resolves.toBe(true);
  expect(mockConnect.mock.calls.length).toBe(before + 1);
});

it('reconnects after a drop when an earlier reconnect had found no valid login', async () => {
  later(1e6);
  await login();
  localStorage.clear(); // the login has expired
  await expect(useHyphaStore.getState().attemptReconnect()).resolves.toBe(false);
  await login();
  expect(useHyphaStore.getState().isConnected).toBe(true);
  later(1e6);
  const before = mockConnect.mock.calls.length;
  await expect(useHyphaStore.getState().attemptReconnect()).resolves.toBe(true);
  expect(mockConnect.mock.calls.length).toBe(before + 1);
});
