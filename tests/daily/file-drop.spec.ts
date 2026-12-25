/**
 * What this file covers: a file given to the edit page or the upload page is really added.
 *
 * It exists because a contributor dropped a 1.2 GB weights file on the edit page on two days and
 * nothing happened. Most of the page swallowed the drop in silence, and a file that size crashed
 * the tab once it had been sent.
 *
 * "Really added" is asked of the ARTIFACT STORE for the edit page, never of the page alone: a name
 * in the file list proves only that the page drew it.
 *
 * SIDE EFFECTS: writes small files to the one reusable draft in `bioimage-io/edit-tests`. The case
 * with a file over 1 GB runs only when `E2E_LARGE_UPLOAD=1` is set. The files of that collection pass
 * through the memory of the server everybody uses, and a large one can take it down. Ask its
 * maintainers before you set it. The upload page is never submitted, because it can only create models in the main collection. For that page
 * these checks therefore end at the page holding the file, with its size.
 */
import { test, expect, Page } from '@playwright/test';
import { mkdtempSync, openSync, writeSync, ftruncateSync, closeSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { LIVE, signIn } from './live';
import { ensureDraft, draftEditUrl, stagedFiles, stagedText } from './draft';

test.describe.configure({ mode: 'serial' });

/** Over 1 GB, and an odd number so a stored size cannot match by rounding. */
const LARGE_BYTES = 1024 * 1024 * 1024 + 4097;

/**
 * Carry a file on a real drag to whatever is at this point of the page.
 *
 * The file comes from an ordinary input, so the browser reads it from disk, and the events are
 * spaced as a person's are. The point decides the target, which is what the original fault was
 * about: the drop zone was there, just not where people dropped.
 */
async function dropAt(page: Page, path: string, x: number, y: number) {
  await page.evaluate(() => {
    document.getElementById('drop-source')?.remove();
    const input = document.createElement('input');
    input.type = 'file';
    input.id = 'drop-source';
    input.style.position = 'fixed';
    document.body.appendChild(input);
  });
  await page.setInputFiles('#drop-source', path);
  await page.evaluate(
    async ([px, py]) => {
      const input = document.getElementById('drop-source') as HTMLInputElement;
      const data = new DataTransfer();
      data.items.add(input.files![0]);
      for (const type of ['dragenter', 'dragover', 'drop']) {
        // Looked up again for each event, as a browser does. A page may swap what is under the
        // pointer once a drag begins, and a drop sent to the removed element reaches nothing.
        document.elementFromPoint(px, py)!.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
        await new Promise((done) => setTimeout(done, 300));
      }
      input.remove();
    },
    [x, y],
  );
}

/** A file of any size without writing its contents: marked at both ends, empty between. */
function makeFile(dir: string, name: string, bytes: number): string {
  const path = join(dir, name);
  const fd = openSync(path, 'w');
  writeSync(fd, `${Date.now()}`);
  ftruncateSync(fd, bytes);
  closeSync(fd);
  return path;
}

async function openEditPage(page: Page) {
  await signIn(page);
  await page.goto(draftEditUrl(), { waitUntil: 'domcontentloaded' });
  await expect(page.getByText('Basic Information')).toBeVisible({ timeout: 90000 });
}

/** The overwrite question is asked when a file of that name is already there. */
async function answerOverwrite(page: Page, name: string) {
  const overwrite = page.getByRole('button', { name: 'Overwrite', exact: true });
  const working = page.getByText(new RegExp(`(Processing|Calculating|Uploading).*${name}|${name} uploaded`));
  await expect(overwrite.or(working).first()).toBeVisible({ timeout: 20000 });
  if (await overwrite.isVisible()) await overwrite.click();
}

async function expectStored(page: Page, name: string, bytes: number, timeout: number) {
  // An error on the page ends the wait. It says why, where a timeout says nothing.
  const error = page.getByRole('dialog').filter({ hasText: `Error uploading ${name}` });
  await expect
    .poll(async () => {
      if (await error.isVisible()) throw new Error(`the page says: ${await error.innerText()}`);
      return (await stagedFiles()).find((f) => f.name === name)?.size ?? 'not listed';
    }, {
      message: `${name} in the artifact store`,
      timeout,
      intervals: [2000],
    })
    .toBe(bytes);
}

let dir: string;
test.beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'file-drop-'));
  await ensureDraft();
});
test.afterAll(() => rmSync(dir, { recursive: true, force: true }));

