/**
 * Who sees a model's saved but unpublished changes on the site.
 *
 * The rule under test: a signed-in editor of the model sees the saved,
 * unpublished changes and is told plainly that they are unpublished. An anonymous visitor sees the
 * published model and is told nothing.
 *
 * WHY THE FIXTURE IS READABLE BY EVERYBODY. The anonymous arm needs a model a browser without a
 * credential can read. An artifact in a user's own workspace answers 403 to one, unless it is
 * created with `'*': 'r'`. So it lives in the workspace of the signed-in account, in no
 * collection, and the site lists it nowhere. It is deleted in teardown, including after a failure.
 *
 * WHAT MAKES THE ANONYMOUS ARM MEAN SOMETHING. "No marker on the page" is also true of a page that
 * failed to load, so each anonymous assertion is paired with a positive one: the PUBLISHED name
 * must be on screen. Without that pairing the arm would pass if the model were unreadable, which
 * is the failure mode it is least able to notice.
 *
 * THE ARM THAT IS NOT HERE, said rather than faked: a SIGNED-IN NON-EDITOR. The credentials this
 * suite can reach are curators of the collection, and a curator is an editor of every
 * model in it, so a browser signed in with either one has `canEdit` true by role and cannot stand
 * in for a stranger. The decision for that viewer is covered exhaustively by the unit tests of
 * utils/unpublishedChanges, which assert that a viewer with `canEdit` false is told nothing in
 * every state, including on the staged URL. What is NOT measured here is the page computing
 * `canEdit` false for a signed-in stranger, which is pre-existing logic this change does not touch.
 *
 * LIVE SIDE EFFECTS: creates one model in the account's own workspace and deletes it in
 * teardown. Nothing is published and nothing public is modified.
 *
 * Run against a dev server; a production build compiles the store seam out:
 *   BROWSER=none PORT=3041 ./node_modules/.bin/react-scripts start
 *   HYPHA_TOKEN=<token> E2E_BASE_URL=http://localhost:3041 \
 *     npx playwright test tests/unpublished-changes-visibility.spec.ts
 */
import { test, expect, Page, Browser } from '@playwright/test';
import { BASE_URL } from './baseUrl';
import { HYPHA_URL } from './hyphaUrl';

const SERVER_URL = HYPHA_URL;
const TOKEN = process.env.HYPHA_TOKEN || '';
const DESKTOP = { width: 1440, height: 900 };

const PUBLISHED_NAME = 'published name a visitor must see';
const STAGED_NAME = 'STAGED NAME NO VISITOR MAY SEE';

const NOTICE = '[data-testid="unpublished-changes-notice"]';

/** Set the route without a reload: the app is a HashRouter and a goto would drop the store. */
async function goRoute(page: Page, route: string) {
  await page.evaluate((r) => { window.location.hash = r; }, route);
  // The page re-renders and then fetches; give the fetch a chance before anything is asserted.
  await page.waitForTimeout(4000);
}

async function openApp(page: Page) {
  await page.setViewportSize(DESKTOP);
  await page.goto(`${BASE_URL}/`);
  await page.waitForFunction(() => !!(window as any).__hyphaStore, null, { timeout: 60000 });
}

/** Sign in for real with the token's own identity. */
async function signIn(page: Page): Promise<void> {
  const connected = await page.evaluate(async ({ serverUrl, token }) => {
    const store = (window as any).__hyphaStore.getState();
    await store.connect({ server_url: serverUrl, token });
    const state = (window as any).__hyphaStore.getState();
    return { ok: !!state.artifactManager && !!state.user?.id, user: state.user?.id ?? null };
  }, { serverUrl: SERVER_URL, token: TOKEN });
  expect(connected.ok, 'sign-in produced no artifact manager or no user').toBe(true);
}

/** Connect with NO token, which is what a visitor's browser does. */
async function connectAnonymously(page: Page): Promise<void> {
  const connected = await page.evaluate(async ({ serverUrl }) => {
    const store = (window as any).__hyphaStore.getState();
    await store.connect({ server_url: serverUrl });
    const state = (window as any).__hyphaStore.getState();
    return { ok: !!state.artifactManager, loggedIn: !!state.isLoggedIn };
  }, { serverUrl: SERVER_URL });
  expect(connected.ok, 'anonymous connect produced no artifact manager').toBe(true);
  expect(connected.loggedIn, 'the anonymous arm must not be signed in').toBe(false);
}

