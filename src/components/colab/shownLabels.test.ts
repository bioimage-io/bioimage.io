import { clickLabelRow } from './shownLabels';

describe('clicking a label row', () => {
  it('shows a hidden label and follows it', () => {
    expect(clickLabelRow({ shown: ['a'], selected: 'a' }, 'b')).toEqual({ shown: ['a', 'b'], selected: 'b' });
  });

  it('selects a shown label that is not followed, and keeps it shown', () => {
    expect(clickLabelRow({ shown: ['a', 'b'], selected: 'b' }, 'a')).toEqual({ shown: ['a', 'b'], selected: 'a' });
  });

  it('hides the followed label and follows the last one still shown', () => {
    expect(clickLabelRow({ shown: ['a', 'b', 'c'], selected: 'b' }, 'b')).toEqual({ shown: ['a', 'c'], selected: 'c' });
  });

  it('refuses a ninth label', () => {
    const full = { shown: ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'], selected: 'h' };
    expect(clickLabelRow(full, 'i')).toBe(full);
  });
});
