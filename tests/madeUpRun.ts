/**
 * A model run in which everything but the page is made up: the model, the image viewer and the service.
 *
 * The service is registered by a second tab, in the workspace of the signed-in account, and goes with it.
 */
import { expect, Page } from '@playwright/test';
import path from 'path';
import { BASE_URL } from './baseUrl';
import { HYPHA_URL } from './hyphaUrl';

const TOKEN = process.env.HYPHA_TOKEN || '';
/** Of its own for each test process, so that two at the same time do not reach each other's service. */
const SERVICE = `made-up-run-${process.pid}`;
const HYPHA_RPC = path.join(__dirname, '../node_modules/hypha-rpc/dist/hypha-rpc-websocket.min.js');
export const AXES = [{ type: 'batch', size: 1 }, { type: 'channel', channel_names: ['one'] }, { type: 'space', id: 'y', size: 16 }, { type: 'space', id: 'x', size: 16 }];
export const RDF = {
  format_version: '0.5.4', type: 'model', name: 'Made up', description: 'x', version: '0.1.0',
  inputs: [{ id: 'image', axes: AXES }], outputs: [{ id: 'result', axes: AXES }],
};
/** A viewer that holds one image, dark to bright, and shows nothing. */
const viewer = (shape: number[]) => `<!doctype html><script src="/hypha-rpc.js"></script><script>
  window.hyphaWebsocketClient.setupLocalClient({ enable_execution: false }).then((api) => api.export({
    setup() {}, getImage: () => ({ _rtype: 'ndarray', _rdtype: 'uint8', _rshape: ${JSON.stringify(shape)}, _rvalue: new Uint8Array(${shape.reduce((a, b) => a * b)}).map((_, i) => 1 + (i % 250)) }),
    viewImage() {}, runMacro() {},
  }));
</script>`;

/** The service, in a tab with a connection of its own. It is gone when the tab is closed. */
export async function openService(page: Page, next: Record<string, unknown> = { state: 'running', result: null }) {
  const tab = await page.context().newPage();
  await tab.addScriptTag({ path: HYPHA_RPC });
  await tab.evaluate(async ({ login, status, id }) => {
    const w = window as any;
    w.__sent = [];
    w.__next = status;
    const server = await w.hyphaWebsocketClient.connectToServer(login);
    await server.registerService({
      id, name: 'made up', type: 'made-up', config: { visibility: 'public' },
      get_load: () => 0,
      infer: ({ inputs }: any) => {
        w.__sent.push({ shape: inputs._rshape, type: inputs._rdtype, bytes: Array.from(new Uint8Array(inputs._rvalue.slice().buffer)) });
        return 'ij-made-up';
      },
      get_infer_status: () => ({ submitted_at: Date.now() / 1000, ...w.__next }),
    });
    w.__workspace = server.config.workspace;
  }, { login: { server_url: HYPHA_URL, token: TOKEN }, status: next, id: SERVICE });
  await page.bringToFront();
  return {
    /** Whoever runs it, like the page looks for the real one. */
    id: `${await tab.evaluate(() => (window as any).__workspace)}/*:${SERVICE}`,
    /** The images that were sent to it. */
    sent: () => tab.evaluate(() => (window as any).__sent as { shape: number[]; type: string; bytes: number[] }[]),
  };
}
/** A file with float32 values in which channel 0 is all 1, channel 1 all 2 and so on. `at` is the axis of the channels. */
export const npyOfChannels = (shape: number[], at: number) => {
  const after = shape.slice(at + 1).reduce((a, b) => a * b, 1);
  const values = Float32Array.from({ length: shape.reduce((a, b) => a * b) }, (_, i) => 1 + (Math.floor(i / after) % shape[at]));
  const header = `{'descr': '<f4', 'fortran_order': False, 'shape': (${shape.join(', ')}), }`.padEnd(117);
  return Buffer.concat([Buffer.from([0x93]), Buffer.from('NUMPY'), Buffer.from([1, 0, 118, 0]), Buffer.from(`${header}\n`), Buffer.from(values.buffer)]);
};
export const runButton = (page: Page) => page.getByRole('button', { name: 'Run Model', exact: true });

/**
 * Opens a made-up model with an image in the viewer, ready to run. `files` are the files of the model. Without an
 * `image` the real viewer is used.
 */
export async function openModel(page: Page, { rdf, image, next, files = {} }: {
  rdf: Record<string, any>; image?: number[]; next?: Record<string, unknown>; files?: Record<string, Buffer>;
}) {
  if (image) await page.route('https://ij.imjoy.io/**', (route) => (route.request().url().endsWith('/hypha-rpc.js')
    ? route.fulfill({ path: HYPHA_RPC, contentType: 'text/javascript' })
    : route.fulfill({ contentType: 'text/html', body: viewer(image) })));
  await page.route((url) => url.pathname.includes('made-up-model'), (route) => {
    const url = route.request().url();
    const file = Object.keys(files).find((name) => new URL(url).pathname.endsWith(`/${name}`));
    if (file) return route.fulfill({ body: files[file], contentType: 'application/octet-stream', headers: { 'access-control-allow-origin': '*' } });
    const body = /\.yaml/.test(url) ? rdf
      : url.includes('test-report') ? { name: 'made up', status: 'passed', score: 7.5, tested_at: 1, details: [], manifest: { score: 7.5 } }
        : { id: 'bioimage-io/made-up-model', alias: 'made-up-model', type: 'model', versions: [{ version: 'v0', created_at: 1 }], config: {},
          // The viewer is shown in the frame of the cover, so the model has one.
          manifest: { ...rdf, covers: ['cover.png'], tags: [] } };
    return route.fulfill({ status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify(body) });
  });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${BASE_URL}/`);
  await page.waitForFunction(() => !!(window as any).__hyphaStore, null, { timeout: 60000 });
  await page.evaluate((login) => (window as any).__hyphaStore.getState().connect(login), { server_url: HYPHA_URL, token: TOKEN });
  const service = await openService(page, next);
  const go = (hash: string) => page.evaluate((to) => { window.location.hash = to; }, hash);
  const open = async () => {
    await go('/artifacts/made-up-model');
    await page.getByRole('button', { name: 'Test Run Model' }).click({ timeout: 60000 });
  };
  await open();
  await page.getByRole('button', { name: 'Advanced Options' }).click({ timeout: 60000 });
  await page.locator('label', { hasText: 'Service ID' }).locator('xpath=../..').locator('input').fill(service.id);
  // It is set up with the service that was chosen when the model is opened again.
  await go('/about');
  await open();
  // The real viewer comes from another site and can get stuck on the way. Then it is loaded again, as a person would.
  const again = page.getByRole('button', { name: 'Load the viewer again' });
  await expect(async () => {
    if (await again.isVisible()) await again.click();
    await expect(runButton(page)).toBeEnabled({ timeout: 40000 });
  }).toPass({ timeout: image ? 60000 : 170000 });
  return service;
}
