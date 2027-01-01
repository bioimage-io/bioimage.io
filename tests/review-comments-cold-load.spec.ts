import { test, expect, Page } from '@playwright/test';
import { BASE_URL } from './baseUrl';

/**
 * The review page's comment thread, opened by direct URL rather than through the
 * review queue's button.
 *
 * NOTHING HERE IS LIVE. The page is cut off from every origin but the dev server,
 * every WebSocket is replaced by one that never opens, and `window.__hyphaStore`
 * (a dev-only seam in src/store/hyphaStore.ts) is handed an invented artifact
 * manager. The component tree is the real one; only the data is fake. No real
 * artifact in the bioimage-io collection is read or written, and no inference runs.
 *
 * WHAT THE DEFECT WAS. Comments' load effect listed only `artifactId`. The store
 * connects asynchronously, so on a direct load or a reload the effect ran once with
 * `artifactManager` still null, returned at its guard WITHOUT clearing `isLoading`,
 * and never ran again, because nothing it depended on ever changed. The thread sat
 * at "Loading comments..." for ever. Reaching the same page through the queue's
 * Review button worked only because the store was already connected by the time
 * Comments mounted, which is precisely why the bug survived: the route people
 * demonstrate it on is the one that hides it.
 *
 * WHY THE ORDER IS PINNED RATHER THAN HOPED FOR. The condition is a race, and on a
 * fast local dev server the store can win it, which would let the broken code pass.
 * So this spec stages the race explicitly: it lands on the review URL with the
 * connection unable to complete (an auto-login in flight, which is the real
 * signed-in cold-load state and is what stops the Edit page redirecting away),
 * asserts the thread is still loading, and only THEN lets the artifact manager
 * arrive. With `artifactManager` in the dependency list the effect re-runs and the
 * box appears. Without it nothing re-triggers, and the spinner stays.
 *
 * Test 2 is the control that makes test 1 mean something: it drives the WARM route,
 * which must work on broken and fixed code alike. If test 1 ever goes red because
 * the page is simply broken rather than because of the cold path, test 2 goes red
 * with it and says so.
 *
 * Run against a dev server:
 *   BROWSER=none pnpm start
 *   npx playwright test tests/review-comments-cold-load.spec.ts
 */

test.use({
  baseURL: BASE_URL,
  viewport: { width: 1280, height: 900 },
  serviceWorkers: 'block',
  launchOptions: { args: ['--disable-gpu', '--no-sandbox'] },
});

// Every id below is invented for this spec.
const REVIEWER = {
  id: 'stub-reviewer-0228',
  name: 'Stub Reviewer',
  email: 'stub-reviewer-0228@example.org',
  roles: [] as string[],
};

const TOY_ID = 'bioimage-io/stub-toy-comments-0228';

/** Where the stubbed artifact manager says comments.json lives. Same origin as the
 *  dev server, so the offline guard below lets the fetch through to our own route. */
const COMMENTS_URL = '/stub-0228/comments.json';
const UPLOAD_URL = '/stub-0228/upload-target';

/**
 * Cut the page off from every origin except the dev server, and make every
 * WebSocket a socket that never opens.
 *
 * The HTTP half is the same guard the other stubbed specs use. The WebSocket half
 * matters more here: hypha-rpc connects over one, page.route() does not intercept
 * WebSockets, and this spec deliberately starts an auto-login it never wants to
 * complete. Without this the login would reach the real server. With it the attempt
 * stays pending locally, which is exactly the state being tested, and nothing
 * leaves the machine.
 */
