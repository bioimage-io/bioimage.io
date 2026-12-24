import { test, expect, BrowserContext, Page } from '@playwright/test';
import { BASE_URL } from './baseUrl';
import { hyphaToken } from './hyphaToken';

/**
 * One lost file of the image viewer does not lock the model runner for good.
 *
 * LIVE, but it writes nothing and runs no inference: a real model page, the real model-runner
 * service and the real viewer from ij.imjoy.io. The first request for the viewer's program is
 * dropped on purpose in the first two, which is what a network that changes for a moment does.
 *
 * Requires HYPHA_TOKEN, or BIOENGINE_ENV_FILE naming a file that holds one, and a dev server.
 */
test.use({
  baseURL: BASE_URL,
  viewport: { width: 1280, height: 900 },
  // The viewer's own service worker would carry its requests past `route`.
  serviceWorkers: 'block',
});

const sample = (page: Page) => page.getByRole('button', { name: 'Load Sample Image' });
const again = (page: Page) => page.getByRole('button', { name: 'Load the viewer again' });
const resume = (page: Page) => page.getByRole('button', { name: 'Resume run' });

interface Setup {
  /** Drop the viewer's program until told otherwise. */
  losing: boolean;
  /** A run the page remembers and the runner does not know, so resuming it fails. */
  oldRun?: boolean;
}

async function openRunner(page: Page, context: BrowserContext, { losing, oldRun = false }: Setup) {
  const token = hyphaToken();
  await page.addInitScript(({ value, expiry, remembered }) => {
    localStorage.setItem('token', value);
    localStorage.setItem('tokenExpiry', new Date(expiry).toISOString());
    if (remembered) {
      localStorage.setItem('bioimageio:runid:infer:affable-shark', JSON.stringify({ runId: 'no-such-run', expiry }));
    }
  }, { value: token, expiry: Date.now() + 3 * 3600 * 1000, remembered: oldRun });

  // The hidden copy that warms the cache asks for the same file, so every request is dropped.
  const network = { losing, dropped: 0 };
  await context.route(/ij\.imjoy\.io\/.*\.jar\.js/, async (route) => {
    if (!network.losing) return route.continue();
    network.dropped += 1;
    return route.abort('connectionreset');
  });

  // The page looks for the model runner once, when it opens. If that fails, only a reload looks again.
  const run = page.getByRole('button', { name: 'Test Run Model' });
  await page.goto('/#/artifacts/affable-shark');
  for (let attempt = 0; attempt < 3 && !(await run.isEnabled().catch(() => false)); attempt += 1) {
    if (attempt) await page.reload();
    await expect(run).toBeEnabled({ timeout: 25000 }).catch(() => {});
  }
  await run.click({ timeout: 5000 });
  return network;
}

/** The viewer is there, once, and tied to the page. */
async function expectWorkingViewer(page: Page) {
  await expect(sample(page)).toBeEnabled({ timeout: 90000 });
  await expect(again(page)).toHaveCount(0);
  await expect(page.locator('iframe[src*="ij.imjoy.io"]:not([data-testid="imagej-prefetch"])')).toHaveCount(1);
  await sample(page).click();
  await expect(page.getByText(/input loaded successfully/i)).toBeVisible({ timeout: 90000 });
}

test('the viewer can be loaded again after one of its files was lost', async ({ page, context }) => {
  test.setTimeout(300000);
  const network = await openRunner(page, context, { losing: true });

  await expect(page.getByTestId('runner-status')).toContainText('Loading the image viewer', { timeout: 60000 });
  await expect(again(page)).toHaveCount(0);
  await expect(again(page)).toBeVisible({ timeout: 60000 });
  expect(network.dropped, 'requests dropped, or this shows nothing').toBeGreaterThan(0);
  await expect(sample(page)).toBeDisabled();

  network.losing = false;
  await again(page).click();
  await expectWorkingViewer(page);
});

test('another message in the panel does not hide the wait or the way out of it', async ({ page, context }) => {
  test.setTimeout(300000);
  const network = await openRunner(page, context, { losing: true, oldRun: true });

  const status = page.getByTestId('runner-status');
  await expect(status).toContainText('The model is ready', { timeout: 60000 });
  await resume(page).click();
  await expect(status).toContainText('Could not reconnect', { timeout: 30000 });
  await expect(status).toContainText('Loading the image viewer');
  await expect(again(page)).toBeVisible({ timeout: 60000 });
  expect(network.dropped).toBeGreaterThan(0);

  network.losing = false;
  await again(page).click();
  await expectWorkingViewer(page);
});

test('Reload App brings a viewer that works', async ({ page, context }) => {
  test.setTimeout(300000);
  await openRunner(page, context, { losing: false, oldRun: true });
  await expect(sample(page)).toBeEnabled({ timeout: 90000 });

  await resume(page).click();
  await page.getByRole('button', { name: 'Reload App' }).click({ timeout: 30000 });

  await expect(sample(page)).toBeDisabled();
  await expectWorkingViewer(page);
});