test.describe('saved but unpublished changes are for the model\'s editors only', () => {
  test.setTimeout(600000);
  let created: string | null = null;

  test.afterEach(async ({ page }) => {
    if (!created) return;
    const outcome = await page.evaluate(async (id) => {
      const am = (window as any).__hyphaStore.getState().artifactManager;
      try {
        // Drop the staged edit first: a delete with an edit open is refused on some paths, and a
        // teardown that cleans up half of what a test created reads as complete and is not.
        try { await am.discard({ artifact_id: id, _rkwargs: true }); } catch (e) { /* none open */ }
        await am.delete({ artifact_id: id, delete_files: true, recursive: true, _rkwargs: true });
        return 'deleted';
      } catch (err) {
        return `FAILED: ${String((err as any)?.message ?? err)}`;
      }
    }, created);
    console.log(`teardown: ${created} -> ${outcome}`);
    expect(outcome, 'the throwaway must not be left behind').toBe('deleted');
    created = null;
  });

  test('an editor is told, a visitor sees the published model', async ({ page, browser }) => {
    await openApp(page);
    await signIn(page);

    // FIXTURE. A model everybody can read, with one committed version, then an in-place
    // staged edit that changes the manifest name and is NOT committed. That is byte for byte the
    // state the page's Save Changes leaves behind: it writes into the model's own staged edit and
    // does not commit, which Publish Changes does.
    // CREATE FIRST, AND RECORD THE ID BEFORE ANYTHING ELSE CAN FAIL. The first version of this
    // did the create, the commit and the staged edit in ONE evaluate and assigned the id at the
    // end, so when a step in the middle threw, `created` was still null and teardown skipped a
    // throwaway that existed. One was left behind and deleted by hand afterwards.
    created = await page.evaluate(async ({ publishedName }) => {
      const am = (window as any).__hyphaStore.getState().artifactManager;
      const art = await am.create({
        alias: `unpublished-visibility-e2e-${Date.now()}`,
        type: 'model',
        manifest: {
          name: publishedName,
          description: 'created and deleted by a test',
          type: 'model',
          status: 'draft',
        },
        config: { permissions: { '*': 'r' } },
        stage: true,
        _rkwargs: true,
      });
      return art.id;
    }, { publishedName: PUBLISHED_NAME });

    // NO FILES ARE UPLOADED, and that is deliberate rather than a shortcut. What this spec is
    // about is the MANIFEST: the model page, the grid and search read it, and an in-place staged
    // edit holds it back. Files are not held back at all by in-place staging, which is a
    // limit of the server and not tested here.
    await page.evaluate(async ({ id, stagedName }) => {
      const am = (window as any).__hyphaStore.getState().artifactManager;
      await am.commit({ artifact_id: id, _rkwargs: true });
      // The saved, unpublished change: an in-place staged edit of the manifest, which is what
      // Save Changes leaves behind.
      await am.edit({ artifact_id: id, stage: true, _rkwargs: true });
      const staged = await am.read({ artifact_id: id, stage: true, _rkwargs: true });
      await am.edit({
        artifact_id: id,
        manifest: { ...staged.manifest, name: stagedName },
        stage: true,
        _rkwargs: true,
      });
    }, { id: created, stagedName: STAGED_NAME });

    const route = encodeURIComponent(created!);

    // CONTROL ON THE FIXTURE ITSELF, through the server rather than the page: the published
    // manifest must still carry the old name while the staged one carries the new one. If this
    // were not so, every assertion below would be about nothing.
    const fixture = await page.evaluate(async (id) => {
      const am = (window as any).__hyphaStore.getState().artifactManager;
      const published = await am.read({ artifact_id: id, _rkwargs: true });
      const staged = await am.read({ artifact_id: id, stage: true, _rkwargs: true });
      return { published: published.manifest?.name, staged: staged.manifest?.name };
    }, created);
    expect(fixture.published, 'the committed manifest keeps the published name').toBe(PUBLISHED_NAME);
    expect(fixture.staged, 'the staged manifest carries the unpublished name').toBe(STAGED_NAME);

    // ---- ARM 1: the editor, on the published page ----
    await goRoute(page, `/artifacts/${route}`);
    await expect(page.getByText(PUBLISHED_NAME).first(),
      'the editor sees the published page, so the arm is not vacuous')
      .toBeVisible({ timeout: 60000 });
    const editorNotice = page.locator(NOTICE);
    await expect(editorNotice, 'the editor is told there are unpublished changes')
      .toHaveCount(1, { timeout: 30000 });
    await expect(editorNotice).toContainText(/unpublished changes/i);
    await expect(editorNotice, 'and what other people see').toContainText(/everyone else/i);

    // ---- ARM 2: the editor, on the staged page ----
    await page.locator('[data-testid="unpublished-changes-action"]').click();
    await page.waitForTimeout(5000);
    expect(page.url(), 'the action switches to the staged view').toContain('/stage');
    await expect(page.getByText(STAGED_NAME).first(),
      'the editor can read the unpublished changes').toBeVisible({ timeout: 60000 });
    await expect(page.locator(NOTICE), 'and the staged page says so too').toHaveCount(1);

    // ---- ARM 3: an anonymous visitor, on the published page ----
    const visitor = await (browser as Browser).newContext();
    const vpage = await visitor.newPage();
    try {
      await openApp(vpage);
      await connectAnonymously(vpage);
      await goRoute(vpage, `/artifacts/${route}`);

      // PAIRED: the page really loaded this model, THEN the marker is absent.
      await expect(vpage.getByText(PUBLISHED_NAME).first(),
        'the visitor can read the model, so the absence below is a measurement')
        .toBeVisible({ timeout: 60000 });
      await expect(vpage.locator(NOTICE), 'and is told nothing about unpublished work')
        .toHaveCount(0);
      expect(await vpage.content(), 'the unpublished name is nowhere in the visitor\'s page')
        .not.toContain(STAGED_NAME);

      // ---- ARM 4: an anonymous visitor who types the staged URL ----
      await goRoute(vpage, `/artifacts/${route}/stage`);
      await expect(vpage.locator(NOTICE), 'the staged URL tells a visitor nothing either')
        .toHaveCount(0);
      // PAIRED, like the other three arms. This one used to be unpaired: it only logged
      // whether the published name was there, so a staged URL that rendered a blank page or an
      // error to a visitor would have passed it while telling us nothing. The assertion is that
      // the visitor is shown the PUBLISHED model, not merely that they are
      // shown nothing.
      await expect(vpage.getByText(PUBLISHED_NAME).first(),
        'a visitor on the staged URL is shown the published model, not an empty page')
        .toBeVisible({ timeout: 60000 });
      const stagedForVisitor = await vpage.content();
      expect(stagedForVisitor, 'and does not show the unpublished name')
        .not.toContain(STAGED_NAME);
    } finally {
      await visitor.close();
    }
  });
});
