/**
 * What this file covers: a file that cannot be loaded, or is empty, is not passed over in silence.
 *
 * SIDE EFFECTS: none. The storage's refusals are made up in the browser, and nothing is submitted.
 */
import { test, expect, Page } from '@playwright/test';
import JSZip from 'jszip';
import { LIVE, signIn } from './live';

const MODEL = 'affable-shark';

// A service worker would answer some requests before the test sees them.
test.use({ serviceWorkers: 'block' });

/** The storage refuses these files of the model until `works` is called. */
async function refuse(page: Page, files: RegExp, status: number) {
  let refusing = true;
  let refused = 0;
  await page.route((url) => url.pathname.includes(`/artifacts/${MODEL}/files/`) && files.test(url.pathname), (route) => {
    if (!refusing) return route.continue();
    refused += 1;
    return route.fulfill({ status, headers: { 'access-control-allow-origin': '*' }, body: '<Error>no</Error>' });
  });
  return { works: () => { refusing = false; }, count: () => refused };
}

test('View Source says when the file cannot be loaded, and another try shows it', async ({ page }) => {
  test.setTimeout(120000);
  const storage = await refuse(page, /\.yaml$/, 503);
  await page.goto(`${LIVE}/#/artifacts/${MODEL}`, { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'View Source' }).click({ timeout: 60000 });
  const box = page.getByRole('dialog');
  await expect(box.getByRole('alert')).toContainText('The source could not be loaded', { timeout: 15000 });
  await expect(box.getByRole('alert')).toContainText('error 503');
  expect(storage.count()).toBeGreaterThan(0);

  storage.works();
  await box.getByRole('button', { name: 'Try again' }).click();
  await expect(box.locator('.view-lines')).toContainText('name', { timeout: 40000 });
});

test('the model page says when its documentation cannot be loaded, and does not scroll to it', async ({ page }) => {
  test.setTimeout(120000);
  const storage = await refuse(page, /\.md$/i, 503);
  await page.goto(`${LIVE}/#/artifacts/${MODEL}`, { waitUntil: 'domcontentloaded' });
  const notice = page.getByRole('alert').filter({ hasText: 'The documentation could not be loaded' });
  await expect(notice).toContainText('error 503', { timeout: 60000 });
  expect(await page.evaluate(() => window.scrollY)).toBe(0);

  storage.works();
  await notice.getByRole('button', { name: 'Try again' }).click();
  await expect(page.locator('.markdown-body').first()).toBeVisible({ timeout: 20000 });
  await expect(notice).toHaveCount(0);
});

test('on a published page a missing file is called missing, not still to come', async ({ page }) => {
  test.setTimeout(120000);
  await refuse(page, /\.(md|yaml)$/i, 404);
  await page.goto(`${LIVE}/#/artifacts/${MODEL}`, { waitUntil: 'domcontentloaded' });
  const notice = page.getByRole('alert').filter({ hasText: 'The documentation could not be loaded' });
  await expect(notice).toContainText('The file is missing.', { timeout: 60000 });
  await page.getByRole('button', { name: 'View Source' }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('The file is missing.');
});

test('a late answer about the source does not open over another model', async ({ page }) => {
  test.setTimeout(120000);
  let answer = () => {};
  const held = new Promise<void>((resolve) => { answer = resolve; });
  await page.route((url) => url.pathname.includes(`/artifacts/${MODEL}/files/`) && url.pathname.endsWith('.yaml'), async (route) => {
    await held;
    await route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: 'no' });
  });
  await page.goto(`${LIVE}/#/artifacts/${MODEL}`, { waitUntil: 'domcontentloaded' });
  const asked = page.waitForRequest((request) => request.url().includes(`/artifacts/${MODEL}/files/bioimageio.yaml`), { timeout: 90000 });
  await page.getByRole('button', { name: 'View Source' }).click({ timeout: 60000 });
  await asked;
  await page.evaluate(() => { window.location.hash = '/artifacts/frank-frog'; });
  await expect(page.getByText('frank-frog').first()).toBeVisible({ timeout: 40000 });
  const answered = page.waitForResponse((response) => response.url().includes(`/artifacts/${MODEL}/files/bioimageio.yaml`));
  answer();
  await answered;
  await page.waitForTimeout(1500);
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

const YAML = 'name: an empty file beside it\ntype: model\n';

for (const from of ['single files', 'a ZIP'] as const) {
  test(`an empty file from ${from} opens on the upload page`, async ({ page }) => {
    test.setTimeout(120000);
    await signIn(page);
    await page.goto(`${LIVE}/#/upload`, { waitUntil: 'domcontentloaded' });
    const input = page.locator('input[type="file"]:not([webkitdirectory])').first();
    const files = [['rdf.yaml', YAML], ['notes.txt', ''], ['cover.png', '']];
    if (from === 'a ZIP') {
      const zip = new JSZip();
      files.forEach(([name, text]) => zip.file(name, text));
      await input.setInputFiles({ name: 'package.zip', mimeType: 'application/zip', buffer: await zip.generateAsync({ type: 'nodebuffer' }) });
    } else {
      await input.setInputFiles(files.map(([name, text]) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(text) })));
    }

    const waiting = page.getByText(/^(Loading|Error loading) (notes\.txt|cover\.png)/);
    await page.getByText('notes.txt', { exact: true }).click({ timeout: 30000 });
    // An editor without a word in it, where the text of the manifest was before.
    await expect(page.locator('.monaco-editor .view-lines')).toHaveText('', { timeout: 40000 });
    await expect(waiting).toHaveCount(0);

    // Typed into and emptied again, it is still there after a look at another file.
    await page.locator('.monaco-editor').first().click();
    await page.keyboard.type('x');
    await page.keyboard.press('Backspace');
    await page.getByText('cover.png', { exact: true }).click();
    await expect(page.getByText('There is no image in this file.')).toBeVisible({ timeout: 10000 });
    await expect(waiting).toHaveCount(0);
    await page.getByText('notes.txt', { exact: true }).click();
    await expect(page.locator('.monaco-editor .view-lines')).toHaveText('', { timeout: 20000 });
    await expect(waiting).toHaveCount(0);
  });
}
