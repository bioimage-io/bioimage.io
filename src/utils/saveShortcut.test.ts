import { isSaveShortcut } from './saveShortcut';

const press = (key: string, ...held: string[]) => ({
  key,
  code: held.find((h) => h.startsWith('Key')) ?? '',
  ctrlKey: held.includes('ctrl'),
  metaKey: held.includes('meta'),
  altKey: held.includes('alt'),
  shiftKey: held.includes('shift'),
});

it.each([
  ['Ctrl+S', press('s', 'ctrl'), false, true],
  ['Ctrl+S with Caps Lock', press('S', 'ctrl'), false, true],
  ['Cmd+S on a Mac', press('s', 'meta'), true, true],
  ['Ctrl+S on a Mac', press('s', 'ctrl'), true, false],
  ['AltGr+S, a letter in Polish', press('ś', 'ctrl', 'alt'), false, false],
  ['AltGr+S where it gives no letter', press('s', 'ctrl', 'alt'), false, false],
  ['Ctrl+Shift+S, a tool of some browsers', press('S', 'ctrl', 'shift'), false, false],
  ['Ctrl and the S key, set to Cyrillic', press('ы', 'ctrl', 'KeyS'), false, true],
  ['Ctrl and the S key where it types an o', press('o', 'ctrl', 'KeyS'), false, false],
  ['s alone', press('s'), false, false],
  ['Ctrl+R', press('r', 'ctrl'), false, false],
])('%s', (_name, event, mac, saves) => {
  expect(isSaveShortcut(event, mac)).toBe(saves);
});
