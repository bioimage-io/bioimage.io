import yaml from 'js-yaml';
import { changeYaml } from './changeYaml';

const TEXT = `# The descriptor of a model
format_version: 0.5.4   # do not raise
type: model
name: "Nuclei: a model"
description: 'what it does'  # short
license: MIT

authors:   # in the order of the paper
  # the first one
  - name: Ada
    affiliation: Here  # since 2020
  - {name: Bob, orcid: 0000-0001}
  - name: Cyd
tags: [nuclei, 2d,
       fluorescence]  # from the list
cite:
- text: a paper
  doi: 10.1/x
documentation: >
  a long text that is
  folded

inputs:
- axes: [{type: batch}, {type: channel, channel_names: [nuclei]}]
  data_range: [0.0, 1.0]
  empty:
# the end
`;

type Doc = Record<string, any>;
/** Change the values and give the lines that went and the lines that came. */
const edit = (text: string, how: (doc: Doc) => void) => {
  const wanted = yaml.load(text) as Doc;
  how(wanted);
  const changed = changeYaml(text, wanted);
  expect(yaml.load(changed)).toEqual(wanted);
  const [old, now] = [text.split('\n'), changed.split('\n')];
  let start = 0;
  while (start < old.length && old[start] === now[start]) start += 1;
  let end = 0;
  while (end < Math.min(old.length, now.length) - start && old[old.length - 1 - end] === now[now.length - 1 - end]) end += 1;
  return { changed, gone: old.slice(start, old.length - end), came: now.slice(start, now.length - end) };
};

const cases: [string, (doc: Doc) => void, string[], string[]][] = [
  ['nothing', () => undefined, [], []],
  ['a text in quotes', (d) => { d.name = 'It\'s "new"'; }, ['name: "Nuclei: a model"'], ['name: "It\'s \\"new\\""']],
  ['a text in single quotes', (d) => { d.description = "it's"; }, ["description: 'what it does'  # short"], ["description: 'it''s'  # short"]],
  ['a plain text', (d) => { d.license = 'CC-BY-4.0'; }, ['license: MIT'], ['license: CC-BY-4.0']],
  ['a text that needs quotes now', (d) => { d.license = 'a: b'; }, ['license: MIT'], ["license: 'a: b'"]],
  ['a text that becomes empty', (d) => { d.license = ''; }, ['license: MIT'], ["license: ''"]],
  ['a text that gets a second line', (d) => { d.description = 'one\ntwo'; },
    ["description: 'what it does'  # short"], ['description: |-  # short', '  one', '  two']],
  ['a name that becomes a file', (d) => { d.license = { source: 'LICENSE.txt' }; }, ['license: MIT'], ['license:', '  source: LICENSE.txt']],
  ['a folded text', (d) => { d.documentation = 'a long text that is still folded\n'; },
    ['  folded'], ['  still folded']],
  ['one property of an author', (d) => { d.authors[0].affiliation = 'There'; },
    ['    affiliation: Here  # since 2020'], ['    affiliation: There  # since 2020']],
  ['a property an author did not have', (d) => { d.authors[0].orcid = '1'; }, [], ["    orcid: '1'"]],
  ['an author in brackets', (d) => { d.authors[1].name = 'Bo, b'; d.authors[1].affiliation = 'x'; },
    ['  - {name: Bob, orcid: 0000-0001}'], ["  - {name: 'Bo, b', orcid: 0000-0001, affiliation: x}"]],
  ['an author more', (d) => { d.authors.push({ name: '', orcid: '' }); }, [], ["  - name: ''", "    orcid: ''"]],
  ['the first author less', (d) => { d.authors.shift(); }, ['  - name: Ada', '    affiliation: Here  # since 2020'], []],
  ['an author in the middle less', (d) => { d.authors.splice(1, 1); }, ['  - {name: Bob, orcid: 0000-0001}'], []],
  ['the last author less', (d) => { d.authors.pop(); }, ['  - name: Cyd'], []],
  ['a new first author', (d) => { d.authors.unshift({ name: 'New' }); }, [], ['  - name: New']],
  ['no author left', (d) => { d.authors = []; },
    ['authors:   # in the order of the paper', '  # the first one', '  - name: Ada', '    affiliation: Here  # since 2020',
      '  - {name: Bob, orcid: 0000-0001}', '  - name: Cyd'],
    ['authors: []   # in the order of the paper', '  # the first one']],
  ['a list that is not indented', (d) => { d.cite.push({ text: 'b' }); }, [], ['- text: b']],
  ['a tag more', (d) => { d.tags.push('a,b'); }, ['       fluorescence]  # from the list'], ["       fluorescence, 'a,b']  # from the list"]],
  ['the first tag less', (d) => { d.tags.shift(); }, ['tags: [nuclei, 2d,'], ['tags: [2d,']],
  ['the last tag less', (d) => { d.tags.pop(); }, ['tags: [nuclei, 2d,', '       fluorescence]  # from the list'], ['tags: [nuclei, 2d]  # from the list']],
  ['another first tag', (d) => { d.tags.unshift('new'); }, ['tags: [nuclei, 2d,'], ['tags: [new, nuclei, 2d,']],
  ['an empty value', (d) => { d.inputs[0].empty = 'x'; }, ['  empty:'], ['  empty: x']],
  ['an empty value that becomes a list', (d) => { d.inputs[0].empty = ['x']; }, [], ['    - x']],
  ['a field more', (d) => { d.uploader = { email: 'a@b.c' }; }, [], ['uploader:', '  email: a@b.c']],
];

