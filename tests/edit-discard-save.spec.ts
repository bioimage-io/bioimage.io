/**
 * Editing a published model: Publish and Discard Changes.
 *
 * Every change is held in the browser until Publish, which asks once and then sends the files, the
 * yaml with their checksums and the model's record. A raised version makes a new version of it, with
 * every file that did not change. Nobody else sees anything before that.
 *
 * The changes are typed and dropped in the real page, against a real artifact, because the claims are
 * about what a visitor can read and when.
 *
 * LIVE SIDE EFFECTS: it creates one artifact in the user's own workspace and deletes it in
 * teardown, including on failure. It never touches the bioimage-io collection. Nothing is
 * published anywhere public.
 *
 * Run against a dev server; a production build compiles the store seam out:
 *   BROWSER=none PORT=3041 ./node_modules/.bin/react-scripts start
 *   HYPHA_TOKEN=<a token for the account that should own the throwaway> \
 *     E2E_BASE_URL=http://localhost:3041 npx playwright test tests/edit-discard-save.spec.ts
 *
 * The token must be the one whose identity will own the artifact: the edit controls are gated on
 * `artifact.created_by === user.id`, so a token for a different identity renders the page with no
 * Edit button and the failure looks like a missing control rather than the wrong credential.
 */
import { test, expect, Page } from '@playwright/test';
import { createHash } from 'crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { BASE_URL } from './baseUrl';
import { HYPHA_URL } from './hyphaUrl';
import { hyphaToken } from './hyphaToken';

const SERVER_URL = HYPHA_URL;

/**
 * The credential this spec signs in with, through the shared helper rather than straight off the
 * environment.
 *
 * IT USED TO READ `process.env.HYPHA_TOKEN` ALONE, AND THAT WAS A SILENT SKIP. Every other spec
 * here resolves its token through `hyphaToken()`, which falls back to the file named by
 * BIOENGINE_ENV_FILE. A run configured that way left this constant empty, the describe-level
 * `test.skip` below fired, and the whole file reported "1 skipped" with no failure. A skip reads
 * very like a pass in a one-line reporter, which is the worst way for a browser suite to be
 * absent.
 *
 * The throw is swallowed ON PURPOSE and only here: with no credential configured at all, the
 * right outcome is still the explained skip below, not a crash while the module loads.
 */
const TOKEN = (() => {
  try {
    return hyphaToken();
  } catch {
    return '';
  }
})();

// A desktop width, because it shows the flow in one row of buttons. The buttons are
// `w-full sm:w-auto`, so a narrow viewport stacks them and says nothing about the real layout.
const DESKTOP = { width: 1440, height: 900 };

type Created = { id: string; versionsBefore: number };

/**
 * Go to a route WITHOUT reloading the page.
 *
 * The app is a HashRouter, so the edit page is at `/#/edit/<id>`. Two things follow, and the
 * first version of this spec got both wrong at once: a `goto` to `/edit/<id>` renders the HOME
 * route (the router never sees that path, and CRA serves index.html for anything), and a full
 * navigation throws away the signed-in store, which then also broke teardown. Setting the hash
 * is a client-side route change, so the store survives it, and so do the hash changes the Edit,
 * Save and Discard buttons make themselves.
 */
async function goRoute(page: Page, route: string) {
  await page.evaluate((r) => { window.location.hash = r; }, route);
}

/** Sign the page in for real, and hand back the store's own artifact manager calls. */
async function signIn(page: Page): Promise<string> {
  await page.goto(`${BASE_URL}/`);
  await page.waitForFunction(() => !!(window as any).__hyphaStore, null, { timeout: 60000 });
  const connected = await page.evaluate(
    async ({ serverUrl, token }) => {
      const store = (window as any).__hyphaStore.getState();
      await store.connect({ server_url: serverUrl, token });
      const state = (window as any).__hyphaStore.getState();
      if (!state.artifactManager) return { ok: false, why: 'no artifact manager after connect' };
      // DO NOT set `user` here. `connect` already populates the real token identity, and the
      // edit controls are gated on it: `getArtifactRights` compares `artifact.created_by` with
      // `user.id` and reads `artifact._permissions` against the user's identities. A first
      // version of this spec overwrote the real user with `{ email: 'e2e@local' }`, which made
      // canStageArtifact false, so the page rendered with no Edit button at all and the failure
      // looked like a missing control rather than a broken fixture.
      if (!state.isLoggedIn || !state.user?.id) {
        return { ok: false, why: `connect left no signed-in user: ${JSON.stringify(state.user)}` };
      }
      return { ok: true, userId: state.user.id };
    },
    { serverUrl: SERVER_URL, token: TOKEN },
  );
  expect(connected.ok, `sign-in failed: ${connected.why ?? ''}`).toBe(true);
  return connected.userId as string;
}

/** Create a throwaway artifact with two committed files, so it has a published version. */
async function createThrowaway(page: Page): Promise<Created> {
  return page.evaluate(async () => {
    const am = (window as any).__hyphaStore.getState().artifactManager;
    const alias = `edit-flow-e2e-${Date.now()}`;
    const art = await am.create({
      alias,
      type: 'generic',
      manifest: { name: 'edit flow e2e throwaway', description: 'created and deleted by a test' },
      stage: true,
      _rkwargs: true,
    });
    // rdf.yaml is in the fixture so the RDF validation path is reachable: that is the path whose
    // silent give-up let a commit proceed without the edit.
    try {
    for (const [name, body] of [
      ['notes.txt', 'ORIGINAL-NOTES'],
      ['keep.txt', 'ORIGINAL-KEEP'],
      ['rdf.yaml', 'name: edit flow e2e throwaway\ntype: generic\n'],
    ]) {
      const url = await am.put_file({ artifact_id: art.id, file_path: name, _rkwargs: true });
      const put = await fetch(url, { method: 'PUT', body });
      if (!put.ok) throw new Error(`PUT ${name} -> ${put.status}`);
    }
    await am.commit({ artifact_id: art.id, _rkwargs: true });
    const read = await am.read({ artifact_id: art.id, _rkwargs: true });
    return { id: art.id, versionsBefore: (read.versions || []).length };
    } catch (error) {
      // Nobody has its id yet, so nobody else would delete it.
      await am.delete({ artifact_id: art.id, delete_files: true, _rkwargs: true });
      throw error;
    }
  });
}

/** Read a file's bytes and the number of committed versions, through the page's own manager. */
async function readState(page: Page, id: string) {
  return page.evaluate(async (artifactId) => {
    const am = (window as any).__hyphaStore.getState().artifactManager;
    const read = await am.read({ artifact_id: artifactId, _rkwargs: true });
    const out: Record<string, string> = {};
    for (const name of ['notes.txt', 'keep.txt', 'rdf.yaml']) {
      try {
        const url = await am.get_file({ artifact_id: artifactId, file_path: name, _rkwargs: true });
        const res = await fetch(url);
        out[name] = res.ok ? await res.text() : `HTTP ${res.status}`;
      } catch (err: any) {
        out[name] = `ERROR ${err?.message ?? err}`;
      }
    }
    return { versions: (read.versions || []).length, files: out };
  }, id);
}

/** Type into the Monaco editor that is open, replacing everything in it. */
async function typeIntoEditor(page: Page, text: string) {
  const editor = page.locator('.monaco-editor').first();
  await expect(editor).toBeVisible({ timeout: 60000 });
  // RETRIED, AND VERIFIED. Clicking a Monaco editor and typing immediately is not reliable under
  // load: the click can land before the editor takes focus, and the keystrokes then go nowhere.
  // That showed up as two DIFFERENT tests failing on different runs, each reporting the published
  // text where the typed text should have been, which reads like a product bug and is not one.
  // So this asserts its own effect and tries again rather than leaving the caller to fail later
  // on a confusing assertion.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await editor.click();
    await page.keyboard.press('ControlOrMeta+a');
    await page.keyboard.type(text);
    try {
      // WHITESPACE-NORMALISED, because innerText is not the buffer. It carries the line-number
      // gutter, and Monaco wraps long lines and auto-closes a bracket, so a verbatim includes()
      // fails on text that did land. One of this spec's cases types deliberately invalid YAML
      // containing "[", which is exactly the shape that breaks a literal comparison.
      const flat = (v: string) => v.replace(/\s+/g, '');
      await expect.poll(
        async () => flat(await editor.innerText()).includes(flat(text)),
        { timeout: 5000 },
      ).toBe(true);
      return;
    } catch {
      // fall through and try again
    }
  }
  throw new Error(`could not type ${text} into the editor after 3 attempts`);
}

