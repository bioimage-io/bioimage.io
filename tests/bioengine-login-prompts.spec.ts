import { test, expect, Page } from '@playwright/test';
import * as path from 'path';
import { BASE_URL } from './baseUrl';

/**
 * The BioEngine pages when nothing is selected or nobody is logged in.
 *
 *   - "My BioEngine Workers" in the account menu opens the worker admin page
 *     at its top.
 *   - Logged out, My Workspaces is one line with a Log in button: no workspace
 *     pills, no add-workspace form, no error text.
 *   - A Copy button disabled for want of a selection says what to do in its
 *     hover text, and nowhere else: no "No worker selected" or "No app
 *     selected" text beside it, and the line under the title stays "Paste this
 *     into your AI agent."
 *
 * Logged-in cases use the same dev-only `window.__hyphaStore` seam as
 * bioengine-agent-prompts.spec.ts: a fake server, no real worker, no token.
 * Run against a dev server (the seam is compiled out of production builds).
 */

const VIEWPORT = { width: 1280, height: 900 };

test.use({
  baseURL: BASE_URL,
  viewport: VIEWPORT,
  serviceWorkers: 'block',
  launchOptions: { args: ['--disable-gpu', '--no-sandbox'] },
});

const WORKSPACE = 'stub-workspace';
const WORKER_ID = `${WORKSPACE}/stub-bioengine-worker:bioengine-worker`;
/** FEATURED_SERVICE_NAME in BioEngineWorkerList: selected by default. */
const FEATURED_WORKER_NAME = 'BioImage.IO BioEngine Worker';
const PUBLIC_WORKER_ID = 'bioimage-io/stub-public-worker:bioengine-worker';
const MODEL_RUNNER_FULL_ID = 'bioimage-io/stub-runner-client:model-runner';

const HINT_LOGGED_OUT = 'Log in to see your BioEngine workers and select one';
const HINT_NO_WORKER = 'Select at least one worker below to copy its prompt';
const HINT_NO_APP = 'Select at least one app below to copy its prompt';

const SHOTS = path.join(__dirname, 'screenshots');

async function blockExternalNetwork(page: Page) {
  const origin = new URL(BASE_URL).origin;
  await page.route('**/*', async (route) => {
    const url = route.request().url();
    if (url.startsWith(origin) || url.startsWith('data:') || url.startsWith('blob:')) {
      await route.fallback();
      return;
    }
    await route.abort();
  });
}

async function stubLoggedIn(page: Page, { noWorkers = false } = {}) {
  await page.waitForFunction(() => !!(window as any).__hyphaStore, null, { timeout: 30000 });
  await page.evaluate(
    ({ workerId, publicWorkerId, workspace, featuredName, runnerFullId, noWorkers }) => {
      const makeWorker = (apps: Record<string, any>) => ({
        get_status: async () => ({
          bioengine_version: '0.16.61',
          is_ready: true,
          workspace,
          geo_location: null,
          ray_cluster: {},
          bioengine_apps: { service_id: null },
        }),
        get_app_status: async () => apps,
      });
      const ownWorker = { id: workerId, name: featuredName, ...makeWorker({}) };
      const publicWorker = {
        id: publicWorkerId,
        name: 'stub public worker',
        ...makeWorker({
          'model-runner': { status: 'RUNNING', service_ids: { websocket_service_id: runnerFullId } },
        }),
      };
      const server = {
        config: { user: { id: 'stub-admin-id', email: 'stub-admin@example.org' }, workspace },
        generateToken: async () => 'stub-token-unused',
        listServices: async () =>
          noWorkers ? [] : [{ id: workerId, name: featuredName, description: 'a stubbed worker' }],
        getService: async (id: string) => {
          if (id === 'public/artifact-manager') {
            return { read: async () => ({}), list: async () => ({ items: [] }) };
          }
          if (noWorkers && id !== 'public/artifact-manager') throw new Error(`stub server has no service ${id}`);
          if (id === workerId) return ownWorker;
          if (id === publicWorkerId || id === 'bioimage-io/bioengine-worker') return publicWorker;
          throw new Error(`stub server has no service ${id}`);
        },
      };
      (window as any).__hyphaStore.setState({
        server,
        user: { id: 'stub-admin-id', email: 'stub-admin@example.org', roles: [] },
        isConnected: true,
        isLoggedIn: true,
        isAuthenticated: true,
        connectionStatus: 'connected',
      });
      (window as any).__hyphaStore.getState().markHyphaReachable();
    },
    {
      workerId: WORKER_ID,
      publicWorkerId: PUBLIC_WORKER_ID,
      workspace: WORKSPACE,
      featuredName: FEATURED_WORKER_NAME,
      runnerFullId: MODEL_RUNNER_FULL_ID,
      noWorkers,
    },
  );
}

