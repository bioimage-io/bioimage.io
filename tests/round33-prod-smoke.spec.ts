import { test, expect } from '@playwright/test';
import { envFileText } from './hyphaToken';

// Round-33 UI: brush/lasso mode switch (double-click Draw Mask, round 33c),
// radius stepper, and that the Mask Color dialog is gone. Confirms the controls render,
// toggle, and don't throw.

test.use({ baseURL: 'https://bioimage.io' });

const DATASET_ALIAS = 'annotation-mst3ebzz-o5px';

function readHyphaToken(): string | undefined {
  if (process.env.HYPHA_TOKEN) return process.env.HYPHA_TOKEN;
  try {
    const envText = envFileText();
    return envText.match(/HYPHA_TOKEN=(\S+)/)?.[1];
  } catch {
    return undefined;
  }
}

test('round 33: brush mode toggle, radius stepper, mask color dialog', async ({ page }) => {
  test.setTimeout(180000);

  const pageErrors: string[] = [];
  page.on('pageerror', (e) => pageErrors.push(e.message));

  const token = readHyphaToken();
  expect(token).toBeTruthy();
  await page.addInitScript(({ tok, expiry }) => {
    localStorage.setItem('token', tok);
    localStorage.setItem('tokenExpiry', expiry);
    localStorage.setItem('bioimage-annotation-tutorial-seen', '1');
  }, { tok: token!, expiry: new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString() });

  await page.goto(`/#/colab/annotate?session_id=${DATASET_ALIAS}&label=cells`);
  await expect(page.locator('canvas').first()).toBeVisible({ timeout: 90000 });
  await expect(page.getByText('Annotation Tools')).toBeVisible({ timeout: 30000 });

  // Expand the tools panel so row labels are queryable (panel expansion is
  // persisted, so it may already be expanded from a prior run).
  const expandToolbarBtn = page.getByRole('button', { name: 'Expand toolbar' });
  if (await expandToolbarBtn.isVisible({ timeout: 3000 }).catch(() => false)) {
    await expandToolbarBtn.click();
  }

  // Fresh context defaults to BRUSH mode (intentional since c9f93c7, ruled
  // by Nils 2026-08-25), so the brush-only radius stepper is visible with
  // the default 20px radius right away.
  await expect(page.getByText('20px')).toBeVisible({ timeout: 10000 });
  const increaseBtn = page.getByLabel('Increase brush radius');
  await increaseBtn.click();
  await expect(page.getByText('25px')).toBeVisible({ timeout: 10000 });
  const decreaseBtn = page.getByLabel('Decrease brush radius');
  await decreaseBtn.click();
  await expect(page.getByText('20px')).toBeVisible({ timeout: 10000 });

  // Double-clicking the Draw Mask button switches to lasso; stepper disappears.
  const drawMaskBtn = page.locator('[data-tool="polygon"]').first();
  await drawMaskBtn.dblclick();
  await expect(page.getByText('20px')).not.toBeVisible({ timeout: 10000 });

  // Double-click again to switch back to brush; stepper reappears.
  await drawMaskBtn.dblclick();
  await expect(page.getByText('20px')).toBeVisible({ timeout: 10000 });

  // Colours are fixed per label for the whole dataset now, so there is no
  // Mask Color control to open.
  await expect(page.locator('[data-tool="mask-color"]')).toHaveCount(0);

  expect(pageErrors).toEqual([]);
});