test('the edit page adds a file dropped anywhere on it, and one chosen with the plus button', async ({ page }) => {
  test.setTimeout(180000);
  await openEditPage(page);
  const { width, height } = page.viewportSize()!;
  const places: Array<[string, number, number]> = [
    ['file-list', 120, height * 0.6],
    ['main-area', width * 0.6, height * 0.6],
    ['toolbar', width * 0.3, 130],
  ];
  // A size of its own per run and place, so a leftover from an earlier run cannot pass for this one.
  const base = 1000 + (Date.now() % 100000);
  for (const [i, [place, x, y]] of places.entries()) {
    const name = `drop-${place}.bin`;
    await dropAt(page, makeFile(dir, name, base + i), x, y);
    await answerOverwrite(page, name);
    await expectStored(page, name, base + i, 30000);
  }
  const name = 'chosen.bin';
  await page.getByLabel('Upload files').setInputFiles(makeFile(dir, name, base + 9));
  await answerOverwrite(page, name);
  await expectStored(page, name, base + 9, 30000);
});

test.describe('a large file, sent in parts as for a published model', () => {
  test.skip(process.env.E2E_LARGE_UPLOAD !== '1', 'sends more than 1 GB through the shared server, see the top of this file');
  // Models live on a storage that lets a page read ETag, which sending in parts needs. The storage
  // of the test collection does not, and it cuts off one request of this size after about 75
  // seconds. So the header is made readable here, and the file takes the path a real one takes,
  // through the real server. The site's service worker would carry requests past `page.route`.
  test.use({ serviceWorkers: 'block' });

  test('the edit page adds a file over 1 GB and survives it', async ({ page }) => {
    test.setTimeout(900000);
    let crashed = false;
    let parts = 0;
    page.on('crash', () => { crashed = true; });
    const name = 'large.bin';
    await page.route(
      (url) => decodeURIComponent(url.pathname).endsWith(name),
      async (route) => {
        if (route.request().method() !== 'PUT') return route.continue();
        parts += 1;
        // The page tries a part again by itself, so a storage that fails once is passed on as that.
        const response = await route.fetch({ timeout: 120000 }).catch(() => null);
        if (!response) return route.abort('connectionreset');
        return route.fulfill({
          response,
          headers: { ...response.headers(), 'access-control-expose-headers': 'ETag' },
        });
      },
    );
    await openEditPage(page);
    // Varies per run for the same reason as above.
    const bytes = LARGE_BYTES + (Date.now() % 4096);
    await dropAt(page, makeFile(dir, name, bytes), 800, 450);
    await answerOverwrite(page, name);
    await expect(page.getByText(new RegExp(`Uploading ${name}`))).toBeVisible({ timeout: 180000 });
    // Past the point where the old page had already gone silent.
    await page.waitForTimeout(5000);
    await expect(page.getByText(new RegExp(`Upload(ing| of) ${name}|${name} uploaded`))).toBeVisible();
    await expectStored(page, name, bytes, 600000);
    expect(parts, 'sent in parts, not as one request').toBeGreaterThan(50);
    // The crash came AFTER the bytes were stored, so the store alone would have called this a pass.
    await page.waitForTimeout(8000);
    expect(crashed, 'the tab crashed after the upload').toBe(false);
    await expect(page.getByText(name, { exact: true }).first()).toBeVisible();
  });
});

