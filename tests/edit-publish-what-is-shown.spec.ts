/**
 * What this file covers: a publish from edit mode sends exactly what the page shows, and undo takes back
 * every kind of change. Each case is a way in which an edit was lost, or published wrongly, while the page
 * said that all was well.
 *
 * SIDE EFFECTS: every case makes one small model in the workspace of the signed-in account and deletes it
 * again, also after a failure. Nothing is written into a collection.
 *
 * Needs a dev server and HYPHA_TOKEN, see edit-discard-save.spec.ts.
 */
import { test, expect, Page } from '@playwright/test';
import { createHash } from 'crypto';
import { BASE_URL } from './baseUrl';
import { HYPHA_URL } from './hyphaUrl';

const TOKEN = process.env.HYPHA_TOKEN || '';
/** A login of a second account, for the one case that needs it. */
const OTHER_TOKEN = process.env.HYPHA_TOKEN_OTHER || '';
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

test.skip(!TOKEN, 'HYPHA_TOKEN is not set, and this spec makes a real model');
test.setTimeout(240000);

let model = '';

/** Runs in the page, with its own connection to the server. */
const onServer = <T,>(page: Page, work: (am: any, args: any) => Promise<T>, args: Record<string, unknown> = {}): Promise<T> =>
  page.evaluate(
    // eslint-disable-next-line no-new-func
    ({ source, args: given }) => new Function(`return (${source})`)()((window as any).__hyphaStore.getState().artifactManager, given),
    { source: work.toString(), args: { id: model, ...args } },
  ) as Promise<T>;

const publishFiles = (page: Page, files: Record<string, string>, more: Record<string, unknown> = {}) =>
  onServer(page, async (am, { id, files: sent, more: record }) => {
    const { manifest } = await am.read({ artifact_id: id, _rkwargs: true });
    await am.edit({ artifact_id: id, manifest: { ...manifest, ...record }, stage: true, _rkwargs: true });
    for (const [file_path, body] of Object.entries(sent)) {
      const put = await fetch(await am.put_file({ artifact_id: id, file_path, _rkwargs: true }), { method: 'PUT', body: body as string });
      if (!put.ok) throw new Error(`${file_path}: ${put.status}`);
    }
    await am.commit({ artifact_id: id, _rkwargs: true });
  }, { files, more });

/** The text of a file as everybody gets it, or null when it is not there. */
const published = (page: Page, file_path: string, version?: string) => onServer(page, async (am, { id, ...rest }) => {
  try {
    const response = await fetch(await am.get_file({ artifact_id: id, ...rest, _rkwargs: true }));
    return response.ok ? await response.text() : null;
  } catch {
    return null;
  }
}, { file_path, ...(version ? { version } : {}) });

const record = (page: Page) => onServer(page, (am, { id }) => am.read({ artifact_id: id, _rkwargs: true })) as Promise<any>;
const versions = async (page: Page) => (await record(page)).versions.map((v: any) => String(v.version));

/** Every file of a version with its text, those in folders too. */
const everyFile = (page: Page, version: string) => onServer(page, async (am, { id, version: at }) => {
  const files: Record<string, string> = {};
  const folders = [''];
  while (folders.length > 0) {
    const folder = folders.pop() as string;
    const entries = await am.list_files({ artifact_id: id, version: at, ...(folder ? { dir_path: folder } : {}), _rkwargs: true });
    for (const { name, type } of entries) {
      const path = folder ? `${folder}/${name}` : name;
      if (type === 'directory') folders.push(path);
      else files[path] = await (await fetch(await am.get_file({ artifact_id: id, file_path: path, version: at, _rkwargs: true }))).text();
    }
  }
  return files;
}, { version }) as Promise<Record<string, string>>;

const yamlOf = (more: string[] = [], version = '0.1.0', name = 'as it was') =>
  [`id: ${model.split('/').pop()}`, `name: ${name}`, 'type: generic', `version: ${version}`, ...more, ''].join('\n');

/** The line above the buttons of a model that is ready to edit: nothing changed yet, and no draft waiting. */
const unchanged = (page: Page) => page.getByTestId('published-last-updated');
/** The same line, also with changes, on a draft, and where nothing can be changed. */
const anyNotice = (page: Page) => unchanged(page).or(page.getByTestId('edit-notice'));
const isOpen = (page: Page) => expect(anyNotice(page)).toBeVisible({ timeout: 60000 });
const publishButton = (page: Page) => page.getByRole('button', { name: 'Publish', exact: true });
const dialog = (page: Page) => page.getByTestId('publish-confirm-dialog');
const editor = (page: Page) => page.locator('.monaco-editor .view-lines').first();
const fileRow = (page: Page, name: string) => page.getByTitle(name, { exact: true }).first();

async function signIn(page: Page) {
  await page.waitForFunction(() => !!(window as any).__hyphaStore, null, { timeout: 60000 });
  await page.evaluate(({ server_url, token }) => (window as any).__hyphaStore.getState().connect({ server_url, token }), { server_url: HYPHA_URL, token: TOKEN });
}

/** Loads the page anew, at the address of edit mode. */
async function reopen(page: Page) {
  await page.reload();
  await signIn(page);
  await open(page, '/stage');
  await isOpen(page);
}

