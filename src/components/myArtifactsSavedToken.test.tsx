import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

/**
 * /my-artifacts with a saved login, against the REAL store and the REAL header
 * LoginButton. Only the websocket client is mocked.
 *
 * The page waits ("Logging in...") while a saved login reconnects, so a
 * returning user is not asked to log in for the second that takes. What it
 * must not do is keep waiting once that reconnect has FAILED: a saved token the
 * server rejects, or a server that is down, has to end on the login dialog.
 *
 * MEASURED DEFECT this file exists for. The page decided "still logging in" by
 * reading the token from localStorage during render. A failed connect clears
 * `isConnecting` in the store first, and the token was only removed after that,
 * outside the store, so nothing re-rendered the page and it said "Logging
 * in..." for good, with no way to log in.
 */

const mockConnectToServer = jest.fn();

jest.mock('hypha-rpc', () => ({
  hyphaWebsocketClient: {
    connectToServer: (...args: unknown[]) => mockConnectToServer(...args),
    login: jest.fn(),
  },
}));

// eslint-disable-next-line import/first
import { useHyphaStore } from '../store/hyphaStore';
// eslint-disable-next-line import/first
import LoginButton from './LoginButton';
// eslint-disable-next-line import/first
import MyArtifacts from './MyArtifacts';

const pristine = useHyphaStore.getState();

/**
 * A page load with a saved login: the token is in storage, and the store,
 * which is created once per page load, starts out waiting for it. The store
 * reads that at creation, which this file cannot repeat per case, so the case
 * sets the same state explicitly. `the store starts waiting` below checks the
 * creation-time read itself.
 */
const loadWithSavedToken = () => {
  localStorage.setItem('token', 'a-token-the-server-will-not-accept');
  localStorage.setItem('tokenExpiry', new Date(Date.now() + 60 * 60 * 1000).toISOString());
  useHyphaStore.setState({ autoLoginPending: true } as any);
};

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/my-artifacts']}>
      <LoginButton variant="menu" />
      <MyArtifacts />
    </MemoryRouter>,
  );

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  useHyphaStore.setState({ ...pristine, autoLoginPending: false } as any, true);
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  jest.restoreAllMocks();
});

it('ends on the login dialog when the saved token is rejected', async () => {
  loadWithSavedToken();
  mockConnectToServer.mockRejectedValue(new Error('Signature verification failed'));
  renderPage();

  await waitFor(() => expect(mockConnectToServer).toHaveBeenCalled());
  expect(await screen.findByText('Log in to see your artifacts', {}, { timeout: 3000 })).toBeInTheDocument();
  expect(screen.queryByText('Logging in...')).toBeNull();
  expect(localStorage.getItem('token')).toBeNull();
});

it('waits, without the dialog, while the saved token is still reconnecting', async () => {
  loadWithSavedToken();
  mockConnectToServer.mockReturnValue(new Promise(() => {})); // never settles
  renderPage();

  await waitFor(() => expect(mockConnectToServer).toHaveBeenCalled());
  expect(screen.getByText('Logging in...')).toBeInTheDocument();
  expect(screen.queryByText('Log in to see your artifacts')).toBeNull();
});

it('asks a visitor with no saved login straight away', async () => {
  renderPage();
  expect(await screen.findByText('Log in to see your artifacts')).toBeInTheDocument();
  expect(mockConnectToServer).not.toHaveBeenCalled();
});

describe('the store starts waiting', () => {
  const freshStore = () => {
    let store: any;
    jest.isolateModules(() => {
      store = require('../store/hyphaStore').useHyphaStore;
    });
    return store.getState();
  };

  it('for a saved login that has not expired', () => {
    localStorage.setItem('token', 't');
    localStorage.setItem('tokenExpiry', new Date(Date.now() + 60_000).toISOString());
    expect(freshStore().autoLoginPending).toBe(true);
  });

  it('for nothing, when there is no saved login or it has expired', () => {
    expect(freshStore().autoLoginPending).toBe(false);
    localStorage.setItem('token', 't');
    localStorage.setItem('tokenExpiry', new Date(Date.now() - 60_000).toISOString());
    expect(freshStore().autoLoginPending).toBe(false);
  });
});