/**
 * Assert what the open Monaco editor SHOWS.
 *
 * This is the only oracle in this spec that can see a held edit. A held edit is by definition not
 * in Hypha, so `readState` cannot distinguish "the edit is still in the browser" from "the edit
 * was thrown away": both leave the published bytes exactly as they were. An assertion
 * written that way cannot fail.
 *
 * It POLLS rather than reading once, because Monaco mounts and paints its lines progressively and
 * a single read lands on a partial value. The first version of this helper read "S" out of
 * "SAVED-BY-THE-TEST" on a page that was perfectly correct. Polling still goes RED when the
 * content never becomes what was expected, which is what keeps the two call sites below real
 * oracles rather than slow constants.
 *
 * Monaco only renders the lines currently in view into the DOM, so this is sound for the short
 * single-line contents this spec types and would silently truncate anything longer. It also
 * renders indentation as non-breaking spaces, hence the replace.
 */
async function expectEditorText(page: Page, expected: string, why: string) {
  await expect
    .poll(async () => {
      const lines = page.locator('.monaco-editor .view-lines').first();
      if ((await lines.count()) === 0) return '<no editor on the page>';
      return (await lines.innerText()).replace(/\u00a0/g, ' ').trim();
    }, { message: why, timeout: 60000 })
    .toBe(expected);
}

/**
 * The "edited" badge on one file's row in the file list.
 *
 * Rendered when `file.edited || unsavedChanges[file.path]`, so it is a view of the held-edit
 * state and of nothing on the server. Scoped to the row by walking up from the name span, since
 * an unscoped count would also see another file's badge.
 *
 * The locator walk is markup-dependent, and that is made safe by always asserting it in BOTH
 * directions: a wrong walk reads 0 everywhere, which fails the case below that requires 1.
 */
function heldEditBadge(page: Page, fileName: string) {
  return page
    .getByText(fileName, { exact: true })
    .first()
    .locator('xpath=../..')
    .getByText('edited', { exact: true });
}

/**
 * Press Publish and answer the confirmation dialog.
 *
 * ONE ACTION IN THE PRODUCT, TWO CLICKS IN A TEST:
 * nothing is uploaded until the user has seen what will change and confirmed it.
 *
 * THE HELPER IS WHAT STOPS A CASE PUBLISHING WITHOUT THE DIALOG. It waits for the confirm control
 * by its test id, so a build where the dialog never opens fails HERE, with "waiting for
 * publish-version-confirm", rather than somewhere later with a confusing read of an unpublished
 * model. Clicking the page's own Publish by role would not do that: a case could pass by finding
 * some other control whose name contains the word.
 *
 * The action-row button is matched exactly, because once the dialog is open there are TWO controls
 * named Publish on screen, this one and the dialog's confirm. It is clicked before the dialog
 * exists, so the match is unambiguous at the moment it is made.
 */
async function publishAndConfirm(page: Page, timeout = 60000) {
  await page.getByRole('button', { name: 'Publish', exact: true }).click();
  const confirm = page.locator('[data-testid="publish-version-confirm"]');
  await expect(confirm).toBeVisible({ timeout });
  await confirm.click();
}



/** The line above the buttons of a model that is ready to edit: nothing changed yet, and no draft waiting. */
const unchanged = (page: Page) => page.getByTestId('published-last-updated');

