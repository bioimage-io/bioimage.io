import { test, expect, Page } from '@playwright/test';
import * as path from 'path';
import { BASE_URL } from './baseUrl';

/**
 * `/bioengine/token?key=…`: the token page hands the token to an agent's login
 * session instead of showing it for copying.
 *
 * Four groups (stubbed, settings changes, network, live):
 *
 * STUBBED (always runs). `window.__hyphaStore` (a dev-only seam, compiled out
 * of production) gets a fake logged-in server whose `generateToken` returns a
 * known string and whose `public/hypha-login` service records `report` calls.
 * Covers: report called once with key, token, workspace and expires_in; the
 * token is not shown after a successful hand-off; a failed report falls back
 * to the copy panel; a page without `key` never calls report.
 *
 * LIVE (runs only with HANDOFF_URL and HYPHA_TOKEN set). The real page, signed
 * in to the real Hypha server with HYPHA_TOKEN through the same cached-login
 * path a returning user takes, opens the URL that
 * `public/skills/bioengine/scripts/get_token.py` printed and presses Generate.
 * Whether the script then received the token is checked by the caller, which
 * owns the script process. Run it as:
 *
 *   python public/skills/bioengine/scripts/get_token.py --env-file <tmp>/.env > <tmp>/url &
 *   HANDOFF_URL=$(head -1 <tmp>/url) HYPHA_TOKEN=… npx playwright test tests/token-page-handoff.spec.ts
 *
 * Run against a dev server (the stub seam does not exist in a production build).
 */

const VIEWPORT = { width: 1280, height: 900 };

test.use({
  baseURL: BASE_URL,
  viewport: VIEWPORT,
  serviceWorkers: 'block',
  launchOptions: { args: ['--disable-gpu', '--no-sandbox'] },
});

const WORKSPACE = 'stub-workspace';
const STUB_TOKEN = 'stub-token-5d2e7b10-DO-NOT-SHIP';
const KEY = 'stubLoginKey0123456789';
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

async function stubLoggedIn(page: Page, opts: { reportFails?: boolean; delayMs?: number } = {}) {
  await page.evaluate(
    ({ workspace, stubToken, reportFails, delayMs }) => {
      (window as any).__reports = [];
      (window as any).__tokenCalls = [];
      const server = {
        config: { user: { id: 'stub-id', email: 'stub@example.org' }, workspace },
        generateToken: async (opts: any) => {
          (window as any).__tokenCalls.push(opts);
          if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
          return stubToken;
        },
        getService: async (id: string) => {
          if (id === 'public/hypha-login') {
            return {
              report: async (kwargs: any) => {
                (window as any).__reports.push(kwargs);
                if (reportFails) throw new Error('Invalid key: login session expired');
                return null;
              },
            };
          }
          if (id === 'public/artifact-manager') {
            return { read: async () => ({}), list: async () => ({ items: [] }) };
          }
          throw new Error(`stub server has no service ${id}`);
        },
        listServices: async () => [],
      };
      (window as any).__hyphaStore.setState({
        server,
        user: { id: 'stub-id', email: 'stub@example.org', roles: [] },
        isConnected: true,
        isLoggedIn: true,
        isAuthenticated: true,
        connectionStatus: 'connected',
      });
      (window as any).__hyphaStore.getState().markHyphaReachable();
    },
    { workspace: WORKSPACE, stubToken: STUB_TOKEN, reportFails: !!opts.reportFails, delayMs: opts.delayMs ?? 0 },
  );
}

async function openStubbed(page: Page, query: string, opts: { reportFails?: boolean; delayMs?: number } = {}) {
  await blockExternalNetwork(page);
  await page.goto(`/#/bioengine/token?${query}`);
  await page.waitForFunction(() => !!(window as any).__hyphaStore, null, { timeout: 30000 });
  await stubLoggedIn(page, opts);
  await expect(page.getByRole('button', { name: 'Generate token' })).toBeEnabled({ timeout: 20000 });
}

