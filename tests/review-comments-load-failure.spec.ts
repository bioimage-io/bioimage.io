import { test, expect, Page } from '@playwright/test';
import { BASE_URL } from './baseUrl';

/**
 * A comment thread whose load FAILS must not present itself as an empty thread.
 *
 * NOTHING HERE IS LIVE. The page is cut off from every origin but the dev server, every
 * WebSocket is replaced by one that never opens, and `window.__hyphaStore` (a dev-only seam in
 * src/store/hyphaStore.ts) is handed an invented artifact manager. The component tree is the
 * real one and only the data is fake. No real artifact is read or written, and no inference runs.
 *
 * WHAT THE DEFECT WAS. `loadComments` set the thread only inside `if (response.ok)` and had no
 * else, and its catch logged "No comments file found" for every error alike. So a 5xx, a 403, an
 * expired link or a dropped connection all ended with `comments` left at its initial `[]`, and
 * the thread rendered as EMPTY with a working composer. Because `saveComments` uploads the whole
 * array as one file, the next comment posted was written OVER the thread that had failed to
 * load, and every comment other reviewers had left was gone. Nothing on screen said so.
 *
 * WHY ABSENCE AND FAILURE ARE THE SAME CODE PATH, which is what made this subtle. The artifact
 * manager does not mint a URL that 404s for a file it does not hold: `get_file` THROWS. Measured
 * against the live service, an absent file raises a message ending in
 *   FileNotFoundError: File '<path>' does not exist in the artifact.
 * so a first-ever comment and a broken connection both arrive in the same catch. The fix tells
 * them apart on that message and treats anything it does not recognise as a failure, because
 * guessing "absent" is the direction that loses other people's work.
 *
 * THE CONTROLS ARE WHAT MAKE THE RED CASES MEAN ANYTHING. Cases 3 and 4 drive a genuine absence
 * and a healthy load, and both must keep working on fixed code. Without them, a thread that
 * simply never rendered would satisfy cases 1 and 2 and the spec would pass while the feature
 * was dead.
 *
 * Run against a dev server:
 *   BROWSER=none pnpm start
 *   npx playwright test tests/review-comments-load-failure.spec.ts
 */

test.use({
  baseURL: BASE_URL,
  viewport: { width: 1280, height: 900 },
  serviceWorkers: 'block',
  launchOptions: { args: ['--disable-gpu', '--no-sandbox'] },
});

// Every id below is invented for this spec.
const REVIEWER = {
  id: 'stub-reviewer-load-failure',
  name: 'Stub Reviewer',
  email: 'stub-reviewer-load-failure@example.org',
  roles: [] as string[],
};

const TOY_ID = 'bioimage-io/stub-toy-comments-load-failure';

/** Where the stubbed artifact manager says comments.json lives. Same origin as the dev server,
 *  so the offline guard below lets the fetch through to our own route. */
const COMMENTS_URL = '/stub-comments-load/comments.json';
const UPLOAD_URL = '/stub-comments-load/upload-target';

/** The message the live artifact manager raises for a file the artifact does not hold. The fix
 *  keys on this, so the spec uses the real wording rather than an invented one. */
const ABSENT_MESSAGE =
  "RemoteError:Traceback (most recent call last):\n" +
  "botocore.exceptions.ClientError: An error occurred (404) when calling the HeadObject " +
  "operation: Not Found\n" +
  "FileNotFoundError: File 'comments.json' does not exist in the artifact.";

/** A failure that is NOT an absence: the shape a dropped connection or an RPC timeout takes. */
const FAILURE_MESSAGE = 'RemoteError: connection closed while reading comments.json';

const EXISTING_COMMENT = {
  id: 'stub-existing-comment',
  content: 'An earlier reviewer left this, and it must never be silently overwritten.',
  userId: 'someone-else',
  userName: 'Someone Else',
  createdAt: new Date('2026-01-01T00:00:00Z').toISOString(),
  parentId: null as string | null,
};

