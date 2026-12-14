/**
 * Coverage clause 7: one check per past user-visible defect that is still checkable on the
 * production site as a black box.
 *
 * Each test names the defect it guards in its title, so a failure says which regression came
 * back rather than only which assertion broke.
 *
 * Read-only. No token, no GPU job, no write.
 */
import { test, expect } from '@playwright/test';
import { GRIDS, LIVE, cardLinks, openGrid, searchBox, shownNicknames, statusOf } from './live';

test.describe('past regressions', () => {
  test('GitHub #167: a model card offers the browser a real link, not an onClick', async ({ page }) => {
    await openGrid(page, GRIDS.models);

    // The card was a div with a click handler, so middle click, ctrl or cmd click and the
    // browser's own "open link in new tab" all did nothing. The fix is an anchor with an href,
    // and only the href proves it: a click passes against the handler too, which is the bug.
    const first = cardLinks(page).first();
    const href = await first.getAttribute('href');
    expect(href, 'the card title is not an anchor with a destination').toMatch(/#\/artifacts\/[a-z0-9-]+/i);

    // Opening it as a browser would, rather than by clicking the card, which is the capability
    // the issue asked for. The href is a hash route, so it is appended to the origin as one:
    // stripping the `#` instead produces a path the site does not serve.
    await page.goto(`${LIVE}/${href}`, { waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('button', { name: 'Download' }).first())
      .toBeVisible({ timeout: 60000 });
  });

  test('GitHub #6: View Source resolves to a reachable file', async ({ page }) => {
    await page.goto(`${LIVE}/#/artifacts/affable-shark`, { waitUntil: 'domcontentloaded' });
    const view = page.getByRole('button', { name: 'View Source' });
    await expect(view).toBeVisible({ timeout: 60000 });

    // The button did nothing at all. It does not open a tab: it fetches the record's manifest
    // and shows it in a dialog, and it gives up silently when neither bioimageio.yaml nor
    // rdf.yaml can be fetched, which is the shape the original failure had. So the oracle is
    // the manifest TEXT reaching the screen, not a navigation.
    await view.click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible({ timeout: 45000 });

    // Waited for as a CONDITION rather than read once. The dialog opens first and its manifest
    // is fetched after, so reading innerText straight away saw an empty shell and reported the
    // button as broken when it was working. These retry until the content arrives.
    await expect(dialog, 'the dialog does not hold a bioimageio manifest')
      .toContainText(/name\s*:/, { timeout: 45000 });
    await expect(dialog, 'the manifest in the dialog is not this record')
      .toContainText(/NucleiSegmentationBoundaryModel/, { timeout: 45000 });

    // And it really is the source view, not some other dialog that happens to be open.
    await expect(dialog).toContainText(/RDF Source/);
  });

  test('GitHub #28 and #47: a partner filter returns models', async ({ page }) => {
    await openGrid(page, GRIDS.models);
    const before = await shownNicknames(page);

    // Clicking a software icon returned an empty grid, and several partner filters returned
    // nothing at all. ilastik is used because it has carried models in every version of this
    // collection; a partner with no models would make this test about the collection rather
    // than about the filter.
    // Located by its TEXT, not by its accessible name. Measured: getByRole with the exact name
    // 'ilastik' matches ZERO buttons, because the partner control wraps a logo image whose
    // alternative text joins the computed name, while the text content is exactly 'ilastik'.
    // The earlier role-based locator matched nothing and failed as a 30 s click timeout, which
    // reads like a broken filter and was a broken selector.
    await page
      .locator('button')
      .filter({ hasText: /^ilastik$/ })
      .first()
      .click();
    await page.waitForTimeout(5000);

    const after = await shownNicknames(page);
    expect(after.length, 'the ilastik partner filter returned no models').toBeGreaterThan(0);
    expect(after.join(), 'the partner filter changed nothing').not.toBe(before.join());
  });

  test('GitHub #22: going back from a model page returns to the same grid page', async ({ page }) => {
    await openGrid(page, GRIDS.models);
    const firstPage = await shownNicknames(page);

    // Page 2, so "went back to page 1" is distinguishable from "went back correctly".
    await page.getByRole('button', { name: '2', exact: true }).first().click();
    await page.waitForTimeout(5000);
    await expect(cardLinks(page).first()).toBeVisible({ timeout: 60000 });
    const secondPage = await shownNicknames(page);
    expect(secondPage.join(), 'page 2 shows the same cards as page 1').not.toBe(firstPage.join());

    await cardLinks(page).first().click();
    await expect(page.getByRole('button', { name: 'Download' }).first())
      .toBeVisible({ timeout: 60000 });

    await page.goBack();
    await page.waitForTimeout(5000);
    await expect(cardLinks(page).first()).toBeVisible({ timeout: 60000 });

    const returned = await shownNicknames(page);
    expect(returned.join(), 'back went to page 1 instead of the page left behind')
      .toBe(secondPage.join());
  });

  test('row: a filter in the address applies when the page is already open', async ({ page }) => {
    // A filter link was ignored when the app was already running, because the route changed
    // without the grid reading it again. Entering the site first and THEN moving to the
    // filtered address is the case that broke; a cold load of the same address always worked.
    await openGrid(page, GRIDS.models);
    const unfiltered = await shownNicknames(page);

    await page.evaluate(() => {
      window.location.hash = '#/models?tags=electron-microscopy';
    });
    await page.waitForTimeout(6000);
    await expect(cardLinks(page).first()).toBeVisible({ timeout: 60000 });

    const filtered = await shownNicknames(page);
    expect(filtered.length, 'the address filter emptied the grid').toBeGreaterThan(0);
    expect(filtered.join(), 'the address filter was ignored on an open page')
      .not.toBe(unfiltered.join());
  });

  test('row: the analytics script the pages request is served', async ({ page }) => {
    // KNOWN TO FAIL, deliberately marked rather than deleted or weakened.
    //
    // Every page requests an analytics script that answers 404, so each one logs a console
    // error and no page view is recorded. Measured on the live site while this suite was being
    // written: both https://cdn.matomo.cloud/bioimage.matomo.cloud/matomo.js and the tracker
    // host https://bioimage.matomo.cloud/ answer 404, and public/index.html requests the first
    // of those on every page.
    //
    // It stays as an expected failure because the remedy is not a code decision: either the
    // analytics account is restored, or the snippet comes out of the published HTML, and both
    // change what the site does in public. The marker inverts once it is fixed, which is the
    // signal to remove the marker.
    test.fail();

    const failed: string[] = [];
    page.on('response', (r) => {
      if (r.status() >= 400 && /matomo|analytics|plausible|piwik/i.test(r.url())) {
        failed.push(`${r.status()} ${r.url()}`);
      }
    });

    await openGrid(page, GRIDS.models);
    await page.waitForTimeout(6000);

    expect(failed, `analytics requests that failed: ${failed.join(', ')}`).toHaveLength(0);
  });

  test('clause 2: both served skills answer 200 with their own heading', async ({ page }) => {
    // These are fetched BY AGENTS from the live site, so a deploy that drops them breaks
    // something no page check would notice. Fetched through the browser so the check sees the
    // same origin and service worker a real reader does.
    await page.goto(`${LIVE}/`, { waitUntil: 'domcontentloaded' });

    for (const [path, heading] of [
      ['/skills/bioimageio-models/SKILL.md', 'name: bioimageio-models'],
      ['/skills/bioengine/SKILL.md', 'name: bioengine'],
    ] as const) {
      expect(await statusOf(page, path), `${path} status`).toBe(200);
      const body = await page.evaluate(async (p) => (await fetch(p)).text(), path);
      expect(body.length, `${path} is suspiciously short`).toBeGreaterThan(10000);
      expect(body, `${path} does not carry its own frontmatter`).toContain(heading);
    }
  });

  test('clause 2: the AI instructions button copies the models skill prompt', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await openGrid(page, GRIDS.models);

    await page.locator('[data-testid="copy-agent-instructions"]').first().click();
    await page.waitForTimeout(2500);

    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied.length, 'nothing was copied').toBeGreaterThan(40);
    // It must name the models skill rather than any prompt at all, which is the defect that
    // was fixed: the copied text covered models only, and had to say so.
    expect(copied, 'the copied prompt does not point at the models skill')
      .toContain('bioimageio-models');
  });

  test('row: a model grid card shows one published state, not a duplicate', async ({ page }) => {
    // Cards rendered the published chip twice, as "model | Published | Published".
    //
    // THIS GUARD IS DORMANT TODAY, and saying so is the point. Measured on the live grid: 0 of
    // 12 cards carry the word "Published" at all, because the public models grid no longer
    // renders a state chip. So the duplicate count is 0 for a reason that has nothing to do
    // with the fix. The case is kept rather than deleted because it costs nothing and it bites
    // the moment a state chip comes back, but it is listed as dormant in the coverage table
    // instead of being counted as live cover for that regression.
    //
    // The count of cards carrying the chip is asserted too, so the day it returns this check
    // goes RED here and whoever sees it knows the guard has woken up rather than broken.
    await openGrid(page, GRIDS.models);
    const seen = await page.evaluate(() => {
      const texts = Array.from(document.querySelectorAll('.MuiPaper-root'))
        .map((p) => (p.textContent || '').replace(/\s+/g, ' '));
      return {
        cards: texts.length,
        withChip: texts.filter((t) => /Published/.test(t)).length,
        duplicated: texts.filter((t) => (t.match(/Published/g) || []).length > 1).length,
      };
    });
    expect(seen.duplicated, 'cards showing Published more than once').toBe(0);
    expect(
      seen.withChip,
      'a card now carries a Published chip again: this guard was dormant, re-read it and give it a real precondition',
    ).toBe(0);
  });

  test('the models grid is ordered by test score', async ({ page }) => {
    // The grid's order is what the row calls out, and a change here is how a failed test run
    // writing a published report would show up.
    await openGrid(page, GRIDS.models);
    const nicknames = await shownNicknames(page);
    expect(nicknames.length).toBeGreaterThanOrEqual(6);

    // THE SCORES THEMSELVES, not the order's stability.
    //
    // An earlier version of this case only compared two loads with each other. That passes under
    // ANY fixed order: the site fetches its corpus with `order_by=created_at>` and ranks it in
    // the browser, so losing the ranking would leave a perfectly stable created_at order and a
    // stability check would stay green. Measured on the live collection: the first page in
    // created_at order is twelve models that all score 7.3824, while the twelve on screen score
    // 7.7586 down to 7.6716.
    //
    // So the check reads the scores from the same place the site does, the test-reports
    // collection, and asserts the page shows the TOP ones. The SEQUENCE OF SCORES is compared,
    // not the aliases: ties are broken by downloads and then by name, which may legitimately
    // move two equally scored models past each other, and a check that forbids that would be red
    // for a reason nobody needs to act on.
    // The return type is written out, not inferred. The two returns below differ, and without this
    // the union of them gives `scores` the type `Record<string, number> | {}`, which cannot be
    // indexed by a string: `npm run typecheck:tests` fails with TS7053 at the line that reads a
    // score by nickname. The empty-map branch is the one that makes it a union, and it is kept
    // because the check has to be able to say WHY it could not read its sources.
    type Measured = {
      ok: boolean;
      status: string;
      scores: Record<string, number>;
      top: number[];
      corpusSize?: number;
    };

    const measured: Measured = await page.evaluate(async (): Promise<Measured> => {
      const base = 'https://hypha.aicell.io/bioimage-io/artifacts';
      const published = encodeURIComponent(JSON.stringify({ type: 'published-model' }));
      const models = encodeURIComponent(JSON.stringify({ type: 'model' }));
      const reportsRes = await fetch(
        `${base}/test-reports/children?pagination=true&limit=2000&filters=${published}`,
      );
      const modelsRes = await fetch(
        `${base}/bioimage.io/children?pagination=true&limit=2000&stage=false&order_by=created_at%3E&filters=${models}`,
      );
      if (!reportsRes.ok || !modelsRes.ok) {
        return { ok: false, status: `${reportsRes.status}/${modelsRes.status}`, scores: {}, top: [] };
      }
      const scores: Record<string, number> = {};
      const reports = await reportsRes.json();
      for (const r of reports.items || reports) {
        // A report's alias is the model's behind a `test-report-` prefix, which is how the site
        // joins the two collections.
        const alias = (r.alias || (r.id || '').split('/').pop() || '').replace(/^test-report-/, '');
        const score = Number(r.manifest?.score);
        if (alias && !Number.isNaN(score)) scores[alias] = score;
      }
      const corpus = await modelsRes.json();
      const items = corpus.items || corpus;
      // A model with no report ranks at 0 rather than vanishing, which is what the site does.
      const ranked = items
        .map((m: any) => scores[m.alias || (m.id || '').split('/').pop()] ?? 0)
        .sort((a: number, b: number) => b - a);
      return { ok: true, status: 'ok', scores, top: ranked.slice(0, 12), corpusSize: items.length };
    });

    // If the reports collection cannot be read, say so rather than passing on an empty map:
    // every score would be 0, every sequence would match, and the check would be vacuous.
    expect(measured.ok, `the score sources could not be read (${measured.status})`).toBe(true);
    expect(Object.keys(measured.scores).length, 'no scores were read, so this check proves nothing')
      .toBeGreaterThan(50);

    const round = (n: number) => Number(n.toFixed(6));
    const onScreen = nicknames.slice(0, measured.top.length).map((n) => round(measured.scores[n] ?? 0));
    expect(onScreen, 'the first page is not the highest scoring models').toEqual(
      measured.top.map(round),
    );

    // The order is also STABLE between two loads, which is a separate promise: paging over a
    // per-request tie break once returned three models twice and three not at all.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(cardLinks(page).first()).toBeVisible({ timeout: 60000 });
    const again = await shownNicknames(page);
    expect(again.join(), 'the grid order is not stable between two loads').toBe(nicknames.join());
  });

  test('search for a known model finds it', async ({ page }) => {
    await openGrid(page, GRIDS.models);
    await searchBox(page).fill('NucleiSegmentationBoundaryModel');
    await page.waitForTimeout(5000);
    await expect(cardLinks(page).first()).toBeVisible({ timeout: 60000 });
    const found = await shownNicknames(page);
    expect(found, 'searching a model by its exact name did not find it').toContain('affable-shark');
  });
});
