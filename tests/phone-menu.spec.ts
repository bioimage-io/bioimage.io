/**
 * What this file covers: on a phone the menu of the header goes away once a page was chosen in it, also in the
 * account menu at its end, and also when that page is open already.
 *
 * Read-only, no token: the login is made up. Needs a dev server.
 */
import { test, expect } from '@playwright/test';
import { BASE_URL } from './baseUrl';

test.use({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });

for (const inAccountMenu of [true, false]) {
  test(`a page chosen in the ${inAccountMenu ? 'account menu' : 'menu'} is not covered by the menu`, async ({ page }) => {
    await page.goto(`${BASE_URL}/#/models`);
    const account = page.getByRole('button', { name: /^User profile menu/ });
    const [name, route] = inAccountMenu ? ['API Documentation', /#\/api(\?|$)/] : ['About', /#\/about$/];
    // The second time from the page itself.
    for (let press = 0; press < 2; press += 1) {
      await page.getByRole('button', { name: 'Toggle mobile menu' }).click();
      await expect(account).toBeVisible();
      if (inAccountMenu) await account.click();
      await expect(account, 'the account menu opens inside of the menu').toBeVisible();
      await page.getByRole('navigation').getByRole('link', { name, exact: true }).click();
      await expect(page).toHaveURL(route as RegExp);
      await expect(account).toBeHidden();
    }
  });
}

for (const way of ['Logout', 'the logo']) {
  test(`${way} leads to another page, and the menu does not cover it`, async ({ page }) => {
    await page.goto(`${BASE_URL}/#/about`);
    await page.waitForFunction(() => !!(window as any).__hyphaStore, null, { timeout: 60000 });
    const user = { id: 'made-up', email: 'nobody@example.org', roles: [] };
    await page.evaluate((who) => (window as any).__hyphaStore.setState({
      user: who, isLoggedIn: true, isConnected: true, connectionStatus: 'connected', server: { config: { user: who }, disconnect: async () => {} },
    }), user);
    await page.getByRole('button', { name: 'Toggle mobile menu' }).click();
    const account = page.getByRole('button', { name: /^User profile menu/ });
    if (way === 'Logout') {
      await account.click();
      await page.locator('#user-dropdown').getByRole('button', { name: 'Logout' }).click();
    } else {
      await page.getByRole('navigation').getByRole('link', { name: /BioImage\.IO/ }).first().click();
    }
    await expect(page).toHaveURL(/#\/models/);
    await expect(account).toBeHidden();
  });
}
