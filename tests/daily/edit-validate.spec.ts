/**
 * What this file covers: Validate on the edit page notices that a file of the model is missing.
 *
 * It used to look at the yaml alone, so a model whose weights file had been deleted passed.
 *
 * SIDE EFFECTS: writes the yaml and one small file in a folder into the reusable draft in
 * `bioimage-io/edit-tests`. The next check that uses the draft puts its own yaml back.
 */
import { test, expect, Page } from '@playwright/test';
import { signIn } from './live';
import { ensureDraft, draftEditUrl, draftManifest, putDraftFile, yamlFor } from './draft';

/** Open the draft with these weights in its yaml, press Validate and return the verdict. */
async function validateWithWeights(page: Page, source: string) {
  await ensureDraft();
  // Without the colon of the usual name, which the format does not allow. That alone would fail.
  const manifest = draftManifest('Daily check nuclei segmentation');
  manifest.weights.torchscript.source = source;
  await putDraftFile('rdf.yaml', yamlFor(manifest));
  await putDraftFile('a-folder/weights.pt', 'not really weights');

  await signIn(page);
  await page.goto(draftEditUrl(), { waitUntil: 'domcontentloaded' });
  await expect(page.getByText('Basic Information')).toBeVisible({ timeout: 90000 });
  const validate = page.getByRole('button', { name: 'Validate format' });
  await expect(validate).toBeEnabled({ timeout: 60000 });
  await validate.click();
  const verdict = page.getByRole('dialog', { name: /^Format validation (passed|failed)$/ });
  // Only a failure opens by itself.
  const passed = page.getByRole('button', { name: /^Format validation passed/ });
  await expect(verdict.or(passed).first()).toBeVisible({ timeout: 60000 });
  if (await passed.isVisible()) await passed.click();
  await expect(verdict).toBeVisible({ timeout: 60000 });
  return verdict;
}

const MISSING = /The descriptor references/;

test('a model whose weights file is missing does not pass, and the file is named', async ({ page }) => {
  test.setTimeout(240000);
  const verdict = await validateWithWeights(page, 'weights-that-are-gone.pt');
  await expect(verdict).toContainText('Format validation failed');
  await expect(verdict).toContainText(MISSING);
  await expect(verdict).toContainText('weights-that-are-gone.pt');
  await expect(verdict).toContainText('weights.torchscript.source');
});

test('a file of the same name in a folder does not stand in for a missing one', async ({ page }) => {
  test.setTimeout(240000);
  // The draft holds `a-folder/weights.pt` and none beside the yaml.
  const verdict = await validateWithWeights(page, 'weights.pt');
  await expect(verdict).toContainText('Format validation failed');
  await expect(verdict).toContainText(MISSING);
});

test('a file in a folder is not taken for a missing one', async ({ page }) => {
  test.setTimeout(240000);
  const verdict = await validateWithWeights(page, 'a-folder/weights.pt');
  await expect(verdict).not.toContainText(MISSING);
  await expect(verdict).toContainText('Format validation passed');
});
