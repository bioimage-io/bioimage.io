/**
 * What the upload page says about a package before anything is uploaded, at a desktop width.
 *
 * Run against a dev server for this checkout, not a production build: the pages under test are
 * only reachable with the app running, and a built bundle is not what a contributor edits.
 *
 *   PORT=3092 BROWSER=none npx react-scripts start
 *   env -u HYPHA_TOKEN E2E_BASE_URL=http://localhost:3092 \
 *     BIOENGINE_ENV_FILE=<file with HYPHA_TOKEN=> npx playwright test tests/upload-validation.spec.ts
 *
 * The `env -u HYPHA_TOKEN` is load-bearing. The token helper prefers the environment variable over
 * the file, so a stale exported HYPHA_TOKEN signs the browser in as nobody. The symptom is narrow
 * and misleading: the two cases that need a signed-in user fail with "element(s) not found" while
 * the three that do not pass, which reads as two broken features rather than one wrong token.
 *
 * NO MODEL IS CREATED. Everything here is page behaviour BEFORE an upload: validation refusing,
 * a parse failure being shown, a licence warning, the descriptor not being rewritten, and the login
 * requirement. None of it needs an uploaded artifact, and creating one would leave litter in the
 * collection.
 */
import os from 'os';
import path from 'path';
import { test, expect, Page } from '@playwright/test';
import JSZip from 'jszip';
import { envFileText } from './hyphaToken';
// The only import this spec takes from the application, and it is deliberate: the missing-files
// message is generated there, so the pattern asserted below is derived from the generator rather
// than copied out of it. referencedFiles.ts imports nothing, so it is safe to load under plain
// Node, which is where Playwright runs this file.
import { describeMissingFiles } from '../src/utils/referencedFiles';

const DESKTOP = { width: 1680, height: 1050 };
const report: string[] = [];

function token(): string | undefined {
  if ((process.env.HYPHA_TOKEN || '').trim()) return process.env.HYPHA_TOKEN!.trim();
  try {
    return envFileText().match(/HYPHA_TOKEN=(\S+)/)?.[1];
  } catch {
    return undefined;
  }
}

/** A descriptor with a comment and a flow-style value, so a round trip is detectable. */
const GOOD_RDF = [
  '# Kept so a rewrite of this file is visible.',
  'name: demo model',
  'description: a model for the upload demonstration',
  'license: MIT',
  'type: model',
  'authors:',
  '  - name: A Person',
  'inputs:',
  '  - axes: bcyx',
  '    data_range: [0.0, 1.0]',
  'documentation: doc.md',
  'weights:',
  '  torchscript:',
  '    source: weights.pt',
  '',
].join('\n');

async function zipOf(files: Record<string, string>): Promise<Buffer> {
  const zip = new JSZip();
  Object.entries(files).forEach(([name, body]) => zip.file(name, body));
  return zip.generateAsync({ type: 'nodebuffer' });
}

async function loadPackage(page: Page, name: string, files: Record<string, string>) {
  const buffer = await zipOf(files);
  await page.locator('input[type="file"]').first().setInputFiles({
    name, mimeType: 'application/zip', buffer,
  });
}

async function openUpload(page: Page, signedIn: boolean) {
  await page.setViewportSize(DESKTOP);
  if (signedIn) {
    const tok = token();
    expect(tok, 'a HYPHA_TOKEN is needed to show the signed-in cases').toBeTruthy();
    await page.addInitScript(({ t, e }) => {
      localStorage.setItem('token', t);
      localStorage.setItem('tokenExpiry', e);
    }, { t: tok as string, e: new Date(Date.now() + 3 * 3600 * 1000).toISOString() });
  }
  await page.goto('/#/upload', { waitUntil: 'domcontentloaded' });
}

test.setTimeout(180_000);

test.afterAll(() => {
  if (report.length) console.log(`\nUPLOAD PAGE DEMONSTRATION, desktop ${DESKTOP.width}x${DESKTOP.height}\n${report.join('\n')}\n`);
});

test('14: logged out, the account requirement is stated BEFORE any package is prepared', async ({ page }) => {
  await openUpload(page, false);
  const notice = page.getByTestId('login-required-notice');
  await expect(notice).toBeVisible({ timeout: 60_000 });
  const text = (await notice.textContent()) || '';
  expect(text).toMatch(/logged in/i);
  // And it is there with NOTHING loaded, which is the point: it is said before the work.
  await expect(page.locator('.MuiCard-root')).toHaveCount(0);
  report.push(`  14 login notice, nothing loaded: "${text.trim().slice(0, 60)}..."`);
});

