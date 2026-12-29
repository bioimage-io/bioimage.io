/**
 * What this file covers: the Run Model part of a model page while nobody answers. It is said in one calm line,
 * and not as an error.
 *
 * SIDE EFFECTS: none. The model and its report are made up in the browser, and nothing is run.
 */
import { test, expect, Page } from '@playwright/test';
import { BASE_URL } from './baseUrl';
import { HYPHA_URL } from './hyphaUrl';

const TOKEN = process.env.HYPHA_TOKEN || '';
test.skip(!TOKEN, 'HYPHA_TOKEN is not set');
test.setTimeout(180000);

const AWAY = 'Running models is temporarily unavailable and will be back soon. Please check again later.';

/** Opens the page of a made-up model and presses Test Run Model. `found` is what the page is told when it looks for the service. */
async function openRunModel(page: Page, found: boolean) {
  await page.route((url) => url.pathname.includes('made-up-model'), (route) => {
    const isReport = route.request().url().includes('test-report');
    return route.fulfill({
      status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify(isReport
        ? { name: 'made up', status: 'passed', score: 7.5, tested_at: 1, details: [], manifest: { score: 7.5 } }
        : { id: 'bioimage-io/made-up-model', alias: 'made-up-model', type: 'model', versions: [{ version: 'v0', created_at: 1 }], config: {}, manifest: { name: 'Made up', type: 'model', description: 'x', version: '0.1.0', covers: [], tags: [] } }),
    });
  });
  // The run makes a connection of its own. It gets none.
  let isRefused = false;
  await page.routeWebSocket(/.*/, (browser) => {
    if (isRefused) void browser.close({ code: 1011, reason: 'made up by a test' });
    else browser.connectToServer();
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${BASE_URL}/`);
  await page.waitForFunction(() => !!(window as any).__hyphaStore, null, { timeout: 60000 });
  await page.evaluate((login) => (window as any).__hyphaStore.getState().connect(login), { server_url: HYPHA_URL, token: TOKEN });
  await page.evaluate((isThere) => {
    const store = (window as any).__hyphaStore;
    const real = store.getState().server;
    const server = Object.create(real);
    (window as any).__looked = 0;
    server.getService = async (id: string, options: any) => {
      if (!/model-runner/.test(id)) return real.getService(id, options);
      (window as any).__looked += 1;
      if (isThere) return {};
      throw new Error(`Service not found: ${id}`);
    };
    store.setState({ server });
    window.location.hash = '/artifacts/made-up-model';
  }, found);
  const start = page.getByRole('button', { name: 'Test Run Model' });
  await expect(start).toBeEnabled({ timeout: 60000 });
  isRefused = true;
  await start.click({ timeout: 60000 });
}

for (const [when, found] of [['before the page asks for it', false], ['after the page has found it', true]] as const) {
  test(`a service that is gone ${when} is no error`, async ({ page }) => {
    await openRunModel(page, found);
    const status = page.getByTestId('runner-status');
    await expect(status).toHaveText(AWAY, { timeout: 60000 });
    const colour = await status.locator('xpath=../../..').getAttribute('class');
    expect(colour).toContain('bg-gray-50');
    expect(colour).not.toMatch(/red|amber/);
    await expect(page.getByRole('button', { name: 'Running unavailable' })).toBeDisabled();
    await expect(page.getByRole('button', { name: 'Reload App' })).toHaveCount(0);
    // It is asked for again without a press.
    const looked = await page.evaluate(() => (window as any).__looked);
    await expect.poll(() => page.evaluate(() => (window as any).__looked), { timeout: 45000 }).toBeGreaterThan(looked);
  });
}
