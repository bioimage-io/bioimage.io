/**
 * What this file covers: a file the edit page cannot load is said to be so, and can be tried again.
 *
 * It used to show "Loading file content..." for ever, and a refusal by the storage was taken for the
 * file itself: its error text appeared in the yaml editor, from where it could be saved.
 *
 * SIDE EFFECTS: none beyond the reusable draft in `bioimage-io/edit-tests`. Nothing is saved.
 */
import { test, expect, Page } from '@playwright/test';
import { signIn } from './live';
import { ensureDraft, draftEditUrl, putDraftFile } from './draft';

// The site's service worker carries requests past `page.route`, so breaking one needs it out of the way.
test.use({ serviceWorkers: 'block' });


const tryAgain = (page: Page) => page.getByRole('button', { name: 'Try again' });

/** Every read of the yaml from the storage fails this way until the returned function is called. */
async function breakYaml(page: Page, how: 'drop' | 'refuse') {
  let broken = true;
  await page.route(
    (url) => decodeURIComponent(url.pathname).endsWith('/rdf.yaml'),
    async (route) => {
      if (!broken || route.request().method() !== 'GET') return route.continue();
      if (how === 'drop') return route.abort('connectionreset');
      return route.fulfill({
        status: 404,
        headers: { 'access-control-allow-origin': '*' },
        body: 'name: NOT THE FILE\ntype: an error page of the storage\n',
      });
    },
  );
  return () => { broken = false; };
}

for (const how of ['drop', 'refuse'] as const) {
  test(`a yaml that cannot be loaded (${how}) is reported and loads on a second try`, async ({ page }) => {
    test.setTimeout(180000);
    await ensureDraft();
    const repair = await breakYaml(page, how);
    await signIn(page);
    await page.goto(draftEditUrl(), { waitUntil: 'domcontentloaded' });
    await expect(tryAgain(page)).toBeVisible({ timeout: 60000 });
    await expect(page.getByRole('alert')).toContainText('rdf.yaml could not be loaded');
    await expect(page.getByText('Loading file content...')).toHaveCount(0);
    await expect(page.getByText('NOT THE FILE')).toHaveCount(0);
    repair();
    await tryAgain(page).click();
    await expect(page.getByText('Basic Information')).toBeVisible({ timeout: 30000 });
  });
}

test('an empty file opens as an empty file', async ({ page }) => {
  test.setTimeout(180000);
  await ensureDraft();
  await putDraftFile('empty.txt', '');
  await signIn(page);
  await page.goto(draftEditUrl(), { waitUntil: 'domcontentloaded' });
  await expect(page.getByText('Basic Information')).toBeVisible({ timeout: 90000 });
  let loads = 0;
  page.on('request', (request) => {
    if (request.method() === 'GET' && new URL(request.url()).pathname.endsWith('/empty.txt')) loads += 1;
  });
  await page.getByText('empty.txt', { exact: true }).first().click();
  await expect(page.locator('.monaco-editor').first()).toBeVisible({ timeout: 30000 });
  await expect(page.getByText('Loading file content...')).toHaveCount(0);
  // Choosing a file used to load it twice, and one failure of the two was enough to report one.
  expect(loads, 'loads of the chosen file').toBe(1);
});

test('an empty binary file has no size, and a folder does not load for ever', async ({ page }) => {
  test.setTimeout(180000);
  await ensureDraft();
  await page.setViewportSize({ width: 1280, height: 600 });
  await putDraftFile('empty.npy', '');
  await putDraftFile('a-folder/inside.txt', 'one file, so that there is a folder');
  await signIn(page);
  await page.goto(draftEditUrl(), { waitUntil: 'domcontentloaded' });
  await expect(page.getByText('Basic Information')).toBeVisible({ timeout: 90000 });

  await page.getByText('empty.npy', { exact: true }).first().click();
  await expect(page.getByText(/^Size: 0 Bytes$/)).toBeVisible({ timeout: 30000 });

  await page.getByText('a-folder', { exact: true }).first().click();
  const notice = page.getByText('a-folder is a folder');
  await expect(notice).toBeVisible({ timeout: 30000 });
  // The folder is the last in a long list, so the page is scrolled down when it is chosen.
  const seen = () =>
    notice.evaluate((element) => {
      const r = element.getBoundingClientRect();
      return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2) === element;
    });
  await expect.poll(seen, { message: 'the notice is not behind the site header' }).toBe(true);
  await expect(page.getByText('Loading file content...')).toHaveCount(0);
});
