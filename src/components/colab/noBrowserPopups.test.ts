import fs from 'fs';
import path from 'path';

/**
 * The dataset page asks and reports beside the thing it is about, never in a
 * browser popup: window.confirm and window.alert block the whole tab, cannot
 * be styled or tested in a real browser, and put an error far from its cause.
 * Asserted as source text, because a popup is exactly what a mounted test in
 * jsdom does not show you unless it looks for it.
 */
const PAGE = fs.readFileSync(path.join(__dirname, 'DatasetOverview.tsx'), 'utf8');

it('the dataset page uses no browser confirm or alert', () => {
  expect(PAGE).not.toMatch(/window\.(confirm|alert)\s*\(/);
  expect(PAGE).not.toMatch(/(^|[^.\w])(confirm|alert)\s*\(/m);
});

it('asks before deleting an annotation, beside it', () => {
  expect(PAGE).toMatch(/data-testid="confirm-delete-annotation"/);
  expect(PAGE).toMatch(/data-testid="delete-annotation-error"/);
});
