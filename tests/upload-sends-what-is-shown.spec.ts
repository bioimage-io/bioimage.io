/**
 * What the upload page sends for a file is what the person sees on the page.
 *
 * The page lets people edit the text files of a package. At the upload it read every file of a ZIP
 * from the ZIP again, so those edits were lost without a word. For single files the edit was sent,
 * but the manifest got the checksum of the file on the disk.
 *
 * NOTHING HERE IS LIVE. The uploads go to tests/uploadSink.ts, a server on this machine, and the rest
 * of the store is made up. Needs a dev server, because a production build has no `__hyphaStore`.
 */
import { test, expect, Page } from '@playwright/test';
import { createHash } from 'crypto';
import JSZip from 'jszip';
import yaml from 'js-yaml';
import { startUploadSink, UploadSink } from './uploadSink';
import { BASE_URL } from './baseUrl';

test.use({ serviceWorkers: 'block', viewport: { width: 1280, height: 900 } });
test.describe.configure({ timeout: 180000 });

let sink: UploadSink;
test.beforeAll(async () => { sink = await startUploadSink(); });
test.afterAll(async () => { await sink?.close(); });
test.beforeEach(() => sink.reset());

const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

const README = Buffer.from('# As it was on the disk\n');
// "é" as an old editor on Windows writes it. This is not UTF-8.
const LATIN = Buffer.from([0x4d, 0x61, 0x72, 0x69, 0xe9, 0x0a]);
const MANIFEST = Buffer.from([
  'type: model',
  'format_version: 0.5.3',
  'name: made up for a test of the upload page',
  'description: never leaves this machine',
  'authors:',
  '  - name: Nobody',
  'license: MIT',
  'documentation:',
  '  source: README.md',
  `  sha256: ${sha256(README)}`,
  'weights:',
  '  pytorch_state_dict:',
  '    source: weights.pt',
  `    sha256: ${sha256(Buffer.from('weights'))}`,
  '',
].join('\n'));

const PACKAGE: Record<string, Buffer> = {
  'rdf.yaml': MANIFEST,
  'README.md': README,
  'weights.pt': Buffer.from('weights'),
  'authors.txt': LATIN,
};

async function open(page: Page, as: 'single files' | 'a ZIP', files: Record<string, Buffer>) {
  await page.goto(`${BASE_URL}/#/upload`);
  await page.waitForFunction(() => !!(window as any).__hyphaStore, null, { timeout: 60000 });
  await page.evaluate((to) => {
    const user = { email: 'nobody@example.invalid', id: 'nobody', is_anonymous: false };
    (window as any).__hyphaStore.setState({
      isLoggedIn: true,
      user,
      artifactManager: {
        read: async () => ({ config: { permissions: {} }, manifest: {} }),
        create: async () => {
          (window as any).__created = ((window as any).__created ?? 0) + 1;
          return { id: `made-up/package-${(window as any).__created}` };
        },
        edit: async (args: any) => {
          if ((window as any).__dropEdits > 0) {
            (window as any).__dropEdits -= 1;
            throw new Error('Connection lost');
          }
          (window as any).__manifest = args.manifest;
          return {};
        },
        put_file: async (args: any) => {
          const { __holdFile, __refuseFile } = window as any;
          if (args.file_path === __holdFile) await new Promise<void>((go) => { (window as any).__letGo = go; });
          if (args.file_path === __refuseFile) {
            (window as any).__refuseFile = null;
            throw new Error('PermissionError: made up');
          }
          return `${to}/ok/${encodeURIComponent(args.file_path)}`;
        },
        list_files: async () => (await fetch(`${to}/__record`)).json(),
      },
      server: {
        config: { user, workspace: 'made-up' },
        getService: async () => ({
          id: 'made-up/model-runner',
          get_load: async () => 0,
          validate: async () => ({ success: true, details: 'ok' }),
        }),
      },
    });
  }, sink.url);
  const input = page.locator('input[type="file"]:not([webkitdirectory])').first();
  if (as === 'a ZIP') {
    const zip = new JSZip();
    Object.entries(files).forEach(([name, bytes]) => zip.file(name, bytes));
    const buffer = await zip.generateAsync({ type: 'nodebuffer' });
    await input.setInputFiles({ name: 'package.zip', mimeType: 'application/zip', buffer });
  } else {
    await input.setInputFiles(Object.entries(files).map(([name, buffer]) => ({ name, mimeType: '', buffer })));
  }
}

/** Replaces the whole text of a file in the editor. */
async function retype(page: Page, name: string, text: string, before = 'As it was') {
  // The page opens the manifest by itself, a moment after the files are listed.
  const something = page.getByRole('heading', { name: 'Basic Information' }).or(page.locator('.monaco-editor'));
  await expect(something.first()).toBeVisible({ timeout: 30000 });
  await page.getByText(name, { exact: true }).click();
  const editor = page.locator('.monaco-editor').first();
  await expect(editor.locator('.view-lines')).toContainText(before, { timeout: 60000 });
  await editor.click();
  await page.keyboard.press('ControlOrMeta+A');
  await page.keyboard.press('Delete');
  if (text) await page.keyboard.type(text);
}

