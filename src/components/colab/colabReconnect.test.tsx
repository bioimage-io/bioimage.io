import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import ColabPage from './ColabPage';
import KeepSession from '../KeepSession';
import LoginButton from '../LoginButton';
import { useHyphaStore } from '../../store/hyphaStore';
import { folderOf, holdFolder, setWaiting, uploadFromFolder } from '../../store/mountedFolder';
import { isSessionHeld } from '../../utils/sessionHold';

/**
 * A broken connection on the dataset page and the annotate page, over the real
 * store. The pages themselves are stand-ins with work in them that is not
 * saved: what is asked here is whether they stay.
 */
const mockConnect = jest.fn();
jest.mock('hypha-rpc', () => ({
  hyphaWebsocketClient: { connectToServer: (...a: unknown[]) => mockConnect(...a) },
}));
jest.mock('./brokerApi', () => ({ ...jest.requireActual('./brokerApi'), syncPendingImages: async () => null }));
// With the page's own login button, the real one: it appears while the user is connected.
jest.mock('../../pages/AnnotatePage', () => {
  const LoginButton = jest.requireActual('../LoginButton').default;
  return { __esModule: true, default: () => <><LoginButton /><input aria-label="drawing" defaultValue="" /></> };
});
jest.mock('./DatasetOverview', () => ({ __esModule: true, default: () => <input aria-label="dataset" defaultValue="" /> }));

const ID = 'bioimage-io/annotation-abc';
const never = () => new Promise<never>(() => {});
const uploads = jest.fn();
let servers = 0;
const connection = () => {
  servers += 1;
  const n = servers;
  const state = { dead: false, drop: () => {} };
  const folderService = { upload_image: (name: string) => { uploads(n, name); return state.dead ? never() : Promise.resolve({ name: 'a.tif', uploaded: true }); } };
  const getService = jest.fn(async (id: string) => (id === 'ws/client:folder' ? folderService : {}));
  const server = {
    config: { user: { id: 'u', email: 'u@x' }, workspace: 'ws' },
    disconnect: async () => {},
    rpc: { _connection: { on_disconnected: (f: (() => void) | null) => { state.drop = f ?? (() => {}); } } },
    getService,
  };
  return { server, state, folderService };
};
type Connection = ReturnType<typeof connection>;
const pass = async (ms: number) => {
  for (let t = 0; t < ms; t += 250) {
    await act(async () => {
      jest.advanceTimersByTime(250);
      for (let i = 0; i < 25; i += 1) await Promise.resolve();
    });
  }
};
const breaks = async (c: Connection) => { c.state.dead = true; await act(async () => { c.state.drop(); }); };
const notice = () => screen.queryByTestId('reconnecting');
const page = (path: string) =>
  render(<MemoryRouter initialEntries={[path]}><Routes><Route path="/colab/*" element={<ColabPage />} /></Routes></MemoryRouter>);

