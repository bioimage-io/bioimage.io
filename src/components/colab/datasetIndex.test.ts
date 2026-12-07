import fs from 'fs';
import path from 'path';
import {
  DatasetIndexError,
  importDatasetIndex,
  imageSourceRefForIndexEntry,
  ngffSourceChanged,
  parseDatasetIndex,
  planDatasetIndexImport,
  validateDatasetIndex,
} from './datasetIndex';

const EXAMPLES = path.join(__dirname, '../../../public/datasets/examples');
const example = (name: string) => fs.readFileSync(path.join(EXAMPLES, name), 'utf8');
const exampleNames = fs.existsSync(EXAMPLES) ? fs.readdirSync(EXAMPLES).filter((n) => n.endsWith('.yaml')) : [];

function ngffIndex(overrides: Record<string, any> = {}) {
  return {
    format: 'bioimageio-dataset-index',
    format_version: '0.1.0',
    id: 'demo',
    name: 'Demo',
    description: '',
    license: 'CC0-1.0',
    access: { mode: 'public' },
    images: [
      {
        id: 'slice_z0004',
        width: 50,
        height: 40,
        dtype: 'uint8',
        channels: null,
        source: {
          kind: 'ngff',
          store_root: 'https://example.org/vol.zarr/',
          multiscale_path: null,
          region: { x: 10, y: 20, width: 50, height: 40 },
          planes: { z: 4 },
          axes: ['z', 'y', 'x'],
          axis_roles: { y: 1, x: 2, c: null },
          level0_shape: [9, 100, 200],
          dataset_paths: ['0', '1'],
          level_shapes: [[9, 100, 200], [4, 50, 100]],
          level_chunks: [[1, 64, 64], [1, 64, 64]],
          ...overrides,
        },
      },
    ],
  };
}

describe('the shipped example indexes', () => {
  it('exist, so the cases below are not vacuous', () => {
    expect(exampleNames.length).toBeGreaterThanOrEqual(3);
  });

  it.each(exampleNames)('%s parses and validates in the page', (name) => {
    const index = parseDatasetIndex(example(name));
    expect(index.images.length).toBeGreaterThan(0);
  });

  it('OpenOrganelle: every image is one OME-Zarr import with its plane and region', () => {
    const name = exampleNames.find((n) => n.startsWith('openorganelle'));
    expect(name).toBeDefined();
    const plan = planDatasetIndexImport(parseDatasetIndex(example(name!)));
    expect(plan.every((s) => s.action === 'import-ngff')).toBe(true);
    for (const step of plan) {
      if (step.action !== 'import-ngff') continue;
      expect(step.source.planes).toEqual({ z: expect.any(Number) });
      expect(step.source.region).toEqual(expect.objectContaining({ width: expect.any(Number) }));
    }
  });

  it('Allen Cell: a 5D time-lapse is offered as 2D planes with t and z both fixed', () => {
    const name = exampleNames.find((n) => n.startsWith('allencell'));
    expect(name).toBeDefined();
    const plan = planDatasetIndexImport(parseDatasetIndex(example(name!)));
    expect(plan.length).toBe(6);
    for (const step of plan) {
      expect(step.action).toBe('import-ngff');
      if (step.action === 'import-ngff') expect(step.source.planes).toEqual({ t: expect.any(Number), z: 21 });
    }
  });

  it('JUMP: images made of per-channel files are reported as not linkable yet, not dropped', () => {
    const name = exampleNames.find((n) => n.startsWith('jump'));
    expect(name).toBeDefined();
    const index = parseDatasetIndex(example(name!));
    const plan = planDatasetIndexImport(index);
    expect(plan).toHaveLength(index.images.length);
    expect(plan.every((s) => s.action === 'unsupported')).toBe(true);
    expect(index.images[0].channels).toEqual(['DNA', 'ER', 'RNA', 'AGP', 'Mito']);
  });
});

