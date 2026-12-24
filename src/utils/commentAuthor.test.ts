import { authorDisplay, authorInitials, captureName, looksLikeAuthId } from './commentAuthor';

// The four shapes below are the four rows the collection lane measured over the 27 stored review
// comments. The ids are invented in the same shapes; no real id or name is reproduced here.
describe('looksLikeAuthId', () => {
  it('recognises a provider id and the auto-nickname the review saw', () => {
    expect(looksLikeAuthId('github|10427812')).toBe(true);
    expect(looksLikeAuthId('auth0|5f3c8a1b2d')).toBe(true);
    expect(looksLikeAuthId('glacier-gojirasaurus-34123849')).toBe(true);
  });

  // THE CONTROL, and it is the one that stops this misfiring on real people: a hyphenated name
  // or an address must not be read as an id, or the UI would hide the name it has.
  it('does not read a person or an address as an id', () => {
    expect(looksLikeAuthId('Ada Lovelace')).toBe(false);
    expect(looksLikeAuthId('Jean-Luc Picard')).toBe(false);
    expect(looksLikeAuthId('mary-anne-smith')).toBe(false);
    expect(looksLikeAuthId('someone@example.org')).toBe(false);
    expect(looksLikeAuthId('')).toBe(false);
    expect(looksLikeAuthId(undefined)).toBe(false);
  });
});

describe('authorDisplay', () => {
  // 5 of 27: the id is an auto-nickname and a human name sits in the same record. This is the
  // case the review observed, and showing the name is the whole of the fix for it.
  it('shows the stored name when there is one', () => {
    const display = authorDisplay({
      userId: 'glacier-gojirasaurus-34123849',
      userName: 'Ada Lovelace',
    });
    expect(display).toEqual({
      text: 'Ada Lovelace',
      nameMissing: false,
      identifier: 'glacier-gojirasaurus-34123849',
    });
  });

  // 1 of 27: an address is not a display name, and it is still a person a reader recognises.
  it('shows an address when that is what was stored', () => {
    const display = authorDisplay({ userId: 'github|1', userName: 'someone@example.org' });
    expect(display.text).toBe('someone@example.org');
    expect(display.nameMissing).toBe(false);
  });

  // 19 of 27, the majority: userName IS the id, because nothing else was captured. Printing it
  // reads as a bug in the page and tells the reader nothing.
  it('says the name was not recorded rather than printing an auth subject', () => {
    const display = authorDisplay({ userId: 'github|10427812', userName: 'github|10427812' });
    expect(display.text).toBe('Name not recorded');
    expect(display.nameMissing).toBe(true);
    // The id is still carried, so the information is not destroyed, only kept out of the name.
    expect(display.identifier).toBe('github|10427812');
  });

  it('does the same when the stored name is an id that differs from the id field', () => {
    expect(authorDisplay({ userId: 'auth0|a', userName: 'github|b' }).nameMissing).toBe(true);
  });

  it('survives the shapes a partial record arrives in', () => {
    expect(authorDisplay({}).nameMissing).toBe(true);
    expect(authorDisplay(null).nameMissing).toBe(true);
    expect(authorDisplay({ userName: 42 as any }).nameMissing).toBe(true);
    expect(authorDisplay({ userId: 'github|1' }).nameMissing).toBe(true);
  });

  it('carries no em dash or en dash in what it says', () => {
    expect(authorDisplay({}).text).not.toMatch(/[—–]/);
  });
});

describe('authorInitials', () => {
  it('takes initials from a name and from an address', () => {
    expect(authorInitials(authorDisplay({ userId: 'x-y-1234', userName: 'Ada Lovelace' })))
      .toBe('AL');
    expect(authorInitials(authorDisplay({ userId: 'github|1', userName: 'someone@example.org' })))
      .toBe('SE');
  });

  // THE CONTROL for the avatar: an unnamed author must not get initials derived from an id, which
  // would look like a person's monogram.
  it('is a neutral mark when there is no name', () => {
    expect(authorInitials(authorDisplay({ userId: 'github|10427812', userName: 'github|10427812' })))
      .toBe('?');
  });
});

describe('captureName', () => {
  // THE CAUSE OF THE 19. The write path stored `user.name || user.id`, so an account with no name
  // had its id recorded as its display name, permanently and invisibly.
  it('stores nothing rather than an id when there is no name', () => {
    expect(captureName({ id: 'github|10427812' })).toBe('');
    expect(captureName({ id: 'glacier-gojirasaurus-34123849' })).toBe('');
    expect(captureName({ id: 'github|1', name: 'github|1' })).toBe('');
    expect(captureName(null)).toBe('');
  });

  it('prefers a real name, then an address', () => {
    expect(captureName({ id: 'github|1', name: 'Ada Lovelace' })).toBe('Ada Lovelace');
    expect(captureName({ id: 'github|1', email: 'someone@example.org' }))
      .toBe('someone@example.org');
    expect(captureName({ id: 'github|1', name: '  Ada Lovelace  ', email: 'second@example.org' }))
      .toBe('Ada Lovelace');
  });

  // The pair that matters: what is captured now must read back as a name, and what cannot be
  // captured must read back as missing rather than as an id.
  it('round-trips through authorDisplay', () => {
    const user = { id: 'github|1', name: 'Ada Lovelace' };
    expect(authorDisplay({ userId: String(user.id), userName: captureName(user) }).text)
      .toBe('Ada Lovelace');
    const anonymous = { id: 'github|2' };
    const display = authorDisplay({ userId: String(anonymous.id), userName: captureName(anonymous) });
    expect(display.nameMissing).toBe(true);
    expect(display.text).not.toContain('github|2');
  });
});
