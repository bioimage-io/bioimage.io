/**
 * What this file covers: the edit page does not lose a change to a file, and does not hide that a
 * save is still running or has failed.
 *
 * SIDE EFFECTS: writes `notes.md` and the yaml into the reusable draft in `bioimage-io/edit-tests`.
 */
import { test, expect, Page } from '@playwright/test';
import { createHash } from 'crypto';
import { signIn } from './live';
import { ensureDraft, draftEditUrl, draftManifest, putDraftFile, readDraft, stagedText, yamlFor } from './draft';

const STORED = 'as stored\n';

test.use({ serviceWorkers: 'block' });

/** Opens the notes of the draft. With `named` the yaml names them, with their checksum. */
async function openNotes(page: Page, named = false) {
  await ensureDraft();
  await putDraftFile('notes.md', STORED);
  if (named) {
    const manifest = draftManifest('Daily check nuclei segmentation');
    manifest.documentation = { source: 'notes.md', sha256: createHash('sha256').update(STORED).digest('hex') } as any;
    await putDraftFile('rdf.yaml', yamlFor(manifest));
  }
  await signIn(page);
  await page.goto(draftEditUrl(), { waitUntil: 'domcontentloaded' });
  await page.getByText('notes.md', { exact: true }).first().click({ timeout: 90000 });
  await expect(editor(page)).toContainText('as stored', { timeout: 60000 });
  await editor(page).click();
}

const editor = (page: Page) => page.locator('.monaco-editor .view-lines').first();
const save = (page: Page) => page.getByRole('button', { name: 'Save', exact: true });

/** Holds the upload of the notes until it is let through, or refuses it. */
async function holdUpload(page: Page, name = 'notes.md') {
  let end: (how: 'send' | 'refuse') => void = () => {};
  const decided = new Promise<'send' | 'refuse'>((resolve) => { end = resolve; });
  let waiting = false;
  await page.route((url) => url.pathname.endsWith(`/${name}`), async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    waiting = true;
    if ((await decided) === 'send') return route.continue();
    return route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: 'no' });
  });
  return { end: (how: 'send' | 'refuse') => end(how), started: () => expect.poll(() => waiting, { timeout: 30000 }).toBe(true) };
}

test('a text file can be emptied, and a reload asks before that is lost', async ({ page }) => {
  test.setTimeout(240000);
  await openNotes(page);
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('Delete');
  await expect(save(page)).toBeEnabled({ timeout: 5000 });
  const asked = page.waitForEvent('dialog', { timeout: 10000 });
  await page.evaluate(() => { setTimeout(() => window.location.reload(), 0); });
  await (await asked).dismiss();

  await save(page).click();
  await expect.poll(() => stagedText('notes.md'), { timeout: 60000 }).toBe('');
  await expect(page.getByText('Changes saved').first()).toBeVisible({ timeout: 40000 });
  await expect(editor(page)).toHaveText('');
});

test('a save that takes long says so to its end, and a failed one stays on the page', async ({ page }) => {
  test.setTimeout(240000);
  await openNotes(page);
  const upload = await holdUpload(page);
  await page.keyboard.type('x');
  await save(page).click();
  await upload.started();
  await page.waitForTimeout(4500);
  await expect(page.getByText('Saving changes...').first()).toBeVisible();
  await expect(save(page)).toBeDisabled();

  upload.end('refuse');
  const failed = page.locator('span', { hasText: /^Error saving changes$/ });
  await expect(failed.first()).toBeVisible({ timeout: 20000 });
  await page.waitForTimeout(4500);
  await expect(failed.first()).toBeVisible();
});

test('loading the file list does not take the word about a running save away', async ({ page }) => {
  test.setTimeout(240000);
  await openNotes(page);
  const upload = await holdUpload(page);
  await page.keyboard.type('x');
  await save(page).click();
  await upload.started();
  await expect(page.getByText('Saving changes...').first()).toBeVisible();
  // Something else on the page loads the list again, as a new connection does.
  const didLoad = await page.evaluate(() => {
    const store = (window as any).__hyphaStore;
    if (!store) return false;
    store.setState({ artifactManager: { ...store.getState().artifactManager } });
    return true;
  });
  test.skip(!didLoad, 'only a dev server lets a test change the connection');
  await page.waitForTimeout(6000);
  await expect(page.getByText('Saving changes...').first()).toBeVisible();
  upload.end('send');
  await expect(page.getByText('Changes saved').first()).toBeVisible({ timeout: 40000 });
});

test('typing in the yaml while a file it names is saved is not lost', async ({ page }) => {
  test.setTimeout(240000);
  await openNotes(page, true);
  const upload = await holdUpload(page);
  await page.keyboard.type('changed ');
  await save(page).click();
  await upload.started();

  await page.getByText('rdf.yaml', { exact: true }).first().click();
  await page.getByRole('button', { name: 'Advanced RDF Editor' }).first().click({ timeout: 30000 });
  await expect(editor(page)).toContainText('name', { timeout: 30000 });
  await editor(page).click();
  await page.keyboard.press('ControlOrMeta+Home');
  // Not a comment: the page writes the yaml anew when it puts the checksum in, and drops those.
  await page.keyboard.type('version_comment: typed meanwhile\n');
  upload.end('send');

  const checksum = async () => createHash('sha256').update(await stagedText('notes.md')).digest('hex');
  await expect.poll(async () => (await stagedText('rdf.yaml')).includes(await checksum()), { timeout: 90000 }).toBe(true);
  await page.waitForTimeout(3000);
  await expect(editor(page)).toContainText('typed meanwhile');
});