const reports = (page: Page) => page.evaluate(() => (window as any).__reports as any[]);

test.describe('stubbed', () => {
  test('with a key: Generate reports the token to the login session and does not show it', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await openStubbed(page, `key=${KEY}&permission=admin&expires-in=604800`);

    await expect(page.getByText('Your AI agent asked for a Hypha token.')).toBeVisible();
    // Before the button: who receives the token, and that this link asks for admin.
    await expect(page.getByTestId('handoff-warning')).toContainText('Whoever made this link receives the token.');
    await expect(page.getByTestId('handoff-admin-warning')).toBeVisible();
    await page.getByRole('button', { name: 'Generate token' }).click();
    await expect(page.getByTestId('handoff-sent')).toBeVisible({ timeout: 10000 });

    const r = await reports(page);
    expect(r.length).toBe(1);
    expect(r[0]).toMatchObject({ key: KEY, token: STUB_TOKEN, workspace: WORKSPACE, expires_in: 604800 });
    expect(r[0]._rkwargs).toBe(true);

    await expect(page.getByTestId('handoff-sent')).toContainText('admin');
    await expect(page.getByTestId('handoff-sent')).toContainText('You can close this tab.');
    expect(await page.content()).not.toContain(STUB_TOKEN);
    await expect(page.getByRole('button', { name: 'Sent' })).toBeDisabled();
    // The key survives the settings -> URL write-back.
    expect(page.url()).toContain(`key=${KEY}`);

    await page.locator('div.max-w-3xl').first().screenshot({ path: path.join(SHOTS, 'token-handoff-sent.png') });
    expect(errors).toEqual([]);
  });

  test('with a key whose report fails: falls back to showing the token for copying', async ({ page }) => {
    await openStubbed(page, `key=${KEY}`, { reportFails: true });
    // read_write (the default): the general warning, but no admin warning.
    await expect(page.getByTestId('handoff-warning')).toBeVisible();
    await expect(page.getByTestId('handoff-admin-warning')).toHaveCount(0);
    await page.getByRole('button', { name: 'Generate token' }).click();
    await expect(page.getByTestId('handoff-failed')).toBeVisible({ timeout: 10000 });
    await expect(page.getByTestId('handoff-failed')).toContainText('login session expired');
    expect((await reports(page)).length).toBe(1);
    await expect(page.locator('pre')).toHaveText(`HYPHA_TOKEN=${STUB_TOKEN}`);
    await expect(page.getByTestId('handoff-sent')).toHaveCount(0);
    await page.locator('div.max-w-3xl').first().screenshot({ path: path.join(SHOTS, 'token-handoff-failed.png') });
  });

  test('without a key: behaves as before, shows the token, never reports', async ({ page }) => {
    await openStubbed(page, 'permission=read_write&expires-in=3600');
    await expect(page.getByText('Your AI agent asked for a Hypha token.')).toHaveCount(0);
    await expect(page.getByTestId('handoff-warning')).toHaveCount(0);
    await page.getByRole('button', { name: 'Generate token' }).click();
    await expect(page.locator('pre')).toHaveText(`HYPHA_TOKEN=${STUB_TOKEN}`, { timeout: 10000 });
    expect(await reports(page)).toEqual([]);
    await expect(page.getByTestId('handoff-sent')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Generate a new token' })).toBeEnabled();
  });
});

