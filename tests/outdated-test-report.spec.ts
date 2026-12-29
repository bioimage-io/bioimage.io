/**
 * What this file covers: the edit page says that a test report is out of date when a file of the model was
 * changed after the test, and only then.
 *
 * SIDE EFFECTS: every case makes one small model in the workspace of the signed-in account and deletes it
 * again, also after a failure. The report is made up, and nothing is tested.
 *
 * Needs a dev server and a token, see hyphaToken.ts. Without one the cases fail: skipped ones would look as if
 * they had passed.
 */
import { test, expect, Page } from '@playwright/test';
import { BASE_URL } from './baseUrl';
import { hyphaToken } from './hyphaToken';
import { HYPHA_URL } from './hyphaUrl';

test.setTimeout(120000);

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

// A report holds the date of the newest file it was made with. One that is up to date has exactly that date.
for (const [when, earlier, says] of [['before the last change', 1, 'Out of date'], ['with the files as they are', 0, 'Passed']] as const) {
  test(`a report made ${when} is shown as "${says}"`, async ({ page }) => {
    const token = hyphaToken();
    const alias = `edit-outdated-e2e-${Date.now()}`;
    await page.goto(`${BASE_URL}/`);
    await page.waitForFunction(() => !!(window as any).__hyphaStore, null, { timeout: 60000 });
    await page.evaluate((login) => (window as any).__hyphaStore.getState().connect(login), { server_url: HYPHA_URL, token });
    model = await onServer(page, async (am, { alias: name }) => (await am.create({
      alias: name, type: 'model', manifest: { id: name, name: 'made up', description: 'made and deleted by a test', type: 'model' }, stage: true, _rkwargs: true,
    })).id as string, { alias });
    const newest = await onServer(page, async (am, { id, text }) => {
      const sent = await fetch(await am.put_file({ artifact_id: id, file_path: 'rdf.yaml', _rkwargs: true }), { method: 'PUT', body: text });
      if (!sent.ok) throw new Error(`The file was not taken: ${sent.status}`);
      await am.commit({ artifact_id: id, _rkwargs: true });
      const files = await am.list_files({ artifact_id: id, _rkwargs: true });
      return Math.max(...files.map((file: any) => file.last_modified)) as number;
    }, { id: model, text: `id: ${alias}\nname: made up\ndescription: made and deleted by a test\ntype: model\nversion: 0.1.0\n` });
    expect(newest, 'the server dates its files').toBeGreaterThan(1e9);

    await page.route(new RegExp(`test-report-${alias}`), (route) => route.fulfill({
      status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
      body: JSON.stringify({ name: 'made up', status: 'passed', details: [], latest_remote_modified: newest - earlier }),
    }));
    await page.evaluate((hash) => { window.location.hash = hash; }, `/edit/${encodeURIComponent(model)}`);

    const result = page.getByRole('button', { name: /^Model test passed/ });
    await expect(result).toHaveText(says, { timeout: 60000 });
    // The dates of the files arrive on their own, so it must also stay that way.
    await page.waitForTimeout(3000);
    await expect(result).toHaveText(says);
    await expect(page.getByRole('tooltip').filter({ hasText: 'Test report is outdated.' })).toHaveCount(says === 'Passed' ? 0 : 1);
  });
}
