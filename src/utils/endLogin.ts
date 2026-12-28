/** Where somebody was when they pressed Login, to bring them back there. */
export const REDIRECT_PATH_KEY = 'redirectPath';

const ASK_WHICH_ACCOUNT_KEY = 'askWhichAccount';

/** What a press of Logout does, wherever it was asked. */
export async function endLogin(logout: () => Promise<void>): Promise<void> {
  localStorage.removeItem('token');
  localStorage.removeItem('tokenExpiry');
  localStorage.removeItem('user');
  sessionStorage.removeItem(REDIRECT_PATH_KEY);
  localStorage.setItem(ASK_WHICH_ACCOUNT_KEY, 'true');
  await logout();
}

/**
 * True from a logout until the next login has gone through.
 *
 * A logout here leaves the login page of Hypha logged in, and that page takes the account it knows without
 * a question. So the login after a logout has to end that first, see `loginPageThatAsks`.
 */
export const asksWhichAccount = (): boolean => localStorage.getItem(ASK_WHICH_ACCOUNT_KEY) === 'true';

export const accountWasChosen = (): void => localStorage.removeItem(ASK_WHICH_ACCOUNT_KEY);

/**
 * The address of a login page that forgets its account first, and then comes back to log in.
 *
 * The page acts on `logout=true` and goes to `redirect` after it. The key of the login that is waiting is
 * in that second address, or the page would have nowhere to report the token to. This ends the login of
 * every Hypha page in this browser. GitHub and Google themselves stay logged in, so the same account there
 * is taken again.
 */
export function loginPageThatAsks(loginUrl: string): string {
  const page = new URL(loginUrl);
  page.search = '';
  page.searchParams.set('logout', 'true');
  page.searchParams.set('redirect', loginUrl);
  return page.toString();
}
