/**
 * What this file covers: who is logged in after a logout, or after Switch account. The login page of Hypha
 * keeps its account, and the next login must not take it without a question.
 *
 * The login service is the real one of the server the tests run against. Its page is made up: it has a
 * login of its own that stays, like the real page, and acts on the same words in its address.
 *
 * SIDE EFFECTS: none. Needs a dev server and two accounts, HYPHA_TOKEN and HYPHA_TOKEN_OTHER.
 */
import { test, expect, BrowserContext, Page } from '@playwright/test';
import { BASE_URL } from './baseUrl';
import { hyphaToken } from './hyphaToken';
import { HYPHA_URL } from './hyphaUrl';

const OTHER_TOKEN = process.env.HYPHA_TOKEN_OTHER || '';
test.skip(!OTHER_TOKEN, 'HYPHA_TOKEN_OTHER is not set, and this spec needs a second account');
test.use({ serviceWorkers: 'block', viewport: { width: 1280, height: 800 } });
test.setTimeout(120000);

const emailOf = (token: string): string => {
  const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString());
  const key = Object.keys(claims).find((name) => /email$/.test(name));
  return key ? claims[key] : claims.sub;
};

/** The login page. `known` is the account it is logged in with, kept between visits. */
async function serveLoginPage(context: BrowserContext, accounts: Record<string, string>, known: string, slowly = 0) {
  await context.route('**/public/apps/hypha-login/**', (route) => route.fulfill({
    contentType: 'text/html',
    body: `<!doctype html><body><script>
      const accounts = ${JSON.stringify(accounts)}, asked = new URLSearchParams(location.search);
      if (!localStorage.madeUp) localStorage.madeUp = ${JSON.stringify(known)};
      const report = async (name) => {
        localStorage.madeUp = name;
        await fetch('/public/services/hypha-login/report?key=' + asked.get('key') + '&token=' + accounts[name]);
        document.body.textContent = 'Logged in as ' + name;
      };
      if (asked.get('logout') === 'true') setTimeout(() => { localStorage.madeUp = 'nobody'; location.href = asked.get('redirect'); }, ${slowly});
      else if (accounts[localStorage.madeUp]) report(localStorage.madeUp);
      else Object.keys(accounts).forEach((name) => {
        const button = document.createElement('button');
        button.textContent = name; button.onclick = () => report(name); document.body.append(button);
      });
    </script></body>`,
  }));
}

const menu = (page: Page) => page.locator('#user-dropdown');
const openMenu = (page: Page) => page.getByRole('button', { name: /^User profile menu/ }).click();

/** Opens the site, logged in as the first account the usual way. */
async function start(page: Page, slowly = 0) {
  const accounts = { first: hyphaToken(), second: OTHER_TOKEN };
  await serveLoginPage(page.context(), accounts, 'first', slowly);
  await page.goto(`${BASE_URL}/#/about`);
  await openMenu(page);
  await expect(menu(page).getByText('log out there first')).toHaveCount(0);
  const loginPage = page.context().waitForEvent('page');
  await menu(page).getByRole('button', { name: 'Login' }).click();
  await expect((await loginPage).locator('body')).toHaveText('Logged in as first', { timeout: 30000 });
  await expectAccount(page, accounts.first);
  return accounts;
}

async function expectAccount(page: Page, token: string) {
  await expect(page.getByRole('button', { name: 'User profile menu', exact: true })).toBeVisible({ timeout: 60000 });
  await openMenu(page);
  await expect(menu(page).getByText(emailOf(token), { exact: true })).toBeVisible();
}

test('login after a logout asks which account, and logs in with the one that is chosen', async ({ page }) => {
  const accounts = await start(page);
  await menu(page).getByRole('button', { name: 'Logout' }).click();
  await expect(page.getByRole('button', { name: /not logged in/ })).toBeVisible({ timeout: 30000 });
  expect(page.context().pages(), 'a logout opens no window').toHaveLength(2);

  // Also after the page was loaded again.
  await page.reload();
  await openMenu(page);
  await expect.soft(menu(page)).toContainText('For another GitHub or Google account, log out there first.');
  const loginPage = page.context().waitForEvent('page');
  await menu(page).getByRole('button', { name: 'Login' }).click();
  await (await loginPage).getByRole('button', { name: 'second' }).click({ timeout: 30000 });
  await expectAccount(page, accounts.second);
  expect(await page.evaluate(() => localStorage.getItem('askWhichAccount'))).toBeNull();
});

