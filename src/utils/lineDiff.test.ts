import { countLines, diffLines, foldUnchanged, linesOf } from './lineDiff';

const signs = (before: string, after: string) => diffLines(before, after)
  .map(({ kind, text }) => `${{ same: ' ', added: '+', removed: '-' }[kind]}${text}`);

describe('diffLines', () => {
  it('shows a changed line as removed and added, with the lines around it', () => {
    expect(signs('a\nb\nc\n', 'a\nB\nc\n')).toEqual([' a', '-b', '+B', ' c']);
  });

  it('finds what was put in and taken out between lines that stay', () => {
    expect(signs('a\nb\nc\nd', 'a\nc\nnew\nd')).toEqual([' a', '-b', ' c', '+new', ' d']);
  });

  it('counts a new and a removed file as a whole', () => {
    expect(countLines(diffLines('', 'x\ny\n'))).toEqual({ added: 2, removed: 0 });
    expect(countLines(diffLines('x\ny\n', ''))).toEqual({ added: 0, removed: 2 });
  });

  it('numbers the lines as they are in each text', () => {
    expect(diffLines('a\nb', 'new\na\nb').map((line) => [('before' in line && line.before) || null, ('after' in line && line.after) || null]))
      .toEqual([[null, 1], [1, 2], [2, 3]]);
  });

  it('takes no notice of the line ending', () => {
    expect(countLines(diffLines('a\r\nb\r\n', 'a\nb\n'))).toEqual({ added: 0, removed: 0 });
    expect(linesOf('a\n\n')).toEqual(['a', '']);
  });

  it.each([[1], [2], [3], [4], [5]])('gives both texts back, whatever changed (%i)', (seed) => {
    let state = seed * 7919;
    const pick = (n: number) => { state = (state * 1103515245 + 12345) % 2147483648; return state % n; };
    const before = Array.from({ length: 60 }, () => `line ${pick(9)}`);
    const after = before.flatMap((line) => [line, `new ${pick(5)}`].slice(pick(3) === 0 ? 1 : 0, pick(4) === 0 ? 2 : 1));
    const lines = diffLines(before.join('\n'), after.join('\n'));
    expect(lines.filter(({ kind }) => kind !== 'added').map(({ text }) => text)).toEqual(before);
    expect(lines.filter(({ kind }) => kind !== 'removed').map(({ text }) => text)).toEqual(after);
  });

  it('ends also when everything is different, and still gives both back', () => {
    const before = Array.from({ length: 3000 }, (_, i) => `old ${i}`).join('\n');
    const after = Array.from({ length: 3000 }, (_, i) => `new ${i}`).join('\n');
    expect(countLines(diffLines(before, after))).toEqual({ added: 3000, removed: 3000 });
  });
});

describe('foldUnchanged', () => {
  it('keeps three lines around a change and folds the rest', () => {
    const before = Array.from({ length: 30 }, (_, i) => `${i}`);
    const after = before.map((line, i) => (i === 15 ? 'changed' : line));
    const parts = foldUnchanged(diffLines(before.join('\n'), after.join('\n')));
    expect(parts.map(({ folded, lines }) => [folded, lines.length])).toEqual([[true, 12], [false, 8], [true, 11]]);
  });

  it('does not fold a single line, which would save nothing', () => {
    const parts = foldUnchanged(diffLines('a\nb\nc\nd\ne', 'a\nb\nc\nd\nE'));
    expect(parts.every(({ folded }) => !folded)).toBe(true);
  });
});

it('gives up the search for the shortest way when there is too much of it, and shows the stretch as replaced', () => {
  const text = (odd: string) => Array.from({ length: 800 }, (_, i) => (i % 2 ? `${odd} ${i}` : `same ${i}`)).join('\n');
  expect(countLines(diffLines(text('old'), text('new')))).toEqual({ added: 799, removed: 799 });
});