test.describe('with the upload held back', () => {
  // The site's service worker carries requests past `page.route`, so holding one needs it out of the way.
  test.use({ serviceWorkers: 'block' });

  test('what is typed in the yaml while a file uploads is kept', async ({ page }) => {
    test.setTimeout(180000);
    // A clean draft: this check edits its yaml.
    await ensureDraft();
    await openEditPage(page);
    const name = 'typed-during.bin';
    const zeros = '0'.repeat(64);
    const editor = page.locator('.monaco-editor textarea').first();
    // One top-level line at a time. The editor indents a pasted block to its liking, which breaks
    // the yaml, and the page does not take yaml it cannot read.
    const append = async (...lines: string[]) => {
      await editor.focus();
      await page.keyboard.press('Control+End');
      for (const line of lines) {
        await page.keyboard.insertText(line);
        await page.keyboard.press('Enter');
      }
    };
    // Fields, not comments: filling in a checksum rewrites the yaml, and that drops comments.
    // Repeated until the page has taken the edit, since it can still be loading the file.
    await expect(async () => {
      await page.getByTestId('yaml-mode-button').click();
      if (!(await page.locator('.monaco-editor').innerText()).includes('typed_before')) {
        await append(`attachments: [{source: ${name}, sha256: '${zeros}'}]`, 'typed_before: kept');
      }
      await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeEnabled({ timeout: 3000 });
    }).toPass({ timeout: 45000 });

    let held = 0;
    await page.route(
      (url) => decodeURIComponent(url.pathname).endsWith(name),
      async (route) => {
        if (route.request().method() === 'PUT') {
          held += 1;
          await new Promise((done) => setTimeout(done, 8000));
        }
        await route.continue();
      },
    );
    await dropAt(page, makeFile(dir, name, 2048), 800, 450);
    // Asked because the yaml holds another checksum for this file. Which question comes first
    // depends on whether an earlier run left the file there.
    const update = page.getByRole('button', { name: /Update/ }).last();
    const overwrite = page.getByRole('button', { name: 'Overwrite', exact: true });
    await expect(update.or(overwrite).first()).toBeVisible({ timeout: 20000 });
    if (await overwrite.isVisible()) await overwrite.click();
    await update.click();
    await expect.poll(() => held, { message: 'the upload is being held' }).toBeGreaterThan(0);
    await append('typed_during: kept');
    await expect
      .poll(async () => {
        const yaml = await stagedText('rdf.yaml');
        return {
          before: yaml.includes('typed_before'),
          during: yaml.includes('typed_during'),
          checksum: yaml.includes(name) && !yaml.includes(zeros),
        };
      }, { message: 'the stored yaml', timeout: 60000, intervals: [2000] })
      .toEqual({ before: true, during: true, checksum: true });
  });
});

test('the upload page holds a dropped file, a chosen file and a chosen folder', async ({ page }) => {
  test.setTimeout(180000);
  await signIn(page);
  // Each way has a size of its own, so the size on the page can only come from the file given.
  const ways = [
    { how: 'dropped', bytes: 3 * 1024 },
    { how: 'chosen', bytes: 5 * 1024 },
    { how: 'folder', bytes: 7 * 1024 },
  ];
  for (const { how, bytes } of ways) {
    await page.goto('about:blank');
    await page.goto(`${LIVE}/#/upload`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByText(/Submit your model with an AI agent/i)).toBeVisible({ timeout: 60000 });
    const name = `${how}.bin`;
    if (how === 'dropped') {
      const zone = page.getByText(/drag (&|and|'n')|drop/i).filter({ visible: true }).first();
      await zone.scrollIntoViewIfNeeded();
      const box = (await zone.boundingBox())!;
      await dropAt(page, makeFile(dir, name, bytes), box.x + box.width / 2, box.y + box.height / 2);
    } else if (how === 'chosen') {
      await page.locator('input[type="file"]:not([webkitdirectory])').first().setInputFiles(makeFile(dir, name, bytes));
    } else {
      const folder = mkdtempSync(join(dir, 'package-'));
      makeFile(folder, name, bytes);
      await page.locator('input[type="file"][webkitdirectory]').first().setInputFiles(folder);
    }
    await page.getByText(name, { exact: true }).first().click({ timeout: 30000 });
    await expect(page.getByText(`${bytes / 1024} KB`).first()).toBeVisible({ timeout: 30000 });
  }
});
