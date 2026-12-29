/**
 * What this file covers: a file given to a draft that was never published is saved at once, and the page then
 * writes its checksum, the uploader and any other checksum that differs into the yaml. Nothing else in it changes.
 *
 * SIDE EFFECTS: makes one small model in the workspace of the signed-in account and deletes it again, also
 * after a failure. Nothing is written into a collection.
 *
 * Needs a dev server and HYPHA_TOKEN.
 */
import { test, expect, Page } from '@playwright/test';
import { createHash } from 'crypto';
import { BASE_URL } from './baseUrl';
import { HYPHA_URL } from './hyphaUrl';

const TOKEN = process.env.HYPHA_TOKEN || '';
test.skip(!TOKEN, 'HYPHA_TOKEN is not set, and this spec makes a real model');
test.setTimeout(180000);

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

/** Runs in the page, with its own connection to the server. */
const onServer = <T,>(page: Page, work: (am: any, args: any) => Promise<T>, args: Record<string, unknown>): Promise<T> =>
  page.evaluate(
    // eslint-disable-next-line no-new-func
    ({ source, args: given }) => new Function(`return (${source})`)()((window as any).__hyphaStore.getState().artifactManager, given),
    { source: work.toString(), args },
  ) as Promise<T>;

let model = '';
test.afterEach(async ({ page }) => {
  if (!model) return;
  await onServer(page, (am, { id }) => am.delete({ artifact_id: id, delete_files: true, _rkwargs: true }), { id: model });
  model = '';
});

test('a file given to a draft changes only the lines about it in the yaml', async ({ page }) => {
  const alias = `edit-yaml-e2e-${Date.now()}`;
  const yaml = [
    '# written by hand', `id: ${alias}`, 'id_emoji: 🧪', 'name: as it was  # for now', 'description: a small model', 'type: model', 'version: 0.1.0',
    'tags: [one, two]', `documentation: {source: notes.md, sha256: ${sha256('OLD')}}  # read me`, 'covers: []', 'license: MIT',
    'attachments:', '- source: more.txt', `  sha256: ${'0'.repeat(64)}`, '# the end', '',
  ].join('\n');
  await page.goto(`${BASE_URL}/`);
  await page.waitForFunction(() => !!(window as any).__hyphaStore, null, { timeout: 60000 });
  await page.evaluate(({ server_url, token }) => (window as any).__hyphaStore.getState().connect({ server_url, token }), { server_url: HYPHA_URL, token: TOKEN });
  model = await onServer(page, async (am, { alias: name, files, manifest }) => {
    const { id } = await am.create({ alias: name, type: 'model', manifest, stage: true, _rkwargs: true });
    for (const [file_path, body] of Object.entries(files as Record<string, string>)) {
      await fetch(await am.put_file({ artifact_id: id, file_path, _rkwargs: true }), { method: 'PUT', body });
    }
    return id as string;
  }, {
    alias,
    files: { 'rdf.yaml': yaml, 'notes.md': 'OLD', 'more.txt': 'MORE' },
    manifest: { id: alias, id_emoji: '🧪', name: 'as it was', description: 'a small model', type: 'model', file_sha256: { 'more.txt': sha256('MORE') } },
  });

  // Opened at the other file, because the form adds the uploader itself.
  await page.evaluate((hash) => { window.location.hash = hash; }, `/edit/${encodeURIComponent(model)}/stage?tab=@notes.md`);
  await expect(page.locator('.monaco-editor .view-lines').first()).toContainText('OLD', { timeout: 60000 });
  await page.locator('input[type="file"][aria-label="Upload files"]').first()
    .setInputFiles({ name: 'notes.md', mimeType: '', buffer: Buffer.from('NEW') });
  await page.getByRole('button', { name: 'Overwrite' }).click({ timeout: 30000 });
  await page.getByRole('button', { name: 'Update & Continue' }).click({ timeout: 30000 });

  const stored = () => onServer(page, async (am, { id }) =>
    (await fetch(await am.get_file({ artifact_id: id, file_path: 'rdf.yaml', version: 'stage', _rkwargs: true }))).text(), { id: model });
  await expect.poll(stored, { timeout: 60000 }).toContain(sha256('NEW'));
  await expect.poll(stored, { timeout: 60000 }).toContain('uploader');
  const email = await page.evaluate(() => (window as any).__hyphaStore.getState().user.email);
  expect(await stored()).toBe(
    yaml.replace(sha256('OLD'), sha256('NEW')).replace('0'.repeat(64), sha256('MORE'))
      .replace('# the end', `uploader:\n  email: ${email}\n# the end`),
  );
});
