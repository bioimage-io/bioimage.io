/**
 * Adding the uploader's email to a descriptor without rewriting the rest of it.
 *
 * WHY THIS EXISTS. The upload page filled in the uploader email by parsing the descriptor, adding
 * the field, and dumping the object back out. That replaces the contributor's file with a
 * re-emitted equivalent, and the equivalence is only semantic. Measured on a small file:
 *
 *   comments kept ......... false   (both a standalone comment and an inline one)
 *   [0.0, 1.0] kept ....... false   (became a block list of 0 and 1)
 *   bytes 145 -> 121
 *
 * The file was then marked EDITED before the contributor had touched anything, which is what was
 * reported. Losing comments was recorded as inferred; it is measured above.
 *
 * So this edits the text instead. Everything the contributor wrote is left byte-identical and only
 * the lines needed for the email are added. The cost is that it understands less YAML than a
 * parser does, so it refuses rather than guessing wherever the shape is not plainly recognisable.
 */

import yaml from 'js-yaml';

export interface UploaderInjection {
  /** The descriptor text to use. Identical to the input when nothing was added. */
  text: string;
  /** True when a line was added, so a caller can say what it changed. */
  changed: boolean;
  /** Why nothing was added, when `changed` is false. For a caller that wants to explain itself. */
  reason: 'already-present' | 'added-block' | 'added-field' | 'no-email' | 'unrecognised';
}

/** A top-level key is at column zero. Anything indented belongs to something else. */
const TOP_LEVEL_KEY = /^([A-Za-z_][A-Za-z0-9_-]*)\s*:/;

function quoteIfNeeded(email: string): string {
  // An address with none of YAML's specials needs no quotes, and leaving it bare keeps the file
  // looking like the ones people write by hand.
  return /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+$/.test(email) ? email : JSON.stringify(email);
}

/**
 * Add `uploader.email` to a descriptor's TEXT, changing nothing else.
 *
 * Returns the text unchanged when an uploader email is already there, when no email is given, or
 * when the `uploader:` block is in a shape this does not recognise, for example written in flow
 * style on one line. Refusing is the safe direction: the field is a convenience, and silently
 * reformatting somebody's file to add it is the fault being fixed.
 */
export function injectUploaderEmail(text: string, email: string | null | undefined): UploaderInjection {
  const original = String(text ?? '');
  const address = String(email ?? '').trim();
  const unchanged = (reason: UploaderInjection['reason']): UploaderInjection => ({ text: original, changed: false, reason });
  if (!address) return unchanged('no-email');

  const before = parseMapping(original);
  if (!before) return unchanged('unrecognised');
  if (uploaderOf(before).email) return unchanged('already-present');

  const candidate = withEmailLine(original, `email: ${quoteIfNeeded(address)}`);
  if (!candidate) return unchanged('unrecognised');

  // The text was edited by its lines, so the result is read back before it is used. Whatever shape
  // the lines were not understood in, the contributor's own file is what they get.
  const after = parseMapping(candidate.text);
  if (!after || uploaderOf(after).email !== address || !sameApartFromEmail(before, after)) {
    return unchanged('unrecognised');
  }
  return { ...candidate, changed: true };
}

type Mapping = Record<string, any>;

/** The descriptor as a mapping, or null when it is not one or cannot be read. */
function parseMapping(text: string): Mapping | null {
  try {
    const value = yaml.load(text);
    if (value === undefined || value === null) return {};
    return typeof value === 'object' && !Array.isArray(value) ? (value as Mapping) : null;
  } catch {
    return null;
  }
}

function uploaderOf(descriptor: Mapping): Mapping {
  const { uploader } = descriptor;
  return uploader && typeof uploader === 'object' && !Array.isArray(uploader) ? uploader : {};
}

function sameApartFromEmail(before: Mapping, after: Mapping): boolean {
  const comparable = (descriptor: Mapping) => {
    const { uploader, ...others } = descriptor;
    const { email, ...uploaderOthers } = uploaderOf(descriptor);
    return JSON.stringify([others, uploaderOthers]);
  };
  return comparable(before) === comparable(after);
}

/** The text with the email in it, or null when the `uploader:` block is on one line. */
function withEmailLine(original: string, field: string): Pick<UploaderInjection, 'text' | 'reason'> | null {
  const lines = original.split('\n');
  const start = lines.findIndex((line) => TOP_LEVEL_KEY.exec(line)?.[1] === 'uploader');
  if (start === -1) {
    const newline = original.length > 0 && !original.endsWith('\n') ? '\n' : '';
    return { text: `${original}${newline}uploader:\n  ${field}\n`, reason: 'added-block' };
  }

  const value = lines[start].slice(lines[start].indexOf(':') + 1).trim();
  if (value && !value.startsWith('#')) return null;

  // The indentation is that of the first line of the block that holds anything. Blank lines and
  // comments can stand before it.
  const children: number[] = [];
  for (let i = start + 1; i < lines.length; i += 1) {
    if (lines[i].trim() === '' || lines[i].trim().startsWith('#')) continue;
    if (!/^\s/.test(lines[i])) break;
    children.push(i);
  }
  const indent = children.length ? /^\s+/.exec(lines[children[0]])![0] : '  ';
  const emptyEmail = children.find((i) => /^\s+email\s*:/.test(lines[i]));
  if (emptyEmail === undefined) lines.splice(start + 1, 0, `${indent}${field}`);
  else lines[emptyEmail] = `${/^\s+/.exec(lines[emptyEmail])![0]}${field}`;
  return { text: lines.join('\n'), reason: 'added-field' };
}

/** What to tell the contributor, when something was added. */
export const UPLOADER_ADDED_NOTICE =
  'We added your email address as the uploader. Nothing else in your file was changed.';
