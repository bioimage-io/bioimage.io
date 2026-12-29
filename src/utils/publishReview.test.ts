import { CHECKSUM_LATER, isLargeText, ReviewInput, reviewFiles } from './publishReview';

const isTextFile = (path: string) => /\.(md|yaml|txt)$/.test(path);
const file = (text: string) => new Blob([text]);
const input = (changes: Record<string, any>, more: Partial<ReviewInput> = {}): ReviewInput => ({
  session: { changes } as any,
  states: { 'rdf.yaml': '10 bytes, 1', 'README.md': '20 bytes, 1', 'cover.png': '300 bytes, 1', 'odd.txt': '? bytes, 1' },
  descriptorPath: 'rdf.yaml',
  descriptorBefore: 'name: a\n',
  descriptorAfter: 'name: a\n',
  isTextFile,
  ...more,
});

it('lists what is added, changed and removed, by name', () => {
  const rows = reviewFiles(input({
    'new.txt': { kind: 'add', path: 'new.txt', file: file('1234') },
    'README.md': { kind: 'edit', path: 'README.md', content: 'µ' },
    'cover.png': { kind: 'delete', path: 'cover.png' },
  }));
  expect(rows.map(({ path, status, sizeBefore, sizeAfter }) => [path, status, sizeBefore, sizeAfter])).toEqual([
    ['README.md', 'changed', 20, 2],
    ['cover.png', 'removed', 300, null],
    ['new.txt', 'added', null, 4],
  ]);
});

it('calls a given file changed when the model already has it', () => {
  expect(reviewFiles(input({ 'cover.png': { kind: 'add', path: 'cover.png', file: file('x') } }))[0].status).toBe('changed');
});

it('leaves out a removed file that was never there, and a yaml that stays as it is', () => {
  expect(reviewFiles(input({ 'gone.txt': { kind: 'delete', path: 'gone.txt' } }))).toEqual([]);
});

it('puts the yaml first, as it is sent and not as it was typed', () => {
  const [yaml, other] = reviewFiles(input({
    'README.md': { kind: 'edit', path: 'README.md', content: 'x' },
    'rdf.yaml': { kind: 'edit', path: 'rdf.yaml', content: 'name: b\n' },
  }, { descriptorAfter: 'name: b\nsha256: 1\n' }));
  expect(yaml).toMatchObject({ path: 'rdf.yaml', after: 'name: b\nsha256: 1\n' });
  expect(yaml.note).toContain('checksums');
  expect(other.path).toBe('README.md');
});

it('shows a yaml nobody typed in when its checksums change, and says when one is still missing', () => {
  const [yaml] = reviewFiles(input({}, { descriptorAfter: `name: a\nsha256: ${CHECKSUM_LATER}\n` }));
  expect(yaml.note).toContain('brought up to date');
  expect(yaml.note).toContain('during the publish');
});

it('does not know a size the server did not say', () => {
  expect(reviewFiles(input({ 'odd.txt': { kind: 'delete', path: 'odd.txt' } }))[0].sizeBefore).toBeNull();
});

it('asks before it compares a large text, also when only the old one was large', () => {
  const row = { path: 'a', status: 'changed' as const, after: '', isText: true, sizeBefore: 10, sizeAfter: 10 };
  expect(isLargeText(row)).toBe(false);
  expect(isLargeText({ ...row, sizeBefore: 600 * 1024 })).toBe(true);
  expect(isLargeText({ ...row, isText: false, sizeBefore: 600 * 1024 })).toBe(false);
});

it('lists every other file as unchanged for a new version, but not the files of the platform', () => {
  const given = input({ 'cover.png': { kind: 'add', path: 'cover.png', file: file('x') } });
  const states = { ...given.states, 'z.txt': '5', 'a.txt': '7', 'comments.json': '9' };
  const rows = reviewFiles({ ...given, states, withUnchanged: true });
  const changed = reviewFiles({ ...given, states });
  expect(rows.slice(0, changed.length)).toEqual(changed);
  const rest = rows.slice(changed.length);
  expect(rest.every(({ status }) => status === 'unchanged')).toBe(true);
  expect(rest.map(({ path }) => path)).toEqual(expect.arrayContaining(['a.txt', 'z.txt']));
  expect(rest.map(({ path }) => path)).not.toContain('comments.json');
  expect(rows.map(({ path }) => path).sort()).toEqual(Array.from(new Set(rows.map(({ path }) => path))).sort());
});
