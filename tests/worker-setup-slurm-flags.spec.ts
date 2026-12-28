import { test, expect, Page } from '@playwright/test';
import * as fs from 'fs';
import { BASE_URL } from './baseUrl';

/**
 * The SLURM start command the worker setup wizard generates, read from the
 * page as the user copies it: SLURM Accounts, Minimum GPU Power, and the
 * pass-through fields, whose values must be attached with `=` (the worker
 * rejects `--further-slurm-args "--partition=gpu"`).
 *
 * With COMMANDS_FILE set, every generated command is also written there as
 * JSON, so they can be run through start_hpc_worker.sh and the worker's own
 * argument parser.
 */

test.use({ baseURL: BASE_URL, viewport: { width: 1280, height: 1000 }, serviceWorkers: 'block' });

const command = (page: Page) => page.locator('pre', { hasText: 'start_hpc_worker.sh' });
const accounts = (page: Page) => page.getByLabel('SLURM Accounts');
const power = (page: Page) => page.getByLabel('Minimum GPU Power (W)');
const furtherArgs = (page: Page) => page.getByPlaceholder('--partition=gpu --qos=<name>');

async function record(page: Page, name: string) {
  const text = (await command(page).innerText()).trim();
  if (process.env.COMMANDS_FILE) {
    fs.appendFileSync(process.env.COMMANDS_FILE, `${JSON.stringify({ name, text })}\n`);
  }
  return text;
}

test.beforeEach(async ({ page }) => {
  const origin = new URL(BASE_URL).origin;
  await page.route('**/*', (r) => (r.request().url().startsWith(origin) ? r.fallback() : r.abort()));
  await page.goto('/#/bioengine/worker-setup?mode=human');
  await page.locator('input[type=radio][value=slurm]').check({ timeout: 12000 });
  await expect(command(page)).toBeVisible();
});

test('untouched: neither new flag is in the command', async ({ page }) => {
  const text = await record(page, 'defaults');
  expect(text).not.toContain('--slurm-accounts');
  expect(text).not.toContain('--gpu-min-power-watts');
});

test('accounts and power limit reach the command, and clearing them removes them', async ({ page }) => {
  await accounts(page).fill('proj-a, proj-b');
  await power(page).fill('100');
  const text = await record(page, 'both');
  expect(text).toContain('--slurm-accounts proj-a,proj-b');
  expect(text).toContain('--gpu-min-power-watts 100');
  await accounts(page).fill('');
  await power(page).fill('');
  await expect(command(page)).not.toContainText('--slurm-accounts');
  await expect(command(page)).not.toContainText('--gpu-min-power-watts');
});

test('an account in Further SLURM Args wins, and the field says why it is left out', async ({ page }) => {
  await accounts(page).fill('proj-a');
  await page.getByRole('button', { name: /Advanced Options/ }).click();
  await furtherArgs(page).fill('--account=proj-x --partition=gpu');
  const text = await record(page, 'account-twice');
  expect(text).toContain('--further-slurm-args="--account=proj-x --partition=gpu"');
  expect(text).not.toContain('--slurm-accounts');
  await expect(page.getByText('already sets an account, so this field is not in the command')).toBeVisible();

  await furtherArgs(page).fill('--partition=gpu');
  const fixed = await record(page, 'accounts-and-one-directive');
  expect(fixed).toContain('--slurm-accounts proj-a');
  expect(fixed).toContain('--further-slurm-args="--partition=gpu"');
});

test('the gres template is attached with =', async ({ page }) => {
  await page.locator('select', { has: page.locator('option[value="--gres=gpu:{n}"]') }).selectOption('--gres=gpu:{n}');
  expect(await record(page, 'gres')).toContain('--gpu-slurm-flag="--gres=gpu:{n}"');
});

test('a chosen image shows the version note, only when one of the two fields is used', async ({ page }) => {
  await page.getByRole('button', { name: /Advanced Options/ }).click();
  // SLURM runs the newest worker when the image is empty, so the field must not name a fixed one.
  await expect(page.getByPlaceholder('Newest worker')).toBeVisible();
  await expect(page.getByText('Leave empty to use the newest BioEngine worker.')).toBeVisible();
  await page.getByRole('button', { name: 'Prebuilt model runner' }).click();
  await expect(page.getByTestId('slurm-image-version-note')).toHaveCount(0);
  await accounts(page).fill('proj-a');
  await expect(page.getByTestId('slurm-image-version-note')).toContainText('0.16.185 or newer');
});

test('quoted sbatch values survive the shell', async ({ page }) => {
  await page.getByRole('button', { name: /Advanced Options/ }).click();
  await furtherArgs(page).fill('--comment="a b" --partition=gpu');
  expect(await record(page, 'quoted-value')).toContain('--further-slurm-args="--comment=\\"a b\\" --partition=gpu"');
});

test('outside SLURM the image field still names the image it uses', async ({ page }) => {
  await page.locator('input[type=radio][value=single-machine]').check();
  await page.getByRole('button', { name: /Advanced Options/ }).click();
  await expect(page.getByPlaceholder(/ghcr\.io\/aicell-lab\/bioengine-worker:/)).toBeVisible();
});

test('Kubernetes: the image field names the image the YAML uses, also with a Ray version', async ({ page }) => {
  await page.locator('input[type=radio][value=external-cluster]').check();
  if (!(await page.getByPlaceholder('2.55.1').isVisible())) await page.getByRole('button', { name: /Advanced Options/ }).click();
  const yaml = page.locator('pre', { hasText: 'kind: Deployment' });
  for (const [ray, image] of [['', /ghcr\.io\/aicell-lab\/bioengine-worker:[\d.]+$/], ['2.40.0', /<your-dockerhub-username>\/bioengine-worker:[\d.]+-ray2\.40\.0$/]] as const) {
    await page.getByPlaceholder('2.55.1').fill(ray);
    await expect(page.getByPlaceholder(image)).toBeVisible();
    const shown = await page.getByPlaceholder(image).getAttribute('placeholder');
    await expect(yaml).toContainText(`image: ${shown}`);
  }
});