/**
 * Cut the page off from every origin except the dev server, and make every WebSocket one that
 * never opens, so the stubbed auto-login below never reaches the real server.
 */
async function goOffline(page: Page) {
  await page.addInitScript(() => {
    class NeverOpens {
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

/** A saved login, so the Edit page does not redirect away before the review tab mounts. The
 *  token is a throwaway string and the WebSocket above guarantees it is never sent anywhere. */
async function withSavedLogin(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem('token', 'stub-token-never-sent');
    localStorage.setItem(
      'tokenExpiry',
      new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString(),
    );
  });
}

type Mode =
  | { kind: 'ok'; comments: unknown[] }
  | { kind: 'notOk'; status: number }
  | { kind: 'absent' }
  | { kind: 'failure' };

/**
 * Serve comments.json according to `mode`, and hand the store an artifact manager.
 *
 * `__stubLoad.putFileCalls` records every upload attempt, which is how a test asserts that
 * NOTHING was written rather than inferring it from the screen.
 */
async function connectStore(page: Page, mode: Mode) {
  if (mode.kind === 'ok') {
    await page.route(`**${COMMENTS_URL}`, async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ comments: mode.comments, lastUpdated: new Date().toISOString() }),
      });
    });
  } else if (mode.kind === 'notOk') {
    await page.route(`**${COMMENTS_URL}`, async (route) => {
      await route.fulfill({ status: mode.status, contentType: 'text/plain', body: 'nope' });
    });
  }
  // 'absent' and 'failure' never reach the URL: get_file throws before the fetch.

  await page.evaluate(
    ({ reviewer, commentsUrl, uploadUrl, kind, absentMessage, failureMessage }) => {
      const w = window as unknown as Record<string, any>;
      w.__stubLoad = { getFileCalls: [], putFileCalls: [] };
      const artifactManager = {
        get_file: async (args: any) => {
          w.__stubLoad.getFileCalls.push(args);
          if (kind === 'absent') throw new Error(absentMessage);
          if (kind === 'failure') throw new Error(failureMessage);
          return commentsUrl;
        },
        put_file: async (args: any) => {
          w.__stubLoad.putFileCalls.push(args);
          return uploadUrl;
        },
        read: async (args: any) => {
          if (args.artifact_id === 'bioimage-io/bioimage.io') {
            return { config: { permissions: { [reviewer.email]: 'rw+' } } };
          }
          return {
            id: args.artifact_id,
            manifest: { status: 'in-review' },
            staging: [],
            versions: [],
          };
        },
        list: async () => ({ items: [] }),
        list_files: async () => [{ name: 'notes.txt', type: 'file', size: 5 }],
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
    {
      reviewer: REVIEWER,
      commentsUrl: COMMENTS_URL,
      uploadUrl: UPLOAD_URL,
      kind: mode.kind,
      absentMessage: ABSENT_MESSAGE,
      failureMessage: FAILURE_MESSAGE,
    },
  );
}

async function waitForStoreSeam(page: Page) {
  await page.waitForFunction(() => !!(window as any).__hyphaStore, null, { timeout: 30000 });
}

const reviewUrl = () => `/#/edit/${encodeURIComponent(TOY_ID)}/stage?tab=review`;

const commentBox = (page: Page) => page.getByPlaceholder('Write a comment...');
const loadingLine = (page: Page) => page.getByText('Loading comments...');
const failureNotice = (page: Page) => page.getByText('Comments could not be loaded');
const emptyNotice = (page: Page) => page.getByText('No comments yet');

/**
 * Land on the review tab with the store ALREADY in `mode`, and wait for loading to finish.
 *
 * The app is booted on the home route, the store seeded, and only then the review tab entered,
 * which is how a reviewer who is already signed in and browsing arrives. The other way round, a
 * page opened by its link, is covered by review-comments-cold-load.spec.ts.
 *
 * The hash is moved in-page rather than with a second `goto`, because a real navigation would
 * reload the document and throw the seeded store away.
 */
async function openThread(page: Page, mode: Mode) {
  await goOffline(page);
  await withSavedLogin(page);
  await page.goto('/#/');
  await waitForStoreSeam(page);
  await connectStore(page, mode);

  await page.evaluate((url) => {
    window.location.hash = url.replace(/^\/#/, '');
  }, reviewUrl());

  // The thread is in hand, one way or the other, once the loading line is gone.
  await expect(loadingLine(page)).toBeHidden({ timeout: 30000 });
}

const putCount = (page: Page) =>
  page.evaluate(() => ((window as any).__stubLoad?.putFileCalls ?? []).length);
const getCount = (page: Page) =>
  page.evaluate(() => ((window as any).__stubLoad?.getFileCalls ?? []).length);

// ---------------------------------------------------------------------------

test('1. a non-ok response shows that the thread could not be loaded, and offers no composer', async ({
  page,
}) => {
  await openThread(page, { kind: 'notOk', status: 500 });

  // The load really ran. Without this the case could pass on a page that never tried.
  expect(await getCount(page)).toBeGreaterThan(0);

  await expect(failureNotice(page)).toBeVisible();
  // The precise defect: it must NOT claim the thread is empty.
  await expect(emptyNotice(page)).toBeHidden();
  // What actually carries "nothing can be posted over an unloaded thread": there is no way to
  // post at all. Both the box and the button are gone, so the assertion is about the absence
  // of a route to saveComments and not about a count that no one tried to increment.
  await expect(commentBox(page)).toBeHidden();
  await expect(page.getByRole('button', { name: 'Post', exact: true })).toBeHidden();
  // Weak by itself and kept only as a backstop: nothing in this case attempts a post, so a
  // zero here would also hold on unfixed code. It is not evidence on its own.
  expect(await putCount(page)).toBe(0);
});

test('2. a thrown error that is not an absence is reported the same way, and still writes nothing', async ({
  page,
}) => {
  await openThread(page, { kind: 'failure' });

  expect(await getCount(page)).toBeGreaterThan(0);
  await expect(failureNotice(page)).toBeVisible();
  await expect(emptyNotice(page)).toBeHidden();
  await expect(commentBox(page)).toBeHidden();
  await expect(page.getByRole('button', { name: 'Post', exact: true })).toBeHidden();
  // Backstop only, for the same reason as case 1: no post is attempted here.
  expect(await putCount(page)).toBe(0);
});

test('3. CONTROL a genuinely absent comments.json still shows an empty thread and accepts a first comment', async ({
  page,
}) => {
  await openThread(page, { kind: 'absent' });

  expect(await getCount(page)).toBeGreaterThan(0);
  // An absence is NOT a failure: this is the clause-4 case, and the composer must be there.
  await expect(failureNotice(page)).toBeHidden();
  await expect(emptyNotice(page)).toBeVisible();
  await expect(commentBox(page)).toBeVisible();

  await commentBox(page).fill('The first comment on a fresh model.');
  await page.getByRole('button', { name: 'Post', exact: true }).click();
  await expect.poll(() => putCount(page), { timeout: 30000 }).toBeGreaterThan(0);
});

test('4. CONTROL a healthy load shows the existing thread and its composer', async ({ page }) => {
  await openThread(page, { kind: 'ok', comments: [EXISTING_COMMENT] });

  await expect(failureNotice(page)).toBeHidden();
  await expect(page.getByText(EXISTING_COMMENT.content)).toBeVisible();
  await expect(commentBox(page)).toBeVisible();
  expect(await putCount(page)).toBe(0);
});

// A reconnect replaces the artifact manager, which loads the thread again.

test('5. a reload that fails keeps the thread on screen, and a half-written reply in it', async ({ page }) => {
  await openThread(page, { kind: 'ok', comments: [EXISTING_COMMENT] });
  await page.getByRole('button', { name: 'Reply' }).first().click();
  const reply = page.getByPlaceholder('Write a reply...');
  await reply.fill('Half of a rep');

  await connectStore(page, { kind: 'failure' });
  // The second load really ran, and failed.
  await expect.poll(() => getCount(page)).toBeGreaterThan(0);
  await page.waitForTimeout(500);

  await expect(page.getByText(EXISTING_COMMENT.content)).toBeVisible();
  await expect(reply).toHaveValue('Half of a rep');
  await expect(failureNotice(page)).toBeHidden();
});

test('6. a first load that failed is made good by the next connection', async ({ page }) => {
  await openThread(page, { kind: 'failure' });
  await expect(failureNotice(page)).toBeVisible();

  await connectStore(page, { kind: 'ok', comments: [EXISTING_COMMENT] });

  await expect(page.getByText(EXISTING_COMMENT.content)).toBeVisible();
  await expect(failureNotice(page)).toBeHidden();
  await expect(commentBox(page)).toBeVisible();
});

test('7. a comments.json that is not a list of comments is a failure, not an empty thread', async ({ page }) => {
  await openThread(page, { kind: 'ok', comments: null as unknown as unknown[] });

  await expect(failureNotice(page)).toBeVisible();
  await expect(emptyNotice(page)).toBeHidden();
  await expect(commentBox(page)).toBeHidden();
});

// Loads that overlap. Every read of comments.json below waits until the test answers it, so that the
// answers can arrive in any order.

const OTHER_ID = `${TOY_ID}-other`;

interface Held {
  /** What was uploaded, as the texts of the comments in each upload. */
  uploads: string[][];
  /** Lets the uploads through, when they are held as well. */
  releaseUploads: () => void;
}

const go = (page: Page, id: string) =>
  page.evaluate((hash) => { window.location.hash = hash; }, `/edit/${encodeURIComponent(id)}/stage?tab=review`);

/** A new connection. It loads the thread again. */
async function connectHeldStore(page: Page) {
  await page.evaluate(() => {
    const w = window as any;
    w.__held = w.__held ?? [];
    const { artifactManager } = w.__hyphaStore.getState();
    w.__hyphaStore.setState({
      artifactManager: {
        ...artifactManager,
        get_file: (args: any) => new Promise((resolve, reject) => {
          if (args.file_path === 'comments.json') w.__held.push({ resolve, reject });
        }),
      },
    });
  });
}

const heldReads = (page: Page) => page.evaluate(() => (window as any).__held.length);

/** The number of reads held once this many are exceeded and no more are coming. */
async function readsAfter(page: Page, before: number) {
  await expect.poll(() => heldReads(page), { timeout: 15000 }).toBeGreaterThan(before);
  await page.waitForTimeout(500);
  return heldReads(page);
}

async function openHeldThread(page: Page, holdUploads = false, uploadStatus = 200): Promise<{ held: Held; first: number }> {
  let releaseUploads = () => {};
  const gate = holdUploads ? new Promise<void>((resolve) => { releaseUploads = resolve; }) : Promise.resolve();
  const held: Held = { uploads: [], releaseUploads: () => releaseUploads() };
  await goOffline(page);
  await withSavedLogin(page);
  await page.route((url) => url.pathname === UPLOAD_URL, async (route) => {
    held.uploads.push(JSON.parse(route.request().postData() ?? '{}').comments.map((c: any) => c.content));
    await gate;
    await route.fulfill({ status: uploadStatus, body: '' });
  });
  await page.goto('/#/');
  await waitForStoreSeam(page);
  // Before the thread is opened, so nothing reads through this one.
  await connectStore(page, { kind: 'absent' });
  await connectHeldStore(page);
  // The thread each read is answered with is in its address.
  await page.route((url) => url.pathname === COMMENTS_URL, (route) => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({ comments: JSON.parse(new URL(route.request().url()).searchParams.get('thread') ?? '[]') }),
  }));
  await go(page, TOY_ID);
  return { held, first: await readsAfter(page, 0) };
}