/** Presses everything a contributor has to press. */
async function startUpload(page: Page, updatesReference: boolean) {
  await page.getByRole('button', { name: /^Validate/ }).click({ timeout: 30000 });
  await expect(page.getByText('Format validation passed')).toBeVisible({ timeout: 30000 });
  await page.getByRole('button', { name: /^Upload$/ }).click();
  await page.getByRole('button', { name: /i agree and continue upload/i }).click();
  // The page asks before it changes a checksum in the manifest.
  if (updatesReference) await page.getByRole('button', { name: /update & continue/i }).click({ timeout: 20000 });
}

/** The whole upload, to its end. */
async function upload(page: Page, updatesReference: boolean) {
  await startUpload(page, updatesReference);
  await expect.poll(() => page.evaluate(() => (window as any).__manifest?.file_sha256 ?? null), {
    message: 'the upload came to its end', timeout: 40000,
  }).not.toBeNull();
}

const stored = (name: string) => sink.record().find((entry) => entry.name === name);

async function expectOneChecksum(page: Page, name: string) {
  const manifest = yaml.load(stored('bioimageio.yaml')!.bytes!.toString()) as any;
  const recorded = await page.evaluate(() => (window as any).__manifest.file_sha256);
  expect(recorded[name], 'the checksum recorded for the file').toBe(stored(name)!.sha256);
  if (name === 'README.md') expect(manifest.documentation.sha256, 'the one in the manifest').toBe(stored(name)!.sha256);
}

for (const as of ['a ZIP', 'single files'] as const) {
  test(`${as}: an edited file is stored as edited, with its checksum`, async ({ page }) => {
    await open(page, as, PACKAGE);
    await retype(page, 'README.md', 'Edited on the page');
    await upload(page, true);
    expect(stored('README.md')!.bytes!.toString()).toBe('Edited on the page');
    await expectOneChecksum(page, 'README.md');
  });

  test(`${as}: a file that was emptied is stored empty`, async ({ page }) => {
    await open(page, as, PACKAGE);
    await retype(page, 'README.md', '');
    await upload(page, true);
    expect(stored('README.md')!.size).toBe(0);
    await expectOneChecksum(page, 'README.md');
  });

  test(`${as}: files nobody edited are stored byte for byte, an empty one too`, async ({ page }) => {
    await open(page, as, { ...PACKAGE, 'empty.txt': Buffer.alloc(0) });
    await upload(page, false);
    for (const [name, bytes] of Object.entries({ ...PACKAGE, 'empty.txt': Buffer.alloc(0) })) {
      if (name === 'rdf.yaml') continue;
      expect(stored(name)?.bytes?.toString('hex'), name).toBe(bytes.toString('hex'));
      await expectOneChecksum(page, name);
    }
  });
}

const editorText = (page: Page) => page.locator('.monaco-editor .view-lines').first();

test('during the upload the editor shows the edited text, and takes no more', async ({ page }) => {
  await open(page, 'single files', PACKAGE);
  await page.evaluate(() => { (window as any).__holdFile = 'weights.pt'; });
  await retype(page, 'README.md', 'Edited on the page');
  await startUpload(page, true);

  await page.waitForFunction(() => !!(window as any).__letGo, null, { timeout: 30000 });
  await expect(editorText(page)).toHaveText('Edited on the page', { timeout: 20000 });
  await editorText(page).click();
  await page.keyboard.type(' LATE');
  await expect(editorText(page)).toHaveText('Edited on the page');

  await page.evaluate(() => (window as any).__letGo());
  await expect.poll(() => stored('weights.pt')?.size, { timeout: 20000 }).toBe(7);
  expect(stored('README.md')!.bytes!.toString()).toBe('Edited on the page');
});

test('a license given as a file is shown in the form, and is uploaded as it is given', async ({ page }) => {
  const terms = Buffer.from('MY TERMS\n');
  const license = { source: 'LICENSE.txt', sha256: sha256(terms) };
  await open(page, 'single files', {
    ...PACKAGE, 'LICENSE.txt': terms,
    'rdf.yaml': Buffer.from(MANIFEST.toString().replace('license: MIT', `license:\n  source: ${license.source}\n  sha256: ${license.sha256}`)),
  });
  await expect(page.getByRole('combobox', { name: 'License' })).toHaveValue('Custom license: LICENSE.txt', { timeout: 30000 });
  await page.getByRole('textbox', { name: /^Description/ }).first().fill('changed in the form');
  await upload(page, false);
  const manifest = yaml.load(stored('bioimageio.yaml')!.bytes!.toString()) as any;
  expect(manifest).toMatchObject({ description: 'changed in the form', license });
});

