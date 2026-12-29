/** What changed between two texts, line by line, for the review before a publish. */

export type DiffLine =
  | { kind: 'same'; text: string; before: number; after: number }
  | { kind: 'removed'; text: string; before: number }
  | { kind: 'added'; text: string; after: number };

/** Lines that are shown, or a stretch of unchanged ones that is folded. */
export type DiffPart = { folded: false; lines: DiffLine[] } | { folded: true; lines: DiffLine[] };

/** The line ending is no part of a line, and one at the very end does not begin another line. */
export function linesOf(text: string): string[] {
  if (text === '') return [];
  const lines = text.split(/\r\n|\n|\r/);
  if (lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** Beyond this many differences the middle is shown as replaced as a whole. Finding the shortest way takes too long then. */
const MAX_STEPS = 600;

/** The shortest way from one list of lines to the other, after Myers. Null when it is longer than MAX_STEPS. */
function shortestWay(a: string[], b: string[]): Array<'same' | 'removed' | 'added'> | null {
  const limit = Math.min(a.length + b.length, MAX_STEPS);
  const reached = new Map<number, number>([[1, 0]]);
  const trace: Array<Map<number, number>> = [];
  for (let steps = 0; steps <= limit; steps += 1) {
    trace.push(new Map(reached));
    for (let k = -steps; k <= steps; k += 2) {
      const down = k === -steps || (k !== steps && (reached.get(k - 1) ?? -1) < (reached.get(k + 1) ?? -1));
      let x = down ? reached.get(k + 1)! : reached.get(k - 1)! + 1;
      let y = x - k;
      while (x < a.length && y < b.length && a[x] === b[y]) { x += 1; y += 1; }
      reached.set(k, x);
      if (x < a.length || y < b.length) continue;
      const way: Array<'same' | 'removed' | 'added'> = [];
      for (let step = steps; step >= 0; step -= 1) {
        const before = trace[step];
        const at = x - y;
        const fromAbove = at === -step || (at !== step && (before.get(at - 1) ?? -1) < (before.get(at + 1) ?? -1));
        const previous = fromAbove ? at + 1 : at - 1;
        const previousX = before.get(previous)!;
        const previousY = previousX - previous;
        while (x > previousX && y > previousY) { way.push('same'); x -= 1; y -= 1; }
        if (step > 0) way.push(fromAbove ? 'added' : 'removed');
        x = previousX;
        y = previousY;
      }
      return way.reverse();
    }
  }
  return null;
}

export function diffLines(before: string, after: string): DiffLine[] {
  const a = linesOf(before);
  const b = linesOf(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1;
  const oldMiddle = a.slice(start, a.length - end);
  const newMiddle = b.slice(start, b.length - end);
  const middle = shortestWay(oldMiddle, newMiddle)
    ?? [...oldMiddle.map(() => 'removed' as const), ...newMiddle.map(() => 'added' as const)];
  const way = [...Array(start).fill('same'), ...middle, ...Array(end).fill('same')] as Array<DiffLine['kind']>;
  let x = 0;
  let y = 0;
  return way.map((kind) => {
    if (kind === 'same') { x += 1; y += 1; return { kind, text: b[y - 1], before: x, after: y }; }
    if (kind === 'removed') { x += 1; return { kind, text: a[x - 1], before: x }; }
    y += 1;
    return { kind, text: b[y - 1], after: y };
  });
}

export const countLines = (lines: DiffLine[]): { added: number; removed: number } => ({
  added: lines.filter(({ kind }) => kind === 'added').length,
  removed: lines.filter(({ kind }) => kind === 'removed').length,
});

/** Unchanged lines further away than `context` from a change are folded, when folding them saves something. */
export function foldUnchanged(lines: DiffLine[], context = 3): DiffPart[] {
  const near = lines.map(() => false);
  lines.forEach(({ kind }, i) => {
    if (kind === 'same') return;
    for (let j = Math.max(0, i - context); j <= Math.min(lines.length - 1, i + context); j += 1) near[j] = true;
  });
  const parts: DiffPart[] = [];
  let i = 0;
  while (i < lines.length) {
    let j = i;
    while (j < lines.length && near[j] === near[i]) j += 1;
    const stretch = lines.slice(i, j);
    const folded = !near[i] && stretch.length > 1;
    const last = parts[parts.length - 1];
    if (!folded && last && !last.folded) last.lines.push(...stretch);
    else parts.push({ folded, lines: stretch });
    i = j;
  }
  return parts;
}
