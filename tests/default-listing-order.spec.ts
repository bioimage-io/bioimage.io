// Browser pass for the default model listing: the first page must be in descending score, with
// the scores read from the test reports rather than from anything the page says about itself.
//
// Point this at the dev server for this branch:
//   E2E_BASE_URL=http://localhost:3095 npx playwright test tests/default-listing-order.spec.ts
//
// Reads the live collection and writes nothing.
import { test, expect } from '@playwright/test';

test.setTimeout(180_000);
const BASE = 'https://hypha.aicell.io';

test('the first page of the model listing is in descending score', async ({ page }) => {
  await page.setViewportSize({ width: 1680, height: 1050 });
  await page.goto('/#/models', { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.MuiCard-root', { timeout: 120_000 });
  // Let the listing settle: the card set must stop changing before it is read.
  let previous = '';
  for (let i = 0; i < 12; i += 1) {
    await page.waitForTimeout(1_500);
    const now = (await page.locator('.MuiCard-root a[href*="/artifacts/"]').evaluateAll(
      (as) => as.map((a) => (a.getAttribute('href') || '').split('/').pop() || ''),
    )).join(',');
    if (now && now === previous) break;
    previous = now;
  }
  const aliases = previous.split(',').filter(Boolean).slice(0, 10);
  expect(aliases.length).toBe(10);

  // The scores come from the reports collection, independently of the page.
  const filters = encodeURIComponent(JSON.stringify({ type: 'published-model' }));
  const resp = await page.request.get(
    `${BASE}/bioimage-io/artifacts/test-reports/children?pagination=true&limit=2000&filters=${filters}`,
  );
  const items = (await resp.json()).items || [];
  const scoreOf: Record<string, number> = {};
  for (const r of items) {
    const alias = (String(r.id || '').split('/').pop() || '').replace(/^test-report-/, '');
    const s = Number(r.manifest?.score);
    if (alias && !Number.isNaN(s)) scoreOf[alias] = s;
  }

  const scores = aliases.map((a) => scoreOf[a]);
  // eslint-disable-next-line no-console
  console.log('\nfirst 10 cards on /#/models, with the score from each model\'s test report:');
  aliases.forEach((a, i) => {
    // eslint-disable-next-line no-console
    console.log(`  ${String(i + 1).padStart(2)}. ${a.padEnd(28)} ${scores[i]}`);
  });

  for (const [i, s] of scores.entries()) {
    expect(s, `no report score found for ${aliases[i]}`).not.toBeUndefined();
  }
  // Descending, which is the claim.
  for (let i = 1; i < scores.length; i += 1) {
    expect(scores[i], `${aliases[i]} (${scores[i]}) outranks ${aliases[i - 1]} (${scores[i - 1]})`)
      .toBeLessThanOrEqual(scores[i - 1]);
  }
  // CONTROL: the scores must not be all equal, or "descending" would hold vacuously.
  expect(new Set(scores).size).toBeGreaterThan(1);
});
