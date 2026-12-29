/**
 * What this file covers: the edit page can be used on a phone, from the file list to the buttons.
 *
 * SIDE EFFECTS: writes `notes.md` and one empty file with a long name into the reusable draft in
 * `bioimage-io/edit-tests`.
 */
import { test, expect } from '@playwright/test';
import { signIn } from './live';
import { ensureDraft, draftEditUrl, putDraftFile } from './draft';

const LONG = 'a-name-that-is-longer-than-the-list-is-wide-epoch-10.txt';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

test('a phone shows the file that was chosen, and every button has a name', async ({ page }) => {
  test.setTimeout(240000);
  await ensureDraft();
  await putDraftFile('notes.md', 'as stored\n');
  await putDraftFile(LONG, 'x');
  await signIn(page);
  await page.goto(draftEditUrl(), { waitUntil: 'domcontentloaded' });
  await expect(page.getByText('Basic Information')).toBeVisible({ timeout: 90000 });

  // Two of them were the same picture without a word.
  const names = ['Save', 'Validate format', 'Test model', 'Review & Publish'];
  const boxes = [];
  for (const name of names) {
    const button = page.getByRole('button', { name: new RegExp(`^${name}`) }).first();
    await expect(button, name).toBeInViewport({ ratio: 1 });
    expect(await button.innerText(), name).toContain(name);
    boxes.push((await button.boundingBox())!);
  }
  // Five rows of them left half of the window for the file.
  const rows = new Set(boxes.map((box) => Math.round((box.y + box.height / 2) / 20)));
  expect(rows.size, 'rows of buttons').toBeLessThanOrEqual(3);
  await expect(page.getByTestId('phone-title'), 'name and status').toContainText(/nuclei.*draft/);

  // The verdict covers the window. Its top was behind the site header.
  await page.getByRole('button', { name: /^Validate/ }).tap();
  const verdict = page.getByRole('heading', { name: /^Format validation (passed|failed)$/ });
  // Only a failure opens by itself.
  const passed = page.getByRole('button', { name: /^Format validation passed/ });
  await expect(verdict.or(passed).first()).toBeVisible({ timeout: 90000 });
  if (await passed.isVisible()) await passed.tap();
  await expect(verdict).toBeVisible({ timeout: 90000 });
  expect(await verdict.evaluate((e) => {
    const r = e.getBoundingClientRect();
    return e.contains(document.elementFromPoint(r.x + 30, r.y + r.height / 2));
  }), 'nothing lies on the verdict').toBe(true);
  await page.getByRole('button', { name: 'Close validation results' }).tap({ timeout: 5000 });
  await expect(verdict).toBeHidden();

  await page.getByRole('button', { name: 'Format validation: options' }).tap();
  const options = page.getByRole('dialog', { name: 'Format validation' });
  await options.getByText('Use your own service').tap();
  const field = options.getByLabel('Server address');
  await expect(field, 'the options are whole inside the window').toBeInViewport({ ratio: 1 });
  await expect(options.getByRole('button', { name: 'Validate format' })).toBeInViewport({ ratio: 1 });
  await options.getByRole('button', { name: 'Close' }).tap();
  await expect(field).toHaveCount(0);

  const menu = page.getByRole('button', { name: 'Toggle sidebar' });
  // Its heading. How far down a file is depends on how many there are.
  const list = page.getByText('Files', { exact: true }).first();
  await menu.tap();
  await expect(list).toBeInViewport({ ratio: 1 });
  // What a finger cannot hover over has to be there already.
  const remove = page.getByRole('button', { name: 'Delete file' }).first();
  await expect(remove).toBeInViewport({ ratio: 1 });
  await expect(remove.locator('..')).toHaveCSS('opacity', '1');
  const long = page.getByText(LONG, { exact: true });
  await long.scrollIntoViewIfNeeded();
  expect(await long.evaluate((e) => e.scrollWidth <= e.clientWidth + 1 && e.getBoundingClientRect().right <= 320), 'the long name can be read to its end').toBe(true);

  // The button that opened the list closes it.
  await menu.tap({ timeout: 5000 });
  await expect(list).not.toBeInViewport();

  await menu.tap();
  await page.getByText('notes.md', { exact: true }).first().tap();
  await expect(list, 'the list makes room for the file').not.toBeInViewport();
  await expect(page.locator('.monaco-editor .view-lines').first()).toContainText('as stored', { timeout: 60000 });
});

test('the file list leaves its button free under the notice about the servers', async ({ page }) => {
  test.setTimeout(240000);
  await ensureDraft();
  await putDraftFile('notes.md', 'as stored\n');
  await signIn(page);
  await page.goto(draftEditUrl().replace('/#/', '/?previewHyphaUnreachable=1#/'), { waitUntil: 'domcontentloaded' });
  await expect(page.getByText('Basic Information')).toBeVisible({ timeout: 90000 });
  const menu = page.getByRole('button', { name: 'Toggle sidebar' });
  expect((await menu.boundingBox())!.y, 'the notice is there').toBeGreaterThan(120);
  // Its heading. How far down a file is depends on how many there are.
  const list = page.getByText('Files', { exact: true }).first();
  await menu.tap();
  await expect(list).toBeInViewport();
  await menu.tap({ timeout: 5000 });
  await expect(list).not.toBeInViewport();
});