/** Makes the model and opens it for editing. `files` may use the id of the model. */
async function edit(page: Page, files: () => Record<string, string>, more: Record<string, unknown> = {}) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${BASE_URL}/`);
  await signIn(page);
  model = await onServer(page, async (am, { alias }) => (await am.create({
    alias, type: 'generic', manifest: { name: 'as it was', description: 'made and deleted by a test', version: '0.1.0' }, stage: true, _rkwargs: true,
  })).id, { alias: `edit-shown-e2e-${Date.now()}` });
  await publishFiles(page, { 'notes.txt': 'NOTES', 'keep.txt': 'KEEP', 'rdf.yaml': yamlOf(), ...files() }, more);
  await open(page);
  await isOpen(page);
}

const open = (page: Page, stage = '') => page.evaluate((hash) => { window.location.hash = hash; }, `/edit/${encodeURIComponent(model)}${stage}`);

async function select(page: Page, name: string, shows: string) {
  await fileRow(page, name).click({ timeout: 60000 });
  await expect(editor(page)).toContainText(shows, { timeout: 60000 });
}

/** Types at the end of the open file, about as fast as a person. */
async function typeAtEnd(page: Page, text: string) {
  await editor(page).click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type(text, { delay: 60 });
}

async function give(page: Page, name: string, text: string, replaces = false) {
  await page.locator('input[type="file"][aria-label="Upload files"]').first()
    .setInputFiles({ name, mimeType: '', buffer: Buffer.from(text) });
  if (replaces) await page.getByRole('button', { name: 'Overwrite' }).click({ timeout: 30000 });
}

/** Gives a new file and waits until it is in the list. */
async function add(page: Page, name: string, text: string) {
  await give(page, name, text);
  await expect(fileRow(page, name).getByText('adding', { exact: true })).toBeVisible({ timeout: 60000 });
}

async function deleteFile(page: Page, name: string) {
  await fileRow(page, name).getByRole('button', { name: 'Delete file' }).click({ force: true, timeout: 60000 });
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
}

/** Prepares a new version on the server with every file in it, as a program may do, and opens it. */
async function prepareNewVersion(page: Page) {
  const [last] = (await versions(page)).slice(-1);
  const all = await everyFile(page, last);
  await onServer(page, async (am, { id, files }) => {
    const { manifest } = await am.read({ artifact_id: id, _rkwargs: true });
    await am.edit({ artifact_id: id, manifest, stage: true, version: 'new', _rkwargs: true });
    for (const [file_path, body] of Object.entries(files)) {
      const put = await fetch(await am.put_file({ artifact_id: id, file_path, _rkwargs: true }), { method: 'PUT', body: body as string });
      if (!put.ok) throw new Error(`${file_path}: ${put.status}`);
    }
  }, { files: all });
  await page.evaluate(() => { window.location.hash = '/about'; });
  await expect(publishButton(page)).toHaveCount(0, { timeout: 30000 });
  await open(page);
  await expect(publishButton(page)).toBeVisible({ timeout: 90000 });
}

/** Refuses the uploads of one file until the returned function is called. */
async function refuseUpload(page: Page, name: string) {
  const isIt = (url: URL) => url.pathname.endsWith(`/${name}`);
  await page.route(isIt, (route) => (route.request().method() === 'PUT'
    ? route.fulfill({ status: 400, headers: { 'access-control-allow-origin': '*' }, body: 'no' }) : route.continue()));
  return () => page.unroute(isIt);
}

/** Holds back what the page sends to the server, for `delay` milliseconds. */
async function slowLine(page: Page) {
  const line = { delay: 0 };
  await page.routeWebSocket(/.*/, (browser) => {
    const server = browser.connectToServer();
    browser.onMessage((message) => {
      if (line.delay > 0) setTimeout(() => server.send(message), line.delay);
      else server.send(message);
    });
  });
  return line;
}

/** Another small model of the same account, and how to go to it without loading the page anew. */
async function goToAnotherModel(page: Page, thenThere: () => Promise<void>, files: Record<string, string> = {}) {
  const other = await onServer(page, async (am, { alias, files: all }) => {
    const { id } = await am.create({ alias, type: 'generic', manifest: { name: 'the other one' }, stage: true, _rkwargs: true });
    for (const [file_path, body] of Object.entries(all)) {
      await fetch(await am.put_file({ artifact_id: id, file_path, _rkwargs: true }), { method: 'PUT', body: body as string });
    }
    await am.commit({ artifact_id: id, _rkwargs: true });
    return id;
  }, { alias: `edit-shown-e2e-other-${Date.now()}`, files: { 'other.txt': 'x', ...files } });
  try {
    await page.evaluate((hash) => { window.location.hash = hash; }, `/edit/${encodeURIComponent(other)}`);
    await expect(fileRow(page, 'other.txt')).toBeVisible({ timeout: 60000 });
    await thenThere();
  } finally {
    await onServer(page, (am, { other: id }) => am.delete({ artifact_id: id, delete_files: true, _rkwargs: true }), { other });
  }
}

/** Lets the last step of the next publish fail, the one that makes it public. */
async function breakOffAtTheEnd(page: Page) {
  await page.evaluate(() => {
    const store = (window as any).__hyphaStore;
    const real = store.getState().artifactManager;
    let left = 1;
    store.setState({ artifactManager: { ...real, commit: (...args: any[]) => (left-- > 0 ? Promise.reject(new Error('ValueError: made up by a test')) : real.commit(...args)) } });
  });
}

/** Reading a piece of a file takes long, as all pieces of several gigabytes do. */
async function readFilesSlowly(page: Page) {
  await page.evaluate(() => {
    const wait = () => new Promise<void>((done) => { setTimeout(done, 8000); });
    const { arrayBuffer } = Blob.prototype;
    Blob.prototype.arrayBuffer = async function slow() { await wait(); return arrayBuffer.call(this); };
    const { readAsArrayBuffer } = FileReader.prototype;
    FileReader.prototype.readAsArrayBuffer = function slow(blob: Blob) { void wait().then(() => readAsArrayBuffer.call(this, blob)); };
  });
}

async function publish(page: Page) {
  await publishButton(page).click();
  await page.getByTestId('publish-version-confirm').click({ timeout: 60000 });
  await expect(unchanged(page)).toBeVisible({ timeout: 120000 });
}

test.afterEach(async ({ page }) => {
  if (!model) return;
  await page.unrouteAll({ behavior: 'ignoreErrors' });
  // A case may have ended as somebody else.
  await signIn(page);
  await onServer(page, (am, { id }) => am.delete({ artifact_id: id, delete_files: true, _rkwargs: true }));
  console.log(`deleted ${model}`);
  model = '';
});

test('undo takes back typed text and a deleted file, and redo brings both again', async ({ page }) => {
  await edit(page, () => ({}));
  await deleteFile(page, 'keep.txt');
  await expect(page.getByText('removing', { exact: true })).toBeVisible();
  await select(page, 'notes.txt', 'NOTES');
  const typed = ' one two three and then some more of it, longer than fifty characters in all';
  await typeAtEnd(page, typed);
  await expect(editor(page)).toContainText('in all');

  // The cursor is in the editor. Everything goes back one step after the other.
  for (let i = 0; i < 40 && await page.getByText('removing', { exact: true }).count() > 0; i += 1) {
    await page.keyboard.press('ControlOrMeta+z');
    await page.waitForTimeout(150);
  }
  await expect(page.getByText('removing', { exact: true })).toHaveCount(0);
  await expect(editor(page)).toHaveText('NOTES');
  await expect(page.getByText('edited', { exact: true })).toHaveCount(0);

  for (let i = 0; i < 40 && !(await editor(page).innerText()).includes('all'); i += 1) {
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await page.waitForTimeout(150);
  }
  await publish(page);
  expect(await published(page, 'notes.txt')).toBe(`NOTES${typed}`);
  expect(await published(page, 'keep.txt')).toBeNull();
});

test('undo works in the yaml editor too, and a yaml that is not valid is not published', async ({ page }) => {
  await edit(page, () => ({}));
  await fileRow(page, 'rdf.yaml').click();
  await page.getByRole('button', { name: 'Advanced RDF Editor' }).first().click({ timeout: 60000 });
  await expect(editor(page)).toContainText('as it was', { timeout: 60000 });
  await typeAtEnd(page, 'name: a second one');
  await publishButton(page).click();
  await expect(page.getByText('Invalid YAML format').first()).toBeVisible({ timeout: 60000 });
  await expect(dialog(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await editor(page).click();
  for (let i = 0; i < 20 && await page.getByText('edited', { exact: true }).count() > 0; i += 1) {
    await page.keyboard.press('ControlOrMeta+z');
    await page.waitForTimeout(150);
  }
  await expect(page.getByText('edited', { exact: true })).toHaveCount(0);
  await expect(editor(page)).not.toContainText('second');
});

test('a deleted folder goes with everything in it, and nothing else does', async ({ page }) => {
  await edit(page, () => ({ 'folder/deep.txt': 'DEEP', 'folder/in/deeper.txt': 'DEEPER', 'folder2/stays.txt': 'STAYS' }));
  await deleteFile(page, 'folder');
  await publishButton(page).click();
  await expect(page.getByTestId('review-summary')).toContainText('2 files changed', { timeout: 60000 });
  await expect(page.locator('[data-testid="review-file"][data-path="folder/deep.txt"]')).toContainText('Removed');
  await expect(page.locator('[data-testid="review-file"][data-path="folder/in/deeper.txt"]')).toContainText('Removed');
  await page.getByTestId('publish-version-confirm').click();
  await expect(unchanged(page)).toBeVisible({ timeout: 120000 });
  expect(await published(page, 'folder/deep.txt')).toBeNull();
  expect(await published(page, 'folder/in/deeper.txt')).toBeNull();
  expect(await published(page, 'folder2/stays.txt')).toBe('STAYS');
});

test('a yaml given as a file counts like a typed one: version, name, and the checksums of other changes', async ({ page }) => {
  const named = (checksum: string) => ['documentation:', '  source: keep.txt', `  sha256: ${checksum}`];
  await edit(page, () => ({ 'rdf.yaml': yamlOf(named(sha256('KEEP'))), 'folder/deep.txt': 'DEEP' }));
  const [before] = await versions(page);
  const cited = await everyFile(page, before);
  await select(page, 'keep.txt', 'KEEP');
  await typeAtEnd(page, ' CHANGED');
  await give(page, 'rdf.yaml', yamlOf(named(sha256('KEEP')), '0.2.0', 'from a file'), true);
  await publishButton(page).click();
  await expect(page.getByTestId('publish-version-title')).toHaveText('Publish a new model version?', { timeout: 60000 });
  await page.getByTestId('publish-version-confirm').click();
  await expect(unchanged(page)).toBeVisible({ timeout: 120000 });

  expect(await versions(page)).toEqual([before, '0.2.0']);
  const { manifest } = await record(page);
  expect(manifest.name).toBe('from a file');
  expect(manifest.version).toBe('0.2.0');
  const yaml = await published(page, 'rdf.yaml');
  expect(yaml).toContain('from a file');
  expect(yaml).toContain(sha256('KEEP CHANGED'));
  expect(await published(page, 'keep.txt')).toBe('KEEP CHANGED');
  expect(await published(page, 'folder/deep.txt')).toBe('DEEP');
  expect(await published(page, 'keep.txt', before)).toBe('KEEP');
  expect(await everyFile(page, before), 'the version people have cited').toEqual(cited);
});

test('a yaml that points to new weights asks for a new version, and a lower one is said to be lower', async ({ page }) => {
  const weights = (source: string) => ['weights:', '  onnx:', `    source: ${source}`];
  await edit(page, () => ({ 'rdf.yaml': yamlOf(weights('weights.onnx')), 'weights.onnx': 'W1' }));
  await add(page, 'weights2.onnx', 'W2');
  await expect(page.getByText('adding', { exact: true })).toBeVisible();
  await give(page, 'rdf.yaml', yamlOf(weights('weights2.onnx')), true);
  await publishButton(page).click();
  await expect(page.getByTestId('publish-version-title')).toHaveText('Publish these changes?', { timeout: 60000 });
  await expect(page.getByTestId('publish-changes-list')).toContainText('weights2.onnx');
  await expect(page.getByTestId('publish-version-caution')).toHaveText('The weights have changed, so this model needs a higher version number. We recommend a new major version, for example 1.0.0.');
  await expect(page.getByTestId('publish-version-confirm')).toBeDisabled();
  await page.getByTestId('publish-version-cancel').click();

  await give(page, 'rdf.yaml', yamlOf(weights('weights2.onnx'), '0.0.9'), true);
  await publishButton(page).click();
  await expect(page.getByTestId('publish-version-caution')).toContainText('LOWER than version 0.1.0', { timeout: 60000 });
  await expect(page.getByTestId('publish-version-confirm'), 'a lower one is allowed').toBeEnabled();
  await page.getByTestId('publish-version-cancel').click();
  expect(await published(page, 'weights2.onnx')).toBeNull();
});

for (const how of ['the same version', 'a new version'] as const) {
  test(`opened by its address, edit mode still sees that somebody else published ${how}`, async ({ page }) => {
    await edit(page, () => ({}));
    await reopen(page);
    await select(page, 'notes.txt', 'NOTES');
    await typeAtEnd(page, ' MINE');
    await page.waitForTimeout(1500);
    if (how === 'the same version') await publishFiles(page, { 'notes.txt': 'THEIRS' });
    else {
      await onServer(page, async (am, { id }) => {
        await am.edit({ artifact_id: id, stage: true, version: 'new', _rkwargs: true });
        await fetch(await am.put_file({ artifact_id: id, file_path: 'notes.txt', _rkwargs: true }), { method: 'PUT', body: 'THEIRS' });
        await am.commit({ artifact_id: id, _rkwargs: true });
      });
    }
    await publishButton(page).click();
    await expect(page.getByText('This model changed since you started editing', { exact: false })).toBeVisible({ timeout: 60000 });
    await expect(dialog(page)).toHaveCount(0);
    expect(await published(page, 'notes.txt')).toBe('THEIRS');
  });
}

test('a version prepared elsewhere can be edited and published', async ({ page }) => {
  await edit(page, () => ({ 'folder/deep.txt': 'DEEP' }));
  const [before] = await versions(page);
  const cited = await everyFile(page, before);
  await prepareNewVersion(page);
  // Somebody works on the prepared version by other means as well.
  await onServer(page, async (am, { id }) => {
    for (const [file_path, body] of [['keep.txt', 'PREPARED'], ['prepared.txt', 'MORE']]) {
      await fetch(await am.put_file({ artifact_id: id, file_path, _rkwargs: true }), { method: 'PUT', body });
    }
  });
  await select(page, 'notes.txt', 'NOTES');
  await typeAtEnd(page, ' NEW');
  await publishButton(page).click();
  await expect(page.getByText('You are preparing a new version', { exact: false })).toBeVisible({ timeout: 60000 });
  await give(page, 'rdf.yaml', yamlOf([], '0.2.0'), true);
  await publish(page);
  expect(await versions(page)).toEqual([before, '0.2.0']);
  expect(await published(page, 'keep.txt'), 'what was put into the prepared version stays in it').toBe('PREPARED');
  expect(await published(page, 'prepared.txt')).toBe('MORE');
  expect(await published(page, 'keep.txt', before)).toBe('KEEP');
  expect(await published(page, 'notes.txt')).toBe('NOTES NEW');
  expect(await published(page, 'notes.txt', before)).toBe('NOTES');
  expect(await published(page, 'folder/deep.txt')).toBe('DEEP');
  expect(await everyFile(page, before), 'the version people have cited').toEqual(cited);
});

test('a publish that fails keeps the prepared version, and the next one still leaves the old version alone', async ({ page }) => {
  await edit(page, () => ({}));
  const [before] = await versions(page);
  const cited = await everyFile(page, before);
  const oldYaml = await published(page, 'rdf.yaml');
  await prepareNewVersion(page);
  await onServer(page, async (am, { id }) => {
    await fetch(await am.put_file({ artifact_id: id, file_path: 'prepared.txt', _rkwargs: true }), { method: 'PUT', body: 'MORE' });
  });
  await deleteFile(page, 'keep.txt');
  await select(page, 'notes.txt', 'NOTES');
  await typeAtEnd(page, ' NEW');
  await give(page, 'rdf.yaml', yamlOf([], '0.2.0'), true);
  const allow = await refuseUpload(page, 'notes.txt');
  await publishButton(page).click();
  await expect(page.getByTestId('publish-had-unpublished')).toContainText('everything that is in it', { timeout: 60000 });
  await page.getByTestId('publish-version-confirm').click();
  await expect(page.getByText('The version you are preparing is still there', { exact: false })).toBeVisible({ timeout: 120000 });
  expect(await published(page, 'prepared.txt', 'stage')).toBe('MORE');
  expect(await versions(page)).toEqual([before]);

  await allow();
  await publish(page);
  expect(await versions(page)).toEqual([before, '0.2.0']);
  expect(await published(page, 'notes.txt')).toBe('NOTES NEW');
  expect(await published(page, 'prepared.txt')).toBe('MORE');
  expect(await published(page, 'keep.txt')).toBeNull();
  expect(await published(page, 'notes.txt', before), 'the version people have cited').toBe('NOTES');
  expect(await published(page, 'keep.txt', before)).toBe('KEEP');
  expect(await published(page, 'rdf.yaml', before)).toBe(oldYaml);
  expect(await everyFile(page, before), 'the version people have cited').toEqual(cited);
});

test('a file that is gone from the prepared version already is not taken from the published one', async ({ page }) => {
  await edit(page, () => ({ 'other.txt': 'OTHER' }));
  const [before] = await versions(page);
  const cited = await everyFile(page, before);
  await prepareNewVersion(page);
  await deleteFile(page, 'keep.txt');
  await deleteFile(page, 'other.txt');
  await give(page, 'rdf.yaml', yamlOf([], '0.2.0'), true);
  // The server deletes the first one, and its answer is lost.
  await page.evaluate(() => {
    const store = (window as any).__hyphaStore;
    const real = store.getState().artifactManager;
    let lost = false;
    store.setState({
      artifactManager: {
        ...real,
        remove_file: async (args: any) => {
          const answer = await real.remove_file(args);
          if (lost) return answer;
          lost = true;
          throw new Error('ValueError: made up by a test');
        },
      },
    });
  });
  await publishButton(page).click();
  await page.getByTestId('publish-version-confirm').click({ timeout: 60000 });
  await expect(page.getByText('The version you are preparing is still there', { exact: false })).toBeVisible({ timeout: 120000 });

  // The other one is deleted by somebody else, after this page has looked and before it publishes.
  await publishButton(page).click();
  await expect(page.getByTestId('publish-version-confirm')).toBeVisible({ timeout: 60000 });
  await onServer(page, (am, { id }) => am.remove_file({ artifact_id: id, file_path: 'other.txt', _rkwargs: true }));
  await page.getByTestId('publish-version-confirm').click();
  await expect(unchanged(page)).toBeVisible({ timeout: 120000 });
  expect(await versions(page)).toEqual([before, '0.2.0']);
  expect(await everyFile(page, before), 'the version people have cited').toEqual(cited);
  expect(Object.keys(await everyFile(page, '0.2.0')).sort()).toEqual(['notes.txt', 'rdf.yaml']);
});

for (const how of ['discarded', 'published', 'discarded and prepared again'] as const) {
  test(`a prepared version that is ${how} elsewhere while the question is open: nothing is published`, async ({ page }) => {
    await edit(page, () => ({}));
    const [before] = await versions(page);
    const cited = await everyFile(page, before);
    await prepareNewVersion(page);
    await deleteFile(page, 'keep.txt');
    await select(page, 'notes.txt', 'NOTES');
    await typeAtEnd(page, ' NEW');
    await give(page, 'rdf.yaml', yamlOf([], '0.2.0'), true);
    await publishButton(page).click();
    await expect(page.getByTestId('publish-version-confirm')).toBeVisible({ timeout: 60000 });
    await onServer(page, async (am, { id, how: what }) => {
      if (what === 'published') await am.commit({ artifact_id: id, version: '0.1.5', _rkwargs: true });
      else await am.discard({ artifact_id: id, _rkwargs: true });
      if (what === 'discarded and prepared again') await am.edit({ artifact_id: id, stage: true, version: 'new', _rkwargs: true });
    }, { how });
    await page.getByTestId('publish-version-confirm').click();
    await expect(page.getByText('changed elsewhere, so nothing was published', { exact: false })).toBeVisible({ timeout: 60000 });
    expect(await versions(page)).toEqual(how === 'published' ? [before, '0.1.5'] : [before]);
    expect(await everyFile(page, before), 'the version people have cited').toEqual(cited);
    await expect(editor(page), 'the edit is still on the page').toContainText('NOTES NEW');
  });
}

test('a prepared version that is discarded elsewhere during the checksums: nothing is published', async ({ page }) => {
  await edit(page, () => ({}));
  const [before] = await versions(page);
  const cited = await everyFile(page, before);
  await prepareNewVersion(page);
  await deleteFile(page, 'keep.txt');
  await add(page, 'large.bin', 'as if it were large');
  await give(page, 'rdf.yaml', yamlOf([], '0.2.0'), true);
  await readFilesSlowly(page);
  await publishButton(page).click();
  await page.getByTestId('publish-version-confirm').click({ timeout: 60000 });
  await expect(page.getByText('Calculating checksum for large.bin', { exact: false })).toBeVisible({ timeout: 30000 });
  await onServer(page, (am, { id }) => am.discard({ artifact_id: id, _rkwargs: true }));
  expect(await page.getByText('Calculating checksum for large.bin', { exact: false }).count(), 'still during the checksum').toBeGreaterThan(0);
  // Either it says why it stopped, or it is through.
  await expect(page.getByText('changed elsewhere, so nothing was published', { exact: false }).or(unchanged(page)).first())
    .toBeVisible({ timeout: 90000 });
  expect(await everyFile(page, before), 'the version people have cited').toEqual(cited);
  await expect(page.getByText('changed elsewhere, so nothing was published', { exact: false })).toBeVisible();
});

for (const [where, file, theirs] of [
  ['a prepared version', 'rdf.yaml', 'yaml'], ['a prepared version', 'notes.txt', 'THEIRS'], ['the published version', 'folder/deep.txt', 'THEIRS'],
]) {
  test(`${file} of ${where} is changed elsewhere during the checksums: nothing is published`, async ({ page }) => {
    await edit(page, () => ({ 'folder/deep.txt': 'DEEP' }));
    const [before] = await versions(page);
    const isPrepared = where === 'a prepared version';
    if (isPrepared) {
      await prepareNewVersion(page);
      await give(page, 'rdf.yaml', yamlOf([], '0.2.0'), true);
    }
    await add(page, 'large.bin', 'as if it were large');
    await readFilesSlowly(page);
    await publishButton(page).click();
    await page.getByTestId('publish-version-confirm').click({ timeout: 60000 });
    await expect(page.getByText('Calculating checksum for large.bin', { exact: false })).toBeVisible({ timeout: 30000 });
    const text = theirs === 'yaml' ? yamlOf([], '0.1.0', 'named elsewhere') : theirs;
    await onServer(page, async (am, { id, file_path, body, stage }) => {
      if (stage) await am.edit({ artifact_id: id, stage: true, _rkwargs: true });
      await fetch(await am.put_file({ artifact_id: id, file_path, _rkwargs: true }), { method: 'PUT', body });
      if (stage) await am.commit({ artifact_id: id, _rkwargs: true });
    }, { file_path: file, body: text, stage: !isPrepared });
    await expect(page.getByText(`${file} was changed elsewhere, so nothing was published`, { exact: false }).or(unchanged(page)).first())
      .toBeVisible({ timeout: 90000 });
    expect(await published(page, file, isPrepared ? 'stage' : before), 'their work').toBe(text);
    expect(await versions(page)).toEqual([before]);
    expect(await published(page, 'large.bin')).toBeNull();
  });
}

test('somebody else publishes while the question is open: their work is not overwritten', async ({ page }) => {
  await edit(page, () => ({}));
  await select(page, 'notes.txt', 'NOTES');
  await typeAtEnd(page, ' MINE');
  await page.waitForTimeout(1500);
  await publishButton(page).click();
  await expect(page.getByTestId('publish-version-confirm')).toBeVisible({ timeout: 60000 });
  await publishFiles(page, { 'notes.txt': 'THEIRS' });
  await page.getByTestId('publish-version-confirm').click();
  await expect(page.getByText('This model changed since you started editing', { exact: false })).toBeVisible({ timeout: 60000 });
  expect(await published(page, 'notes.txt')).toBe('THEIRS');
});

test('a version that was prepared elsewhere gets the name and the record its yaml says', async ({ page }) => {
  await edit(page, () => ({}));
  const [before] = await versions(page);
  const cited = await everyFile(page, before);
  await prepareNewVersion(page);
  const putYaml = (body: string) => onServer(page, async (am, { id, body: text }) => {
    await fetch(await am.put_file({ artifact_id: id, file_path: 'rdf.yaml', _rkwargs: true }), { method: 'PUT', body: text });
  }, { body });
  await fileRow(page, 'rdf.yaml').click();
  await expect(page.getByLabel('Version')).toHaveValue('0.1.0', { timeout: 60000 });
  await page.waitForTimeout(3000);
  await putYaml(yamlOf([], '0.2.0', 'named elsewhere'));
  // This page has read the yaml that was there before.
  await publishButton(page).click();
  await expect(page.getByText('was changed elsewhere, so nothing was published', { exact: false })).toBeVisible({ timeout: 60000 });
  await expect(dialog(page)).toHaveCount(0);

  await reopen(page);
  await expect(page.getByLabel('Version')).toHaveValue('0.2.0', { timeout: 60000 });
  await publishButton(page).click();
  await expect(page.getByTestId('publish-version-confirm')).toHaveText('Publish version 0.2.0', { timeout: 60000 });
  await page.getByTestId('publish-version-confirm').click();
  await expect(unchanged(page)).toBeVisible({ timeout: 120000 });
  expect(await versions(page)).toEqual([before, '0.2.0']);
  const { manifest } = await record(page);
  expect(manifest.version).toBe('0.2.0');
  expect(manifest.name).toBe('named elsewhere');
  expect(await published(page, 'keep.txt')).toBe('KEEP');
  expect(await published(page, 'rdf.yaml', before)).toBe(yamlOf());
  expect(await everyFile(page, before), 'the version people have cited').toEqual(cited);
});

test('a publish that breaks off after its yaml was sent can be tried again', async ({ page }) => {
  await edit(page, () => ({}));
  const [before] = await versions(page);
  const cited = await everyFile(page, before);
  await prepareNewVersion(page);
  await give(page, 'rdf.yaml', yamlOf([], '0.2.0'), true);
  await breakOffAtTheEnd(page);
  await publishButton(page).click();
  await page.getByTestId('publish-version-confirm').click({ timeout: 60000 });
  await expect(page.getByText('The version you are preparing is still there', { exact: false })).toBeVisible({ timeout: 120000 });
  await publish(page);
  expect(await versions(page)).toEqual([before, '0.2.0']);
  expect(await everyFile(page, before), 'the version people have cited').toEqual(cited);
});

test('a refusal does not say that anything is published, also with unpublished changes from elsewhere', async ({ page }) => {
  const weights = (source: string) => ['weights:', '  onnx:', `    source: ${source}`];
  await edit(page, () => ({ 'rdf.yaml': yamlOf(weights('weights.onnx')), 'weights.onnx': 'W1' }));
  await onServer(page, async (am, { id }) => {
    const { manifest } = await am.read({ artifact_id: id, _rkwargs: true });
    await am.edit({ artifact_id: id, manifest: { ...manifest, description: 'changed elsewhere' }, stage: true, _rkwargs: true });
  });
  await reopen(page);
  await add(page, 'weights2.onnx', 'W2');
  await give(page, 'rdf.yaml', yamlOf(weights('weights2.onnx')), true);
  await publishButton(page).click();
  await expect(page.getByTestId('publish-version-title')).toBeVisible({ timeout: 60000 });
  await expect(page.getByTestId('publish-version-confirm')).toBeDisabled();
  await expect(page.getByTestId('publish-had-unpublished')).toBeVisible();
  await expect(dialog(page)).not.toContainText(/are published|cannot be undone/i);
});

test('the notice after a publish does not follow to another model', async ({ page }) => {
  await edit(page, () => ({}));
  await give(page, 'rdf.yaml', yamlOf([], '0.2.0'), true);
  await publish(page);
  await expect(page.getByTestId('published-last-updated')).toContainText('Version 0.2.0 is published');
  await goToAnotherModel(page, async () => {
    await expect(page.getByTestId('published-last-updated')).toHaveText(/^Version .*, last updated/);
  });
});

test('a failure of one model is not shown on another', async ({ page }) => {
  await edit(page, () => ({}));
  await give(page, 'bioimageio.yaml', yamlOf());
  const refusal = page.getByText('This model is described by rdf.yaml', { exact: false });
  await expect(refusal).toBeVisible({ timeout: 30000 });
  await goToAnotherModel(page, async () => {
    await page.waitForTimeout(3000);
    await expect(refusal).toHaveCount(0);
  });
});

/** Holds back the next file of this name until it is let go, and then answers as `end` says. The same file of another model goes on. */
async function holdBack(page: Page, name: string, end: 'fails' | 'works' | 'is old') {
  const held = { asked: '', letGo: () => {}, read: async () => {} };
  const free = new Promise<void>((done) => { held.letGo = done; });
  await page.route((url) => url.pathname.endsWith(`/${name}`) && (!held.asked || held.asked === url.pathname), async (route) => {
    // Only what is read.
    if (route.request().method() !== 'GET') return route.continue();
    // An old answer is one answer. Whoever asks after it gets the new one.
    if (end === 'is old' && held.asked) return route.continue();
    held.asked = new URL(route.request().url()).pathname;
    const old = end === 'is old' ? await route.fetch() : null;
    await free;
    if (old) await route.fulfill({ response: old });
    else if (end === 'works') await route.continue();
    else await route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: 'no' });
  });
  /** Lets it go, and waits until the page has the whole answer. */
  held.read = async () => {
    const answer = page.waitForEvent('requestfinished', { predicate: (request) => new URL(request.url()).pathname === held.asked, timeout: 30000 });
    held.letGo();
    await answer;
  };
  return held;
}

test('a file that fails to load after the change to another model is not reported there', async ({ page }) => {
  await edit(page, () => ({}));
  const held = await holdBack(page, 'notes.txt', 'fails');
  await fileRow(page, 'notes.txt').click();
  await expect.poll(() => held.asked, { timeout: 30000 }).not.toBe('');
  await goToAnotherModel(page, async () => {
    held.letGo();
    await page.waitForTimeout(2000);
    await expect(page.getByText('notes.txt could not be loaded')).toHaveCount(0);
  });
});

test('a file that loads after the change to another model is not shown as a file of that one', async ({ page }) => {
  await edit(page, () => ({}));
  const held = await holdBack(page, 'rdf.yaml', 'works');
  // Opened anew, so that its yaml is asked for again.
  await page.evaluate(() => { window.location.hash = '/about'; });
  await expect(publishButton(page)).toHaveCount(0, { timeout: 30000 });
  await open(page, '/stage');
  await expect.poll(() => held.asked, { timeout: 30000 }).not.toBe('');
  await goToAnotherModel(page, async () => {
    await expect(page.getByLabel('Version')).toHaveValue('9.9.9', { timeout: 60000 });
    await page.route((url) => url.pathname.endsWith('/other.txt'), (route) => route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: 'no' }));
    await fileRow(page, 'other.txt').click();
    const itsOwn = page.getByTitle('other.txt could not be loaded');
    await expect(itsOwn).toBeVisible({ timeout: 60000 });
    held.letGo();
    await page.waitForTimeout(2000);
    await expect(itsOwn).toBeVisible();
    await fileRow(page, 'rdf.yaml').click();
    await expect(page.getByLabel('Version')).toHaveValue('9.9.9');
  }, { 'rdf.yaml': yamlOf([], '9.9.9', 'the other one') });
});

test('changes to one model are not held for another', async ({ page }) => {
  await edit(page, () => ({}));
  await select(page, 'notes.txt', 'NOTES');
  await typeAtEnd(page, ' OF THE FIRST');
  await expect(publishButton(page)).toBeEnabled();
  await goToAnotherModel(page, async () => {
    await isOpen(page);
    await select(page, 'notes.txt', 'THEIRS');
    await expect(editor(page)).not.toContainText('OF THE FIRST');
    await select(page, 'other.txt', 'x');
    await typeAtEnd(page, 'y');
    await publishButton(page).click();
    await expect(page.getByTestId('publish-changes-list')).toContainText('other.txt', { timeout: 60000 });
    await expect(page.getByTestId('publish-changes-list')).not.toContainText('notes.txt');
  }, { 'notes.txt': 'THEIRS' });
});

test('a publish that ends after the change to another model does not lead back to the first one', async ({ page }) => {
  await edit(page, () => ({}));
  await page.evaluate((first) => {
    const store = (window as any).__hyphaStore;
    const real = store.getState().artifactManager;
    const held = { asked: false, ended: false, letGo: () => {} };
    const free = new Promise<void>((done) => { held.letGo = done; });
    (window as any).__held = held;
    store.setState({ artifactManager: { ...real, commit: async (args: any) => {
      if (args.artifact_id !== first) return real.commit(args);
      held.asked = true;
      await free;
      return real.commit(args).finally(() => { held.ended = true; });
    } } });
  }, model);
  const held = (name: 'asked' | 'ended') => page.evaluate((key) => (window as any).__held[key], name);
  await select(page, 'notes.txt', 'NOTES');
  await typeAtEnd(page, ' OF THE FIRST');
  await publishButton(page).click();
  await page.getByTestId('publish-version-confirm').click({ timeout: 60000 });
  await expect.poll(() => held('asked'), { timeout: 60000 }).toBe(true);
  await goToAnotherModel(page, async () => {
    await isOpen(page);
    await select(page, 'other.txt', 'x');
    await typeAtEnd(page, ' MINE');
    const here = page.url();
    await page.evaluate(() => (window as any).__held.letGo());
    await expect.poll(() => held('ended'), { timeout: 60000 }).toBe(true);
    await page.waitForTimeout(4000);
    expect(page.url()).toBe(here);
    await expect(editor(page)).toContainText('MINE');
  });
  expect(await published(page, 'notes.txt'), 'the first one is published all the same').toBe('NOTES OF THE FIRST');
});

test('a file that could not be loaded is not called that any more once it is', async ({ page }) => {
  await edit(page, () => ({}));
  const isIt = (url: URL) => url.pathname.endsWith('/notes.txt');
  await page.route(isIt, (route) => route.fulfill({ status: 503, headers: { 'access-control-allow-origin': '*' }, body: 'no' }));
  await fileRow(page, 'notes.txt').click();
  // The line above the buttons, not the notice in place of the file.
  const failure = page.getByTitle('notes.txt could not be loaded');
  await expect(failure).toBeVisible({ timeout: 60000 });
  await page.unroute(isIt);
  await page.evaluate(() => {
    const store = (window as any).__hyphaStore;
    store.setState({ artifactManager: { ...store.getState().artifactManager } });
  });
  await expect(editor(page)).toContainText('NOTES', { timeout: 60000 });
  await expect(failure).toHaveCount(0);
});

test('a published model offers no Save, neither before the first change nor after it', async ({ page }) => {
  await edit(page, () => ({}));
  await select(page, 'notes.txt', 'NOTES');
  await typeAtEnd(page, '!');
  await expect(publishButton(page)).toBeEnabled();
  await expect(page.getByRole('button', { name: /^Save/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Discard Changes' }).click();
  await page.getByRole('button', { name: 'Discard Changes' }).last().click();
  await expect(unchanged(page)).toBeEnabled({ timeout: 60000 });
  await select(page, 'notes.txt', 'NOTES');
  await expect(page.getByRole('button', { name: /^Save/ })).toHaveCount(0);
});

test('the open file is read again when the page loads its list again', async ({ page }) => {
  await edit(page, () => ({}));
  await expect(page.getByLabel('Version')).toHaveValue('0.1.0', { timeout: 60000 });
  await page.waitForTimeout(2000);
  await publishFiles(page, { 'rdf.yaml': yamlOf([], '0.3.0') });
  await page.evaluate(() => {
    const store = (window as any).__hyphaStore;
    store.setState({ artifactManager: { ...store.getState().artifactManager } });
  });
  await expect(page.getByLabel('Version')).toHaveValue('0.3.0', { timeout: 30000 });
});

test('the yaml editor stays open when the page loads its list again, and shows what is new', async ({ page }) => {
  await edit(page, () => ({ 'rdf.yaml': yamlOf(Array.from({ length: 80 }, (_, i) => `line_${i}: x`)) }));
  await expect(page.getByLabel('Version')).toHaveValue('0.1.0', { timeout: 60000 });
  await page.waitForTimeout(4000);
  await page.getByTestId('yaml-mode-button').click();
  await expect(editor(page)).toContainText('line_1', { timeout: 30000 });
  await editor(page).click();
  await page.keyboard.press('ControlOrMeta+End');
  await expect(editor(page)).toContainText('line_79');
  // The same editor, not another one that looks like it.
  await page.locator('.monaco-editor').first().evaluate((node) => { (node as any).isTheSame = true; });
  await publishFiles(page, { 'rdf.yaml': yamlOf([...Array.from({ length: 80 }, (_, i) => `line_${i}: x`), 'added_elsewhere: x']) });
  await page.evaluate(() => {
    const store = (window as any).__hyphaStore;
    store.setState({ artifactManager: { ...store.getState().artifactManager } });
  });
  await expect(editor(page)).toContainText('added_elsewhere', { timeout: 30000 });
  await expect(editor(page)).toContainText('line_79');
  expect(await page.locator('.monaco-editor').first().evaluate((node) => (node as any).isTheSame === true)).toBe(true);
  await typeAtEnd(page, '# typed after it');
  await expect(editor(page)).toContainText('typed after it');
});

/** Lets the page load its list again, as it does when its connection changes. */
const loadAgain = (page: Page) => page.evaluate(() => {
  const store = (window as any).__hyphaStore;
  store.setState({ artifactManager: { ...store.getState().artifactManager } });
});
const place = (page: Page) => page.evaluate(() => {
  const shown = (window as any).monaco.editor.getEditors().find((e: any) => e.getDomNode()?.isConnected);
  const { lineNumber, column } = shown.getPosition();
  return { lineNumber, column, top: shown.getScrollTop() };
});

for (const [name, openIt] of [
  ['rdf.yaml', (page: Page) => page.getByTestId('yaml-mode-button').click()],
  ['notes.txt', (page: Page) => fileRow(page, 'notes.txt').click()],
] as const) {
  test(`the caret stays where it was in ${name} when somebody else changed another line of it`, async ({ page }) => {
    const text = (first: string) => {
      const lines = Array.from({ length: 80 }, (_, i) => `line_${i}: x`);
      return name === 'rdf.yaml' ? yamlOf([`first: ${first}`, ...lines]) : [`first: ${first}`, ...lines].join('\n');
    };
    await edit(page, () => ({ [name]: text('old') }));
    await expect(page.getByLabel('Version')).toHaveValue('0.1.0', { timeout: 60000 });
    await page.waitForTimeout(4000);
    await openIt(page);
    await expect(editor(page)).toContainText('first: old', { timeout: 30000 });
    await editor(page).click();
    await page.keyboard.press('ControlOrMeta+Home');
    for (let i = 0; i < 44; i += 1) await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    const before = await place(page);
    expect(before).toMatchObject({ lineNumber: 45, column: 3 });
    expect(before.top).toBeGreaterThan(0);
    await publishFiles(page, { [name]: text('NEW_WORD') });
    await loadAgain(page);
    await expect.poll(() => page.evaluate(() => (window as any).monaco.editor.getEditors()
      .some((e: any) => e.getDomNode()?.isConnected && e.getValue().includes('NEW_WORD'))), { timeout: 30000 }).toBe(true);
    await page.waitForTimeout(500);
    expect(await place(page)).toEqual(before);
  });
}

for (const name of ['notes.txt', 'rdf.yaml'] as const) {
  const before = (more: string[] = []) => (name === 'rdf.yaml' ? yamlOf(more) : ['NOTES', ...more].join('\n'));
  const openIt = async (page: Page) => {
    await expect(page.getByLabel('Version')).toHaveValue('0.1.0', { timeout: 60000 });
    await page.waitForTimeout(4000);
    if (name === 'rdf.yaml') await page.getByTestId('yaml-mode-button').click();
    else await fileRow(page, name).click();
    await expect(editor(page)).toContainText(name === 'rdf.yaml' ? 'version: 0.1.0' : 'NOTES', { timeout: 30000 });
    await typeAtEnd(page, '# MINE');
    await expect(editor(page)).toContainText('MINE');
  };
  /** Undo is pressed while the open file is on its way again. */
  const undoDuringTheRead = async (page: Page) => {
    const held = await holdBack(page, name, 'works');
    await loadAgain(page);
    await expect.poll(() => held.asked, { timeout: 30000 }).not.toBe('');
    await page.keyboard.press('ControlOrMeta+z');
    await expect(editor(page)).not.toContainText('MINE');
    held.letGo();
    await page.waitForTimeout(3000);
  };

  for (const isNew of [false, true]) {
    test(`what is typed in ${name} while it is read again stays${isNew ? ', and overwrites nothing new' : ''}`, async ({ page }) => {
      await edit(page, () => ({ [name]: before() }));
      await openIt(page);
      if (isNew) await publishFiles(page, { [name]: before(['theirs: x']) });
      const held = await holdBack(page, name, 'works');
      await loadAgain(page);
      await expect.poll(() => held.asked, { timeout: 30000 }).not.toBe('');
      // From before the read into the time after it.
      await editor(page).click();
      await page.keyboard.press('ControlOrMeta+End');
      await page.keyboard.type(' ABCDEFGHIJ', { delay: 60 });
      const read = held.read();
      await page.keyboard.type('KLMNOPQRST', { delay: 60 });
      await read;
      await page.waitForTimeout(300);
      await page.keyboard.type('UVWXYZ', { delay: 60 });
      await expect(editor(page)).toContainText('MINE ABCDEFGHIJKLMNOPQRSTUVWXYZ');
      if (!isNew) return;
      await publishButton(page).click();
      await expect(page.getByText('This model changed since you started editing', { exact: false }).first()).toBeVisible({ timeout: 60000 });
      expect(await published(page, name)).toBe(before(['theirs: x']));
      await expect(editor(page), 'and it is still there').toContainText('MINE ABCDEFGHIJKLMNOPQRSTUVWXYZ');
      // The new text did arrive, under the typed one.
      await editor(page).click();
      for (let i = 0; i < 8; i += 1) await page.keyboard.press('ControlOrMeta+z');
      await expect(editor(page)).toContainText('theirs');
      await expect(editor(page)).not.toContainText('MINE');
    });
  }

  test(`an undo in ${name} while it is read again can be taken back`, async ({ page }) => {
    await edit(page, () => ({ [name]: before() }));
    await openIt(page);
    await undoDuringTheRead(page);
    await editor(page).click();
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect(editor(page)).toContainText('MINE');
  });

  test(`an undo in ${name} while it is read again does not hide what is new`, async ({ page }) => {
    await edit(page, () => ({ [name]: before() }));
    await openIt(page);
    await publishFiles(page, { [name]: before(['theirs: x']) });
    await undoDuringTheRead(page);
    await expect(editor(page)).toContainText('theirs');
    await expect(editor(page)).not.toContainText('MINE');
  });
}

test('the yaml editor stays open also when the yaml arrives long after the page', async ({ page }) => {
  await edit(page, () => ({}));
  // Opened anew on the published page.
  await page.evaluate(() => { window.location.hash = '#/about'; });
  await expect(publishButton(page)).toHaveCount(0, { timeout: 30000 });
  const held = await holdBack(page, 'rdf.yaml', 'works');
  await open(page);
  await expect.poll(() => held.asked, { timeout: 60000 }).not.toBe('');
  await isOpen(page);
  await page.waitForTimeout(4000);
  held.letGo();
  await expect(page.getByLabel('Version')).toHaveValue('0.1.0', { timeout: 60000 });
  await page.getByTestId('yaml-mode-button').click();
  await expect(editor(page)).toContainText('version: 0.1.0', { timeout: 30000 });
  await loadAgain(page);
  await page.waitForTimeout(6000);
  await expect(editor(page)).toContainText('version: 0.1.0');
});

/**
 * Writes down everything that is sent to the server for this model, from now on: calls on every connection
 * the page has or gets, and uploads.
 */
async function recordWrites(page: Page) {
  const uploads: string[] = [];
  page.on('request', (request) => {
    if (request.method() !== 'GET' && request.method() !== 'HEAD' && request.method() !== 'OPTIONS') uploads.push(`${request.method()} ${new URL(request.url()).pathname}`);
  });
  await page.evaluate(() => {
    const names = ['put_file', 'put_file_start_multipart', 'put_file_complete_multipart', 'remove_file', 'edit', 'commit', 'discard', 'create', 'delete', 'publish'];
    const store = (window as any).__hyphaStore;
    const calls: string[] = [];
    (window as any).__writes = calls;
    const watch = () => {
      const now = store.getState().artifactManager;
      if (!now || now.isWatched) return;
      const watched = { ...now, isWatched: true };
      for (const name of names) {
        if (now[name]) watched[name] = (args: any, ...more: any[]) => { calls.push(`${name} ${args?.artifact_id} ${args?.file_path ?? ''}`.trim()); return now[name](args, ...more); };
      }
      store.setState({ artifactManager: watched });
    };
    store.subscribe(watch);
    watch();
  });
  return async () => [...await page.evaluate(() => (window as any).__writes as string[]), ...uploads];
}

for (const hasDraft of [false, true]) {
  test(`nothing reaches the server before Publish is confirmed${hasDraft ? ', also with an unpublished version open there' : ''}`, async ({ page }) => {
    await edit(page, () => ({}));
    if (hasDraft) {
      await onServer(page, async (am, { id }) => {
        const { manifest } = await am.read({ artifact_id: id, _rkwargs: true });
        await am.edit({ artifact_id: id, manifest, stage: true, _rkwargs: true });
      });
    }
    const serverNow = () => onServer(page, async (am, { id }) => {
      const whole = await am.read({ artifact_id: id, version: 'stage', _rkwargs: true });
      const files = await am.list_files({ artifact_id: id, _rkwargs: true });
      return JSON.stringify({ staging: whole.staging, versions: whole.versions, manifest: whole.manifest, config: whole.config, changed: whole.last_modified, files: files.map((f: any) => [f.name, f.size, f.last_modified]) });
    });
    await page.evaluate(() => { window.location.hash = '#/about'; });
    await expect(publishButton(page)).toHaveCount(0, { timeout: 30000 });
    await page.waitForTimeout(3000);
    const before = await serverNow();
    const writes = await recordWrites(page);
    const input = page.locator('input[type="file"][aria-label="Upload files"]').first();

    // While it loads, as early as there is anything to use.
    await open(page, '/stage');
    await expect(input).toBeAttached({ timeout: 30000 });
    for (let i = 0; i < 6; i += 1) {
      await give(page, `early${i}.txt`, 'EARLY');
      await page.keyboard.press('ControlOrMeta+s');
      await page.waitForTimeout(150);
    }
    expect(await writes(), 'while it loads').toEqual([]);

    // Typing, giving, replacing, deleting, undo and the shortcut to save.
    await expect(fileRow(page, 'keep.txt')).toBeVisible({ timeout: 60000 });
    await page.waitForTimeout(4000);
    await select(page, 'notes.txt', 'NOTES');
    await typeAtEnd(page, ' MINE');
    await page.keyboard.press('ControlOrMeta+s');
    await add(page, 'new.txt', 'NEW');
    await give(page, 'rdf.yaml', yamlOf(['mine: x']), true);
    await deleteFile(page, 'keep.txt');
    await page.keyboard.press('ControlOrMeta+z');
    await page.keyboard.press('ControlOrMeta+Shift+z');
    await page.waitForTimeout(2000);
    expect(await writes(), 'after changes').toEqual([]);

    // Asked, and answered with no.
    await publishButton(page).click();
    await dialog(page).getByRole('button', { name: 'Cancel' }).click({ timeout: 60000 });
    expect(await writes(), 'after a question that was answered with no').toEqual([]);

    // The review of a draft is not for a published model.
    const toTab = async (tab: string) => {
      await page.evaluate((to) => { window.location.hash = `${window.location.hash.split('?')[0]}?tab=${to}`; }, tab);
      // Another tab of the same page. Nothing would be lost by it, so nothing asks.
      await expect(page.getByRole('alertdialog')).toHaveCount(0);
    };
    await toTab('review');
    await expect(page.getByText('Version History')).toBeVisible({ timeout: 30000 });
    await expect(page.getByRole('button', { name: /Submit for Review|Withdraw from Review/ })).toHaveCount(0);
    await toTab('@notes.txt');

    // The connection is lost while a file is given, and comes back.
    await page.evaluate(() => {
      const store = (window as any).__hyphaStore;
      const now = store.getState().artifactManager;
      (window as any).__good = now;
      store.setState({ artifactManager: { ...now, read: () => Promise.reject(new Error('made up by a test')), list_files: () => Promise.reject(new Error('made up by a test')) } });
    });
    await page.waitForTimeout(1500);
    await give(page, 'offline.txt', 'OFFLINE');
    await page.keyboard.press('ControlOrMeta+s');
    await page.waitForTimeout(1500);
    await page.evaluate(() => { const store = (window as any).__hyphaStore; store.setState({ artifactManager: { ...(window as any).__good } }); });
    await page.waitForTimeout(4000);
    expect(await writes(), 'around a lost connection').toEqual([]);

    // Away with changes, and back.
    await page.evaluate(() => { window.location.hash = '#/about'; });
    await page.waitForTimeout(2000);
    expect(await writes(), 'after leaving').toEqual([]);
    expect(await serverNow(), 'the server is as it was').toBe(before);

    // To another model with changes, and work on there. The other one is made and deleted by this test.
    await open(page, '/stage');
    await select(page, 'notes.txt', 'NOTES');
    await typeAtEnd(page, ' MINE');
    await goToAnotherModel(page, async () => {
      await isOpen(page);
      const already = (await writes()).length;
      await add(page, 'more.txt', 'MORE');
      await select(page, 'other.txt', 'x');
      await typeAtEnd(page, 'y');
      await page.waitForTimeout(2000);
      expect((await writes()).slice(already), 'after a change of model').toEqual([]);
    });
    expect((await writes()).filter((write) => write.includes(model)), 'for the first model').toEqual([]);
    expect(await serverNow(), 'the server is as it was, also after that').toBe(before);

    // And this does see a write.
    await open(page, '/stage');
    await select(page, 'notes.txt', 'NOTES');
    await typeAtEnd(page, ' REALLY');
    await publish(page);
    const sent = (await writes()).join('\n');
    expect(sent).toMatch(/^put_file .* notes\.txt$/m);
    expect(sent).toMatch(/^PUT .*notes\.txt$/m);
    expect(sent).toMatch(/^commit /m);
  });
}

/** From now on the page takes the signed-in account for a reviewer of the collection. */
const asReviewer = (page: Page) => page.evaluate(() => {
  const store = (window as any).__hyphaStore;
  const now = store.getState().artifactManager;
  store.setState({ artifactManager: { ...now, read: async (args: any) => (args.artifact_id === 'bioimage-io/bioimage.io'
    ? { id: args.artifact_id, config: { permissions: { [store.getState().user.id]: 'rw' } } } : now.read(args)) } });
});

for (const isEdited of [true, false]) {
  test(`a reviewer writes nothing to a published model past the question, ${isEdited ? 'in edit mode' : 'when it is only looked at'}`, async ({ page }) => {
    await edit(page, () => ({}));
    await page.evaluate(() => { window.location.hash = '#/about'; });
    await expect(publishButton(page)).toHaveCount(0, { timeout: 30000 });
    await page.waitForTimeout(3000);
    const { last_modified: before } = await record(page);
    await asReviewer(page);
    const writes = await recordWrites(page);
    await open(page, isEdited ? '/stage' : '');
    await expect(fileRow(page, 'keep.txt')).toBeVisible({ timeout: 60000 });
    if (isEdited) await add(page, 'new.txt', 'NEW');
    await page.evaluate(() => { window.location.hash = `${window.location.hash.split('?')[0]}?tab=review`; });
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    await expect(page.getByText('Admin Review Area')).toBeVisible({ timeout: 30000 });
    await expect(page.getByText('Advanced Artifact Editor')).toHaveCount(0);
    const publishIt = page.getByRole('button', { name: 'Publish Artifact' });
    if (isEdited) {
      await publishIt.click();
      await page.getByRole('button', { name: 'Confirm & Publish' }).or(page.getByRole('dialog').getByRole('button', { name: /^(Confirm|Publish)$/ })).first().click();
      await expect(page.getByTestId('publish-changes-list')).toContainText('new.txt', { timeout: 60000 });
      await dialog(page).getByRole('button', { name: 'Cancel' }).click();
    } else {
      await expect(publishIt).toHaveCount(0);
    }
    await page.waitForTimeout(1500);
    expect(await writes()).toEqual([]);
    expect((await record(page)).last_modified).toBe(before);
  });
}

test('a file given before the model is loaded does not go to the server', async ({ page }) => {
  await edit(page, () => ({}));
  // An unpublished version is open there. It would take the file.
  await onServer(page, async (am, { id }) => {
    const { manifest } = await am.read({ artifact_id: id, _rkwargs: true });
    await am.edit({ artifact_id: id, manifest, stage: true, _rkwargs: true });
  });
  await page.evaluate(() => { window.location.hash = '#/about'; });
  await expect(publishButton(page)).toHaveCount(0, { timeout: 30000 });
  await page.waitForTimeout(3000);
  const real = await page.evaluateHandle(() => (window as any).__hyphaStore.getState().artifactManager);
  await page.evaluate(() => {
    const store = (window as any).__hyphaStore;
    const now = store.getState().artifactManager;
    store.setState({ artifactManager: { ...now, read: async (args: any) => { await new Promise((done) => { setTimeout(done, 6000); }); return now.read(args); } } });
  });
  await open(page, '/stage');
  await expect(page.locator('input[type="file"][aria-label="Upload files"]').first()).toBeAttached({ timeout: 30000 });
  await give(page, 'early.txt', 'EARLY');
  const said = await page.getByText('This model is still being loaded', { exact: false }).waitFor({ timeout: 2500 }).then(() => true, () => false);
  await page.waitForTimeout(3000);
  const onServerNow = () => real.evaluate(async (am: any, id) => (await am.list_files({ artifact_id: id, version: 'stage', _rkwargs: true })).map((file: any) => file.name), model);
  expect(await onServerNow()).not.toContain('early.txt');
  expect(said, 'the page says why').toBe(true);
  // Afterwards it is taken like any other.
  await expect(fileRow(page, 'notes.txt')).toBeVisible({ timeout: 60000 });
  await add(page, 'early.txt', 'EARLY');
  expect(await onServerNow()).not.toContain('early.txt');
});

for (const isFirst of [true, false]) {
  test(`a file given while the yaml is still being read is in the publish${isFirst ? '' : ', next to an earlier change'}`, async ({ page }) => {
    await edit(page, () => ({}));
    await page.evaluate(() => { window.location.hash = '#/about'; });
    await expect(publishButton(page)).toHaveCount(0, { timeout: 30000 });
    const held = await holdBack(page, 'rdf.yaml', 'works');
    await open(page, '/stage');
    await expect.poll(() => held.asked, { timeout: 60000 }).not.toBe('');
    await expect(fileRow(page, 'notes.txt')).toBeVisible({ timeout: 60000 });
    if (!isFirst) await deleteFile(page, 'keep.txt');
    await give(page, 'new.txt', 'NEW');
    // As fast as a person can be.
    await page.waitForTimeout(500);
    await publishButton(page).click();
    await page.waitForTimeout(500);
    await expect(fileRow(page, 'new.txt').getByText('adding', { exact: true })).toBeVisible();
    held.letGo();
    await expect(page.getByTestId('publish-changes-list')).toContainText('new.txt', { timeout: 60000 });
    await page.getByTestId('publish-version-confirm').click();
    await expect(unchanged(page)).toBeVisible({ timeout: 120000 });
    expect(await published(page, 'new.txt')).toBe('NEW');
  });
}

test('the yaml editor stays when the files arrive long after the change to the draft, with the text of the draft', async ({ page }) => {
  await edit(page, () => ({}));
  await onServer(page, async (am, { id, body }) => {
    const { manifest } = await am.read({ artifact_id: id, _rkwargs: true });
    // A version of its own, so that the published one keeps its text.
    await am.edit({ artifact_id: id, manifest, stage: true, version: 'new', _rkwargs: true });
    for (const [file_path, text] of Object.entries(body)) await fetch(await am.put_file({ artifact_id: id, file_path, _rkwargs: true }), { method: 'PUT', body: text as string });
  }, { body: { 'rdf.yaml': yamlOf(['unpublished: x'], '0.2.0'), 'notes.txt': 'NOTES' } });
  await page.evaluate(() => { window.location.hash = '#/about'; });
  await expect(publishButton(page)).toHaveCount(0, { timeout: 30000 });
  await open(page, '/v0');
  await expect(page.getByLabel('Version')).toHaveValue('0.1.0', { timeout: 60000 });
  await page.waitForTimeout(4000);
  await page.evaluate(() => {
    const { artifactManager } = (window as any).__hyphaStore.getState();
    const real = artifactManager.list_files;
    const free = new Promise<void>((done) => { (window as any).__letGo = done; });
    artifactManager.list_files = async (args: any, ...more: any[]) => { if (args.version === 'stage') await free; return real(args, ...more); };
  });
  await page.getByRole('button', { name: 'Back to the draft' }).click();
  await page.waitForTimeout(3000);
  await page.getByTestId('yaml-mode-button').click();
  await expect(editor(page)).toContainText('version: 0.1.0', { timeout: 30000 });
  await page.evaluate(() => (window as any).__letGo());
  await expect(editor(page)).toContainText('unpublished: x', { timeout: 30000 });
});

test('no leave warning is left when a given file cannot be read', async ({ page }) => {
  await openDraft(page);
  await page.evaluate(() => {
    const counts = { now: 0 };
    (window as any).__warnings = counts;
    const { addEventListener, removeEventListener } = window;
    window.addEventListener = function add(type: string, ...more: any[]) { if (type === 'beforeunload') counts.now += 1; return (addEventListener as any).call(window, type, ...more); } as any;
    window.removeEventListener = function remove(type: string, ...more: any[]) { if (type === 'beforeunload') counts.now -= 1; return (removeEventListener as any).call(window, type, ...more); } as any;
    const { text } = Blob.prototype;
    Blob.prototype.text = function read() { return this instanceof File && this.name === 'gone.txt' ? Promise.reject(new DOMException('made up by a test', 'NotReadableError')) : text.call(this); };
  });
  await give(page, 'gone.txt', 'GONE');
  await expect(page.getByText('Error uploading gone.txt').first()).toBeVisible({ timeout: 60000 });
  expect(await page.evaluate(() => (window as any).__warnings.now)).toBe(0);
});

test('the yaml editor can be opened while the yaml is read again', async ({ page }) => {
  await edit(page, () => ({}));
  await expect(page.getByLabel('Version')).toHaveValue('0.1.0', { timeout: 60000 });
  await page.waitForTimeout(4000);
  const held = await holdBack(page, 'rdf.yaml', 'works');
  await loadAgain(page);
  await expect.poll(() => held.asked, { timeout: 30000 }).not.toBe('');
  // A click of a person does not wait until a button is enabled.
  await page.getByTestId('yaml-mode-button').click({ force: true });
  await expect(editor(page)).toContainText('version: 0.1.0', { timeout: 30000 });
  held.letGo();
  await page.waitForTimeout(3000);
  await typeAtEnd(page, '# typed after it');
  await expect(editor(page)).toContainText('typed after it');
});

/** Makes a model that was never published, and opens it. There a Save writes to the server at once. */
async function openDraft(page: Page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${BASE_URL}/`);
  await signIn(page);
  model = await onServer(page, async (am, { alias }) => (await am.create({
    alias, type: 'generic', manifest: { name: 'as it was', description: 'made and deleted by a test', version: '0.1.0' }, stage: true, _rkwargs: true,
  })).id, { alias: `edit-shown-e2e-draft-${Date.now()}` });
  await putInDraft(page, 'rdf.yaml', yamlOf());
  await putInDraft(page, 'notes.txt', 'NOTES');
  await open(page, '/stage');
  await expect(page.getByLabel('Version')).toHaveValue('0.1.0', { timeout: 60000 });
  await page.waitForTimeout(4000);
  await select(page, 'notes.txt', 'NOTES');
}
const putInDraft = (page: Page, file_path: string, body: string) => onServer(page, async (am, { id, file_path: path, body: text }) => {
  const put = await fetch(await am.put_file({ artifact_id: id, file_path: path, _rkwargs: true }), { method: 'PUT', body: text });
  if (!put.ok) throw new Error(`${path}: ${put.status}`);
}, { file_path, body });
const inDraft = (page: Page) => published(page, 'notes.txt', 'stage');
const saveButton = (page: Page) => page.getByRole('button', { name: 'Save', exact: true });

