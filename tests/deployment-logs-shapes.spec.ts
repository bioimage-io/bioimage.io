import { test, expect, Page } from '@playwright/test';
import { BASE_URL } from './baseUrl';

/**
 * What the Monitor and Manage dialog does with the shapes `get_app_status`
 * actually sends through `deployments.<name>.logs`.
 *
 * Three of them are not a live replica's streams, and before this each one
 * rendered as a replica that happened to log nothing:
 *
 *   - a dead replica, reported at the DEFAULT `n_previous_replica: 0` since
 *     worker 0.16.120, carrying `death_cause` (possibly null) and
 *     `logs_omitted`
 *   - a retrieval failure, where the whole map is `{"error": "..."}` and the
 *     value is a string
 *   - a non-replica entry such as a deliberate-stop COUNT, which current
 *     workers lift out before the payload is built
 *
 * and `timezone` is only present when the worker has one, so the old fallback
 * labelled a crashed replica's lines UTC when they are in the replica's own
 * zone.
 *
 * Nothing here talks to a real worker. `window.__hyphaStore` (a dev-only seam,
 * compiled out of production) is handed a fake logged-in server, so the real
 * component tree renders against controlled data.
 */

const VIEWPORT = { width: 1280, height: 900 };
test.use({
  baseURL: BASE_URL,
  viewport: VIEWPORT,
  serviceWorkers: 'block',
  launchOptions: { args: ['--disable-gpu', '--no-sandbox'] },
});

test.beforeAll(() => {
  console.log(`viewport: ${VIEWPORT.width}x${VIEWPORT.height}`);
});

const PAGE = '/#/bioengine/worker-admin';
const WORKSPACE = 'stub-workspace';
const SERVICE_ID = `${WORKSPACE}/stub-bioengine-worker:bioengine-worker`;
/** Must match FEATURED_SERVICE_NAME in BioEngineWorkerList, which is what makes
 *  the admin page select this worker by itself. */
const FEATURED_SERVICE_NAME = 'BioImage.IO BioEngine Worker';
const APP_ID = 'stub-app';

/** Values no part of the app could produce, so finding them proves they came
 *  from the stubbed payload. */
const LIVE_LINE = 'LIVE-REPLICA-STDOUT-LINE';
const LIVE_ERR_LINE = 'LIVE-REPLICA-STDERR-LINE';
const KILLED_LINE = 'KILLED-REPLICA-STDOUT-LINE';
const DEAD_MESSAGE = 'killed by the OOM killer';
const RETRIEVAL_ERROR = 'Error retrieving logs: stubbed failure';
const LIVE_ZONE = 'Europe/Stockholm';

const appStatus = () => ({
  [APP_ID]: {
    status: 'RUNNING',
    artifact_id: 'stub-workspace/stub-artifact',
    start_time: 1,
    service_ids: {},
    deployments: {
      LiveOne: {
        status: 'HEALTHY',
        replica_states: { RUNNING: 1 },
        logs: {
          'replica-live': {
            stdout: [LIVE_LINE],
            stderr: [LIVE_ERR_LINE],
            creation_timestamp: 1,
            timezone: LIVE_ZONE,
          },
        },
      },
      Crashed: {
        status: 'UNHEALTHY',
        deliberately_stopped_replicas: 2,
        logs: {
          'replica-oom': {
            stdout: [],
            stderr: [],
            death_cause: { reason: 'OUT_OF_MEMORY', message: DEAD_MESSAGE },
            logs_omitted: true,
          },
        },
      },
      // What the worker really emits when the cause lookup fails at the
      // default previous-replica setting: it returns EARLY, so no dead replica
      // is listed at all and only live ones remain.
      CausesUnavailable: {
        status: 'UNHEALTHY',
        death_causes_unavailable: true,
        logs: {
          'replica-live-3': { stdout: ['still running'], stderr: [], timezone: 'Europe/Stockholm' },
        },
      },
      // A dead replica whose cause the lookup did not find: `causes.get(...)`
      // returned nothing, so the entry carries `death_cause: null` alongside
      // `logs_omitted`. That pairing comes from the DEFAULT path, which is the
      // only one that sets `logs_omitted`.
      CauseNull: {
        status: 'UNHEALTHY',
        logs: {
          'replica-nocause': { stdout: [], stderr: [], death_cause: null, logs_omitted: true },
        },
      },
      // What a previous-replica query returns for a replica that was scaled
      // down or redeployed: listed like any other dead one, with its logs, and
      // the reason RAY_KILL. The default query summarises these as a count
      // instead, which is the Crashed deployment above.
      StoppedOnPurpose: {
        status: 'HEALTHY',
        logs: {
          'replica-killed': {
            stdout: [KILLED_LINE],
            stderr: [],
            timezone: 'Europe/Stockholm',
            death_cause: { reason: 'RAY_KILL', message: 'actor killed by ray' },
          },
        },
      },
      LogsFailed: {
        status: 'HEALTHY',
        logs: { error: RETRIEVAL_ERROR },
      },
      WithCount: {
        status: 'HEALTHY',
        logs: {
          'replica-live-2': { stdout: ['second'], stderr: [], timezone: 'UTC' },
          // What an older worker, or a direct proxy read, leaves in the map.
          _deliberately_stopped_replicas: 1,
        },
      },
    },
  },
});

