import { test, expect, Page } from '@playwright/test';
import fs from 'fs';
import path from 'path';
import { COLLECTION_CONFIG_URL, COLLECTION_PARTNERS_PATH } from '../src/config/collection';
import { BASE_URL } from './baseUrl';

/**
 * The partner row, read from the collection's published config.
 *
 * Signed out and read only. Nothing here writes to any artifact: every case loads public
 * pages and the only interception is of an outbound GET to GitHub Pages.
 *
 * Run against a dev server on this checkout:
 *   BROWSER=none PORT=3082 ./node_modules/.bin/react-scripts start
 *   E2E_BASE_URL=http://localhost:3082 npx playwright test tests/partners-from-collection-pages.spec.ts
 */

test.use({
  baseURL: BASE_URL,
  serviceWorkers: 'block',
  launchOptions: { args: ['--disable-gpu'] },
});

test.describe.configure({ timeout: 3 * 60 * 1000 });

const SHOT_DIR = path.join(__dirname, 'screenshots');

/** The id the collection publishes for the partner this row is about. */
const NEW_PARTNER_ID = 'morphographx';
const NEW_PARTNER_NAME = 'MorphoGraphX';

/** The partners as the collection publishes them. The page has to show these, however many. */
async function publishedPartners(): Promise<Array<{ id: string; name: string; tags?: string[] }>> {
  const response = await fetch(COLLECTION_CONFIG_URL);
  const config = await response.json();
  return COLLECTION_PARTNERS_PATH.reduce((part: any, key) => part[key], config);
}

/** The partners in the Hypha record, the second source. It is brought up to date by itself. */
async function recordedPartnerNames(): Promise<string[]> {
  const response = await fetch('https://hypha.aicell.io/bioimage-io/artifacts/bioimage.io');
  const { manifest } = await response.json();
  return manifest.config.partners.map((partner: { name: string }) => partner.name).sort();
}

/** How many models of the grid carry one of the partner's tags, asked of the store. */
async function modelsOf(partnerId: string): Promise<number> {
  const partner = (await publishedPartners()).find((entry) => entry.id === partnerId);
  const tags = (partner?.tags ?? [partnerId]).map((tag) => tag.toLowerCase());
  const filters = encodeURIComponent(JSON.stringify({ type: 'published-model' }));
  const response = await fetch(
    `https://hypha.aicell.io/bioimage-io/artifacts/test-reports/children?pagination=true&limit=2000&filters=${filters}`,
  );
  const { items } = await response.json();
  return items.filter((item: any) =>
    (item.manifest?.tags ?? []).some((tag: unknown) => tags.includes(String(tag).toLowerCase()))).length;
}

/**
 * Collect every console line, so a case can assert WHICH source answered instead of inferring
 * it from a count. A count is a weak oracle here: if the fallback silently stopped running,
 * a case that only counted logos would still be green for whichever list it happened to get.
 */
function consoleLines(page: Page): string[] {
  const lines: string[] = [];
  page.on('console', (message) => lines.push(message.text()));
  return lines;
}

/**
 * The partner names on the page, in DOM order.
 *
 * The row reshuffles itself every five seconds, so this reads the names rather than the order,
 * and every assertion below is on the SET.
 */
async function partnerNames(page: Page): Promise<string[]> {
  const row = page.getByTestId('partner-scroll');
  await row.waitFor({ state: 'visible', timeout: 60 * 1000 });
  // The list arrives in one setState, so waiting for a non-empty row is enough: there is no
  // intermediate render with some of the partners in it.
  await expect.poll(async () => (await row.locator('img[alt]').count()) > 0, {
    timeout: 60 * 1000,
  }).toBe(true);
  return row.locator('img[alt]').evaluateAll((images) =>
    images.map((image) => (image as HTMLImageElement).alt),
  );
}

/**
 * Stop the five-second reshuffle before a screenshot. Hovering a tile sets the component's
 * "user is interacting" flag, which pauses the reorder for as long as the pointer stays there.
 */
async function holdTheRowStill(page: Page) {
  await page.getByTestId('partner-scroll').locator('img[alt]').first().hover();
  await page.waitForTimeout(500);
}

/**
 * Bring the new partner into the capture. The row is a horizontal scroller, so at 390 it shows
 * four of them and the newest one is off the right edge: a screenshot taken where the
 * row happens to be sitting would not show the thing this change is about.
 */