/** Answer the held reads from one number up to another. */
async function answer(page: Page, from: number, to: number, how: 'absent' | 'failure' | unknown[]) {
  const thread = Array.isArray(how) ? `${COMMENTS_URL}?thread=${encodeURIComponent(JSON.stringify(how))}` : null;
  await page.evaluate(
    ({ range, url, message }) => (window as any).__held.slice(...range).forEach((read: any) =>
      (url ? read.resolve(url) : read.reject(new Error(message)))),
    { range: [from, to], url: thread, message: how === 'absent' ? ABSENT_MESSAGE : FAILURE_MESSAGE },
  );
  await page.waitForTimeout(700);
}

async function post(page: Page, held: Held, text: string) {
  const before = held.uploads.length;
  await commentBox(page).fill(text);
  await page.getByRole('button', { name: 'Post', exact: true }).click();
  await expect.poll(() => held.uploads.length).toBe(before + 1);
}

test('8. a first load that fails late does not cover the thread a newer one has loaded', async ({ page }) => {
  const { first } = await openHeldThread(page);
  await connectHeldStore(page);
  const second = await readsAfter(page, first);

  await answer(page, 0, first, 'failure');
  await answer(page, first, second, [EXISTING_COMMENT]);

  await expect(page.getByText(EXISTING_COMMENT.content)).toBeVisible();
  await expect(failureNotice(page)).toBeHidden();
  await expect(commentBox(page)).toBeVisible();
});

