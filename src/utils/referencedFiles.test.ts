import {
  describeMissingFiles,
  missingReferencedFiles,
  referencedFiles,
} from './referencedFiles';

// Shaped on bioimage-io/affable-shark, read from the live artifact on 2026-11-28, so the field
// layout is a real 0.5.x model's and not an invention.
const SHARK = {
  type: 'model',
  documentation: 'documentation.md',
  covers: ['cover.png'],
  attachments: [{ source: 'zero_mean_unit_variance.ijm' }],
  inputs: [{
    id: 'input0',
    test_tensor: { source: 'test_input_0.npy' },
    sample_tensor: { source: 'sample_input_0.tif' },
  }],
  outputs: [{
    id: 'output0',
    test_tensor: { source: 'test_output_0.npy' },
    sample_tensor: { source: 'sample_output_0.tif' },
  }],
  weights: {
    pytorch_state_dict: { source: 'weights.pt', architecture: { source: 'unet.py' } },
    torchscript: { source: 'weights-torchscript.pt' },
  },
};

const SHARK_FILES = [
  'documentation.md', 'cover.png', 'zero_mean_unit_variance.ijm',
  'test_input_0.npy', 'sample_input_0.tif', 'test_output_0.npy', 'sample_output_0.tif',
  'weights.pt', 'unet.py', 'weights-torchscript.pt',
];

describe('referencedFiles', () => {
  it('finds every reference a real 0.5.x model makes', () => {
    const found = referencedFiles(SHARK);
    expect(Array.from(found.keys()).sort()).toEqual([...SHARK_FILES].sort());
  });

  it('says which field named each one, so a failure can be acted on', () => {
    const found = referencedFiles(SHARK);
    expect(found.get('weights.pt')).toBe('weights.pytorch_state_dict.source');
    expect(found.get('unet.py')).toBe('weights.pytorch_state_dict.architecture');
    expect(found.get('documentation.md')).toBe('documentation');
    expect(found.get('test_input_0.npy')).toBe('inputs[0].test_tensor');
  });

  // 0.4.x keeps tensors in top-level lists of plain strings. A package of either version can be
  // uploaded, so both have to be read.
  it('reads the 0.4.x top-level tensor lists too', () => {
    const found = referencedFiles({
      type: 'model',
      test_inputs: ['test_input_0.npy'],
      test_outputs: ['test_output_0.npy'],
      sample_inputs: ['sample_input_0.tif'],
      sample_outputs: ['sample_output_0.tif'],
      weights: { torchscript: { source: 'weights.pt' } },
    });
    expect(Array.from(found.keys()).sort()).toEqual(
      ['sample_input_0.tif', 'sample_output_0.tif', 'test_input_0.npy', 'test_output_0.npy',
       'weights.pt'].sort());
  });

  // Anything that is not a file in the package. Reporting these as missing would make the check
  // cry wolf on almost every real model, since training_data and remote covers are commonplace.
  it('ignores references to things that are not package files', () => {
    const found = referencedFiles({
      type: 'model',
      covers: ['https://example.com/cover.png', 'cover.png'],
      documentation: 'https://example.com/docs.md',
      attachments: [{ source: '10.5281/zenodo.1234567' }, { source: '/etc/passwd' }],
      weights: { torchscript: { source: 'weights.pt' } },
    });
    expect(Array.from(found.keys()).sort()).toEqual(['cover.png', 'weights.pt']);
  });

  // THE SHAPES RDF 0.4 PACKS INTO THESE FIELDS, and the reason this matters: taking them
  // literally would have failed Validate on 20 healthy published models, 18 with
  // <file>:<callable> and 2 with a module path, and rejected any new 0.4.x upload with an
  // architecture reference. Measured against the live collection by the collection lane.
  it('takes the FILE side of <file>:<callable>', () => {
    const found = referencedFiles({
      type: 'model',
      weights: { pytorch_state_dict: { source: 'weights.pt', architecture: 'unet.py:UNet2D' } },
    });
    expect(Array.from(found.keys()).sort()).toEqual(['unet.py', 'weights.pt']);
  });

  it('takes the FILE side of <manager>:<file>', () => {
    const found = referencedFiles({
      type: 'model',
      weights: { a: { source: 'conda:environment.yaml' } },
    });
    expect(Array.from(found.keys())).toEqual(['environment.yaml']);
  });

  it('reads no file from a dotted import path', () => {
    const found = referencedFiles({
      type: 'model',
      weights: { a: { source: 'weights.pt', architecture: 'monai.networks.nets.UNet' } },
    });
    expect(Array.from(found.keys())).toEqual(['weights.pt']);
  });

  it('reads no file when neither side of the colon looks like one', () => {
    expect(referencedFiles({ type: 'model', weights: { a: { source: 'some:thing' } } }).size)
      .toBe(0);
  });

  // THE CONTROL for the import-path rule: an ordinary filename with dots in it must still be
  // read, or the rule would quietly drop real files.
  it('still reads an ordinary filename that happens to contain dots', () => {
    const found = referencedFiles({
      type: 'model',
      weights: { a: { source: 'my.model.weights.pt' } },
      documentation: 'read.me.md',
      covers: ['a.b.cover.png'],
    });
    expect(Array.from(found.keys()).sort())
      .toEqual(['a.b.cover.png', 'my.model.weights.pt', 'read.me.md']);
  });

  it('normalises a ./ prefix to the stored name', () => {
    const found = referencedFiles({ type: 'model', weights: { a: { source: './weights.pt' } } });
    expect(Array.from(found.keys())).toEqual(['weights.pt']);
  });

  it('survives the shapes a hand-written or broken descriptor really produces', () => {
    expect(referencedFiles(null).size).toBe(0);
    expect(referencedFiles(undefined).size).toBe(0);
    expect(referencedFiles({}).size).toBe(0);
    expect(referencedFiles({ weights: null, covers: null, inputs: 'not a list' }).size).toBe(0);
    expect(referencedFiles({ weights: { a: null, b: { source: 42 } } }).size).toBe(0);
  });
});

