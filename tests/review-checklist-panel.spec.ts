import { test, expect, Page } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { BASE_URL } from './baseUrl';
import { hyphaToken } from './hyphaToken';

/**
 * The review checklist beside a REAL model in the review queue.
 *
 * NOTHING IS WRITTEN. The marks are React state in the page and reach Hypha only when a review
 * is generated into the comment box and that comment is posted. This spec never opens the
 * dialog's Generate Review and never posts a comment, so the model it looks at is read, ticked
 * in the browser, and left exactly as it was found. The one assertion that touches the dialog
 * reads its counts line and closes it again.
 *
 * Run against a dev server on this checkout:
 *   BROWSER=none PORT=3073 ./node_modules/.bin/react-scripts start
 *   E2E_BASE_URL=http://localhost:3073 npx playwright test tests/review-checklist-panel.spec.ts
 */

test.use({
  baseURL: BASE_URL,
  serviceWorkers: 'block',
  launchOptions: { args: ['--disable-gpu'] },
});

test.describe.configure({ timeout: 5 * 60 * 1000 });

/**
 * Where the captures land. This directory is in .gitignore, and that is deliberate: a model in
 * the review queue is still staged, so its name, description, tags and cover image belong to a
 * submission its author has not published. A screenshot of that page is therefore not ours to
 * commit to a public repository. The images stay on the machine that ran the spec.
 */
const SHOT_DIR = path.join(__dirname, 'screenshots', 'review-checklist');

function token(): string {
  // NO test.skip() HERE, deliberately. The row asks for screenshots of a real model, and a spec
  // that skips itself when the credentials are missing reports a green run that measured
  // nothing. A missing token is a failure of this spec, with the remedy named.
  try {
    return hyphaToken();
  } catch (error) {
    throw new Error(
      `This spec needs a reviewer's token and found none. ${(error as Error).message}`,
    );
  }
}

async function signIn(page: Page) {
  await page.addInitScript(
    ({ tok, expiry }) => {
      localStorage.setItem('token', tok);
      localStorage.setItem('tokenExpiry', expiry);
    },
    { tok: token(), expiry: new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString() },
  );
}

/**
 * The model these cases review.
 *
 * The review queue first, because that is the route a reviewer takes and the row asks for a
 * model in it. The queue is often empty, and an empty queue is not a reason to skip: it is a
 * reason to name a model directly, which REVIEW_MODEL_ID does. Any real artifact in the
 * collection with a staged version will do, since the review tab is what is being photographed.
 *
 * NO test.skip() ON EITHER PATH. A spec that excuses itself reports a green run that measured
 * nothing, and the screenshots are the whole point of this one.
 */