async function blockExternalNetwork(page: Page) {
  const origin = new URL(BASE_URL).origin;
  await page.route('**/*', async route => {
    const url = route.request().url();
    if (url.startsWith(origin) || url.startsWith('data:') || url.startsWith('blob:')) {
      await route.fallback();
      return;
    }
    await route.abort();
  });
}

/**
 * One replica's card, by the id in its header.
 *
 * `getByText(...)` alone resolves to the header span, whose parent chain is
 * what the assertions need, so this walks up to the card element itself.
 */
const card = (page: Page, replicaId: string) =>
  page
    .locator('div[class*="rounded-lg"][class*="bg-white"]')
    .filter({ has: page.getByText(`Replica: ${replicaId}`, { exact: true }) })
    .first();

async function stubLoggedIn(page: Page) {
  await page.evaluate(
    ({ serviceId, workspace, featuredName, status }) => {
      const worker = {
        get_status: async () => ({
          bioengine_version: '0.16.121',
          is_ready: true,
          workspace,
          geo_location: null,
          ray_cluster: {},
          bioengine_apps: { service_id: null },
        }),
        get_app_status: async () => status,
      };
      const server = {
        config: { user: { id: 'stub-id', email: 'stub@example.org' }, workspace },
        generateToken: async () => 'stub-token',
        listServices: async () => [
          { id: serviceId, name: featuredName, description: 'a stubbed worker' },
        ],
        getService: async (id: string) => {
          if (id === 'public/artifact-manager') {
            return { read: async () => ({}), list: async () => ({ items: [] }) };
          }
          if (id === serviceId) return worker;
          throw new Error(`stub server has no service ${id}`);
        },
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
    { serviceId: SERVICE_ID, workspace: WORKSPACE, featuredName: FEATURED_SERVICE_NAME, status: appStatus() }
  );
}

/** Open the app's Monitor and Manage dialog. */
async function openDialog(page: Page) {
  const errors: string[] = [];
  page.on('pageerror', e => errors.push(String(e)));
  await blockExternalNetwork(page);
  await page.goto(PAGE);
  await page.waitForFunction(() => !!(window as any).__hyphaStore, null, { timeout: 30000 });
  await stubLoggedIn(page);

  // The admin page lists workers; the apps live one level in, behind the
  // worker's dashboard. It selects the featured worker by itself.
  const dashboard = page.getByRole('button', { name: 'View Dashboard' }).first();
  await expect(dashboard).toBeVisible({ timeout: 30000 });
  await dashboard.click();

  const open = page.getByRole('button', { name: 'Monitor & Manage' }).first();
  await expect(open).toBeVisible({ timeout: 30000 });
  await open.click();
  // The dialog refetches on open, so wait for content it can only have from
  // the stubbed payload rather than for the dialog frame.
  await expect(page.getByText('replica-live', { exact: false }).first()).toBeVisible({ timeout: 20000 });
  return errors;
}

test('a dead replica shows its cause and is not rendered as a quiet live one', async ({ page }) => {
  const errors = await openDialog(page);

  // Clause 1: the cause is on screen, and the entry is marked.
  await expect(page.getByText('OUT_OF_MEMORY')).toBeVisible();
  await expect(page.getByText(DEAD_MESSAGE, { exact: false })).toBeVisible();
  await expect(page.getByText('Dead replica').first()).toBeVisible();

  // Clause 2a: logs_omitted is said, not shown as two empty panes. Scoped,
  // because two deployments in this fixture carry the flag.
  await expect(card(page, 'replica-oom').getByText(/Logs for this replica exist but were not fetched/)).toBeVisible();

  // Clause 2b: a null cause reads as lost, not as absent.
  await expect(page.getByText('This replica died. The cause is no longer available.')).toBeVisible();

  // Clause 2a again, the half that is the point of this row: the dead card has
  // NO log panes at all. Asserting only that the message exists would pass with
  // the two empty panes still sitting beside it.
  const deadCard = card(page, 'replica-oom');
  await expect(deadCard).toBeVisible();
  await expect(deadCard.locator('pre')).toHaveCount(0);

  // Clause 7: both sibling keys are read. The flag's text has to warn about a
  // MISSING row, because at the default previous-replica setting a failed
  // cause lookup makes the worker leave every dead replica out, so "shown
  // without a cause" describes nothing on screen.
  await expect(page.getByText(/2 replicas were stopped deliberately/)).toBeVisible();
  await expect(page.getByText(/Replicas that died may be\s+missing from the list below/)).toBeVisible();

  expect(errors, `page errors: ${errors.join(' | ')}`).toHaveLength(0);
});

test('a deliberately stopped replica is not dressed as a failure', async ({ page }) => {
  await openDialog(page);

  // Ask for previous replicas and the worker lists a scale-down or redeploy
  // individually, with reason RAY_KILL, instead of summarising it as a count.
  // It is a routine event, so it must not wear the same mark as a crash.
  const killedCard = card(page, 'replica-killed');
  await expect(killedCard).toBeVisible();
  await expect(killedCard.getByText('Stopped on purpose')).toBeVisible();
  await expect(killedCard.getByText('Dead replica')).toHaveCount(0);
  await expect(killedCard.getByText('Scaled down or redeployed, not a failure.')).toBeVisible();
  // Its logs are real and still shown, unlike a summarised one.
  await expect(page.getByText(KILLED_LINE)).toBeVisible();
});

test('a live replica renders as it always did, before and after this change', async ({ page }) => {
  // Clause 3. Everything asserted here is true of the OLD code too, so this is
  // a control rather than a detector: run it on either tree and it passes. It
  // exists to catch the fix changing a live replica, which no other test here
  // would notice.
  await openDialog(page);

  const liveCard = card(page, 'replica-live');
  await expect(liveCard).toBeVisible();
  // What a control has to assert as well as presence: that the marks a DEAD
  // card carries are ABSENT here. Putting the badge on every card is otherwise
  // invisible to this suite, and a live replica indistinguishable from a dead
  // one is the defect this row was filed for, in reverse. Both marks are
  // absent from the old code too, so this stays a control.
  await expect(liveCard.getByText(/Dead replica|Stopped on purpose/)).toHaveCount(0);
  await expect(page.getByText(LIVE_LINE)).toBeVisible();
  // A non-empty stderr, because an empty one makes a mutation of that pane
  // invisible: the reviewer replaced its contents and every test still passed.
  await expect(page.getByText(LIVE_ERR_LINE)).toBeVisible();
  await expect(liveCard.locator('pre')).toHaveCount(2);
});

test('a retrieval error is shown as an error, not as a replica called error', async ({ page }) => {
  await openDialog(page);

  // Clause 5: the message the worker sent survives...
  await expect(page.getByText(RETRIEVAL_ERROR)).toBeVisible();
  await expect(page.getByText('Logs could not be retrieved')).toBeVisible();
  // ...and no card is headed with the error key as if it were a replica id.
  await expect(page.getByText('Replica: error')).toHaveCount(0);
});

test('a non-replica entry is named rather than rendered as a replica', async ({ page }) => {
  await openDialog(page);

  // Clause 5 again, for the other non-record shape. The live replica beside it
  // still renders, so this is not "drop the whole deployment".
  await expect(page.getByText('Replica: _deliberately_stopped_replicas')).toHaveCount(0);
  await expect(page.getByText(/not replica logs and .* not shown/)).toBeVisible();
  await expect(page.getByText('Replica: replica-live-2')).toBeVisible();
});

test('timezone is shown when the worker sends one and never guessed when it does not', async ({ page }) => {
  await openDialog(page);

  // Clause 6, both arms. The live replica carries a zone...
  await expect(card(page, 'replica-live').getByText(LIVE_ZONE)).toBeVisible();

  // ...and the dead one carries none, so its card must not claim UTC. Scoped to
  // that card: a different deployment in this same fixture really is on UTC, so
  // a page-wide search for "UTC" would find it and pass for the wrong reason.
  const deadCard = card(page, 'replica-oom');
  await expect(deadCard).toBeVisible();
  await expect(deadCard.getByText('UTC')).toHaveCount(0);
});