const promptBox = (page: Page) =>
  page.locator('div.bg-gray-50.rounded-xl', { has: page.locator('pre') }).first();
const copyButton = (page: Page) => promptBox(page).getByRole('button', { name: 'Copy', exact: true });
const copyWrapper = (page: Page) => promptBox(page).getByTestId('copy-prompt-wrapper');

/** The disabled state shows no text of its own: only the hover text says what to do. */
async function expectQuietDisabledCopy(page: Page, hint: string) {
  await expect(copyButton(page)).toBeDisabled();
  await expect(copyWrapper(page)).toHaveAttribute('title', hint);
  await expect(copyButton(page)).toHaveAccessibleDescription(hint);
  await expect(promptBox(page)).toContainText('Paste this into your AI agent.');
  // The hint lives in the title attribute and a screen-reader-only node, never
  // as text on screen. Read the box's text with the sr-only nodes left out.
  const onScreen = await promptBox(page).evaluate(el => {
    const parts: string[] = [];
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walk.nextNode(); n; n = walk.nextNode()) {
      if (!(n.parentElement as Element).closest('.sr-only')) parts.push(n.textContent || '');
    }
    return parts.join(' ');
  });
  expect(onScreen).toContain('Paste this into your AI agent.');
  for (const gone of ['No worker selected', 'No app selected', 'to enable copying', hint]) {
    expect(onScreen).not.toContain(gone);
  }
}

test('logged out: My Workspaces is one log-in line, and Copy says to log in on hover', async ({ page }) => {
  await blockExternalNetwork(page);
  await page.goto('/#/bioengine/worker-admin');
  const section = page.locator('#my-workspaces');
  await expect(section.getByRole('heading', { name: 'My Workspaces' })).toBeVisible({ timeout: 20000 });
  await expect(section.getByText('Log in to see your BioEngine workers.')).toBeVisible();
  await expect(section.getByRole('button', { name: 'Log in' })).toBeVisible();
  await expect(section.getByPlaceholder('Add workspace name...')).toHaveCount(0);
  await expect(section.getByText('Observed Workspaces')).toHaveCount(0);
  await expect(section.getByText('Worker status is only available')).toHaveCount(0);
  await expectQuietDisabledCopy(page, HINT_LOGGED_OUT);
  await page.screenshot({ path: path.join(SHOTS, '1659-admin-logged-out.png'), fullPage: true });
});

test('logged in, no worker selected: Copy is disabled with a hover text only', async ({ page }) => {
  await blockExternalNetwork(page);
  await page.goto('/#/bioengine/worker-admin');
  await stubLoggedIn(page);
  const selected = page.getByRole('button', { name: 'Selected for prompt' });
  await expect(selected).toBeVisible({ timeout: 20000 });
  await expect(copyButton(page)).toBeEnabled();
  await expect(promptBox(page)).toContainText('1 worker selected');
  await expect(page.locator('#my-workspaces').getByRole('heading', { name: 'My Workspaces' })).toBeVisible();

  await selected.click();
  await expectQuietDisabledCopy(page, HINT_NO_WORKER);
  await page.screenshot({ path: path.join(SHOTS, '1659-admin-none-selected.png'), fullPage: true });

  // Multi-select: ticking it again re-enables the copy.
  await page.getByRole('button', { name: 'Add to agent prompt' }).first().click();
  await expect(copyButton(page)).toBeEnabled();
});

