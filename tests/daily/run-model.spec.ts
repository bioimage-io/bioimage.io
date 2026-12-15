/**
 * What this file covers, and the regression that prompted this suite: running a model from its
 * own page produced no output, because the runner began delivering large results as a download URL
 * and the page read the array fields off the URL string.
 *
 * SIDE EFFECTS: one GPU inference, which is the single most expensive thing this suite does and
 * one of the two the budget allows. It writes NOTHING. The model is published, so this spec
 * never touches its record or its test report, and asserts that it did not: a failed daily run
 * must not lower a public score, because the grid is ordered by it.
 */
import { test, expect } from '@playwright/test';
import { LIVE, signIn } from './live';

/** A long-published model with a sample image, used because it is the one the defect was found on. */
const MODEL = 'affable-shark';

/** Read a published record's last_modified, as an outsider, to prove the run changed nothing. */
async function lastModified(page: import('@playwright/test').Page, nickname: string) {
  return page.evaluate(async (n) => {
    const r = await fetch(`https://hypha.aicell.io/bioimage-io/artifacts/${n}`);
    if (!r.ok) return { status: r.status, last_modified: null as number | null };
    const j = await r.json();
    return { status: r.status, last_modified: j?.last_modified ?? null };
  }, nickname);
}

test('a model run on the model page produces output', async ({ page }) => {
  // A real inference over a real network, so the ceiling is high on purpose. A tight timeout
  // here produces failures that say nothing about the site.
  test.setTimeout(1200000);

  const consoleLines: string[] = [];
  page.on('console', (m) => consoleLines.push(m.text()));

  // Signed in BEFORE the first paint. Test Run Model is disabled for an anonymous visitor, so
  // without this the check fails on a disabled control and reports nothing about the run.
  await signIn(page);

  await page.goto(`${LIVE}/#/artifacts/${MODEL}`, { waitUntil: 'domcontentloaded' });

  // BEFORE. Taken through the browser and from the public read path, which is the same view a
  // visitor has, so the comparison at the end is like for like.
  const before = await lastModified(page, MODEL);
  expect(before.status, 'the published record could not be read before the run').toBe(200);

  const runButton = page.getByRole('button', { name: /Test Run Model/ });
  await expect(runButton).toBeVisible({ timeout: 60000 });
  // ENABLED, waited for as its own condition. It starts disabled while the sign-in resumes, and
  // clicking straight away times out on a disabled control, which reads as a broken button.
  await expect(runButton, 'Test Run Model never became usable for a signed-in visitor')
    .toBeEnabled({ timeout: 120000 });
  await runButton.click();

  // THE SAMPLE IMAGE MUST BE LOADED FIRST, and this is not a convenience step.
  //
  // Pressing Run Model with no input loaded does not fail: the runner spins with "Running the
  // model..." and never stops, with no message and no way back. Measured here twice, at a 420 s
  // and then a 900 s ceiling, while a spec that loads the sample first completed the same run
  // against the same site in 27.9 s. So a check that skips this step does not test the run at
  // all, it reproduces a separate open defect and reports it as a broken model runner.
  //
  // The model carries its own sample, so nothing is uploaded and no file leaves the machine.
  const loadSample = page.getByRole('button', { name: 'Load Sample Image' });
  await expect(loadSample).toBeEnabled({ timeout: 240000 });
  await loadSample.click();
  await expect(
    page.getByText(/input loaded successfully/i),
    'the sample image never loaded, so the run below would have had no input',
  ).toBeVisible({ timeout: 120000 });

  const start = page.getByRole('button', { name: /^Run Model$/ });
  await expect(start).toBeEnabled({ timeout: 180000 });
  await start.click();

  // THE CLAUSE: the run completes and the output reaches the viewer. Both are asserted, because
  // the defect produced a run that reported completion paths while the output was undefined.
  await expect(page.getByText(/Model execution completed successfully/i))
    .toBeVisible({ timeout: 900000 });
  await expect(page.getByText(/Failed to run the model/i)).toHaveCount(0);

  // The shape the page logged, which is where the defect showed: it read `undefined` off a
  // string. Asserted on the log rather than on pixels, because "an image appeared" is not
  // something a headless run can judge, and the shape is what was wrong.
  const shapeLines = consoleLines.filter((l) => /Output tile shape/i.test(l));
  expect(shapeLines.length, 'the page never logged an output shape').toBeGreaterThan(0);
  for (const line of shapeLines) {
    expect(line, 'the output shape came back undefined, which is the regression')
      .not.toMatch(/undefined/);
  }
  expect(
    consoleLines.some((l) => /Output image shape after processing/i.test(l)),
    'the output was never handed to the viewer',
  ).toBe(true);

  // AFTER. The run must not have touched the published record. This is the side-effect audit
  // for the most dangerous thing in the suite, run in the same test rather than separately, so
  // it cannot be forgotten or attributed to a different run.
  const after = await lastModified(page, MODEL);
  expect(after.status).toBe(200);
  expect(after.last_modified, `published record changed: ${before.last_modified} -> ${after.last_modified}`)
    .toBe(before.last_modified);
});
