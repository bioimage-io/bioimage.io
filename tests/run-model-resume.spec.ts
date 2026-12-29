/**
 * What this file covers: a model run whose service leaves is kept, and can be resumed when the service answers
 * again. A run that ended, whatever way, is not offered.
 *
 * SIDE EFFECTS: none that stay. The model, the image viewer and the results are made up in the browser. The
 * service is registered by a second tab, in the workspace of the signed-in account, and goes with it.
 */
import { test, expect, Page } from '@playwright/test';
import path from 'path';
import { BASE_URL } from './baseUrl';
import { HYPHA_URL } from './hyphaUrl';

const TOKEN = process.env.HYPHA_TOKEN || '';
test.skip(!TOKEN, 'HYPHA_TOKEN is not set');
test.setTimeout(240000);
test.use({ serviceWorkers: 'block' });

const HYPHA_RPC = path.join(__dirname, '../node_modules/hypha-rpc/dist/hypha-rpc-websocket.min.js');
const AWAY = 'Running models is temporarily unavailable and will be back soon. Please check again later.';
const AXES = [{ type: 'batch', size: 1 }, { type: 'channel', channel_names: ['one'] }, { type: 'space', id: 'y', size: 16 }, { type: 'space', id: 'x', size: 16 }];
const RDF = {
  format_version: '0.5.4', type: 'model', name: 'Made up', description: 'x', version: '0.1.0',
  inputs: [{ id: 'image', axes: AXES }], outputs: [{ id: 'result', axes: AXES }],
};
// The viewer is shown in the frame of the cover, so the model has one.
/** A viewer that holds one small image and shows nothing. */
const VIEWER = `<!doctype html><script src="/hypha-rpc.js"></script><script>
  window.hyphaWebsocketClient.setupLocalClient({ enable_execution: false }).then((api) => api.export({
    setup() {}, getImage: () => ({ _rtype: 'ndarray', _rdtype: 'uint8', _rshape: [16, 16], _rvalue: new Uint8Array(256) }),
    viewImage() {}, runMacro() {},
  }));
</script>`;

/** The service, in a tab with a connection of its own. It is gone when the tab is closed. */
async function openService(page: Page, next: Record<string, unknown> = { state: 'running', result: null }) {
  const tab = await page.context().newPage();
  await tab.addScriptTag({ path: HYPHA_RPC });
  await tab.evaluate(async ({ login, status }) => {
    const w = window as any;
    w.__asked = [];
    w.__next = status;
    const server = await w.hyphaWebsocketClient.connectToServer(login);
    await server.registerService({
      id: 'made-up-run', name: 'made up', type: 'made-up', config: { visibility: 'public' },
      get_load: () => 0,
      infer: () => 'ij-made-up',
      get_infer_status: ({ request_id }: any) => { w.__asked.push(request_id); return { submitted_at: Date.now() / 1000, ...w.__next }; },
    });
    w.__workspace = server.config.workspace;
  }, { login: { server_url: HYPHA_URL, token: TOKEN }, status: next });
  await page.bringToFront();
  return {
    /** Whoever runs it, like the page looks for the real one. */
    id: `${await tab.evaluate(() => (window as any).__workspace)}/*:made-up-run`,
    asked: () => tab.evaluate(() => (window as any).__asked as string[]),
    say: (status: Record<string, unknown>) => tab.evaluate((to) => { (window as any).__next = to; }, status),
    leave: () => tab.close(),
  };
}
const kept = (page: Page) => page.evaluate(() => JSON.parse(localStorage.getItem('bioimageio:runid:infer:made-up-model') ?? 'null')?.runId ?? null);
const resume = (page: Page) => page.getByRole('button', { name: 'Resume run' });