for (const when of ['before', 'while'] as const) {
  test(`a Save does not replace what somebody else wrote into a draft, typed ${when} it is read again`, async ({ page }) => {
    await openDraft(page);
    if (when === 'before') await typeAtEnd(page, ' MINE');
    await putInDraft(page, 'notes.txt', 'NOTES\ntheirs');
    const held = await holdBack(page, 'notes.txt', 'works');
    await loadAgain(page);
    await expect.poll(() => held.asked, { timeout: 30000 }).not.toBe('');
    if (when === 'while') await typeAtEnd(page, ' MINE');
    await held.read();
    await saveButton(page).click({ timeout: 30000 });
    await expect(page.getByText('notes.txt was changed elsewhere', { exact: false }).first()).toBeVisible({ timeout: 30000 });
    expect(await inDraft(page)).toBe('NOTES\ntheirs');
    await expect(editor(page)).toContainText('NOTES MINE');
    // Knowing that, somebody may replace it.
    await saveButton(page).click({ timeout: 30000 });
    await expect.poll(() => inDraft(page), { timeout: 30000 }).toBe('NOTES MINE');
  });
}

const saved = (page: Page) => expect(page.getByText('Changes saved').first()).toBeVisible({ timeout: 30000 });

test('after an upload of my own into a draft, the first Save is taken', async ({ page }) => {
  await openDraft(page);
  await give(page, 'notes.txt', 'UPLOADED', true);
  await expect(editor(page)).toContainText('UPLOADED', { timeout: 60000 });
  await typeAtEnd(page, ' MINE');
  await saveButton(page).click({ timeout: 30000 });
  await saved(page);
  expect(await inDraft(page)).toBe('UPLOADED MINE');
});

