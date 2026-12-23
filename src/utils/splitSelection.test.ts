import { splitAfterListing, splitContentsKnown, splitPendingText } from './splitSelection';

const found = [{ name: 'trained' }, { name: 'other' }];

describe('splitAfterListing', () => {
  it('opens the first saved split when nothing was started', () => {
    expect(splitAfterListing(null, found, {})).toBe('trained');
    expect(splitAfterListing(null, found, { a: 'unused' })).toBe('trained');
    expect(splitAfterListing(null, [], {})).toBeNull();
  });
  it('stays on the new split once images have been assigned', () => {
    expect(splitAfterListing(null, found, { a: 'train', b: 'unused' })).toBeNull();
    expect(splitAfterListing(null, found, { a: 'test' })).toBeNull();
  });
  it('stays on the new split once it has been given a name', () => {
    expect(splitAfterListing(null, found, {}, true)).toBeNull();
  });
  it('keeps a selection that still exists, with or without choices', () => {
    expect(splitAfterListing('other', found, {})).toBe('other');
    expect(splitAfterListing('other', found, { a: 'train' })).toBe('other');
  });
});

describe('splitContentsKnown', () => {
  it('is true for a new split, which has none', () => {
    expect(splitContentsKnown(null, 'cells', null)).toBe(true);
  });
  it('is false for another label\'s split of the same name', () => {
    expect(splitContentsKnown('default', 'nuclei', { name: 'default', label: 'cells' })).toBe(false);
  });
  it('is false until the contents are those of the split selected now', () => {
    expect(splitContentsKnown('b', 'cells', null)).toBe(false);
    expect(splitContentsKnown('b', 'cells', { name: 'a', label: 'cells' })).toBe(false);
    expect(splitContentsKnown('b', 'cells', { name: 'b', label: 'cells' })).toBe(true);
  });
});

it('tells a split still loading from one that did not load', () => {
  expect(splitPendingText(true, false)).toBeNull();
  expect(splitPendingText(false, true)).toBe('Loading split...');
  expect(splitPendingText(false, false)).toBe('Split not loaded');
});
