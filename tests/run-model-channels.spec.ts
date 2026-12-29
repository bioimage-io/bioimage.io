/**
 * What this file covers: an image is sent to a model only with the number of channels that the model takes. None is
 * made up and none is left out. The sample of the model itself arrives with all its channels.
 *
 * SIDE EFFECTS: none that stay, see madeUpRun.ts.
 */
import { test, expect, Page } from '@playwright/test';
import { AXES, npyOfChannels, openModel, RDF, runButton } from './madeUpRun';

test.skip(!process.env.HYPHA_TOKEN, 'HYPHA_TOKEN is not set');
test.setTimeout(240000);
test.use({ serviceWorkers: 'block' });

const [batch, , y, x] = AXES;
const channels = (n: number) => ({ type: 'channel', channel_names: Array.from({ length: n }, (_, i) => `c${i}`) });
const model = (axes: unknown[]) => ({ ...RDF, inputs: [{ id: 'image', axes }] });
/** A run that is done at once. */
const DONE = { state: 'done', result: { result: { _rtype: 'ndarray', _rdtype: 'uint8', _rshape: [1, 1, 16, 16], _rvalue: new Array(256).fill(1) } } };
const says = (page: Page) => page.getByTestId('runner-status');

for (const [image, takes, has] of [
  [[16, 16], 3, '1 channel'],
  [[16, 16, 2], 3, '2 channels'],
  [[16, 16, 3], 1, '3 channels'],
] as const) {
  test(`an image with ${has} is not sent to a model that takes ${takes}, and the page says why`, async ({ page }) => {
    const service = await openModel(page, { rdf: model([batch, channels(takes), y, x]), image: [...image], next: DONE });
    await runButton(page).click();
    await expect(says(page)).toHaveText(`This image has ${has} and the model takes ${takes}. Please see the model's description for how to prepare the image.`, { timeout: 30000 });
    await expect(page.getByRole('dialog'), 'no run has started').toHaveCount(0);
    await expect(runButton(page), 'another image can be tried').toBeEnabled();
    expect(await service.sent()).toEqual([]);
  });
}

test('an image with the right number of channels is sent as it is, in tiles when it is larger than the model', async ({ page }) => {
  const service = await openModel(page, { rdf: model([batch, channels(3), y, x]), image: [16, 32, 3], next: DONE });
  await runButton(page).click();
  await expect(says(page)).toHaveText('Model execution completed successfully!', { timeout: 60000 });
  const sent = await service.sent();
  expect(sent.map((one) => one.shape)).toEqual([[1, 3, 16, 16], [1, 3, 16, 16]]);
  for (const one of sent) expect(one.bytes.some((v) => v !== 0)).toBe(true);
});

// With the real image viewer, which decides in what order the channels come back.
for (const [what, axes, shape, at] of [
  ['three channels and no batch', [channels(3), y, x], [3, 16, 16], 0],
  ['two channels', [batch, channels(2), y, x], [1, 2, 16, 16], 1],
] as const) {
  test(`the sample of the model itself is sent with all its channels: ${what}`, async ({ page }) => {
    const rdf = model([...axes]);
    (rdf.inputs[0] as any).test_tensor = { source: 'sample.npy' };
    const service = await openModel(page, { rdf, next: DONE, files: { 'sample.npy': npyOfChannels([...shape], at) } });
    await page.getByRole('button', { name: 'Load Sample Image' }).click();
    await expect(says(page)).toHaveText('Test input loaded successfully!', { timeout: 60000 });
    await runButton(page).click();
    await expect.poll(async () => (await service.sent()).length, { timeout: 60000 }).toBe(1);
    const [{ shape: sent, bytes }] = await service.sent();
    expect(sent).toEqual([...shape]);
    // Every channel holds its own number, in the order of the file.
    const values = Array.from(new Float32Array(Uint8Array.from(bytes).buffer));
    expect(values).toEqual(values.map((_, i) => 1 + Math.floor(i / 256)));
  });
}
