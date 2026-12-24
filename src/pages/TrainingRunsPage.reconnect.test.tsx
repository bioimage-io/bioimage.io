import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import TrainingRunsPage from './TrainingRunsPage';
import { useHyphaStore } from '../store/hyphaStore';
import { isSessionHeld } from '../utils/sessionHold';

/**
 * A connection that breaks while a package is built, over the real page, the
 * real dialog and the real store. Only the server is a stand-in.
 */
const mockConnect = jest.fn();
jest.mock('hypha-rpc', () => ({
  hyphaWebsocketClient: { connectToServer: (...a: unknown[]) => mockConnect(...a) },
}));
jest.mock('../components/colab/brokerApi', () => ({
  ...jest.requireActual('../components/colab/brokerApi'),
  listSplits: jest.fn(),
}));
jest.mock('../components/training/HeldOutScore', () => ({ __esModule: true, default: () => null }));

const RUN = {
  session_id: '2026-01-01-000000-aaaaaaaa', status: 'COMPLETED', model_type: 'cpsam', label: 'annotation-abc/cells',
  checkpoint_available: true, backend: 'cellpose', created_at: 1, end_time: 2,
};
const READY = { status: 'READY', download_url: 'https://example.invalid/p.zip', size_bytes: 1000, files: [] };
const never = () => new Promise<never>(() => {});

