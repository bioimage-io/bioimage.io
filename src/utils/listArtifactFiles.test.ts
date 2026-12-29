import { changedFiles, listArtifactFiles, listFileStates, sizeOfArtifactFile } from './listArtifactFiles';

const STORE: Record<string, Array<{ name: string; type: string }>> = {
  '': [{ name: 'rdf.yaml', type: 'file' }, { name: 'data', type: 'directory' }],
  data: [{ name: 'in.npy', type: 'file' }, { name: 'deep', type: 'directory' }],
  'data/deep': [{ name: 'out.npy', type: 'file' }],
};

it('finds the files in folders, in the version that was asked for', async () => {
  const list_files = jest.fn(async ({ dir_path = '' }: any) => STORE[dir_path]);
  const paths = await listArtifactFiles({ list_files }, 'bioimage-io/a-model', 'stage');
  expect(paths.sort()).toEqual(['data/deep/out.npy', 'data/in.npy', 'rdf.yaml']);
  list_files.mock.calls.forEach(([args]) => expect(args).toMatchObject({ artifact_id: 'bioimage-io/a-model', version: 'stage' }));
});

it('goes on after a full page', async () => {
  const many = Array.from({ length: 1500 }, (_, i) => ({ name: `${i}.txt`, type: 'file' }));
  const list_files = async ({ offset, limit }: any) => many.slice(offset, offset + limit);
  expect(await listArtifactFiles({ list_files }, 'a')).toHaveLength(1500);
});

it('rejects when a folder cannot be listed, instead of leaving its files out', async () => {
  const list_files = async ({ dir_path = '' }: any) => {
    if (dir_path === 'data') throw new Error('connection lost');
    return STORE[dir_path];
  };
  await expect(listArtifactFiles({ list_files }, 'a')).rejects.toThrow('connection lost');
});

describe('sizeOfArtifactFile', () => {
  const manager = (listing: Record<string, any[]>) => ({
    list_files: async ({ dir_path = '' }: any) => listing[dir_path] ?? [],
  });

  it('finds the size of a file, also in a folder', async () => {
    const files = manager({ '': [{ name: 'a.bin', type: 'file', size: 7 }], 'x/y': [{ name: 'a.bin', type: 'file', size: 9 }] });
    await expect(sizeOfArtifactFile(files, 'id', 'a.bin')).resolves.toBe(7);
    await expect(sizeOfArtifactFile(files, 'id', 'x/y/a.bin')).resolves.toBe(9);
  });

  it('takes an empty file for empty, and does not guess when there is no size', async () => {
    await expect(sizeOfArtifactFile(manager({ '': [{ name: 'a', size: 0 }] }), 'id', 'a')).resolves.toBe(0);
    await expect(sizeOfArtifactFile(manager({ '': [{ name: 'a' }] }), 'id', 'a')).resolves.toBeNull();
  });
});

describe('what changed between two listings', () => {
  const before = { 'a.txt': '1 bytes, 10', 'folder/b.txt': '2 bytes, 10', 'c.txt': '3 bytes, 10' };

  it('is nothing when nobody wrote', () => {
    expect(changedFiles(before, { ...before })).toEqual([]);
  });
  it('is every file with another size or time, a new one and one that is gone', () => {
    const now = { 'a.txt': '1 bytes, 11', 'folder/b.txt': '9 bytes, 10', 'new.txt': '1 bytes, 11' };
    expect(changedFiles(before, now)).toEqual(['a.txt', 'c.txt', 'folder/b.txt', 'new.txt']);
  });
  it('leaves out a file that was to be deleted and is gone, but not one that was changed', () => {
    const { 'c.txt': _gone, ...now } = before;
    expect(changedFiles(before, now, ['c.txt'])).toEqual([]);
    expect(changedFiles(before, { ...before, 'c.txt': '4 bytes, 11' }, ['c.txt'])).toEqual(['c.txt']);
  });
});

it('takes the size and time of files in folders too', async () => {
  const list_files = async ({ dir_path }: any) => (dir_path
    ? [{ name: 'b.txt', type: 'file', size: 2, last_modified: 20 }]
    : [{ name: 'a.txt', type: 'file', size: 1, last_modified: 10 }, { name: 'folder', type: 'directory' }]);
  expect(await listFileStates({ list_files } as any, 'x')).toEqual({ 'a.txt': '1 bytes, 10', 'folder/b.txt': '2 bytes, 20' });
});
