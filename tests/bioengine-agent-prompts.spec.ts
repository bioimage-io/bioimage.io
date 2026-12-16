import { test, expect, Page } from '@playwright/test';
import * as path from 'path';
import { BASE_URL } from './baseUrl';

/**
 * The copy-into-your-agent prompt on all three BioEngine pages: set up a worker,
 * manage a worker, use deployed apps.
 *
 * Each page must:
 *   - show the "Include a Hypha token" box UNTICKED and mint nothing on load;
 *   - copy a short prompt with no token in it, which tells the agent where to
 *     find one instead;
 *   - mint a token with the page's permission only when the box is ticked, and
 *     drop it again when it is unticked.
 *
 * Nothing here talks to a real worker or mints a real token. `window.__hyphaStore`
 * (a dev-only seam in src/store/hyphaStore.ts, compiled out of production) is
 * handed a fake logged-in Hypha server whose `generateToken` records its calls
 * and returns a known string, so a token in the prompt can only have come from
 * it, and "no token" can be told apart from "token never requested".
 *
 * Run against a dev server (the seam does not exist in a production build):
 *   BROWSER=none ./node_modules/.bin/react-scripts start
 *   npx playwright test tests/bioengine-agent-prompts.spec.ts
 *
 * SHOT_PREFIX (default "after") names the screenshots, so the same capture can
 * be taken of an older build for a before/after comparison.
 */

const VIEWPORT = { width: 1280, height: 900 };

test.use({
  baseURL: BASE_URL,
  viewport: VIEWPORT,
  serviceWorkers: 'block',
  permissions: ['clipboard-read', 'clipboard-write'],
  launchOptions: { args: ['--disable-gpu', '--no-sandbox'] },
});

const WORKSPACE = 'stub-workspace';
const WORKER_ID = `${WORKSPACE}/stub-bioengine-worker:bioengine-worker`;
/** Must match FEATURED_SERVICE_NAME in BioEngineWorkerList, which makes the
 *  admin page select this worker by default. */
const FEATURED_WORKER_NAME = 'BioImage.IO BioEngine Worker';
/** The apps page selects `bioimage-io/model-runner` by default, so the public
 *  workspace's stub worker reports that app. */
const PUBLIC_WORKER_ID = 'bioimage-io/stub-public-worker:bioengine-worker';
const MODEL_RUNNER_FULL_ID = 'bioimage-io/stub-runner-client:model-runner';
const MODEL_RUNNER_SHORT_ID = 'bioimage-io/model-runner';

/** A value no part of the app could produce by accident. */
const STUB_TOKEN = 'stub-token-8c1f4a9e-DO-NOT-SHIP';
const SKILL_URL = 'https://bioimage.io/skills/bioengine/SKILL.md';
/** The line the prompts carried without a token until the owner asked for it
 *  to go: the skill's token section covers it. Asserted ABSENT. */
const OLD_NO_TOKEN_LINE = 'If a step needs a HYPHA_TOKEN';

const SHOTS = path.join(__dirname, 'screenshots');
const SHOT_PREFIX = process.env.SHOT_PREFIX || 'after';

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

