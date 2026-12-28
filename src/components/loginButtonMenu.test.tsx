import React from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';

/**
 * What the header's account menu offers, by who is looking at it.
 *
 * Logged out: Login at the top, then the pages anyone may open. BioEngine has
 * no other way in, so it must be there for a visitor. Logged in: the user's own
 * block at the top, Review only for a reviewer, Logout, and never a "My
 * Artifacts" entry, because the header's Artifacts button is the one way in.
 *
 * The store is a plain object re-pointed per case, and the reviewer decision is
 * a mock, so each case says exactly which of the two it is about.
 */

let mockStore: any;
const mockIsReviewer = jest.fn();

jest.mock('../store/hyphaStore', () => {
  const useHyphaStore: any = () => mockStore;
  useHyphaStore.getState = () => mockStore;
  return { useHyphaStore };
});

jest.mock('../utils/roles', () => ({
  getIsReviewer: (...args: unknown[]) => mockIsReviewer(...args),
}));

// eslint-disable-next-line import/first
import LoginButton from './LoginButton';

const baseStore = () => ({
  client: null,
  user: null,
  connect: jest.fn(),
  setUser: jest.fn(),
  server: null,
  artifactManager: null,
  isConnecting: false,
  isConnected: false,
  connectionStatus: 'connected',
  logout: jest.fn(),
  pendingReviewCount: 0,
  refreshPendingReviewCount: jest.fn().mockResolvedValue(undefined),
});

const loggedIn = (email = 'someone@example.org') => ({
  ...baseStore(),
  user: { email, id: 'github|1' },
  server: { config: { user: { email, id: 'github|1' } } },
  artifactManager: { read: jest.fn().mockResolvedValue({ config: {} }) },
  isConnected: true,
});

const renderMenu = (variant: 'menu' | 'button' = 'menu') =>
  render(
    <MemoryRouter initialEntries={['/models']}>
      <LoginButton variant={variant} />
    </MemoryRouter>,
  );

const openMenu = async () => {
  await userEvent.click(screen.getByRole('button', { name: /User profile menu/ }));
  return document.getElementById('user-dropdown') as HTMLElement;
};

const entries = (menu: HTMLElement) =>
  within(menu)
    .getAllByRole(/link|button/ as any)
    .map((el) => el.textContent?.trim())
    .filter(Boolean);

beforeEach(() => {
  localStorage.clear();
  mockIsReviewer.mockReturnValue(false);
});

describe('the account menu, logged out', () => {
  beforeEach(() => {
    mockStore = baseStore();
  });

  it('shows the user icon, not a bare Login button', () => {
    renderMenu();
    expect(screen.getByRole('button', { name: /User profile menu, not logged in/ })).toBeInTheDocument();
  });

  it('puts Login at the top, then the pages anyone may open, and nothing that needs a login', async () => {
    renderMenu();
    const menu = await openMenu();
    expect(entries(menu)).toEqual(['Login', 'My BioEngine Workers', 'Train a model', 'API Documentation']);
  });

  it('keeps the plain Login button for pages that embed it', () => {
    renderMenu('button');
    expect(screen.queryByRole('button', { name: /User profile menu/ })).toBeNull();
    expect(screen.getByRole('button', { name: /Login/ })).toBeInTheDocument();
  });
});

describe('the account menu, logged in', () => {
  it('has no Review for a user who is not a reviewer, and no My Artifacts for anyone', async () => {
    mockStore = loggedIn();
    mockIsReviewer.mockReturnValue(false);
    renderMenu();
    const menu = await openMenu();
    const items = entries(menu);
    expect(items).toEqual(expect.arrayContaining(['My BioEngine Workers', 'Train a model', 'API Documentation', 'Logout']));
    expect(items).not.toContain('Review');
    expect(items).not.toContain('Login');
    expect(items).not.toContain('My Artifacts');
    expect(within(menu).getByText('someone@example.org')).toBeInTheDocument();
  });

  it('shows Review to a reviewer', async () => {
    mockStore = loggedIn();
    mockIsReviewer.mockReturnValue(true);
    renderMenu();
    // The reviewer check is an async read of the collection.
    await waitFor(() => expect(mockIsReviewer).toHaveBeenCalled());
    const menu = await openMenu();
    await waitFor(() => expect(entries(menu)).toContain('Review'));
    expect(entries(menu)).not.toContain('My Artifacts');
  });
});