test('after an upload of my own yaml into a draft, the first Save of the form is taken', async ({ page }) => {
  await openDraft(page);
  await give(page, 'rdf.yaml', yamlOf(['mine: x']), true);
  await expect(page.getByText('rdf.yaml uploaded successfully').first()).toBeVisible({ timeout: 60000 });
  await fileRow(page, 'rdf.yaml').click();
  await expect(page.getByLabel('Version')).toHaveValue('0.1.0', { timeout: 60000 });
  await page.getByLabel('Version').fill('0.4.0');
  await saveButton(page).click({ timeout: 30000 });
  await saved(page);
  const yaml = await published(page, 'rdf.yaml', 'stage');
  expect(yaml).toContain('0.4.0');
  expect(yaml).toContain('mine: x');
});

test('a Save does not replace what somebody else wrote into a file that I uploaded', async ({ page }) => {
  await openDraft(page);
  await give(page, 'own.txt', 'OWN');
  await expect(page.getByText('own.txt uploaded successfully').first()).toBeVisible({ timeout: 60000 });
  await select(page, 'own.txt', 'OWN');
  await putInDraft(page, 'own.txt', 'OWN\ntheirs');
  await typeAtEnd(page, ' MINE');
  await saveButton(page).click({ timeout: 30000 });
  await expect(page.getByText('own.txt was changed elsewhere', { exact: false }).first()).toBeVisible({ timeout: 30000 });
  expect(await published(page, 'own.txt', 'stage')).toBe('OWN\ntheirs');
});

