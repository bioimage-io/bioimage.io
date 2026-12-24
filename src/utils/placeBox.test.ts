import { placeBox } from './placeBox';

const box = { width: 280, height: 195 };
const screen = { width: 1280, height: 900 };

it('hangs centred over what it belongs to when there is room', () => {
  expect(placeBox({ top: 400, bottom: 500, center: 640 }, box, screen)).toEqual({ top: 195, left: 500, arrow: 140, below: false });
});

it('stays in the window at either side, with the arrow still at the anchor', () => {
  const right = placeBox({ top: 400, bottom: 500, center: 1173 }, box, screen);
  expect(right.left + box.width).toBe(1272);
  expect(right.left + right.arrow).toBe(1173);
  const left = placeBox({ top: 400, bottom: 500, center: 60 }, box, screen);
  expect(left.left).toBe(8);
  expect(left.left + left.arrow).toBe(60);
});

it('moves down a little at the top edge as long as it does not lie on the anchor', () => {
  // The measured case: the box began 3 px above the window, and there are 10 px to the logo.
  expect(placeBox({ top: 202, bottom: 304, center: 640 }, box, screen)).toMatchObject({ top: 4, below: false });
});

it('goes below when there is no room above', () => {
  expect(placeBox({ top: 90, bottom: 190, center: 640 }, box, screen)).toMatchObject({ top: 200, below: true });
});