for (const [name, thread] of [['9. on an empty thread', []], ['10. on an existing one', [EXISTING_COMMENT]]] as const) {
  test(`${name}, a comment posted during a reload is still there for the next one`, async ({ page }) => {
    const { held, first } = await openHeldThread(page);
    const answered = thread.length ? [...thread] : 'absent';
    await answer(page, 0, first, answered);
    await expect(thread.length ? page.getByText(EXISTING_COMMENT.content) : emptyNotice(page)).toBeVisible();
    await connectHeldStore(page);
    const second = await readsAfter(page, first);

    await post(page, held, 'FIRST');
    await expect(commentBox(page)).toHaveValue('');
    // This one looked before the upload.
    await answer(page, first, second, answered);
    await expect(page.getByText('FIRST', { exact: true })).toBeVisible();
    await post(page, held, 'SECOND');

    expect(held.uploads[1]).toEqual([...thread.map((c) => c.content), 'FIRST', 'SECOND']);
  });
}

for (const [name, late] of [['11. a late failure', 'failure'], ['12. a late thread', [EXISTING_COMMENT]]] as const) {
  test(`${name} of the model before does not touch the thread of the one on the page`, async ({ page }) => {
    const { held, first } = await openHeldThread(page);
    await go(page, OTHER_ID);
    const second = await readsAfter(page, first);
    await answer(page, first, second, 'absent');

    await answer(page, 0, first, late === 'failure' ? late : [...late]);

    await expect(failureNotice(page)).toBeHidden();
    await expect(emptyNotice(page)).toBeVisible();
    await post(page, held, 'ABOUT THE OTHER MODEL');
    expect(held.uploads[0]).toEqual(['ABOUT THE OTHER MODEL']);
  });
}