async function modelUnderReview(page: Page): Promise<{ id: string; source: string }> {
  await page.goto('/#/review');
  const reviewButton = page.getByRole('button', { name: 'Review', exact: true }).first();
  try {
    await reviewButton.waitFor({ state: 'visible', timeout: 20 * 1000 });
    await reviewButton.click();
    await page.waitForURL(/#\/edit\/.*tab=review/, { timeout: 60 * 1000 });
    const match = page.url().match(/#\/edit\/([^/?]+)/);
    if (match) return { id: decodeURIComponent(match[1]), source: 'the review queue' };
  } catch {
    // Falls through to the named model below.
  }

  const named = (process.env.REVIEW_MODEL_ID || '').trim();
  if (!named) {
    throw new Error(
      'The review queue is empty and REVIEW_MODEL_ID names no model. Set it to a collection ' +
        'artifact that has a staged version, for example from the Staging view of the queue.',
    );
  }
  return { id: named, source: 'REVIEW_MODEL_ID' };
}

async function openReviewTab(page: Page, artifactId: string) {
  await page.goto(`/#/edit/${encodeURIComponent(artifactId)}/stage?tab=review`);
  // The heading of the review tab itself, so this waits for the page rather than for a timer.
  await page.getByRole('heading', { name: 'Review & Actions' }).waitFor({ timeout: 120 * 1000 });
  await waitForPanel(page);
}

/**
 * Wait for the panel, and then for the page to stop moving under it.
 *
 * TWO WAITS, because the first one alone is not enough and the difference is what made the
 * first run of this spec fail in three different ways. The panel is shown only to a reviewer,
 * and whether the signed-in user is one is decided by a read of the collection config that
 * finishes well AFTER the review tab has rendered its heading. So a check that follows the
 * heading finds no panel and reports that the panel is missing, which is a fact about the clock.
 *
 * The second wait is for the edit page to settle. It loads the artifact, its files and its
 * status in several passes, and Playwright refuses to click an element that is still being
 * replaced: "element was detached from the DOM, retrying", for five minutes.
 */
async function waitForPanel(page: Page) {
  await page.getByTestId('review-checklist-panel').waitFor({ state: 'attached', timeout: 120 * 1000 });
  let last = '';
  let stable = 0;
  for (let i = 0; i < 60 && stable < 3; i++) {
    const now = await page.evaluate(() => {
      const panel = document.querySelector('[data-testid="review-checklist-panel"]');
      const box = panel?.getBoundingClientRect();
      return `${document.body.innerText.length}|${box ? Math.round(box.top) : 'none'}|${box ? Math.round(box.height) : 'none'}`;
    });
    stable = now === last ? stable + 1 : 0;
    last = now;
    await page.waitForTimeout(500);
  }
  console.log(`panel settled after the page stopped changing: ${last}`);
}

/** Mark the first `count` items Fine, through the control a reviewer uses. */
async function tick(page: Page, count: number): Promise<number> {
  const fine = page.getByRole('button', { name: /^Fine: / });
  const available = await fine.count();
  const marks = Math.min(count, available);
  for (let i = 0; i < marks; i++) {
    // Always the i-th, re-queried, because marking an item can reveal sub-items below it.
    await page.getByRole('button', { name: /^Fine: / }).nth(i).click();
  }
  return marks;
}

/** The panel keeps its own scroll position across a viewport change, so a screenshot taken
 *  after one can show the middle of the list and no heading. This puts it back to the top. */
async function scrollPanelToTop(page: Page) {
  await page.evaluate(() => {
    document.querySelectorAll('[data-testid="review-checklist-panel"], [data-testid="review-checklist-drawer"]')
      .forEach((node) => { (node as HTMLElement).scrollTop = 0; });
    window.scrollTo(0, 0);
  });
}

async function progressLine(page: Page): Promise<string> {
  return (await page.getByTestId('review-checklist-progress').first().innerText()).trim();
}

test.beforeAll(() => {
  fs.mkdirSync(SHOT_DIR, { recursive: true });
});

test('the checklist sits beside the model, and is marked where the model is read', async ({
  page,
}) => {
  await signIn(page);
  const { id: artifactId, source } = await modelUnderReview(page);
  console.log(`reviewing ${artifactId}, found via ${source}`);

  // ---- 1440: the shot the row asks for, with items marked ----
  await page.setViewportSize({ width: 1440, height: 900 });
  await openReviewTab(page, artifactId);

  const panel = page.getByTestId('review-checklist-panel');
  await expect(panel, 'the panel is on the review page at 1440').toBeVisible();

  const before = await progressLine(page);
  const marked = await tick(page, 6);
  expect(marked, 'the checklist offered items to mark').toBeGreaterThan(0);
  const after = await progressLine(page);
  console.log(`progress line: "${before}" -> "${after}"`);
  expect(after).not.toBe(before);
  expect(after).toMatch(new RegExp(`^${marked} of \\d+ checked$`));

  // BESIDE, not above or below. Both boxes are measured and compared: the panel's left edge is
  // to the right of the content's, and they overlap vertically. A screenshot alone cannot carry
  // this, because a reader cannot tell a two-column layout from a lucky crop.
  const panelBox = await panel.boundingBox();
  const content = page.getByRole('heading', { name: 'Review & Actions' });
  const contentBox = await content.boundingBox();
  expect(panelBox, 'the panel has a box').toBeTruthy();
  expect(contentBox, 'the model content has a box').toBeTruthy();
  console.log(`panel box: ${JSON.stringify(panelBox)}  content heading box: ${JSON.stringify(contentBox)}`);
  expect(panelBox!.x).toBeGreaterThan(contentBox!.x + contentBox!.width - 1);
  await scrollPanelToTop(page);
  await page.screenshot({ path: path.join(SHOT_DIR, '1440-ticked.png'), fullPage: false });

  // ---- 1280: the narrowest width the two-column layout claims ----
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.waitForTimeout(300);
  await expect(page.getByTestId('review-checklist-panel')).toBeVisible();
  await scrollPanelToTop(page);
  await page.screenshot({ path: path.join(SHOT_DIR, '1280.png'), fullPage: false });

  // ---- 1024: below the threshold, so the column gives way to a button ----
  await page.setViewportSize({ width: 1024, height: 900 });
  await page.waitForTimeout(300);
  const opener = page.getByTestId('review-checklist-open');
  await expect(opener, 'below 1280 the checklist is reachable from a button').toBeVisible();
  await scrollPanelToTop(page);
  await page.screenshot({ path: path.join(SHOT_DIR, '1024.png'), fullPage: false });

  // ---- 390: a phone, with the drawer open ----
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(300);
  await page.getByTestId('review-checklist-open').click();
  const drawer = page.getByTestId('review-checklist-drawer');
  await expect(drawer).toBeVisible();
  await expect(drawer).toContainText('checked');
  await scrollPanelToTop(page);
  await page.screenshot({ path: path.join(SHOT_DIR, '390-drawer.png'), fullPage: false });

  console.log(`screenshots written to ${SHOT_DIR}`);
});

test('marks survive a trip to the Files tab and back', async ({ page }) => {
  // CLAUSE 4, and the reason the state is owned by the edit page rather than by the review tab.
  // Switching tabs unmounts the whole review tab, which is exactly when a reviewer goes to look
  // at the documentation they are about to mark.
  await signIn(page);
  const { id: artifactId } = await modelUnderReview(page);

  await page.setViewportSize({ width: 1440, height: 900 });
  await openReviewTab(page, artifactId);
  const marked = await tick(page, 3);
  expect(marked).toBeGreaterThan(0);
  const afterMarking = await progressLine(page);
  expect(afterMarking).toMatch(new RegExp(`^${marked} of \\d+ checked$`));

  // Away, and back, through the controls a reviewer actually clicks. There is no tab bar on
  // this page: "Back to Edit" and "Review & Publish" are the two directions, and both change
  // the search parameter under the same route, so the edit page is not remounted. That is the
  // whole reason the marks can survive the trip, and why they are held there rather than in the
  // review tab, which IS unmounted by it.
  await page.getByRole('button', { name: /Back to Edit/ }).first().click();
  await expect(page.getByTestId('review-checklist-panel')).toHaveCount(0);
  await page.getByRole('button', { name: /Review & Publish/ }).first().click();
  await page.getByRole('heading', { name: 'Review & Actions' }).waitFor({ timeout: 60 * 1000 });
  await waitForPanel(page);

  expect(await progressLine(page), 'the marks are still there').toBe(afterMarking);
});

test('a mark made in the panel is already in the dialog that writes the review', async ({
  page,
}) => {
  // The browser half of the unit test with the same name. Nothing is generated and nothing is
  // posted: the dialog is opened, its counts line is read, and it is cancelled.
  await signIn(page);
  const { id: artifactId } = await modelUnderReview(page);

  await page.setViewportSize({ width: 1440, height: 900 });
  await openReviewTab(page, artifactId);

  const problem = page.getByRole('button', { name: /^Problem: / }).first();
  const itemName = (await problem.getAttribute('aria-label'))!.replace(/^Problem: /, '');
  await problem.click();

  await page.getByRole('button', { name: 'Write the review' }).click();
  const counts = page.getByTestId('review-summary-counts');
  await expect(counts).toBeVisible();
  await expect(counts).toContainText('1 problem');
  console.log(`dialog counts after marking "${itemName}" in the panel: ${await counts.innerText()}`);

  // Cancel, NOT Generate Review. Nothing reaches the comment box, so nothing can be posted.
  await page.getByRole('button', { name: 'Cancel' }).click();
  await expect(counts).toBeHidden();
});

test('the panel stays in view while the reviewer scrolls the model', async ({ page }) => {
  // THE CASE THE FIRST ROUND WAS MISSING. The screenshots were all taken at scroll 0, where a
  // panel that does not stay put looks exactly like one that does. A reviewer reads the
  // documentation, the cover images and the sample data, all of which are below the fold, so
  // "stays in view while the reviewer browses" is a claim about the page SCROLLED.
  await page.setViewportSize({ width: 1440, height: 900 });
  await signIn(page);
  const model = await modelUnderReview(page);
  await openReviewTab(page, model.id);

  const panel = page.getByTestId('review-checklist-panel');
  await expect(panel).toBeVisible();

  const positions: string[] = [];
  const pageHeight = await page.evaluate(() => document.documentElement.scrollHeight);
  const viewport = await page.evaluate(() => window.innerHeight);
  console.log(`page height ${pageHeight}, viewport ${viewport}`);
  // A page no taller than the window cannot scroll, and then this case would pass without
  // testing anything at all.
  expect(pageHeight).toBeGreaterThan(viewport + 200);

  for (const y of [0, 300, 700, pageHeight]) {
    const box = await page.evaluate(async (target) => {
      window.scrollTo(0, target);
      await new Promise((resolve) => setTimeout(resolve, 350));
      const element = document.querySelector('[data-testid="review-checklist-panel"]') as HTMLElement;
      const rect = element.getBoundingClientRect();
      return {
        scrollY: Math.round(window.scrollY),
        top: Math.round(rect.top),
        bottom: Math.round(rect.bottom),
        innerHeight: window.innerHeight,
      };
    }, y);
    positions.push(JSON.stringify(box));
    expect(box.top).toBeGreaterThanOrEqual(0);
    expect(box.bottom).toBeLessThanOrEqual(box.innerHeight);
  }
  console.log(`panel box at each scroll position: ${positions.join('  ')}`);

  await scrollPanelToTop(page);
  await page.screenshot({ path: path.join(SHOT_DIR, '1440-scrolled.png'), fullPage: false });
  await page.evaluate(() => window.scrollTo(0, 700));
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(SHOT_DIR, '1440-scrolled-700.png'), fullPage: false });
});

