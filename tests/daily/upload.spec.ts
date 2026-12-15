/**
 * What this file covers: the upload page accepts a package and validates it.
 *
 * SIDE EFFECTS: none. This NEVER submits.
 *
 * The budget allows writes only in the `bioimage-io/edit-tests` collection, and the upload page
 * cannot target it: the create call names `bioimage-io/bioimage.io` as the parent outright, with
 * no way to choose another collection from the page. So, exactly as the task says to in that
 * case, this check stops at the line before submit. Going further would create a staged draft in
 * the main collection, which reviewers would then see in their queue every single day.
 *
 * What is checked is therefore everything up to and including the verdict: that files can be
 * selected and are listed, that validation runs and reaches a decision BOTH WAYS, and that the
 * control which would upload stays unusable until validation has passed.
 *
 * Both directions matter, and the refusal alone is the weaker half. A validator that refuses
 * everything, because its Python environment failed to load or its service is down, satisfies a
 * refusal-only check perfectly. The second case below therefore feeds a package that really is
 * valid and asserts that it PASSES. Nothing in either case submits: the passing case stops at the
 * line before Upload, which is where the budget, not the validator, puts the limit.
 */
import { test, expect, Page } from '@playwright/test';
import { LIVE, signIn } from './live';
import { draftManifest, yamlFor } from './draft';

const BAD_RDF = `name: daily check, deliberately invalid
type: model
# No weights, no inputs, no outputs, no authors: this must NOT validate.
`;

/**
 * Separate "the validator refused this package" from "there was no validator".
 *
 * The page renders the SAME "❌ Validation Failed" heading for both, and puts the reason in the
 * Details paragraph underneath. So a backend outage reads, to every assertion below, as the site
 * refusing a package it should have accepted. Measured on production while this check was being
 * written: three consecutive runs, two of which came back
 *
 *   Validation Failed / Details / No model-runner service is currently available.
 *   Both KTH and deNBI failed to respond.
 *
 * while the KTH model-runner answered get_status over HTTP in 36 ms. Without this, the first run
 * reported "the refusal does not name the field it is refusing on, so the manifest may not have
 * been read" and the second "a valid package did not pass validation, so the validator may be
 * refusing everything". Both accuse the upload page. Neither was about the upload page.
 *
 * Call it after a verdict is on screen and BEFORE asserting anything about the verdict's content.
 * It is a hard failure rather than a skip on purpose: a validator the site cannot reach is a real
 * outage that someone should see, and the wording is what tells the daily runner to label the run
 * backend rather than site.
 */
async function assertValidatorWasReachable(page: Page) {
  const unavailable = page.getByText(/No model-runner service is currently available/i);
  await expect(
    unavailable,
    'BACKEND, NOT THE SITE. The upload page reached its validator and the validator had no '
      + 'model-runner to use, so it answered "Validation Failed" for a reason that has nothing to '
      + 'do with the package or with this page. Check the model-runner deployment before reading '
      + 'any other assertion in this spec.',
  ).toHaveCount(0);
}

test('the upload page lists chosen files and validation reaches a verdict', async ({ page }) => {
  test.setTimeout(300000);

  await signIn(page);
  await page.goto(`${LIVE}/#/upload`, { waitUntil: 'domcontentloaded' });

  // The page advertises the agent route to contributors, which is also the served skill this
  // suite checks separately. Its presence is a cheap guard that the page rendered at all.
  await expect(page.getByText(/Submit your model with an AI agent/i)).toBeVisible({ timeout: 60000 });

  // The INDIVIDUAL-files input, not the directory one. A directory input cannot be driven from
  // a test in a way that reproduces what a browser sets, and this is also the control that once
  // did not show local files at all.
  const fileInput = page.locator('input[type="file"]:not([webkitdirectory])').first();
  await fileInput.setInputFiles([
    { name: 'rdf.yaml', mimeType: 'text/yaml', buffer: Buffer.from(BAD_RDF, 'utf8') },
  ]);

  // The chosen file is SHOWN. That is the regression: the control accepted a selection and
  // displayed nothing, so a contributor could not tell whether it had worked.
  await expect(page.getByText('rdf.yaml').first()).toBeVisible({ timeout: 60000 });

  const validate = page.getByRole('button', { name: /^Validate/ });
  await expect(validate).toBeEnabled({ timeout: 60000 });

  // PRECONDITION: no verdict is on the page yet. Without this the assertions below could be
  // satisfied by wording that was always there, and the check would pass while validation did
  // nothing at all. Measured: this really is zero at this point, both before and after a file
  // is chosen, and becomes three once validation has run.
  const verdictWords = page.getByText(/invalid|failed|error|missing/i);
  expect(await verdictWords.count(), 'the page already showed a verdict before validating').toBe(0);

  await validate.click();

  // Validation runs and REACHES A DECISION. The verdict asserted is a REFUSAL, because the
  // package above is deliberately incomplete. A valid fixture model is not in this repository
  // yet, so the passing case is deliberately not claimed here.
  //
  // Asserted on the verdict heading and on the NAMED field, not on a loose word match: a
  // refusal that names which field is missing can only come from the validator having read
  // the manifest.
  await expect(
    page.getByText(/Validation Failed/i).first(),
    'validation never reached a verdict on an incomplete package',
  ).toBeVisible({ timeout: 180000 });
  await assertValidatorWasReachable(page);
  await expect(
    page.getByText(/format_version/).first(),
    'the refusal does not name the field it is refusing on, so the manifest may not have been read',
  ).toBeVisible({ timeout: 60000 });

  // AND THE LINE IS HELD. The control that would upload must be PRESENT and UNUSABLE, because
  // validation did not pass. Both halves are asserted. An earlier version of this check only
  // asserted the disabled state when the control happened to exist, which would have passed
  // silently on a page that had stopped rendering the control at all.
  //
  // Measured on production, in this order: no Upload control before a file is chosen (0), still
  // none after one is chosen (0), and exactly one after the refusal, disabled.
  const uploadButton = page.getByRole('button', { name: /^Upload/ });
  expect(
    await uploadButton.count(),
    'no upload control is rendered after a verdict, so the disabled check below would prove nothing',
  ).toBe(1);
  await expect(uploadButton.first(), 'the upload control is usable without a passing validation')
    .toBeDisabled();
});