test('a text that was read before a save does not come back after it', async ({ page }) => {
  await openDraft(page);
  const held = await holdBack(page, 'notes.txt', 'is old');
  await loadAgain(page);
  await expect.poll(() => held.asked, { timeout: 30000 }).not.toBe('');
  await typeAtEnd(page, ' MINE');
  await saveButton(page).click({ timeout: 30000 });
  await expect.poll(() => inDraft(page), { timeout: 60000 }).toBe('NOTES MINE');
  await expect(page.getByText('Changes saved').first()).toBeVisible({ timeout: 30000 });
  await held.read();
  await page.waitForTimeout(2000);
  await expect(editor(page)).toContainText('NOTES MINE');
  // And the next Save knows its own text.
  await typeAtEnd(page, ' MORE');
  await saveButton(page).click({ timeout: 30000 });
  await expect.poll(() => inDraft(page), { timeout: 60000 }).toBe('NOTES MINE MORE');
});

test('a file with changes that is gone from the published model can still be typed in', async ({ page }) => {
  await edit(page, () => ({}));
  await select(page, 'notes.txt', 'NOTES');
  await typeAtEnd(page, ' MINE');
  await onServer(page, async (am, { id }) => {
    const { manifest } = await am.read({ artifact_id: id, _rkwargs: true });
    await am.edit({ artifact_id: id, manifest, stage: true, _rkwargs: true });
    await am.remove_file({ artifact_id: id, file_path: 'notes.txt', _rkwargs: true });
    await am.commit({ artifact_id: id, _rkwargs: true });
  });
  await loadAgain(page);
  await page.waitForTimeout(5000);
  await fileRow(page, 'notes.txt').click();
  await page.waitForTimeout(3000);
  await typeAtEnd(page, ' AND MORE');
  await expect(editor(page)).toContainText('NOTES MINE AND MORE');
});