let clock = 2e12;
let first: Connection;
beforeEach(async () => {
  (jest.useFakeTimers as unknown as (kind: string) => void)('modern');
  jest.setSystemTime((clock += 1e6));
  ['error', 'warn', 'log'].forEach((m) => jest.spyOn(console, m as 'log').mockImplementation(() => {}));
  servers = 0;
  localStorage.setItem('token', 't');
  localStorage.setItem('tokenExpiry', new Date(Date.now() + 3600e3).toISOString());
  first = connection();
  mockConnect.mockResolvedValue(first.server);
  await act(async () => { await useHyphaStore.getState().connect({ server_url: 'https://x', token: 't' }); });
});
afterEach(async () => {
  await act(async () => { await useHyphaStore.getState().logout(); });
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe.each([
  ['the dataset page', '/colab/annotation-abc', 'dataset'],
  ['the annotate page', `/colab/annotate?session_id=${ID}&label=cells`, 'drawing'],
])('%s', (_name, path, work) => {
  it('keeps unsaved work and the login through a long break, and says so', async () => {
    page(path);
    fireEvent.change(screen.getByLabelText(work), { target: { value: 'not saved yet' } });
    mockConnect.mockRejectedValue(new Error('unreachable'));
    await breaks(first);
    await pass(20000);
    expect(screen.getByLabelText(work)).toHaveValue('not saved yet');
    expect(localStorage.getItem('token')).toBe('t');
    expect(useHyphaStore.getState().isLoggedIn).toBe(true);
    expect(notice()).toHaveTextContent('Reconnecting...');
    mockConnect.mockResolvedValue(connection().server);
    await pass(8000);
    expect(screen.getByLabelText(work)).toHaveValue('not saved yet');
    expect(useHyphaStore.getState().isConnected).toBe(true);
    expect(notice()).toBeNull();
  });

  it('a logout ends the session at once, also during a break', async () => {
    page(path);
    mockConnect.mockRejectedValue(new Error('unreachable'));
    await breaks(first);
    await pass(3000);
    localStorage.removeItem('token');
    await act(async () => { await useHyphaStore.getState().logout(); });
    expect(useHyphaStore.getState().user).toBeNull();
    expect(isSessionHeld()).toBe(false);
    expect(notice()).toBeNull();
    const tries = mockConnect.mock.calls.length;
    await pass(12000);
    expect(mockConnect.mock.calls.length).toBe(tries);
  });
});

it('a login button that appears during a break leaves the login alone', async () => {
  const { rerender } = render(<MemoryRouter><KeepSession /></MemoryRouter>);
  mockConnect.mockRejectedValue(new Error('unreachable'));
  await breaks(first);
  await pass(2500);
  rerender(<MemoryRouter><KeepSession /><LoginButton /></MemoryRouter>);
  await pass(15000);
  expect(localStorage.getItem('token')).toBe('t');
  expect(useHyphaStore.getState().isLoggedIn).toBe(true);
  mockConnect.mockResolvedValue(connection().server);
  await pass(8000);
  expect(useHyphaStore.getState().isConnected).toBe(true);
});

it('control: a saved login that is refused when the page loads is still deleted', async () => {
  await act(async () => { await useHyphaStore.getState().logout(); });
  mockConnect.mockRejectedValue(new Error('token expired'));
  render(<MemoryRouter><LoginButton /></MemoryRouter>);
  await pass(1000);
  expect(localStorage.getItem('token')).toBeNull();
});

it('after a logout the dataset page is gone', async () => {
  page('/colab/annotation-abc');
  localStorage.removeItem('token');
  await act(async () => { await useHyphaStore.getState().logout(); });
  expect(screen.queryByLabelText('dataset')).toBeNull();
  expect(screen.getByText('Log in to view this dataset')).toBeInTheDocument();
});

describe('a mounted folder', () => {
  const item = { stem: 'a', format: 'png' };
  const mount = () => {
    page('/colab/annotation-abc');
    act(() => {
      holdFolder({ artifactId: ID, name: 'plate', serviceId: 'ws/client:folder', service: first.folderService, images: [item] });
      setWaiting(ID, [item]);
    });
  };

  it('is read over the new connection after a break', async () => {
    mount();
    const second = connection();
    mockConnect.mockResolvedValue(second.server);
    await breaks(first);
    await pass(3000);
    expect(folderOf(ID)).not.toBeNull();
    let image: unknown;
    void uploadFromFolder(ID, item).then((i) => { image = i; });
    await pass(1000);
    expect(uploads).toHaveBeenLastCalledWith(2, 'a.png');
    expect(image).toMatchObject({ stem: 'a', name: 'a.tif' });
  });

  it('finishes an upload that was under way when the connection broke', async () => {
    mount();
    first.state.dead = true;
    let image: unknown;
    void uploadFromFolder(ID, item).then((i) => { image = i; });
    await pass(500);
    expect(uploads).toHaveBeenLastCalledWith(1, 'a.png');
    mockConnect.mockResolvedValue(connection().server);
    await breaks(first);
    await pass(5000);
    expect(uploads).toHaveBeenLastCalledWith(2, 'a.png');
    expect(image).toMatchObject({ stem: 'a' });
  });
});
