/**
 * What this file covers: the download buttons beside the files of a model, and the arrays that Run Model reads. A large
 * file is asked for from the storage itself, by a redirect, a small one from the server.
 *
 * SIDE EFFECTS: none that stay. The model is made up in the browser, and nothing is downloaded. For Run Model see
 * madeUpRun.ts.
 */
import { test, expect, Page } from '@playwright/test';
import { BASE_URL } from './baseUrl';
import { npyOfChannels, openModel, RDF } from './madeUpRun';

test.use({ serviceWorkers: 'block', viewport: { width: 1440, height: 900 } });

const FILES = [{ name: 'weights.pt', size: 50e6 }, { name: 'rdf.yaml', size: 2000 }, { name: 'graph.json', size: 30e6 }].map((file) => ({ ...file, type: 'file', last_modified: 1 }));
const RECORD = {
  id: 'bioimage-io/made-up-model', alias: 'made-up-model', type: 'model', versions: [{ version: 'v0', created_at: 1 }], config: {}, staging: null,
  manifest: { type: 'model', name: 'Made up', description: 'x', version: '0.1.0', covers: [], tags: [] },
};

/** The page asks for these with `window.open`. They are noted, and nothing is opened. */
async function start(page: Page) {
  await page.addInitScript(() => {
    (window as any).__opened = [];
    window.open = (url) => { (window as any).__opened.push(String(url)); return null; };
  });
  await page.route((url) => url.pathname.includes('made-up-model'), (route) => route.fulfill({
    contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
    body: JSON.stringify(new URL(route.request().url()).pathname.endsWith('/files/') ? FILES : RECORD),
  }));
  await page.goto(`${BASE_URL}/#/about`);
  await page.waitForFunction(() => !!(window as any).__hyphaStore, null, { timeout: 60000 });
}
/** The name and the question of each address that was opened. */
const opened = (page: Page) => page.evaluate(() => ((window as any).__opened as string[]).map((url) => url.split('/files/')[1]));

test('on the page of a model', async ({ page }) => {
  await start(page);
  await page.evaluate(() => { window.location.hash = '/artifacts/made-up-model'; });
  await page.getByText('Files', { exact: true }).first().click({ timeout: 60000 });
  for (const { name } of FILES) await page.getByText(name, { exact: true }).click({ timeout: 30000 });
  expect(await opened(page)).toEqual(['weights.pt?use_proxy=false', 'rdf.yaml', 'graph.json?use_proxy=false']);
});

test('on the edit page, also for a file that is opened there', async ({ page }) => {
  await start(page);
  await page.evaluate(({ record, files }) => {
    const user = { id: 'nobody', email: 'nobody@example.invalid', is_anonymous: false };
    (window as any).__hyphaStore.setState({
      isLoggedIn: true, isConnected: true, user,
      server: { config: { user, workspace: 'made-up' }, getService: async () => { throw new Error('made up: none'); } },
      artifactManager: {
        read: async ({ artifact_id, silent }: any) => ((window as any).__reads = [...((window as any).__reads ?? []), [artifact_id, silent]]) && (artifact_id === record.id ? { ...record, created_by: user.id, _permissions: { [user.id]: '*' } } : { config: { permissions: {} } }),
        list_files: async ({ dir_path }: any) => (dir_path ? [] : files), list: async () => [],
        get_file: async ({ file_path, use_proxy }: any) => {
          (window as any).__files = { ...(window as any).__files, [file_path]: use_proxy };
          throw new Error('made up: not there');
        },
      },
    });
    window.location.hash = `/edit/${encodeURIComponent(record.id)}`;
  }, { record: RECORD, files: FILES });
  for (const { name } of FILES) {
    const row = page.locator('div.group', { has: page.getByText(name, { exact: true }) }).last();
    await row.hover({ timeout: 60000 });
    await row.getByRole('button', { name: 'Download file' }).click();
  }
  await page.getByText('graph.json', { exact: true }).last().click();
  await expect.poll(() => page.evaluate(() => (window as any).__files)).toMatchObject({ 'graph.json': false, 'rdf.yaml': undefined });
  // None of it is a visit, neither to the model nor to the collection.
  const reads: [string, boolean | undefined][] = await page.evaluate(() => (window as any).__reads);
  expect(reads.map(([id]) => id)).toContain('bioimage-io/bioimage.io');
  expect(reads.filter(([, silent]) => !silent)).toEqual([]);

  const [large, small] = await opened(page);
  expect(large).toMatch(/^weights\.pt\?(version=[^&]+&)?use_proxy=false$/);
  expect(small).toMatch(/^rdf\.yaml(\?version=[^&]+)?$/);
});

test('the sample and the reference output of Run Model', async ({ page }) => {
  test.skip(!process.env.HYPHA_TOKEN, 'HYPHA_TOKEN is not set');
  test.setTimeout(120000);
  const [input] = RDF.inputs;
  const [output] = RDF.outputs;
  const rdf = { ...RDF, inputs: [{ ...input, test_tensor: { source: 'in.npy' } }], outputs: [{ ...output, test_tensor: { source: 'out.npy' } }] };
  const array = npyOfChannels([1, 1, 16, 16], 1);
  await openModel(page, { rdf, image: [16, 16], files: { 'in.npy': array, 'out.npy': array } });
  // What the server says about them. The files themselves are small here.
  await page.route((url) => url.pathname.endsWith('/made-up-model/files/'), (route) => route.fulfill({
    contentType: 'application/json', headers: { 'access-control-allow-origin': '*' },
    body: JSON.stringify([{ name: 'in.npy', type: 'file', size: 1152 }, { name: 'out.npy', type: 'file', size: 50e6 }]),
  }));
  const read: string[] = [];
  page.on('request', (request) => {
    const { pathname, searchParams } = new URL(request.url());
    if (pathname.endsWith('.npy')) read.push(`${pathname.split('/').pop()} ${searchParams.get('use_proxy')}`);
  });
  const says = page.getByTestId('runner-status');
  await page.getByRole('button', { name: 'Load Sample Image' }).click();
  await expect(says).toHaveText('Test input loaded successfully!', { timeout: 30000 });
  await page.getByRole('button', { name: 'Show Reference Output' }).click();
  await expect(says).toHaveText('Test output loaded successfully!', { timeout: 30000 });
  expect(read).toEqual(['in.npy true', 'out.npy false']);
});