test.describe('published model editing', () => {
  test.skip(!TOKEN, 'HYPHA_TOKEN is not set, and this spec creates a real artifact');
  test.setTimeout(600000);  // live reads, a typed editor and three checks in one flow

  let created: Created | null = null;

  test.afterEach(async ({ page, context }) => {
    if (!created) return;
    // THE PAGE MAY BE GONE. One case closes its tab on purpose, and a case that fails by timing
    // out has no page either. Deleting through a closed page throws, which replaces the real
    // failure with "Target page, context or browser has been closed" AND leaves the artifact
    // behind. Both happened. So find a page that still works, or make one.
    if (page.isClosed()) {
      const alive = context.pages().find((p) => !p.isClosed());
      page = alive ?? (await context.newPage());
      if (!alive) {
        await page.goto(`${BASE_URL}/`);
        await page.waitForFunction(() => !!(window as any).__hyphaStore, null, { timeout: 60000 });
        await page.evaluate(
          async ({ serverUrl, token }) => {
            await (window as any).__hyphaStore.getState().connect({ server_url: serverUrl, token });
          },
          { serverUrl: SERVER_URL, token: TOKEN },
        );
      }
    }
    // Teardown runs even when the test failed, so a red run does not leave an artifact behind.
    //
    // ONE artifact to delete, now that a save writes into the model's own staged edit. The
    // version of this teardown written for the withdrawn draft design also swept the user's
    // workspace for a second artifact linked back to the model, and that sweep is gone with the
    // design: there is no second artifact to leave behind. A staged edit left open is removed
    // with the model.
    const outcome = await page.evaluate(async (artifactId) => {
      const am = (window as any).__hyphaStore.getState().artifactManager;
      const results: string[] = [];
      try {
        await am.delete({ artifact_id: artifactId, delete_files: true, _rkwargs: true });
        results.push('deleted');
      } catch (err: any) {
        results.push(`FAILED ${err?.message ?? err}`);
      }
      return results.join('; ');
    }, created.id);
    console.log(`teardown: ${created.id} -> ${outcome}`);
    created = null;
  });

  test('Edit holds changes in the browser, Save publishes them, and Discard restores the published files', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await signIn(page);
    created = await createThrowaway(page);
    const before = await readState(page, created.id);
    expect(before.files['notes.txt']).toBe('ORIGINAL-NOTES');
    expect(before.versions).toBe(created.versionsBefore);

    // ---- the published view: one action, and a reason that is actually visible
    await goRoute(page, `/edit/${encodeURIComponent(created.id)}`);
    // One line, readable without hovering anything, and nothing to publish or to discard yet.
    await expect(unchanged(page)).toContainText('last updated', { timeout: 60000 });
    await expect(page.getByRole('button', { name: /Editing$/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Publish', exact: true })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Discard Changes' })).toHaveCount(0);

    // No control named Stage or Commit anywhere on the page.
    await expect(page.getByRole('button', { name: /Stage/i })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Commit$/ })).toHaveCount(0);

    // ---- The first change brings both controls
    await page.getByText(/^notes\.txt/).first().click();
    await typeIntoEditor(page, 'x');
    await expect(page.getByTestId('edit-notice')).toHaveText('Your changes are only in this browser until you press Publish.');
    await expect(page.getByRole('button', { name: 'Publish', exact: true })).toBeEnabled({ timeout: 60000 });
    // THE TWO CONTROLS THAT WERE COLLAPSED MUST BE GONE, which
    // a rename alone would satisfy while leaving the confusion in place. Edit mode carried a
    // "Publish Changes" and a "Save Changes" side by side, both of which ended with the model
    // published. Asserting the new name without asserting the absence of the old pair would pass
    // for a page that simply added a third button.
    await expect(page.getByRole('button', { name: 'Publish Changes' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Save Changes' })).toHaveCount(0);
    // There must be no control named just Save left anywhere: the
    // whole complaint was a Save whose meaning nobody could guess. Exact,
    // because Playwright's name option is a case-insensitive SUBSTRING match, so a plain
    // substring count would also match a longer label and could never reach zero.
    await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
    // With a text file OPEN, because the per-file write only renders once one is selected: an
    // assertion made before opening a file passed while an earlier collision was live.
    // Anchored regex, not an exact match: once a file has a held edit its row reads
    // "notes.txt edited", so `exact: true` silently stops matching the moment the test has made
    // an edit, and the click then waits for the full test timeout with nothing to find.
    await page.getByText(/^notes\.txt/).first().click();
    // EXACTLY ONE control that publishes, in the action row, and no per-file Save at all.
    // Scoped to the action row, because a page-wide count fails for an unrelated reason: the
    // comments panel has its own Save elsewhere on screen.
    const actionRow = page.getByRole('button', { name: 'Discard Changes' }).locator('xpath=..');
    await expect(actionRow.getByRole('button', { name: 'Publish', exact: true })).toHaveCount(1);
    await expect(actionRow.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
    // ENABLED, not merely visible. Discard was shipped disabled behind a tooltip for months, and
    // a disabled button is perfectly visible: a mutation that put `disabled` back on it passed
    // this spec until this line existed.
    await expect(page.getByRole('button', { name: 'Discard Changes' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Discard Changes' })).toBeEnabled();
    await expect(page.getByRole('button', { name: /Stage/i })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /^Commit$/ })).toHaveCount(0);

    // ---- a held edit is NOT in Hypha, which is the whole point of this behaviour
    await typeIntoEditor(page, 'SAVED-BY-THE-TEST');
    const midEdit = await readState(page, created.id);
    expect(midEdit.files['notes.txt'], 'a typed edit must NOT be in Hypha before Save')
      .toBe('ORIGINAL-NOTES');
    expect(midEdit.versions).toBe(before.versions);

    // ---- Publish sends the change, and makes no version
    await publishAndConfirm(page);
    // Waits for the WRITE, not for the toast. The status message is auto-dismissed a few seconds
    // after it appears, so asserting on it races the page and says nothing about Hypha either
    // way; polling the stored bytes asserts the thing the user actually cares about, and still
    // goes red if the save never happens.
    await expect.poll(async () => (await readState(page, created!.id)).files['notes.txt'], {
      message: 'Publish writes the file into the model in place',
      timeout: 60000,
    }).toBe('SAVED-BY-THE-TEST');
    const afterSaveChanges = await readState(page, created.id);
    expect(afterSaveChanges.files['keep.txt'], 'and a file nobody touched is untouched')
      .toBe('ORIGINAL-KEEP');
    expect(afterSaveChanges.versions, 'an in-place Publish must not create a version')
      .toBe(before.versions);
    // SAVE LEAVES EDIT MODE, because it commits. This assertion is INVERTED from what it was:
    // it used to require Publish Changes to still be on screen, on the reasoning that "saving is
    // not leaving". That held while Save only staged. A one-action Save publishes, so there is
    // nothing left to be in edit mode for, and staying would be actively unsafe: staging ends at
    // the commit, held mode is defined in terms of staging, so the next edit would go straight
    // through to the published model. A browser run found exactly that before this line existed.
    await expect(unchanged(page),
      'a committing Save returns to the published view').toBeVisible({ timeout: 120000 });
    await expect(page.getByRole('button', { name: 'Publish', exact: true })).toHaveCount(0);

    // ---- THE SAVE SURVIVES A RELOAD
    //
    // A reload throws away everything the browser was holding, so whatever is there afterwards
    // came back from Hypha. Under the one-action Save that means the PUBLISHED model carries the
    // edit, which is a stronger statement than the draft surviving.
    // The reload drops this page's identity, which is a property of the HARNESS and not of the
    // product: the spec signs in by calling the store's connect() inside the page, so a reload
    // leaves it with no token, no user and therefore no edit controls, because they are gated on
    // `created_by === user.id`. A real session survives a reload through the browser's own
    // sign-in. So the token is re-injected here, which is what makes the reload a test of
    // whether HYPHA still holds the edit rather than a test of the fixture.
    const staged = page.url();
    await page.reload();
    await page.waitForFunction(() => !!(window as any).__hyphaStore, null, { timeout: 60000 });
    await page.evaluate(
      async ({ serverUrl, token }) => {
        await (window as any).__hyphaStore.getState().connect({ server_url: serverUrl, token });
      },
      { serverUrl: SERVER_URL, token: TOKEN },
    );
    await page.goto(staged);
    // The published view, because the save committed. The edit is in the file it published.
    await expect(unchanged(page))
      .toBeVisible({ timeout: 60000 });
    await page.getByText(/^notes\.txt/).first().click();
    await expectEditorText(
      page, 'SAVED-BY-THE-TEST',
      'after a reload the saved edit must still be there',
    );

    // ---- AND IT IS PUBLISHED, in place, with no new version
    //
    // There is no second step to press any more: the Save above did the publishing. This block
    // used to click Publish Changes and assert the same three things afterwards. The assertions
    // are kept and the click is gone, because what they check is still exactly right.
    const afterPublish = await readState(page, created.id);
    expect(afterPublish.files['notes.txt'], 'the edit is published')
      .toBe('SAVED-BY-THE-TEST');
    expect(afterPublish.files['keep.txt'], 'and the files it did not touch are intact')
      .toBe('ORIGINAL-KEEP');
    expect(afterPublish.versions, 'publishing in place must not create a new version')
      .toBe(before.versions);


    // ---- The keyboard shortcut must not write either
    //
    // Ctrl/Cmd+S called handleSave directly, which was a keyboard route straight around
    // hold-until-Save. Typing, pressing it, and then reading Hypha is the only way to see that:
    // nothing on screen changes either way.
    await page.getByText(/^notes\.txt/).first().click();
    // THE CONTROL for the two held-edit oracles used below, taken here because this is
    // the one moment in the flow when nothing is held: Save has just cleared the edited flags.
    // Both oracles must read the no-held-edit value NOW and the held-edit value THEN, or they are
    // constants and "the edit survived" asserts nothing. The badge locator in
    // particular walks the markup, so a wrong walk shows up as 0 in both places.
    await expect(heldEditBadge(page, 'notes.txt')).toHaveCount(0);
    await expectEditorText(
      page, 'SAVED-BY-THE-TEST',
      'with nothing held, the editor shows the published bytes',
    );
    await typeIntoEditor(page, 'VIA-KEYBOARD-SHORTCUT');
    await page.keyboard.press('ControlOrMeta+s');
    // There is nothing to wait FOR here: the assertion is that nothing happened. A short fixed
    // wait is the honest instrument, and it is short because a write would start immediately.
    await page.waitForTimeout(1500);
    const afterShortcut = await readState(page, created.id);
    expect(afterShortcut.files['notes.txt'], 'Ctrl+S must not write in edit mode')
      .toBe('SAVED-BY-THE-TEST');

    // ---- An in-app link must not leave with held edits unasked
    //
    // The navbar is rendered outside the edit page and its links are plain router links, so
    // clicking one used to navigate with nothing in the way. The assertion is that we are still
    // on the edit route afterwards and the dialog is up.
    await page.getByRole('link', { name: /^Models$/ }).first().click();
    // Matched on the dialog's own Stay control rather than on prose, which is the part
    // least likely to be reworded, and asserted by ROLE so a paragraph mentioning the same words
    // elsewhere cannot satisfy it.
    await expect(page.getByRole('button', { name: 'Stay', exact: true })).toBeVisible({ timeout: 15000 });
    expect(page.url(), 'the navbar link must not have left the edit page').toContain('/edit/');
    // Cancelling keeps us here with the edit intact.
    await page.getByRole('button', { name: 'Stay', exact: true }).click();
    expect(page.url()).toContain('/edit/');

    // ---- The browser's own Back button must not leave with held edits unasked
    //
    // The most common way anyone leaves a page, and the one route neither of the guards above
    // can see: beforeunload does not fire for it under a HashRouter, and there is no click to
    // intercept. Before the fix, Back left the edit page with no dialog at all and the held
    // edit was gone with nothing in Hypha to recover it from.
    //
    // This asserts BOTH halves, because the presence of the dialog alone would also pass on a
    // page that had already navigated away underneath it: the dialog is up, AND we are still on
    // the edit route, AND the held edit is still there.
    //
    // That last half used to be a `readState` call asserting the PUBLISHED bytes were unchanged,
    // and could not fail: a Back press cannot write to Hypha, and
    // a held edit was never in Hypha to begin with, so that line read the same value whether the
    // edit survived or was dropped. The oracles below can see the held edit itself, and the
    // control above proves they are not constants.
    await page.goBack();
    await expect(page.getByRole('button', { name: 'Stay', exact: true })).toBeVisible({ timeout: 15000 });
    expect(page.url(), 'the browser Back button must not have left the edit page')
      .toContain('/edit/');
    await expect(
      heldEditBadge(page, 'notes.txt'),
      'the file list must still show notes.txt as edited after a Back press',
    ).toHaveCount(1);
    await expectEditorText(
      page, 'VIA-KEYBOARD-SHORTCUT',
      'Back must not have discarded the held edit',
    );
    // And the published bytes are still the published bytes, which is a weaker claim than the two
    // above and kept only because it is one read: nothing about this press should reach the server.
    const afterBack = await readState(page, created.id);
    expect(afterBack.files['notes.txt'], 'a Back press must not reach Hypha at all')
      .toBe('SAVED-BY-THE-TEST');
    await page.getByRole('button', { name: 'Stay', exact: true }).click();
    expect(page.url()).toContain('/edit/');

    // ---- A held edit that FAILS to write must stop the commit
    //
    // handleSave gave up silently on an RDF validation failure, so the replay loop saw nothing
    // wrong and the commit went ahead: a published version without the edit the user had just
    // been shown an error about. Typing invalid RDF and pressing Save is the only way to reach
    // it, because the give-up was invisible to every caller.
    await page.getByText(/^rdf\.yaml/).first().click();
    // An RDF file opens the FORM view, not the code editor, so the raw text is behind the
    // Advanced RDF Editor toggle. Keyed on its test id rather than its label, which is the
    // part a redesign is most likely to reword.
    await page.locator('[data-testid="yaml-mode-button"]').click();
    await typeIntoEditor(page, 'name: [this is not valid rdf\n');
    // The yaml is checked before anything is asked, so there is no dialog to confirm.
    await page.getByRole('button', { name: 'Publish', exact: true }).click();
    // Wait for the failure to be REPORTED rather than sleeping and hoping. Either message is a
    // pass for this item: the validation refusal itself, or the replay's own stop.
    await expect(
      page.getByText(/Invalid RDF\.yaml Content|Failed to publish changes|nothing was saved/i).first(),
    ).toBeVisible({ timeout: 60000 });
    expect(page.url(), 'a failed write must not navigate away as if it had saved')
      .toContain('/edit/');
    const afterFailedSave = await readState(page, created.id);
    expect(afterFailedSave.files['rdf.yaml'], 'the invalid RDF must not have been written')
      .not.toContain('this is not valid rdf');
    expect(afterFailedSave.versions, 'and nothing may have been committed')
      .toBe(before.versions);
    // AND NO OTHER HELD FILE MAY HAVE BEEN WRITTEN EITHER: everything is checked before anything is sent.
    expect(afterFailedSave.files['notes.txt'], 'a failed save must write NO file, not some')
      .toBe('SAVED-BY-THE-TEST');

    // The failed save above leaves TWO overlays over the page, raised by two different code
    // paths for the one event: the MUI validation dialog, dismissed by a button named Close,
    // and the global error dialog, dismissed by one named Dismiss. MUI's modal stops the
    // Escape keydown propagating, so a single Escape press reaches at most one of them and
    // which one depends on where focus landed after the Save click. Each is closed by its own
    // control instead, the MUI one first because it sits on top.
    //
    // Then assert the overlays are GONE. Asserting that something behind them looks visible
    // does not work and is why this was missed: a button UNDER a modal overlay still passes a
    // Playwright visibility check, so that assertion is green while the page is still blocked.
    // Not a force click either, because a modal that blocks the page after a failed save is
    // correct behaviour and punching through it would assert on a page no user can reach.
    for (const name of ['Close', 'Dismiss']) {
      const control = page.getByRole('button', { name, exact: true });
      if (await control.count() > 0 && await control.first().isVisible()) {
        await control.first().click();
      }
    }
    await expect(page.locator('.MuiDialog-root')).toHaveCount(0, { timeout: 30000 });
    await expect(page.getByText('Failed to publish changes')).toBeHidden({ timeout: 30000 });

    // ---- Discard changes puts the published files back, byte for byte
    // Still in edit mode from the three checks above, so no second Edit click here.
    await page.getByText(/^notes\.txt/).first().click();
    await typeIntoEditor(page, 'THIS-MUST-NOT-SURVIVE');
    const heldAgain = await readState(page, created.id);
    expect(heldAgain.files['notes.txt'], 'still only in the browser')
      .toBe('SAVED-BY-THE-TEST');

    await page.getByRole('button', { name: 'Discard Changes' }).click();
    // It asks first, because there is no undo.
    await expect(page.getByText('Discard your changes?')).toBeVisible();
    await page.getByRole('button', { name: 'Keep editing' }).click();
    await expect(page.getByText('Discard your changes?')).toHaveCount(0);
    // Cancelling must change nothing, or the confirm is decoration.
    await page.getByRole('button', { name: 'Discard Changes' }).click();
    await expect(page.getByText('Discard your changes?')).toBeVisible();
    await page.getByRole('button', { name: 'Discard Changes' }).nth(1).click();

    await expect(unchanged(page)).toBeVisible({ timeout: 60000 });
    const afterDiscard = await readState(page, created.id);
    expect(afterDiscard.files['notes.txt'], 'Discard must restore the published bytes')
      .toBe('SAVED-BY-THE-TEST');
    // And the HELD edit must be gone from the browser too, not merely absent from Hypha. Those
    // are different claims now that the edit lives in the page: without this, a Discard that
    // left the edit in state would pass every assertion above and then write it on the next
    // Save, which is the opposite of what the button says.
    await page.getByText(/^notes\.txt/).first().click();
    await expect(page.locator('.monaco-editor').first()).toBeVisible({ timeout: 60000 });
    await expect(page.locator('.monaco-editor').first()).not.toContainText('THIS-MUST-NOT-SURVIVE');
    expect(afterDiscard.files['keep.txt']).toBe('ORIGINAL-KEEP');
    expect(afterDiscard.versions).toBe(before.versions);
  });

  // Undo and redo. The history is the app's own, not Monaco's:
  // the handler runs in the capture phase so it reaches the key before the editor does, which is
  // what lets one history cover file adds and deletes as well as text.
  test('Ctrl+Z undoes held text edits and Ctrl+Shift+Z puts them back', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await signIn(page);
    created = await createThrowaway(page);
    const modelId = created.id;

    await goRoute(page, `/edit/${encodeURIComponent(modelId)}`);
    await expect(unchanged(page)).toBeVisible({ timeout: 60000 });
    await page.getByText(/^notes\.txt/).first().click();

    await typeIntoEditor(page, 'ABCDE');
    const typed = await page.locator('.monaco-editor').first().innerText();
    expect(typed, 'the typed text is held in the editor').toContain('ABCDE');

    // POLLED, not slept. A fixed wait after each key made this pass alone and fail in a full run,
    // because the editor re-renders a beat later under load. Waiting for the TEXT to change is
    // the condition the case actually cares about.
    for (let i = 0; i < 3; i += 1) await page.keyboard.press('ControlOrMeta+z');
    await expect.poll(
      async () => (await page.locator('.monaco-editor').first().innerText()).includes('ABCDE'),
      { message: 'undo walks the held edit back', timeout: 30000 },
    ).toBe(false);
    const undone = await page.locator('.monaco-editor').first().innerText();

    await page.keyboard.press('ControlOrMeta+Shift+z');
    await expect.poll(
      async () => (await page.locator('.monaco-editor').first().innerText()) !== undone,
      { message: 'redo moves forward again', timeout: 30000 },
    ).toBe(true);

    // GRANULARITY IS NOT ASSERTED, deliberately. Measured in this browser, three undos took the
    // editor all the way back to the published text and one redo returned part of the typed
    // word, so a "step" is one Monaco change event and Monaco BATCHES rapid typing. The number
    // of characters a single undo covers is therefore Monaco's business, not this history's.
    // Pinning it here would make the case fail on a Monaco upgrade without anything being wrong.
    // What IS pinned is the direction: undo removes held text, redo brings it back, and neither
    // touches Hypha.

    // Nothing reached Hypha: undo and redo are browser-side only.
    const state = await readState(page, modelId);
    expect(state.files['notes.txt'], 'undo and redo must not write to the model')
      .toBe('ORIGINAL-NOTES');
  });

  // A DELETE IS HELD TOO, which is the change kind the old string map could not express at all:
  // an absent key meant "unchanged", so there was nowhere to record a removal and the only way to
  // express one was to do it immediately.
  test('Deleting a file is held until Save, and the file list says so', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await signIn(page);
    created = await createThrowaway(page);
    const modelId = created.id;

    await goRoute(page, `/edit/${encodeURIComponent(modelId)}`);
    await expect(unchanged(page)).toBeVisible({ timeout: 60000 });

    // Delete keep.txt. The row's own Delete control, then whatever confirmation it raises.
    const row = page.locator('li, div').filter({ hasText: /^keep\.txt/ }).first();
    await row.getByRole('button', { name: /Delete file/i }).first().click();
    const confirmDelete = page.getByRole('button', { name: /^Delete$/ }).last();
    if (await confirmDelete.isVisible().catch(() => false)) await confirmDelete.click();

    // HELD: the published model still has the file. This is the assertion the whole change is
    // for, and it is read from Hypha rather than from the page.
    await page.waitForTimeout(2000);
    const whileHeld = await readState(page, modelId);
    expect(whileHeld.files['keep.txt'], 'a held delete must not reach the published model')
      .toBe('ORIGINAL-KEEP');

    // And it is VISIBLE as pending, because a delete that leaves the file listed with only a
    // status line reads as the button having done nothing.
    await expect(page.getByText(/removing/i).first())
      .toBeVisible({ timeout: 30000 });

    // Save carries it out.
    //
    // THE VALUE, NOT THE KEY. readState builds an entry for every name it looks for, so a deleted
    // file comes back as "HTTP 404" or an ERROR string rather than vanishing from the map. The
    // first version of this assertion asked whether the KEY was present, which is always true,
    // so it could never pass however well the delete worked. It failed for 120 seconds against a
    // delete that had in fact succeeded.
    await publishAndConfirm(page);
    await expect.poll(async () => (await readState(page, modelId)).files['keep.txt'], {
      message: 'Save removes the file from the published model',
      timeout: 120000,
    }).toMatch(/^(HTTP 40|ERROR)/);

    const after = await readState(page, modelId);
    expect(after.files['notes.txt'], 'and leaves the files it did not touch')
      .toBe('ORIGINAL-NOTES');
  });

  // A Save that fails halfway must leave the published version byte-identical.
  //
  // It cannot be reached by waiting for a bad network: the failure is injected by refusing one upload.
  //
  // TWO plain files are edited rather than a file and the descriptor, so the RDF validation gate
  // is not in the way. The plan uploads them in path order, keep.txt then notes.txt, so failing
  // the SECOND means that the FIRST has to be taken back.
  test('a Save that fails halfway leaves the published files byte-identical', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await signIn(page);
    created = await createThrowaway(page);
    const modelId = created.id;
    const before = await readState(page, modelId);
    expect(before.files['keep.txt']).toBe('ORIGINAL-KEEP');
    expect(before.files['notes.txt']).toBe('ORIGINAL-NOTES');

    await goRoute(page, `/edit/${encodeURIComponent(modelId)}`);
    await expect(unchanged(page)).toBeVisible({ timeout: 60000 });

    await page.getByText(/^keep\.txt/).first().click();
    await typeIntoEditor(page, 'KEEP-EDITED');
    await page.getByText(/^notes\.txt/).first().click();
    await typeIntoEditor(page, 'NOTES-EDITED');

    // REFUSE the upload of notes.txt. The presigned URL carries the file path, so the second
    // upload is the one aborted and the first has already landed by then.
    await page.route((url) => url.href.includes('notes.txt'), async (route) => {
      if (route.request().method() === 'PUT') return route.abort('failed');
      return route.fallback();
    });

    await publishAndConfirm(page);

    // Both published files are what they were.
    await expect.poll(async () => (await readState(page, modelId)).files['keep.txt'], {
      message: 'the file written before the failure is rolled back',
      timeout: 120000,
    }).toBe('ORIGINAL-KEEP');
    const after = await readState(page, modelId);
    expect(after.files['notes.txt'], 'and the file whose upload failed never changed')
      .toBe('ORIGINAL-NOTES');
    expect(after.versions, 'a failed save must not create a version')
      .toBe(before.versions);
  });

  // ADDING A FILE IS HELD TOO, and it is the change kind that carries the memory property: the
  // File is kept BY REFERENCE, so a multi-GB weight costs nothing to hold and is streamed at
  // Save. This case cannot weigh the tab, but it can prove the file is not written before Save.
  test('Adding a file is held until Save, then published', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await signIn(page);
    created = await createThrowaway(page);
    const modelId = created.id;

    /** Read one file from the PUBLISHED model, or the error that says it is not there. */
    const readOne = (name: string) => page.evaluate(async ({ id, file }) => {
      const am = (window as any).__hyphaStore.getState().artifactManager;
      try {
        const url = await am.get_file({ artifact_id: id, file_path: file, _rkwargs: true });
        const res = await fetch(url);
        return res.ok ? await res.text() : `HTTP ${res.status}`;
      } catch (err: any) {
        return `ERROR ${err?.message ?? err}`;
      }
    }, { id: modelId, file: name });

    expect(await readOne('extra.txt'), 'the file does not exist yet')
      .toMatch(/^(HTTP 40|ERROR)/);

    await goRoute(page, `/edit/${encodeURIComponent(modelId)}`);
    await expect(unchanged(page)).toBeVisible({ timeout: 60000 });

    await page.locator('input[type="file"][aria-label="Upload files"]').first().setInputFiles({
      name: 'extra.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('ADDED-IN-THE-BROWSER'),
    });

    // HELD: the published model still does not have it. This is the whole point of the change,
    // and it is read from Hypha rather than from the page.
    await expect(page.getByText(/^extra\.txt/).first()).toBeVisible({ timeout: 30000 });
    expect(await readOne('extra.txt'), 'an added file must not reach the model before Save')
      .toMatch(/^(HTTP 40|ERROR)/);

    await publishAndConfirm(page);
    await expect.poll(() => readOne('extra.txt'), {
      message: 'Save uploads the held file',
      timeout: 120000,
    }).toBe('ADDED-IN-THE-BROWSER');

    const after = await readState(page, modelId);
    expect(after.files['notes.txt'], 'and leaves the files it did not touch')
      .toBe('ORIGINAL-NOTES');
  });

  // Leaving with unsaved changes shows a real dialog with Publish,
  // Discard and Stay. The dialog used to say
  // "Save and leave", "Leave and discard" and "Keep editing". The tab-close half can only be the
  // browser's own prompt, which a test cannot assert, and that limit is documented rather than
  // worked around.
  test('Leaving with unsaved changes offers Publish, Discard and Stay, and Publish works', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await signIn(page);
    created = await createThrowaway(page);
    const modelId = created.id;

    await goRoute(page, `/edit/${encodeURIComponent(modelId)}`);
    await expect(unchanged(page)).toBeVisible({ timeout: 60000 });
    await page.getByText(/^notes\.txt/).first().click();
    await typeIntoEditor(page, 'LEAVING-WITH-THIS');

    // An in-app link, which is the route beforeunload cannot cover under a HashRouter.
    await page.getByRole('link', { name: /^Models$/ }).first().click();

    // ALL THREE CHOICES, asserted by role so prose mentioning the same words cannot satisfy it,
    // and by their own words.
    const leaveDialog = page.getByRole('alertdialog');
    await expect(leaveDialog.getByRole('button', { name: 'Stay', exact: true }))
      .toBeVisible({ timeout: 15000 });
    await expect(leaveDialog.getByRole('button', { name: 'Discard', exact: true })).toBeVisible();
    await expect(leaveDialog.getByRole('button', { name: 'Publish', exact: true })).toBeVisible();
    // THE WORDS THEY REPLACED, asserted ABSENT. A rename that left either label behind would pass
    // every assertion above, because the new ones would be there too.
    await expect(page.getByRole('button', { name: 'Save and leave' })).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Leave and discard' })).toHaveCount(0);
    expect(page.url(), 'the link must not have left the edit page').toContain('/edit/');

    // The edit is still only in the browser at this point.
    const whileHeld = await readState(page, modelId);
    expect(whileHeld.files['notes.txt'], 'nothing is written while the dialog is open')
      .toBe('ORIGINAL-NOTES');

    // PUBLISH: it confirms, it publishes, and THEN it leaves.
    //
    // THE CONFIRMATION STEP IN THE MIDDLE IS NOT A NUISANCE, it is the fault this case would
    // otherwise hide. Publish now returns as soon as the confirmation dialog is open, so the
    // leave dialog's old code, which awaited a publish and navigated on a true result, would
    // have left the page with the dialog still on screen and the edits still only in the browser.
    // Scoped to the leave dialog, because its Publish and the page's own are both named Publish.
    await leaveDialog.getByRole('button', { name: 'Publish', exact: true }).click();
    const confirm = page.locator('[data-testid="publish-version-confirm"]');
    await expect(confirm, 'the leave dialog must route through the same confirmation')
      .toBeVisible({ timeout: 30000 });
    // STILL NOTHING WRITTEN, with the confirmation on screen. This is the assertion that makes
    // "nothing is uploaded before you confirm" true of this route too, and not just of the
    // button on the page.
    expect((await readState(page, modelId)).files['notes.txt'],
      'the confirmation must not have published anything yet').toBe('ORIGINAL-NOTES');
    await confirm.click();
    await expect.poll(async () => (await readState(page, modelId)).files['notes.txt'], {
      message: 'Publish from the leave dialog publishes the held edit',
      timeout: 120000,
    }).toBe('LEAVING-WITH-THIS');
    await expect.poll(() => page.url(), {
      message: 'and then leaves the edit page',
      timeout: 60000,
    }).not.toContain('/edit/');
  });

  test('Publish works in one step, and Discard throws away only the unsaved edits',
    async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await signIn(page);
    created = await createThrowaway(page);
    const modelId = created.id;

    await goRoute(page, `/edit/${encodeURIComponent(modelId)}`);
    await expect(unchanged(page)).toBeVisible({ timeout: 60000 });

    // ---- SAVE CHANGES writes into the model and stays put
    await page.getByText(/^notes\.txt/).first().click();
    await typeIntoEditor(page, 'SAVED-IN-PLACE');
    await publishAndConfirm(page);
    await expect.poll(async () => (await readState(page, modelId)).files['notes.txt'], {
      message: 'Publish writes the edit into the model in place',
      timeout: 60000,
    }).toBe('SAVED-IN-PLACE');
    const afterSave = await readState(page, modelId);
    expect(afterSave.versions, 'a save must not add a version').toBe(created.versionsBefore);
    expect(afterSave.files['keep.txt'], 'a file nobody edited must not change')
      .toBe('ORIGINAL-KEEP');
    // SAVE LEAVES EDIT MODE NOW, because it commits. The old flow stayed put so the work could
    // be continued, which made sense when Save was a safety net rather than a publish. A browser
    // run found the fault that comes from committing WITHOUT leaving: staging ends, held mode
    // ends with it, and the next edit goes straight through to the published model with nothing
    // holding it back.
    await expect(unchanged(page),
      'a committing Publish returns to the published view').toBeVisible({ timeout: 60000 });

    // THE PAGE AFTERWARDS MUST NOT READ AS UNTOUCHED, which is the half of this that a file read
    // cannot check. The publish replaced the files of the version people are already using and
    // added no version, so the version number and its date are the same as before: everything a
    // user can see on the published page is identical unless something says otherwise. A
    // contributor who saw nothing change read that as the save not having worked, and filed it.
    //
    // The assertion is on the WORDS, not on a colour, and on two separate claims: that the
    // publish happened, and that the absence of a new version is expected rather than a symptom.
    const updated = page.getByTestId('published-last-updated');
    await expect(updated, 'the published view says when the model was last updated')
      .toBeVisible({ timeout: 60000 });
    await expect(updated, 'and says the publish was this one, not some earlier one')
      .toContainText(/your changes are published/i);
    await expect(updated, 'and says why no new version appeared')
      .toContainText(/no new version/i);

    // THE SECOND PUBLISH STEP IS GONE FROM THIS CASE, and the deletion is the point rather than a
    // tidy-up. It used to re-enter edit mode and press "Publish Changes" to commit what "Save
    // Changes" had staged, which was the flow with two
    // controls. There is one control now and it has already published, so a second press would
    // find nothing held and be told there is nothing to publish. Keeping the step would have
    // asserted the old shape while reading as a check on the new one.
    const published = await readState(page, modelId);
    expect(published.files['notes.txt'], 'the published model carries the edit')
      .toBe('SAVED-IN-PLACE');
    expect(published.files['keep.txt']).toBe('ORIGINAL-KEEP');
    expect(published.versions, 'publishing in place must not add a version')
      .toBe(created.versionsBefore);

    // ---- DISCARD CHANGES throws away the UNSAVED edits, and there is nothing else to undo
    //
    // THIS ASSERTION WAS INVERTED BY THE ONE-ACTION SAVE, and that is not a
    // regression. It used to press Save and then expect Discard to take the save BACK, which
    // worked while Save only staged: the artifact was still staged afterwards, so there was
    // something to roll back. Save now commits, so a save is a publish and a publish cannot be
    // undone from here. The design says exactly that: "Discard: clears the browser changes.
    // Nothing on Hypha to undo."
    //
    // So what Discard must do now is throw away the edits still held in the browser and leave
    // the published model on whatever the last Save published. A browser run confirmed the old
    // expectation can never pass against this behaviour, which is why it is rewritten rather
    // than retried.
    await expect(unchanged(page)).toBeVisible({ timeout: 60000 });
    await page.getByText(/^notes\.txt/).first().click();
    await typeIntoEditor(page, 'THIS-MUST-NOT-SURVIVE');

    // NOT SAVED. The edit is held in the browser, so the published model still carries the last
    // save. This read is the one that makes "held until Save" real rather than asserted.
    const whileHeld = await readState(page, modelId);
    expect(whileHeld.files['notes.txt'], 'an unsaved edit must not reach the published model')
      .toBe('SAVED-IN-PLACE');

    await page.getByRole('button', { name: 'Discard Changes', exact: true }).click();
    const confirm = page.getByRole('button', { name: /Discard/i }).last();
    if (await confirm.isVisible().catch(() => false)) await confirm.click();

    await expect.poll(async () => (await readState(page, modelId)).files['notes.txt'], {
      message: 'Discard leaves the published model on the last save',
      timeout: 120000,
    }).toBe('SAVED-IN-PLACE');
    const discarded = await readState(page, modelId);
    expect(discarded.files['keep.txt'], 'and leaves an untouched file alone')
      .toBe('ORIGINAL-KEEP');
    expect(discarded.versions, 'a discard must not add a version')
      .toBe(created.versionsBefore);
    await expect(unchanged(page),
      'discarding leaves edit mode').toBeVisible({ timeout: 60000 });
  });
  // Asserted in both directions: pressing Publish opens a
  // confirmation dialog before anything is uploaded, Cancel publishes nothing, and Confirm
  // publishes.
  //
  // CANCEL IS THE HALF WORTH THE RUN. A dialog that lists the changes and a Cancel that quietly
  // publishes anyway is worse than no dialog, because the user has been told they had a choice.
  // And a Cancel case can only pass for the right reason if the SAME test then publishes for
  // real: otherwise a build where Publish is broken outright, or where the model was never
  // editable, passes the Cancel assertion perfectly.
  test('Publish asks first: Cancel publishes nothing, Confirm publishes', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await signIn(page);
    created = await createThrowaway(page);
    const modelId = created.id;

    await goRoute(page, `/edit/${encodeURIComponent(modelId)}`);
    await expect(unchanged(page)).toBeVisible({ timeout: 60000 });
    await page.getByText(/^notes\.txt/).first().click();
    await typeIntoEditor(page, 'CONFIRMED-PUBLISH');

    // ---- Publish opens the dialog, and the dialog says what it must say
    await page.getByRole('button', { name: 'Publish', exact: true }).click();
    const dialog = page.locator('[data-testid="publish-confirm-dialog"]');
    await expect(dialog).toBeVisible({ timeout: 60000 });
    // THE CHANGE LIST, naming the file. Asserted on the list's own container rather than on the
    // page, so prose elsewhere that happens to mention the file cannot satisfy it.
    const changes = page.locator('[data-testid="publish-changes-list"]');
    await expect(page.getByTestId('review-summary')).toContainText('1 file changed');
    await expect(changes).toContainText('notes.txt');
    await expect(page.locator('[data-testid="publish-no-undo"]'))
      .toContainText('cannot be undone from this page');

    // ---- NOTHING IS UPLOADED WHILE IT IS OPEN
    expect((await readState(page, modelId)).files['notes.txt'],
      'the dialog must open before anything is uploaded').toBe('ORIGINAL-NOTES');

    // ---- CANCEL PUBLISHES NOTHING
    //
    // THE ORDER HERE IS THE WHOLE ASSERTION, and the first version of this block got it wrong in
    // a way a mutation exposed. It clicked Cancel and read the model immediately. A build where
    // Cancel published anyway still passed that read, because an upload takes a second or two and
    // the read happened first: the case went red much later, inside the confirm step, which reads
    // as a broken confirm rather than as a Cancel that published.
    //
    // "Nothing was published" is a claim about a stretch of time, not about an instant, so it is
    // asserted over one: first the observable return to editing, which costs real time, and then
    // the model read REPEATEDLY. A publish in flight has to show up in one of those reads.
    await page.locator('[data-testid="publish-version-cancel"]').click();
    await expect(dialog).toHaveCount(0);

    // BACK TO EDITING WITH THE CHANGES KEPT, 
    // the half that a Cancel which simply threw the edits away would fail.
    await expect(page.getByRole('button', { name: 'Publish', exact: true }))
      .toBeVisible({ timeout: 30000 });
    await expectEditorText(page, 'CONFIRMED-PUBLISH',
      'Cancel must return to editing with the changes kept');

    for (let attempt = 1; attempt <= 6; attempt += 1) {
      const afterCancel = await readState(page, modelId);
      expect(afterCancel.files['notes.txt'],
        `Cancel must publish nothing (read ${attempt} of 6)`).toBe('ORIGINAL-NOTES');
      expect(afterCancel.versions,
        `and must not create a version (read ${attempt} of 6)`).toBe(created.versionsBefore);
      await page.waitForTimeout(2000);
    }

    // ---- CONFIRM PUBLISHES. This is also the control for the Cancel assertion above: it shows
    // the same edit, on the same model, in the same run, really can be published.
    await publishAndConfirm(page);
    await expect.poll(async () => (await readState(page, modelId)).files['notes.txt'], {
      message: 'Confirm publishes the held edit',
      timeout: 120000,
    }).toBe('CONFIRMED-PUBLISH');
    const afterConfirm = await readState(page, modelId);
    expect(afterConfirm.versions, 'an in-place publish must not add a version')
      .toBe(created.versionsBefore);
    expect(afterConfirm.files['keep.txt'], 'and leaves an untouched file alone')
      .toBe('ORIGINAL-KEEP');
  });

  test('Opening the page writes NOTHING to Hypha, and an abandoned edit leaves no staged model', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await signIn(page);
    created = await createThrowaway(page);

    // The staging session, read the only way it is visible: a default read reports staging null by
    // backend design, so this has to be a stage=true read.
    const stagingState = async () =>
      page.evaluate(async (artifactId) => {
        const am = (window as any).__hyphaStore.getState().artifactManager;
        const a = await am.read({ artifact_id: artifactId, stage: true, _rkwargs: true });
        return a.staging ? 'open' : 'null';
        // `created!` and not `created`, for the same reason as the poll further up this file:
        // `created` is a `let` that each test assigns, and capturing it in a closure loses the
        // narrowing the assignment gave. The assertion is safe because this helper is only ever
        // called after `createThrowaway` has returned, in the body of the same test.
      }, created!.id);

    expect(await stagingState(), 'the fixture must start with no staging session').toBe('null');

    await goRoute(page, `/edit/${encodeURIComponent(created.id)}`);
    const editButton = unchanged(page);
    await expect(editButton).toBeVisible({ timeout: 60000 });
    
    // Nothing typed. This is the whole case: the cheapest possible visit.

    // Read it several times. "Nothing was written" is a claim about a stretch of time, and a single
    // read taken immediately after the click can land before a write that is still in flight.
    for (let attempt = 1; attempt <= 5; attempt += 1) {
      expect(
        await stagingState(),
        `Opening the page must open no staging session (read ${attempt} of 5)`,
      ).toBe('null');
      await page.waitForTimeout(1500);
    }

    // And it must still be null after the tab is gone, which is the form the complaint took: an
    // abandoned edit leaving a staged model behind for ever, because nothing closes it.
    const second = await page.context().newPage();
    await second.goto(BASE_URL);
    await second.waitForFunction(() => !!(window as any).__hyphaStore, null, { timeout: 60000 });
    await second.evaluate(
      async ({ serverUrl, token }) => {
        await (window as any).__hyphaStore.getState().connect({ server_url: serverUrl, token });
      },
      { serverUrl: SERVER_URL, token: TOKEN },
    );
    await page.close();
    const afterClose = await second.evaluate(async (artifactId) => {
      const am = (window as any).__hyphaStore.getState().artifactManager;
      const a = await am.read({ artifact_id: artifactId, stage: true, _rkwargs: true });
      return a.staging ? 'open' : 'null';
    }, created.id);
    expect(afterClose, 'closing the tab must leave no staged model behind').toBe('null');
  });

  test('Discard makes no Hypha call when there is nothing staged to discard', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await signIn(page);
    created = await createThrowaway(page);

    await goRoute(page, `/edit/${encodeURIComponent(created.id)}`);
    const editButton = unchanged(page);
    await expect(editButton).toBeVisible({ timeout: 60000 });
    

    // OPEN A FILE FIRST, and a non-RDF one. Nothing is selected on arrival, and the editor only
    // mounts for the selected file. rdf.yaml would not do either: it opens in the Simple RDF Form,
    // and Monaco appears only behind "Advanced RDF Editor". Without this the case failed waiting
    // for `.monaco-editor` on a page that was otherwise perfectly in edit mode, which reads as a
    // broken editor rather than as a test that never opened anything.
    await page.getByText(/^notes\.txt/).first().click();

    // Hold an edit, so Discard has something to throw away and the case is not vacuous.
    await typeIntoEditor(page, 'DISCARD-ME');
    await expectEditorText(page, 'DISCARD-ME', 'the edit must be held before Discard is pressed');

    // WRAP the store's artifact manager and record every method actually invoked. Recording the
    // calls rather than asserting on one named method is what makes this able to fail: a future
    // change that writes through some OTHER call would pass a check for `discard` alone.
    await page.evaluate(() => {
      const store = (window as any).__hyphaStore;
      const state = store.getState();
      const real = state.artifactManager;
      (window as any).__calls = [];
      const spy = new Proxy(real, {
        get(target, prop) {
          const value = (target as any)[prop];
          if (typeof value !== 'function') return value;
          return (...args: any[]) => {
            (window as any).__calls.push(String(prop));
            return value.apply(target, args);
          };
        },
      });
      store.setState({ artifactManager: spy });
    });
    // Prove the spy is live before trusting its silence: a wrapper that is not installed records
    // nothing, and "no calls" would then be the same bytes as a passing assertion.
    const probe = await page.evaluate(async (artifactId) => {
      const am = (window as any).__hyphaStore.getState().artifactManager;
      await am.read({ artifact_id: artifactId, _rkwargs: true });
      return (window as any).__calls.slice();
    }, created.id);
    expect(probe, 'the spy must record a call it really saw, or its silence means nothing').toContain('read');
    await page.evaluate(() => { (window as any).__calls = []; });

    await page.getByRole('button', { name: /^Discard/ }).click();
    // The confirmation, which is a local dialog and must not call anything either.
    const confirmDiscard = page.getByRole('button', { name: /^(Discard|Discard Changes)$/ }).last();
    await expect(page.getByText('Discard your changes?')).toBeVisible({ timeout: 30000 });
    await confirmDiscard.click();
    await expect(editButton, 'Discard must return to the published view').toBeVisible({ timeout: 60000 });

    const calls = await page.evaluate(() => (window as any).__calls.slice());
    // Reads are allowed: returning to the published view reloads it. A WRITE is not.
    const writes = calls.filter((c: string) =>
      ['discard', 'commit', 'edit', 'put_file', 'remove_file', 'delete'].includes(c),
    );
    expect(writes, `Discard must make no Hypha write; calls recorded: ${JSON.stringify(calls)}`).toEqual([]);

    // And the held edit is really gone, so the no-call result is not a Discard that did nothing.
    const after = await readState(page, created.id);
    expect(after.files['notes.txt'], 'the published file is untouched').toBe('ORIGINAL-NOTES');
    await goRoute(page, `/edit/${encodeURIComponent(created.id)}`);
    await expect(editButton).toBeVisible({ timeout: 60000 });
    await expect(
      page.getByRole('button', { name: 'Publish', exact: true }),
      'and the page is out of edit mode, so there is nothing left to publish',
    ).toHaveCount(0);
  });

  /** The published yaml and the model's record, as anybody would read them. */
  const readPublished = (page: Page, id: string) => page.evaluate(async (artifact_id) => {
    const am = (window as any).__hyphaStore.getState().artifactManager;
    const { manifest } = await am.read({ artifact_id, _rkwargs: true });
    const url = await am.get_file({ artifact_id, file_path: 'rdf.yaml', _rkwargs: true });
    return { manifest, yaml: await (await fetch(url)).text() };
  }, id);

  const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

  test('publishing brings the checksum and the name into the yaml and the record', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await signIn(page);
    created = await createThrowaway(page);
    const modelId = created.id;
    const yamlNow = (name: string, checksum: string) => [
      `id: ${modelId.split('/').pop()}`, `name: ${name}`, 'type: generic',
      'documentation:', '  source: keep.txt', `  sha256: ${checksum}`, '',
    ].join('\n');
    await page.evaluate(async ({ artifact_id, body }) => {
      const am = (window as any).__hyphaStore.getState().artifactManager;
      await am.edit({ artifact_id, stage: true, _rkwargs: true });
      const url = await am.put_file({ artifact_id, file_path: 'rdf.yaml', _rkwargs: true });
      await fetch(url, { method: 'PUT', body });
      await am.commit({ artifact_id, _rkwargs: true });
    }, { artifact_id: modelId, body: yamlNow('as it was', sha256('ORIGINAL-KEEP')) });

    await goRoute(page, `/edit/${encodeURIComponent(modelId)}`);
    const start = unchanged(page);
    await expect(start).toBeVisible({ timeout: 60000 });
    await page.getByText(/^keep\.txt/).first().click({ timeout: 60000 });
    await typeIntoEditor(page, 'KEEP-CHANGED');
    await publishAndConfirm(page);
    await expect.poll(async () => (await readState(page, modelId)).files['keep.txt'], { timeout: 120000 })
      .toBe('KEEP-CHANGED');
    await expect(start).toBeVisible({ timeout: 60000 });
    const first = await readPublished(page, modelId);
    expect(first.yaml, 'the yaml has the checksum of the new text').toContain(sha256('KEEP-CHANGED'));
    expect(first.manifest.documentation.sha256).toBe(sha256('KEEP-CHANGED'));
    expect(first.manifest.file_sha256['keep.txt']).toBe(sha256('KEEP-CHANGED'));

    await expect(start).toBeVisible({ timeout: 60000 });
    await page.getByText(/^rdf\.yaml/).first().click({ timeout: 60000 });
    await page.getByRole('button', { name: 'Advanced RDF Editor' }).first().click({ timeout: 60000 });
    const editor = page.locator('.monaco-editor .view-lines').first();
    await expect(editor).toContainText('name', { timeout: 60000 });
    await editor.getByText('name', { exact: true }).first().click();
    await page.keyboard.press('End');
    await page.keyboard.type(' and now renamed');
    await publishAndConfirm(page);
    await expect.poll(async () => (await readPublished(page, modelId)).manifest.name, {
      message: 'the site shows the name from the record', timeout: 120000,
    }).toBe('as it was and now renamed');
    expect((await readPublished(page, modelId)).yaml).toContain('as it was and now renamed');
  });

  test('while a publish runs nothing else can be started or typed, and a lost connection does not end it', async ({ page }) => {
    const large = path.join(mkdtempSync(path.join(tmpdir(), 'edit-large-')), 'large.bin');
    writeFileSync(large, Buffer.alloc(70 * 1024 * 1024, 7));
    try {
      await page.setViewportSize(DESKTOP);
      await signIn(page);
      created = await createThrowaway(page);
      const modelId = created.id;
      await goRoute(page, `/edit/${encodeURIComponent(modelId)}`);
      await expect(unchanged(page)).toBeVisible({ timeout: 60000 });
      await page.locator('input[type="file"][aria-label="Upload files"]').first().setInputFiles(large);
      await page.getByText(/^notes\.txt/).first().click({ timeout: 60000 });
      await typeIntoEditor(page, 'SENT');

      let letGo = () => {};
      const held = new Promise<void>((resolve) => { letGo = resolve; });
      let waiting = false;
      await page.route((url) => url.pathname.endsWith('/notes.txt'), async (route) => {
        if (route.request().method() === 'PUT') { waiting = true; await held; }
        await route.continue();
      });
      await publishAndConfirm(page);
      await expect.poll(() => waiting, { timeout: 180000 }).toBe(true);
      await page.waitForTimeout(4000);
      await expect(page.getByRole('button', { name: 'Publishing...', exact: true })).toBeDisabled();
      await expect(page.getByRole('button', { name: 'Discard Changes' })).toBeDisabled();
      await page.locator('.monaco-editor').first().click();
      await page.keyboard.type(' LATE');
      await expectEditorText(page, 'SENT', 'typing is closed while the publish runs');
      // The connection drops and comes back, as it does during a long upload. The page then has a new
      // one, and everything that still uses the old one fails.
      await page.evaluate(() => {
        const store = (window as any).__hyphaStore;
        const old = store.getState().artifactManager;
        store.setState({ artifactManager: { ...old } });
        Object.keys(old).filter((name) => typeof old[name] === 'function').forEach((name) => {
          old[name] = () => Promise.reject(new Error('Connection is closed'));
        });
      });
      letGo();

      await expect.poll(async () => (await readState(page, modelId)).files['notes.txt'], { timeout: 120000 }).toBe('SENT');
      const size = await page.evaluate(async (artifact_id) => {
        const am = (window as any).__hyphaStore.getState().artifactManager;
        return (await am.list_files({ artifact_id, _rkwargs: true })).find((f: any) => f.name === 'large.bin')?.size;
      }, modelId);
      expect(size).toBe(70 * 1024 * 1024);
    } finally {
      rmSync(path.dirname(large), { recursive: true, force: true });
    }
  });

  test('new weights ask for a new version, and one publish makes it with every other file', async ({ page }) => {
    await page.setViewportSize(DESKTOP);
    await signIn(page);
    created = await createThrowaway(page);
    const modelId = created.id;
    const yamlOf = (version: string) => [
      `id: ${modelId.split('/').pop()}`, 'name: made by a test', 'type: generic', `version: ${version}`,
      'weights:', '  onnx:', '    source: weights.onnx', '',
    ].join('\n');
    await page.evaluate(async ({ artifact_id, body }) => {
      const am = (window as any).__hyphaStore.getState().artifactManager;
      const { manifest } = await am.read({ artifact_id, _rkwargs: true });
      const weights = { onnx: { source: 'weights.onnx' } };
      await am.edit({ artifact_id, manifest: { ...manifest, version: '1.0.0', weights }, stage: true, _rkwargs: true });
      for (const [file_path, text] of [['rdf.yaml', body], ['weights.onnx', 'WEIGHTS-1'], ['folder/deep.txt', 'DEEP']]) {
        await fetch(await am.put_file({ artifact_id, file_path, _rkwargs: true }), { method: 'PUT', body: text });
      }
      await am.commit({ artifact_id, _rkwargs: true });
    }, { artifact_id: modelId, body: yamlOf('1.0.0') });

    const read = (file_path: string, version?: string) => page.evaluate(async (args) => {
      const am = (window as any).__hyphaStore.getState().artifactManager;
      return am.get_file({ ...args, _rkwargs: true }).then((url: string) => fetch(url)).then((r: Response) => r.text())
        .catch(() => 'not there');
    }, { artifact_id: modelId, file_path, ...(version ? { version } : {}) });
    const versions = () => page.evaluate(async (artifact_id) => {
      const am = (window as any).__hyphaStore.getState().artifactManager;
      return (await am.read({ artifact_id, _rkwargs: true })).versions.map((v: any) => String(v.version));
    }, modelId);
    const [before] = await versions();

    await goRoute(page, `/edit/${encodeURIComponent(modelId)}`);
    const start = unchanged(page);
    await expect(start).toBeVisible({ timeout: 60000 });
    await page.locator('input[type="file"][aria-label="Upload files"]').first()
      .setInputFiles({ name: 'weights.onnx', mimeType: '', buffer: Buffer.from('WEIGHTS-2') });
    // The page asks before a file is replaced.
    await page.getByRole('button', { name: /overwrite|replace/i }).first().click({ timeout: 30000 });

    // Without another version nothing can be published.
    await page.getByRole('button', { name: 'Publish', exact: true }).click();
    await expect(page.getByTestId('publish-confirm-dialog')).toContainText('needs a higher version number', { timeout: 60000 });
    await expect(page.getByTestId('publish-version-confirm')).toBeDisabled();
    await page.getByTestId('publish-version-cancel').click();

    await page.getByText(/^rdf\.yaml/).first().click({ timeout: 60000 });
    await page.getByRole('button', { name: 'Advanced RDF Editor' }).first().click({ timeout: 60000 });
    const editor = page.locator('.monaco-editor .view-lines').first();
    await editor.getByText('1.0.0').first().click({ timeout: 60000 });
    await page.keyboard.press('End');
    await page.keyboard.type('1');
    await publishAndConfirm(page);

    await expect.poll(versions, { timeout: 180000 }).toEqual([before, '1.0.01']);
    expect(await read('weights.onnx')).toBe('WEIGHTS-2');
    expect(await read('weights.onnx', before), 'the version people have cited stays as it was').toBe('WEIGHTS-1');
    expect(await read('keep.txt')).toBe('ORIGINAL-KEEP');
    expect(await read('folder/deep.txt'), 'a file in a folder comes along').toBe('DEEP');
    await expect(start, 'edit mode is over').toBeVisible({ timeout: 60000 });
  });
});
