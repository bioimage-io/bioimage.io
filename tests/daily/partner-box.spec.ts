/**
 * What this file covers: the box about a community partner is whole inside the window.
 *
 * For a partner near the right edge it ran off the screen, and its top went above the window.
 *
 * SIDE EFFECTS: none. It points at logos and clicks nothing.
 */
import { test, expect } from '@playwright/test';
import { LIVE } from './live';

const WINDOWS = [
  { width: 1440, height: 900 },
  { width: 1280, height: 900 },
  { width: 390, height: 844 },
];

for (const size of WINDOWS) {
  test(`the box about a partner is inside the window at ${size.width} px`, async ({ page }) => {
    test.setTimeout(120000);
    await page.setViewportSize(size);
    await page.goto(`${LIVE}/#/models`, { waitUntil: 'domcontentloaded' });
    const logos = page.getByTestId('partner-scroll').locator('img[alt]');
    await expect(logos.first()).toBeVisible({ timeout: 60000 });
    const box = page.locator('body > div.fixed').filter({ hasText: 'Read more' });

    // The page a little scrolled as well: the box was placed too low then, over the logo.
    for (const scrolled of [0, 120]) {
      for (const which of ['first', 'last'] as const) {
        await page.mouse.move(5, 5);
        await expect(box).toHaveCount(0);
        await page.evaluate((y) => window.scrollTo(0, y), scrolled);
        const logo = which === 'first' ? logos.first() : logos.last();
        // The row changes its order until somebody points at it.
        await logo.hover();
        await expect(box).toBeVisible({ timeout: 5000 });
        const seen = await box.evaluate((element) => {
          const r = element.getBoundingClientRect();
          return { left: r.left >= 0, top: r.top >= 0, right: r.right <= window.innerWidth, bottom: r.bottom <= window.innerHeight };
        });
        expect(seen, `${which} partner, scrolled by ${scrolled}`).toEqual({ left: true, top: true, right: true, bottom: true });
        // And the logo can still be clicked.
        await logo.click({ trial: true, timeout: 3000 });
      }
    }
  });
}

test('the box slides from one partner to the next, and does not fly in when it appears', async ({ page }) => {
  test.setTimeout(120000);
  await page.setViewportSize(WINDOWS[1]);
  await page.goto(`${LIVE}/#/models`, { waitUntil: 'domcontentloaded' });
  const logos = page.getByTestId('partner-scroll').locator('img[alt]');
  await expect(logos.first()).toBeVisible({ timeout: 60000 });

  // Counts the slides as the browser starts them. Watching the box move would depend on how many
  // pictures a second a busy machine draws.
  await page.evaluate(() => {
    (window as any).slides = 0;
    document.addEventListener('transitionrun', (event) => {
      const moved = event.target as HTMLElement;
      if (event.propertyName === 'left' && moved.parentElement === document.body) (window as any).slides += 1;
    });
  });
  const slides = () => page.evaluate(() => (window as any).slides as number);
  const box = page.locator('body > div.fixed', { hasText: 'Read more' });
  const left = async () => Math.round((await box.boundingBox())?.x ?? -1);

  await logos.nth(4).hover();
  await expect(box).toBeVisible({ timeout: 10000 });
  await page.waitForTimeout(600);
  const first = await left();
  expect(await slides(), 'slides while it appears').toBe(0);

  await logos.nth(5).hover();
  await expect.poll(left, { timeout: 10000 }).toBeGreaterThan(first + 50);
  expect(await slides(), 'slides on the way to the next logo').toBe(1);
});
