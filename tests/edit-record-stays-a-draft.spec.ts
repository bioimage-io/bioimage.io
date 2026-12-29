/**
 * What this file covers: Save Changes in the Advanced Artifact Editor of the review tab changes the record of the
 * draft and leaves it a draft. Publish after it publishes what was saved. A model that was
 * published has no such editor.
 *
 * SIDE EFFECTS: makes one small model in the workspace of the signed-in account and deletes it again, also
 * after a failure. Nothing is written into a collection.
 *
 * Needs a dev server and HYPHA_TOKEN.
 */
import { test, expect, Page } from '@playwright/test';
import { BASE_URL } from './baseUrl';
import { HYPHA_URL } from './hyphaUrl';

const TOKEN = process.env.HYPHA_TOKEN || '';
test.skip(!TOKEN, 'HYPHA_TOKEN is not set, and this spec makes a real model');
test.setTimeout(180000);

/** Runs in the page, with its own connection to the server. */
const onServer = <T,>(page: Page, work: (am: any, args: any) => Promise<T>, args: Record<string, unknown>): Promise<T> =>
  page.evaluate(
    // eslint-disable-next-line no-new-func
    ({ source, args: given }) => new Function(`return (${source})`)()((window as any).__hyphaStore.getState().artifactManager, given),
    { source: work.toString(), args },
  ) as Promise<T>;

const signIn = (page: Page) => page.evaluate(
  ({ server_url, token }) => (window as any).__hyphaStore.getState().connect({ server_url, token }),
  { server_url: HYPHA_URL, token: TOKEN },
);

/** The page takes the account for a reviewer. What it may do on the server stays as it is. */
const asReviewer = (page: Page) => page.evaluate(() => {
  const store = (window as any).__hyphaStore;
  const patched = new WeakSet();
  const patch = () => {
    const { artifactManager: am, user } = store.getState();
    if (!am || !user || patched.has(am)) return;
    patched.add(am);
    const { read } = am;
    am.read = async (args: any, ...more: any[]) => {
      const answer = await read(args, ...more);
      if ((args?.artifact_id ?? args) !== 'bioimage-io/bioimage.io') return answer;
      return { ...answer, config: { ...answer.config, permissions: { ...answer.config?.permissions, [user.id]: 'rw+' } } };
    };
  };
  store.subscribe(patch);
  patch();
});

let model = '';
test.afterEach(async ({ page }) => {
  if (!model) return;
  await onServer(page, (am, { id }) => am.delete({ artifact_id: id, delete_files: true, _rkwargs: true }), { id: model });
  model = '';
});