async function bringNewPartnerIntoView(page: Page) {
  await holdTheRowStill(page);
  await page
    .getByTestId('partner-scroll')
    .getByRole('button', { name: NEW_PARTNER_NAME })
    .scrollIntoViewIfNeeded();
  // Off the row again, which hides the tooltip the hover raised after 800 ms. That tooltip
  // covers the heading and would be in the capture. The reorder stays paused for three more
  // seconds after the pointer leaves, which is the window these screenshots are taken in.
  await page.mouse.move(5, 5);
  await page.waitForTimeout(400);
}

/**
 * Wait for real resource cards, not for skeletons.
 *
 * The grid renders a full page of placeholder tiles while it fetches, and they are the same
 * elements as the real ones. Waiting only for a tile would photograph the skeletons and call it
 * a working page, which is what the first run of this spec did. The id chip is only on a card
 * that has data, so that is the signal, and the count has to hold still before it is believed.
 */
async function waitForCards(page: Page) {
  const cards = page.locator('.MuiGrid-item');
  const body = page.locator('body');
  let settled = 0;
  let previous = -1;
  await expect
    .poll(
      async () => {
        const text = await body.innerText();
        const count = /ID:/.test(text) ? await cards.count() : -1;
        settled = count === previous && count > 0 ? settled + 1 : 0;
        previous = count;
        return settled >= 3;
      },
      { timeout: 90 * 1000, intervals: Array(60).fill(1000) },
    )
    .toBe(true);
  return cards;
}

test('the front page shows the partners the collection publishes, including the newest one', async ({
  page,
}) => {
  const logs = consoleLines(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#/models');

  const names = await partnerNames(page);
  console.log(`partners at 1440: ${names.length} -> ${names.join(', ')}`);
  expect(names).toContain(NEW_PARTNER_NAME);
  const published = (await publishedPartners()).map((partner) => partner.name);
  expect([...names].sort()).toEqual([...published].sort());

  const source = logs.find((line) => line.includes('[partnerService]'));
  console.log(`source line: ${source}`);
  expect(source).toContain('from the collection config');

  await bringNewPartnerIntoView(page);
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  await page.screenshot({ path: path.join(SHOT_DIR, 'partners-1440.png'), fullPage: false });

  await page.setViewportSize({ width: 390, height: 844 });
  const narrow = await partnerNames(page);
  console.log(`partners at 390: ${narrow.length}`);
  expect([...narrow].sort()).toEqual([...published].sort());
  expect(narrow).toContain(NEW_PARTNER_NAME);
  await bringNewPartnerIntoView(page);
  await page.screenshot({ path: path.join(SHOT_DIR, 'partners-390.png'), fullPage: false });
});

test('the new partner has a page of its own, filtered to its resources', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#/models');
  await partnerNames(page);

  // Clicked, not typed into the address bar, because the click handler is the thing under test:
  // it has to find the partner in the list the service returned.
  await page.getByTestId('partner-scroll').getByRole('button', { name: NEW_PARTNER_NAME }).click();
  await expect.poll(() => page.url(), { timeout: 30 * 1000 }).toContain(
    `partner=${NEW_PARTNER_ID}`,
  );

  const body = page.locator('body');
  await expect(page.getByTestId('active-partner')).toContainText('MorphoGraphX', {
    timeout: 30 * 1000,
  });

  const cards = await waitForCards(page);

  const text = await body.innerText();
  const ids = [...text.matchAll(/ID:\s*([a-z0-9][a-z0-9-]*)/g)].map((m) => m[1]);
  const shown = text.match(/Showing[^\n]*/)?.[0] ?? '(no "Showing" line)';
  // Read each card's own text, not the page's. The partner's name is also on the logo in the
  // row above and in the filter chip, so a page-wide search for it matches whether or not a
  // single card is on screen.
  const cardText = await cards.allInnerTexts();
  const tagged = cardText.filter((entry) => entry.includes('morphographx'));
  console.log(`partner page line: ${shown}`);
  console.log(`cards: ${cardText.length}  ids: ${ids.join(', ')}`);
  console.log(`card titles: ${cardText.map((entry) => entry.split('\n')[0]).join(' | ')}`);

  // As many as the store holds for the partner's tags. More are published over time.
  const published = await modelsOf(NEW_PARTNER_ID);
  expect(published, 'models of the partner in the store').toBeGreaterThan(0);
  // The grid shows them twelve at a time.
  const onThePage = Math.min(published, 12);
  expect(ids.length).toBe(onThePage);
  expect(cardText.length).toBe(onThePage);
  // Each card really is one of the partner's, by the tag the filter selects on.
  expect(tagged.length).toBe(onThePage);
  expect(shown).toContain('MorphoGraphX');
  await page.screenshot({
    path: path.join(SHOT_DIR, 'partners-morphographx-page.png'),
    fullPage: false,
  });
});

