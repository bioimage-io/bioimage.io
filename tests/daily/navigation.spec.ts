/**
 * What this file covers: the pages a visitor lands on still work.
 *
 * Read-only. No token, no GPU job, no write of any kind.
 */
import { test, expect } from '@playwright/test';
import { GRIDS, LIVE, cardLinks, openGrid, searchBox, shownNicknames, totalItems } from './live';

test.describe('navigation', () => {
  for (const [name, route] of Object.entries(GRIDS)) {
    test(`the ${name} grid loads cards`, async ({ page }) => {
      await openGrid(page, route);
      const n = await cardLinks(page).count();
      // A grid that renders one card is as broken as one that renders none, so the floor is
      // a real page of them rather than "at least one".
      expect(n, `${name} rendered ${n} card links`).toBeGreaterThanOrEqual(6);

      // Every card offers the browser a real destination (GitHub #167).
      const nicknames = await shownNicknames(page);
      expect(nicknames.length).toBe(n);
      for (const nick of nicknames) {
        expect(nick, `card href on ${name}`).toMatch(/^[a-z0-9-]+$/i);
      }
    });
  }

  test('search narrows the models grid', async ({ page }) => {
    await openGrid(page, GRIDS.models);
    const before = await shownNicknames(page);
    expect(before.length).toBeGreaterThanOrEqual(6);
    const totalBefore = await totalItems(page);

    // A term that matches a known, long-standing model rather than a word that might stop
    // matching when the collection changes.
    await searchBox(page).fill('nuclei');
    await page.waitForTimeout(4000);
    await expect(cardLinks(page).first()).toBeVisible({ timeout: 60000 });
    const after = await shownNicknames(page);

    expect(after.length, 'search returned nothing at all').toBeGreaterThan(0);

    // NARROWED, measured on the WHOLE result set and not on the page.
    //
    // A page holds twelve cards whether the collection has 185 matches or 40, so comparing the
    // twelve on screen cannot see narrowing at all: the previous version of this case accepted
    // "the same twelve in a different order" as a pass. The page prints its own total, measured
    // as "185 items" with no query and "40 items" for this one, and that is the number a search
    // has to move.
    const totalAfter = await totalItems(page);
    expect(totalBefore, 'the page did not print a total to compare').toBeGreaterThan(0);
    expect(totalAfter, 'search returned nothing at all').toBeGreaterThan(0);
    expect(totalAfter, `search did not narrow: ${totalBefore} items before, ${totalAfter} after`)
      .toBeLessThan(totalBefore);
  });

  test('a tag filter applies and can be cleared', async ({ page }) => {
    await openGrid(page, GRIDS.models);
    const before = await shownNicknames(page);

    await page.locator('[data-testid="TuneIcon"]').first().click();
    await expect(page.getByText('Filter by Tags')).toBeVisible();

    // A tag every version of this collection has carried.
    await page.getByRole('button', { name: 'electron-microscopy', exact: true }).click();
    await page.waitForTimeout(4000);

    // The panel STAYS OPEN after a pick. It used to close on every one, so choosing two tags
    // meant reopening it between them.
    await expect(page.getByText('Filter by Tags')).toBeVisible();

    const filtered = await shownNicknames(page);
    expect(filtered.length, 'the tag filter emptied the grid').toBeGreaterThan(0);
    expect(filtered.join(), 'the tag filter changed nothing').not.toBe(before.join());

    // Clear all, which is the other half of the same complaint: there was a way in and no way
    // out but reloading. Found by its accessible name, which counts the selection, so a
    // control that appeared without tracking the tags would not satisfy it.
    const clearAll = page.getByRole('button', { name: /^Clear all \d+ selected tags?$/ });
    await expect(clearAll).toBeVisible();
    await clearAll.click();
    await page.waitForTimeout(4000);
    await expect(cardLinks(page).first()).toBeVisible({ timeout: 60000 });

    const cleared = await shownNicknames(page);
    expect(cleared.length, 'clearing left the grid empty').toBeGreaterThanOrEqual(6);
    expect(cleared.join(), 'Clear all did not restore the unfiltered grid').toBe(before.join());

    // And the tags are gone from the address, not merely from the panel, which is what makes
    // the cleared state shareable and survive a reload.
    expect(page.url(), 'tags survived Clear all in the query string').not.toMatch(/tags=/);
  });

  test('a model page renders its metadata', async ({ page }) => {
    await page.goto(`${LIVE}/#/artifacts/affable-shark`, { waitUntil: 'domcontentloaded' });

    // The record's own heading, not a generic one, so an empty page cannot pass.
    await expect(page.getByRole('heading', { name: /NucleiSegmentationBoundaryModel/ }))
      .toBeVisible({ timeout: 60000 });

    // The three controls a visitor needs on a model page.
    await expect(page.getByRole('button', { name: 'Download' }).first()).toBeVisible();
    await expect(page.getByRole('button', { name: /Test Run Model/ })).toBeVisible();
    await expect(page.getByRole('button', { name: 'View Source' })).toBeVisible();

    // Metadata sections, which is what distinguishes a rendered record from a shell.
    const body = (await page.locator('body').innerText()).replace(/\s+/g, ' ');
    for (const section of ['Authors', 'License']) {
      expect(body, `model page is missing ${section}`).toContain(section);
    }

    // WHAT THE TEST RESULTS LOOK LIKE ON THIS PAGE, which is the half of coverage 1 that was
    // claimed and not checked. There is no pass or fail badge on a model page today: what the
    // test report feeds is the Compatibilities block, which lists each tool and the versions
    // this model was found to work with. Measured on affable-shark: bioimageio.core, bioengine,
    // biapy, careamics, deepimagej and ilastik, each with versions.
    //
    // Asserting the tool AND a version, because the heading alone survives a report that could
    // not be read: the block would render empty and the page would look fine.
    //
    // ALL THREE ARE WAITED FOR, not read once. The block renders its heading immediately and then
    // fetches the report: measured on a run that failed here, the page said "Compatibilities
    // Loading compatibility data..." at the moment the text was read. These are retrying
    // assertions, so a page that never finishes loading the report fails on the tool rather than
    // on a race. The heading used to be checked against a one-time snapshot of the page text,
    // sitting next to the two retrying assertions added for exactly that race.
    await expect(
      page.locator('body'),
      'the model page has no Compatibilities block, so its test report is not reaching it',
    ).toContainText('Compatibilities', { timeout: 60000 });
    // `\s*`, not `\s+`: toContainText matches against textContent, which joins elements with no
    // separator at all, so the tool and its version arrive as "bioimageio.core0.12.1". Measured
    // on a run that failed on `\s+` while the block was rendering correctly.
    await expect(
      page.locator('body'),
      'the Compatibilities block names no tool and its version, so the test report is not reaching it',
    ).toContainText(/bioimageio\.core\s*\d+\.\d+\.\d+/, { timeout: 60000 });
    await expect(
      page.getByText(/Loading compatibility data/i),
      'the Compatibilities block is still loading after its data should have arrived',
    ).toHaveCount(0, { timeout: 60000 });
  });

  test('Docs and About load', async ({ page }) => {
    await page.goto(`${LIVE}/#/about`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('body')).toContainText(/BioImage/i, { timeout: 60000 });

    // Docs is a separate target rather than a hash route, so it is checked as one.
    const docs = page.getByRole('link', { name: 'Docs' }).first();
    await expect(docs).toHaveAttribute('href', /\/docs/);
    const href = await docs.getAttribute('href');
    const res = await page.request.get(href as string);
    expect(res.status(), `Docs at ${href}`).toBeLessThan(400);
  });
});
