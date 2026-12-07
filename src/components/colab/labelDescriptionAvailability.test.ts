import { discoverLabels } from './datasetApi';

/**
 * `discoverLabels` must say whether a label's description was READ.
 *
 * It returns `description: ''` in three different situations: the file said so,
 * the file is not there, and the read was refused. The annotation page shows
 * that text to the user, and only the first of the three entitles it to say
 * that nobody has written any guidance. A review caught the page making that
 * claim on a refused read, which for a screening-link annotator on a
 * non-public dataset is the only path there is: the guide comes straight off
 * the artifact manager, and such a user has no read access to the artifact.
 *
 * So the flag is the whole point of these cases, and each one pins the
 * description AND the flag. Checking only the description would pass on the
 * code that caused the defect.
 */

const listing = (names: string[]) => names.map((name) => ({ name: `label_${name}`, type: 'directory' }));

/**
 * Minimal artifact manager. `get_file` hands back a URL per label so the fetch
 * mock below can answer differently for each one.
 */
const managerFor = (names: string[]) => ({
  list_files: jest.fn().mockResolvedValue(listing(names)),
  get_file: jest.fn(async ({ file_path }: any) => `https://example.invalid/${file_path}`),
});

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

describe('discoverLabels separates an empty description from an unreadable one', () => {
  it('reports a description that was read, and marks it available', async () => {
    global.fetch = jest.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ description: 'Outline each cell.' }),
    }) as any;

    const [label] = await discoverLabels(managerFor(['cells']) as any, 'ws/d0');

    expect(label.name).toBe('cells');
    expect(label.description).toBe('Outline each cell.');
    expect(label.descriptionUnavailable).toBeFalsy();
  });

  it('marks an EMPTY but successfully read description as available', async () => {
    // The control that makes the two cases below mean something: an empty
    // description is not by itself evidence of a failure.
    global.fetch = jest.fn().mockResolvedValue({ ok: true, json: async () => ({}) }) as any;

    const [label] = await discoverLabels(managerFor(['cells']) as any, 'ws/d0');

    expect(label.description).toBe('');
    expect(label.descriptionUnavailable).toBeFalsy();
  });

  it('marks a REFUSED read as unavailable', async () => {
    global.fetch = jest.fn().mockResolvedValue({ ok: false, status: 403 }) as any;

    const [label] = await discoverLabels(managerFor(['cells']) as any, 'ws/d0');

    // Same empty description as the case above, opposite claim about it.
    expect(label.description).toBe('');
    expect(label.descriptionUnavailable).toBe(true);
  });

  it('marks a throwing read as unavailable', async () => {
    // metadata.json may simply not exist yet for a folder created out of band.
    global.fetch = jest.fn().mockRejectedValue(new Error('network')) as any;

    const [label] = await discoverLabels(managerFor(['cells']) as any, 'ws/d0');

    expect(label.description).toBe('');
    expect(label.descriptionUnavailable).toBe(true);
  });

  it('decides per label, not for the whole dataset', async () => {
    // One unreadable label must not make the others look unreadable, or the
    // flag would be useless on any dataset with a partial failure.
    global.fetch = jest.fn(async (url: any) =>
      String(url).includes('label_locked')
        ? ({ ok: false, status: 403 } as any)
        : ({ ok: true, json: async () => ({ description: 'readable' }) } as any),
    ) as any;

    const labels = await discoverLabels(managerFor(['open', 'locked']) as any, 'ws/d0');
    const byName = Object.fromEntries(labels.map((l) => [l.name, l]));

    expect(byName.open.description).toBe('readable');
    expect(byName.open.descriptionUnavailable).toBeFalsy();
    expect(byName.locked.description).toBe('');
    expect(byName.locked.descriptionUnavailable).toBe(true);
  });
});
