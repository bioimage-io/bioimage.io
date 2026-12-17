import fs from 'fs';
import path from 'path';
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

/**
 * The annotate page passes that status on. Asserted as SOURCE TEXT, like the
 * wiring guards beside it: AnnotatePage.tsx is a component behind a Hypha
 * server, a kernel, a router and a store, with no jest harness that mounts it.
 * The decision either side of the wire is tested in pageLabelColours.test.ts.
 */
describe('annotate page wiring', () => {
  const PAGE = fs.readFileSync(path.join(__dirname, '../../pages/AnnotatePage.tsx'), 'utf8');
  const start = PAGE.indexOf('await discoverLabelsWithStatus(');
  const block = PAGE.slice(start, PAGE.indexOf('labelsReadyRef.current?.resolve(coloured)', start));

  it('reads the listing status from discovery', () => {
    expect(start).toBeGreaterThan(-1);
    expect(PAGE).not.toMatch(/await discoverLabels\(/);
  });

  it('marks the labels complete, and colours them as complete, only when the files were read', () => {
    expect(block).toMatch(/labelsCompleteRef\.current = listed;/);
    expect(block).toMatch(/withDatasetColours\(mapped\.labels, labelOrderRef\.current, listed\)/);
    expect(block).not.toMatch(/labelsCompleteRef\.current = true/);
  });
});
