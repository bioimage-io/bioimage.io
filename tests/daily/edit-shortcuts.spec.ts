/**
 * What this file covers: Ctrl+S on the edit page saves, as the Save button says, and what was typed
 * is not lost by a reload without a question.
 *
 * SIDE EFFECTS: writes `notes.md` into the reusable draft in `bioimage-io/edit-tests`.
 */
import { test, expect, Page } from '@playwright/test';
import { signIn } from './live';
import { ensureDraft, draftEditUrl, putDraftFile, stagedText } from './draft';

const NOTES = 'notes.md';

/** Opens the notes of the draft in the editor and types into them. */
async function typeIntoNotes(page: Page, typed: string) {
  await ensureDraft();
  await putDraftFile(NOTES, 'as stored\n');
  await signIn(page);
  await page.goto(draftEditUrl(), { waitUntil: 'domcontentloaded' });
  await page.getByText(NOTES, { exact: true }).first().click({ timeout: 90000 });
  const text = page.locator('.monaco-editor .view-lines').first();
  await expect(text).toContainText('as stored', { timeout: 60000 });
  await text.click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.type(typed);
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
  // Whether the page took the key, or left it to the browser.
  await page.evaluate(() => {
    (window as any).taken = [];
    window.addEventListener('keydown', (event) => {
      if (event.key.length === 1) (window as any).taken.push(`${event.key} ${event.defaultPrevented}`);
    });
  });
}

const taken = (page: Page) => page.evaluate(() => (window as any).taken as string[]);

test('Ctrl+S saves the open file, and the browser does not offer to save the page', async ({ page }) => {
  test.setTimeout(180000);
  await typeIntoNotes(page, 'typed ');
  const save = page.getByRole('button', { name: 'Save', exact: true });
  await expect(save).toHaveAttribute('title', /^Save \((Ctrl|⌘)\+S\)$/);

  await page.keyboard.press('ControlOrMeta+s');
  expect(await taken(page)).toEqual(['s true']);
  await expect(page.getByText('Changes saved').first()).toBeVisible({ timeout: 40000 });
  await expect.poll(() => stagedText(NOTES), { timeout: 20000 }).toBe('typed as stored\n');

  // With nothing left to save the browser stays out of it as well.
  await page.keyboard.press('ControlOrMeta+s');
  expect(await taken(page)).toEqual(['s true', 's true']);
});

test('what is typed on while Ctrl+S saves stays, and can be saved', async ({ page }) => {
  test.setTimeout(180000);
  await typeIntoNotes(page, 'one ');
  await page.keyboard.press('ControlOrMeta+s');
  await page.keyboard.type('two ');
  await expect(page.getByText('Saving changes...').first(), 'typed before the save had ended').toBeVisible({ timeout: 2000 });
  await expect(page.getByText('Changes saved').first()).toBeVisible({ timeout: 40000 });
  const text = page.locator('.monaco-editor .view-lines').first();
  await expect(text).toContainText('one two as stored');
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled();
  await page.keyboard.press('ControlOrMeta+s');
  await expect.poll(() => stagedText(NOTES), { timeout: 30000 }).toBe('one two as stored\n');
});

test('Validate names no key it does not have', async ({ page }) => {
  test.setTimeout(180000);
  await ensureDraft();
  await signIn(page);
  await page.goto(draftEditUrl(), { waitUntil: 'domcontentloaded' });
  const validate = page.getByRole('button', { name: /^Validate/ });
  await expect(validate).toBeVisible({ timeout: 90000 });
  await expect(validate).toHaveText('Validate format');
  await expect(page.getByRole('tooltip', { name: '', includeHidden: true }).filter({ hasText: 'follows the format' }), 'its hint')
    .toHaveText('Checks that bioimageio.yaml follows the format.');
});

test('a reload asks first while there are unsaved changes', async ({ page }) => {
  test.setTimeout(180000);
  await typeIntoNotes(page, 'typed ');
  const questions: string[] = [];
  page.on('dialog', (dialog) => {
    questions.push(dialog.type());
    void dialog.dismiss();
  });
  await page.evaluate(() => window.location.reload());
  await expect.poll(() => questions, { timeout: 5000 }).toEqual(['beforeunload']);
  await expect(page.locator('.monaco-editor .view-lines').first()).toContainText('typed as stored');

  // Saved, there is nothing to ask about.
  await page.keyboard.press('ControlOrMeta+s');
  // Save cannot be pressed while it is saving either, so that says nothing.
  await expect(page.getByText('Changes saved').first()).toBeVisible({ timeout: 40000 });
  await page.reload({ waitUntil: 'commit', timeout: 20000 }).catch(() => undefined);
  expect(questions, 'asked once, before the save').toEqual(['beforeunload']);
});