it.each(cases)('changes only the lines of %s', (_what, how, gone, came) => {
  const result = edit(TEXT, how);
  expect([result.gone, result.came]).toEqual([gone, came]);
});

it.each(cases)('and does so in a file with Windows line breaks and a byte order mark: %s', (_what, how) => {
  const text = `\uFEFF${TEXT.replace(/\n/g, '\r\n')}`;
  const { changed } = edit(text, how);
  expect(changed).toBe(`\uFEFF${edit(TEXT, how).changed.replace(/\n/g, '\r\n')}`);
});

it('changes two places at once', () => {
  const { changed } = edit(TEXT, (d) => { d.name = 'x'; d.tags = ['new']; d.cite[0].doi = 'z'; });
  expect(changed).toBe(TEXT.replace('"Nuclei: a model"', '"x"').replace(/\[nuclei, 2d,\n {7}fluorescence\]/, '[new]').replace('10.1/x', 'z'));
});

it.each([
  ['a file without a last line break', 'a: 1 # one', { a: 1, b: 2 }, 'a: 1 # one\nb: 2'],
  ['a text in lines with a wide indentation', 'a: |\n    one\n    two\n# end\n', { a: 'one\n2\n' }, 'a: |\n    one\n    2\n# end\n'],
  ['a field that goes', 'a: 1 # a\n# above b\nb:\n  - 2 # b\nc: 3 # c\n', { a: 1, c: 3 }, 'a: 1 # a\n# above b\nc: 3 # c\n'],
  ['a last field that goes while another comes', 'a: 1 # a\nb: 2\n', { a: 1, c: 3 }, 'a: 1 # a\nc: 3\n'],
  ['a field without a value', 'a: {x: 1} # a\nb:\n  y: 1 # y\n  z: 2\n', { a: { x: 1, w: undefined }, b: { y: 1, z: undefined } }, 'a: {x: 1} # a\nb:\n  y: 1 # y\n'],
  ['the first property of an entry that goes', 'x: # x\n  - a: 1\n    b: 2\n  - 3 # 3\n', { x: [{ b: 2 }, 3] }, 'x: # x\n  - \n    b: 2\n  - 3 # 3\n'],
  ['a comment after the name of an empty list', 'a: # who\nb: 1\n', { a: ['x'], b: 1 }, 'a: # who\n  - x\nb: 1\n'],
  ['a descriptor in brackets', '{a: 1, b: [c]} # all', { a: 2, b: ['c', 'd'] }, '{a: 2, b: [c, d]} # all'],
  ['a comment behind the bar of a text', 'a: | # why\n  one\nb: 1\n', { a: 'two', b: 1 }, 'a: two # why\nb: 1\n'],
  ['a comment above a removed entry', 'a:\n  - 1\n  # about 2\n  - 2\n  - 3\n', { a: [1, 3] }, 'a:\n  - 1\n  # about 2\n  - 3\n'],
  ['a descriptor that says where it ends', '---\na: 1 # c\n...\n', { a: 2, b: 3 }, '---\na: 2 # c\nb: 3\n...\n'],
  ['an anchor that is used elsewhere', 'a: &x\n  - 1 # one\nb: *x\n', { a: [1], b: [1, 2] }, 'a: &x\n  - 1 # one\nb:\n  - 1\n  - 2\n'],
  ['a list in a list', '- a\n', null, null],
])('handles %s', (_what, text, wanted, expected) => {
  if (wanted) expect(changeYaml(text as string, wanted)).toBe(expected);
  else expect(changeYaml(text as string, { a: 1 })).toBe('a: 1\n');
});

