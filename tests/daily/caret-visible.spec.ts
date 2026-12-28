import { test, expect, Page } from '@playwright/test';
import { LIVE, signIn } from './live';
import { ensureDraft, draftEditUrl, draftManifest, putDraftFile, stagedFiles, yamlFor } from './draft';

/**
 * Nobody should ever type somewhere they cannot see. A contributor reported exactly that: the
 * caret in the yaml editor vanished, because the editor was taller than the space it had and put
 * its last lines below the window.
 *
 * Both pages that hold a yaml editor are checked. Nothing here saves or submits: the yaml is only
 * lengthened in the open editor and then thrown away. The reusable draft is given one small text
 * file to open, `notes.md`.
 */

const WINDOWS = [
  { width: 1440, height: 900 },
  { width: 1100, height: 800 },
  { width: 390, height: 844 },
  // A 1440x900 window zoomed in to 200%.
  { width: 720, height: 450 },
];

/**
 * The editor takes on a new window size a moment after the window has it. A key pressed in the same
 * instant is answered for the old size, which no person can do and a test does.
 */
async function resizeTo(page: Page, size: { width: number; height: number }) {
  await page.setViewportSize(size);
  await page.waitForTimeout(300);
}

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

/**
 * Open the page with a manifest showing in it. On the upload page that means choosing files, all in
 * one go: once there is one, the page has nowhere left to add another.
 */
