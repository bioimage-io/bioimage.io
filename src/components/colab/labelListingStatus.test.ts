import { discoverLabelsWithStatus } from './datasetApi';

/**
 * A refused file listing must not pass for a complete one.
 *
 * The pages leave a label the broker's record lists but the files lack out of
 * the colour order, but only when they hold the WHOLE file listing. A refused
 * listing (a screening-link annotator has no read access to a private
 * dataset's artifact) comes back as no labels at all. Taken as complete, it
 * dropped every label but the page's own from the order, and the annotate
 * page then drew that label in the first colour, which on the dataset page
 * belongs to another label.
 */

const listing = (names: string[]) => names.map((name) => ({ name: `label_${name}`, type: 'directory' }));

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

describe('discoverLabelsWithStatus', () => {
  it('says the listing was read when it was', async () => {
    global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ description: '' }) })) as any;
    const manager = {
      list_files: jest.fn().mockResolvedValue(listing(['cells'])),
      get_file: jest.fn(async () => 'https://example.invalid/m.json'),
    };
    const out = await discoverLabelsWithStatus(manager as any, 'ws/d0');
    expect(out.listed).toBe(true);
    expect(out.labels.map((l) => l.name)).toEqual(['cells']);
  });

  it('says it was not when the listing was refused, rather than that there are no labels', async () => {
    const manager = {
      list_files: jest.fn().mockRejectedValue(new Error('PermissionError: no read access')),
      get_file: jest.fn(),
    };
    const out = await discoverLabelsWithStatus(manager as any, 'ws/d0');
    expect(out).toEqual({ labels: [], listed: false });
  });
});