it.each([
  ['a value with an anchor that is used elsewhere', 'a: &x one # c\nb: *x\n', { a: 'two', b: 'one' }],
  ['no field that stays', 'a: 1 # c\n', { b: 2 }],
  ['a text that is no yaml', 'a: [', { a: 1 }],
  ['an empty text', '', { a: 1 }],
])('writes the whole text anew for %s', (_what, text, wanted) => {
  expect(changeYaml(text, wanted)).toBe(yaml.dump(wanted));
});

const LINES = `tags: [
  a, # one
  b, # two
  c # three
]
`;
it.each([
  ['the first', ['b', 'c'], LINES.replace('  a, # one\n', '')],
  ['the middle', ['a', 'c'], LINES.replace('  b, # two\n', '')],
  ['the last', ['a', 'b'], LINES.replace('  c # three\n', '')],
  ['the last two', ['a'], 'tags: [\n  a, # one\n]\n'],
  ['none, one is added', ['a', 'b', 'c', 'd'], LINES.replace('c # three', 'c, # three\n  d')],
])('keeps the comment of every other entry in a list with one in each line: %s', (_what, tags, expected) => {
  expect(changeYaml(LINES, { tags })).toBe(expected);
});

it.each([
  ['[a, b # both\n]', ['a'], '[a\n]'],
  ['[a, # one\n  b]', ['b'], '[\n  b]'],
  ['[a, # one\n  b]', ['a'], '[a, # one\n  ]'],
  ['[\n  a, # one\n  b, # two\n]', ['a', 'b', 'c'], '[\n  a, # one\n  b, # two\n  c,\n]'],
])('%s becomes %s', (list, x, expected) => {
  expect(changeYaml(`x: ${list}\n`, { x })).toBe(`x: ${expected}\n`);
});

// Every key gives a new text, and the next one begins from it.
const KEYS = ['\n  - item', '\n\n\nword', '\n\n\n<<<', '\n<', ' <', '\n\n  \n    x\n\n<<<<<<', ' # no: "comment" \'\n- x\n\n', '\t\n\t', '\n---\n...\n'];
it.each([
  ['plain', 'abc'], ['in quotes', '"abc"'], ['in single quotes', "'abc'"], ['in lines', '|\n    abc\n    d'],
  ['in lines that end without a line break', '|-\n    abc'], ['in lines with blank ones kept', '|+\n    abc\n\n'], ['folded', '>\n    abc\n    d'],
])('typing key by key into a text %s keeps all other lines', (_what, written) => {
  [['', ''], ['\n', ''], ['', '\n'], ['\n\n  # below', '\n']].forEach(([below, end]) => {
    // With a plus, the blank lines below are its own.
    if (written.startsWith('|+') && below) return;
    const [above, rest] = [`# top\nx: [1, 2] # x\n`, `${below}\nlast: [a]  # end${end}`];
    KEYS.forEach((keys) => {
      let text = `${above}a: ${written}${rest}`;
      Array.from(keys).forEach((key) => {
        const old = yaml.load(text) as Doc;
        const wanted = { ...old, a: key === '<' ? old.a.slice(0, -1) : old.a + key };
        text = changeYaml(text, wanted);
        expect(yaml.load(text)).toEqual(wanted);
        expect([text.slice(0, above.length), text.slice(-rest.length)]).toEqual([above, rest]);
      });
    });
  });
});
