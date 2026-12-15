import { expect, Page } from '@playwright/test';
import { BASE_URL } from '../baseUrl';

/**
 * Helpers shared by the daily production checks.
 *
 * Everything here is deliberately black box. The production bundle has no test seam, so a
 * check either works through what a visitor can see or it does not belong in this suite.
 */

export const LIVE = BASE_URL;

/** The grid routes, by the name the navigation uses. */
export const GRIDS = {
  models: '#/models',
  datasets: '#/datasets',
  applications: '#/applications',
} as const;

/**
 * Open a hash route and wait until the grid has rendered cards.
 *
 * Waiting on a card ANCHOR rather than on a network-idle state or a fixed delay: the site keeps
 * polling after first paint, so idle never arrives, and a sleep long enough to be reliable is
 * long enough to hide a real slowdown.
 */
export async function openGrid(page: Page, route: string) {
  await page.goto(`${LIVE}/${route}`, { waitUntil: 'domcontentloaded' });
  await expect(cardLinks(page).first()).toBeVisible({ timeout: 60000 });
}

/**
 * The per-card title links.
 *
 * These are the fix for GitHub #167: the card used to be a div with an onClick, which offers
 * the browser nothing to open, so middle click, ctrl or cmd click and "open link in new tab"
 * all did nothing. Asserting the HREF rather than clicking is the point. A click would pass
 * just as well against a handler, which is the bug.
 */
export function cardLinks(page: Page) {
  return page.locator('a[href*="/artifacts/"]');
}

/** The nicknames the current grid page is showing, in render order. */
export async function shownNicknames(page: Page): Promise<string[]> {
  return cardLinks(page).evaluateAll((els) =>
    els
      .map((e) => (e as HTMLAnchorElement).getAttribute('href') || '')
      .map((h) => h.split('/artifacts/')[1] || '')
      .filter(Boolean),
  );
}

/** The search box on a grid page. */
export function searchBox(page: Page) {
  return page.getByPlaceholder(/^Search /);
}

/**
 * Sign in the way the site itself does, by placing a saved login before the first paint.
 *
 * There is no test seam in a production build, so this is not a shortcut around one: it is the
 * app's own resume path, the same one a returning visitor takes, and the token is a real one.
 * Measured against production: a page opened this way renders the signed-in view rather than a
 * prompt.
 *
 * Needed for more than convenience. Test Run Model is DISABLED for an anonymous visitor, so a
 * check of the run flow that does not sign in fails on a disabled control and says nothing
 * about whether running a model works.
 *
 * The token comes from the environment or the file named by BIOENGINE_ENV_FILE, never from a
 * path written into this repository.
 *
 * IT ASSERTS THAT THE SITE ACCEPTED THE TOKEN, and that is not a formality. Writing a token into
 * localStorage always "succeeds"; whether the app authenticated with it is a separate question,
 * and a token of the wrong kind answers no. When this helper asserted nothing, a run with an
 * agent-scoped token failed two specs later on a 30 s timeout at the Validate click, while the
 * page sat there unauthenticated. Read cold, that output accuses the upload page. The upload page
 * was fine.
 *
 * The oracle is the My Artifacts route, chosen by measuring the live site in both states rather
 * than by reading the source. Signed in it renders the artifact list; anonymous it renders
 * "Login Required". The grid header is NOT an oracle, because the account menu and the Artifacts
 * entry are shown to visitors too, and neither is the upload page, which renders identically
 * either way. That last point is exactly why the failure used to surface where it did.
 */
export async function signIn(page: Page) {
  const { hyphaToken } = await import('../hyphaToken');
  const token = hyphaToken();
  await page.addInitScript((t) => {
    localStorage.setItem('token', t);
    localStorage.setItem('tokenExpiry', new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString());
  }, token);
  await assertSignedIn(page);
}

/**
 * Fail here, and name the token, if the site is showing the anonymous view.
 *
 * Waits for EITHER outcome before asserting which one arrived, so a bad token fails in seconds
 * with the message below rather than after a full timeout on an element that is never coming.
 */
export async function assertSignedIn(page: Page) {
  await page.goto(`${LIVE}/#/my-artifacts`, { waitUntil: 'domcontentloaded' });

  const signedIn = page.getByText(/My Artifacts/i).first();
  const anonymous = page.getByText(/Login Required/i).first();
  await expect(
    signedIn.or(anonymous),
    'the My Artifacts page rendered neither the artifact list nor a login prompt, so the site did not finish loading rather than refusing the token',
  ).toBeVisible({ timeout: 60000 });

  // RETRYING, on purpose, and the wait is load-bearing. The app can paint the anonymous view
  // first and re-render once Hypha has authenticated, so `or` above may well have resolved on a
  // transient "Login Required". A one-shot check here would fail a perfectly good token.
  await expect(
    anonymous,
    'the site did not accept the token and is showing the anonymous view. CHECK THE TOKEN, not the page under test. '
      + 'It must be a site login, which an agent-scoped token is not, and a token in the shell '
      + 'environment shadows the one in the file named by BIOENGINE_ENV_FILE, so run the suite with '
      + 'HYPHA_TOKEN unset in the environment and BIOENGINE_ENV_FILE pointing at the file that holds it.',
  ).toHaveCount(0);
  await expect(signedIn, 'the site did not accept the token').toBeVisible();
}

/**
 * Fetch a URL through the BROWSER, so it carries the same origin and service worker a visitor
 * has. A plain node fetch from the test process would bypass both and could pass while the
 * site itself is broken.
 */
export async function statusOf(page: Page, url: string): Promise<number> {
  return page.evaluate(async (u) => {
    try {
      const r = await fetch(u, { method: 'GET' });
      return r.status;
    } catch {
      return 0;
    }
  }, url);
}

/**
 * The size of the WHOLE result set, as the grid itself prints it ("185 items").
 *
 * The page shows twelve cards whatever the total is, so any claim about narrowing or filtering
 * has to be made against this number rather than against what is on screen. Returns 0 when the
 * page prints no total, which callers assert on rather than treating as a pass.
 */
export async function totalItems(page: Page): Promise<number> {
  const body = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
  const match = body.match(/(\d[\d,]*)\s+items?\b/i);
  return match ? Number(match[1].replace(/,/g, '')) : 0;
}