for (const [name, saveFirst] of [['13. before', true], ['14. after', false]] as const) {
  test(`${name} the thread of the next model has loaded, a save for the one before leaves it alone`, async ({ page }) => {
    const { held, first } = await openHeldThread(page, true);
    await answer(page, 0, first, 'absent');
    await post(page, held, 'ABOUT THE FIRST MODEL');
    await go(page, OTHER_ID);
    const second = await readsAfter(page, first);

    if (saveFirst) {
      held.releaseUploads();
      await page.waitForTimeout(700);
    }
    await answer(page, first, second, [EXISTING_COMMENT]);
    if (!saveFirst) {
      held.releaseUploads();
      await page.waitForTimeout(700);
    }

    await expect(loadingLine(page)).toBeHidden();
    await expect(page.getByText(EXISTING_COMMENT.content)).toBeVisible();
    await expect(page.getByText('ABOUT THE FIRST MODEL')).toBeHidden();
  });
}

for (const [name, otherLoaded] of [['15. before', false], ['16. after', true]] as const) {
  test(`${name} the next model has loaded, somebody goes back, and the save ends the waiting`, async ({ page }) => {
    const { held, first } = await openHeldThread(page, true);
    await answer(page, 0, first, 'absent');
    await post(page, held, 'SAVED SLOWLY');
    await go(page, OTHER_ID);
    const second = await readsAfter(page, first);
    if (otherLoaded) await answer(page, first, second, [EXISTING_COMMENT]);
    await go(page, TOY_ID);
    const third = await readsAfter(page, second);

    held.releaseUploads();

    await expect(page.getByText('SAVED SLOWLY', { exact: true })).toBeVisible({ timeout: 10000 });
    await expect(loadingLine(page)).toBeHidden();
    await expect(page.getByText(EXISTING_COMMENT.content)).toBeHidden();
    // This load looked before the save.
    await answer(page, second, third, 'absent');
    await expect(page.getByText('SAVED SLOWLY', { exact: true })).toBeVisible();
    await post(page, held, 'NEXT');
    expect(held.uploads[1]).toEqual(['SAVED SLOWLY', 'NEXT']);
  });
}