for (const as of ['a ZIP', 'single files'] as const) {
  test(`${as}: the yaml is stored with its comments and its layout, and with what the upload adds`, async ({ page }) => {
    const byHand = `# written by hand\n${MANIFEST.toString().replace('name: made', 'tags: [one, two]  # two of them\nname: made')}`;
    await open(page, as, { ...PACKAGE, 'rdf.yaml': Buffer.from(byHand) });
    await retype(page, 'README.md', 'Edited on the page');
    await upload(page, true);
    const lines = stored('bioimageio.yaml')!.bytes!.toString().split('\n');
    const checksum = `  sha256: ${sha256(README)}`;
    const gone = byHand.split('\n').filter((line) => !lines.includes(line));
    expect(gone, 'only the checksum of the edited file goes').toEqual([checksum]);
    const added = lines.filter((line) => !byHand.split('\n').includes(line));
    expect(added.map((line) => line.trim().split(':')[0]).sort()).toEqual(['email', 'id', 'id_emoji', 'sha256', 'uploader']);
  });
}

test('after a failed upload the edits are still there, and the next one goes on with the same draft', async ({ page }) => {
  await open(page, 'single files', PACKAGE);
  await page.evaluate(() => { (window as any).__refuseFile = 'weights.pt'; });
  await retype(page, 'README.md', 'Edited on the page');
  await startUpload(page, true);
  const report = page.getByRole('dialog');
  await expect(report).toContainText('Your files and edits are still here.', { timeout: 30000 });
  await report.getByRole('button', { name: /close/i }).first().click();

  await expect(editorText(page)).toHaveText('Edited on the page', { timeout: 20000 });
  await editorText(page).click();
  await page.keyboard.press('Control+End');
  await page.keyboard.type(' and once more');
  await upload(page, true);
  expect(stored('README.md')!.bytes!.toString()).toBe('Edited on the page and once more');
  expect(stored('weights.pt')!.size).toBe(7);
  expect(await page.evaluate(() => (window as any).__created), 'drafts in the collection').toBe(1);
});

test('a connection lost while the manifest is written costs nothing', async ({ page }) => {
  await open(page, 'single files', PACKAGE);
  await page.evaluate(() => { (window as any).__dropEdits = 1; });
  await upload(page, false);
  expect(stored('weights.pt')!.size).toBe(7);
});

test('Cancel on the terms leaves the upload ready to start', async ({ page }) => {
  await open(page, 'single files', PACKAGE);
  await page.getByRole('button', { name: /^Validate/ }).click({ timeout: 30000 });
  await page.getByRole('button', { name: /^Upload$/ }).click({ timeout: 30000 });
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('button', { name: /^Upload$/ })).toBeEnabled();
});

for (const edited of [true, false]) {
  test(`looking at two ${edited ? 'edited' : 'untouched'} files during an upload mixes up nothing`, async ({ page }) => {
    await open(page, 'single files', { ...PACKAGE, 'notes.md': Buffer.from('The notes') });
    if (edited) {
      await retype(page, 'README.md', 'Edited on the page');
      await retype(page, 'notes.md', 'Edited notes', 'The notes');
    } else {
      for (const [name, text] of [['README.md', 'As it was'], ['notes.md', 'The notes']]) {
        await page.getByText(name, { exact: true }).click();
        await expect(editorText(page)).toContainText(text, { timeout: 30000 });
      }
    }
    const [readme, notes] = edited ? ['Edited on the page', 'Edited notes'] : ['# As it was on the disk', 'The notes'];
    // The first file to be sent, so that none of these texts is dropped from the page yet.
    await page.evaluate(() => { (window as any).__holdFile = (window as any).__refuseFile = 'README.md'; });
    await startUpload(page, edited);
    await page.waitForFunction(() => !!(window as any).__letGo, null, { timeout: 30000 });
    for (const [name, text] of [['README.md', readme], ['notes.md', notes], ['README.md', readme], ['notes.md', notes]]) {
      await page.getByText(name, { exact: true }).click();
      await expect(editorText(page)).toHaveText(text, { timeout: 20000 });
    }
    await page.evaluate(() => { (window as any).__holdFile = null; (window as any).__letGo(); });
    const report = page.getByRole('dialog');
    await expect(report).toContainText('Your files and edits are still here.', { timeout: 30000 });
    await report.getByRole('button', { name: /close/i }).first().click();

    // The checksums are right since the first run, so nothing is asked.
    await upload(page, false);
    expect(stored('README.md')!.bytes!.toString().trim()).toBe(readme);
    expect(stored('notes.md')!.bytes!.toString()).toBe(notes);
  });
}

test('during the upload the form takes no tag and no license', async ({ page }) => {
  await open(page, 'single files', PACKAGE);
  await page.evaluate(() => { (window as any).__holdFile = 'weights.pt'; });
  await expect(page.getByRole('combobox', { name: 'Tags' })).toBeEnabled({ timeout: 30000 });
  await startUpload(page, false);
  await page.waitForFunction(() => !!(window as any).__letGo, null, { timeout: 30000 });
  await expect(page.getByRole('combobox', { name: 'Tags' })).toBeDisabled();
  await expect(page.getByRole('combobox', { name: 'License' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Filter by tags' })).toHaveCount(0);
  await page.evaluate(() => (window as any).__letGo());
});
