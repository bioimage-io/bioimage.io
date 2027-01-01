/**
 * The page of a model shows nothing of the one that was open before. Every record is made up and
 * served here, nobody is signed in, and nothing on a server is read or written.
 */
import { test, expect, Page } from '@playwright/test';
import { BASE_URL } from './baseUrl';

const record = (alias: string, name: string) => ({
  id: `bioimage-io/${alias}`, alias, type: 'model', workspace: 'bioimage-io', config: {},
  versions: [{ version: 'v0', comment: '', created_at: 1700000000 }], created_at: 1700000000, last_modified: 1700000000,
  manifest: { type: 'model', name, description: 'Made up', tags: [], authors: [], covers: [], format_version: '0.5.4' },
});
const SUMMARY = { tests: { 'made-up-tool': { '1.0.0': { status: 'passed' } } } };
const heading = (page: Page, name: string) => page.getByRole('heading', { name: new RegExp(name) });
const goTo = (page: Page, alias: string) => page.evaluate(to => { window.location.hash = `#/artifacts/${to}`; }, alias);

/** Two models. Only the first has results. The second answers when `release` is called. */
async function serve(page: Page) {
  let release = () => {};
  const isReleased = new Promise<void>(resolve => { release = resolve; });
  await page.route(url => url.pathname.startsWith('/bioimage-io/artifacts/') || url.host === 'bioimage-io.github.io', async route => {
    const path = new URL(route.request().url()).pathname;
    const headers = { 'access-control-allow-origin': '*' };
    if (path.endsWith('/first-fish/v0/summary.json')) return route.fulfill({ headers, json: SUMMARY });
    if (path.endsWith('/artifacts/first-fish')) return route.fulfill({ headers, json: record('first-fish', 'First fish') });
    if (path.endsWith('/artifacts/second-fish')) {
      await isReleased;
      return route.fulfill({ headers, json: record('second-fish', 'Second fish') });
    }
    return route.fulfill({ status: 404, headers, json: { detail: 'Artifact not found' } });
  });
  await page.goto(`${BASE_URL}/#/artifacts/first-fish`, { waitUntil: 'domcontentloaded' });
  await expect(heading(page, 'First fish')).toBeVisible({ timeout: 60000 });
  await expect(page.getByText('made-up-tool').first()).toBeVisible();
  return release;
}

test('a model without test results does not show the tools of the model before', async ({ page }) => {
  const release = await serve(page);
  release();
  await goTo(page, 'second-fish');
  await expect(heading(page, 'Second fish')).toBeVisible();
  await expect(page.getByText('Partner-tool compatibility is still being generated')).toBeVisible();
  await expect(page.getByText('made-up-tool')).toHaveCount(0);
});

test('a late answer for a model that was left does not replace the one on the page', async ({ page }) => {
  const release = await serve(page);
  await goTo(page, 'second-fish');
  await expect(heading(page, 'First fish')).toHaveCount(0);
  await goTo(page, 'first-fish');
  await expect(heading(page, 'First fish')).toBeVisible();
  release();
  await page.waitForTimeout(800);
  await expect(heading(page, 'First fish')).toBeVisible();
  await expect(heading(page, 'Second fish')).toHaveCount(0);
});