test('6: a broken descriptor is reported, and no empty form is offered', async ({ page }) => {
  await openUpload(page, true);
  await loadPackage(page, 'badyaml.zip', {
    'rdf.yaml': GOOD_RDF.replace('  - axes: bcyx', ' - axes: bcyx'),
    'doc.md': '# doc',
    'weights.pt': 'not really weights',
  });

  const banner = page.getByTestId('yaml-parse-error');
  await expect(banner).toBeVisible({ timeout: 60_000 });
  const text = (await banner.textContent()) || '';
  expect(text).toMatch(/could not be read/i);
  expect(text).toMatch(/at line \d+/);
  await expect(page.getByTestId('yaml-parse-error-snippet')).toBeVisible();
  report.push(`  6  parse banner: "${text.replace(/\s+/g, ' ').trim().slice(0, 96)}"`);
});

test('1: validation refuses a package whose descriptor names a file it does not contain', async ({ page }) => {
  await openUpload(page, true);
  // The good package with weights.pt removed, which is the reported case.
  await loadPackage(page, 'nowt.zip', { 'rdf.yaml': GOOD_RDF, 'doc.md': '# doc' });

  // Located by its visible text: the accessible name carries more than the word, so an
  // anchored role-name match finds nothing even though the button is on screen.
  await page.locator('button', { hasText: /^\s*Validate\s*$/ }).first().click({ timeout: 60_000 });
  const result = page.locator('text=/weights\\.pt/i').first();
  await expect(result).toBeVisible({ timeout: 60_000 });
  const shown = (await result.textContent()) || '';
  expect(shown).toContain('weights.pt');
  // And the Upload button must NOT become available. Asserted UNCONDITIONALLY, which the previous
  // form was not: `if (await upload.count()) await expect(...).toBeDisabled()` skipped its own
  // assertion whenever the button was absent, so the case passed without checking anything in the
  // state that is hardest to tell apart from a page that simply failed to render. Absent and
  // present-but-disabled are both acceptable; present-and-enabled is the defect. One expression
  // covers all three, and it fails only on the third.
  const upload = page.getByRole('button', { name: /^upload$/i });
  const uploadCount = await upload.count();
  const uploadUsable = uploadCount > 0 && await upload.first().isEnabled();
  expect(uploadUsable, 'Upload must not be available for a package that failed validation')
    .toBe(false);
  report.push(`  1  validation refused and named the file: "${shown.replace(/\s+/g, ' ').trim().slice(0, 96)}"`);
  report.push(`     and Upload was ${uploadCount === 0 ? 'absent' : 'present but disabled'}`);
});

test('9: a non-SPDX license says what it will cost, and does not block', async ({ page }) => {
  await openUpload(page, true);
  await loadPackage(page, 'badlic.zip', {
    'rdf.yaml': GOOD_RDF.replace('license: MIT', 'license: MY-OWN-LICENSE'),
    'doc.md': '# doc',
    'weights.pt': 'not really weights',
  });

  const advice = page.getByTestId('license-advice');
  await expect(advice).toBeVisible({ timeout: 90_000 });
  const text = (await advice.textContent()) || '';
  expect(text).toContain('MY-OWN-LICENSE');
  expect(text).toMatch(/reviewers/i);
  report.push(`  9  license notice: "${text.replace(/\s+/g, ' ').trim().slice(0, 96)}"`);
});

test('10: the descriptor is not rewritten, and the page says what it added', async ({ page }) => {
  await openUpload(page, true);
  await loadPackage(page, 'good.zip', {
    'rdf.yaml': GOOD_RDF,
    'doc.md': '# doc',
    'weights.pt': 'not really weights',
  });

  const notice = page.getByTestId('uploader-added-notice');
  await expect(notice).toBeVisible({ timeout: 90_000 });
  const text = (await notice.textContent()) || '';
  expect(text).toMatch(/added your email/i);
  expect(text).toMatch(/nothing else/i);
  report.push(`  10 uploader notice: "${text.replace(/\s+/g, ' ').trim().slice(0, 96)}"`);
});

