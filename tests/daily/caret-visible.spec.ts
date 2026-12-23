import { test, expect, Page } from '@playwright/test';
import { LIVE, signIn } from './live';
import { ensureDraft, draftEditUrl, draftManifest, yamlFor } from './draft';

/**
 * Nobody should ever type somewhere they cannot see. A contributor reported exactly that: the
 * caret in the yaml editor vanished, because the editor was taller than the space it had and put
 * its last lines below the window.
 *
 * Both pages that hold a yaml editor are checked. Nothing here saves or submits: the yaml is only
 * lengthened in the open editor and then thrown away.
 */

const WINDOWS = [
  { width: 1440, height: 900 },
  { width: 1100, height: 800 },
  { width: 390, height: 844 },
  // A 1440x900 window zoomed in to 200%.
  { width: 720, height: 450 },
];

/** What a person would see at the caret: is it inside the window, and is anything on top of it? */
async function caretState(page: Page) {
  return page.evaluate(() => {
    const caret = document.querySelector('.monaco-editor .cursor');
    if (!caret) return { found: false, y: 0, inWindow: false, onTop: 'no caret' };
    const r = caret.getBoundingClientRect();
    const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return {
      found: true,
      y: Math.round(r.y),
      // The WHOLE caret. Half of one at the edge of the window is the start of this bug.
      inWindow: r.y >= 0 && r.bottom <= window.innerHeight && r.x >= 0 && r.right <= window.innerWidth,
      onTop: top?.closest('.monaco-editor') ? 'editor' : `${top?.tagName ?? 'nothing'}`,
    };
  });
}

/** Every text field on screen whose middle is covered by something that is not the field. */
async function coveredFields(page: Page) {
  return page.evaluate(() => {
    const fields = Array.from(
      document.querySelectorAll<HTMLElement>(
        'textarea:not(.inputarea), [contenteditable="true"], input:not([type]), input[type="text"], input[type="search"], input[type="email"], input[type="url"], input[type="number"]',
      ),
    ).filter((f) => f.offsetParent !== null && !(f as HTMLInputElement).disabled && !f.closest('[aria-hidden="true"]'));
    const covered: string[] = [];
    for (const field of fields) {
      field.scrollIntoView({ block: 'center' });
      const r = field.getBoundingClientRect();
      // Near the start of the field, which is where the caret and the text are.
      const top = document.elementFromPoint(r.x + Math.min(12, r.width / 2), r.y + r.height / 2);
      // A field's own floating label rests on it while it is empty, by design.
      const ownLabel = Array.from((field as HTMLInputElement).labels ?? []).some((l) => l.contains(top));
      // An ANCESTOR on top is a covered field too, one painted behind its own container.
      if (!top || !(field === top || field.contains(top) || ownLabel)) {
        covered.push(`${field.getAttribute('placeholder') || field.id || field.tagName} under ${top?.tagName}.${top?.className}`);
      }
    }
    return { checked: fields.length, covered };
  });
}

/** Open the page with a manifest showing in it. On the upload page that means choosing a file. */
async function openPage(page: Page, name: 'edit' | 'upload') {
  await signIn(page);
  if (name === 'edit') {
    await ensureDraft();
    await page.goto(draftEditUrl(), { waitUntil: 'domcontentloaded' });
  } else {
    await page.goto(`${LIVE}/#/upload`, { waitUntil: 'domcontentloaded' });
    const input = page.locator('input[type="file"]:not([webkitdirectory])').first();
    await input.waitFor({ state: 'attached', timeout: 90000 });
    await input.setInputFiles({
      name: 'rdf.yaml',
      mimeType: 'text/yaml',
      buffer: Buffer.from(yamlFor(draftManifest('Daily check: not submitted')), 'utf8'),
    });
  }
  await expect(page.getByText('Basic Information')).toBeVisible({ timeout: 90000 });
}

for (const name of ['edit', 'upload'] as const) {
  test(`the caret in the yaml editor of the ${name} page stays in view`, async ({ page }) => {
    test.setTimeout(180000);
    await page.setViewportSize(WINDOWS[0]);
    await openPage(page, name);
    await page.getByTestId('yaml-mode-button').click();
    // Focus the editor's own input rather than clicking a line: once the text has scrolled, the
    // first rendered line can sit under the toolbar, and a click there never lands.
    const input = page.locator('.monaco-editor textarea').first();
    await input.focus({ timeout: 30000 });
    // Long enough to scroll in every window. The fixture alone may never reach the bottom.
    await page.keyboard.press('Control+End');
    await page.keyboard.insertText('\n' + Array.from({ length: 80 }, (_, i) => `# line ${i}`).join('\n'));

    // From wide to narrow in ONE open page, not a fresh load per size. That order is what left
    // the file panel lying over the editor.
    for (const size of WINDOWS) {
      await page.setViewportSize(size);
      await input.focus();
      for (const key of ['Control+Home', 'PageDown', 'Control+End']) {
        await page.keyboard.press(key);
        await expect
          .poll(() => caretState(page), { message: `${key} at ${size.width}x${size.height}`, timeout: 5000 })
          .toMatchObject({ found: true, inWindow: true, onTop: 'editor' });
      }
    }
  });

  test(`no text field on the ${name} page is covered`, async ({ page }) => {
    test.setTimeout(180000);
    await openPage(page, name);
    const result = await coveredFields(page);
    console.log(`${name}: ${result.checked} field(s) checked`);
    // First, so a check that found nothing to look at cannot pass.
    expect(result.checked).toBeGreaterThan(3);
    expect(result.covered, `covered on the ${name} page`).toEqual([]);
  });
}