describe('validateDatasetIndex', () => {
  it('accepts a well-formed index', () => {
    expect(validateDatasetIndex(ngffIndex())).toEqual([]);
  });

  it('refuses a volume with no plane chosen', () => {
    const errs = validateDatasetIndex(ngffIndex({ planes: null }));
    expect(errs.join('\n')).toMatch(/axis "z" has 9 slices/);
  });

  it('refuses a plane on a spatial axis and a size that disagrees with the region', () => {
    const doc = ngffIndex({ planes: { z: 4, y: 3 } });
    doc.images[0].width = 51;
    const errs = validateDatasetIndex(doc).join('\n');
    expect(errs).toMatch(/plane "y" is not a non-spatial axis/);
    expect(errs).toMatch(/do not match the source/);
  });

  it('refuses a credential in the store root and a secret in access', () => {
    const doc: any = ngffIndex({ store_root: 'https://h/t/SECRET/zarr/1/' });
    doc.access = { mode: 'public', token: 'x' };
    const errs = validateDatasetIndex(doc).join('\n');
    expect(errs).toMatch(/credential/);
    expect(errs).toMatch(/never holds a secret/);
  });

  it('refuses a format version it does not know rather than guessing', () => {
    const doc = { ...ngffIndex(), format_version: '0.2.0' };
    expect(validateDatasetIndex(doc)[0]).toMatch(/0\.2\.0/);
  });

  it('throws one error listing every problem from parseDatasetIndex', () => {
    expect(() => parseDatasetIndex('format: something-else\n')).toThrow(DatasetIndexError);
    expect(() => parseDatasetIndex(': : :')).toThrow(/not valid YAML/);
  });
});

describe('the annotation block', () => {
  it('carries stable integer label ids in both examples', () => {
    for (const name of exampleNames) {
      const index = parseDatasetIndex(example(name));
      expect(index.annotation?.labels.map((l) => l.id)).toEqual(
        index.annotation!.labels.map((_l, i) => i + 1),
      );
    }
  });

  it('refuses a reserved, duplicate or missing id', () => {
    const doc: any = ngffIndex();
    doc.annotation = {
      task: 'instance',
      labels: [{ id: 255, name: 'a' }, { id: 1, name: 'b' }, { id: 1, name: 'c' }, { name: 'd' }],
    };
    const errs = validateDatasetIndex(doc).join('\n');
    expect(errs).toMatch(/label "a": id must be/);
    expect(errs).toMatch(/id 1 is used twice/);
    expect(errs).toMatch(/label "d": id must be/);
  });
});

describe('imageSourceRefForIndexEntry', () => {
  it('carries the plane together with the level-0 shape it indexes', () => {
    const ref = imageSourceRefForIndexEntry(ngffIndex().images[0] as any);
    expect(ref).toEqual({
      kind: 'ngff',
      storeRoot: 'https://example.org/vol.zarr/',
      multiscalePath: undefined,
      region: { x: 10, y: 20, width: 50, height: 40 },
      planes: { planes: { z: 4 }, shape: [9, 100, 200] },
    });
  });
});

