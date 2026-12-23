import { getAnnotatedStems } from './datasetApi';

/**
 * A refused or failed listing reads as "no annotations" by default, which the
 * counts on the dataset pages rely on. A caller that acts on the number asks
 * strictly, and gets an error instead of an empty answer.
 */
const dir = (name: string) => ({ name, type: 'directory' });
const refuse = async () => { throw new Error('PermissionError: no read access'); };

it('answers none by default when the files cannot be listed, and throws when strict', async () => {
  const am = { list_files: refuse };
  expect((await getAnnotatedStems(am, 'ws/d', 'cells')).size).toBe(0);
  await expect(getAnnotatedStems(am, 'ws/d', 'cells', true)).rejects.toThrow('Could not read the annotations');
});

it('throws when strict if one annotator folder cannot be listed, since the rest is not the whole', async () => {
  const am = {
    list_files: async ({ dir_path }: { dir_path: string }) => (dir_path.includes('user-') ? refuse() : [dir('user-a')]),
  };
  await expect(getAnnotatedStems(am, 'ws/d', 'cells', true)).rejects.toThrow('Could not read the annotations');
});

it('answers none when strict for a label that really has no annotations', async () => {
  expect((await getAnnotatedStems({ list_files: async () => [] }, 'ws/d', 'cells', true)).size).toBe(0);
});
