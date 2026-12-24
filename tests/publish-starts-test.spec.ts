import { test, expect, Page } from '@playwright/test';
import { BASE_URL } from './baseUrl';

/**
 * Publishing a model starts a test run of the published version, from both places a reviewer can
 * publish: the review list and the edit page.
 *
 * NOTHING HERE IS LIVE. The page is cut off from every origin but the dev server, no WebSocket ever
 * opens, and `window.__hyphaStore` (a dev-only seam in src/store/hyphaStore.ts) is handed an
 * invented artifact manager and an invented model-runner. Nothing is published and no test runs.
 *
 *   BROWSER=none pnpm start
 *   npx playwright test tests/publish-starts-test.spec.ts
 */

test.use({
  baseURL: BASE_URL,
  viewport: { width: 1280, height: 900 },
  serviceWorkers: 'block',
  launchOptions: { args: ['--disable-gpu', '--no-sandbox'] },
});

const STARTED = 'Published. A test run has been started, and the model will show up in the grid as soon as it has finished.';
const NOT_STARTED = 'Published. The model will show up in the grid once it has been tested.';

type RunnerMode = 'works' | 'refuses' | 'silent' | 'absent' | 'first site silent' | 'second site silent';

interface Setup {
  type?: string;
  /** The environment the test during review ran in. Without one the model has no report at all. */
  reviewed?: 'custom' | 'standard';
}

async function open(page: Page, route: string, runner: RunnerMode, { type = 'model', reviewed }: Setup = {}) {
  await page.addInitScript(() => {
    class NeverOpens {
      public readyState = 0;
      send() {}
      close() {}
      addEventListener() {}
      removeEventListener() {}
      dispatchEvent() { return false; }
    }
    (window as any).WebSocket = NeverOpens;
    localStorage.setItem('token', 'stub-token-never-sent');
    localStorage.setItem('tokenExpiry', new Date(Date.now() + 3 * 3600 * 1000).toISOString());
  });
  const origin = new URL(BASE_URL).origin;
  await page.route('**/*', async (request) => {
    const url = request.request().url();
    if (url.startsWith(origin) || url.startsWith('data:') || url.startsWith('blob:')) await request.fallback();
    else await request.abort();
  });
  await page.route((url) => url.pathname.endsWith('/test-report-stub-model/files/staged/test_report.json'), (request) =>
    request.fulfill(reviewed
      ? { status: 200, headers: { 'access-control-allow-origin': '*' }, body: JSON.stringify({ status: 'passed', test_environment: reviewed }) }
      : { status: 404, headers: { 'access-control-allow-origin': '*' }, body: 'no such file' }));

  await page.goto('/#/about');
  await page.waitForFunction(() => !!(window as any).__hyphaStore, null, { timeout: 60000 });
  await page.evaluate(({ mode, artifactType, hasReport }) => {
    const w = window as any;
    const reviewer = { id: 'stub-reviewer', name: 'Stub Reviewer', email: 'stub-reviewer@example.org', roles: [] };
    const manifest = { name: 'Stub model', description: 'Invented', type: artifactType, id: 'stub-model', id_emoji: 'x', status: 'in-review', tags: [], authors: [{ name: 'Nobody' }] };
    const artifact = {
      id: 'bioimage-io/stub-model', alias: 'stub-model', type: artifactType, manifest, created_by: 'somebody',
      created_at: 1, last_modified: 1, versions: [], staging: [{ _intent: 'new_version' }], file_count: 1,
      config: { permissions: {} },
    };
    const collection = { id: 'bioimage-io/bioimage.io', manifest: { name: 'collection' }, config: { permissions: { [reviewer.email]: '*', [reviewer.id]: '*' } } };
    w.__calls = [];
    const record = (name: string, answer: (args: any) => any) => async (args: any) => {
      w.__calls.push({ name, args });
      return answer(args);
    };
    const artifactManager = {
      read: async (args: any) => (args.artifact_id === collection.id ? collection : artifact),
      list: async (args: any) => (args.stage ? { items: [artifact], total: 1 } : { items: [], total: 0 }),
      list_files: async () => [{ name: 'rdf.yaml', size: 20, type: 'file', last_modified: 1 }],
      get_file: async () => `data:text/yaml,${encodeURIComponent('name: Stub model\ntype: model\nid: stub-model\n')}`,
      edit: record('edit', (args) => {
        if (/test-report-/.test(args.artifact_id) && !hasReport) throw new Error('FileNotFoundError: no such artifact');
        return artifact;
      }),
      commit: record('commit', () => ({ ...artifact, staging: null, versions: [{ version: 'v0' }] })),
    };
    const runner = {
      get_load: async () => 0,
      test: record('test', () => {
        if (mode === 'refuses') throw new Error('the runner is full');
        return mode === 'silent' ? new Promise(() => {}) : 'stub-run-id';
      }),
    };
    const getService = async (id: string) => {
      if (mode === 'absent' || !/model-runner/.test(id)) throw new Error('stubbed: no such service');
      const site = /-kth-/.test(id) ? 'first' : 'second';
      if (mode === `${site} site silent`) return new Promise(() => {});
      return { ...runner, test: (args: any) => runner.test({ ...args, site }) };
    };
    w.__hyphaStore.setState({
      user: reviewer, artifactManager, isConnected: true, isConnecting: false, isLoggedIn: true, isAuthenticated: true,
      connectionStatus: 'connected', isReviewer: true,
      server: { config: { user: reviewer, workspace: 'stub' }, getService, get_service: getService, getWorkspaceInfo: async () => ({ owners: [] }), listServices: async () => [] },
    });
  }, { mode: runner, artifactType: type, hasReport: !!reviewed });
  await page.evaluate((hash) => { window.location.hash = hash; }, route);
}