describe('missingReferencedFiles', () => {
  // THE BLOCKER, as measured in the review: weights.pt removed while the YAML still names it.
  it('catches a weights file that is gone', () => {
    const present = SHARK_FILES.filter(f => f !== 'weights.pt');
    expect(missingReferencedFiles(SHARK, present)).toEqual([
      { path: 'weights.pt', field: 'weights.pytorch_state_dict.source' },
    ]);
  });

  it('catches a deleted documentation file', () => {
    const present = SHARK_FILES.filter(f => f !== 'documentation.md');
    expect(missingReferencedFiles(SHARK, present))
      .toEqual([{ path: 'documentation.md', field: 'documentation' }]);
  });

  // THE CONTROL that makes the two above mean something: the complete package reports nothing.
  // Without it a function that returned every reference would pass both.
  it('reports nothing for a complete package', () => {
    expect(missingReferencedFiles(SHARK, SHARK_FILES)).toEqual([]);
  });

  it('reports several at once, in descriptor order', () => {
    const present = SHARK_FILES.filter(f => f !== 'cover.png' && f !== 'weights.pt');
    expect(missingReferencedFiles(SHARK, present).map(m => m.path))
      .toEqual(['cover.png', 'weights.pt']);
  });

  it('compares after the same ./ normalisation, from either side', () => {
    expect(missingReferencedFiles({ weights: { a: { source: './weights.pt' } } },
                                  ['weights.pt'])).toEqual([]);
    expect(missingReferencedFiles({ weights: { a: { source: 'weights.pt' } } },
                                  ['./weights.pt'])).toEqual([]);
  });

  // Object storage is case-sensitive, so this is not pedantry: Weights.pt would 404.
  it('is case-sensitive, because the storage is', () => {
    expect(missingReferencedFiles({ weights: { a: { source: 'weights.pt' } } },
                                  ['Weights.pt']).map(m => m.path)).toEqual(['weights.pt']);
  });

  // A zip or a folder upload carries its own top directory, so the list reads
  // `my-model/weights.pt` while the descriptor beside it says `weights.pt`. Comparing only
  // exactly would report every reference as missing and block every such upload.
  it('accepts a file under the package\'s own top directory', () => {
    const nested = SHARK_FILES.map(f => `affable-shark/${f}`);
    expect(missingReferencedFiles(SHARK, nested)).toEqual([]);
  });

  it('accepts one at any depth', () => {
    expect(missingReferencedFiles({ weights: { a: { source: 'weights.pt' } } },
                                  ['a/b/c/weights.pt'])).toEqual([]);
  });

  // THE CONTROL for the two above: the tolerance must not swallow a genuinely absent file, and
  // it must not match a mere suffix of a longer name.
  it('still catches a missing file when the rest are nested', () => {
    const nested = SHARK_FILES.filter(f => f !== 'weights.pt').map(f => `affable-shark/${f}`);
    expect(missingReferencedFiles(SHARK, nested).map(m => m.path)).toEqual(['weights.pt']);
  });

  it('does not accept a file whose name merely ends with the reference', () => {
    expect(missingReferencedFiles({ weights: { a: { source: 'weights.pt' } } },
                                  ['old-weights.pt']).map(m => m.path)).toEqual(['weights.pt']);
  });

  it('treats an unknown file list as nothing available, not as everything', () => {
    expect(missingReferencedFiles(SHARK, null).length).toBe(SHARK_FILES.length);
    expect(missingReferencedFiles(SHARK, []).length).toBe(SHARK_FILES.length);
  });
});

