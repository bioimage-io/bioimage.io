/**
 * What this file covers: the whole line about an upload can be read on the edit page, at every
 * width. It used to be cut off at its end, and that is where the percentage is.
 *
 * SIDE EFFECTS: puts one small file under a fixed name into the reusable draft in
 * `bioimage-io/edit-tests`, so repeated runs replace it.
 */
import { test, expect, Locator } from '@playwright/test';
import { signIn } from './live';
import { ensureDraft, draftEditUrl } from './draft';

// The site's service worker carries requests past `page.route`, so holding one needs it out of the way.
test.use({ serviceWorkers: 'block' });

const FILE = 'nuclei-segmentation-unet-2d-boundary-epoch-10.pth';

const WINDOWS = [
  { width: 1440, height: 900 },
  { width: 1280, height: 720 },
  { width: 1024, height: 768 },
  { width: 390, height: 844 },
];

/** Whether the first and the last characters are inside the element, the window and uncovered. */
const bothEndsCanBeSeen = (line: Locator) =>
  line.evaluate((element) => {
    const text = element.firstChild as Text;
    const box = element.getBoundingClientRect();
    const seen = (from: number, to: number) => {
      const range = document.createRange();
      range.setStart(text, from);
      range.setEnd(text, to);
      const r = range.getBoundingClientRect();
      const onTop = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
      return r.width > 0 && r.left >= box.left - 1 && r.right <= box.right + 1
        && r.left >= 0 && r.right <= window.innerWidth && onTop === element;
    };
    return { start: seen(0, 3), end: seen(text.length - 3, text.length) };
  });

test('the percentage and the end of an upload message can be read at every width', async ({ page }) => {
  test.setTimeout(240000);
  await ensureDraft();
  await signIn(page);

  // The upload is held, so that its percentage stays on the page long enough to look at.
  let letGo = () => {};
  const held = new Promise<void>((resolve) => { letGo = resolve; });
  await page.route((url) => decodeURIComponent(url.pathname).endsWith(`/${FILE}`), async (route) => {
    if (route.request().method() === 'PUT') await held;
    await route.continue();
  });

  await page.goto(draftEditUrl(), { waitUntil: 'domcontentloaded' });
  await expect(page.getByText('Basic Information')).toBeVisible({ timeout: 90000 });
  await page.getByLabel('Upload files').setInputFiles({
    name: FILE, mimeType: 'application/octet-stream', buffer: Buffer.alloc(300000, 1),
  });
  // The question about the file of an earlier run.
  const replace = page.getByRole('button', { name: 'Overwrite', exact: true });
  const uploading = page.getByText(/^Uploading .*%$/);
  await expect(replace.or(uploading).first()).toBeVisible({ timeout: 60000 });
  if (await replace.isVisible()) await replace.click();
  await expect(uploading).toBeVisible({ timeout: 60000 });

  for (const size of WINDOWS) {
    await page.setViewportSize(size);
    await expect
      .poll(() => bothEndsCanBeSeen(uploading), { message: `uploading, ${size.width} px`, timeout: 5000 })
      .toEqual({ start: true, end: true });
  }

  // The line about the end is gone again after three seconds, so it is looked at in one window.
  await page.setViewportSize(WINDOWS[1]);
  letGo();
  const done = page.getByText(/uploaded successfully/);
  await expect(done).toBeVisible({ timeout: 60000 });
  expect(await bothEndsCanBeSeen(done)).toEqual({ start: true, end: true });
});