describe('importDatasetIndex', () => {
  it('passes each entry to the service as it stands and reports every outcome', async () => {
    const doc: any = ngffIndex();
    doc.images.push({ ...doc.images[0], id: 'dup' }, { ...doc.images[0], id: 'dead' });
    const calls: any[] = [];
    const importNgff = jest.fn(async (...args: any[]) => {
      calls.push(args);
      if (args[1] === 'dup') throw new Error("Traceback...\nValueError: 'dup' is already an image of this dataset. Pass a different name.");
      if (args[1] === 'dead') throw new Error('Traceback...\nNgffSourceError: Chunk https://x returned HTTP 403.');
      return {};
    });
    const progress: number[] = [];
    const outcomes = await importDatasetIndex(doc, importNgff, { onProgress: (done) => progress.push(done) });
    expect(calls[0]).toEqual([
      'https://example.org/vol.zarr/', 'slice_z0004', undefined, { x: 10, y: 20, width: 50, height: 40 }, { z: 4 },
    ]);
    expect(outcomes).toEqual([
      { id: 'slice_z0004', status: 'imported' },
      { id: 'dup', status: 'already' },
      { id: 'dead', status: 'failed', reason: 'Chunk https://x returned HTTP 403.' },
    ]);
    expect(progress).toEqual([1, 2, 3]);
  });

  it('sends no plane for a 2-D image, because an older service refuses the keyword', async () => {
    const doc: any = ngffIndex({ planes: null, level0_shape: [1, 100, 200], level_shapes: [[1, 100, 200], [1, 50, 100]] });
    const importNgff = jest.fn(async () => ({}));
    await importDatasetIndex(doc, importNgff);
    expect((importNgff.mock.calls[0] as any[])[4]).toBeNull();
  });

  it('stops when aborted', async () => {
    const doc: any = ngffIndex();
    doc.images.push({ ...doc.images[0], id: 'second' });
    const controller = new AbortController();
    const importNgff = jest.fn(async () => {
      controller.abort();
      return {};
    });
    const outcomes = await importDatasetIndex(doc, importNgff, { signal: controller.signal });
    expect(outcomes).toHaveLength(1);
  });
});

describe('what the annotation service accepts', () => {
  it('refuses a label name the service would refuse', () => {
    const doc: any = ngffIndex();
    doc.annotation = { task: 'instance', labels: [{ id: 1, name: 'Mito Chondria' }] };
    expect(validateDatasetIndex(doc).join('\n')).toMatch(/lower case/);
  });

  it('refuses to import a signed index, before calling the service', async () => {
    const doc: any = { ...ngffIndex(), access: { mode: 'signed', credential: 'lab' } };
    expect(validateDatasetIndex(doc)).toEqual([]);
    const importNgff = jest.fn(async () => ({}));
    await expect(importDatasetIndex(doc, importNgff)).rejects.toThrow(DatasetIndexError);
    expect(importNgff).not.toHaveBeenCalled();
  });

  it('fails an image whose store changed since indexing, and imports the rest', async () => {
    const doc: any = ngffIndex({ content_hint: 'aaaa' });
    doc.images.push({ ...doc.images[0], id: 'moved', source: { ...doc.images[0].source, store_root: 'https://example.org/moved.zarr/' } });
    const probeNgff = jest.fn(async (root: string) => (
      root.includes('moved') ? { content_hint: 'bbbb', level0_shape: [9, 100, 200] } : { content_hint: 'aaaa', level0_shape: [9, 100, 200] }
    ));
    const importNgff = jest.fn(async () => ({}));
    const outcomes = await importDatasetIndex(doc, importNgff, { probeNgff });
    expect(outcomes[0]).toEqual({ id: 'slice_z0004', status: 'imported' });
    expect(outcomes[1]).toMatchObject({ id: 'moved', status: 'failed' });
    expect(importNgff).toHaveBeenCalledTimes(1);
    expect(ngffSourceChanged(doc.images[0].source, { level0_shape: [9, 100, 300] })).toMatch(/100 x 300/);
  });

  it('reads each store once, however many planes it gives', async () => {
    const doc: any = ngffIndex({ content_hint: 'aaaa' });
    doc.images.push({ ...doc.images[0], id: 'other_plane', source: { ...doc.images[0].source, planes: { z: 5 } } });
    const probeNgff = jest.fn(async () => ({ content_hint: 'aaaa', level0_shape: [9, 100, 200] }));
    const outcomes = await importDatasetIndex(doc, jest.fn(async () => ({})), { probeNgff });
    expect(outcomes.map((o) => o.status)).toEqual(['imported', 'imported']);
    expect(probeNgff).toHaveBeenCalledTimes(1);
  });
});