async function goOffline(page: Page) {
  await page.addInitScript(() => {
    class NeverOpens {
      // Mirrors enough of the interface that a caller can construct one, register
      // handlers and close it. It simply never fires any of them.
      public readyState = 0;
      public onopen: unknown = null;
      public onclose: unknown = null;
      public onerror: unknown = null;
      public onmessage: unknown = null;
      constructor(public url?: string) {}
      send() {}
      close() {}
      addEventListener() {}
      removeEventListener() {}
      dispatchEvent() {
        return false;
      }
    }
    (window as unknown as Record<string, unknown>).WebSocket = NeverOpens;
  });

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

/**
 * A saved login, so the app starts an auto-login on first paint.
 *
 * This is load-bearing rather than decoration. The Edit page redirects to the home
 * route when it mounts with nobody signed in and no connection attempt running, so
 * without a saved token this spec would never reach the review tab at all. The token
 * is a throwaway string: the WebSocket above guarantees it is never sent anywhere.
 */
async function withSavedLogin(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('token', 'stub-token-0228-never-sent');
    localStorage.setItem(
      'tokenExpiry',
      new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString(),
    );
  });
}

/**
 * Serve the stubbed comments.json, and record every request for it.
 *
 * `delayMs` holds the response back. A real fetch of the thread is not instant, and the gap
 * between "the manager arrived" and "the thread is in hand" is exactly where case 10 lives, so
 * it has to be a real gap rather than a zero-width one.
 */
async function serveComments(page: Page, comments: unknown[] = [], delayMs = 0) {
  await page.route(`**${COMMENTS_URL}`, async (route) => {
    if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ comments, lastUpdated: new Date().toISOString() }),
    });
  });
}

/**
 * Hand the store a working artifact manager, which is what "the connection finally
 * completed" looks like from the page's point of view.
 *
 * `__stub0228.getFileCalls` records every comments.json lookup, so a test can assert
 * the LOAD PATH actually ran rather than inferring it from the box being on screen.
 */
async function connectStore(page: Page, opts: { failSave?: boolean } = {}) {
  await page.evaluate(
    ({ reviewer, commentsUrl, uploadUrl, failSave }) => {
      const w = window as unknown as Record<string, any>;
      w.__stub0228 = { getFileCalls: [], putFileCalls: [] };
      const artifactManager = {
        get_file: async (args: any) => {
          w.__stub0228.getFileCalls.push(args);
          return commentsUrl;
        },
        put_file: async (args: any) => {
          w.__stub0228.putFileCalls.push(args);
          if (failSave) throw new Error('stubbed: the upload could not be reached');
          return uploadUrl;
        },
        read: async (args: any) => {
          if (args.artifact_id === 'bioimage-io/bioimage.io') {
            return { config: { permissions: { [reviewer.email]: 'rw+' } } };
          }
          return { id: args.artifact_id, manifest: { status: 'in-review' }, staging: [], versions: [] };
        },
        list: async () => ({ items: [] }),
        list_files: async () => [],
      };
      const server = {
        config: { user: reviewer, workspace: 'stub-workspace' },
        getService: async () => {
          throw new Error('stubbed: no services');
        },
        get_service: async () => {
          throw new Error('stubbed: no services');
        },
        getWorkspaceInfo: async () => ({ owners: [] }),
        listServices: async () => [],
      };
      w.__hyphaStore.setState({
        user: reviewer,
        server,
        artifactManager,
        isConnected: true,
        isConnecting: false,
        isLoggedIn: true,
        isAuthenticated: true,
        connectionStatus: 'connected',
      });
    },
    { reviewer: REVIEWER, commentsUrl: COMMENTS_URL, uploadUrl: UPLOAD_URL, failSave: !!opts.failSave },
  );
}

async function waitForStoreSeam(page: Page) {
  await page.waitForFunction(() => !!(window as any).__hyphaStore, null, { timeout: 30000 });
}

const reviewUrl = () => `/#/edit/${encodeURIComponent(TOY_ID)}/stage?tab=review`;

const commentBox = (page: Page) => page.getByPlaceholder('Write a comment...');
const loadingLine = (page: Page) => page.getByText('Loading comments...');

// ---------------------------------------------------------------------------

