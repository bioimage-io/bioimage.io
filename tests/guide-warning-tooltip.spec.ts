import { test, expect, Page } from '@playwright/test';

// The warning text on an incomplete startup application row must show once, and
// only while that row's icon is hovered or keyboard-focused.
//
// The earlier spelling drove visibility from `group-hover:block
// group-focus-within:block`. Clicking the icon focuses it, so focus-within kept
// the text up after the pointer left, and pointing at a second row then showed
// two warnings at once. `:focus-visible` is not a fix either: Chromium turns it
// on for the already-focused element as soon as any key is pressed.
//
// No login, no Hypha connection: the configurator is client-side state, and
// "Add startup application" creates a row whose config is empty, which is
// exactly the warning case.
//
// Needs a dev server (see tests/README.md); nothing here has side effects.

const WARNING_ICON = 'Incomplete startup application';

/**
 * Add one startup application row and leave it unconfigured.
 *
 * "Add startup application" opens the settings dialog on the new row.
 * Cancelling closes the dialog and keeps the row, with nothing filled in,
 * which is the state that carries the warning icon.
 */
const addRow = async (page: Page, expected: number) => {
  await page.getByRole('button', { name: 'Add startup application' }).first().click();
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('button', { name: WARNING_ICON })).toHaveCount(expected);
};

/**
 * Tooltips in the startup applications section that are actually rendered.
 *
 * Scoped to the section on purpose. The page as a whole holds eight elements
 * with `role="tooltip"` that Playwright calls visible: the site footer's hover
 * texts are hidden with `opacity-0`, and `:visible` only excludes
 * `display: none` and `visibility: hidden`. An unscoped count would measure
 * those and never change.
 */
const visibleTips = (page: Page) =>
  page
    .locator('xpath=//h5[normalize-space()="Startup Applications"]/..')
    .locator('[role="tooltip"]:visible');

test.describe('BioEngine guide: startup application warning', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/#/bioengine/worker-setup');
    // The page opens on the AI Agent tab; the configurator with the startup
    // application rows is the Human one. The tabs are role="tab", not buttons.
    await page.getByRole('tab', { name: 'Human' }).click({ timeout: 20000 });
    await expect(page.getByRole('button', { name: 'Add startup application' }).first()).toBeVisible({
      timeout: 20000,
    });
  });

  test('shows one warning, and only while hovered', async ({ page }) => {
    await addRow(page, 1);
    await addRow(page, 2);

    const icons = page.getByRole('button', { name: WARNING_ICON });
    const first = icons.nth(0);
    const second = icons.nth(1);

    // Baseline. A non-zero count here would mean something else on the page
    // carries role="tooltip", and every count below would be measuring that
    // instead.
    await expect(visibleTips(page)).toHaveCount(0);

    await first.hover();
    await expect(visibleTips(page)).toHaveCount(1);

    // The defect: click, move the pointer away, then press a key. The click
    // leaves focus on the icon and the keystroke is what used to re-enable
    // :focus-visible.
    await first.click();
    await page.mouse.move(5, 5);
    await page.keyboard.press('ArrowDown');
    await expect(visibleTips(page)).toHaveCount(0);

    // ...and with the pointer on the second icon, exactly one shows: the
    // second one, not the one that was clicked.
    await second.hover();
    await expect(visibleTips(page)).toHaveCount(1);
    const tipText = await visibleTips(page).first().innerText();
    expect(tipText.trim().length).toBeGreaterThan(0);

    await page.mouse.move(5, 5);
    await expect(visibleTips(page)).toHaveCount(0);
  });

  test('keyboard focus on one icon and the pointer on another still shows one', async ({ page }) => {
    // The mixed case, which a flag per row does not cover: each row then has
    // its own reason to be visible and both show. One active row is what makes
    // "exactly one" hold however the two inputs are combined.
    await addRow(page, 1);
    await addRow(page, 2);

    const icons = page.getByRole('button', { name: WARNING_ICON });
    await icons.nth(0).focus();
    await expect(visibleTips(page)).toHaveCount(1);

    await icons.nth(1).hover();
    await expect(visibleTips(page)).toHaveCount(1);

    // ...and it is the hovered one, not the focused one.
    const shown = await visibleTips(page).first().getAttribute('id');
    expect(shown).toBe(await icons.nth(1).getAttribute('aria-describedby'));
  });

  test('keyboard focus shows the warning, and the icon keeps its name', async ({ page }) => {
    await addRow(page, 1);
    const icon = page.getByRole('button', { name: WARNING_ICON });

    // Reach the icon by tabbing, not by calling focus(): the claim is about a
    // keyboard user, and a programmatic focus() can pass while the element is
    // unreachable by Tab.
    await page.locator('body').click({ position: { x: 2, y: 2 } });
    let focused = false;
    for (let i = 0; i < 80 && !focused; i++) {
      await page.keyboard.press('Tab');
      focused = await icon.evaluate(node => node === document.activeElement);
    }
    expect(focused).toBe(true);

    await expect(visibleTips(page)).toHaveCount(1);
    await expect(icon).toHaveAttribute('aria-label', WARNING_ICON);
    // The warning text describes the icon, so a screen reader reads it when
    // focus lands there rather than leaving the icon unexplained.
    const describedBy = await icon.getAttribute('aria-describedby');
    expect(describedBy).toBeTruthy();
    await expect(page.locator(`[id="${describedBy}"]`)).toBeVisible();

    // Tabbing onwards hides it again.
    await page.keyboard.press('Tab');
    await expect(visibleTips(page)).toHaveCount(0);
  });
});