test.describe('stubbed: settings changes', () => {
  // A token on screen must always match the settings above it. Each case
  // generates, changes ONE setting, and expects the token gone until Generate
  // is pressed again.
  const CHANGES: [string, (page: Page) => Promise<unknown>][] = [
    ['workspace', (page) => page.locator('input[type="text"]').first().fill('some-other-workspace')],
    ['permission', (page) => page.locator('select').first().selectOption('admin')],
    ['lifetime', (page) => page.getByLabel('Token lifetime', { exact: true }).fill('5')],
    ['lifetime unit', (page) => page.getByLabel('Token lifetime unit').selectOption('days')],
  ];

  for (const [name, change] of CHANGES) {
    test(`changing the ${name} after Generate clears the shown token`, async ({ page }) => {
      await openStubbed(page, 'permission=read_write&expires-in=3600');
      await page.getByRole('button', { name: 'Generate token' }).click();
      await expect(page.locator('pre')).toHaveText(`HYPHA_TOKEN=${STUB_TOKEN}`, { timeout: 10000 });

      await change(page);

      await expect(page.locator('pre')).toHaveCount(0);
      expect(await page.content()).not.toContain(STUB_TOKEN);
      // Back to the first-time state: the next press mints a token for the new settings.
      await expect(page.getByRole('button', { name: 'Generate token' })).toBeEnabled();
    });
  }

  test('the settings cannot be changed while a token is being generated', async ({ page }) => {
    // The token that comes back was minted with the settings captured at the
    // press. If a setting could be edited before it arrived, the clear effect
    // would run with nothing to clear and the old-settings token would then
    // appear under the new settings. The four cases above only edit AFTER the
    // token is on screen, so they cannot see this.
    await openStubbed(page, 'permission=read&expires-in=3600', { delayMs: 2500 });
    await page.getByRole('button', { name: 'Generate token' }).click();
    const inputs = [
      page.locator('input[type="text"]').first(),
      page.locator('select').first(),
      page.getByLabel('Token lifetime', { exact: true }),
      page.getByLabel('Token lifetime unit'),
    ];
    for (const input of inputs) await expect(input).toBeDisabled();
    await expect(page.locator('pre')).toHaveCount(0);

    await expect(page.locator('pre')).toHaveText(`HYPHA_TOKEN=${STUB_TOKEN}`, { timeout: 10000 });
    // What is on screen is what was minted.
    const calls = await page.evaluate(() => (window as any).__tokenCalls as any[]);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ permission: 'read', expires_in: 3600 });
    await expect(page.locator('select').first()).toHaveValue('read');
    for (const input of inputs) await expect(input).toBeEnabled();
  });

  test('changing the lifetime past the one-year cap still clears the token', async ({ page }) => {
    // The minted lifetime is capped at one year, so 365 days and 465 days give
    // the same expires_in. The token must still go: a setting changed.
    await openStubbed(page, 'permission=read_write&expires-in=31536000');
    await page.getByRole('button', { name: 'Generate token' }).click();
    await expect(page.locator('pre')).toHaveText(`HYPHA_TOKEN=${STUB_TOKEN}`, { timeout: 10000 });
    await page.getByLabel('Token lifetime', { exact: true }).fill('465');
    await expect(page.locator('pre')).toHaveCount(0);
    expect(await page.content()).not.toContain(STUB_TOKEN);
  });

  test('after a failed hand-off, a settings change clears the fallback token too', async ({ page }) => {
    await openStubbed(page, `key=${KEY}`, { reportFails: true });
    await page.getByRole('button', { name: 'Generate token' }).click();
    await expect(page.locator('pre')).toHaveText(`HYPHA_TOKEN=${STUB_TOKEN}`, { timeout: 10000 });
    await page.locator('select').first().selectOption('read');
    await expect(page.locator('pre')).toHaveCount(0);
    await expect(page.getByTestId('handoff-failed')).toHaveCount(0);
    expect(await page.content()).not.toContain(STUB_TOKEN);
  });
});

/**
 * NETWORK level, against the real Hypha server (runs only with HYPHA_TOKEN).
 *
 * The question is not what the page's code says it does but what leaves the
 * browser. Every WebSocket frame the page sends is recorded and searched for
 * the login service's name. Two arms, so the instrument is shown to work:
 *
 *  - no key=: ZERO frames name hypha-login, while the token_generation frame
 *    IS seen (otherwise "zero" could mean the recorder saw nothing);
 *  - a real key= this test created through hypha-login start: exactly ONE
 *    report frame, and the agent side (check over HTTP) then receives a token.
 */