describe('a login requested by another part of the page', () => {
  it('starts ONE login however many of these are mounted', async () => {
    // The header mounts two (desktop and mobile). Each used to answer the same
    // request, which opened two provider windows for one click.
    const login = jest.fn().mockResolvedValue(null);
    mockStore = { ...baseStore(), client: { login } };
    render(
      <MemoryRouter initialEntries={['/my-artifacts']}>
        <LoginButton variant="menu" />
        <LoginButton variant="menu" />
      </MemoryRouter>,
    );
    const { requestLogin } = await import('../utils/loginRequest');
    requestLogin();
    await waitFor(() => expect(login).toHaveBeenCalled());
    // Give a second listener the chance to act before counting.
    await new Promise((r) => setTimeout(r, 50));
    expect(login).toHaveBeenCalledTimes(1);
  });
});

it('a login that ends with a failure after a later one went through takes nothing away', async () => {
  const ends: Array<{ fail: () => void; succeed: () => void }> = [];
  mockStore = {
    ...baseStore(),
    client: { login: ({ login_callback }: any) => {
      login_callback({ login_url: 'https://example.org/login?key=1' });
      return new Promise((resolve, reject) => { ends.push({ fail: () => reject(new Error('Login timeout')), succeed: () => resolve('a-token') }); });
    } },
  };
  const open = jest.spyOn(window, 'open').mockReturnValue(null);
  renderMenu();
  await userEvent.click(within(await openMenu()).getByRole('button', { name: 'Login' }));
  await userEvent.click(within(await openMenu()).getByRole('button', { name: 'Log in again' }));
  expect(ends).toHaveLength(2);
  ends[1].succeed();
  await waitFor(() => expect(localStorage.getItem('token')).toBe('a-token'));
  ends[0].fail();
  await new Promise((done) => { setTimeout(done, 50); });
  expect(localStorage.getItem('token')).toBe('a-token');
  open.mockRestore();
});

it('says nothing of a switch that failed once somebody is logged in, whichever button they used', async () => {
  mockStore = { ...loggedIn('first@example.org'), client: { login: () => Promise.reject(new Error('Login timeout')) } };
  jest.spyOn(console, 'error').mockImplementation(() => {});
  const open = jest.spyOn(window, 'open').mockReturnValue({ location: {}, close: () => {} } as any);
  const both = () => <MemoryRouter initialEntries={['/models']}><LoginButton variant="menu" /><LoginButton /></MemoryRouter>;
  const page = render(both());
  await userEvent.click(screen.getAllByRole('button', { name: /User profile menu/ })[0]);
  const { client } = mockStore;
  const switchEntry = within(document.getElementById('user-dropdown') as HTMLElement).getByRole('button', { name: /^Switch account/ });
  mockStore.logout = jest.fn(async () => { mockStore = { ...baseStore(), client }; page.rerender(both()); });
  await userEvent.click(switchEntry);
  expect(await screen.findByRole('alert')).toHaveTextContent('You are logged out.');

  // The login of the other button.
  mockStore = loggedIn('second@example.org');
  page.rerender(both());
  if (!document.getElementById('user-dropdown')) await openMenu();
  expect(within(document.getElementById('user-dropdown') as HTMLElement).getByText('second@example.org')).toBeInTheDocument();
  expect(screen.queryByRole('alert')).toBeNull();
  open.mockRestore();
});
