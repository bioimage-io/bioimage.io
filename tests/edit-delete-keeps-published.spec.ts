/**
 * What this file covers: deleting a file from a new version that is being prepared never takes it out of
 * the version that is published.
 *
 * The server can only delete a file that is in the prepared version. Asked for one that is not there, for
 * example because it was deleted a moment ago, it deletes it from the PUBLISHED version instead, with the
 * next commit and without a word. So the page must not ask.
 *
 * SIDE EFFECTS: every case makes one small model in the workspace of the signed-in account and deletes it
 * again, also after a failure. Needs a dev server and HYPHA_TOKEN. REACT_APP_HYPHA_SERVER_URL points both
 * at another Hypha server, for example one on this machine.
 */
import { test, expect, Page } from '@playwright/test';
import { BASE_URL } from './baseUrl';
import { HYPHA_URL } from './hyphaUrl';

const TOKEN = process.env.HYPHA_TOKEN || '';
test.skip(!TOKEN, 'HYPHA_TOKEN is not set, and this spec makes a real model');
test.setTimeout(180000);

let model = '';

/** Runs in the page, with its own connection to the server. */
const onServer = <T,>(page: Page, work: (am: any, args: any) => Promise<T>, args: Record<string, unknown> = {}): Promise<T> =>
  page.evaluate(
    // eslint-disable-next-line no-new-func
    ({ source, args: given }) => new Function(`return (${source})`)()((window as any).__hyphaStore.getState().artifactManager, given),
    { source: work.toString(), args: { id: model, ...args } },
  ) as Promise<T>;

async function openEditMode(page: Page) {
  await page.goto(`${BASE_URL}/`);
  await page.waitForFunction(() => !!(window as any).__hyphaStore, null, { timeout: 60000 });
  await page.evaluate(({ server_url, token }) => (window as any).__hyphaStore.getState().connect({ server_url, token }), { server_url: HYPHA_URL, token: TOKEN });
}
const show = (page: Page, stage = '') => page.evaluate((hash) => { window.location.hash = hash; }, `/edit/${encodeURIComponent(model)}${stage}`);

const fileRow = (page: Page, name: string) => page.locator('div.group').filter({ has: page.getByText(name, { exact: true }) }).first();
const confirmButton = (page: Page) => page.getByRole('button', { name: 'Delete', exact: true });

/** A model with one published version. */
async function makeModel(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openEditMode(page);
  const alias = `edit-delete-e2e-${Date.now()}`;
  model = await onServer(page, async (am, { alias: name }) => (await am.create({
    alias: name, type: 'generic', manifest: { id: name, name: 'delete test', description: 'made and deleted by a test', version: '0.1.0' }, stage: true, _rkwargs: true,
  })).id, { alias });
  await onServer(page, async (am, { id, name }) => {
    for (const [file_path, body] of [['rdf.yaml', `id: ${name}\nname: delete test\ntype: generic\nversion: 0.1.0\n`], ['keep.txt', 'KEEP'], ['notes.txt', 'NOTES']]) {
      await fetch(await am.put_file({ artifact_id: id, file_path, _rkwargs: true }), { method: 'PUT', body });
    }
    await am.commit({ artifact_id: id, _rkwargs: true });
  }, { name: alias });
}

const stagedNames = (page: Page) => onServer(page, async (am, { id }) =>
  (await am.list_files({ artifact_id: id, version: 'stage', _rkwargs: true })).map((file: any) => file.name).sort());

/** The same with a new version, prepared with the dialog of the page. */
async function prepare(page: Page, atOnce = false) {
  await makeModel(page);
  await show(page);
  const newVersion = page.getByRole('button', { name: /new version/i }).first();
  await expect(newVersion).toBeVisible({ timeout: 60000 });
  if (!atOnce) await page.waitForTimeout(6000);
  await newVersion.click();
  await page.getByRole('button', { name: 'Create New Version', exact: true }).last().click();
  await page.waitForURL(/\/stage/, { timeout: 90000 });
  if (atOnce) return;
  await expect.poll(() => stagedNames(page), { timeout: 60000 }).toContain('notes.txt');
  await page.waitForTimeout(3000);
  await expect(fileRow(page, 'notes.txt')).toBeVisible({ timeout: 60000 });
}

async function askToDelete(page: Page, name = 'keep.txt') {
  await fileRow(page, name).getByTitle('Delete file').click({ force: true, timeout: 60000 });
  await expect(confirmButton(page)).toBeVisible();
}

