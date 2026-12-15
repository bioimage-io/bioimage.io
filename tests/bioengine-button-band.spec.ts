import { test, expect } from '@playwright/test';
import { BASE_URL } from './baseUrl';

/**
 * Where the BioEngine button actually lands, measured in a real browser.
 *
 * The button is centred between the FIRST CARD's left border and the left edge of the search
 * box. That midpoint cannot be written as a constant: the card grid hands its undividable
 * leftover width to the first column as an auto margin, so the card's border moves with the
 * viewport, measured between 0 and 29px away from the row's own edge.
 *
 * The unit cases feed `getBoundingClientRect` by hand, because jsdom reports every box as 0x0.
 * That proves the arithmetic and cannot prove the layout: only a browser lays the grid out. So
 * this spec reads the three boxes from the rendered page and checks the button's centre sits on
 * the midpoint, at the widths where the band is positioned at all.
 *
 * NO TOKEN AND NO GPU. The Applications page is public, so this runs on a plain dev server and
 * is part of the default suite rather than behind an opt-in flag.
 *
 * 1120 is the breakpoint: below it the button is in normal flow above the search box, with no
 * absolute positioning and therefore no midpoint to check. It is included because it is the
 * first width at which the rule applies, which is where an off-by-one in the breakpoint would
 * show up.
 */

const WIDTHS = [1440, 1200, 1120];
/** The owner's tolerance, and it is about the measurement rather than the layout: a browser
 *  reports fractional pixels and the component rounds its measurement to one decimal. */
const TOLERANCE_PX = 2;

test.describe('the BioEngine button is centred between the first card and the search box', () => {
  // The waits below add up to more than playwright.config.ts's `timeout: 30000`, which would
  // kill the test before any of them could report what was missing. Raised here, explicitly,
  // rather than left as three numbers that can never be reached.
  test.setTimeout(75000);

  for (const width of WIDTHS) {
    test(`at ${width}px, the button's centre is on the midpoint`, async ({ page }) => {
      await page.setViewportSize({ width, height: 1000 });
      await page.goto(`${BASE_URL}/#/applications`);

      // `first-card-item` sits on index 0 of BOTH maps in ArtifactGrid.tsx, the skeleton one
      // and the real-card one, so its presence does NOT mean the fetch has landed. The two
      // columns carry the same sx (minWidth, maxWidth, margin: '0 auto'), so the geometry this
      // spec measures is the same either way, and a reviewer measured delta 0.0 with a skeleton
      // under it. The loop below still waits for a real card, so the spec measures the state
      // its name describes instead of relying on that equivalence holding after an edit.
      const firstItem = page.getByTestId('first-card-item');
      await expect(firstItem).toBeVisible({ timeout: 40000 });
      const band = page.getByTestId('open-bioengine-band');
      await expect(band).toBeVisible();

      // READ IT UNTIL THE PAGE HOLDS STILL, then assert once. The grid swaps skeleton columns
      // for real ones as the fetch lands, and the first column is a DIFFERENT NODE on each side
      // of that swap, so a read taken in the gap finds no first card at all. Measured: at 1200
      // this failed about one run in three, after `toBeVisible()` had already passed, which is
      // the shape of a test that reports the loading state as a layout defect. The geometry
      // assertion below is still a single strict check; only the presence of the three elements
      // is waited for.
      //
      // Each element is also reported by NAME when it is missing. Returning a bare null here
      // once cost a re-run to find out which of the three it was: "something was absent" is not
      // a measurement, and the three have different causes.
      const readBoxes = () => page.evaluate(() => {
        const item = document.querySelector('[data-testid="first-card-item"]');
        const card = (item?.firstElementChild as HTMLElement | null) ?? (item as HTMLElement | null);
        const bandEl = document.querySelector('[data-testid="open-bioengine-band"]');
        const button = bandEl?.querySelector('a');
        const search = document.querySelector('input[type="text"], input[placeholder]');
        // A loading column holds only MUI Skeletons and therefore no text at all; a real card
        // shows the artifact's name. That is the discriminator rather than a class name or a
        // tag, both of which an edit to the card's markup would quietly change.
        const stillSkeleton = !!item && (item.textContent || '').trim().length === 0;
        const missing = [
          !card && 'the first card',
          stillSkeleton && 'a real card in the first column (it is still a loading skeleton)',
          !button && 'the button inside the band',
          !search && 'the search box',
        ].filter(Boolean) as string[];
        const r = (el: Element) => {
          const b = el.getBoundingClientRect();
          return { left: b.left, right: b.right, width: b.width };
        };
        return {
          missing,
          card: card ? r(card) : null,
          button: button ? r(button) : null,
          search: search ? r(search) : null,
        };
      });

      let boxes = await readBoxes();
      const deadline = Date.now() + 25000;
      while (boxes.missing.length > 0 && Date.now() < deadline) {
        await page.waitForTimeout(250);
        boxes = await readBoxes();
      }

      expect(boxes.missing, `absent from the page: ${boxes.missing.join(', ')}`).toEqual([]);
      const card = boxes.card!;
      const button = boxes.button!;
      const search = boxes.search!;

      const midpoint = (card.left + search.left) / 2;
      const buttonCentre = button.left + button.width / 2;
      console.log(
        `[spec] ${width}px  card.left=${card.left.toFixed(1)}  search.left=${search.left.toFixed(1)}` +
          `  midpoint=${midpoint.toFixed(1)}  button.centre=${buttonCentre.toFixed(1)}` +
          `  delta=${(buttonCentre - midpoint).toFixed(1)}`,
      );

      // Sanity first: a card to the LEFT of the search box, or a zero-width button, would make
      // the midpoint meaningless and the comparison below pass for the wrong reason.
      expect(card.left).toBeLessThan(search.left);
      expect(button.width).toBeGreaterThan(100);

      expect(Math.abs(buttonCentre - midpoint)).toBeLessThanOrEqual(TOLERANCE_PX);
    });
  }
});