test('the upload page validates a package that is actually valid', async ({ page }) => {
  test.setTimeout(300000);

  await signIn(page);
  await page.goto(`${LIVE}/#/upload`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByText(/Submit your model with an AI agent/i)).toBeVisible({ timeout: 60000 });

  // The same manifest the fixture draft carries. Its sources are absolute URLs into the published
  // affable-shark package, which the spec format allows, so this is a few kilobytes rather than a
  // 230 MB upload, and reading those files changes nothing about that model. Measured against the
  // artifact store: an anonymous read of documentation.md, test_input_0.npy or rdf.yaml left
  // affable-shark's download_count on 9139 every time.
  const fileInput = page.locator('input[type="file"]:not([webkitdirectory])').first();
  await fileInput.setInputFiles([
    {
      name: 'rdf.yaml',
      mimeType: 'text/yaml',
      // NO COLON IN THE NAME. The spec restricts `name` to letters, digits and a short list of
      // punctuation that does not include ':', and the validator refuses the whole package over
      // it. Measured: 'Daily check: upload validation' came back as "Validation Failed" with
      // "`name` Value error, ... is not restricted to ...". The artifact store accepts such a
      // name happily, which is why the fixture draft carries one, so a valid package here has to
      // be spelled for the validator rather than copied from the draft.
      buffer: Buffer.from(yamlFor(draftManifest('Daily check upload validation')), 'utf8'),
    },
  ]);
  await expect(page.getByText('rdf.yaml').first()).toBeVisible({ timeout: 60000 });

  // PRECONDITION: no passing verdict is on the page yet, so the assertion below cannot be
  // satisfied by wording that was already there.
  expect(
    await page.getByText(/Validation Passed/i).count(),
    'the page already showed a passing verdict before validating',
  ).toBe(0);

  await page.getByRole('button', { name: /^Validate/ }).click();

  // THE VERDICT IS A PASS. Asserted on the heading and on the status the validator reports for
  // the manifest it read, not on the absence of the word "failed": an empty result area also
  // lacks that word.
  //
  // Waiting for EITHER verdict first, so that a refusal is diagnosed rather than waited out. When
  // this waited only for the pass, a backend outage spent the full 180 s on a heading that was
  // never coming and then blamed the validator for refusing everything.
  const passed = page.getByText(/Validation Passed/i).first();
  const refused = page.getByText(/Validation Failed/i).first();
  await expect(
    passed.or(refused),
    'validation never reached a verdict on a valid package',
  ).toBeVisible({ timeout: 180000 });
  await assertValidatorWasReachable(page);
  await expect(
    passed,
    'a valid package did not pass validation, so the validator may be refusing everything',
  ).toBeVisible({ timeout: 180000 });
  await expect(
    page.getByText(/valid-format/).first(),
    'the pass does not carry the validator format status, so it may not have read the manifest',
  ).toBeVisible({ timeout: 60000 });

  // AND THE GATE OPENS. The complement of the refusal case: once validation has passed, the
  // control becomes usable. It is never clicked. The upload page creates its child under
  // `bioimage-io/bioimage.io` outright, with no way to choose the writable collection, so a
  // click here would put a staged draft in the reviewers' queue on every run.
  const uploadButton = page.getByRole('button', { name: /^Upload/ });
  expect(await uploadButton.count(), 'no upload control is rendered after a passing verdict').toBe(1);
  await expect(
    uploadButton.first(),
    'the upload control stays unusable even after validation passed',
  ).toBeEnabled();
});
