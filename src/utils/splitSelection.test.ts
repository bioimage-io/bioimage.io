import { splitAfterListing } from './splitSelection';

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
  it('keeps a selection that still exists, with or without choices', () => {
    expect(splitAfterListing('other', found, {})).toBe('other');
    expect(splitAfterListing('other', found, { a: 'train' })).toBe('other');
  });
});