async function openPage(page: Page, name: 'edit' | 'upload', alongside: Array<{ name: string; text: string }> = []) {
  await signIn(page);
  if (name === 'edit') {
    await ensureDraft();
    await page.goto(draftEditUrl(), { waitUntil: 'domcontentloaded' });
  } else {
    await page.goto(`${LIVE}/#/upload`, { waitUntil: 'domcontentloaded' });
    const input = page.locator('input[type="file"]:not([webkitdirectory])').first();
    await input.waitFor({ state: 'attached', timeout: 90000 });
    const manifest = { name: 'rdf.yaml', text: yamlFor(draftManifest('Daily check: not submitted')) };
    await input.setInputFiles(
      [manifest, ...alongside].map((file) => ({ name: file.name, mimeType: 'text/plain', buffer: Buffer.from(file.text, 'utf8') })),
    );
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
      await resizeTo(page, size);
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

/**
 * The plain text editor, which both pages use for every text file but the manifest. On the upload
 * page its first line went under the site header.
 */
for (const name of ['edit', 'upload'] as const) {
  test(`the caret in the plain text editor of the ${name} page stays in view`, async ({ page }) => {
    test.setTimeout(180000);
    const text = Array.from({ length: 120 }, (_, i) => `line ${i}`).join('\n');
    if (name === 'edit') {
      await ensureDraft();
      await putDraftFile('notes.md', text);
      // More files than the window has room for: the list used to make the page longer, and the
      // first line of the editor could be scrolled under the site header.
      for (let n = (await stagedFiles()).length; n < 20; n += 1) await putDraftFile(`filler-${n}.txt`, 'x');
    }
    await openPage(page, name, [{ name: 'notes.md', text }]);
    await page.getByText('notes.md', { exact: true }).first().click();
    const input = page.locator('.monaco-editor textarea').first();
    await input.waitFor({ state: 'attached', timeout: 30000 });
    for (const size of WINDOWS) {
      await resizeTo(page, size);
      for (const key of ['Control+End', 'Control+Home']) {
        // From the bottom of the page, where the first line has gone furthest up.
        await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
        await input.focus();
        await page.keyboard.press(key);
        await expect
          .poll(() => caretState(page), { message: `${key} at ${size.width}x${size.height}`, timeout: 5000 })
          .toMatchObject({ found: true, inWindow: true, onTop: 'editor' });
      }
    }
  });
}

/** A button that jumps to a section: it lands just below the site header, not further down. */
test('a jump to a section lands where the section asks for', async ({ page }) => {
  test.setTimeout(180000);
  await signIn(page);
  await page.goto(`${LIVE}/#/models`, { waitUntil: 'domcontentloaded' });
  await page.locator('main').first().waitFor({ timeout: 90000 });
  // The sections that are jumped to need data to be there. A made-up one has the same class and says as much.
  const landed = await page.evaluate(() => {
    const section = document.createElement('div');
    section.className = 'scroll-mt-24';
    const room = document.createElement('div');
    room.style.height = '200vh';
    document.body.append(section, room);
    section.scrollIntoView({ block: 'start' });
    const { top } = section.getBoundingClientRect();
    section.remove();
    room.remove();
    return Math.round(top);
  });
  expect(landed).toBe(96);
});

/**
 * The other pages that show a text field as they open. Only looked at: nothing is typed or sent.
 *
 * Going back to a field after scrolling is the case that matters. The site header covers the top of
 * the window, and the browser used to scroll a field to just behind it.
 */
const PAGES_WITH_FIELDS: Array<[string, string, ((page: Page) => Promise<void>)?]> = [
  ['models', '#/models'],
  ['datasets', '#/datasets'],
  ['applications', '#/applications'],
  ['my artifacts', '#/my-artifacts'],
  ['review', '#/review'],
  ['BioEngine apps', '#/bioengine/apps'],
  ['BioEngine token', '#/bioengine/token'],
  ['worker setup', '#/bioengine/worker-setup', async (page) => {
    // The form is behind the choice of who sets the worker up, and half of it behind a second one.
    await page.getByText('Human', { exact: true }).first().click();
    await page.getByText('Advanced Options', { exact: true }).first().click();
  }],
];

for (const [name, route, open] of PAGES_WITH_FIELDS) {
  test(`a field on the ${name} page is in view when somebody goes back to it`, async ({ page }) => {
    test.setTimeout(180000);
    await signIn(page);
    await page.goto(`${LIVE}/${route}`, { waitUntil: 'domcontentloaded' });
    if (open) await open(page);
    const fields = page.locator('main').locator(
      'textarea:visible, input:not([type]):visible, input[type="text"]:visible, input[type="search"]:visible',
    );
    await expect(fields.first()).toBeVisible({ timeout: 90000 });
    for (const size of WINDOWS) {
      await resizeTo(page, size);
      const result = await page.evaluate(() => {
        const hidden: string[] = [];
        let checked = 0;
        const all = Array.from(
          document.querySelectorAll<HTMLElement>('main textarea, main input:not([type]), main input[type="text"], main input[type="search"]'),
        ).filter((f) => f.getClientRects().length > 0 && !(f as HTMLInputElement).disabled);
        // Room below, so that every field can be scrolled to the top of the window.
        const room = document.createElement('div');
        room.style.height = '200vh';
        document.body.appendChild(room);
        for (const field of all) {
          (document.activeElement as HTMLElement | null)?.blur();
          // Half behind the header, where a person who scrolled a little further leaves it.
          window.scrollBy(0, field.getBoundingClientRect().top - 10);
          field.focus();
          if (document.activeElement !== field) continue;
          checked += 1;
          const r = field.getBoundingClientRect();
          // Where the text starts. The padding before it may hold an icon.
          const start = (parseFloat(getComputedStyle(field).paddingLeft) || 0) + 2;
          const top = document.elementFromPoint(r.x + Math.min(start, r.width / 2), r.y + Math.min(14, r.height / 2));
          const label = Array.from((field as HTMLInputElement).labels ?? []).some((l) => l.contains(top));
          if (top !== field && !label) hidden.push(field.getAttribute('placeholder') || field.id || field.tagName);
        }
        room.remove();
        window.scrollTo(0, 0);
        return { checked, hidden };
      });
      expect(result.checked, `fields looked at, ${size.width}x${size.height}`).toBeGreaterThan(0);
      expect(result.hidden, `hidden at ${size.width}x${size.height}`).toEqual([]);
    }
  });
}