async function stubLoggedIn(page: Page) {
  await page.evaluate(
    ({ workerId, publicWorkerId, workspace, featuredName, stubToken, runnerFullId }) => {
      (window as any).__tokenCalls = [];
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
        generateToken: async (opts: any) => {
          (window as any).__tokenCalls.push(opts);
          return stubToken;
        },
        listServices: async (_query: any) => [
          { id: workerId, name: featuredName, description: 'a stubbed worker' },
        ],
        getService: async (id: string) => {
          if (id === 'public/artifact-manager') {
            return { read: async () => ({}), list: async () => ({ items: [] }) };
          }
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
      stubToken: STUB_TOKEN,
      runnerFullId: MODEL_RUNNER_FULL_ID,
    },
  );
}

type PageCase = {
  name: string;
  route: string;
  title: string;
  /** The prompt's first sentence once the page's default selection has landed. */
  firstSentence: string;
  permission: 'admin' | 'read_write';
};

const CASES: PageCase[] = [
  {
    name: 'setup',
    route: '/#/bioengine/worker-setup?mode=ai-agent',
    title: 'Setup BioEngine Worker',
    firstSentence: `Read ${SKILL_URL} and follow it to set up a BioEngine worker.`,
    permission: 'admin',
  },
  {
    name: 'admin',
    route: '/#/bioengine/worker-admin',
    title: 'Manage a BioEngine Worker',
    firstSentence: `Read ${SKILL_URL} and follow it to manage the BioEngine worker ${WORKER_ID}.`,
    permission: 'read_write',
  },
  {
    name: 'apps',
    route: '/#/bioengine/apps',
    title: 'Use deployed BioEngine apps',
    firstSentence: `Read ${SKILL_URL} and follow it to call the deployed BioEngine app ${MODEL_RUNNER_SHORT_ID}.`,
    permission: 'read_write',
  },
];

const promptBox = (page: Page) =>
  page.locator('div.bg-gray-50.rounded-xl', { has: page.locator('pre') }).first();
const promptText = (page: Page) => promptBox(page).locator('pre').innerText();
const checkbox = (page: Page) => page.getByTestId('include-token');
/** `exact`: worker cards carry "Copy service ID" buttons. */
const copyButton = (page: Page) => promptBox(page).getByRole('button', { name: 'Copy', exact: true });
const tokenCalls = (page: Page) => page.evaluate(() => (window as any).__tokenCalls as any[]);

async function open(page: Page, c: PageCase) {
  await blockExternalNetwork(page);
  await page.goto(c.route);
  await page.waitForFunction(() => !!(window as any).__hyphaStore, null, { timeout: 30000 });
  await stubLoggedIn(page);
  await expect(page.getByText(c.title, { exact: true })).toBeVisible({ timeout: 20000 });
  await expect(promptBox(page).locator('pre')).toContainText(c.firstSentence, { timeout: 20000 });
}

for (const c of CASES) {
  test(`${c.name}: token box unticked by default, prompt copies without a token`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(String(e)));
    await open(page, c);

    await expect(checkbox(page)).toBeVisible();
    await expect(checkbox(page)).toBeEnabled();
    await expect(checkbox(page)).not.toBeChecked();
    // Give any eager mint a chance to fire before asserting it did not.
    await page.waitForTimeout(1500);
    expect(await tokenCalls(page)).toEqual([]);

    const text = await promptText(page);
    // One sentence and nothing else: no token, and no line about the token.
    expect(text).toBe(c.firstSentence);
    expect(text).not.toContain(OLD_NO_TOKEN_LINE);
    expect(text).not.toContain(STUB_TOKEN);

    await expect(copyButton(page)).toBeEnabled();
    await copyButton(page).click();
    await expect(promptBox(page).getByRole('button', { name: 'Copied!' })).toBeVisible();
    const clip = await page.evaluate(() => navigator.clipboard.readText());
    expect(clip).toBe(text);

    await promptBox(page).screenshot({ path: path.join(SHOTS, `${SHOT_PREFIX}-${c.name}-unticked.png`) });
    expect(errors).toEqual([]);
  });

  test(`${c.name}: ticking mints a ${c.permission} token into the prompt, unticking drops it`, async ({ page }) => {
    await open(page, c);

    await checkbox(page).check();
    await expect(promptBox(page).locator('pre')).toContainText(`HYPHA_TOKEN=${STUB_TOKEN}`, { timeout: 10000 });
    const calls = await tokenCalls(page);
    expect(calls.length).toBe(1);
    expect(calls[0].permission).toBe(c.permission);

    const text = await promptText(page);
    expect(text.startsWith(`${c.firstSentence}\n\nHYPHA_TOKEN=${STUB_TOKEN} (`)).toBe(true);
    expect(text).not.toContain(OLD_NO_TOKEN_LINE);

    await copyButton(page).click();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(text);
    await promptBox(page).screenshot({ path: path.join(SHOTS, `${SHOT_PREFIX}-${c.name}-ticked.png`) });

    await checkbox(page).uncheck();
    await expect(promptBox(page).locator('pre')).not.toContainText(STUB_TOKEN);
    expect(await promptText(page)).toBe(c.firstSentence);

    // Unticking must DROP the minted token, not just hide it. The only outside
    // evidence of that is what ticking again does: a page that kept the token
    // reuses it (still 1 call); a page that dropped it mints a fresh one.
    await checkbox(page).check();
    await expect(promptBox(page).locator('pre')).toContainText(`HYPHA_TOKEN=${STUB_TOKEN}`, { timeout: 10000 });
    expect((await tokenCalls(page)).length).toBe(2);
  });
}
