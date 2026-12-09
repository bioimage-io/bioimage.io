import { test, expect } from '@playwright/test';
import { hyphaToken } from './hyphaToken';

// Verifies the deNBI clock-skew guard in the "Run Model Test" options dialog:
// when the deNBI runner site is selected, the "Custom environment" option is
// disabled (its conda env builds fail on deNBI's unfixable clock skew), while
// on the default KTH site it stays enabled.
//
// deNBI stopped hosting a model-runner on 2026-09-25, which leaves its radio
// permanently disabled. The KTH half still asserts unconditionally; the deNBI
// half SKIPS rather than fails when no deNBI runner is registered, so this
// spec reports "nothing to check here" instead of a red that says nothing
// about the guard — and picks its coverage back up by itself if deNBI ever
// serves a model-runner again.
//
// Requires: a Hypha token, from HYPHA_TOKEN or the file named by BIOENGINE_ENV_FILE
// (see tests/hyphaToken.ts); dev server (pnpm start).

const MODEL_ID = 'bioimage-io/affable-shark';
const MODEL_URL_ID = encodeURIComponent(MODEL_ID);
const injectToken = (token: string) => ({ tok: token, expiry: new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString() });

test.describe('deNBI disables custom environment', () => {
  test('custom-env checkbox is disabled on deNBI, enabled on KTH', async ({ page }, testInfo) => {
    // hyphaToken() THROWS, naming the remedy, when no token is reachable, which FAILS the case.
    // Reading process.env.HYPHA_TOKEN and calling test.skip() exited 0 reporting "1 skipped"
    // whenever the token was held in the file named by BIOENGINE_ENV_FILE, so a case that tested
    // nothing looked exactly like a case that passed.
    const token = hyphaToken();
    test.setTimeout(120000);

    await page.addInitScript(({ tok, expiry }) => {
      localStorage.setItem('token', tok);
      localStorage.setItem('tokenExpiry', expiry);
    }, injectToken(token));

    await page.goto(`/#/edit/${MODEL_URL_ID}`);
    await expect(page.getByRole('button', { name: 'Test Model' })).toBeVisible({ timeout: 60000 });

    // The custom-environment checkbox is the first checkbox in the dialog; skip
    // cache is the second. Target by its label text to stay robust.
    const openDialog = async () => {
      await page.getByRole('button', { name: 'Test Model' }).click();
      const dlg = page.getByRole('dialog').filter({ hasText: 'Run Model Test' });
      await expect(dlg.getByRole('heading', { name: 'Run Model Test' })).toBeVisible({ timeout: 5000 });
      return dlg;
    };

    // --- KTH (default): custom-env enabled ---
    let dlg = await openDialog();
    const kthCustomEnv = dlg.locator('input[type="checkbox"]').first();
    await expect(kthCustomEnv).toBeEnabled();
    await dlg.getByRole('button', { name: 'Cancel' }).click();

    // --- Switch to deNBI via Advanced Options ---
    await page.getByRole('button', { name: 'Advanced Options' }).click();
    const denbi = page.getByRole('radio', { name: 'deNBI' });
    await expect(denbi).toBeVisible({ timeout: 30000 });

    // An unavailable site stays visible but disabled (RunnerSiteToggle renders
    // it that way on purpose, so the user can see the choice exists). That is
    // exactly the state when deNBI has no model-runner, and there is then no
    // deNBI dialog to inspect.
    if (await denbi.isDisabled()) {
      testInfo.annotations.push({
        type: 'skip-reason',
        description: 'deNBI has no model-runner registered, so its site option is disabled and the custom-env guard cannot be exercised.',
      });
      test.skip();
      return;
    }

    await denbi.click();
    await expect(denbi).toHaveAttribute('aria-checked', 'true');
    // Close the popover so it does not overlap the dialog trigger.
    await page.keyboard.press('Escape');

    // --- deNBI: custom-env disabled + explanation visible ---
    dlg = await openDialog();
    const denbiCustomEnv = dlg.locator('input[type="checkbox"]').first();
    await expect(denbiCustomEnv).toBeDisabled();
    await expect(denbiCustomEnv).not.toBeChecked();
    await expect(dlg.getByText(/Not available on the deNBI site right now/)).toBeVisible();

    await page.screenshot({ path: 'outputs/pw/denbi-custom-env-disabled.png', fullPage: false });
  });
});
