export const isMac = (): boolean => navigator.platform.includes('Mac');

/**
 * Whether this key press means "save": Cmd+S on a Mac, Ctrl+S everywhere else.
 *
 * Alt must be up. AltGr is Ctrl and Alt together on Windows, and AltGr+S types a letter in Polish.
 */
export function isSaveShortcut(
  event: Pick<KeyboardEvent, 'key' | 'code' | 'ctrlKey' | 'metaKey' | 'altKey' | 'shiftKey'>,
  mac: boolean = isMac(),
): boolean {
  const held = mac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey;
  // Caps Lock gives a capital S. A keyboard set to Cyrillic or Greek gives a letter of its own there.
  const isS = event.key.toLowerCase() === 's' || (event.code === 'KeyS' && !/^[a-z]$/i.test(event.key));
  return held && !event.altKey && !event.shiftKey && isS;
}
