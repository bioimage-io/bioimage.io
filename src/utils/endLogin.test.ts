import { accountWasChosen, asksWhichAccount, endLogin, loginPageThatAsks } from './endLogin';

beforeEach(() => localStorage.clear());

it('a logout forgets the login, and the next one asks which account until it has gone through', async () => {
  ['token', 'tokenExpiry', 'user'].forEach((name) => localStorage.setItem(name, 'x'));
  expect(asksWhichAccount()).toBe(false);
  const logout = jest.fn(async () => { expect(localStorage.getItem('token')).toBeNull(); });
  await endLogin(logout);
  expect(logout).toHaveBeenCalledTimes(1);
  expect(asksWhichAccount()).toBe(true);
  accountWasChosen();
  expect(asksWhichAccount()).toBe(false);
});

it('the login page logs out first and comes back with the key of the login that waits', () => {
  const login = 'https://example.org/public/apps/hypha-login/?key=a%2Bb&workspace=w';
  const url = new URL(loginPageThatAsks(login));
  expect(url.origin + url.pathname).toBe('https://example.org/public/apps/hypha-login/');
  expect(url.searchParams.get('logout')).toBe('true');
  expect(url.searchParams.get('redirect')).toBe(login);
  expect(url.searchParams.has('key')).toBe(false);
});
