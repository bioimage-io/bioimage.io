import { test, expect, Page } from '@playwright/test';
import { BASE_URL } from './baseUrl';
import { envFileText } from './hyphaToken';

// Requires: HYPHA_TOKEN env var (falls back to the file named by BIOENGINE_ENV_FILE).
// Requires: dev server at E2E_BASE_URL (default http://localhost:3000).
//
// From a dataset to a training run, on the real services and READ ONLY: the
// dataset page shows its data splits, and the Train page asks for the rest.
// It never saves a split and never starts a run, since a run uses a GPU.
//
// Uses the "HPA Demo Dataset", which the test token manages and which has
// splits for its label "cells".

test.use({ baseURL: BASE_URL, viewport: { width: 1366, height: 768 } });

const ALIAS = 'annotation-mst3ebzz-o5px';

function readHyphaToken(): string | undefined {
  if (process.env.HYPHA_TOKEN) return process.env.HYPHA_TOKEN;
  try {
    return envFileText().match(/HYPHA_TOKEN=(\S+)/)?.[1];
  } catch {
    return undefined;
  }
}

async function open(page: Page, path: string) {
  const token = readHyphaToken();
  test.skip(!token, 'needs a token');
  await page.addInitScript(({ tok, expiry }) => {
    localStorage.setItem('token', tok);
    localStorage.setItem('tokenExpiry', expiry);
    localStorage.setItem('bioimage-annotation-tutorial-seen', '1');
  }, { tok: token!, expiry: new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString() });
  await page.goto(`/#${path}`);
}

test('the dataset page shows its data splits, with nothing about models', async ({ page }) => {
  test.setTimeout(90000);
  await open(page, `/colab/${ALIAS}?view=split&label=cells`);
  await expect(page.getByRole('heading', { name: 'Data split: cells', level: 1 })).toBeVisible({ timeout: 60000 });
  await expect(page.getByText(/^Train \(\d+\)$/)).toBeVisible({ timeout: 30000 });
  await expect(page.getByText(/^Validation \(\d+\)$/)).toBeVisible();
  for (const gone of ['Trainer', 'Run it on', 'Start from', 'Base model']) {
    await expect(page.getByText(gone, { exact: true })).toHaveCount(0);
  }
  await page.getByRole('button', { name: 'Back' }).click();
  await expect(page.getByTestId('data-split')).toContainText(/Data splits \(\d+\)/, { timeout: 30000 });
  await page.getByRole('button', { name: 'Continue to training' }).click();
  await expect(page).toHaveURL(new RegExp(`/training/${ALIAS}/finetune`));
  await expect(page.getByLabel('Data split')).toBeVisible({ timeout: 30000 });
});

test('the Train page offers the splits, then model, parameters and service', async ({ page }) => {
  test.setTimeout(90000);
  await open(page, `/training/${ALIAS}/finetune`);
  const select = page.getByLabel('Data split');
  await expect(select).toBeVisible({ timeout: 60000 });
  await select.selectOption({ index: 1 });
  await expect(page.getByText('Trainer', { exact: true })).toBeVisible();
  await expect(page.getByText('Run it on', { exact: true })).toBeVisible();
  await expect(page.getByText('Training length', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start training' })).toBeVisible();
});
