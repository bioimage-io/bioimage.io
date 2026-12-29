import yaml from 'js-yaml';
import { publishRecord } from './publishRecord';

const YAML = [
  '# a comment of the author',
  'name: new name',
  'status: published',
  'documentation:',
  '  source: README.md',
  '  sha256: old-readme',
  'weights:',
  '  onnx:',
  '    source: weights.onnx',
  '    sha256: weights-as-published',
  '',
].join('\n');

const run = (files: Record<string, string | null>, descriptor = YAML) => publishRecord({
  descriptor,
  descriptorPath: 'rdf.yaml',
  files,
  record: {
    name: 'old name', status: 'in-review', id: 'a-model',
    file_sha256: { 'README.md': 'old-readme', 'gone.txt': 'x', 'weights.onnx': 'other' },
  },
  sha256: async (text) => `sha of ${text.length}`,
});

it('puts the checksum of a file that changed into the yaml and into the record', async () => {
  const { descriptor, record } = await run({ 'README.md': 'new-readme' });
  expect((yaml.load(descriptor) as any).documentation.sha256).toBe('new-readme');
  expect(record.documentation.sha256).toBe('new-readme');
  expect(record.file_sha256['README.md']).toBe('new-readme');
  expect(record.file_sha256['rdf.yaml']).toBe(`sha of ${descriptor.length}`);
});

it('touches no checksum of a file that is not part of the publish', async () => {
  const { descriptor } = await run({ 'README.md': 'new-readme' });
  expect((yaml.load(descriptor) as any).weights.onnx.sha256).toBe('weights-as-published');
});

it('leaves the yaml byte for byte, comments included, when no checksum changes', async () => {
  expect((await run({ 'notes.txt': 'y' })).descriptor).toBe(YAML);
});

it('brings the name into the record, and never the status', async () => {
  const { record } = await run({});
  expect(record).toMatchObject({ name: 'new name', status: 'in-review', id: 'a-model' });
});

it('forgets the checksum of a file that is removed', async () => {
  expect((await run({ 'gone.txt': null })).record.file_sha256).not.toHaveProperty('gone.txt');
});

it('adds a checksum the yaml did not have, and keeps everything else', async () => {
  const without = YAML.replace('  sha256: old-readme\n', '');
  expect((await run({ 'README.md': 'new-readme' }, without)).descriptor)
    .toBe(YAML.replace('old-readme', 'new-readme'));
});

describe('a yaml in which only a checksum has to follow', () => {
  const old = 'a'.repeat(64);
  const now = 'b'.repeat(64);
  const publish = (descriptor: string) => publishRecord({
    descriptor, descriptorPath: 'rdf.yaml', files: { 'doc.md': now }, record: {}, sha256: async () => 'c',
  });

  it('keeps its comments and its layout', async () => {
    const yaml = (sum: string) => `# by hand\nname: x   # short\ntags: [a, b]\ndocumentation: {source: doc.md, sha256: ${sum}}\n`;
    expect((await publish(yaml(old))).descriptor).toBe(yaml(now));
  });

  it('leaves the same checksum of another file alone', async () => {
    const yaml = (sum: string) => `a: {source: doc.md, sha256: ${sum}}  # this one\nb: {source: other.md, sha256: ${old}}\n`;
    expect((await publish(yaml(old))).descriptor).toBe(yaml(now));
  });
});