test('1. opened by direct URL on a cold store, the comment box still arrives', async ({ page }) => {
  await goOffline(page);
  await withSavedLogin(page);
  await serveComments(page);

  // A genuine direct load of the review page, in this test's own fresh context.
  await page.goto(reviewUrl());
  await waitForStoreSeam(page);

  // PRECONDITION, not the assertion. Comments has mounted while the store is still
  // connecting, which is the state the bug needs. If this line ever fails, the test
  // below proves nothing, so it is asserted rather than assumed.
  await expect(loadingLine(page)).toBeVisible({ timeout: 20000 });
  expect(await page.evaluate(() => !!(window as any).__hyphaStore.getState().artifactManager))
    .toBe(false);

  // The connection completes, which on a real page is a websocket finishing its
  // handshake some seconds after first paint.
  await connectStore(page);

  // THE CLAUSE: the box is reachable within 15 s of the manager arriving.
  await expect(commentBox(page)).toBeVisible({ timeout: 15000 });
  await expect(loadingLine(page)).toHaveCount(0);

  // And it got there by actually loading the thread, not by some other path
  // happening to clear the spinner.
  const calls = await page.evaluate(() => (window as any).__stub0228.getFileCalls);
  expect(calls.length).toBeGreaterThan(0);
  expect(calls[0].file_path).toBe('comments.json');
  expect(calls[0].artifact_id).toBe(TOY_ID);
});