test('when a second load of the same version fails, what the first one read is shown', async ({ page }) => {
  await edit(page, () => ({}));
  // Away and back again, so that the page has nothing to show yet.
  await page.evaluate(() => { window.location.hash = '/about'; });
  await expect(publishButton(page)).toHaveCount(0, { timeout: 30000 });
  await page.evaluate(() => {
    const store = (window as any).__hyphaStore;
    const real = store.getState().artifactManager;
    const slow = (work: (args: any) => Promise<any>) => async (args: any) => { await new Promise((done) => { setTimeout(done, 1500); }); return work(args); };
    store.setState({ artifactManager: { ...real, read: slow(real.read), list_files: slow(real.list_files) } });
  });
  await open(page, '/stage');
  await page.waitForTimeout(500);
  // The connection changes while that load is running, and the new one does not work.
  await page.evaluate(() => {
    const store = (window as any).__hyphaStore;
    store.setState({ artifactManager: { ...store.getState().artifactManager, read: () => Promise.reject(new Error('made up by a test')) } });
  });
  await page.waitForTimeout(9000);
  await expect(fileRow(page, 'keep.txt')).toBeVisible();
  await expect(unchanged(page)).toBeVisible();
});

test('nothing can be typed between the press of Publish and its end, so what is shown is what is published', async ({ page }) => {
  const line = await slowLine(page);
  await edit(page, () => ({}));
  await select(page, 'notes.txt', 'NOTES');
  await typeAtEnd(page, ' FIRST');
  line.delay = 1500;
  await publishButton(page).click();
  await editor(page).click();
  await page.keyboard.type(' LATER', { delay: 60 });
  line.delay = 0;
  await expect(dialog(page)).toBeVisible({ timeout: 60000 });
  await page.keyboard.type(' BEHIND', { delay: 60 });
  const shown = (await editor(page).innerText()).replace(/\u00a0/g, ' ').trim();
  await page.getByTestId('publish-version-confirm').click();
  await expect(unchanged(page)).toBeVisible({ timeout: 120000 });
  expect(await published(page, 'notes.txt')).toBe(shown);
});

test('unpublished changes from elsewhere are named in the dialog, and when a failed publish throws them away', async ({ page }) => {
  await edit(page, () => ({}));
  await onServer(page, async (am, { id }) => {
    const { manifest } = await am.read({ artifact_id: id, _rkwargs: true });
    await am.edit({ artifact_id: id, manifest: { ...manifest, description: 'changed elsewhere' }, stage: true, _rkwargs: true });
  });
  await reopen(page);
  await select(page, 'notes.txt', 'NOTES');
  await typeAtEnd(page, ' MINE');
  const allow = await refuseUpload(page, 'notes.txt');
  await publishButton(page).click();
  await expect(page.getByTestId('publish-had-unpublished')).toContainText('not made in this browser', { timeout: 60000 });
  await page.getByTestId('publish-version-confirm').click();
  await expect(page.getByText('unpublished changes this model already had were thrown away', { exact: false })).toBeVisible({ timeout: 120000 });
  expect((await record(page)).manifest.description).toBe('made and deleted by a test');
  await allow();
  await publishButton(page).click();
  await expect(dialog(page)).toBeVisible({ timeout: 60000 });
  await expect(page.getByTestId('publish-had-unpublished'), 'they are gone').toHaveCount(0);
});

test('a file chosen while the page is still choosing one by itself is the one that opens', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await edit(page, () => ({}));
  const address = `#/edit/${encodeURIComponent(model)}/stage`;
  // The click comes at every small distance after the text of the yaml has arrived: that is when the page
  // looks at the address once more.
  for (let gap = 0; gap < 24; gap += 1) {
    await page.evaluate(async ({ hash, wait }) => {
      window.location.hash = '#/about';
      await new Promise((done) => { setTimeout(done, 300); });
      const { text } = Response.prototype;
      const clicked = new Promise<void>((done) => {
        Response.prototype.text = async function read() {
          const answer = await text.call(this);
          // A load from before may still be on its way, and then the list is not there yet.
          const row = document.querySelector<HTMLElement>('[title="notes.txt"]');
          if (row && this.url.includes('rdf.yaml')) {
            Response.prototype.text = text;
            const click = () => { document.querySelector<HTMLElement>('[title="notes.txt"]')!.click(); done(); };
            if (wait < 0) click(); else setTimeout(click, wait);
          }
          return answer;
        };
      });
      window.location.hash = hash;
      await clicked;
    }, { hash: address, wait: gap - 1 });
    await expect(editor(page), `clicked ${gap - 1} ms after the yaml`).toHaveText('NOTES', { timeout: 20000 });
    expect(errors, `clicked ${gap - 1} ms after the yaml`).toEqual([]);
  }
  await page.waitForTimeout(1500);
  expect(page.url()).toContain('notes.txt');
  expect(errors).toEqual([]);
});

test('a file can be given while another one is still loading, and that load does not undo it', async ({ page }) => {
  const line = await slowLine(page);
  await edit(page, () => ({}));
  await page.waitForTimeout(4000);
  line.delay = 3000;
  await fileRow(page, 'keep.txt').click();
  await expect(page.getByText('Loading file content...').first()).toBeVisible();
  await add(page, 'new.txt', 'NEW');
  await expect(publishButton(page)).toBeVisible({ timeout: 30000 });
  await page.waitForTimeout(8000);
  line.delay = 0;
  await page.waitForTimeout(3000);
  await expect(fileRow(page, 'new.txt')).toBeVisible();
  await expect(publishButton(page)).toBeEnabled({ timeout: 30000 });
});

test('a refused file is still explained after the page has loaded something by itself', async ({ page }) => {
  await edit(page, () => ({}));
  await give(page, 'bioimageio.yaml', yamlOf());
  const refusal = page.getByText('This model is described by rdf.yaml', { exact: false });
  await expect(refusal).toBeVisible({ timeout: 30000 });
  // As with a new connection: the page loads its list and the open file again.
  await page.evaluate(() => {
    const store = (window as any).__hyphaStore;
    store.setState({ artifactManager: { ...store.getState().artifactManager } });
  });
  await page.waitForTimeout(6000);
  await expect(refusal).toBeVisible();
  // Until somebody goes on to something else.
  await select(page, 'notes.txt', 'NOTES');
  await expect(refusal).toHaveCount(0);
});

test('Discard can be pressed while the page loads its files again, and is the last word', async ({ page }) => {
  const line = await slowLine(page);
  await edit(page, () => ({}));
  await select(page, 'notes.txt', 'NOTES');
  await typeAtEnd(page, ' HELD');
  // As after a dropped connection: the page gets a new one, and loads the list again.
  line.delay = 2500;
  await page.evaluate(() => {
    const store = (window as any).__hyphaStore;
    store.setState({ artifactManager: { ...store.getState().artifactManager } });
  });
  await expect(page.getByText('Loading files...').first()).toBeVisible({ timeout: 2000 });
  const discard = page.getByRole('button', { name: 'Discard Changes' });
  expect(await discard.isEnabled()).toBe(true);
  await discard.click();
  await expect(page.getByText('Discard your changes?')).toBeVisible();

  // The answers of that load come after that. They must not bring the change back.
  await page.getByRole('button', { name: 'Discard Changes' }).last().click();
  await expect(unchanged(page)).toBeVisible({ timeout: 60000 });
  line.delay = 0;
  await page.waitForTimeout(12000);
  await expect(unchanged(page)).toBeVisible({ timeout: 30000 });
  await expect(publishButton(page)).toHaveCount(0);
  await select(page, 'notes.txt', 'NOTES');
  await expect(editor(page)).toHaveText('NOTES');
});

test('what is deleted for a new version stays in the version people have cited', async ({ page }) => {
  const weights = (source: string) => ['weights:', '  onnx:', `    source: ${source}`];
  await edit(page, () => ({ 'rdf.yaml': yamlOf(weights('old.onnx')), 'old.onnx': 'W1', 'folder/deep.txt': 'DEEP' }));
  const [before] = await versions(page);
  const cited = await everyFile(page, before);
  expect(Object.keys(cited).sort()).toEqual(['folder/deep.txt', 'keep.txt', 'notes.txt', 'old.onnx', 'rdf.yaml']);
  await deleteFile(page, 'keep.txt');
  await deleteFile(page, 'folder');
  await deleteFile(page, 'old.onnx');
  await add(page, 'new.onnx', 'W2');
  await give(page, 'rdf.yaml', yamlOf(weights('new.onnx'), '0.2.0'), true);
  await publish(page);
  expect(await versions(page)).toEqual([before, '0.2.0']);
  expect(await everyFile(page, before), 'the version people have cited').toEqual(cited);
  expect(Object.keys(await everyFile(page, '0.2.0')).sort()).toEqual(['new.onnx', 'notes.txt', 'rdf.yaml']);
  await expect(page.getByTestId('published-last-updated')).toContainText('Version 0.2.0 is published. It is a new version');
});

test('a publish that breaks off at its last step puts deleted files back', async ({ page }) => {
  await edit(page, () => ({ 'data.bin': 'BYTES', 'folder/deep.txt': 'DEEP' }));
  const [before] = await versions(page);
  const cited = await everyFile(page, before);
  await deleteFile(page, 'keep.txt');
  await deleteFile(page, 'data.bin');
  await deleteFile(page, 'folder');
  await breakOffAtTheEnd(page);
  await publishButton(page).click();
  await page.getByTestId('publish-version-confirm').click({ timeout: 60000 });
  await expect(page.getByText('The changes were rolled back', { exact: false })).toBeVisible({ timeout: 120000 });
  expect(await everyFile(page, before)).toEqual(cited);
});

test('maintainers get their rights with the publish and lose them again, and a new version counts its own weights', async ({ page }) => {
  const people = (...emails: string[]) => ['maintainers:', ...emails.flatMap((email) => ['  - name: Somebody', `    github_user: somebody`, `    email: ${email}`])];
  const yaml = (who: string[], weights: string, version: string) =>
    yamlOf([...people(...who), 'weights:', '  onnx:', `    source: ${weights}`], version).replace('type: generic', 'type: model');
  await edit(page, () => ({ 'rdf.yaml': yaml(['first@example.org'], 'old.onnx', '0.1.0'), 'old.onnx': 'W1' }), { type: 'model' });
  await give(page, 'rdf.yaml', yaml(['first@example.org', 'second@example.org'], 'old.onnx', '0.1.0'), true);
  await publish(page);
  let { config } = await record(page);
  expect(Object.keys(config.permissions)).toEqual(expect.arrayContaining(['first@example.org', 'second@example.org']));

  const [before] = await versions(page);
  const cited = await everyFile(page, before);
  await isOpen(page);
  await add(page, 'new.onnx', 'W2');
  await expect(page.getByText('adding', { exact: true })).toBeVisible();
  await deleteFile(page, 'old.onnx');
  await give(page, 'rdf.yaml', yaml(['second@example.org'], 'new.onnx', '0.2.0'), true);
  await publish(page);
  ({ config } = await record(page));
  expect(Object.keys(config.permissions)).toContain('second@example.org');
  expect(Object.keys(config.permissions)).not.toContain('first@example.org');
  expect(config.download_weights).toEqual({ 'new.onnx': 1, 'create-zip-file': 1 });
  expect(await everyFile(page, before), 'the version people have cited').toEqual(cited);
  expect(await published(page, 'old.onnx')).toBeNull();
});

test('what the page reads for itself is not counted as a download or a view, a download is', async ({ page }) => {
  const yaml = (version: string) => yamlOf(['weights:', '  onnx:', '    source: weights.onnx'], version).replace('type: generic', 'type: model');
  await edit(page, () => ({ 'rdf.yaml': yaml('0.1.0'), 'weights.onnx': 'W1' }), { type: 'model' });
  // Every file counts here, so that no reading goes unseen. For a model of the zoo it is the weights.
  await onServer(page, async (am, { id, files }) => {
    const { config } = await am.read({ artifact_id: id, silent: true, _rkwargs: true });
    await am.edit({ artifact_id: id, config: { ...config, download_weights: Object.fromEntries(files.map((name: string) => [name, 1])) }, _rkwargs: true });
  }, { files: ['rdf.yaml', 'weights.onnx', 'notes.txt', 'keep.txt'] });
  const counts = () => onServer(page, async (am, { id }) => {
    const { download_count: downloads, view_count: views } = await am.read({ artifact_id: id, silent: true, _rkwargs: true });
    return { downloads, views } as { downloads: number; views: number };
  });
  const before = await counts();
  await page.evaluate(() => { window.location.hash = '/about'; });
  await expect(page.getByText('rdf.yaml', { exact: true })).toHaveCount(0, { timeout: 30000 });
  await open(page);
  await isOpen(page);
  await select(page, 'notes.txt', 'NOTES');
  await typeAtEnd(page, '!');
  await give(page, 'rdf.yaml', yaml('0.2.0'), true);
  await publish(page);
  const after = await counts();
  expect(after, 'the page itself').toEqual(before);
  expect(await versions(page), 'the weights were carried over into a new version').toHaveLength(2);
  expect(await published(page, 'weights.onnx')).toBe('W1');
  expect((await counts()).downloads - after.downloads, 'a download, by the line above').toBe(1);
});