test('login pressed at once after the logout does not log the old account in again', async ({ page }) => {
  const accounts = await start(page, 3000);
  await menu(page).getByRole('button', { name: 'Logout' }).click();
  await openMenu(page);
  const loginPage = page.context().waitForEvent('page');
  await menu(page).getByRole('button', { name: 'Login' }).click({ timeout: 30000 });
  const choice = (await loginPage).getByRole('button', { name: 'second' });
  await expect(choice).toBeVisible({ timeout: 30000 });
  await expect(page.getByRole('button', { name: /not logged in/ })).toBeVisible();
  await choice.click();
  await expectAccount(page, accounts.second);
});

test('Switch account does both in one press and stays on the page', async ({ page }) => {
  const accounts = await start(page);
  const loginPage = page.context().waitForEvent('page');
  await menu(page).getByRole('button', { name: /^Switch account/ }).click();
  await (await loginPage).getByRole('button', { name: 'second' }).click({ timeout: 30000 });
  await expectAccount(page, accounts.second);
  expect(new URL(page.url()).hash).toBe('#/about');
  expect(await page.evaluate(() => localStorage.getItem('token'))).toBe(accounts.second);
});

test('Switch account with pop-ups blocked says so and logs nobody out', async ({ page }) => {
  const accounts = await start(page);
  await page.evaluate(() => { window.open = () => null; });
  await menu(page).getByRole('button', { name: /^Switch account/ }).click();
  await expect(menu(page).getByRole('alert')).toHaveText('Allow pop-ups for this site to log in with another account.');
  await expect(menu(page).getByText(emailOf(accounts.first), { exact: true })).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem('token'))).toBe(accounts.first);
});

test('what went wrong with a switch is not said any more after the next login', async ({ page }) => {
  const accounts = await start(page);
  await page.evaluate(() => { (window as any).__open = window.open; window.open = () => null; });
  await menu(page).getByRole('button', { name: /^Switch account/ }).click();
  await expect(menu(page).getByRole('alert')).toBeVisible();
  await page.evaluate(() => { window.open = (window as any).__open; });
  await menu(page).getByRole('button', { name: 'Logout' }).click();
  await openMenu(page);
  await expect(menu(page).getByRole('alert')).toHaveCount(0);
  const loginPage = page.context().waitForEvent('page');
  await menu(page).getByRole('button', { name: 'Login' }).click();
  await (await loginPage).getByRole('button', { name: 'second' }).click({ timeout: 30000 });
  await expectAccount(page, accounts.second);
  await expect(menu(page).getByRole('alert')).toHaveCount(0);
});

test('whoever closed the login window can log in again at once', async ({ page }) => {
  const accounts = await start(page);
  const closed = page.context().waitForEvent('page');
  await menu(page).getByRole('button', { name: /^Switch account/ }).click();
  await expect((await closed).getByRole('button', { name: 'second' })).toBeVisible({ timeout: 30000 });
  await (await closed).close();
  await openMenu(page);
  const loginPage = page.context().waitForEvent('page');
  await menu(page).getByRole('button', { name: 'Log in again' }).click();
  await (await loginPage).getByRole('button', { name: 'second' }).click({ timeout: 30000 });
  await expectAccount(page, accounts.second);
});

test('on a phone every entry of the account menu can be reached', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 664 });
  await page.goto(`${BASE_URL}/#/about`);
  await page.waitForFunction(() => !!(window as any).__hyphaStore, null, { timeout: 60000 });
  await page.evaluate(
    (login) => (window as any).__hyphaStore.getState().connect(login), { server_url: HYPHA_URL, token: hyphaToken() },
  );
  await page.getByRole('button', { name: 'Toggle mobile menu' }).click();
  await openMenu(page);
  const box = (await menu(page).boundingBox())!;
  // Below the header, which is 64 px high, and above the end of the window.
  expect(box.y).toBeGreaterThanOrEqual(64);
  expect(box.y + box.height).toBeLessThanOrEqual(664);
  expect(box.x).toBeGreaterThanOrEqual(0);
  await menu(page).getByRole('button', { name: 'Logout' }).click();
  await expect.poll(() => page.evaluate(() => !!(window as any).__hyphaStore.getState().user?.email), { timeout: 30000 }).toBe(false);
});