/** Publishes the prepared version and lists what the old one has. */
async function publishedAfterwards(page: Page) {
  await page.waitForTimeout(3000);
  return onServer(page, async (am, { id }) => {
    const { versions: [{ version }] } = await am.read({ artifact_id: id, _rkwargs: true });
    await am.commit({ artifact_id: id, version: '0.2.0', _rkwargs: true });
    return (await am.list_files({ artifact_id: id, version, _rkwargs: true })).map((file: any) => file.name).sort();
  });
}
const ALL = ['keep.txt', 'notes.txt', 'rdf.yaml'];

test.afterEach(async ({ page }) => {
  if (!model) return;
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  await onServer(page, (am, { id }) => am.delete({ artifact_id: id, delete_files: true, _rkwargs: true }));
  model = '';
});

test('one click on Delete', async ({ page }) => {
  await prepare(page);
  await askToDelete(page);
  await confirmButton(page).click();
  await expect(fileRow(page, 'keep.txt')).toHaveCount(0, { timeout: 30000 });
  expect(await publishedAfterwards(page)).toEqual(ALL);
});

test('New Version pressed at once takes the published files along', async ({ page }) => {
  await prepare(page, true);
  expect(await stagedNames(page)).toEqual(ALL);
});

test('a second click on Delete, because nothing seems to happen', async ({ page }) => {
  await prepare(page);
  await askToDelete(page);
  const button = await confirmButton(page).boundingBox();
  await page.mouse.click(button!.x + 5, button!.y + 5);
  await page.waitForTimeout(400);
  await page.mouse.click(button!.x + 5, button!.y + 5);
  await expect(fileRow(page, 'keep.txt')).toHaveCount(0, { timeout: 30000 });
  expect(await publishedAfterwards(page)).toEqual(ALL);
});

test('Delete again after the answer to the first one was lost', async ({ page }) => {
  await prepare(page);
  await page.evaluate(() => {
    const store = (window as any).__hyphaStore;
    const real = store.getState().artifactManager;
    let lost = false;
    store.setState({
      artifactManager: {
        ...real,
        remove_file: async (...args: any[]) => {
          const answer = await real.remove_file(...args);
          if (lost) return answer;
          lost = true;
          throw new Error('Connection is closed');
        },
      },
    });
  });
  await expect(fileRow(page, 'keep.txt')).toBeVisible({ timeout: 60000 });
  await page.waitForTimeout(3000);
  await askToDelete(page);
  await confirmButton(page).click();
  await page.waitForTimeout(3000);
  const dismiss = page.getByRole('button', { name: 'Dismiss' });
  if (await dismiss.count() > 0) await dismiss.click();
  if (await confirmButton(page).count() === 0 && await fileRow(page, 'keep.txt').count() > 0) await askToDelete(page);
  if (await confirmButton(page).count() > 0) await confirmButton(page).click();
  expect(await publishedAfterwards(page)).toEqual(ALL);
});

test('Delete in a second tab, for a file that the first one has deleted', async ({ page, context }) => {
  await prepare(page);
  const second = await context.newPage();
  await second.setViewportSize({ width: 1440, height: 900 });
  await openEditMode(second);
  await show(second, '/stage');
  await expect(fileRow(second, 'keep.txt')).toBeVisible({ timeout: 60000 });
  await askToDelete(page);
  await confirmButton(page).click();
  await expect(fileRow(page, 'keep.txt')).toHaveCount(0, { timeout: 30000 });
  await askToDelete(second);
  await confirmButton(second).click();
  expect(await publishedAfterwards(page)).toEqual(ALL);
});

for (const how of ['was not copied', 'was announced and never sent'] as const) {
  test(`a file that ${how}`, async ({ page }) => {
    if (how === 'was not copied') {
      await page.route((url) => url.pathname.endsWith('/keep.txt'), (route) => (route.request().method() === 'GET' && model
        ? route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, body: 'no' }) : route.continue()));
    }
    await prepare(page);
    if (how !== 'was not copied') {
      await onServer(page, (am, { id }) => am.put_file({ artifact_id: id, file_path: 'announced.txt', _rkwargs: true }));
      await page.reload();
      await openEditMode(page);
      await show(page, '/stage');
      await expect(fileRow(page, 'notes.txt')).toBeVisible({ timeout: 60000 });
    }
    const name = how === 'was not copied' ? 'keep.txt' : 'announced.txt';
    const listed = await fileRow(page, name).count();
    console.log(`"${name}" that ${how}: listed on the page ${listed} times`);
    if (listed > 0) {
      await askToDelete(page, name);
      await confirmButton(page).click();
    } else if (how !== 'was not copied') {
      await onServer(page, (am, { id }) => am.remove_file({ artifact_id: id, file_path: 'announced.txt', _rkwargs: true }));
    }
    expect(await publishedAfterwards(page)).toEqual(ALL);
  });
}