test('an added file opens and can be taken out again, and a replaced one shows its new text', async ({ page }) => {
  await edit(page, () => ({}));
  await add(page, 'oops.txt', 'BY MISTAKE');
  await select(page, 'oops.txt', 'BY MISTAKE');
  await fileRow(page, 'oops.txt').getByRole('button', { name: 'Delete file' }).click({ force: true });
  await expect(page.getByText('delete "oops.txt"', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(fileRow(page, 'oops.txt')).toHaveCount(0);
  await expect(publishButton(page), 'nothing is left to publish').toHaveCount(0);

  await add(page, 'added.txt', 'ADDED');
  await select(page, 'added.txt', 'ADDED');
  await typeAtEnd(page, '!');
  await give(page, 'notes.txt', 'FROM MY DISK', true);
  await select(page, 'notes.txt', 'FROM MY DISK');
  await typeAtEnd(page, '!');
  await publish(page);
  expect(await published(page, 'notes.txt')).toBe('FROM MY DISK!');
  expect(await published(page, 'added.txt')).toBe('ADDED!');
  expect(await published(page, 'oops.txt')).toBeNull();
});

test('a publish that fails does not call an added file changed, and works when it is tried again', async ({ page }) => {
  await edit(page, () => ({}));
  await add(page, 'a-new.png', 'not really a picture');
  await deleteFile(page, 'keep.txt');
  await page.getByRole('link', { name: 'Models' }).first().click();
  await expect(page.getByText(/2 files/).first(), 'files that were added or deleted count as well').toBeVisible();
  await page.getByRole('button', { name: /^(Stay|Keep editing|Cancel)/i }).last().click();
  await select(page, 'notes.txt', 'NOTES');
  await typeAtEnd(page, ' NEW');
  const allow = await refuseUpload(page, 'notes.txt');
  await publishButton(page).click();
  await page.getByTestId('publish-version-confirm').click({ timeout: 60000 });
  await expect(page.getByText('The changes were rolled back and the published files were checked', { exact: false }))
    .toBeVisible({ timeout: 120000 });
  await expect(page.getByText('may have changed', { exact: false })).toHaveCount(0);
  expect(await published(page, 'a-new.png')).toBeNull();
  expect(await published(page, 'notes.txt')).toBe('NOTES');

  await allow();
  await publish(page);
  expect(await published(page, 'notes.txt')).toBe('NOTES NEW');
  expect(await published(page, 'keep.txt')).toBeNull();
});

for (const [has, other] of [['rdf.yaml', 'bioimageio.yaml'], ['bioimageio.yaml', 'rdf.yaml']]) {
  test(`a model with ${has} takes no ${other} beside it, and keeps the one it has`, async ({ page }) => {
    await edit(page, () => ({}));
    if (has === 'bioimageio.yaml') {
      await onServer(page, async (am, { id, body }) => {
        await am.edit({ artifact_id: id, stage: true, _rkwargs: true });
        await fetch(await am.put_file({ artifact_id: id, file_path: 'bioimageio.yaml', _rkwargs: true }), { method: 'PUT', body });
        await am.remove_file({ artifact_id: id, file_path: 'rdf.yaml', _rkwargs: true });
        await am.commit({ artifact_id: id, _rkwargs: true });
      }, { body: yamlOf() });
      await reopen(page);
      await expect(fileRow(page, 'bioimageio.yaml')).toBeVisible({ timeout: 60000 });
    }
    await give(page, other, yamlOf([], '0.1.0', 'the other one'));
    await expect(page.getByText(`This model is described by ${has}`, { exact: false })).toBeVisible({ timeout: 30000 });
    await expect(fileRow(page, other)).toHaveCount(0);
    await deleteFile(page, has);
    await expect(page.getByText(`${has} describes the model, so it cannot be deleted.`)).toBeVisible();
    await select(page, 'notes.txt', 'NOTES');
    await typeAtEnd(page, '!');
    await publish(page);
    expect(await published(page, has)).toBe(yamlOf());
    expect(await published(page, other)).toBeNull();
  });
}

/** A login that the page can use again after a lost connection, as the button for it leaves one. */
const saveLogin = (page: Page) => page.evaluate((token) => {
  localStorage.setItem('token', token);
  localStorage.setItem('tokenExpiry', new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString());
}, TOKEN);

/** The browser has no network from now on, and the open connection breaks. */
async function goOffline(page: Page) {
  await page.context().setOffline(true);
  await page.evaluate(() => {
    const connection = (window as any).__hyphaStore.getState().server.rpc._connection;
    connection._websocket.close(4000, 'cut by a test');
  });
}
const isLoggedIn = (page: Page) => page.evaluate(() => (window as any).__hyphaStore.getState().isLoggedIn as boolean);
const isCutOff = (page: Page) => page.getByTestId('disconnected-with-changes');

/** Opens notes.txt and types into it. */
async function withMyChange(page: Page) {
  await edit(page, () => ({}));
  await saveLogin(page);
  await select(page, 'notes.txt', 'NOTES');
  await typeAtEnd(page, ' MINE');
}

for (const seconds of [1.5, 30]) {
  test(`changes survive a connection that is away for ${seconds} seconds, and can be published after it`, async ({ page }) => {
    await withMyChange(page);
    const here = page.url();
    await goOffline(page);
    await expect(page.getByTestId('reconnecting')).toBeVisible({ timeout: 10000 });
    await page.waitForTimeout(seconds * 1000);
    await typeAtEnd(page, ' AND MORE');
    await page.context().setOffline(false);
    await expect(page.getByTestId('reconnecting')).toHaveCount(0, { timeout: 60000 });
    expect(await isLoggedIn(page)).toBe(true);
    expect(page.url()).toBe(here);
    await expect(editor(page)).toContainText('NOTES MINE AND MORE');
    await publish(page);
    expect(await published(page, 'notes.txt')).toBe('NOTES MINE AND MORE');
  });
}

test('changes stay when the login has run out while the connection was away, and the same person goes on', async ({ page }) => {
  await withMyChange(page);
  await page.evaluate(() => localStorage.setItem('tokenExpiry', new Date(0).toISOString()));
  await goOffline(page);
  await expect(isCutOff(page)).toContainText('Press Reconnect', { timeout: 30000 });
  await page.context().setOffline(false);
  // Without a login to use, this one ends in being signed out.
  await page.evaluate(() => (window as any).__hyphaStore.getState().reconnect());
  await expect(isCutOff(page)).toContainText('Log in again');
  expect(await isLoggedIn(page)).toBe(false);
  await page.waitForTimeout(2000);
  await expect(editor(page)).toContainText('NOTES MINE');

  await signIn(page);
  await expect(isCutOff(page)).toHaveCount(0);
  await page.waitForTimeout(4000);
  await expect(editor(page)).toContainText('NOTES MINE');
  await publish(page);
  expect(await published(page, 'notes.txt')).toBe('NOTES MINE');
});

test('another person who logs in is not offered the changes of the one before', async ({ page }) => {
  await withMyChange(page);
  await page.evaluate(() => {
    const store = (window as any).__hyphaStore;
    store.setState({ user: { ...store.getState().user, id: 'somebody-else', email: 'somebody-else@example.org' } });
  });
  await expect(editor(page)).toContainText('NOTES', { timeout: 60000 });
  await page.waitForTimeout(3000);
  await expect(editor(page)).not.toContainText('MINE');
});

/** A login in a second tab of the same browser. The page itself is not touched. */
async function logInElsewhere(page: Page, token: string) {
  const tab = await page.context().newPage();
  await tab.goto(`${BASE_URL}/#/about`);
  await tab.evaluate((given) => {
    localStorage.removeItem('token');
    localStorage.removeItem('tokenExpiry');
    localStorage.setItem('token', given);
    localStorage.setItem('tokenExpiry', new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString());
  }, token);
}
const userOf = (page: Page) => page.evaluate(() => {
  const { user } = (window as any).__hyphaStore.getState();
  return { id: user?.id as string | undefined, parent: user?.parent as string | undefined };
});

test('another person who logs in in another tab is not offered the changes of the one before', async ({ page }) => {
  test.skip(!OTHER_TOKEN, 'HYPHA_TOKEN_OTHER is not set, and this case needs a second account');
  await withMyChange(page);
  const before = await userOf(page);
  await logInElsewhere(page, OTHER_TOKEN);
  await expect.poll(async () => (await userOf(page)).id, { timeout: 60000 }).not.toBe(before.id);
  await expect(page.getByText('MINE')).toHaveCount(0);
  await page.waitForTimeout(3000);
  await expect(page.getByText('MINE')).toHaveCount(0);
  // For the clean up.
  await signIn(page);
});

test('a publish that ends with an error can be pressed again, and the page still goes on as another person after it', async ({ page }) => {
  test.skip(!OTHER_TOKEN, 'HYPHA_TOKEN_OTHER is not set, and this case needs a second account');
  await withMyChange(page);
  await publishButton(page).click();
  await expect(page.getByTestId('publish-version-confirm')).toBeEnabled({ timeout: 60000 });
  // As when a chosen file was changed on the disk after it was chosen, and cannot be read any more.
  await page.evaluate(() => {
    const { digest } = crypto.subtle;
    crypto.subtle.digest = () => { crypto.subtle.digest = digest; return Promise.reject(new Error('made up by a test')); };
  });
  await page.getByTestId('publish-version-confirm').click();
  await expect(page.getByText('Failed to publish changes').first()).toBeVisible({ timeout: 60000 });
  await page.getByRole('button', { name: 'Dismiss' }).click();
  await expect(publishButton(page)).toBeEnabled({ timeout: 10000 });
  await expect(editor(page)).toContainText('NOTES MINE');
  const before = await userOf(page);
  await logInElsewhere(page, OTHER_TOKEN);
  await expect.poll(async () => (await userOf(page)).id, { timeout: 60000 }).not.toBe(before.id);
});

for (const what of ['an upload', 'an upload from a model that was left', 'an upload from a model that is left after that login', 'a comment'] as const) {
  test(`${what} on its way is finished by the one who began it, when another person logs in in another tab`, async ({ page }) => {
    test.skip(!OTHER_TOKEN, 'HYPHA_TOKEN_OTHER is not set, and this case needs a second account');
    const file = what === 'a comment' ? 'comments.json' : 'big.bin';
    await openDraft(page);
    await saveLogin(page);
    let release = () => {};
    const released = new Promise<void>((done) => { release = done; });
    let isSending = false;
    await page.route((url) => url.pathname.endsWith(`/${file}`), async (route) => {
      if (route.request().method() === 'PUT') { isSending = true; await released; }
      await route.continue();
    });
    if (what !== 'a comment') await give(page, file, 'BY THE FIRST');
    else {
      await page.evaluate(() => { window.location.hash = `${window.location.hash.split('?')[0]}?tab=review`; });
      await page.getByPlaceholder('Write a comment...').fill('BY THE FIRST', { timeout: 60000 });
      await page.getByRole('button', { name: 'Post', exact: true }).click();
    }
    await expect.poll(() => isSending, { timeout: 60000 }).toBe(true);
    const before = await userOf(page);
    const isLeftAfterwards = what === 'an upload from a model that is left after that login';
    if (isLeftAfterwards) await logInElsewhere(page, OTHER_TOKEN);
    const andThen = async () => {
      if (!isLeftAfterwards) await logInElsewhere(page, OTHER_TOKEN);
      await page.waitForTimeout(10000);
      expect((await userOf(page)).id).toBe(before.id);
      release();
      await expect.poll(async () => (await userOf(page)).id, { timeout: 60000 }).not.toBe(before.id);

      // The first one looks at what has become of it.
      await signIn(page);
      const { text, sha } = await onServer(page, async (am, { id, path }) => ({
        text: await (await fetch(await am.get_file({ artifact_id: id, file_path: path, version: 'stage', _rkwargs: true }), { cache: 'no-store' })).text(),
        sha: (await am.read({ artifact_id: id, version: 'stage', _rkwargs: true })).manifest.file_sha256?.[path],
      }), { path: file });
      expect(text).toContain('BY THE FIRST');
      if (what !== 'a comment') expect(sha).toBeTruthy();
    };
    if (isLeftAfterwards || what === 'an upload from a model that was left') await goToAnotherModel(page, andThen);
    else await andThen();
  });
}

test('the same person who logs in in another tab keeps the changes, also when that login has an id of its own', async ({ page }) => {
  await withMyChange(page);
  const before = await userOf(page);
  const token = await page.evaluate(() => (window as any).__hyphaStore.getState().server.generateToken() as Promise<string>);
  await logInElsewhere(page, token);
  await expect.poll(async () => (await userOf(page)).id, { timeout: 60000 }).not.toBe(before.id);
  expect((await userOf(page)).parent).toBe(before.parent || before.id);
  await page.waitForTimeout(3000);
  await expect(editor(page)).toContainText('NOTES MINE');
  await publish(page);
  expect(await published(page, 'notes.txt')).toBe('NOTES MINE');
});

const logOut = async (page: Page, modifiers: ('Shift' | 'ControlOrMeta')[] = []) => {
  await page.getByRole('button', { name: 'User profile menu' }).click();
  await page.getByRole('button', { name: 'Logout' }).click({ modifiers });
};

for (const key of ['Shift', 'ControlOrMeta'] as const) {
  test(`Logout asks with ${key} held as well`, async ({ page }) => {
    await withMyChange(page);
    await logOut(page, [key]);
    await expect(page.getByRole('alertdialog')).toContainText('Leave without publishing?');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Stay' }).click();
    expect(await isLoggedIn(page)).toBe(true);
    await expect(editor(page)).toContainText('NOTES MINE');
  });
}

test('Switch account asks first as well, and opens no window before the answer', async ({ page }) => {
  await withMyChange(page);
  const windows = page.context().pages().length;
  const press = async () => {
    await page.getByRole('button', { name: 'User profile menu' }).click();
    await page.getByRole('button', { name: /^Switch account/ }).click();
  };
  await press();
  const question = page.getByRole('alertdialog');
  await expect(question).toContainText('Leave without publishing?');
  await question.getByRole('button', { name: 'Stay' }).click();
  expect(await isLoggedIn(page)).toBe(true);
  await expect(editor(page)).toContainText('NOTES MINE');
  await press();
  await question.getByRole('button', { name: 'Discard' }).click();
  await expect.poll(() => isLoggedIn(page), { timeout: 30000 }).toBe(false);
  expect(page.context().pages()).toHaveLength(windows);
  expect(await page.evaluate(() => localStorage.getItem('askWhichAccount')), 'the next login asks').toBe('true');
});

for (const way of ['Logout', 'a link', 'the Back button of the browser'] as const) {
  test(`${way} does not promise to discard what is being published`, async ({ page }) => {
    await withMyChange(page);
    let release = () => {};
    const released = new Promise<void>((done) => { release = done; });
    let isSending = false;
    await page.route((url) => url.pathname.endsWith('/notes.txt'), async (route) => {
      if (route.request().method() === 'PUT') { isSending = true; await released; }
      await route.continue();
    });
    await publishButton(page).click();
    await page.getByTestId('publish-version-confirm').click({ timeout: 60000 });
    await expect.poll(() => isSending, { timeout: 60000 }).toBe(true);
    if (way === 'Logout') await logOut(page);
    else if (way === 'a link') await page.locator('a[href="#/models"]').first().click();
    else await page.evaluate(() => window.history.back());

    const question = page.getByRole('alertdialog');
    await expect(question).toContainText('Your changes are being published right now.');
    await expect(question.getByRole('button')).toHaveText(['Stay']);
    release();
    // It closes with the end of the publish.
    await expect(question).toHaveCount(0, { timeout: 60000 });
    await expect(unchanged(page)).toBeVisible({ timeout: 60000 });
    expect(await isLoggedIn(page)).toBe(true);
    expect(await published(page, 'notes.txt')).toBe('NOTES MINE');
  });
}

for (const what of ['a comment', 'a review'] as const) {
  test(`${what} that is being written survives a login that has run out`, async ({ page }) => {
    await edit(page, () => ({}));
    await saveLogin(page);
    await page.evaluate(() => { window.location.hash = `${window.location.hash.split('?')[0]}?tab=review`; });
    if (what === 'a review') await page.getByRole('button', { name: 'Review Checklist' }).click({ timeout: 60000 });
    const box = what === 'a review' ? page.locator('#additional-comments') : page.getByPlaceholder('Write a comment...');
    await box.fill('WRITTEN WITH CARE', { timeout: 60000 });
    const here = page.url();
    await page.evaluate(() => localStorage.setItem('tokenExpiry', new Date(0).toISOString()));
    await goOffline(page);
    await page.waitForTimeout(4000);
    await page.context().setOffline(false);
    await page.evaluate(() => (window as any).__hyphaStore.getState().reconnect());
    await expect(isCutOff(page)).toContainText('Log in again');
    await signIn(page);
    await expect(isCutOff(page)).toHaveCount(0);
    await page.waitForTimeout(3000);
    expect(page.url()).toBe(here);
    await expect(box).toHaveValue('WRITTEN WITH CARE');
  });
}

test('Logout asks first while there are unpublished changes', async ({ page }) => {
  await withMyChange(page);
  const question = page.getByRole('alertdialog');
  await logOut(page);
  await expect(question).toContainText('Leave without publishing?');
  await expect(question.getByRole('button', { name: 'Publish' })).toHaveCount(0);
  await question.getByRole('button', { name: 'Stay' }).click();
  expect(await isLoggedIn(page)).toBe(true);
  await expect(editor(page)).toContainText('NOTES MINE');

  await logOut(page);
  await question.getByRole('button', { name: 'Discard' }).click();
  await expect.poll(() => isLoggedIn(page)).toBe(false);
  await expect.poll(() => page.url()).toContain('#/models');
  expect(await page.evaluate(() => localStorage.getItem('token'))).toBeNull();
  // For the clean up.
  await signIn(page);
  expect(await published(page, 'notes.txt')).toBe('NOTES');
});

const toTheReviewTab = (page: Page) => page.evaluate(() => { window.location.hash = `${window.location.hash.split('?')[0]}?tab=review`; });
const commentBox = (page: Page) => page.getByPlaceholder('Write a comment...');
const LOST = 'what you have written in the review tab will be lost';

for (const what of ['a comment', 'a review'] as const) {
  test(`every way out asks first while ${what} is not posted`, async ({ page }) => {
    await edit(page, () => ({}));
    await saveLogin(page);
    await toTheReviewTab(page);
    if (what === 'a review') await page.getByRole('button', { name: 'Review Checklist' }).click({ timeout: 60000 });
    const box = what === 'a review' ? page.locator('#additional-comments') : commentBox(page);
    await box.fill('WRITTEN WITH CARE', { timeout: 60000 });
    if (what === 'a review') await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    const here = page.url();
    const question = page.getByRole('alertdialog');
    const ways = {
      'a link': () => page.locator('a[href="#/models"]').first().click(),
      'the Back button of the browser': () => page.evaluate(() => window.history.back()),
      'the button of the page': () => page.getByRole('button', { name: /^Back to (My|Review) Artifacts$/ }).click(),
      Logout: () => logOut(page),
    };
    for (const [way, go] of Object.entries(ways)) {
      await go();
      await expect(question, way).toContainText(LOST);
      await expect(question.getByRole('button'), way).toHaveText(['Discard', 'Stay']);
      await question.getByRole('button', { name: 'Stay' }).click();
      expect(page.url(), way).toBe(here);
      expect(await isLoggedIn(page), way).toBe(true);
    }
    // The browser asks in its own words before a reload.
    const asked = new Promise<string>((done) => { page.once('dialog', (dialog) => { done(dialog.type()); void dialog.dismiss(); }); });
    void page.reload().catch(() => {});
    expect(await asked).toBe('beforeunload');
    if (what === 'a review') await page.getByRole('button', { name: 'Review Checklist' }).click();
    await expect(box).toHaveValue('WRITTEN WITH CARE');
    if (what === 'a review') await page.getByRole('button', { name: 'Cancel', exact: true }).click();

    await ways['a link']();
    await question.getByRole('button', { name: 'Discard' }).click();
    await expect.poll(() => page.url()).toContain('#/models');
  });
}

test('another tab of the same page by its address asks nothing, and the Back button does after it', async ({ page }) => {
  await edit(page, () => ({}));
  await toTheReviewTab(page);
  await commentBox(page).fill('WRITTEN WITH CARE', { timeout: 60000 });
  await page.evaluate(() => { window.location.hash = `${window.location.hash.split('?')[0]}?tab=@notes.txt`; });
  await expect(editor(page)).toContainText('NOTES', { timeout: 60000 });
  const question = page.getByRole('alertdialog');
  await expect(question).toHaveCount(0);
  await toTheReviewTab(page);
  await expect(commentBox(page)).toHaveValue('WRITTEN WITH CARE');
  await expect(question).toHaveCount(0);
  await page.evaluate(() => window.history.back());
  await expect(question).toContainText(LOST);
  await question.getByRole('button', { name: 'Stay' }).click();
  await expect(commentBox(page)).toHaveValue('WRITTEN WITH CARE');
});

test('after a comment is posted nothing asks any more', async ({ page }) => {
  await openDraft(page);
  await toTheReviewTab(page);
  await commentBox(page).fill('WRITTEN WITH CARE', { timeout: 60000 });
  await page.getByRole('button', { name: 'Post', exact: true }).click();
  await expect(commentBox(page)).toHaveValue('', { timeout: 60000 });
  await page.locator('a[href="#/models"]').first().click();
  await expect.poll(() => page.url()).toContain('#/models');
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
});

test('a publish on the way out says that the comment is lost either way, and goes on', async ({ page }) => {
  await edit(page, () => ({}));
  await toTheReviewTab(page);
  await commentBox(page).fill('WRITTEN WITH CARE', { timeout: 60000 });
  await select(page, 'notes.txt', 'NOTES');
  await typeAtEnd(page, ' MINE');
  await page.locator('a[href="#/models"]').first().click();
  const question = page.getByRole('alertdialog');
  await expect(question).toContainText('1 file');
  await expect(question).toContainText('What you have written in the review tab will be lost either way.');
  await question.getByRole('button', { name: 'Publish', exact: true }).click();
  await page.getByTestId('publish-version-confirm').click({ timeout: 60000 });
  await expect.poll(() => page.url(), { timeout: 120000 }).toContain('#/models');
  expect(await published(page, 'notes.txt')).toBe('NOTES MINE');
});

/** A draft with one posted comment of this account, on its review tab. */
async function draftWithAComment(page: Page) {
  await openDraft(page);
  await asReviewer(page);
  const { id } = await userOf(page);
  await putInDraft(page, 'comments.json', JSON.stringify({ comments: [
    { id: 'one', content: 'AS POSTED', userId: id, userName: 'A test', createdAt: '2026-01-01T00:00:00.000Z', parentId: null },
  ], lastUpdated: '2026-01-01T00:00:00.000Z' }));
  await page.evaluate((hash) => { window.location.hash = hash; }, '/about');
  await page.evaluate((hash) => { window.location.hash = hash; }, `/edit/${encodeURIComponent(model)}/stage?from=${encodeURIComponent('/review')}&tab=review`);
  await expect(page.getByText('AS POSTED')).toBeVisible({ timeout: 60000 });
}
const leaveByLink = (page: Page) => page.locator('a[href="#/models"]').first().click();
const hasLeft = async (page: Page) => {
  await expect.poll(() => page.url()).toContain('#/models');
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
};

test('a reply asks before leaving, and nothing asks about one that was cancelled', async ({ page }) => {
  await draftWithAComment(page);
  await page.getByText('AS POSTED').hover();
  await page.getByRole('button', { name: 'Reply', exact: true }).first().click();
  await page.getByPlaceholder('Write a reply...').fill('WRITTEN WITH CARE');
  await leaveByLink(page);
  const question = page.getByRole('alertdialog');
  await expect(question).toContainText(LOST);
  await question.getByRole('button', { name: 'Stay' }).click();
  await expect(page.getByPlaceholder('Write a reply...')).toHaveValue('WRITTEN WITH CARE');
  await page.getByRole('button', { name: 'Cancel', exact: true }).first().click();
  await expect(page.getByPlaceholder('Write a reply...')).toHaveCount(0);
  await leaveByLink(page);
  await hasLeft(page);
});

test('an edited comment asks before leaving, and one that was only opened does not', async ({ page }) => {
  await draftWithAComment(page);
  const field = page.locator('textarea:not([placeholder])');
  await page.getByText('AS POSTED').hover();
  await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
  await field.fill('AS POSTED, AND MORE');
  await leaveByLink(page);
  const question = page.getByRole('alertdialog');
  await expect(question).toContainText(LOST);
  await question.getByRole('button', { name: 'Stay' }).click();
  await field.fill('AS POSTED');
  await leaveByLink(page);
  await hasLeft(page);
});

test('the first publish asks before it about a comment, which can still be posted then', async ({ page }) => {
  await draftWithAComment(page);
  await commentBox(page).fill('WRITTEN WITH CARE');
  const here = page.url();
  const publishIt = async () => {
    await page.getByRole('button', { name: 'Publish Artifact' }).click();
    await page.getByRole('button', { name: 'Confirm & Publish' }).click();
  };
  await publishIt();
  const question = page.getByRole('alertdialog');
  await expect(question).toContainText('Publish without posting?');
  await question.getByRole('button', { name: 'Stay' }).click();
  expect(page.url()).toBe(here);
  expect(await versions(page)).toEqual([]);
  await page.getByRole('button', { name: 'Post', exact: true }).click();
  await expect(commentBox(page)).toHaveValue('', { timeout: 60000 });
  await expect(page.getByText('WRITTEN WITH CARE', { exact: true })).toBeVisible();

  await commentBox(page).fill('NOT POSTED');
  await publishIt();
  await question.getByRole('button', { name: 'Publish anyway' }).click();
  await expect.poll(() => versions(page), { timeout: 60000 }).toHaveLength(1);
  await expect.poll(() => page.url(), { timeout: 60000 }).toContain('#/review');
});

for (const [what, text] of [['a posted comment', 'POSTED'], ['no comment', ''], ['a comment half written', 'HALF']]) {
  test(`with ${what}, Back after Back to Edit shows the review tab again and asks nothing`, async ({ page }) => {
    await draftWithAComment(page);
    if (text) await commentBox(page).fill(text);
    if (text === 'POSTED') {
      await page.getByRole('button', { name: 'Post', exact: true }).click();
      await expect(commentBox(page)).toHaveValue('', { timeout: 60000 });
    }
    await page.getByRole('button', { name: 'Back to Edit' }).click();
    await expect(commentBox(page)).toHaveCount(0, { timeout: 30000 });
    await page.evaluate(() => window.history.back());
    await expect(commentBox(page)).toBeVisible({ timeout: 30000 });
    await expect(page.getByRole('alertdialog')).toHaveCount(0);
    expect(page.url()).toContain('tab=review');
    if (text !== 'HALF') return;
    await expect(commentBox(page)).toHaveValue('HALF');
    // From there the next one would leave, and asks.
    await page.evaluate(() => window.history.back());
    await expect(page.getByRole('alertdialog')).toContainText('Leave without posting?');
    await page.getByRole('button', { name: 'Stay', exact: true }).click();
    await expect(commentBox(page)).toHaveValue('HALF');
  });
}

test('Back while the question before a publish is open leaves one question', async ({ page }) => {
  await draftWithAComment(page);
  await commentBox(page).fill('NOT POSTED');
  await page.getByRole('button', { name: 'Publish Artifact' }).click();
  await page.getByRole('button', { name: 'Confirm & Publish' }).click();
  await expect(page.getByRole('alertdialog')).toContainText('Publish without posting?');
  await page.evaluate(() => window.history.back());
  await expect(page.getByRole('alertdialog')).toHaveCount(1);
  await expect(page.getByRole('alertdialog')).toContainText('Leave without posting?');
});

test('after comments that were posted one press of Back leaves the page', async ({ page }) => {
  await draftWithAComment(page);
  for (const text of ['ONE', 'TWO', 'THREE']) {
    await commentBox(page).fill(text);
    await page.getByRole('button', { name: 'Post', exact: true }).click();
    await expect(commentBox(page)).toHaveValue('', { timeout: 60000 });
  }
  await page.evaluate(() => window.history.back());
  await expect.poll(() => page.url()).toContain('#/about');
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
});