test('15: the terms of service are NOT shown before or at Validate', async ({ page }) => {
  // The guide's step order was written from the code and placed the terms before Validate. This
  // refutes that half directly. The other half, that they appear when Upload is clicked, cannot be
  // reached with a synthetic package: Upload stays disabled until the remote validator passes, and
  // these fixtures are only complete enough to exercise the file-presence check, not to be valid
  // models. Measured: after Validate the Upload button is still disabled.
  //
  // So this asserts what it can and stops. The remaining half needs a genuinely valid package.
  await openUpload(page, true);
  await loadPackage(page, 'good.zip', {
    'rdf.yaml': GOOD_RDF,
    'doc.md': '# doc',
    'weights.pt': 'not really weights',
  });

  await expect(page.locator('text=/Terms of Service/i')).toHaveCount(0);

  await page.locator('button', { hasText: /^\s*Validate\s*$/ }).first().click({ timeout: 60_000 });
  await page.waitForTimeout(8000);
  await expect(page.locator('text=/Terms of Service/i')).toHaveCount(0);

  report.push('  15 terms of service: absent before Validate and absent after it, so the guide was wrong to put them there');
});

/**
 * The blocker a review found: a folder upload sets every path from `webkitRelativePath`, so the
 * paths begin with the chosen folder's name while the descriptor names files bare. The check
 * compared them directly and reported every reference missing, refusing every complete folder
 * package. That is the upload method the page labels "(recommended)".
 *
 * These two are a pair on purpose. The complete case must NOT report missing files, and the
 * incomplete one MUST, or the first proves only that the check stopped working.
 */
async function loadFolder(page: Page, dir: string, files: Record<string, string>) {
  const fs = await import('fs');
  fs.rmSync(dir, { recursive: true, force: true });
  Object.entries(files).forEach(([rel, body]) => {
    const full = path.join(dir, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, body);
  });
  // The folder input is the one carrying webkitdirectory.
  await page.locator('input[webkitdirectory]').first().setInputFiles(dir);
}

// DERIVED from the message generator, never hand-copied from it.
//
// This constant used to be a literal copy of the original wording,
// /refers to .*the package does not contain/i. The message was then reworded in
// src/utils/referencedFiles.ts and the copy stopped matching anything at all, with two
// consequences that pull in opposite directions and are both bad:
//
//   1c FAILED, waiting for text that no longer exists anywhere in the app.
//   1b PASSED VACUOUSLY. It asserts the ABSENCE of this pattern, and the absence of a pattern
//      that cannot match is always true. 1b exists to catch a complete package being refused, so
//      it was the case most worth having and the one that had quietly stopped working.
//
// Deriving it means a future rewording moves the spec with it. The pattern is COUNT-AGNOSTIC on
// purpose: it is the common prefix of a one-file and a two-file message, so a regression that
// reported a different number of missing files still matches and 1b still fires.
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const commonPrefix = (a: string, b: string) => {
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;
  return a.slice(0, i);
};
const MISSING_RE = new RegExp(esc(commonPrefix(
  describeMissingFiles([{ path: 'a.bin', field: 'weights' }]),
  describeMissingFiles([{ path: 'a.bin', field: 'weights' }, { path: 'b.bin', field: 'covers' }]),
).trim()), 'i');

test('1b: a COMPLETE folder package is not reported as missing files', async ({ page }) => {
  const dir = path.join(os.tmpdir(), 'bioimageio-upload-complete', 'mymodel');
  await openUpload(page, true);
  await loadFolder(page, dir, {
    'rdf.yaml': GOOD_RDF, 'doc.md': '# doc', 'weights.pt': 'not really weights',
  });
  await page.locator('button', { hasText: /^\s*Validate\s*$/ }).first().click({ timeout: 90_000 });
  // A validation RESULT must appear first. Without this the assertion below would also pass if the
  // click did nothing or the runner never answered, which is the same shape as a vacuous control.
  await expect(page.locator('text=/Validation (Passed|Failed)/i').first())
    .toBeVisible({ timeout: 120_000 });
  const text = await page.evaluate(() => document.body.innerText);
  expect(text).not.toMatch(MISSING_RE);
  report.push('  1b folder package, complete: a validation result rendered and it is not a missing-files refusal');
});

test('1c: CONTROL an INCOMPLETE folder package still is', async ({ page }) => {
  const dir = path.join(os.tmpdir(), 'bioimageio-upload-incomplete', 'mymodel');
  await openUpload(page, true);
  await loadFolder(page, dir, { 'rdf.yaml': GOOD_RDF, 'doc.md': '# doc' });
  await page.locator('button', { hasText: /^\s*Validate\s*$/ }).first().click({ timeout: 90_000 });
  const notice = page.locator(`text=${MISSING_RE}`).first();
  await expect(notice).toBeVisible({ timeout: 60_000 });
  const shown = (await notice.textContent()) || '';
  expect(shown).toContain('weights.pt');
  report.push(`  1c folder package, weights removed: "${shown.replace(/\s+/g, ' ').trim().slice(0, 80)}"`);
});