test('a file that arrives during a save hides neither the save nor its failure', async ({ page }) => {
  test.setTimeout(240000);
  await openNotes(page);
  // Another file, not opened yet, whose text is held back.
  await putDraftFile('later.md', 'came later');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.getByText('notes.md', { exact: true }).first().click({ timeout: 90000 });
  await expect(editor(page)).toContainText('as stored', { timeout: 60000 });
  const upload = await holdUpload(page);
  let deliver = () => {};
  const delivered = new Promise<void>((resolve) => { deliver = resolve; });
  await page.route((url) => url.pathname.endsWith('/later.md'), async (route) => { await delivered; await route.continue(); });

  await editor(page).click();
  await page.keyboard.type('x');
  await save(page).click();
  await upload.started();
  await page.getByText('later.md', { exact: true }).first().click();
  await page.waitForTimeout(4500);
  await page.getByText('notes.md', { exact: true }).first().click();
  await expect(save(page), 'one save at a time').toBeDisabled();
  await expect(page.getByText('Saving changes...').first()).toBeVisible();

  await page.getByText('later.md', { exact: true }).first().click();
  upload.end('refuse');
  const failed = page.locator('span', { hasText: /^Error saving changes$/ });
  await expect(failed.first()).toBeVisible({ timeout: 20000 });
  deliver();
  await expect(editor(page)).toContainText('came later', { timeout: 30000 });
  await page.waitForTimeout(4000);
  await expect(failed.first()).toBeVisible();
});

/**
 * Stops calls for an upload address on their way to the server: as many as `lost.calls` says. With
 * `lost.reads` it holds that many reads of the record back instead, until `lost.deliver` is called.
 */
async function loseCalls(page: Page) {
  const lost = { calls: 0, seen: 0, reads: 0, held: 0, deliver: () => {} };
  const waiting: Array<() => void> = [];
  lost.deliver = () => waiting.splice(0).forEach((send) => send());
  await page.routeWebSocket(/.*/, (browser) => {
    const server = browser.connectToServer();
    browser.onMessage((message) => {
      if (lost.reads > 0 && /(artifact-manager[.:][\w.]*|services\.[\w-]+)\.read\b/.test(Buffer.from(message as any).toString('latin1'))) {
        lost.reads -= 1;
        lost.held += 1;
        waiting.push(() => server.send(message));
        return;
      }
      if (lost.calls > 0 && Buffer.from(message as any).includes('put_file')) {
        lost.calls -= 1;
        lost.seen += 1;
        return;
      }
      server.send(message);
    });
  });
  return lost;
}

test('a save whose call to the server is lost is made again', async ({ page }) => {
  test.setTimeout(240000);
  const lost = await loseCalls(page);
  await openNotes(page);
  await page.keyboard.type('again ');
  lost.calls = 1;
  await save(page).click();
  await expect(page.getByText('Changes saved').first()).toBeVisible({ timeout: 60000 });
  expect(lost.seen, 'a call was lost').toBe(1);
  expect(await stagedText('notes.md')).toContain('again ');
});

test('a save that gets no answer at all ends with a message, and can be pressed again', async ({ page }) => {
  test.setTimeout(300000);
  const lost = await loseCalls(page);
  await openNotes(page);
  await page.keyboard.type('later ');
  lost.calls = Infinity;
  await save(page).click();
  await expect(page.getByText('The server did not answer', { exact: false }).first()).toBeVisible({ timeout: 100000 });
  expect(lost.seen, 'calls were lost').toBeGreaterThan(0);
  await expect(editor(page)).toContainText('later ');
  await expect(save(page)).toBeEnabled();

  lost.calls = 0;
  await page.getByRole('button', { name: 'Dismiss' }).click();
  await save(page).click();
  await expect(page.getByText('Changes saved').first()).toBeVisible({ timeout: 60000 });
  expect(await stagedText('notes.md')).toContain('later ');
});

test('a try that was given up writes nothing any more when it is answered after all', async ({ page }) => {
  test.setTimeout(240000);
  const lost = await loseCalls(page);
  await openNotes(page);
  await page.keyboard.type('first ');
  lost.reads = 1;
  await save(page).click();
  await expect(page.getByText('Changes saved').first()).toBeVisible({ timeout: 60000 });
  expect(lost.held, 'a read was held back').toBe(1);
  await editor(page).click();
  await page.keyboard.type('second ');
  await expect(save(page)).toBeEnabled({ timeout: 20000 });
  await save(page).click();
  await expect.poll(() => stagedText('notes.md'), { timeout: 60000 }).toContain('second ');
  await expect(page.getByText('Changes saved').first()).toBeVisible({ timeout: 60000 });
  const checksum = async () => createHash('sha256').update(await stagedText('notes.md')).digest('hex');
  await expect.poll(async () => (await readDraft()).manifest.file_sha256['notes.md'], { timeout: 30000 }).toBe(await checksum());

  lost.deliver();
  await page.waitForTimeout(15000);
  expect((await readDraft()).manifest.file_sha256['notes.md'], 'the checksum is still the one of the stored text').toBe(await checksum());
});