/** Opens a made-up model, and starts a run that goes on until something else is said. */
async function startRun(page: Page) {
  await page.route('https://ij.imjoy.io/**', (route) => (route.request().url().endsWith('/hypha-rpc.js')
    ? route.fulfill({ path: HYPHA_RPC, contentType: 'text/javascript' })
    : route.fulfill({ contentType: 'text/html', body: VIEWER })));
  await page.route((url) => url.pathname.includes('made-up-model'), (route) => {
    const url = route.request().url();
    const body = /\.yaml/.test(url) ? RDF
      : url.includes('test-report') ? { name: 'made up', status: 'passed', score: 7.5, tested_at: 1, details: [], manifest: { score: 7.5 } }
        : { id: 'bioimage-io/made-up-model', alias: 'made-up-model', type: 'model', versions: [{ version: 'v0', created_at: 1 }], config: {}, manifest: { ...RDF, covers: ['cover.png'], tags: [] } };
    return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${BASE_URL}/`);
  await page.waitForFunction(() => !!(window as any).__hyphaStore, null, { timeout: 60000 });
  await page.evaluate((login) => (window as any).__hyphaStore.getState().connect(login), { server_url: HYPHA_URL, token: TOKEN });
  const service = await openService(page);
  const go = (hash: string) => page.evaluate((to) => { window.location.hash = to; }, hash);
  const open = async () => {
    await go('/artifacts/made-up-model');
    await page.getByRole('button', { name: 'Test Run Model' }).click({ timeout: 60000 });
  };
  const run = page.getByRole('button', { name: 'Run Model', exact: true });
  await open();
  await page.getByRole('button', { name: 'Advanced Options' }).click({ timeout: 60000 });
  await page.locator('label', { hasText: 'Service ID' }).locator('xpath=../..').locator('input').fill(service.id);
  // It is set up with the service that was chosen when the model is opened again.
  await go('/about');
  await open();
  await expect(run).toBeEnabled({ timeout: 60000 });
  await run.click();
  await expect.poll(service.asked, { timeout: 30000 }).toContain('ij-made-up');
  await expect.poll(() => kept(page)).toBe('ij-made-up');
  return service;
}

test('a run whose service leaves can be resumed when it answers again', async ({ page }) => {
  const service = await startRun(page);
  await service.leave();
  await expect(page.getByTestId('runner-status')).toHaveText(AWAY, { timeout: 60000 });
  expect(await kept(page), 'the run is still known').toBe('ij-made-up');
  await expect(resume(page), 'nobody is there to resume it').toHaveCount(0);

  const next = await openService(page, { state: 'done', result: {} });
  await expect(resume(page)).toBeVisible({ timeout: 90000 });
  await resume(page).click();
  await expect(page.getByText('Reconnected run finished.', { exact: false })).toBeVisible({ timeout: 30000 });
  expect(await next.asked(), 'it is the same run').toEqual(['ij-made-up']);
  expect(await kept(page)).toBeNull();
  await expect(resume(page)).toHaveCount(0);
});

for (const [how, result] of [['failed', { error: 'ValueError: Graph disconnected' }], ['brought a result nobody can read', 5]] as const) {
  test(`a resumed run that ${how} is over as well`, async ({ page }) => {
    const service = await startRun(page);
    await service.leave();
    await expect(page.getByTestId('runner-status')).toHaveText(AWAY, { timeout: 60000 });
    await openService(page, { state: 'done', result });
    await resume(page).click({ timeout: 90000 });
    await expect.poll(() => kept(page), { timeout: 30000 }).toBeNull();
    await expect(page.getByTestId('runner-status')).toContainText('Please re-run.');
    await expect(resume(page)).toHaveCount(0);
  });
}

for (const [how, next, says] of [
  ['failed', { state: 'failed', result: { error: 'ValueError: Graph disconnected' } }, /Failed to run the model|Graph disconnected/],
  ['was cancelled', { state: 'cancelled', result: { error: 'cancelled' } }, /Model run cancelled/],
  ['brought a result nobody can read', { state: 'done', result: { result: 5 } }, /./],
  ['brought no set of results', { state: 'done', result: 5 }, /It returned a single number/],
] as const) {
  test(`a run that ${how} is over, and is not offered again`, async ({ page }) => {
    const service = await startRun(page);
    await service.say(next);
    await expect.poll(() => kept(page), { timeout: 30000 }).toBeNull();
    await expect(page.getByTestId('runner-status')).toContainText(says, { timeout: 30000 });
    await expect(resume(page)).toHaveCount(0);
  });
}
