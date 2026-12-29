/**
 * What this file covers: the edit page opens ready to edit, its two buttons Validate format and Test model,
 * and the review of all changes before a publish.
 *
 * SIDE EFFECTS: every case makes one small model in the workspace of the signed-in account and deletes it
 * again, also after a failure. No validation and no test is really run: the service is a stand-in.
 *
 * Needs a dev server and HYPHA_TOKEN, see edit-discard-save.spec.ts.
 */
import { test, expect, Page } from '@playwright/test';
import yaml from 'js-yaml';
import { BASE_URL } from './baseUrl';
import { HYPHA_URL } from './hyphaUrl';

const TOKEN = process.env.HYPHA_TOKEN || '';
/** A login of a second account, for the one case that needs it. */
const OTHER_TOKEN = process.env.HYPHA_TOKEN_OTHER || '';

test.skip(!TOKEN, 'HYPHA_TOKEN is not set, and this spec makes real models');
test.setTimeout(240000);

let model = '';

const onServer = <T,>(page: Page, work: (am: any, args: any) => Promise<T>, args: Record<string, unknown> = {}): Promise<T> =>
  page.evaluate(
    // eslint-disable-next-line no-new-func
    ({ source, args: given }) => new Function(`return (${source})`)()((window as any).__hyphaStore.getState().artifactManager, given),
    { source: work.toString(), args: { id: model, ...args } },
  ) as Promise<T>;

const published = (page: Page, file_path: string) => onServer(page, async (am, { id, file_path: path }) => {
  const response = await fetch(await am.get_file({ artifact_id: id, file_path: path, _rkwargs: true }));
  return response.ok ? response.text() : null;
}, { file_path });

const yamlNow = () => [
  '# written by hand', `id: ${model.split('/').pop()}`, 'id_emoji: 🧪', 'name: as it was', 'description: a small model', 'type: model', 'version: 0.1.0', 'tags: [one, two]',
  'documentation: notes.md', 'covers: []', 'license: MIT', '',
].join('\n');

const publishButton = (page: Page) => page.getByRole('button', { name: 'Publish', exact: true });
const unchanged = (page: Page) => page.getByTestId('published-last-updated');
const notice = (page: Page) => page.getByTestId('edit-notice');
const editor = (page: Page) => page.locator('.monaco-editor .view-lines').first();
const fileRow = (page: Page, name: string) => page.getByTitle(name, { exact: true }).first();
const reviewed = (page: Page, name: string) => page.locator(`[data-testid="review-file"][data-path="${name}"]`);
const go = (page: Page, hash: string) => page.evaluate((to) => { window.location.hash = to; }, hash);
const open = (page: Page, version = '') => go(page, `/edit/${encodeURIComponent(model)}${version}`);

async function signIn(page: Page, token = TOKEN) {
  await page.waitForFunction(() => !!(window as any).__hyphaStore, null, { timeout: 60000 });
  await page.evaluate((login) => (window as any).__hyphaStore.getState().connect(login), { server_url: HYPHA_URL, token });
}

/**
 * Puts a stand-in for the validation and the test into the page. `window.__service.away` takes it away,
 * `asked` holds the ids that were asked for, and `calls` what was sent to it.
 */
async function standIn(page: Page) {
  await page.evaluate(() => {
    const w = window as any;
    const real = w.__hyphaStore.getState().server;
    const service = { away: false, done: false, asked: [] as string[], calls: [] as any[] };
    w.__service = service;
    // The words of the server when a service has left, as they were measured.
    const refuse = () => { if (service.away) throw new Error('RemoteError: Target peer ws/abc is not connected\n'); };
    const runner = {
      validate: async (args: any) => { service.calls.push(['validate', args]); refuse(); return { success: true, details: 'It follows the format.' }; },
      test: async (args: any) => { service.calls.push(['test', args]); refuse(); return 'made-up-run'; },
      get_test_status: async () => { refuse(); return { submitted_at: 1, result: service.done ? { name: 'made up', status: 'passed', details: [] } : null }; },
    };
    const server = Object.create(real);
    server.getService = async (id: string, options: any) => {
      if (!/model-runner|my-own/.test(id)) return real.getService(id, options);
      service.asked.push(id);
      if (service.away) throw new Error(`Service not found: ${id}`);
      return runner;
    };
    w.__hyphaStore.setState({ server });
  });
}
const setService = (page: Page, change: Record<string, unknown>) =>
  page.evaluate((to) => { Object.assign((window as any).__service, to); }, change);