for (const [name, status] of [['17. a save that worked', 200], ['18. a save that failed', 500]] as const) {
  test(`${name} leaves the comment box of the next model alone`, async ({ page }) => {
    const { held, first } = await openHeldThread(page, true, status);
    await answer(page, 0, first, 'absent');
    await post(page, held, 'ABOUT THE FIRST MODEL');
    await go(page, OTHER_ID);
    const second = await readsAfter(page, first);
    await answer(page, first, second, 'absent');
    // The first save is still out, and this model has its own box to write in.
    await expect(commentBox(page)).toHaveValue('');
    await commentBox(page).fill('Half of a comm');

    held.releaseUploads();
    await page.waitForTimeout(700);

    await expect(commentBox(page)).toHaveValue('Half of a comm');
    await expect(page.getByTestId('comments-save-error')).toBeHidden();

    // Back at the first model: its text is where the message says, or in the thread.
    await go(page, TOY_ID);
    const third = await readsAfter(page, second);
    if (status === 200) {
      await answer(page, second, third, [{ ...EXISTING_COMMENT, content: 'ABOUT THE FIRST MODEL' }]);
      await expect(commentBox(page)).toHaveValue('');
    } else {
      await answer(page, second, third, 'absent');
      await expect(page.getByTestId('comments-save-error')).toContainText('The text is still in the box.');
      await expect(commentBox(page)).toHaveValue('ABOUT THE FIRST MODEL');
    }
  });
}

for (const kind of ['19. a reply', '20. an edit'] as const) {
  test(`${kind} whose save fails is still there after a look at another model`, async ({ page }) => {
    const mine = { ...EXISTING_COMMENT, content: 'AS POSTED', userId: REVIEWER.id };
    const { held, first } = await openHeldThread(page, true, 500);
    await answer(page, 0, first, [mine]);
    const field = kind === '19. a reply'
      ? page.getByPlaceholder('Write a reply...')
      : page.locator('textarea:not([placeholder])');
    await page.getByText('AS POSTED').hover();
    await page.getByRole('button', { name: kind === '19. a reply' ? 'Reply' : 'Edit', exact: true }).first().click();
    await field.fill('Written with care');
    await page.getByRole('button', { name: kind === '19. a reply' ? 'Reply' : 'Save', exact: true }).last().click();
    await expect.poll(() => held.uploads.length).toBe(1);

    await go(page, OTHER_ID);
    const second = await readsAfter(page, first);
    await answer(page, first, second, 'absent');
    held.releaseUploads();
    await page.waitForTimeout(700);
    await expect(page.getByTestId('comments-save-error')).toBeHidden();

    await go(page, TOY_ID);
    const third = await readsAfter(page, second);
    await answer(page, second, third, [mine]);
    await expect(page.getByTestId('comments-save-error')).toContainText('The text is still in the box.');
    await expect(field).toHaveValue('Written with care');
  });
}

