/**
 * Change values in a yaml text and keep the rest of the text as it is.
 *
 * Reading a descriptor and dumping it again gives a file with the same meaning, but it loses every
 * comment and rewrites lists, quotes and long texts that nobody touched. So the form does not dump
 * the whole descriptor. This compares the values in the text with the wanted ones and rewrites only
 * those that differ, down to one property of one author.
 *
 * The result is always read back. When it does not hold exactly the wanted values, for example
 * because an anchor was replaced that is used elsewhere, the whole text is dumped anew.
 */

import yaml from 'js-yaml';

type Mapping = Record<string, unknown>;

interface Edit { from: number; to: number; text: string }

/** One value in the text. */
interface Part {
  /** Where the parser began to look for it: right after the colon or the dash. */
  open: number;
  /** Where it is written. All three are the same for a value that is left empty. */
  start: number;
  end: number;
  value: unknown;
  /** The entries of a list, or the keys and values of a mapping in turn. */
  parts: Part[];
}

/** Where a value stands: inside of brackets, or in lines that begin at this column. */
interface Place { inBrackets: boolean; column: number }

const isMapping = (value: unknown): value is Mapping =>
  Object.prototype.toString.call(value) === '[object Object]';

function same(a: unknown, b: unknown): boolean {
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((one, i) => same(one, b[i]));
  if (a instanceof Date && b instanceof Date) return a.getTime() === b.getTime();
  if (isMapping(a) && isMapping(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length
      && keys.every((key) => Object.prototype.hasOwnProperty.call(b, key) && same(a[key], b[key]));
  }
  return a === b || (a !== a && b !== b);
}

/** What yaml can hold of it: a key without a value is none. */
function withoutUndefined(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutUndefined);
  if (!isMapping(value)) return value;
  return Object.fromEntries(Object.entries(value).filter(([, one]) => one !== undefined).map(([key, one]) => [key, withoutUndefined(one)]));
}

const dump = (value: unknown, options: yaml.DumpOptions = {}) =>
  yaml.dump(value, { indent: 2, lineWidth: -1, noRefs: true, ...options });
const dumpLines = (value: unknown, options?: yaml.DumpOptions) => dump(value, options).replace(/\n$/, '').split('\n');

/** The value in one line, for a place between brackets. */
const dumpInBrackets = (value: unknown) => dump([value], { flowLevel: 0 }).trim().slice(1, -1);

const lineStart = (text: string, at: number) => text.lastIndexOf('\n', at - 1) + 1;

/** The end of the line, before its line break. */
function lineEnd(text: string, at: number): number {
  const next = text.indexOf('\n', at);
  if (next === -1) return text.length;
  return text[next - 1] === '\r' ? next - 1 : next;
}

/** The first place from here on that is neither space nor comment. */
function skipSpace(text: string, from: number): number {
  let at = from;
  while (at < text.length) {
    if (/\s/.test(text[at])) at += 1;
    else if (text[at] === '#' && (at === 0 || /\s/.test(text[at - 1]))) at = lineEnd(text, at);
    else break;
  }
  return at;
}