/** Makes a small model and opens its review tab. */
async function makeAndOpen(page: Page, { publishFirst, stageAs }: { publishFirst: boolean; stageAs: { version?: string } | null }) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${BASE_URL}/`);
  await page.waitForFunction(() => !!(window as any).__hyphaStore, null, { timeout: 60000 });
  await signIn(page);
  await asReviewer(page);
  model = await onServer(page, async (am, { alias, publishFirst: isPublished, stageAs: as }) => {
    const { id } = await am.create({ alias, type: 'generic', manifest: { name: 'as it was', description: 'made and deleted by a test' }, stage: true, _rkwargs: true });
    await fetch(await am.put_file({ artifact_id: id, file_path: 'notes.txt', _rkwargs: true }), { method: 'PUT', body: 'ONE' });
    if (isPublished) await am.commit({ artifact_id: id, _rkwargs: true });
    if (isPublished && as) await am.edit({ artifact_id: id, stage: true, ...as, _rkwargs: true });
    return id as string;
  }, { alias: `edit-record-e2e-${Date.now()}`, publishFirst, stageAs });
  await page.evaluate((hash) => { window.location.hash = hash; }, `/edit/${encodeURIComponent(model)}/stage?tab=review`);
}

/** And shows the record of it in the editor. */
async function openRecord(page: Page, of: Parameters<typeof makeAndOpen>[1]) {
  await makeAndOpen(page, of);
  await page.getByText('Advanced Artifact Editor').click({ timeout: 60000 });
  await expect(editor(page)).toContainText('made and deleted by a test', { timeout: 60000 });
  // The page may read the record once more just after it was opened, and what is typed then is lost.
  await page.waitForTimeout(5000);
}

const editor = (page: Page) => page.locator('.monaco-editor .view-lines').first();
const save = (page: Page) => page.getByRole('button', { name: 'Save Changes' }).click();
const isSaved = (page: Page) => expect(page.getByText('Changes saved successfully')).toBeVisible({ timeout: 60000 });

async function typeAfter(page: Page, text: string, more: string) {
  await editor(page).getByText(text).first().click();
  await page.keyboard.press('End');
  await page.keyboard.type(more, { delay: 60 });
  await expect(editor(page)).toContainText(`${text}${more.split('\n')[0]}`);
}

/** What the server has now. */
const onRecord = (page: Page) => onServer(page, async (am, { id }) => {
  const draft = await am.read({ artifact_id: id, version: 'stage', _rkwargs: true });
  const published = await am.read({ artifact_id: id, _rkwargs: true });
  return {
    versions: draft.versions.length as number,
    stagedAs: draft.staging?.find((entry: any) => entry._intent)?._intent as string | undefined,
    draft: draft.manifest.description as string,
    published: published.manifest.description as string,
  };
}, { id: model });

test('a record saved in the Advanced Artifact Editor stays a draft, for a model that was never published', async ({ page }) => {
  await openRecord(page, { publishFirst: false, stageAs: {} });
  await typeAfter(page, 'made and deleted by a test', ' AND MINE');
  await save(page);
  await isSaved(page);
  expect(await onRecord(page)).toEqual({
    versions: 0, stagedAs: 'new_version', draft: 'made and deleted by a test AND MINE', published: 'made and deleted by a test',
  });
});

test('a saved record is shown again after a visit to a file, and is published by Publish', async ({ page }) => {
  await openRecord(page, { publishFirst: false, stageAs: {} });
  await typeAfter(page, 'made and deleted by a test', ' AND MINE');
  await save(page);
  await isSaved(page);
  const goTo = (tab: string) => page.evaluate((to) => { window.location.hash = `${window.location.hash.split('?')[0]}?tab=${to}`; }, tab);
  await goTo('@notes.txt');
  await expect(page.getByRole('heading', { name: 'Review & Actions' })).toHaveCount(0);
  await goTo('review');
  await page.getByText('Advanced Artifact Editor').click({ timeout: 60000 });
  await expect(editor(page)).toContainText('made and deleted by a test AND MINE', { timeout: 60000 });
  await page.getByRole('button', { name: 'Publish Artifact' }).click();
  await page.getByRole('button', { name: 'Confirm & Publish' }).click();
  await expect.poll(async () => (await onRecord(page)).published, { timeout: 60000 }).toBe('made and deleted by a test AND MINE');
  expect((await onRecord(page)).versions).toBe(1);
});

for (const [what, stageAs] of [['a published model', null], ['changes of a published model', {}], ['a new version that is being prepared', { version: 'new' }]] as const) {
  test(`the record of ${what} is not offered for editing`, async ({ page }) => {
    await makeAndOpen(page, { publishFirst: true, stageAs });
    await expect(page.getByRole('heading', { name: 'Admin Review Area' })).toBeVisible({ timeout: 60000 });
    await page.waitForTimeout(3000);
    await expect(page.getByText('Advanced Artifact Editor')).toHaveCount(0);
  });
}

test('a permission code that does not exist is not saved, because it would stop the publish half way', async ({ page }) => {
  await openRecord(page, { publishFirst: false, stageAs: {} });
  await typeAfter(page, 'permissions:', ' {somebody: admin}\nformer:');
  await save(page);
  await expect(page.getByText("Invalid permission code 'admin' for 'somebody'", { exact: false }).first()).toBeVisible({ timeout: 30000 });
  await expect(page.getByText('Changes saved successfully')).toHaveCount(0);
  expect(await onServer(page, async (am, { id }) => Object.keys((await am.read({ artifact_id: id, version: 'stage', _rkwargs: true })).config.permissions), { id: model })).not.toContain('somebody');
});

test('a record without a manifest is refused, and the page stays', async ({ page }) => {
  await openRecord(page, { publishFirst: false, stageAs: {} });
  await editor(page).getByText('manifest').first().click();
  await page.keyboard.press('Home');
  await page.keyboard.type('x');
  await expect(editor(page)).toContainText('xmanifest:');
  await save(page);
  await expect(page.getByText('The record has no manifest.')).toBeVisible({ timeout: 30000 });
  await expect(editor(page)).toContainText('xmanifest:');
  expect((await onRecord(page)).draft).toBe('made and deleted by a test');
});

test('what is typed while a save is running stays, and can be saved', async ({ page }) => {
  await openRecord(page, { publishFirst: false, stageAs: {} });
  await page.evaluate(() => {
    const { artifactManager: am } = (window as any).__hyphaStore.getState();
    const { edit } = am;
    am.edit = async (...args: any[]) => { await new Promise((done) => { setTimeout(done, 5000); }); return edit(...args); };
  });
  await typeAfter(page, 'made and deleted by a test', ' ONE');
  await save(page);
  await typeAfter(page, 'made and deleted by a test ONE', ' TWO');
  await isSaved(page);
  await expect(editor(page)).toContainText('made and deleted by a test ONE TWO');
  await save(page);
  await expect.poll(async () => (await onRecord(page)).draft, { timeout: 60000 }).toBe('made and deleted by a test ONE TWO');
});

test('a record that is not saved asks before leaving, and one that is saved does not', async ({ page }) => {
  await openRecord(page, { publishFirst: false, stageAs: {} });
  await typeAfter(page, 'made and deleted by a test', ' AND MINE');
  await page.locator('a[href="#/models"]').first().click();
  const question = page.getByRole('alertdialog');
  await expect(question).toContainText('what you have written in the review tab will be lost');
  await question.getByRole('button', { name: 'Stay' }).click();
  await expect(editor(page)).toContainText('made and deleted by a test AND MINE');
  await save(page);
  await isSaved(page);
  await page.locator('a[href="#/models"]').first().click();
  await expect.poll(() => page.url()).toContain('#/models');
  await expect(question).toHaveCount(0);
});
