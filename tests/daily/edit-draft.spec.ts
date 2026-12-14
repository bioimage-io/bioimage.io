import { test, expect, Page } from '@playwright/test';
import { signIn } from './live';
import { ensureDraft, readDraft, draftEditUrl, DRAFT_ALIAS } from './draft';

/**
 * The two checks that need something writable: editing an artifact, and testing one through the
 * BioEngine. Both act on the one reusable draft in `bioimage-io/edit-tests` and on nothing else.
 * See `draft.ts` for why that draft is reused rather than made fresh each run.
 *
 * Serial, and in this order. The edit check leaves a known name in the manifest, and the test
 * check runs against whatever the editor last saved, so running them together also shows that a
 * saved edit is what the runner is handed.
 */
test.describe.configure({ mode: 'serial' });

/**
 * The editor's name field for the artifact itself.
 *
 * MUI generates the input id per render, so the label is the handle, and "Name *" is not unique:
 * each author in the form carries one too. Measured: two matches, the artifact's first. Rather
 * than trusting that order, every caller goes through `openEditor`, which asserts this field
 * already holds the name the artifact store reports. A reordering of the form then fails on that
 * assertion, loudly, instead of quietly editing an author.
 */
function nameField(page: Page) {
  return page.getByLabel('Name *', { exact: true }).first();
}

/** Open the editor on the fixture draft and return the name the store currently reports. */
async function openEditor(page: Page): Promise<string> {
  const stored = await readDraft();
  const storedName = stored?.manifest?.name;
  expect(typeof storedName).toBe('string');

  await signIn(page);
  await page.goto(draftEditUrl(), { waitUntil: 'domcontentloaded' });
  // The editor shell paints before the manifest arrives, and the form after that again, so wait
  // for the form rather than for the page.
  await expect(page.getByText('Basic Information')).toBeVisible({ timeout: 90000 });
  await expect(nameField(page)).toHaveValue(storedName, { timeout: 30000 });
  return storedName;
}

test('an edit to a draft survives a save and a reload', async ({ page }) => {
  await ensureDraft();
  await openEditor(page);

  // A value that is new on every run, so a pass cannot come from a previous run's leftovers.
  const edited = `Daily check: edited ${Date.now()}`;
  await nameField(page).fill(edited);
  await expect(nameField(page)).toHaveValue(edited);

  const save = page.getByRole('button', { name: 'Save', exact: true });
  await expect(save).toBeEnabled();
  await save.click();

  // Wait for the edit to reach the artifact store, which is the record the rest of the site
  // reads. Saving is asynchronous (an upload of the file, then an edit of the manifest), so a
  // reload fired straight after the click raced it and read the old name back: measured, and it
  // read exactly like an edit that was never kept.
  await expect
    .poll(async () => (await readDraft())?.manifest?.name, { timeout: 120000, intervals: [2000] })
    .toBe(edited);

  // Then the reload, which is the half a person sees. A value still sitting in the form proves
  // only that the form kept it.
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByText('Basic Information')).toBeVisible({ timeout: 90000 });
  await expect(nameField(page)).toHaveValue(edited, { timeout: 30000 });
});

/**
 * Commit and Discard belong to the update flow, which the editor offers only for an artifact
 * that already has a published version. This draft has none, so neither control is on the page,
 * and that is asserted rather than assumed: a Discard that appeared here would be reachable on
 * a draft, and the site deliberately keeps it out of reach.
 *
 * Discard is disabled site-wide anyway, pending a backend fix: discarding an in-place staged
 * edit deletes the edited files from the committed version without restoring them. The suite
 * therefore cannot exercise a real discard at all, which is recorded on the tracking item rather
 * than papered over with a check that passes for the wrong reason.
 */