const isInBrackets = (text: string, part: Part) => /^(?:[&!]\S*\s+)*[[{]/.test(text.slice(part.start, part.end));

/**
 * The end of a text in lines of its own, which stopped being read at this place. Blank lines below it
 * belong to it when it says so with a plus, and lines of spaces when they are longer than its indentation.
 */
function blockEnd(text: string, { start, value }: Part, readTo: number): number {
  const cut = (at: number) => at - (text[at - 1] === '\n' ? (text[at - 2] === '\r' ? 2 : 1) : 0);
  let end = cut(readTo >= text.length ? text.length : lineStart(text, readTo));
  const firstLine = lineEnd(text, start);
  if (/^[|>]\d?\+/.test(text.slice(start, firstLine))) return Math.max(end, firstLine);
  const width = (all: string) => (all.split(/\r?\n/).find((line) => line.trim()) || '').search(/\S|$/);
  const indent = width(text.slice(firstLine, end)) - width(String(value));
  while (end > firstLine) {
    const line = text.slice(lineStart(text, end), end);
    if (line.trim() || line.length > indent) break;
    end = cut(lineStart(text, end));
  }
  return Math.max(end, firstLine);
}

/** Read the text and note where each value stands. */
function readParts(text: string): Part | null {
  const root: Part = { open: 0, start: 0, end: 0, value: undefined, parts: [] };
  const around: Part[] = [root];
  yaml.load(text, {
    listener(event, state) {
      if (event === 'open') {
        around.push({ open: state.position, start: 0, end: 0, value: undefined, parts: [] });
        return;
      }
      const part = around.pop()!;
      part.value = state.result;
      part.start = skipSpace(text, part.open);
      part.end = part.start + text.slice(part.start, state.position).trimEnd().length;
      // The parser first tries whether a value is the key of a mapping, and then reports it twice.
      const [only] = part.parts;
      if (part.parts.length === 1 && only.value === part.value) part.parts = only.parts;
      // At the end marker it looks for one more key, and finds none.
      const last = part.parts[part.parts.length - 1];
      if (isMapping(part.value) && part.parts.length % 2 && last.start === last.end) part.parts.pop();
      if (part.start >= state.position) {
        part.start = part.open;
        part.end = part.open;
      } else if (part.parts.length && typeof part.value === 'object' && !isInBrackets(text, part)) {
        // Lines of a block are read on to the next value, over the comments between them.
        part.end = part.parts[part.parts.length - 1].end;
      } else if (/^[|>]/.test(text.slice(part.start, part.end))) {
        part.end = blockEnd(text, part, state.position);
      }
      around[around.length - 1].parts.push(part);
    },
  });
  return root.parts.length === 1 ? root.parts[0] : null;
}

/** Write another value in place of this one. */
function replace(text: string, part: Part, value: unknown, place: Place): Edit[] {
  const { open, start, end } = part;
  const isEmpty = start === end;
  const old = text.slice(start, end);
  if (place.inBrackets) return [{ from: start, to: end, text: `${isEmpty ? ' ' : ''}${dumpInBrackets(value)}` }];

  // The quotes of a text in one line stay what they are.
  if (typeof value === 'string' && !/[\r\n]/.test(value + old)) {
    if (old.startsWith('"')) return [{ from: start, to: end, text: JSON.stringify(value) }];
    if (old.startsWith("'")) return [{ from: start, to: end, text: `'${value.replace(/'/g, "''")}'` }];
  }

  // A text in lines of its own keeps their indentation, and their width when they are folded.
  const options: yaml.DumpOptions = {};
  const lines = /^[|>]/.test(old) ? old.split(/\r?\n/).slice(1).filter((line) => line.trim()) : [];
  if (lines.length) {
    const indent = lines[0].search(/\S/) - place.column;
    if (indent > 0 && indent < 10) options.indent = indent;
    if (old.startsWith('>')) options.lineWidth = Math.max(...lines.map((line) => line.length));
  }
  let [first, ...others] = dumpLines({ k: value }, options);
  // A text in lines would take what stands below it for its own: blank lines when it ends in blank
  // lines itself, and a comment that is indented like it.
  const [kept] = /^k: [|>]\d?\+/.exec(first) || [''];
  const [, indentBelow = ''] = /^(?:[ \t]*\r?\n)+( *)#/.exec(text.slice(lineEnd(text, end))) || [];
  if (/^k: [|>]/.test(first) && (indentBelow.length > place.column
    || (kept && /^\r?\n[ \t]*\r?(\n|$)/.test(text.slice(lineEnd(text, end)))))) {
    [first, others] = [`k: ${JSON.stringify(value)}`, []];
  }
  const comment = /^[|>]\S*([ \t]+#.*)/.exec(old);
  const here = first.slice(2) + (comment ? comment[1].trimEnd() : '');
  const below = others.map((line) => `\n${line && ' '.repeat(place.column)}${line}`).join('');

  if (!isEmpty && text.slice(open, start).includes('\n')) {
    // It began in a line of its own. The comments between the name and the value stay.
    const next = lineEnd(text, open);
    return [
      { from: open, to: open, text: here },
      { from: next, to: end, text: below + text.slice(next, lineEnd(text, lineStart(text, start) - 1)) },
    ];
  }
  const restOfLine = lineEnd(text, end);
  const to = text.slice(end, restOfLine).trim() ? end : restOfLine;
  return [
    here && !isEmpty ? { from: start, to, text: here.slice(1) } : { from: open, to, text: here },
    { from: restOfLine, to: restOfLine, text: below },
  ];
}

/** Turn this value into the wanted one, with as little as possible written anew. */
function change(text: string, part: Part, wanted: unknown, place: Place): Edit[] {
  if (same(part.value, wanted)) return [];
  const inBrackets = place.inBrackets || isInBrackets(text, part);
  const edits = isMapping(part.value) && isMapping(wanted) ? changeMapping(text, part, wanted, inBrackets)
    : Array.isArray(part.value) && Array.isArray(wanted) ? changeList(text, part, wanted, inBrackets) : null;
  return edits || replace(text, part, wanted, place);
}

function changeMapping(text: string, { value, parts }: Part, wanted: Mapping, inBrackets: boolean): Edit[] | null {
  const old = value as Mapping;
  const names = Object.keys(old);
  const kept = names.filter((name) => name in wanted);
  if (!kept.length || parts.length !== 2 * names.length || (inBrackets && kept.length < names.length)) return null;
  const column = parts[0].start - lineStart(text, parts[0].start);
  const edits: Edit[] = [];
  let last = 0;
  for (let i = 0; i < parts.length; i += 2) {
    const name = String(parts[i].value);
    if (!(name in old)) return null;
    if (!(name in wanted)) {
      const line = lineStart(text, parts[i].start);
      // It begins in the line of something else, such as the dash of a list.
      if (text.slice(line, parts[i].start).trim()) return null;
      const lineBreak = text.indexOf('\n', parts[i + 1].end);
      edits.push({ from: line, to: lineBreak === -1 ? text.length : lineBreak + 1, text: '' });
      continue;
    }
    last = parts[i + 1].end;
    edits.push(...change(text, parts[i + 1], wanted[name], { inBrackets, column }));
  }
  Object.keys(wanted).filter((name) => !(name in old)).forEach((name) => {
    const added = { [name]: wanted[name] };
    if (inBrackets) edits.push({ from: last, to: last, text: `, ${dumpInBrackets(added).slice(1, -1)}` });
    else edits.push(newLines(text, last, dumpLines(added), column));
  });
  return edits;
}

/** Add lines below the one that holds this place. */
function newLines(text: string, at: number, lines: string[], column: number): Edit {
  const from = lineEnd(text, at);
  return { from, to: from, text: lines.map((line) => `\n${line && ' '.repeat(column)}${line}`).join('') };
}

/** What follows an entry between brackets, when nothing but a comment does: a comma, spaces, the comment. */
const ONLY_COMMENT = /^[ \t]*,?[ \t]*(#.*)?$/;

/** Remove the entries from this one to that one, each with the comment behind it, and no other comment. */
function removeInBrackets(text: string, parts: Part[], first: number, next: number): Edit[] {
  const ranges: Edit[] = [];
  for (let i = first; i < next; i += 1) {
    const { start, end } = parts[i];
    const line = lineStart(text, start);
    const rest = text.slice(end, lineEnd(text, end));
    const isAlone = !text.slice(line, start).trim();
    const endsLine = ONLY_COMMENT.test(rest);
    // The last ones go with the comma before them, the others with the one behind.
    const gap = next < parts.length || i === 0 ? '' : text.slice(parts[i - 1].end, start);
    const from = gap && !gap.includes('#') ? parts[i - 1].end : start;
    let range = { from, to: next < parts.length ? parts[i + 1].start : end };
    if (isAlone && endsLine) {
      const lineBreak = text.indexOf('\n', end);
      range = { from: line, to: lineBreak === -1 ? text.length : lineBreak + 1 };
    } else if (rest.includes('#') && endsLine) range = { from, to: end + rest.length };
    const last = ranges[ranges.length - 1];
    if (last && range.from <= last.to) last.to = Math.max(last.to, range.to);
    else ranges.push({ ...range, text: '' });
  }
  return ranges;
}

function addInBrackets(text: string, parts: Part[], at: number, added: string[]): Edit[] {
  if (at === 0) return [{ from: parts[0].start, to: parts[0].start, text: added.map((one) => `${one}, `).join('') }];
  const { start, end } = parts[at - 1];
  const lead = text.slice(lineStart(text, start), start);
  const rest = text.slice(end, lineEnd(text, end));
  if (lead.trim() || !ONLY_COMMENT.test(rest)) return [{ from: end, to: end, text: added.map((one) => `, ${one}`).join('') }];
  // One entry in each line. A comment behind the one before stays there.
  const hasComma = /^[ \t]*,/.test(rest);
  const lineBreak = end + rest.length;
  return [
    { from: end, to: end, text: hasComma ? '' : ',' },
    { from: lineBreak, to: lineBreak, text: added.map((one) => `\n${lead}${one}`).join(',') + (hasComma ? ',' : '') },
  ];
}

function changeList(text: string, list: Part, wanted: unknown[], inBrackets: boolean): Edit[] | null {
  const { parts } = list;
  const old = list.value as unknown[];
  if (!old.length || !wanted.length || parts.length !== old.length) return null;

  // What is the same at the beginning and at the end stays. Between them entries are changed one by
  // one, and what is left over is removed or added.
  let before = 0;
  while (before < Math.min(old.length, wanted.length) && same(old[before], wanted[before])) before += 1;
  let after = 0;
  while (after < Math.min(old.length, wanted.length) - before
    && same(old[old.length - 1 - after], wanted[wanted.length - 1 - after])) after += 1;
  const both = Math.min(old.length, wanted.length) - after;
  const removed = parts.slice(both, old.length - after);
  const added = wanted.slice(both, wanted.length - after);

  if (inBrackets) {
    const edits: Edit[] = [];
    for (let i = before; i < both; i += 1) edits.push(...change(text, parts[i], wanted[i], { inBrackets, column: 0 }));
    edits.push(...removeInBrackets(text, parts, both, old.length - after));
    if (added.length) edits.push(...addInBrackets(text, parts, both, added.map(dumpInBrackets)));
    return edits;
  }

  if (text[list.start] !== '-') return null;
  const column = list.start - lineStart(text, list.start);
  // The list begins in the line of something else, such as the dash of a list around it.
  if (both === 0 && text.slice(lineStart(text, list.start), list.start).trim()) return null;
  const edits: Edit[] = [];
  for (let i = before; i < both; i += 1) edits.push(...change(text, parts[i], wanted[i], { inBrackets, column }));
  // A comment in a line of its own stays, also when it stood above a removed entry: whom it is about
  // is not known here, and what is lost cannot be read any more. The review before Publish shows both.
  removed.forEach((part, i) => {
    const from = both + i === 0 ? list.start : skipSpace(text, parts[both + i - 1].end);
    const next = text.indexOf('\n', part.end);
    edits.push({ from: lineStart(text, from), to: next === -1 ? text.length : next + 1, text: '' });
  });
  if (added.length) {
    const lines = dumpLines(added);
    if (both > 0) edits.push(newLines(text, parts[both - 1].end, lines, column));
    else {
      const from = lineStart(text, list.start);
      edits.push({ from, to: from, text: lines.map((line) => `${line && ' '.repeat(column)}${line}\n`).join('') });
    }
  }
  return edits;
}

function changeInPlace(text: string, wanted: Mapping): string | null {
  try {
    const root = readParts(text);
    if (!root || !isMapping(root.value)) return null;
    const edits = changeMapping(text, root, wanted, isInBrackets(text, root));
    if (!edits) return null;
    const lineBreak = text.includes('\r\n') ? '\r\n' : '\n';
    const changed = edits
      .map((edit, order) => ({ ...edit, order }))
      .sort((a, b) => b.from - a.from || b.order - a.order)
      .reduce((now, { from, to, text: written }) =>
        now.slice(0, from) + written.replace(/\r?\n/g, lineBreak) + now.slice(to), text);
    return same(yaml.load(changed), wanted) ? changed : null;
  } catch {
    return null;
  }
}

/** The text with the wanted values in it, and everything else in it as it was. */
export function changeYaml(text: string, values: object): string {
  const wanted = withoutUndefined(values) as Mapping;
  const mark = text.startsWith('\uFEFF') ? '\uFEFF' : '';
  const changed = changeInPlace(text.slice(mark.length), wanted);
  return changed === null ? dump(wanted) : mark + changed;
}