describe('describeMissingFiles', () => {
  it('names the file and the field that references it', () => {
    const text = describeMissingFiles([
      { path: 'weights.pt', field: 'weights.pytorch_state_dict.source' },
    ]);
    expect(text).toContain('weights.pt');
    expect(text).toContain('weights.pytorch_state_dict.source');
    expect(text).toMatch(/Add the file, or remove the reference\./);
  });

  it('says nothing when nothing is missing', () => {
    expect(describeMissingFiles([])).toBe('');
  });

  it('reads as plural for more than one', () => {
    const text = describeMissingFiles([
      { path: 'a.pt', field: 'weights.a.source' },
      { path: 'b.md', field: 'documentation' },
    ]);
    expect(text).toContain('2 files');
    expect(text).toContain('are not in this model');
  });

  // It reaches a user, so the repository's punctuation rule applies.
  it('carries no em dash or en dash', () => {
    const text = describeMissingFiles([{ path: 'a.pt', field: 'weights.a.source' }]);
    expect(text).not.toMatch(/[—–]/);
  });
});

// Three fields an earlier version did not read, although the live collection uses all of them: a
// missing file in any of them passed in silence. Counting references over the collection could not
// show the gap, because the count is made by this same resolver.
describe('the fields that used to be left out', () => {
  const PACKAGE = ['rdf.yaml', 'weights.pt'];

  describe('weights.<format>.dependencies, on 43 of the 185 published models', () => {
    test('the object form is read', () => {
      const m = {
        weights: { pytorch_state_dict: { source: 'weights.pt', dependencies: { source: 'environment.yaml' } } },
      };
      expect(missingReferencedFiles(m as never, PACKAGE).map((x) => x.path)).toEqual(['environment.yaml']);
    });

    test('it names the field, so the uploader knows where to look', () => {
      const m = {
        weights: { pytorch_state_dict: { source: 'weights.pt', dependencies: { source: 'conda.yaml' } } },
      };
      expect(missingReferencedFiles(m as never, PACKAGE)[0].field)
        .toBe('weights.pytorch_state_dict.dependencies');
    });

    test('the <manager>:<file> string form resolves to the file after the colon', () => {
      const m = {
        weights: { pytorch_state_dict: { source: 'weights.pt', dependencies: 'conda:environment.yaml' } },
      };
      expect(missingReferencedFiles(m as never, PACKAGE).map((x) => x.path)).toEqual(['environment.yaml']);
    });

    test('CONTROL a package that HAS it reports nothing', () => {
      const m = {
        weights: { pytorch_state_dict: { source: 'weights.pt', dependencies: { source: 'environment.yaml' } } },
      };
      expect(missingReferencedFiles(m as never, [...PACKAGE, 'environment.yaml'])).toEqual([]);
    });
  });

  describe('attachments as an object, on 33 of the 185', () => {
    test('attachments.files is read', () => {
      const m = { attachments: { files: ['extra.txt', 'notes.md'] } };
      expect(missingReferencedFiles(m as never, PACKAGE).map((x) => x.path))
        .toEqual(['extra.txt', 'notes.md']);
    });

    test('the list form still works, so neither shape is traded for the other', () => {
      const m = { attachments: ['extra.txt'] };
      expect(missingReferencedFiles(m as never, PACKAGE).map((x) => x.path)).toEqual(['extra.txt']);
    });

    test('CONTROL an object with no files reports nothing and does not throw', () => {
      expect(missingReferencedFiles({ attachments: { sha256: 'x' } } as never, PACKAGE)).toEqual([]);
    });
  });

  describe('a top-level environment or dependencies', () => {
    test('both are read', () => {
      expect(missingReferencedFiles({ environment: 'env.yaml' } as never, PACKAGE).map((x) => x.path))
        .toEqual(['env.yaml']);
      expect(missingReferencedFiles({ dependencies: 'conda:env.yml' } as never, PACKAGE).map((x) => x.path))
        .toEqual(['env.yml']);
    });

    test('CONTROL a remote one is not reported', () => {
      expect(missingReferencedFiles({ environment: 'https://example.com/env.yaml' } as never, PACKAGE))
        .toEqual([]);
    });
  });
});

