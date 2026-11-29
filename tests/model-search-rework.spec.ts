// Browser pass for the reworked model search, at a desktop width, against the live collection.
//
// The numeric before/after for the matching itself is in src/utils/modelSearch.live.test.ts,
// which reproduces the old predicate beside the new one on the same data. THIS file covers what
// only a browser shows: that the page really uses the new matching, that several tags filter
// together, and that the address bar says what the page says.
//
// Point this at the dev server for this branch, not the default port:
//   E2E_BASE_URL=http://localhost:3091 npx playwright test tests/model-search-rework.spec.ts
//
// It reads the live collection and writes nothing: no upload, no artifact, no GPU job.
import { test, expect, Page } from '@playwright/test';

// Live network plus a cold corpus fetch on the first query; the default 30 s is too tight.
test.setTimeout(120_000);

const DESKTOP = { width: 1680, height: 1050 };

async function gotoModels(page: Page) {
  await page.setViewportSize(DESKTOP);
  await page.goto('/#/models', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.MuiCard-root', { timeout: 120_000 });
}

/** The grid prints "Page 1 of N (M items)". M is the number this row asks to be recorded. */
async function resultCount(page: Page): Promise<number> {
  // Reads the count only once it has STOPPED CHANGING.
  //
  // A single read races the fetch, and the failure is silent rather than loud: the previous
  // query's pagination is still on screen, so the read succeeds and returns the OLD number.
  // That is how this helper once reported 185 for a query the page correctly resolves to 0.
  // The first query of a session also has to fetch the whole corpus before it can answer.
  const read = async (): Promise<number> => {
    // Empty results render NO pagination, so check the cards first. Waiting on a pagination
    // element that will never appear cost 4 s per read and blew the per-test budget on exactly
    // the query whose correct answer is zero.
    if ((await page.locator('.MuiCard-root').count()) === 0) return 0;
    const el = page.locator('text=/\\(\\d+ items\\)/').first();
    try {
      await el.waitFor({ timeout: 4_000 });
    } catch {
      const cards = await page.locator('.MuiCard-root').count();
      if (cards === 0) return 0; // no pagination is rendered for an empty result
      throw new Error(`no result count rendered, yet ${cards} card(s) are on screen`);
    }
    const txt = (await el.textContent()) || '';
    const m = txt.match(/\((\d+) items\)/);
    if (!m) throw new Error(`could not read a result count from ${JSON.stringify(txt)}`);
    return Number(m[1]);
  };

  let previous = await read();
  for (let i = 0; i < 12; i += 1) {
    await page.waitForTimeout(1_500);
    const current = await read();
    if (current === previous) return current; // two agreeing reads, so it has settled
    previous = current;
  }
  return previous;
}

/**
 * The count AFTER an action, which is not the same problem as reading a steady state.
 *
 * `resultCount` returns once two reads agree, which is right when nothing is changing and
 * WRONG straight after a click: both reads can land before the update and agree on the OLD
 * number. Measured on the partner click, which converges in about 2 s, so a read at 0 s and
 * 1.5 s agreed on the pre-click 185 and the test read a correct page as broken.
 */
async function resultCountAfterChange(page: Page, previous: number): Promise<number> {
  for (let i = 0; i < 20; i += 1) {
    const n = await resultCount(page);
    if (n !== previous) return n;
    await page.waitForTimeout(1_000);
  }
  return previous; // genuinely unchanged, and the caller's assertion will say so
}

async function topAliases(page: Page, n = 3): Promise<string[]> {
  const hrefs = await page.locator('.MuiCard-root a[href*="/artifacts/"]').evaluateAll(
    (as) => as.map((a) => (a.getAttribute('href') || '').split('/').pop() || ''),
  );
  return hrefs.filter(Boolean).slice(0, n);
}

async function search(page: Page, q: string) {
  const box = page.locator('input[placeholder]').first();
  await box.click();
  await box.fill('');
  await box.type(q, { delay: 15 });
  // The grid debounces, then refetches. Wait for the count to settle rather than a fixed sleep.
  await page.waitForTimeout(2500);
}

const report: string[] = [];
test.afterAll(() => {
  // eslint-disable-next-line no-console
  console.log('\nBROWSER PASS, desktop 1680x1050, live collection\n' + report.join('\n'));
});

test('a multi-word query finds models, which it could not before', async ({ page }) => {
  await gotoModels(page);
  await search(page, 'nuclei light');
  const n = await resultCount(page);
  report.push(`  "nuclei light": ${n} result(s), top ${(await topAliases(page)).join(', ')}`);
  // The old whole-string predicate returned 0 for this query. Measured on the same live data in
  // the unit-level live test, so here the assertion is simply that the page is not empty.
  expect(n).toBeGreaterThan(0);
});

test('word order does not change the page', async ({ page }) => {
  await gotoModels(page);
  await search(page, 'nuclei light');
  const a = await resultCount(page);
  await search(page, 'light nuclei');
  const b = await resultCount(page);
  report.push(`  order independence: "nuclei light"=${a}, "light nuclei"=${b}`);
  expect(b).toBe(a);
});

test('CONTROL nonsense still shows nothing, so the page is not matching everything', async ({ page }) => {
  await gotoModels(page);
  await search(page, 'zzzzqqqq');
  const n = await resultCount(page);
  report.push(`  CONTROL "zzzzqqqq": ${n} result(s)`);
  expect(n).toBe(0);
});

test('two tags filter TOGETHER and narrow the result', async ({ page }) => {
  // Driven by the URL on a FRESH load rather than by clicking the tag panel. The panel's
  // buttons are not distinguishable from the page chrome by role and name alone: scraping them
  // picked up "Login". The toggle behaviour itself is covered by a mutation-tested unit test;
  // what a browser adds is that two tags really reach the query and really narrow it.
  await page.setViewportSize(DESKTOP);
  await page.goto('/#/models?tags=electron-microscopy', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.MuiCard-root', { timeout: 120_000 });
  await page.waitForTimeout(3000);
  const one = await resultCount(page);

  await page.goto('/#/models?tags=electron-microscopy,segmentation', { waitUntil: 'domcontentloaded' });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(4000);
  const two = await resultCount(page);

  report.push(`  tags: one tag => ${one}, two tags => ${two} (two must be fewer or equal)`);
  expect(page.url()).toContain('electron-microscopy');
  expect(page.url()).toContain('segmentation');
  // STRICTLY fewer. `<=` passed while the second tag was being ignored entirely: one tag and
  // two tags both returned 41, and the number of models carrying BOTH tags is 15. An assertion
  // that cannot tell "narrowed" from "ignored" is not a check.
  expect(two).toBeLessThan(one);
  expect(two).toBeGreaterThan(0);
});

test('a filter deep link applies on a fresh load', async ({ page }) => {
  await page.setViewportSize(DESKTOP);
  await page.goto('/#/models?tags=electron-microscopy', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.MuiCard-root', { timeout: 120_000 });
  await page.waitForTimeout(3000);
  const filtered = await resultCount(page);

  await page.goto('/#/models', { waitUntil: 'domcontentloaded' });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.MuiCard-root', { timeout: 120_000 });
  await page.waitForTimeout(3000);
  const all = await resultCount(page);

  report.push(`  deep link: ?tags=electron-microscopy => ${filtered}, unfiltered => ${all}`);
  expect(page.url()).not.toContain('tags=');
  // CONTROL: if the tag had no effect these would be equal, and the test would pass vacuously.
  expect(filtered).toBeLessThan(all);
  expect(filtered).toBeGreaterThan(0);
});

test('a second query does not refetch the whole collection', async ({ page }) => {
  // Review finding: the client path fetched all models AND all test reports for every settled
  // query, about 14 s of network per query while matching takes milliseconds.
  //
  // Timing this end to end does NOT work as a check: the helper waits a fixed 2.5 s and the
  // input debounce is 800 ms, so those swamp the network and a first-versus-second comparison
  // came out 3249 ms against 3594 ms, i.e. noise. Counting the corpus requests is unambiguous.
  const corpusHits: string[] = [];
  page.on('request', (r) => {
    const u = r.url();
    if (u.includes('limit=2000') && (u.includes('/bioimage.io/children') || u.includes('/test-reports/children'))) {
      corpusHits.push(u.includes('test-reports') ? 'reports' : 'models');
    }
  });

  await gotoModels(page);
  await search(page, 'nuclei');
  await resultCount(page);
  const afterFirst = corpusHits.length;

  await search(page, 'mitochondria');
  await resultCount(page);
  const afterSecond = corpusHits.length;

  report.push(`  corpus fetches: ${afterFirst} for the first query, ${afterSecond - afterFirst} more for the second`);
  // The first query must pay for the corpus, so this is not asserting "no fetches ever".
  expect(afterFirst).toBeGreaterThan(0);
  // The second must not refetch it. Before the cache this was another two full fetches.
  expect(afterSecond - afterFirst).toBe(0);
});

test('navigating between filter links while the page is open applies each one', async ({ page }) => {
  // The defect: filters were read from the address once, into useState initialisers, so a
  // filter link opened while the page was already showing changed nothing and the address was
  // rewritten back to the stale filters. The filters are now derived from the address.
  await page.setViewportSize(DESKTOP);
  await page.goto('/#/models?tags=electron-microscopy', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.MuiCard-root', { timeout: 120_000 });
  await page.waitForTimeout(4000);
  const tagged = await resultCount(page);
  expect(page.url()).toContain('tags=electron-microscopy');

  // Same open page, a DIFFERENT filter. No reload.
  await page.goto('/#/models?q=nuclei', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(5000);
  const queried = await resultCount(page);
  report.push(`  in-page navigation: ?tags= gave ${tagged}, then ?q=nuclei gave ${queried}`);
  expect(page.url()).toContain('q=nuclei');
  expect(page.url()).not.toContain('tags=');
  // The counts must DIFFER, or the address could be right while the filter never applied.
  expect(queried).not.toBe(tagged);

  // And a bare link must carry nothing over.
  await page.goto('/#/models', { waitUntil: 'domcontentloaded' });
  await page.waitForTimeout(5000);
  const all = await resultCount(page);
  report.push(`  bare link after filters: ${all} items, url ${page.url().split('#')[1]}`);
  expect(page.url()).not.toContain('q=');
  expect(page.url()).not.toContain('tags=');
  expect(page.url()).not.toContain('partner=');
  expect(all).toBeGreaterThan(queried);
});

test('clicking a partner actually filters, and the address says so', async ({ page }) => {
  // Review finding: the deep-link refactor broke this and no test noticed, because nothing
  // clicked a partner. The handler wrote the filter and then called setCurrentPage(1), which
  // is a second setSearchParams whose updater gets the params captured at render, so it
  // overwrote the partner that had just been set. Clicking ilastik left the address and the
  // results untouched while the search box said "ilastik".
  await gotoModels(page);
  const before = await resultCount(page);

  const partner = page.locator('button, a').filter({ hasText: /^ilastik$/i }).first();
  if (!(await partner.count())) {
    report.push('  partner click: SKIPPED, no ilastik control rendered');
    test.skip(true, 'no partner control on this page');
  }
  await partner.click();
  const after = await resultCountAfterChange(page, before);
  const box = await page.locator('input[placeholder]').first().inputValue().catch(() => '');

  report.push(`  partner click: ${before} -> ${after} items, url ${page.url().split('#')[1]}, box ${JSON.stringify(box)}`);
  expect(page.url()).toContain('partner=ilastik');
  // It must actually FILTER. The address being right while the result set is untouched is
  // exactly the shape of the defect this covers.
  expect(after).toBeLessThan(before);
  expect(after).toBeGreaterThan(0);
  // And the box must not claim a query the address does not have.
  expect(box).toBe('');
});

test('the page shows that a tag filter is active, with the panel shut', async ({ page }) => {
  // Review finding: nothing showed the active tag set. That got easier to miss once a chosen
  // tag stopped being copied into the search box, so a page could be filtered to a fraction of
  // the collection with no sign of it on screen.
  await page.setViewportSize(DESKTOP);
  await page.goto('/#/models', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.MuiCard-root', { timeout: 120_000 });
  // CONTROL first: with no tags there must be NO badge, or the test would pass on a badge
  // that is simply always there.
  await expect(page.locator('[data-testid="active-tag-count"]')).toHaveCount(0);

  await page.goto('/#/models?tags=electron-microscopy,segmentation', { waitUntil: 'domcontentloaded' });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.MuiCard-root', { timeout: 120_000 });
  const badge = page.locator('[data-testid="active-tag-count"]');
  await badge.waitFor({ timeout: 30_000 });
  const shown = (await badge.textContent())?.trim();
  report.push(`  active tag badge with the panel shut: ${JSON.stringify(shown)}`);
  expect(shown).toBe('2');
});

test('an active partner filter is visible on the page, not only in the address', async ({ page }) => {
  // Review finding, with screenshots: after clicking a partner the row auto-rotates and drops
  // its hover highlight, and the search box is deliberately empty now, so 30 of 185 models were
  // shown with nothing saying why. The mouse is moved away here BECAUSE the hover state is what
  // made it look fine.
  await gotoModels(page);
  // CONTROL first: no chip when no partner is active, so this cannot pass on an always-on chip.
  await expect(page.locator('[data-testid="active-partner"]')).toHaveCount(0);

  const before = await resultCount(page);
  const partner = page.locator('button, a').filter({ hasText: /^ilastik$/i }).first();
  if (!(await partner.count())) {
    report.push('  active partner chip: SKIPPED, no ilastik control rendered');
    test.skip(true, 'no partner control');
  }
  await partner.click();
  await page.mouse.move(10, 10);          // away from the partner row
  await page.waitForTimeout(6000);        // let it auto-rotate, as the review did
  const after = await resultCountAfterChange(page, before);

  const chip = page.locator('[data-testid="active-partner"]');
  await chip.waitFor({ timeout: 30_000 });
  const text = (await chip.textContent())?.replace(/\s+/g, ' ').trim();
  report.push(`  active partner chip after moving away: ${JSON.stringify(text)}, ${after} items`);
  expect(text?.toLowerCase()).toContain('ilastik');
  expect(after).toBeLessThan(before);

  // And it must be clearable, or the only way out is editing the address.
  await page.locator('[data-testid="clear-partner"]').click();
  const cleared = await resultCountAfterChange(page, after);
  report.push(`  after clearing the partner: ${cleared} items, url ${page.url().split('#')[1]}`);
  expect(page.url()).not.toContain('partner=');
  expect(cleared).toBeGreaterThan(after);
});

test('the partner chip names the kind of thing the page is showing', async ({ page }) => {
  // Review nit: the chip said "Showing models from ..." on every page, so a hand-typed
  // /#/datasets?partner=... announced models over a grid of datasets.
  await page.setViewportSize(DESKTOP);
  await page.goto('/#/datasets?partner=ilastik', { waitUntil: 'domcontentloaded' });
  await page.reload({ waitUntil: 'domcontentloaded' });
  const chip = page.locator('[data-testid="active-partner"]');
  await chip.waitFor({ timeout: 60_000 });
  const text = (await chip.textContent())?.replace(/\s+/g, ' ').trim() || '';
  report.push(`  chip on the datasets page: ${JSON.stringify(text)}`);
  expect(text).toContain('datasets');
  // CONTROL: and it must NOT say models there, which is the whole defect.
  expect(text).not.toContain('models');
});