test('a draft offers no commit or discard control', async ({ page }) => {
  await openEditor(page);
  await expect(page.getByRole('button', { name: 'Commit', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Discard', exact: true })).toHaveCount(0);
  // What it does offer instead.
  await expect(page.getByRole('button', { name: /Review . Publish/ })).toBeVisible();
});

test('a BioEngine test run on a draft produces a report', async ({ page }) => {
  test.setTimeout(900000);
  await openEditor(page);

  await page.getByRole('button', { name: 'Test Model' }).click();
  const dialog = page.locator('[role="dialog"]').filter({ hasText: 'Run Model Test' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Run Test' }).click();

  // The run reports per-step progress: model download, environment setup, then the run itself,
  // each able to queue behind other work on the cluster. Wait on the dialog's own TERMINAL TITLE
  // rather than on any one step, and allow a real queue.
  //
  // The title is the end state and the only text that says the run is over: `getDialogTitle` in
  // TestDetailsDialog.tsx returns "Model Testing in Progress", then "Model Test Complete", or
  // "Model Test Cancelled". Cancelled is matched here ON PURPOSE, so a cancelled run fails in
  // seconds on the assertion below instead of sitting out the whole timeout. An earlier version
  // of this check waited for the words "test passed" or "test completed", which this dialog never
  // writes: measured 2026-12-14, the run itself finished in 98s and the check then waited 14
  // minutes for text that does not exist anywhere in the component.
  const terminalTitle = page.getByRole('heading', { name: /Model Test (Complete|Cancelled)/i });
  await expect(terminalTitle.first()).toBeVisible({ timeout: 840000 });
  await expect(page.getByRole('heading', { name: /Model Test Cancelled/i })).toHaveCount(0);

  const timeline = (await page.locator('[role="dialog"]').innerText()).replace(/\s+/g, ' ');
  console.log(`timeline on screen: ${timeline.slice(0, 600)}`);
  // The run really ran, rather than the dialog reaching its end state with everything skipped.
  expect(timeline).toMatch(/Running/i);
  expect(timeline).toMatch(/\d+(\.\d+)?s/);

  // AND THE RUN IS THIS RUN. Measured 2026-12-14: the whole case can finish in 9.6s because the
  // runner answers with a stored report, and the report then carries an hour-old "Tested at".
  // Without this, a runner that stopped running anything and only ever replayed yesterday's
  // report would keep this check green. The timeline's own "Test started" clock is the one thing
  // on screen that belongs to THIS attempt.
  //
  // Both times are read in the PAGE, so they share a clock, a timezone and a locale; comparing a
  // browser-rendered local time against the node process's would be a different bug every time
  // the two disagree.
  const started = timeline.match(/Test started (\d{1,2}:\d{2}:\d{2}(?:\s?[AP]M)?)/i);
  expect(started, `no "Test started" time in the timeline: ${timeline.slice(0, 200)}`).not.toBeNull();
  const nowOnPage = await page.evaluate(() => new Date().toLocaleTimeString());
  const seconds = (t: string) => {
    const [, hh, mm, ss, ap] = t.trim().match(/(\d{1,2}):(\d{2}):(\d{2})\s*([AP]M)?/i) || [];
    let h = Number(hh);
    if (ap && /pm/i.test(ap) && h !== 12) h += 12;
    if (ap && /am/i.test(ap) && h === 12) h = 0;
    return h * 3600 + Number(mm) * 60 + Number(ss);
  };
  const age = (seconds(nowOnPage) - seconds(started![1]) + 86400) % 86400;
  console.log(`run started ${age}s ago (started ${started![1]}, now ${nowOnPage})`);
  expect(age).toBeLessThan(1800);

  // A REPORT, which is what this case is named for: the button only renders once a result exists
  // (`runFinished` requires `data`), and opening it swaps the dialog to the stored report.
  await page.getByRole('button', { name: /View Test Report/i }).click();
  await expect(page.getByRole('heading', { name: /Test Report Details/i }).first()).toBeVisible({
    timeout: 60000,
  });
  const report = (await page.locator('[role="dialog"]').innerText()).replace(/\s+/g, ' ');
  console.log(`report on screen: ${report.slice(0, 600)}`);
  expect(report).toMatch(/passed|failed|Test Details|bioimageio\.core/i);
  // WHAT THIS DOES NOT PROVE, so that nobody reads more into a green than is there. The runner
  // answers a repeat request from its cache: measured 2026-12-14, a second attempt reached the
  // terminal state in about 10s and the report it opened still carried the FIRST run's "Tested
  // at" an hour earlier, while the timeline's own clock said the attempt had just started. So a
  // green here says the chain from the editor through a run request to a stored report works; it
  // says the GPU ran only when the cache was cold, which is what the first run of the day sees.
  // The report's own timestamp is deliberately NOT asserted to be fresh: that would be red on
  // every cached answer, which is the normal case.
  expect(DRAFT_ALIAS).toBeTruthy();
});