test.describe('network', () => {
  const userToken = process.env.HYPHA_TOKEN;
  const HYPHA = 'https://hypha.aicell.io';

  async function signedInPage(page: Page, query: string) {
    const frames: string[] = [];
    page.on('websocket', (ws) => {
      ws.on('framesent', (f) => {
        const p = f.payload;
        frames.push(typeof p === 'string' ? p : Buffer.from(p).toString('latin1'));
      });
    });
    await page.addInitScript((tok: string) => {
      localStorage.setItem('token', tok);
      localStorage.setItem('tokenExpiry', new Date(Date.now() + 3600e3).toISOString());
    }, userToken!);
    await page.goto(`/#/bioengine/token?${query}`);
    await expect(page.getByRole('button', { name: 'Generate token' })).toBeEnabled({ timeout: 60000 });
    return frames;
  }
  const naming = (frames: string[], ...words: string[]) =>
    frames.filter((f) => words.every((w) => f.includes(w)));

  test('without key=, Generate sends nothing to hypha-login', async ({ page }) => {
    test.skip(!userToken, 'needs HYPHA_TOKEN');
    test.setTimeout(120000);
    const frames = await signedInPage(page, 'permission=read_write&expires-in=14400');
    await page.getByRole('button', { name: 'Generate token' }).click();
    // The human sees the token: that is the whole job of the bare page.
    await expect(page.locator('pre')).toContainText('HYPHA_TOKEN=', { timeout: 30000 });
    await page.waitForTimeout(3000);
    // Premise: the recorder saw the token request itself.
    expect(naming(frames, 'generate_token').length).toBeGreaterThan(0);
    expect(naming(frames, 'hypha-login')).toEqual([]);
  });

  test('with a real key=, Generate sends exactly one report and the agent receives the token', async ({ page, request }) => {
    test.skip(!userToken, 'needs HYPHA_TOKEN');
    test.setTimeout(120000);
    const start = await (await request.get(`${HYPHA}/public/services/hypha-login/start`)).json();
    const key: string = start.key;
    expect(key.length).toBeGreaterThan(15);

    const frames = await signedInPage(page, `key=${key}&permission=read&expires-in=3600`);
    await page.getByRole('button', { name: 'Generate token' }).click();
    await expect(page.getByTestId('handoff-sent')).toBeVisible({ timeout: 30000 });
    await page.waitForTimeout(2000);
    expect(naming(frames, 'hypha-login', 'report').length).toBe(1);

    // The agent's side: check() hands the token over once.
    const res = await request.get(`${HYPHA}/public/services/hypha-login/check?key=${key}&timeout=10`);
    expect(res.ok()).toBe(true);
    const got = await res.json();
    expect(typeof got).toBe('string');
    expect((got as string).split('.').length).toBe(3); // a JWT, not printed
  });
});

test.describe('live', () => {
  const handoffUrl = process.env.HANDOFF_URL;
  const userToken = process.env.HYPHA_TOKEN;

  test('the real page delivers a token to a real get_token.py session', async ({ page }) => {
    // Reported as SKIPPED, never as passed, when the inputs are missing.
    test.skip(!handoffUrl || !userToken, 'needs HANDOFF_URL and HYPHA_TOKEN');
    test.setTimeout(120000);
    const hash = new URL(handoffUrl!).hash; // "#/bioengine/token?key=…"
    await page.addInitScript((tok: string) => {
      localStorage.setItem('token', tok);
      localStorage.setItem('tokenExpiry', new Date(Date.now() + 3600e3).toISOString());
    }, userToken!);
    await page.goto(`/${hash}`);
    await expect(page.getByText('Your AI agent asked for a Hypha token.')).toBeVisible({ timeout: 30000 });
    await expect(page.getByRole('button', { name: 'Generate token' })).toBeEnabled({ timeout: 60000 });
    await page.getByRole('button', { name: 'Generate token' }).click();
    await expect(page.getByTestId('handoff-sent')).toBeVisible({ timeout: 30000 });
    await page.locator('div.max-w-3xl').first().screenshot({ path: path.join(SHOTS, 'token-handoff-live.png') });
  });
});