let status: () => Promise<unknown>;
const exportModel = jest.fn();
const asked = jest.fn();
let servers = 0;
/** One connection. A dead one answers nothing any more, as in the real client. */
const connection = () => {
  servers += 1;
  const n = servers;
  const state = { dead: false, drop: () => {} };
  const service = {
    id: 'bioimage-io/worker-1:model-finetune',
    list_training_sessions: () => (state.dead ? never() : Promise.resolve({ [RUN.session_id]: RUN })),
    export_model: (...a: unknown[]) => exportModel(...a),
    get_export_status: ({ export_id }: { export_id: string }) => {
      asked(n, export_id);
      return state.dead ? never() : status();
    },
  };
  const server = {
    config: { user: { id: 'u', email: 'u@x' } },
    disconnect: async () => {},
    rpc: { _connection: { on_disconnected: (f: (() => void) | null) => { state.drop = f ?? (() => {}); } } },
    getService: async (id: string) => (id === 'public/artifact-manager' ? { read: async () => ({ manifest: { name: 'Set' } }) } : service),
  };
  return { server, state };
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
const breaks = async (c: Connection) => {
  c.state.dead = true;
  await act(async () => { c.state.drop(); });
};
const dialog = () => screen.queryByRole('dialog');
const notice = () => screen.queryByTestId('reconnecting');

let clock = 1e12;
let first: Connection;
const openAndExport = async () => {
  render(
    <MemoryRouter initialEntries={['/training/annotation-abc/runs']}>
      <Routes><Route path="/training/:alias/runs" element={<TrainingRunsPage />} /></Routes>
    </MemoryRouter>,
  );
  await pass(1000);
  fireEvent.click(screen.getAllByRole('button', { name: 'Export as model' })[0]);
  await pass(500);
  fireEvent.click(within(dialog()!).getByRole('button', { name: 'Download package' }));
  await pass(3000);
  expect(dialog()).toHaveTextContent('Building the package');
};

beforeEach(async () => {
  (jest.useFakeTimers as unknown as (kind: string) => void)('modern');
  jest.setSystemTime((clock += 1e6));
  ['error', 'warn', 'log'].forEach((m) => jest.spyOn(console, m as 'log').mockImplementation(() => {}));
  Element.prototype.scrollIntoView = jest.fn();
  const { listSplits } = jest.requireMock('../components/colab/brokerApi');
  listSplits.mockResolvedValue([]);
  servers = 0;
  status = async () => ({ status: 'BUILDING', message: 'packing' });
  exportModel.mockResolvedValue({ export_id: 'e1' });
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

it('keeps the list and the dialog, and gets the same export afterwards', async () => {
  await openAndExport();
  const second = connection();
  mockConnect.mockResolvedValue(second.server);
  await breaks(first);
  expect(dialog()).toBeInTheDocument();
  await pass(12000);
  expect(notice()).toBeNull();
  status = async () => READY;
  await pass(4000);
  expect(within(dialog()!).getByTestId('export-download-link')).toHaveAttribute('href', READY.download_url);
  expect(exportModel).toHaveBeenCalledTimes(1);
  expect(asked).toHaveBeenLastCalledWith(2, 'e1');
});

it('outlasts many failed attempts, and the notice stays in view', async () => {
  await openAndExport();
  mockConnect.mockRejectedValue(new Error('unreachable'));
  const before = mockConnect.mock.calls.length;
  await breaks(first);
  await pass(60000);
  expect(mockConnect.mock.calls.length - before).toBeGreaterThan(5);
  expect(dialog()).toHaveTextContent('Building the package');
  expect(screen.getAllByRole('button', { name: 'Export as model' }).length).toBeGreaterThan(0);
  expect(notice()).toHaveTextContent('Reconnecting...');
  // Above the page and the dialog, wherever the page is scrolled to.
  expect(notice()).toHaveClass('fixed');
  expect(localStorage.getItem('token')).toBe('t');

  mockConnect.mockResolvedValue(connection().server);
  status = async () => READY;
  await pass(20000);
  expect(within(dialog()!).getByTestId('export-download-link')).toBeInTheDocument();
  expect(notice()).toBeNull();
});

it('a second break right after the first is met as well', async () => {
  await openAndExport();
  const second = connection();
  mockConnect.mockResolvedValue(second.server);
  await breaks(first);
  await pass(1000);
  expect(useHyphaStore.getState().isConnected).toBe(true);
  mockConnect.mockResolvedValue(connection().server);
  await breaks(second);
  await pass(12000);
  expect(useHyphaStore.getState().isConnected).toBe(true);
  expect(notice()).toBeNull();
});

it('a training service that is away for a moment does not end the export', async () => {
  await openAndExport();
  status = async () => { throw new Error('KeyError: Service not found: bioimage-io/worker-1:model-finetune'); };
  await pass(30000);
  expect(dialog()).toHaveTextContent('Building the package');
  status = async () => READY;
  await pass(12000);
  expect(within(dialog()!).getByTestId('export-download-link')).toBeInTheDocument();
});

it.each([
  ['times out on every question', () => new Promise((_, no) => { setTimeout(() => no(new Error('Method call time out: get_export_status')), 300000); })],
  ['never answers at all', () => new Promise(() => {})],
  ['is not found', () => Promise.reject(new Error('KeyError: Service not found'))],
])('gives up after five minutes when the service %s', async (_how, answer) => {
  await openAndExport();
  status = answer as () => Promise<unknown>;
  await pass(4.5 * 60000);
  expect(dialog()).toHaveTextContent('Building the package');
  await pass(60000);
  expect(dialog()).not.toHaveTextContent('Building the package');
  expect(within(dialog()!).getByRole('button', { name: 'Try again' })).toBeInTheDocument();
});

it('control: an answer that the export failed ends it at once', async () => {
  await openAndExport();
  status = async () => ({ status: 'FAILED', error: 'no checkpoint' });
  await pass(3000);
  expect(dialog()).not.toHaveTextContent('Building the package');
});

it('a logout is not a lost connection: the list and the dialog go', async () => {
  await openAndExport();
  localStorage.removeItem('token');
  await act(async () => { await useHyphaStore.getState().logout(); });
  await pass(500);
  expect(dialog()).toBeNull();
  expect(screen.queryByRole('button', { name: 'Export as model' })).toBeNull();
  expect(notice()).toBeNull();
  expect(screen.getByText(/Sign in to see/)).toBeInTheDocument();
  expect(isSessionHeld()).toBe(false);
});

describe('a logout during a break', () => {
  const signOut = async () => {
    localStorage.removeItem('token');
    localStorage.removeItem('tokenExpiry');
    await act(async () => { await useHyphaStore.getState().logout(); });
  };
  const signedOut = () => {
    const { isLoggedIn, server, user } = useHyphaStore.getState();
    expect({ isLoggedIn, server, user }).toEqual({ isLoggedIn: false, server: null, user: null });
    expect(screen.queryByRole('button', { name: 'Export as model' })).toBeNull();
  };

  it('is not undone by an attempt that was under way, and that connection is closed', async () => {
    await openAndExport();
    let arrive: (server: unknown) => void = () => {};
    mockConnect.mockReturnValue(new Promise((r) => { arrive = r; }));
    await breaks(first);
    await signOut();
    const late = connection();
    const closed = jest.spyOn(late.server, 'disconnect');
    arrive(late.server);
    await pass(1000);
    signedOut();
    expect(closed).toHaveBeenCalled();
  });

  it('ends the attempts, and never touches a login made after it', async () => {
    await openAndExport();
    mockConnect.mockRejectedValue(new Error('unreachable'));
    await breaks(first);
    await pass(21000);
    await signOut();
    const tries = mockConnect.mock.calls.length;
    await pass(250);
    // Signed in again before the loop of the old login has woken up.
    localStorage.setItem('token', 'new');
    localStorage.setItem('tokenExpiry', new Date(Date.now() + 3600e3).toISOString());
    mockConnect.mockResolvedValue(connection().server);
    await act(async () => { await useHyphaStore.getState().connect({ server_url: 'https://x', token: 'new' }); });
    await pass(12000);
    expect(mockConnect.mock.calls.length).toBe(tries + 1);
    expect(localStorage.getItem('token')).toBe('new');
    expect(useHyphaStore.getState().isLoggedIn).toBe(true);
  });
});