test('21. what is typed on while an edit is being saved stays in the editor', async ({ page }) => {
  const mine = { ...EXISTING_COMMENT, content: 'AS POSTED', userId: REVIEWER.id };
  const { held, first } = await openHeldThread(page, true);
  await answer(page, 0, first, [mine]);
  const field = page.locator('textarea:not([placeholder])');
  await page.getByText('AS POSTED').hover();
  await page.getByRole('button', { name: 'Edit', exact: true }).first().click();
  await field.fill('SAVED');
  await page.getByRole('button', { name: 'Save', exact: true }).last().click();
  await expect.poll(() => held.uploads.length).toBe(1);
  await field.fill('SAVED AND MORE');
  held.releaseUploads();
  await page.waitForTimeout(700);
  await expect(field).toHaveValue('SAVED AND MORE');

  // Saved with nothing typed since, the editor closes.
  await page.getByRole('button', { name: 'Save', exact: true }).last().click();
  await expect(field).toBeHidden({ timeout: 10000 });
  expect(held.uploads[1]).toEqual(['SAVED AND MORE']);
});

// The comments are gone while somebody looks at the files, and are shown anew after it. Colleagues write
// meanwhile, and a post replaces the whole file.
const openTab = (page: Page, id: string, tab: string) => page.evaluate(
  (hash) => { window.location.hash = hash; }, `/edit/${encodeURIComponent(id)}/stage?tab=${tab}`);

/** To the files of a model and back to the comments of the first. Says how many reads there are then. */
async function lookAtFiles(page: Page, of: string, before: number) {
  await openTab(page, of, '@notes.txt');
  await expect(commentBox(page)).toBeHidden();
  await page.waitForTimeout(500);
  await openTab(page, TOY_ID, 'review');
  return readsAfter(page, before);
}

for (const [name, of] of [['22. of the model', TOY_ID], ['23. of another one', OTHER_ID]] as const) {
  test(`${name}, a look at the files: the next post keeps what a colleague wrote meanwhile`, async ({ page }) => {
    const colleague = { ...EXISTING_COMMENT, id: 'stub-colleague', content: 'WRITTEN MEANWHILE' };
    const { held, first } = await openHeldThread(page);
    await answer(page, 0, first, [EXISTING_COMMENT]);
    await commentBox(page).fill('MINE');
    const second = await lookAtFiles(page, of, first);
    // Nothing can be posted over a thread that has not been read again.
    await expect(loadingLine(page)).toBeVisible();
    await expect(commentBox(page)).toBeHidden();
    await answer(page, first, second, [EXISTING_COMMENT, colleague]);
    await expect(commentBox(page), 'what was half written is still there').toHaveValue('MINE');
    await post(page, held, 'MINE');
    expect(held.uploads[0]).toEqual([EXISTING_COMMENT.content, colleague.content, 'MINE']);
  });
}

test('24. after a look at the files the thread cannot be read, and nothing can be posted over it', async ({ page }) => {
  const { first } = await openHeldThread(page);
  await answer(page, 0, first, [EXISTING_COMMENT]);
  const second = await lookAtFiles(page, TOY_ID, first);
  await answer(page, first, second, 'failure');
  await expect(failureNotice(page)).toBeVisible();
  await expect(commentBox(page)).toBeHidden();
});

test('25. a save that ends after a look at the files is kept by the next post', async ({ page }) => {
  const { held, first } = await openHeldThread(page, true);
  await answer(page, 0, first, 'absent');
  await post(page, held, 'SAVED SLOWLY');
  const second = await lookAtFiles(page, TOY_ID, first);
  held.releaseUploads();
  await page.waitForTimeout(700);
  // This load looked before the save.
  await answer(page, first, second, 'absent');
  await expect(page.getByText('SAVED SLOWLY', { exact: true })).toBeVisible();
  await post(page, held, 'NEXT');
  expect(held.uploads[1]).toEqual(['SAVED SLOWLY', 'NEXT']);
});