const calls = (page: Page, name: string) =>
  page.evaluate((wanted) => (window as any).__calls.filter((call: any) => call.name === wanted), name);

async function acceptInTheList(page: Page) {
  const row = page.getByText('Stub model', { exact: true }).first();
  await expect(row).toBeVisible({ timeout: 30000 });
  await page.locator('button[id^="headlessui-menu-button"]').last().click();
  await page.getByRole('menuitem', { name: 'Publish model' }).click();
  await expect.poll(async () => (await calls(page, 'commit')).length).toBe(1);
}

async function publishOnTheEditPage(page: Page) {
  await page.getByRole('button', { name: 'Publish Artifact' }).click({ timeout: 30000 });
  await page.getByRole('button', { name: 'Confirm & Publish' }).click();
  await expect.poll(async () => (await calls(page, 'commit')).length).toBe(1);
}

const REVIEW_LIST = '#/review?show=pending';
const EDIT_PAGE = `#/edit/${encodeURIComponent('bioimage-io/stub-model')}/stage?tab=review`;

for (const [place, route, publish] of [
  ['the review list', REVIEW_LIST, acceptInTheList],
  ['the edit page', EDIT_PAGE, publishOnTheEditPage],
] as const) {
  for (const reviewed of [undefined, 'standard', 'custom'] as const) {
    // Without a report there is nothing for Accept to turn into a published one. That model needs
    // the test most.
    const about = reviewed ? `tested in its ${reviewed} environment during review` : 'that was never tested';
    test(`publishing a model ${about} from ${place} submits one test the same way`, async ({ page }) => {
      await open(page, route, 'works', { reviewed });
      await publish(page);

      await expect(page.getByText(STARTED)).toBeVisible();
      const tests = await calls(page, 'test');
      expect(tests).toHaveLength(1);
      expect(tests[0].args.custom_environment).toBe(reviewed && reviewed === 'custom');
      // Only the first site can build an environment.
      if (reviewed === 'custom') expect(tests[0].args.site).toBe('first');
    });
  }

  test(`publishing from ${place} tests the published version after publishing, and says so`, async ({ page }) => {
    await open(page, route, 'works');
    await publish(page);

    await expect(page.getByText(STARTED)).toBeVisible();
    const tests = await calls(page, 'test');
    expect(tests).toHaveLength(1);
    expect(tests[0].args).toMatchObject({ model_id: 'stub-model', stage: false, cache: 'skip' });
    // Published first, tested after: the other way round the runner would find no version.
    const order = await page.evaluate(() => (window as any).__calls.map((call: any) => call.name));
    expect(order.indexOf('test')).toBeGreaterThan(order.indexOf('commit'));
    // Long enough to read two sentences.
    await page.waitForTimeout(4000);
    await expect(page.getByText(STARTED)).toBeVisible();
  });

  test(`publishing from ${place} stands when the runner refuses, and claims no test run`, async ({ page }) => {
    await open(page, route, 'refuses');
    await publish(page);

    await expect(page.getByText(NOT_STARTED)).toBeVisible();
    await expect(page.getByText(/Failed to accept|Error publishing/)).toHaveCount(0);
  });

  test(`publishing an application from ${place} starts no test`, async ({ page }) => {
    await open(page, route, 'works', { type: 'application' });
    await publish(page);
    await page.waitForTimeout(1500);

    expect(await calls(page, 'test')).toHaveLength(0);
    await expect(page.getByText(/^Published\. /)).toHaveCount(0);
  });
}

test('a runner that never answers does not hold up the page', async ({ page }) => {
  await open(page, REVIEW_LIST, 'silent');
  await acceptInTheList(page);

  // The list is loaded again at once, long before the submit is given up on.
  await expect(page.getByText('Publishing...')).toHaveCount(0, { timeout: 5000 });
  await expect(page.getByText(NOT_STARTED)).toBeVisible({ timeout: 25000 });
});

test('with no runner to be found, publishing still says something true', async ({ page }) => {
  await open(page, REVIEW_LIST, 'absent');
  await acceptInTheList(page);

  await expect(page.getByText(NOT_STARTED)).toBeVisible();
});

for (const silent of ['first', 'second'] as const) {
  test(`the ${silent} site not answering does not keep the other from testing`, async ({ page }) => {
    await open(page, REVIEW_LIST, `${silent} site silent`);
    await acceptInTheList(page);

    await expect(page.getByText(STARTED)).toBeVisible();
    expect(await calls(page, 'test')).toHaveLength(1);
  });
}

test('a custom environment is not tested in the standard one because its site is out', async ({ page }) => {
  await open(page, REVIEW_LIST, 'first site silent', { reviewed: 'custom' });
  await acceptInTheList(page);

  await expect(page.getByText(NOT_STARTED)).toBeVisible({ timeout: 25000 });
  expect(await calls(page, 'test')).toHaveLength(0);
});
