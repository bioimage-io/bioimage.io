/**
 * What this file covers: what somebody typed for one model never reaches another one, when only the model in
 * the address changes and the page is not loaded anew.
 *
 * SIDE EFFECTS: makes two small models in the workspace of the signed-in account and deletes them again,
 * also after a failure. Nothing is written into a collection.
 *
 * Needs a dev server and HYPHA_TOKEN.
 */
import { test, expect, Page } from '@playwright/test';
import { BASE_URL } from './baseUrl';

const TOKEN = process.env.HYPHA_TOKEN || '';
const HYPHA_SERVER_URL = process.env.REACT_APP_HYPHA_SERVER_URL || 'https://hypha.aicell.io';
test.skip(!TOKEN, 'HYPHA_TOKEN is not set, and this spec makes real models');
test.setTimeout(180000);

/** Runs in the page, with its own connection to the server. */
const onServer = <T,>(page: Page, work: (am: any, args: any) => Promise<T>, args: Record<string, unknown>): Promise<T> =>
  page.evaluate(
    // eslint-disable-next-line no-new-func
    ({ source, args: given }) => new Function(`return (${source})`)()((window as any).__hyphaStore.getState().artifactManager, given),
    { source: work.toString(), args },
  ) as Promise<T>;

/** A published model with a draft, both with this text in notes.txt. */
const make = (page: Page, alias: string, body: string) => onServer(page, async (am, { alias: name, body: text }) => {
  const { id } = await am.create({ alias: name, type: 'generic', manifest: { name, description: 'made and deleted by a test' }, stage: true, _rkwargs: true });
  const put = async () => fetch(await am.put_file({ artifact_id: id, file_path: 'notes.txt', _rkwargs: true }), { method: 'PUT', body: text });
  await put();
  await am.commit({ artifact_id: id, _rkwargs: true });
  const { manifest } = await am.read({ artifact_id: id, _rkwargs: true });
  await am.edit({ artifact_id: id, manifest, stage: true, _rkwargs: true });
  await put();
  return id as string;
}, { alias, body });

const go = (page: Page, id: string) =>
  page.evaluate((hash) => { window.location.hash = hash; }, `/edit/${encodeURIComponent(id)}/stage`);

const editor = (page: Page) => page.locator('.monaco-editor .view-lines').first();
const notes = (page: Page) => page.getByText('notes.txt', { exact: true }).first();
const shows = (page: Page, id: string) =>
  expect(page.getByText(id.split('/').pop() as string).filter({ visible: true }).first()).toBeVisible({ timeout: 60000 });

async function typeAtEnd(page: Page, text: string) {
  // The page may read the list once more just after it was opened, and what is typed then is lost.
  await page.waitForTimeout(4000);
  await editor(page).click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type(text, { delay: 60 });
  await expect(editor(page)).toContainText(text.trim());
}

/** Signs in, makes two models and deletes them again. */
async function withTwoModels(page: Page, work: (first: string, second: string) => Promise<void>) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${BASE_URL}/`);
  await page.waitForFunction(() => !!(window as any).__hyphaStore, null, { timeout: 60000 });
  await page.evaluate(({ server_url, token }) => (window as any).__hyphaStore.getState().connect({ server_url, token }), { server_url: HYPHA_SERVER_URL, token: TOKEN });
  const made: string[] = [];
  try {
    const now = Date.now();
    made.push(await make(page, `edit-shown-e2e-a-${now}`, 'NOTES'));
    made.push(await make(page, `edit-shown-e2e-b-${now}`, 'THEIRS'));
    await work(made[0], made[1]);
  } finally {
    for (const id of made) await onServer(page, (am, { id: gone }) => am.delete({ artifact_id: gone, delete_files: true, _rkwargs: true }), { id });
  }
}

/** From here on the server answers this call for this model only when it is let go. */
const holdBack = (page: Page, call: 'commit' | 'list_files', id: string) => page.evaluate(({ name, only }) => {
  const store = (window as any).__hyphaStore;
  const real = store.getState().artifactManager;
  const held = { asked: 0, ended: 0, letGo: () => {} };
  const free = new Promise<void>((done) => { held.letGo = done; });
  (window as any).__held = held;
  store.setState({ artifactManager: { ...real, [name]: async (args: any) => {
    if (args.artifact_id !== only) return real[name](args);
    held.asked += 1;
    await free;
    return real[name](args).finally(() => { held.ended += 1; });
  } } });
}, { name: call, only: id });
const wasAsked = (page: Page) => expect.poll(() => page.evaluate(() => (window as any).__held.asked), { timeout: 60000 }).toBeGreaterThan(0);
async function letGo(page: Page) {
  await page.evaluate(() => (window as any).__held.letGo());
  await expect.poll(() => page.evaluate(() => (window as any).__held.ended === (window as any).__held.asked), { timeout: 60000 }).toBe(true);
  await page.waitForTimeout(4000);
}

test('what was typed for one model is not offered for another', async ({ page }) => {
  await withTwoModels(page, async (first, second) => {
    await go(page, first);
    await notes(page).click({ timeout: 60000 });
    await expect(editor(page)).toContainText('NOTES', { timeout: 60000 });
    await typeAtEnd(page, ' OF THE FIRST');

    await go(page, second);
    await shows(page, second);
    await notes(page).click({ timeout: 60000 });
    await expect(editor(page)).toContainText('THEIRS', { timeout: 30000 });
    await expect(editor(page)).not.toContainText('OF THE FIRST');
    // Saved for one model only when it was typed for it.
    await expect(page.getByRole('button', { name: 'Save', exact: true }).and(page.locator(':enabled'))).toHaveCount(0);
  });
});

test('a commit that ends after the change to another model does not lead back to the first one', async ({ page }) => {
  await withTwoModels(page, async (first, second) => {
    await holdBack(page, 'commit', first);
    await go(page, first);
    await page.getByRole('button', { name: /^Commit/ }).click({ timeout: 60000 });
    await wasAsked(page);
    await go(page, second);
    await shows(page, second);
    await notes(page).click({ timeout: 60000 });
    await expect(editor(page)).toContainText('THEIRS', { timeout: 30000 });
    await typeAtEnd(page, ' MINE');
    const here = page.url();
    await letGo(page);
    expect(page.url()).toBe(here);
    await expect(editor(page)).toContainText('MINE');
  });
});

test('a list that arrives after the change to another model does not lead back to the first one', async ({ page }) => {
  await withTwoModels(page, async (first, second) => {
    await holdBack(page, 'list_files', first);
    await page.evaluate((hash) => { window.location.hash = hash; }, `/edit/${encodeURIComponent(first)}/stage?tab=@notes.txt`);
    await wasAsked(page);
    await go(page, second);
    await shows(page, second);
    await expect(notes(page)).toBeVisible({ timeout: 60000 });
    await letGo(page);
    expect(page.url()).toContain(encodeURIComponent(second));
    await shows(page, second);
  });
});