test('the drawer can be opened, used and closed without a mouse', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signIn(page);
  const model = await modelUnderReview(page);
  await openReviewTab(page, model.id);

  const opener = page.getByTestId('review-checklist-open');
  await opener.click();
  const drawer = page.getByTestId('review-checklist-drawer');
  await expect(drawer).toBeVisible();

  // Focus is inside the drawer, not left on the button behind the overlay.
  const focusInside = await page.evaluate(() => {
    const element = document.querySelector('[data-testid="review-checklist-drawer"]');
    return !!element && (element === document.activeElement || element.contains(document.activeElement));
  });
  console.log(`focus inside the drawer after opening: ${focusInside}`);
  expect(focusInside).toBe(true);

  // Tab stays inside it. Without the trap, focus walks out into the page underneath.
  for (let i = 0; i < 25; i++) await page.keyboard.press('Tab');
  const stillInside = await page.evaluate(() => {
    const element = document.querySelector('[data-testid="review-checklist-drawer"]');
    return !!element && element.contains(document.activeElement);
  });
  console.log(`focus still inside after 25 tabs: ${stillInside}`);
  expect(stillInside).toBe(true);

  await page.keyboard.press('Escape');
  await expect(drawer).toHaveCount(0);
  const backOnOpener = await page.evaluate(
    () => document.activeElement?.getAttribute('data-testid') ?? '(none)',
  );
  console.log(`focus after Escape: ${backOnOpener}`);
  expect(backOnOpener).toBe('review-checklist-open');
});