test('apps, no app selected: Copy is disabled with a hover text only', async ({ page }) => {
  await blockExternalNetwork(page);
  await page.goto('/#/bioengine/apps');
  await stubLoggedIn(page);
  const runner = page.getByRole('checkbox', { name: /bioimage-io\/model-runner/ });
  await expect(runner).toBeChecked({ timeout: 20000 });
  await runner.uncheck();
  await expectQuietDisabledCopy(page, HINT_NO_APP);
  await page.screenshot({ path: path.join(SHOTS, '1659-apps-none-selected.png'), fullPage: true });
});

for (const [size, viewport] of [['laptop', VIEWPORT], ['phone', { width: 390, height: 844 }]] as const) {
  for (const loggedIn of [false, true]) {
    test(`My BioEngine Workers opens worker admin at its top (${size}, ${loggedIn ? 'logged in' : 'logged out'})`, async ({ page }) => {
      test.setTimeout(60000);
      await page.setViewportSize(viewport);
      await blockExternalNetwork(page);
      await page.goto('/#/models');
      if (loggedIn) await stubLoggedIn(page);
      const openEntry = async () => {
        // On a phone the account is behind the menu button.
        const account = page.getByRole('button', { name: /^User profile menu/ });
        if (size === 'phone' && !(await account.isVisible())) await page.getByRole('button', { name: 'Toggle mobile menu' }).click();
        await account.click();
        const entry = page.getByRole('link', { name: 'My BioEngine Workers', exact: true });
        const lines = await entry.evaluate((el) => {
          const text = document.createRange();
          text.selectNodeContents(el);
          return new Set(Array.from(text.getClientRects()).map((r) => Math.round(r.top))).size;
        });
        expect(lines, 'the entry is on one line').toBe(1);
        await page.screenshot({ path: path.join(SHOTS, `menu-workers-${size}-${loggedIn ? 'in' : 'out'}.png`) });
        await entry.click();
      };
      const isAtTop = async () => {
        await expect(page).toHaveURL(/#\/bioengine\/worker-admin$/);
        await expect(page.locator('#my-workspaces')).toBeVisible({ timeout: 20000 });
        // Nothing may scroll it down a moment later either.
        await page.waitForTimeout(1500);
        expect(await page.evaluate(() => window.scrollY)).toBe(0);
      };
      await openEntry();
      await isAtTop();

      // The same page again, from further down.
      await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      expect(await page.evaluate(() => window.scrollY), 'there is something to scroll').toBeGreaterThan(0);
      await openEntry();
      await isAtTop();
    });
  }
}

test('setup wizard (human), logged out: a log-in prompt, not an "authentication required" warning', async ({ page }) => {
  await blockExternalNetwork(page);
  await page.goto('/#/bioengine/worker-setup?mode=human');
  const notice = page.getByTestId('token-login-notice').first();
  await expect(notice).toBeVisible({ timeout: 20000 });
  await expect(notice).toContainText('Log in to put an admin token in the command below.');
  await expect(notice.getByRole('button', { name: 'Log in' })).toBeVisible();
  await expect(page.getByText('Authentication Required')).toHaveCount(0);
  await expect(page.getByText('An authentication token is required')).toHaveCount(0);
  await notice.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(SHOTS, '1659-setup-human-logged-out.png') });
});

test('logged in, no running workers: My Workspaces says so without the old "observed" wording, titles included', async ({ page }) => {
  await blockExternalNetwork(page);
  await page.goto('/#/bioengine/worker-admin');
  await stubLoggedIn(page, { noWorkers: true });
  const section = page.locator('#my-workspaces');
  await expect(section.getByRole('heading', { name: 'My Workspaces' })).toBeVisible({ timeout: 20000 });
  await expect(section.getByText('No running workers found in My Workspaces')).toBeVisible({ timeout: 20000 });
  const wording = await section.evaluate(el =>
    [el.textContent || '', ...Array.from(el.querySelectorAll('[title]')).map(n => n.getAttribute('title') || '')].join(' | '),
  );
  expect(wording.toLowerCase()).not.toContain('observed');
  await page.screenshot({ path: path.join(SHOTS, '1659-admin-no-workers.png'), fullPage: true });
});