// The case rule skipped any dotted name whose last segment was not all
// lower case, so a file whose extension is capitalised was read as a class and a missing one
// passed in silence.
describe('an extension written in capitals is still a file', () => {
  test('cover.final.PNG is reported missing, where it used to be skipped', () => {
    const m = { covers: ['cover.final.PNG'] };
    expect(missingReferencedFiles(m as never, ['rdf.yaml']).map((x) => x.path))
      .toEqual(['cover.final.PNG']);
  });

  test('other capitalised extensions too', () => {
    for (const name of ['a.b.TIF', 'a.b.YAML', 'a.b.Npy']) {
      expect(missingReferencedFiles({ covers: [name] } as never, ['rdf.yaml']).map((x) => x.path))
        .toEqual([name]);
    }
  });

  test('CONTROL a class is STILL skipped, which is what the rule exists for', () => {
    const m = {
      weights: { pytorch_state_dict: { source: 'weights.pt', architecture: 'monai.networks.nets.UNet' } },
    };
    expect(missingReferencedFiles(m as never, ['rdf.yaml', 'weights.pt'])).toEqual([]);
  });

  test('CONTROL a lower-case extension is unaffected', () => {
    expect(missingReferencedFiles({ covers: ['cover.final.png'] } as never, ['rdf.yaml']).map((x) => x.path))
      .toEqual(['cover.final.png']);
  });

  test('CONTROL file:callable still resolves to the file', () => {
    const m = {
      weights: { pytorch_state_dict: { source: 'weights.pt', architecture: 'unet.py:UNet2D' } },
    };
    expect(missingReferencedFiles(m as never, ['rdf.yaml', 'weights.pt']).map((x) => x.path))
      .toEqual(['unet.py']);
  });
});

describe('ONNX weights that are stored in a second file', () => {
  const manifest = { weights: { onnx: { source: 'm.onnx', external_data: { source: 'm.onnx.data' } } } };

  test('the second file is reported when it is missing', () => {
    const missing = missingReferencedFiles(manifest as never, ['rdf.yaml', 'm.onnx']);
    expect(missing.map((file) => file.path)).toEqual(['m.onnx.data']);
  });

  test('a package with both is complete', () => {
    expect(missingReferencedFiles(manifest as never, ['rdf.yaml', 'm.onnx', 'm.onnx.data'])).toEqual([]);
  });
});

describe('the last two places the format can name a file in', () => {
  test('an icon that is a file, and not one that is an emoji', () => {
    expect(missingReferencedFiles({ icon: 'icon.png' } as never, []).map((file) => file.path)).toEqual(['icon.png']);
    expect(missingReferencedFiles({ icon: '🦈' } as never, [])).toEqual([]);
  });

  test('the attachments of a weights entry, in format 0.4', () => {
    const manifest = { weights: { torchscript: { source: 'w.pt', attachments: { files: ['notes.txt'] } } } };
    expect(missingReferencedFiles(manifest as never, ['w.pt']).map((file) => file.path)).toEqual(['notes.txt']);
  });
});

test('a file in a folder stands in for one beside the descriptor only where the folder may be the package', () => {
  const manifest = { weights: { torchscript: { source: 'weights.pt' } } } as never;
  const files = ['a-model/rdf.yaml', 'a-model/weights.pt'];
  expect(missingReferencedFiles(manifest, files)).toEqual([]);
  expect(missingReferencedFiles(manifest, files, { exactPaths: true }).map((file) => file.path)).toEqual(['weights.pt']);
});
