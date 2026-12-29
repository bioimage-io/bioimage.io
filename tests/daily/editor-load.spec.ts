/**
 * What this file covers: the text editor comes up although a part of it was lost on the way.
 *
 * Its program is fetched from another server. One lost file used to leave "Loading..." for good, and
 * a reload of the page, the only way out, threw away what had been typed.
 *
 * SIDE EFFECTS: none. Files are chosen on the upload page and never submitted.
 */
import { test, expect, Page } from '@playwright/test';
import { LIVE } from './live';

// The site's service worker carries requests past `page.route`, so breaking one needs it out of the way.
test.use({ serviceWorkers: 'block' });

/** Drop requests for this part of the editor, the first few or all until told otherwise. */
async function losing(page: Page, part: RegExp, times = Infinity) {
  const network = { left: times, dropped: 0 };
  await page.route(part, async (route) => {
    if (network.left <= 0) return route.continue();
    network.left -= 1;
    network.dropped += 1;
    return route.abort('connectionreset');
  });
  return network;
}

/** The upload page with a small yaml in it, and a new name typed into the form. */
async function chooseYaml(page: Page) {
  await page.goto(`${LIVE}/#/upload`, { waitUntil: 'domcontentloaded' });
  const input = page.locator('input[type="file"]:not([webkitdirectory])').first();
  await input.waitFor({ state: 'attached', timeout: 60000 });
  await input.setInputFiles([
    { name: 'rdf.yaml', mimeType: 'text/yaml', buffer: Buffer.from('name: a model\ntype: model\n') },
    { name: 'config.json', mimeType: 'application/json', buffer: Buffer.from('{"a": 1,, "b": }') },
  ]);
  await page.getByLabel(/^Name/).first().fill('a name typed before');
  await page.getByTestId('yaml-mode-button').click();
}

const text = (page: Page) => page.locator('.monaco-editor .view-lines');

/** All that is fetched before the editor shows. The loader only logs the loss of the last two. */
const FILES = [
  ['loader', /\/vs\/loader\.js$/],
  ['program', /\/vs\/editor\/editor\.main\.js$/],
  ['texts', /\/vs\/editor\/editor\.main\.nls\.js$/],
  ['style sheet', /\/vs\/editor\/editor\.main\.css$/],
] as const;

for (const [what, part] of FILES) {
  test(`the editor comes up by itself after its ${what} was lost once`, async ({ page }) => {
    test.setTimeout(120000);
    const network = await losing(page, part, 1);
    await chooseYaml(page);
    await expect(text(page)).toContainText(/a\sname\styped\sbefore/, { timeout: 30000 });
    expect(network.dropped).toBe(1);
    // Its style sheet is there as well, without which it is a heap of text.
    await expect(page.locator('.monaco-editor .overflow-guard').first()).toHaveCSS('position', 'relative');
  });
}

test('when it cannot be loaded the page says so, and another try keeps what was typed', async ({ page }) => {
  test.setTimeout(120000);
  // The file whose loss was not even noticed.
  const network = await losing(page, FILES[2][1]);
  await chooseYaml(page);
  await expect(page.getByText('The text editor could not be loaded')).toBeVisible({ timeout: 30000 });
  network.left = 0;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(text(page)).toContainText(/a\sname\styped\sbefore/, { timeout: 30000 });
});

for (const [what, part] of FILES) {
  test(`another try helps while the request for its ${what} hangs`, async ({ page }) => {
    // The page waits a minute for an answer before it asks what to do.
    test.setTimeout(180000);
    let asked = 0;
    await page.route((url) => part.test(url.pathname), async (route) => {
      asked += 1;
      if (asked > 1) await route.continue();
    });
    await chooseYaml(page);
    await expect(page.getByText('The text editor could not be loaded')).toBeVisible({ timeout: 75000 });
    await page.getByRole('button', { name: 'Try again' }).click();
    await expect(text(page)).toContainText(/a\sname\styped\sbefore/, { timeout: 30000 });
    expect(asked).toBe(2);
    await expect(page.locator('.monaco-editor .overflow-guard').first()).toHaveCSS('position', 'relative');
    // It checks files as well, which it does in programs of their own that are fetched later.
    await page.getByText('config.json', { exact: true }).click();
    await expect(page.locator('.monaco-editor .squiggly-error').first()).toBeAttached({ timeout: 30000 });
  });
}

test('a file that is answered while the page asks what to do leaves the editor whole', async ({ page }) => {
  test.setTimeout(180000);
  let answer = () => {};
  const late = new Promise<void>((resolve) => { answer = resolve; });
  await page.route((url) => FILES[2][1].test(url.pathname), async (route) => { await late; await route.continue(); });
  await chooseYaml(page);
  await expect(page.getByText('The text editor could not be loaded')).toBeVisible({ timeout: 75000 });
  answer();
  await page.waitForFunction(() => !!(window as any).monaco?.editor, null, { timeout: 30000 });
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(text(page)).toContainText(/a\sname\styped\sbefore/, { timeout: 30000 });
  await expect(page.locator('.monaco-editor .overflow-guard').first()).toHaveCSS('position', 'relative');
});