test('2. CONTROL the warm route works too, so test 1 is about the cold path', async ({ page }) => {
  // Reaching the page with the store already connected is how the review queue's
  // button does it, and it worked before this fix and after it. If this goes red,
  // the page itself is broken and test 1's verdict says nothing about the race.
  await goOffline(page);
  await withSavedLogin(page);
  await serveComments(page);

  await page.goto('/');
  await waitForStoreSeam(page);
  await connectStore(page);

  await page.evaluate((url) => {
    window.location.hash = url.replace(/^\/#/, '');
  }, reviewUrl());

  await expect(commentBox(page)).toBeVisible({ timeout: 20000 });
});

test('3. a comment that fails to save says so, and keeps the text', async ({ page }) => {
  await goOffline(page);
  await withSavedLogin(page);
  await serveComments(page);

  await page.goto('/');
  await waitForStoreSeam(page);
  await connectStore(page, { failSave: true });
  await page.evaluate((url) => {
    window.location.hash = url.replace(/^\/#/, '');
  }, reviewUrl());

  const box = commentBox(page);
  await expect(box).toBeVisible({ timeout: 20000 });
  await box.fill('A comment whose upload is going to fail.');
  await page.getByRole('button', { name: 'Post' }).click();

  // Shown to the reader, where it used to be console.error only.
  await expect(page.getByTestId('comments-save-error')).toBeVisible({ timeout: 15000 });

  // And the promise that message makes is kept: the text is still there to retry
  // with, and the button is usable again rather than stuck mid-submit.
  await expect(box).toHaveValue('A comment whose upload is going to fail.');
  await expect(page.getByRole('button', { name: 'Post' })).toBeEnabled();
});

test('4. CONTROL a save that works clears the box and shows no error', async ({ page }) => {
  // Without this, test 3 would also pass against a page that simply never clears
  // the box and always shows an error.
  await goOffline(page);
  await withSavedLogin(page);
  await serveComments(page);
  await page.route(`**${UPLOAD_URL}`, (route) => route.fulfill({ status: 200, body: '' }));

  await page.goto('/');
  await waitForStoreSeam(page);
  await connectStore(page);
  await page.evaluate((url) => {
    window.location.hash = url.replace(/^\/#/, '');
  }, reviewUrl());

  const box = commentBox(page);
  await expect(box).toBeVisible({ timeout: 20000 });
  await box.fill('A comment whose upload succeeds.');
  await page.getByRole('button', { name: 'Post' }).click();

  await expect(box).toHaveValue('', { timeout: 15000 });
  await expect(page.getByTestId('comments-save-error')).toHaveCount(0);
});

// ---------------------------------------------------------------------------
// Tests 3 and 4 only cover put_file THROWING. The cases below are the ones a
// real object store produces, where nothing throws at all.
// ---------------------------------------------------------------------------

/** One comment by the signed-in reviewer, which is what makes Reply and Edit reachable. */
const SEEDED = {
  id: 'seeded-comment-0228',
  content: 'The seeded comment this thread starts from.',
  userId: REVIEWER.id,
  userName: REVIEWER.name,
  createdAt: '2026-01-01T00:00:00.000Z',
};

/** The open edit box of a comment. The thread renders above the new-comment form, so the
 *  editor's textarea is the first on the page; every caller asserts its starting value. */
const editorBox = (page: Page) => page.locator('textarea').first();

/**
 * Comment bodies as POSTED, which is `.prose` because that is what ReactMarkdown renders into.
 *
 * Scoped deliberately. A plain getByText() also matches the text sitting in a textarea: the
 * first version of tests 5 and 6 asserted a failed comment was absent from the page and went
 * red against the comment box these same tests had just asserted still holds the text. The
 * product was right and the oracle was wrong, so it now looks only where a POSTED comment
 * appears.
 */
const postedBodies = (page: Page, text: string) =>
  page.locator('.prose').filter({ hasText: text });

/** Land on the review page warm, with the thread already holding SEEDED. */
async function openWarmThread(page: Page, opts: { failSave?: boolean } = {}) {
  await goOffline(page);
  await withSavedLogin(page);
  await serveComments(page, [SEEDED]);

  await page.goto('/');
  await waitForStoreSeam(page);
  await connectStore(page, opts);
  await page.evaluate((url) => {
    window.location.hash = url.replace(/^\/#/, '');
  }, reviewUrl());

  await expect(commentBox(page)).toBeVisible({ timeout: 20000 });
  await expect(postedBodies(page, SEEDED.content).first()).toBeVisible();
}

test('5. an upload the store REJECTS is not reported as saved', async ({ page }) => {
  // The realistic failure, and the one tests 3 and 4 cannot see: an expired or forbidden
  // presigned URL, or an S3 5xx. fetch does not throw on those, so put_file succeeds, the
  // PUT "completes", and only its status says otherwise.
  await goOffline(page);
  await withSavedLogin(page);
  await serveComments(page);
  await page.route(`**${UPLOAD_URL}`, (route) =>
    route.fulfill({ status: 500, body: 'stubbed: the object store refused the upload' }),
  );

  await page.goto('/');
  await waitForStoreSeam(page);
  await connectStore(page);
  await page.evaluate((url) => {
    window.location.hash = url.replace(/^\/#/, '');
  }, reviewUrl());

  const box = commentBox(page);
  await expect(box).toBeVisible({ timeout: 20000 });
  await box.fill('A comment the object store is going to refuse.');
  await page.getByRole('button', { name: 'Post' }).click();

  // PRECONDITION: the upload really was attempted, so a green result below cannot come
  // from the page never having tried.
  await expect
    .poll(async () => (await page.evaluate(() => (window as any).__stub0228.putFileCalls)).length, {
      timeout: 15000,
    })
    .toBeGreaterThan(0);

  await expect(page.getByTestId('comments-save-error')).toBeVisible({ timeout: 15000 });
  await expect(box).toHaveValue('A comment the object store is going to refuse.');

  // And it is NOT shown in the thread as though it had posted, which is what made this
  // worse than the silent failure: the reader saw their comment, and a reload dropped it.
  await expect(postedBodies(page, 'A comment the object store is going to refuse.'))
    .toHaveCount(0);
});

test('6. a REPLY that fails to save keeps its text and does not appear posted', async ({ page }) => {
  await openWarmThread(page, { failSave: true });

  await page.getByRole('button', { name: 'Reply' }).click();
  const replyBox = page.getByPlaceholder('Write a reply...');
  await expect(replyBox).toBeVisible({ timeout: 10000 });
  await replyBox.fill('A reply whose upload is going to fail.');
  await page.getByRole('button', { name: 'Reply', exact: true }).last().click();

  await expect(page.getByTestId('comments-save-error')).toBeVisible({ timeout: 15000 });

  // The banner promises the text is still in the box. It used to be cleared regardless,
  // because the verdict never reached this handler.
  await expect(replyBox).toHaveValue('A reply whose upload is going to fail.');

  // And the reply is not rendered into the thread. It used to be, because the save path
  // assigned `replies` on the very object the thread renders from.
  await expect(postedBodies(page, 'A reply whose upload is going to fail.')).toHaveCount(0);
});

test('7. CONTROL a reply that saves clears its box and does appear', async ({ page }) => {
  // Without this, test 6 would also pass against a page where replying is simply broken.
  await page.route(`**${UPLOAD_URL}`, (route) => route.fulfill({ status: 200, body: '' }));
  await openWarmThread(page);

  await page.getByRole('button', { name: 'Reply' }).click();
  const replyBox = page.getByPlaceholder('Write a reply...');
  await expect(replyBox).toBeVisible({ timeout: 10000 });
  await replyBox.fill('A reply whose upload succeeds.');
  await page.getByRole('button', { name: 'Reply', exact: true }).last().click();

  await expect(postedBodies(page, 'A reply whose upload succeeds.').first())
    .toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId('comments-save-error')).toHaveCount(0);
});

test('8. an EDIT that fails to save does not show the new text as saved', async ({ page }) => {
  // Raised as INFERRED by the reviewer of round 1, measured here rather than assumed.
  await openWarmThread(page, { failSave: true });

  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  // The thread renders above the new-comment form, so the editor's textarea is the first
  // one on the page. Its starting value is asserted rather than assumed, so a locator that
  // drifted onto the wrong box fails here instead of passing for the wrong reason.
  const editor = editorBox(page);
  await expect(editor).toHaveValue(SEEDED.content, { timeout: 10000 });
  await editor.fill('An edit whose upload is going to fail.');
  await page.getByRole('button', { name: 'Save', exact: true }).click();

  await expect(page.getByTestId('comments-save-error')).toBeVisible({ timeout: 15000 });

  // The editor stays open holding the new text, so the edit can be retried. It used to
  // close on a failure, dropping the attempt with an error beside the old text.
  await expect(editor).toHaveValue('An edit whose upload is going to fail.');

  // And the stored comment is untouched. This needs the editor CLOSED to see, because the
  // component renders either the editor or the body and never both, so there is no state of
  // the page where an open editor and the posted body are both on screen. Cancel resets the
  // box from the comment in state, which is exactly the object the old code mutated: if the
  // edit had been written into it, Cancel would restore the NEW text here.
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(postedBodies(page, SEEDED.content).first()).toBeVisible({ timeout: 10000 });
  await expect(postedBodies(page, 'An edit whose upload is going to fail.')).toHaveCount(0);
});

test('9. CONTROL an edit that saves closes the editor and shows the new text', async ({ page }) => {
  await page.route(`**${UPLOAD_URL}`, (route) => route.fulfill({ status: 200, body: '' }));
  await openWarmThread(page);

  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = editorBox(page);
  await expect(editor).toHaveValue(SEEDED.content, { timeout: 10000 });
  await editor.fill('An edit whose upload succeeds.');
  await page.getByRole('button', { name: 'Save', exact: true }).click();

  await expect(postedBodies(page, 'An edit whose upload succeeds.').first())
    .toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId('comments-save-error')).toHaveCount(0);
});

// ---------------------------------------------------------------------------
// The 15 s "not connected" message is this branch's own addition, and recovering from it
// had its own failure. Nothing above exercises that path at all.
// ---------------------------------------------------------------------------

test('10. recovering from the not-connected message does not show an empty thread', async ({ page }) => {
  // 15 s for the message, plus the delayed thread, plus the page itself.
  test.setTimeout(120000);

  await goOffline(page);
  await withSavedLogin(page);
  // Held back deliberately: the window being tested is one get_file plus one fetch wide, and
  // with an instant response it closes faster than any assertion can look into it.
  await serveComments(page, [SEEDED], 4000);

  await page.goto(reviewUrl());
  await waitForStoreSeam(page);

  // PRECONDITION: the reader really did reach the not-connected message, because that is the
  // only state this case is about. Asserted, not assumed.
  await expect(page.getByTestId('comments-load-error')).toBeVisible({ timeout: 40000 });

  // The connection completes afterwards, which is a slow connect, or the reader signing in
  // once they have read the message.
  await connectStore(page);

  // THE DEFECT: the thread must not be presented as loaded while it is still being fetched.
  // The 15 s timer had already cleared the loading state to show its message, so the resumed
  // load left it cleared, and the page rendered an empty thread with a working Post button.
  // A comment posted in that window was written over a thread read as empty, destroying other
  // people's review comments with nothing shown to say so.
  //
  // Expressed as an ORDERING rather than a timing: whenever the box can be used, the thread
  // that was already there must be on screen beside it.
  await expect(loadingLine(page)).toBeVisible({ timeout: 15000 });
  await expect(commentBox(page)).toHaveCount(0);

  // And once it does arrive, both are true together.
  await expect(postedBodies(page, SEEDED.content).first()).toBeVisible({ timeout: 30000 });
  await expect(commentBox(page)).toBeVisible();
  await expect(page.getByTestId('comments-load-error')).toHaveCount(0);
});

// ---------------------------------------------------------------------------
// A reconnect replaces the artifact manager object, which re-runs the load effect. That must
// not disturb a thread already on screen: every comment keeps its reply and edit drafts in its
// own local state, so unmounting the thread throws away half-written text.
// ---------------------------------------------------------------------------

/** What a reconnect does to this component: a NEW artifact manager object, same behaviour. */
async function reconnect(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as Record<string, any>;
    const prev = w.__hyphaStore.getState().artifactManager;
    // A fresh object with the same methods. Identity is what the effect depends on, so this is
    // the smallest faithful reproduction of attemptReconnect refreshing the manager.
    w.__hyphaStore.setState({ artifactManager: { ...prev } });
  });
}

test('11. a reconnect does not wipe a half-written reply', async ({ page }) => {
  test.setTimeout(120000);
  await page.route(`**${UPLOAD_URL}`, (route) => route.fulfill({ status: 200, body: '' }));
  await openWarmThread(page);

  await page.getByRole('button', { name: 'Reply' }).click();
  const replyBox = page.getByPlaceholder('Write a reply...');
  await expect(replyBox).toBeVisible({ timeout: 10000 });
  await replyBox.fill('half-written reply draft');

  await reconnect(page);
  await page.waitForTimeout(3000);

  // The thread must still be the thread, not a loading line that replaced it.
  await expect(loadingLine(page)).toHaveCount(0);
  await expect(postedBodies(page, SEEDED.content).first()).toBeVisible();

  // And the draft is still there. This is the text the save-failure message promises is kept,
  // on the dropped-connection path most likely to need it.
  await expect(replyBox, 'the reply draft was destroyed by a reconnect')
    .toHaveValue('half-written reply draft');
});

test('12. a reconnect does not wipe a half-written edit', async ({ page }) => {
  test.setTimeout(120000);
  await page.route(`**${UPLOAD_URL}`, (route) => route.fulfill({ status: 200, body: '' }));
  await openWarmThread(page);

  await page.getByRole('button', { name: 'Edit', exact: true }).click();
  const editor = editorBox(page);
  await expect(editor).toHaveValue(SEEDED.content, { timeout: 10000 });
  await editor.fill('half-written edit draft');

  await reconnect(page);
  await page.waitForTimeout(3000);

  await expect(loadingLine(page)).toHaveCount(0);
  await expect(editor, 'the edit draft was destroyed by a reconnect')
    .toHaveValue('half-written edit draft');
});

test('13. a connection that is away for long does not wipe the thread or a half-written reply', async ({ page }) => {
  test.setTimeout(120000);
  await openWarmThread(page);
  await page.getByRole('button', { name: 'Reply' }).click();
  const replyBox = page.getByPlaceholder('Write a reply...');
  await replyBox.fill('half-written reply draft');

  await page.evaluate(() => { (window as any).__hyphaStore.setState({ artifactManager: null }); });
  // Longer than the page waits before it calls a thread that never came unreachable.
  await page.waitForTimeout(17000);
  await expect(page.getByText('Comments could not be loaded', { exact: false })).toHaveCount(0);
  await expect(postedBodies(page, SEEDED.content).first()).toBeVisible();
  await expect(replyBox).toHaveValue('half-written reply draft');
});