const service = (page: Page, what: 'asked' | 'calls') => page.evaluate((key) => (window as any).__service[key], what);

/** Makes a published model and opens it the way every link to it does. */
async function openModel(page: Page, files: Record<string, string> = {}, config: Record<string, unknown> = {}, moreYaml = '') {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${BASE_URL}/`);
  await signIn(page);
  await standIn(page);
  model = await onServer(page, async (am, { alias, settings }) => (await am.create({
      alias, type: 'model', manifest: { name: 'as it was', type: 'model', description: 'made and deleted by a test', version: '0.1.0', id_emoji: '🧪' },
      config: settings, stage: true, _rkwargs: true,
    })).id, { alias: `edit-shown-e2e-ready-${Date.now()}`, settings: config });
  await onServer(page, async (am, { id, all }) => {
    for (const [file_path, body] of Object.entries(all)) {
      const put = await fetch(await am.put_file({ artifact_id: id, file_path, _rkwargs: true }), { method: 'PUT', body: body as string });
      if (!put.ok) throw new Error(`${file_path}: ${put.status}`);
    }
    await am.commit({ artifact_id: id, _rkwargs: true });
  }, { all: { 'rdf.yaml': `${yamlNow()}${moreYaml}`, 'notes.md': 'NOTES\n', 'cover.png': 'PNG', ...files } });
  await go(page, '/about');
  await open(page);
  await expect(unchanged(page)).toBeVisible({ timeout: 90000 });
}

async function select(page: Page, name: string, shows: string) {
  await fileRow(page, name).click({ timeout: 60000 });
  await expect(editor(page)).toContainText(shows, { timeout: 60000 });
}

async function typeAtEnd(page: Page, text: string) {
  await editor(page).click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.type(text, { delay: 40 });
}

const give = (page: Page, name: string, text: string) => page.locator('input[type="file"][aria-label="Upload files"]').first()
  .setInputFiles({ name, mimeType: '', buffer: Buffer.from(text) });

test.afterEach(async ({ page }) => {
  if (!model) return;
  await page.goto(`${BASE_URL}/`);
  await signIn(page);
  await onServer(page, (am, { id }) => am.delete({ artifact_id: id, delete_files: true, _rkwargs: true }));
  model = '';
});

test('a model opens ready to edit, and Publish and Discard are there only while something is changed', async ({ page }) => {
  await openModel(page);
  expect(page.url()).toContain('/stage');
  // The address without a version leaves no entry behind.
  await page.evaluate(() => window.history.back());
  await expect.poll(() => page.url(), { timeout: 20000 }).toContain('#/about');
  await open(page);
  await expect(unchanged(page)).toBeVisible({ timeout: 60000 });
  await expect(page.getByRole('button', { name: /Editing$/ })).toHaveCount(0);
  await expect(publishButton(page)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Discard Changes' })).toHaveCount(0);
  await select(page, 'notes.md', 'NOTES');
  await typeAtEnd(page, 'x');
  await expect(publishButton(page)).toBeEnabled();
  await expect(notice(page)).toHaveText('Your changes are only in this browser until you press Publish.');
  await page.keyboard.press('Backspace');
  await expect(publishButton(page)).toHaveCount(0);
  await expect(unchanged(page)).toBeVisible();
});

test('a published version by its own address is locked, says so, and leads to editing', async ({ page }) => {
  await openModel(page);
  await open(page, '/v0');
  await expect(notice(page)).toContainText('This is version v0 as it was published, so it cannot be changed here.', { timeout: 60000 });
  await expect(page.getByRole('textbox', { name: /^Name/ }).first()).toBeDisabled({ timeout: 60000 });
  await select(page, 'notes.md', 'NOTES');
  await typeAtEnd(page, 'NOT THIS');
  await expect(editor(page)).not.toContainText('NOT THIS');
  await expect(page.getByLabel('Upload files')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Delete file' })).toHaveCount(0);
  await expect(publishButton(page)).toHaveCount(0);
  await page.getByRole('button', { name: 'Edit this model' }).click();
  await expect(unchanged(page)).toBeVisible({ timeout: 60000 });
  await select(page, 'notes.md', 'NOTES');
  await typeAtEnd(page, 'BUT THIS');
  await expect(publishButton(page)).toBeEnabled();
});

test('somebody who may not change the model sees why, and nothing can be changed', async ({ page, browser }) => {
  test.skip(!OTHER_TOKEN, 'needs HYPHA_TOKEN_OTHER, a login of a second account');
  await openModel(page, {}, { permissions: { '*': 'r', '@': 'r' } });
  // A draft is none of their business, so the page shows what is published and says nothing of the draft.
  await onServer(page, async (am, { id }) => {
    const { manifest } = await am.read({ artifact_id: id, _rkwargs: true });
    await am.edit({ artifact_id: id, manifest: { ...manifest, name: 'NOT FOR THEM' }, stage: true, version: 'new', _rkwargs: true });
  });
  const theirs = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
  await theirs.goto(`${BASE_URL}/`);
  await signIn(theirs, OTHER_TOKEN);
  await open(theirs);
  await expect(notice(theirs)).toHaveText('You do not have permission to change this model. Ask one of its maintainers.', { timeout: 90000 });
  expect(theirs.url()).toContain('/v0');
  await expect(theirs.getByTitle('as it was')).toBeVisible();
  await expect(theirs.getByText(/NOT FOR THEM|draft|staged|not published yet/i)).toHaveCount(0);
  await select(theirs, 'notes.md', 'NOTES');
  await typeAtEnd(theirs, 'NOT THIS');
  await expect(editor(theirs)).not.toContainText('NOT THIS');
  await expect(theirs.getByLabel('Upload files')).toHaveCount(0);
  await expect(publishButton(theirs)).toHaveCount(0);
  await theirs.context().close();
});

test('a draft from before is opened, says so, and shows what is published on request', async ({ page }) => {
  await openModel(page);
  await onServer(page, async (am, { id }) => {
    const { manifest } = await am.read({ artifact_id: id, _rkwargs: true });
    await am.edit({ artifact_id: id, manifest, stage: true, _rkwargs: true });
  });
  await go(page, '/about');
  await open(page);
  await expect(notice(page)).toContainText('This is a draft from before that is not published yet.', { timeout: 60000 });
  await expect(publishButton(page)).toBeEnabled({ timeout: 60000 });
  // Nothing is promised about files that the draft has already replaced.
  await page.getByRole('button', { name: 'Discard Changes' }).click();
  await expect(page.getByTestId('discard-what')).toContainText('may stay replaced');
  await expect(page.getByTestId('discard-what')).not.toContainText('stays as it is published');
  await page.getByRole('button', { name: 'Keep editing' }).click();
  await notice(page).getByRole('button', { name: 'See what is published' }).click();
  await expect(notice(page)).toContainText('as it was published', { timeout: 60000 });
  await expect(publishButton(page)).toHaveCount(0);
  await notice(page).getByRole('button', { name: 'Back to the draft' }).click();
  await expect(publishButton(page)).toBeEnabled({ timeout: 60000 });
});

test('the review shows the yaml exactly as it is published, and the other files with their lines or sizes', async ({ page }) => {
  await openModel(page);
  await page.getByRole('textbox', { name: /^Name/ }).first().fill('another name');
  await select(page, 'notes.md', 'NOTES');
  await typeAtEnd(page, 'MORE');
  await give(page, 'cover.png', 'A LARGER PNG');
  await page.getByRole('button', { name: 'Overwrite' }).click({ timeout: 30000 });
  await give(page, 'new.txt', 'one\ntwo\n');
  await expect(fileRow(page, 'new.txt').getByText('adding', { exact: true })).toBeVisible({ timeout: 60000 });
  await publishButton(page).click();

  await expect(page.getByTestId('review-summary')).toContainText('4 files changed', { timeout: 60000 });
  await expect(reviewed(page, 'notes.md')).toContainText(/\+1.*−0.*Changed/);
  await expect(reviewed(page, 'new.txt')).toContainText(/\+2.*−0.*Added/);
  await expect(reviewed(page, 'cover.png')).toContainText(/3 B.*12 B.*Changed/);
  await expect(page.locator('[data-line]'), 'collapsed at first').toHaveCount(0);

  await expect(reviewed(page, 'rdf.yaml'), 'the form changed one line').toContainText(/\+1.*−1.*Changed/);
  const yaml = reviewed(page, 'rdf.yaml');
  await yaml.getByRole('button').first().click();
  for (const fold of await yaml.getByRole('button', { name: /^Show \d+ unchanged/ }).all()) await fold.click();
  const linesOf = (kinds: string) => yaml.locator(kinds).evaluateAll((rows) => rows.map((row) => (row.lastElementChild as HTMLElement).textContent));
  const [before, after] = [
    await linesOf('[data-line="same"], [data-line="removed"]'), await linesOf('[data-line="same"], [data-line="added"]'),
  ];
  expect(`${before.join('\n')}\n`).toBe(yamlNow());
  await page.getByTestId('publish-version-confirm').click();
  await expect(unchanged(page)).toContainText('Your changes are published.', { timeout: 120000 });
  expect(`${after.join('\n')}\n`, 'what was shown is what is there').toBe(await published(page, 'rdf.yaml'));
  expect(await published(page, 'rdf.yaml')).toContain('another name');
});

test('a yaml that the form can only write anew loses its comment, and the review shows that before it is published', async ({ page }) => {
  await openModel(page);
  // The name is used a second time through its anchor. A new name takes the anchor away.
  await give(page, 'rdf.yaml', yamlNow().replace('name: as it was', 'name: &same as it was\nsummary: *same'));
  await page.getByRole('button', { name: 'Overwrite' }).click({ timeout: 30000 });
  const name = page.getByRole('textbox', { name: /^Name/ }).first();
  await expect(name).toHaveValue('as it was', { timeout: 60000 });
  await name.fill('another name');
  await publishButton(page).click();
  const review = reviewed(page, 'rdf.yaml');
  await review.getByRole('button').first().click({ timeout: 60000 });
  await expect(review.locator('[data-line="removed"]').filter({ hasText: '# written by hand' })).toHaveCount(1);
  await expect(review.locator('[data-line="added"]').filter({ hasText: 'summary: as it was' })).toHaveCount(1);
});

test('a license given as a file is shown, and is still there when another field was changed in the form', async ({ page }) => {
  await openModel(page, { 'LICENSE.txt': 'MY TERMS\n' });
  await give(page, 'rdf.yaml', yamlNow().replace('license: MIT', `license:\n  source: LICENSE.txt\n  sha256: ${'a'.repeat(64)}`));
  await page.getByRole('button', { name: 'Overwrite' }).click({ timeout: 30000 });
  const publish = async () => {
    await publishButton(page).click();
    await page.getByTestId('publish-version-confirm').click({ timeout: 60000 });
    await expect(unchanged(page)).toContainText('Your changes are published.', { timeout: 120000 });
  };
  await publish();
  const before = yaml.load((await published(page, 'rdf.yaml'))!) as any;
  expect(before.license).toEqual({ source: 'LICENSE.txt', sha256: 'a'.repeat(64) });

  await page.reload();
  await signIn(page);
  await open(page);
  await expect(page.getByRole('combobox', { name: 'License' })).toHaveValue('Custom license: LICENSE.txt', { timeout: 90000 });
  await page.getByRole('textbox', { name: /^Name/ }).first().fill('another name');
  await publish();
  expect(yaml.load((await published(page, 'rdf.yaml'))!)).toEqual({ ...before, name: 'another name' });
});

test('Publish shows that it is busy until everything is compared, and only then the review opens', async ({ page }) => {
  await openModel(page, { 'other.txt': 'ORIGINAL\n' });
  await give(page, 'other.txt', 'REPLACED\nAND MORE\n');
  await page.getByRole('button', { name: 'Overwrite' }).click({ timeout: 30000 });
  await expect(publishButton(page)).toBeEnabled({ timeout: 60000 });
  let letGo = () => {};
  const held = new Promise<void>((resolve) => { letGo = resolve; });
  await page.route((url) => url.pathname.endsWith('/other.txt'), async (route) => {
    if (route.request().method() === 'GET') await held;
    await route.continue();
  });
  const width = (await publishButton(page).boundingBox())!.width;
  await publishButton(page).click();

  const busy = page.getByRole('button', { name: 'Checking...', exact: true });
  await expect(busy).toBeVisible();
  await expect(busy).toBeDisabled();
  expect((await busy.boundingBox())!.width).toBeCloseTo(width, 0);
  await expect(page.getByRole('status').filter({ hasText: 'Checking what the publish changes' })).toHaveCount(1);
  await expect(page.getByText(/^Comparing files, \d of \d$/)).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId('publish-confirm-dialog')).toHaveCount(0);

  letGo();
  const summary = page.getByTestId('review-summary');
  await expect(summary).toBeVisible({ timeout: 60000 });
  const atFirst = await page.getByTestId('publish-confirm-dialog').innerText();
  expect(atFirst).toMatch(/1 file changed, 2 lines added, 1 removed/);
  await page.waitForTimeout(3000);
  expect(await page.getByTestId('publish-confirm-dialog').innerText(), 'nothing is added later').toBe(atFirst);
  await page.keyboard.press('Escape');
  await expect(publishButton(page)).toBeFocused();

  // And again from the answer until it is published.
  let send = () => {};
  const sending = new Promise<void>((resolve) => { send = resolve; });
  await page.route((url) => url.pathname.endsWith('/other.txt'), async (route) => {
    if (route.request().method() === 'PUT') await sending;
    await route.continue();
  });
  await publishButton(page).click();
  await page.getByTestId('publish-version-confirm').click({ timeout: 60000 });
  const publishing = page.getByRole('button', { name: 'Publishing...', exact: true });
  await expect(publishing).toBeVisible();
  await expect(publishing).toBeDisabled();
  expect((await publishing.boundingBox())!.width).toBeCloseTo(width, 0);
  await expect(page.getByRole('status').filter({ hasText: 'Publishing your changes' })).toHaveCount(1);
  await page.waitForTimeout(2000);
  await expect(publishing, 'as long as it takes').toBeVisible();
  send();
  await expect(unchanged(page)).toContainText('Your changes are published.', { timeout: 120000 });
  await expect(publishing).toHaveCount(0);
});

for (const where of ['the form', 'the yaml'] as const) {
  test(`new weights need another version, and the review leads from ${where} to its field`, async ({ page }) => {
    await openModel(page, { 'weights.onnx': 'WEIGHTS' }, {}, 'weights:\n  onnx:\n    source: weights.onnx\n');
    if (where === 'the yaml') await page.getByRole('button', { name: 'Advanced RDF Editor' }).first().click({ timeout: 60000 });
    else await select(page, 'notes.md', 'NOTES');
    await give(page, 'weights.onnx', 'OTHER WEIGHTS');
    await page.getByRole('button', { name: 'Overwrite' }).click({ timeout: 30000 });
    await publishButton(page).click();

    const review = page.getByTestId('publish-confirm-dialog');
    await expect(page.getByTestId('publish-version-caution')).toHaveText('The weights have changed, so this model needs a higher version number. We recommend a new major version, for example 1.0.0.', { timeout: 60000 });
    await expect(page.getByTestId('publish-version-confirm')).toBeDisabled();
    await expect(reviewed(page, 'weights.onnx')).toContainText('Changed');
    await expect(page.getByTestId('review-unchanged')).toHaveCount(0);
    await expect(review).not.toContainText(/cited|downloaded|cannot be undone/);
    await page.getByRole('button', { name: 'Go to the version field' }).press('Enter');

    await expect(review).toHaveCount(0);
    const field = page.getByRole('textbox', { name: 'Version', exact: true });
    await expect(field).toBeFocused({ timeout: 30000 });
    await expect(field).toBeInViewport();
    await page.keyboard.type('1.0.0');
    await expect(field).toHaveValue('1.0.0');
    await publishButton(page).click();

    await expect(page.getByTestId('publish-version-body')).toHaveText('Version 1.0.0 is published as a new version. Version 0.1.0 stays as it is.', { timeout: 60000 });
    await expect(review).not.toContainText('carried over');
    await expect(page.getByTestId('review-summary')).toContainText('2 files changed');
    await expect(page.getByTestId('review-summary')).toContainText('2 unchanged');
    await expect(page.getByTestId('review-unchanged')).toHaveText([/cover\.png.*Unchanged/, /notes\.md.*Unchanged/]);
    await page.getByTestId('publish-version-confirm').click();
    await expect(unchanged(page)).toContainText('Version 1.0.0 is published', { timeout: 120000 });
    expect(await published(page, 'weights.onnx')).toBe('OTHER WEIGHTS');
    expect(await published(page, 'notes.md')).toBe('NOTES\n');
  });
}

test('files of a draft from elsewhere are not called unchanged in a new version', async ({ page }) => {
  await openModel(page, { 'other.txt': 'ORIGINAL\n' });
  await onServer(page, async (am, { id }) => {
    const { manifest } = await am.read({ artifact_id: id, _rkwargs: true });
    await am.edit({ artifact_id: id, manifest, stage: true, _rkwargs: true });
    for (const [file_path, body] of [['other.txt', 'REPLACED ELSEWHERE\n'], ['extra.txt', 'ADDED ELSEWHERE\n']]) {
      await fetch(await am.put_file({ artifact_id: id, file_path, _rkwargs: true }), { method: 'PUT', body });
    }
  });
  await go(page, '/about');
  await open(page);
  await expect(publishButton(page)).toBeEnabled({ timeout: 90000 });
  await page.getByRole('textbox', { name: 'Version', exact: true }).fill('1.0.0');
  await publishButton(page).click();
  await expect(page.getByTestId('publish-had-unpublished')).toContainText('They are published as well.', { timeout: 60000 });
  await expect(reviewed(page, 'rdf.yaml')).toContainText('Changed');
  await expect(page.getByTestId('review-unchanged')).toHaveCount(0);
  await expect(page.getByTestId('review-summary')).not.toContainText('unchanged');
});

test('a published text that cannot be loaded does not stop the review', async ({ page }) => {
  await openModel(page, { 'other.txt': 'ORIGINAL\n' });
  await give(page, 'other.txt', 'REPLACED\n');
  await page.getByRole('button', { name: 'Overwrite' }).click({ timeout: 30000 });
  await expect(publishButton(page)).toBeEnabled({ timeout: 60000 });
  const isIt = (url: URL) => url.pathname.endsWith('/other.txt');
  await page.route(isIt, (route) => (route.request().method() === 'GET' ? route.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*' }, body: '' }) : route.continue()));
  await publishButton(page).click();
  await reviewed(page, 'other.txt').getByRole('button').first().click({ timeout: 60000 });
  await expect(reviewed(page, 'other.txt')).toContainText('could not be loaded', { timeout: 60000 });
  await page.unroute(isIt);
  await page.getByTestId('publish-version-confirm').click();
  await expect(unchanged(page)).toContainText('Your changes are published.', { timeout: 120000 });
  expect(await published(page, 'other.txt')).toBe('REPLACED\n');
});

test('with many files on a phone the buttons of the review stay in view, and the keyboard does it all', async ({ page }) => {
  await openModel(page);
  await page.locator('input[type="file"][aria-label="Upload files"]').first().setInputFiles(
    Array.from({ length: 24 }, (_, i) => ({ name: `file-with-a-rather-long-name-${i}.txt`, mimeType: '', buffer: Buffer.from(`${'word '.repeat(60)}\n`) })),
  );
  await expect(fileRow(page, 'file-with-a-rather-long-name-23.txt')).toBeVisible({ timeout: 60000 });
  await page.setViewportSize({ width: 360, height: 640 });
  await publishButton(page).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByTestId('review-summary')).toContainText('24 files changed', { timeout: 60000 });
  await expect(page.getByTestId('publish-version-confirm')).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId('publish-version-cancel')).toBeInViewport({ ratio: 1 });
  const first = page.getByTestId('review-file').first();
  await first.getByRole('button').first().focus();
  await page.keyboard.press('Enter');
  await expect(first.locator('[data-line="added"]')).toBeVisible();
  await expect(page.getByTestId('publish-version-confirm')).toBeInViewport({ ratio: 1 });
  const sideways = await page.getByTestId('publish-confirm-dialog').evaluate((dialog) =>
    Array.from(dialog.querySelectorAll('*')).filter((e) => !e.classList.contains('sr-only') && e.scrollWidth > e.clientWidth + 1 && getComputedStyle(e).overflowX !== 'visible').map((e) => e.className));
  expect(sideways, 'nothing is wider than the phone').toEqual([]);
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('publish-confirm-dialog')).toHaveCount(0);
  await expect(publishButton(page)).toBeFocused();
});

test('where it runs is one setting for both buttons, and each works by keyboard', async ({ page }) => {
  await openModel(page);
  await expect(page.getByText('Advanced Options')).toHaveCount(0);
  const [formatArrow, modelArrow] = [page.getByRole('button', { name: 'Format validation: options' }), page.getByRole('button', { name: 'Model testing: options' })];
  await formatArrow.focus();
  await page.keyboard.press('Enter');
  const format = page.getByRole('dialog', { name: 'Format validation' });
  await expect(format).toBeInViewport({ ratio: 1 });
  await expect(format.getByRole('checkbox'), 'the options of the test are not here').toHaveCount(0);
  await format.getByRole('radio', { name: 'deNBI' }).click();
  await format.getByText('Use your own service').click();
  await format.getByLabel('Service ID').fill('ws/my-own');
  await page.keyboard.press('Escape');
  await expect(format).toHaveCount(0);
  await expect(formatArrow).toBeFocused();

  await modelArrow.click();
  const testing = page.getByRole('dialog', { name: 'Model testing' });
  await testing.getByText('Use your own service').click();
  await expect(testing.getByLabel('Service ID')).toHaveValue('ws/my-own');
  await testing.getByRole('radio', { name: 'KTH' }).click();
  await expect(testing.getByRole('radio', { name: 'KTH' })).toHaveAttribute('aria-checked', 'true');
  await testing.getByLabel('Skip cache').check();
  await testing.getByRole('button', { name: 'Test model' }).click();
  await expect.poll(async () => (await service(page, 'calls')).find(([what]: any) => what === 'test')?.[1]).toMatchObject({ cache: 'skip', custom_environment: false });
  await page.getByRole('dialog').getByRole('button', { name: 'close' }).click();
  await page.getByRole('button', { name: 'Model test running. Open its steps.' }).click();
  await expect(page.getByText('Model Testing in Progress')).toBeVisible();
  await setService(page, { done: true });
  await page.getByRole('dialog').getByRole('button', { name: 'close' }).click();
  await expect(page.getByRole('button', { name: /^Model test passed/ })).toHaveText('Passed', { timeout: 30000 });

  await formatArrow.click();
  await expect(format.getByRole('radio', { name: 'KTH' })).toHaveAttribute('aria-checked', 'true');
});

test('a service that is away is no error, before the press and after it, and comes back by itself', async ({ page }) => {
  await openModel(page);
  await setService(page, { away: true });
  await page.getByRole('button', { name: 'Validate format' }).click();
  const [format, model_] = [page.getByRole('button', { name: 'Format validation unavailable' }), page.getByRole('button', { name: 'Model testing unavailable' })];
  await expect(format).toBeDisabled({ timeout: 30000 });
  await expect(model_).toBeDisabled();
  await format.hover({ force: true });
  await expect(page.getByText('Format validation is temporarily unavailable and will be back soon. Please check again later.')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByTestId('run-state')).toHaveCount(0);
  await expect(page.locator('main').getByText(/failed|error|runner/i)).toHaveCount(0);
  await setService(page, { away: false });
  await expect(page.getByRole('button', { name: 'Validate format' })).toBeEnabled({ timeout: 45000 });

  // A test that has begun: the dialog says it, without a verdict.
  await page.getByRole('button', { name: 'Test model' }).click();
  await expect(page.getByText('Model Testing in Progress')).toBeVisible({ timeout: 30000 });
  await setService(page, { away: true });
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Model testing is temporarily unavailable and will be back soon. Please check again later.', { timeout: 60000 });
  await expect(dialog).not.toContainText(/failed|error|lost/i);
  await dialog.getByRole('button', { name: 'close' }).click();
  await setService(page, { away: false, done: true });
  await page.getByRole('button', { name: 'Resume test' }).click({ timeout: 90000 });
  await expect(page.getByText('Model Test Complete')).toBeVisible({ timeout: 60000 });
  await dialog.getByRole('button', { name: 'close' }).click();
  await expect(page.getByRole('button', { name: /^Model test passed/ })).toBeVisible({ timeout: 30000 });
});

test('a real service that leaves during a test is no failure, and the run is kept', async ({ page, browser }) => {
  await openModel(page);
  const other = await (await browser.newContext()).newPage();
  await other.goto(`${BASE_URL}/`);
  await signIn(other);
  const id = await other.evaluate(async () => {
    const { server } = (window as any).__hyphaStore.getState();
    const service = await server.registerService({
      id: 'leaves-soon', config: { visibility: 'public' }, get_load: () => 0,
      validate: () => ({ success: true, details: 'fine' }), test: () => 'a-real-run', get_test_status: () => ({ submitted_at: 1, result: null }),
    });
    return service.id as string;
  });
  await page.getByRole('button', { name: 'Model testing: options' }).click();
  const options = page.getByRole('dialog', { name: 'Model testing' });
  await options.getByText('Use your own service').click();
  await options.getByLabel('Service ID').fill(id);
  await options.getByRole('button', { name: 'Test model' }).click({ timeout: 60000 });
  await expect(page.getByText('Model Testing in Progress')).toBeVisible({ timeout: 30000 });
  const stored = () => page.evaluate(() => Object.entries(localStorage).filter(([key]) => key.includes('runid')).map(([, value]) => value).join());
  await expect.poll(stored, { timeout: 30000 }).toContain('a-real-run');
  await other.context().close();

  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Model testing is temporarily unavailable and will be back soon. Please check again later.', { timeout: 90000 });
  await expect(dialog).not.toContainText(/failed|error|no longer/i);
  expect(await stored(), 'the run can still be picked up').toContain('a-real-run');
  await dialog.getByRole('button', { name: 'close' }).click();
  await expect(page.getByRole('button', { name: 'Model testing unavailable' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Format validation unavailable' })).toBeDisabled();
});

test('a run that the service does not know any more is no outage', async ({ page }) => {
  await openModel(page);
  await page.evaluate(() => {
    const store = (window as any).__hyphaStore;
    const real = store.getState().server;
    const server = Object.create(real);
    server.getService = async (id: string, options: any) => {
      const found = await real.getService(id, options);
      return /model-runner/.test(id)
        ? { ...found, get_test_status: async () => { throw new Error("RemoteError: KeyError: 'Unknown test_run_id'\nTraceback (most recent call last)"); } }
        : found;
    };
    store.setState({ server });
  });
  await page.getByRole('button', { name: 'Test model' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('This test run is no longer there, so it has no result. Please start a new one.', { timeout: 60000 });
  await dialog.getByRole('button', { name: 'close' }).click();
  await expect(page.getByRole('button', { name: 'Test model' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Validate format' })).toBeEnabled();
  await expect(page.getByRole('button', { name: 'Resume test' })).toHaveCount(0);
});

test('a validation is about the files as they would be published, and a test says that it is not', async ({ page }) => {
  await openModel(page);
  await fileRow(page, 'notes.md').getByRole('button', { name: 'Delete file' }).click({ force: true });
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await page.getByRole('button', { name: 'Validate format' }).click();
  await expect(page.getByRole('dialog', { name: 'Format validation failed' })).toContainText('notes.md', { timeout: 30000 });
  await page.getByRole('button', { name: 'Close validation results' }).click();
  await give(page, 'notes.md', 'NEW NOTES\n');
  await page.getByRole('button', { name: 'Overwrite' }).click({ timeout: 30000 });
  await expect(fileRow(page, 'notes.md').getByText('replacing', { exact: true })).toBeVisible({ timeout: 30000 });
  await page.getByRole('button', { name: 'Validate format' }).click();
  // A pass stands in nobody's way, and its details are one press away.
  const passed = page.getByRole('button', { name: 'Format validation passed. Open the result.' });
  await expect(passed).toBeVisible({ timeout: 30000 });
  await passed.click();
  await expect(page.getByRole('dialog', { name: 'Format validation passed' })).toContainText('It follows the format.');
  await page.getByRole('button', { name: 'Close validation results' }).click();

  const said = 'It tests version v0 as published, not your unpublished changes.';
  await page.getByRole('button', { name: 'Model testing: options' }).click();
  await expect(page.getByRole('dialog', { name: 'Model testing' })).toContainText(said);
  await setService(page, { done: true });
  await page.getByRole('dialog', { name: 'Model testing' }).getByRole('button', { name: 'Test model' }).click();
  await expect(page.getByTestId('test-note')).toHaveText(said, { timeout: 30000 });
  await expect.poll(async () => (await service(page, 'calls')).find(([what]: any) => what === 'test')?.[1].stage).toBe(false);
  await page.getByRole('dialog').getByRole('button', { name: 'close' }).click();

  // The review tab tests the same.
  await go(page, `/edit/${encodeURIComponent(model)}/stage?tab=review`);
  await page.getByRole('button', { name: 'Stay', exact: true }).click({ timeout: 5000 }).catch(() => {});
  await expect(page.getByText('Review & Actions')).toBeVisible({ timeout: 30000 });
  await page.getByRole('button', { name: 'Test model', exact: true }).click();
  await expect.poll(async () => (await service(page, 'calls')).filter(([what]: any) => what === 'test').map(([, args]: any) => args.stage), { timeout: 30000 }).toEqual([false, false]);
});