test('with the collection config unreachable, the Hypha record carries the row', async ({
  page,
}) => {
  const logs = consoleLines(page);
  // Every request to GitHub Pages fails, which is the outage this fallback exists for. Nothing
  // else on the page is touched.
  await page.route('**/bioimage-io.github.io/**', (route) => route.abort('failed'));

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#/models');

  const names = await partnerNames(page);
  console.log(`partners with Pages blocked: ${names.length} -> ${names.join(', ')}`);
  expect([...names].sort()).toEqual(await recordedPartnerNames());

  const fellBack = logs.filter((line) => line.includes('[partnerService]'));
  console.log(`source lines: ${fellBack.join(' | ')}`);
  expect(fellBack.some((line) => line.includes('falling back to Hypha'))).toBe(true);
  expect(fellBack.some((line) => line.includes('from the Hypha record (fallback)'))).toBe(true);

  // Nothing breaks: the grid still fetches and renders real models beneath the row. A page of
  // skeletons would satisfy "the body has text in it", which is why this waits for the cards.
  const cards = await waitForCards(page);
  const ids = [...(await page.locator('body').innerText()).matchAll(/ID:\s*([a-z0-9][a-z0-9-]*)/g)]
    .map((m) => m[1]);
  console.log(`cards with Pages blocked: ${await cards.count()}  first ids: ${ids.slice(0, 4).join(', ')}`);
  expect(await cards.count()).toBeGreaterThan(0);

  // The partner ICONS are served from the same host, so they are blank in this capture. That is
  // the icon URLs the two sources publish, not anything this change does: the row itself is
  // complete and every name is on it.
  await page.screenshot({
    path: path.join(SHOT_DIR, 'partners-1440-pages-blocked.png'),
    fullPage: false,
  });
});

test('with the collection config hanging rather than failing, the row still arrives', async ({
  page,
}) => {
  const logs = consoleLines(page);
  // NOT route.abort. An aborted request settles, so the fallback runs immediately and this case
  // would pass with no timeout in the service at all, which is exactly how the defect survived
  // round 1. A handler that never calls route.fulfill, route.abort or route.continue leaves the
  // request outstanding for the life of the page, which is what a stalled CDN edge looks like.
  await page.route('**/bioimage-io.github.io/**', () => {});

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#/models');

  const names = await partnerNames(page);
  console.log(`partners with Pages hanging: ${names.length} -> ${names.join(', ')}`);
  expect([...names].sort()).toEqual(await recordedPartnerNames());

  const fellBack = logs.filter((line) => line.includes('[partnerService]'));
  console.log(`source lines: ${fellBack.join(' | ')}`);
  // The message names the timeout, so a reader can tell this outage from a refused connection.
  expect(fellBack.some((line) => line.includes('no answer within'))).toBe(true);
  expect(fellBack.some((line) => line.includes('from the Hypha record (fallback)'))).toBe(true);

  const cards = await waitForCards(page);
  console.log(`cards with Pages hanging: ${await cards.count()}`);
  expect(await cards.count()).toBeGreaterThan(0);
});

test('the two long names are never neighbours, through several reshuffles of the live row', async ({
  page,
}) => {
  // The unit tests cover ten thousand orders against a seeded generator, which is far more than
  // a browser can watch. What they cannot show is that the component is actually calling the
  // repaired shuffle, so this watches the real row reorder itself a few times.
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/#/models');
  await partnerNames(page);

  const orders: string[] = [];
  const reshuffles = 4;
  for (let i = 0; i < reshuffles; i++) {
    const names = await partnerNames(page);
    orders.push(names.join(','));
    const zero = names.indexOf('ZeroCostDL4Mic');
    const everywhere = names.indexOf('DL4MicEverywhere');
    expect(zero).toBeGreaterThanOrEqual(0);
    expect(everywhere).toBeGreaterThanOrEqual(0);
    expect(Math.abs(zero - everywhere)).toBeGreaterThan(1);
    // The row reorders on a five second timer, and the pointer must stay off it or the
    // component treats the visit as interaction and pauses the reorder.
    await page.mouse.move(5, 5);
    await page.waitForTimeout(5600);
  }

  // The row really did reorder, rather than sitting still and passing four times over.
  const distinct = new Set(orders);
  console.log(`distinct orders seen in ${reshuffles} samples: ${distinct.size}`);
  console.log(orders.map((order, i) => `  ${i}: ${order}`).join('\n'));
  expect(distinct.size).toBeGreaterThan(1);
});
