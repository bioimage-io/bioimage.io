/**
 * What this file covers: text that is not saved yet stays on the edit page when the connection is away for a
 * while, and can be saved after it. That is the text of a file, a comment, a reply or an edited comment, a review
 * that is being written, and the record of the model in the Advanced Artifact Editor.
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

const signIn = (page: Page) => page.evaluate(({ server_url, token }) => {
  // As the button for it leaves one, for a reconnect.
  localStorage.setItem('token', token);
  localStorage.setItem('tokenExpiry', new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString());
  return (window as any).__hyphaStore.getState().connect({ server_url, token });
}, { server_url: HYPHA_URL, token: TOKEN });

/** The page takes the account for a reviewer, also after a reconnect. What it may do on the server stays as it is. */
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
      if (args?.version === 'stage') (window as any).__draftReads = ((window as any).__draftReads ?? 0) + 1;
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
  await page.context().setOffline(false);
  await signIn(page);
  await onServer(page, (am, { id }) => am.delete({ artifact_id: id, delete_files: true, _rkwargs: true }), { id: model });
  model = '';
});

/** Makes a model that was never published and opens it. */
async function openDraft(page: Page, tab: string, files: Record<string, string> = {}) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${BASE_URL}/`);
  await page.waitForFunction(() => !!(window as any).__hyphaStore, null, { timeout: 60000 });
  await signIn(page);
  await asReviewer(page);
  model = await onServer(page, async (am, { alias, files: all }) => {
    const { id } = await am.create({ alias, type: 'generic', manifest: { name: 'as it was', description: 'made and deleted by a test' }, stage: true, _rkwargs: true });
    for (const [file_path, body] of Object.entries(all)) await fetch(await am.put_file({ artifact_id: id, file_path, _rkwargs: true }), { method: 'PUT', body: body as string });
    return id as string;
  }, { alias: `edit-lost-e2e-${Date.now()}`, files: { 'notes.txt': 'NOTES', ...files } });
  await page.evaluate((hash) => { window.location.hash = hash; }, `/edit/${encodeURIComponent(model)}/stage?tab=${tab}`);
}

/**
 * Without the page's own hold it is at another address after two attempts, about three seconds. A new attempt
 * may wait for eight seconds after the last one, and a shorter outage can be over before both have failed. So
 * the cases that show the hold itself use a longer one.
 */
async function loseTheConnection(page: Page, seconds: number, meanwhile = async () => {}) {
  const here = page.url();
  // The hold begins some milliseconds after the first letter or mark is shown.
  await page.waitForTimeout(500);
  await page.context().setOffline(true);
  // The client may try again on its own first, without a word to the page, and then nobody is signed out. So it
  // is made to say here that the connection is gone, as it does in the other cases.
  await expect.poll(() => page.evaluate(() => {
    const { connectionStatus, server } = (window as any).__hyphaStore.getState();
    if (connectionStatus === 'connected') {
      const connection = server.rpc._connection;
      connection._websocket?.close(4000, 'cut by a test');
      connection._handle_disconnected?.('cut by a test');
    }
    return connectionStatus;
  }), { timeout: 10000 }).not.toBe('connected');
  await meanwhile();
  await page.waitForTimeout(seconds * 1000);
  await page.context().setOffline(false);
  await page.waitForTimeout(3000);
  expect(page.url()).toBe(here);
  await expect(page.getByTestId('reconnecting')).toHaveCount(0, { timeout: 60000 });
}

/** The text of a file of the draft, or null when it is not there. */
const stored = (page: Page, file_path: string) => onServer(page, async (am, { id, path }) => {
  try {
    return await (await fetch(await am.get_file({ artifact_id: id, file_path: path, version: 'stage', _rkwargs: true }), { cache: 'no-store' })).text();
  } catch {
    return null;
  }
}, { id: model, path: file_path });

for (const seconds of [1.5, 30]) {
  test(`text that is not saved survives a connection that is away for ${seconds} seconds`, async ({ page }) => {
    await openDraft(page, '@notes.txt');
    const editor = page.locator('.monaco-editor .view-lines').first();
    await expect(editor).toContainText('NOTES', { timeout: 60000 });
    // The page may read the list once more just after it was opened, and what is typed then is lost.
    await page.waitForTimeout(4000);
    await editor.click();
    await page.keyboard.press('ControlOrMeta+End');
    await page.keyboard.type(' MINE', { delay: 60 });
    await expect(editor).toContainText('NOTES MINE');
    await loseTheConnection(page, seconds);
    await expect(editor).toContainText('NOTES MINE');
    await page.getByRole('button', { name: 'Save', exact: true }).click({ timeout: 30000 });
    await expect.poll(() => stored(page, 'notes.txt'), { timeout: 60000 }).toBe('NOTES MINE');
  });
}

test('a comment that is being written survives it, and can be posted', async ({ page }) => {
  await openDraft(page, 'review');
  const box = page.getByPlaceholder('Write a comment...');
  await box.fill('MY LONG COMMENT', { timeout: 60000 });
  await loseTheConnection(page, 13);
  await expect(box).toHaveValue('MY LONG COMMENT');
  await page.getByRole('button', { name: 'Post', exact: true }).click({ timeout: 30000 });
  await expect.poll(() => stored(page, 'comments.json'), { timeout: 60000 }).toContain('MY LONG COMMENT');
});

for (const kind of ['reply', 'edit'] as const) {
  test(`${kind === 'reply' ? 'a reply' : 'an edited comment'} that is being written survives it`, async ({ page }) => {
    await page.goto(`${BASE_URL}/`);
    await page.waitForFunction(() => !!(window as any).__hyphaStore, null, { timeout: 60000 });
    await signIn(page);
    const userId = await page.evaluate(() => (window as any).__hyphaStore.getState().user.id as string);
    await openDraft(page, 'review', { 'comments.json': JSON.stringify({
      comments: [{ id: 'one', content: 'AS POSTED', userId, userName: 'A test', createdAt: '2026-01-01T00:00:00.000Z', parentId: null }],
      lastUpdated: '2026-01-01T00:00:00.000Z',
    }) });
    await page.getByText('AS POSTED').hover({ timeout: 60000 });
    await page.getByRole('button', { name: kind === 'reply' ? 'Reply' : 'Edit', exact: true }).first().click();
    const box = kind === 'reply' ? page.getByPlaceholder('Write a reply...') : page.locator('textarea:not([placeholder])');
    await box.fill('WRITTEN WITH CARE');
    await loseTheConnection(page, 13);
    await expect(box).toHaveValue('WRITTEN WITH CARE');
  });
}

for (const what of ['mark', 'text'] as const) {
  test(`a review that is being written survives it, with only a ${what} in it`, async ({ page }) => {
    await openDraft(page, 'review');
    await page.getByRole('button', { name: 'Review Checklist' }).click({ timeout: 60000 });
    // A reviewer has the same marks in the panel beside the model, behind this dialog.
    const mark = page.getByRole('dialog').getByRole('button', { name: /^Problem: / }).first();
    const text = page.locator('#additional-comments');
    if (what === 'mark') await mark.click();
    else await text.fill('MY LONG REVIEW');
    await loseTheConnection(page, 13);
    if (what === 'mark') await expect(mark).toHaveAttribute('aria-pressed', 'true');
    else await expect(text).toHaveValue('MY LONG REVIEW');
  });
}

/** Opens the Advanced Artifact Editor and types into the description. */
async function typeIntoTheRecord(page: Page) {
  await openDraft(page, 'review');
  await page.getByText('Advanced Artifact Editor').click({ timeout: 60000 });
  const editor = page.locator('.monaco-editor .view-lines').first();
  const description = editor.getByText('made and deleted by a test').first();
  await expect(description).toBeVisible({ timeout: 60000 });
  await description.click();
  await page.keyboard.press('End');
  await page.keyboard.type(' AND MINE', { delay: 60 });
  await expect(editor).toContainText('made and deleted by a test AND MINE');
  return editor;
}

test('the record of the model that is being edited survives it, and can be saved', async ({ page }) => {
  const editor = await typeIntoTheRecord(page);
  await loseTheConnection(page, 13);
  await expect(editor).toContainText('made and deleted by a test AND MINE');
  await page.getByRole('button', { name: 'Save Changes' }).click();
  await expect.poll(() => onServer(page, async (am, { id }) => (await am.read({ artifact_id: id, version: 'stage', _rkwargs: true })).manifest.description, { id: model }), { timeout: 60000 })
    .toBe('made and deleted by a test AND MINE');
});

test('a record that was changed elsewhere meanwhile replaces the text, and the page says so', async ({ page }) => {
  const editor = await typeIntoTheRecord(page);
  await onServer(page, async (am, { id }) => {
    const { manifest } = await am.read({ artifact_id: id, version: 'stage', _rkwargs: true });
    await am.edit({ artifact_id: id, stage: true, manifest: { ...manifest, description: 'changed elsewhere' }, _rkwargs: true });
  }, { id: model });
  await loseTheConnection(page, 1.5);
  await expect(editor).toContainText('changed elsewhere', { timeout: 30000 });
  await expect(page.getByText('This record was changed elsewhere, so what you typed here was replaced.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
});

for (const then of ['nothing more', 'a second save while offline', 'a second save that is refused', 'the same text saved again while offline'] as const) {
  test(`what is typed after a save stays when the answer to that save is lost, with ${then}`, async ({ page }) => {
    await openDraft(page, 'review');
    await page.getByText('Advanced Artifact Editor').click({ timeout: 60000 });
    const editor = page.locator('.monaco-editor .view-lines').first();
    const typeAfter = async (text: string, more: string) => {
      await editor.getByText(text).first().click({ timeout: 60000 });
      await page.keyboard.press('End');
      await page.keyboard.type(more, { delay: 60 });
      await expect(editor).toContainText(`${text}${more}`);
    };
    const save = () => page.getByRole('button', { name: 'Save Changes' }).click();
    const description = () => onServer(page, async (am, { id }) => (await am.read({ artifact_id: id, version: 'stage', _rkwargs: true })).manifest.description as string, { id: model });
    const draftReads = () => page.evaluate(() => (window as any).__draftReads as number);
    await expect(editor).toContainText('made and deleted by a test', { timeout: 60000 });
    await page.waitForTimeout(5000);
    // Only the first save gets no answer.
    await page.evaluate(() => {
      const { artifactManager: am } = (window as any).__hyphaStore.getState();
      const { edit } = am;
      am.edit = async (...args: any[]) => { am.edit = edit; await edit(...args); return new Promise(() => {}); };
    });
    await typeAfter('made and deleted by a test', ' ONE');
    await save();
    await expect.poll(description, { timeout: 30000 }).toBe('made and deleted by a test ONE');
    const isSameAgain = then === 'the same text saved again while offline';
    const second = { 'a second save that is refused': ' TWO: no yaml', 'the same text saved again while offline': '' }[then as string] ?? ' TWO';
    if (!isSameAgain) await typeAfter('made and deleted by a test ONE', second);
    if (then === 'a second save that is refused') {
      await save();
      await expect(page.getByText('Error saving changes')).toBeVisible();
    }
    const readsBefore = await draftReads();
    await loseTheConnection(page, 13, isSameAgain || then === 'a second save while offline' ? save : undefined);
    // The page reads the draft again after it, and finds there what it has sent itself.
    await expect.poll(draftReads, { timeout: 60000 }).toBeGreaterThan(readsBefore);
    await page.waitForTimeout(3000);
    await expect(editor).toContainText(`made and deleted by a test ONE${second}`);
    if (then === 'a second save that is refused') return;
    if (isSameAgain) {
      await expect(page.getByText('Changes saved successfully')).toBeVisible();
      await expect(page.getByText('Connection is closed')).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Save Changes' })).toBeDisabled();
      return;
    }
    await save();
    await expect.poll(description, { timeout: 60000 }).toBe('made and deleted by a test ONE TWO');
    await expect(page.getByText('Changes saved successfully')).toBeVisible({ timeout: 30000 });
  });
}
