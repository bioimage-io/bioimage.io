import {
  deriveDownloadWeights, extractWeightFilePaths, isWeightStoredPath, storedUploadPath,
  weightStoredPaths, ZIP_DOWNLOAD_KEY,
} from './downloadWeights';

describe('extractWeightFilePaths', () => {
  it('takes the source of every weight entry', () => {
    expect(extractWeightFilePaths({
      type: 'model',
      weights: {
        pytorch_state_dict: { source: 'weights.pt' },
        torchscript: { source: 'weights-torchscript.pt' },
      },
    })).toEqual(['weights.pt', 'weights-torchscript.pt']);
  });

  // `./weights.pt` and `weights.pt` are the same stored file, and the counter compares against
  // the stored path, so a `./` entry would match nothing.
  it('strips a leading ./ so the key matches the stored path', () => {
    expect(extractWeightFilePaths({ type: 'model', weights: { a: { source: './weights.pt' } } }))
      .toEqual(['weights.pt']);
  });

  // The spec allows a remote source. It is not a file in this artifact, so an entry for it could
  // never be matched by anything and would only be noise in the config.
  it('drops a remote source', () => {
    expect(extractWeightFilePaths({
      type: 'model',
      weights: {
        remote: { source: 'https://example.com/weights.pt' },
        local: { source: 'weights.pt' },
      },
    })).toEqual(['weights.pt']);
  });

  it('does not repeat a path two formats share', () => {
    expect(extractWeightFilePaths({
      type: 'model',
      weights: { a: { source: 'weights.pt' }, b: { source: './weights.pt' } },
    })).toEqual(['weights.pt']);
  });

  it('returns nothing for the shapes a descriptor really arrives in', () => {
    expect(extractWeightFilePaths(null)).toEqual([]);
    expect(extractWeightFilePaths(undefined)).toEqual([]);
    expect(extractWeightFilePaths({ type: 'model' })).toEqual([]);
    expect(extractWeightFilePaths({ type: 'model', weights: null })).toEqual([]);
    expect(extractWeightFilePaths({ type: 'model', weights: {} })).toEqual([]);
    // An entry with no source, which a hand-written RDF can easily produce.
    expect(extractWeightFilePaths({ type: 'model', weights: { a: {}, b: null } })).toEqual([]);
  });
});

describe('deriveDownloadWeights', () => {
  it('gives every weight file 1 and adds the zip key', () => {
    expect(deriveDownloadWeights({
      type: 'model',
      weights: { pytorch_state_dict: { source: 'weights.pt' }, onnx: { source: 'model.onnx' } },
    })).toEqual({ 'weights.pt': 1, 'model.onnx': 1, 'create-zip-file': 1 });
  });

  // THE SPELLING IS THE POINT. The zip endpoint is `/artifacts/<id>/create-zip-file`, so an
  // underscored key matches no request and counts nothing. This is asserted as a literal rather
  // than through the constant, so that renaming the constant cannot quietly change the contract.
  it('spells the zip key with hyphens, because that is the endpoint name', () => {
    const weights = deriveDownloadWeights({ type: 'model', weights: { a: { source: 'w.pt' } } });
    expect(Object.keys(weights)).toContain('create-zip-file');
    expect(Object.keys(weights)).not.toContain('create_zip_file');
    expect(ZIP_DOWNLOAD_KEY).toBe('create-zip-file');
  });

  // Only weight files count, which is the owner's instruction. A dataset has none, and a zip
  // entry on its own would count a download that instruction excludes.
  it('counts nothing for a non-model', () => {
    expect(deriveDownloadWeights({ type: 'dataset', weights: { a: { source: 'w.pt' } } })).toEqual({});
    expect(deriveDownloadWeights({ type: 'application' })).toEqual({});
    expect(deriveDownloadWeights({})).toEqual({});
  });

  it('counts nothing for a model whose descriptor declares no weights', () => {
    expect(deriveDownloadWeights({ type: 'model', weights: {} })).toEqual({});
    expect(deriveDownloadWeights({ type: 'model' })).toEqual({});
  });

  // Nothing but weight files and the zip key, asserted as an exact set: a cover image or a sample
  // input getting an entry would inflate a model whose thumbnail happens to be popular.
  it('adds nothing else, even when the descriptor lists other files', () => {
    const weights = deriveDownloadWeights({
      type: 'model',
      weights: { pytorch_state_dict: { source: 'weights.pt' } },
      ...({ covers: ['cover.png'], test_inputs: ['test_input_0.npy'] } as any),
    });
    expect(weights).toEqual({ 'weights.pt': 1, 'create-zip-file': 1 });
  });
});

// WHERE THE TWO UPLOADERS DIFFER, and it is a property of the uploaders rather than of the
// descriptor. The skill's script stores a package's files under their relative paths, directories
// and all, so a weight source IS its stored path. The upload page flattens a directory upload to
// the file's own name. The config key has to be whatever that uploader actually stores, because
// Hypha counts a download against the stored path, so the same descriptor legitimately produces
// `weights/model.pt` from the script and `model.pt` from the page.
describe('storedUploadPath, which is the upload page\'s own rule', () => {
  it('keeps a file that is already at the top level', () => {
    expect(storedUploadPath('weights.pt', 'weights.pt')).toBe('weights.pt');
  });

  it('strips a leading ./', () => {
    expect(storedUploadPath('./weights.pt', 'weights.pt')).toBe('weights.pt');
  });

  it('flattens a nested file to its own name, which is what the upload loop stores', () => {
    expect(storedUploadPath('weights/model.pt', 'model.pt')).toBe('model.pt');
    expect(storedUploadPath('a/b/c/model.pt', 'model.pt')).toBe('model.pt');
  });
});

describe('weightStoredPaths', () => {
  it('maps a nested weight source onto the name it is stored under', () => {
    expect(weightStoredPaths({ type: 'model', weights: { a: { source: 'weights/model.pt' } } }))
      .toEqual(['model.pt']);
  });

  it('does not repeat a name two nested sources flatten onto', () => {
    expect(weightStoredPaths({
      type: 'model',
      weights: { a: { source: 'weights/model.pt' }, b: { source: './model.pt' } },
    })).toEqual(['model.pt']);
  });
});

// THE FINDING THAT CAUSED THE REFUSE. The page passed `download_weight` to put_file from a
// SECOND derivation, which asked whether either path ended with the other, and Hypha merges those
// per-file weights into config.download_weights at commit. So a package carrying a
// `sample_input.h5` had it counted as a weight whenever a weight file was called `input.h5`, and a
// nested weight got a config key (`weights/model.pt`) that no download could ever match while the
// file itself was counted under `model.pt`.
describe('isWeightStoredPath', () => {
  const page = weightStoredPaths({
    type: 'model',
    weights: { pytorch: { source: 'weights/model.pt' }, onnx: { source: 'model.onnx' } },
  });

  it('counts the weight files, by the path they are stored under', () => {
    expect(isWeightStoredPath(page, 'model.pt')).toBe(true);
    expect(isWeightStoredPath(page, 'model.onnx')).toBe(true);
  });

  it('does not count a sample input that happens to end like a weight', () => {
    const weights = weightStoredPaths({
      type: 'model', weights: { a: { source: 'input.h5' } },
    });
    expect(isWeightStoredPath(weights, 'sample_input.h5')).toBe(false);
    expect(isWeightStoredPath(weights, 'docs.zip')).toBe(false);
  });

  it('does not count the unflattened path, which is not what is stored', () => {
    expect(isWeightStoredPath(page, 'weights/model.pt')).toBe(false);
  });

  it('counts nothing for a dataset', () => {
    const none = weightStoredPaths({ type: 'dataset', weights: { a: { source: 'w.pt' } } });
    expect(isWeightStoredPath(none, 'w.pt')).toBe(false);
  });
});

// THE INVARIANT, rather than another case: a file gets weight 1 exactly when the config holds a
// key for it. Two rules that must agree is the whole reason this module exists, so it is asserted
// directly over every descriptor shape the other tests here use.
describe('the config keys and the per-file weights agree', () => {
  const MANIFESTS = [
    { type: 'model', weights: { a: { source: 'weights.pt' }, b: { source: 'model.onnx' } } },
    { type: 'model', weights: { a: { source: 'weights/model.pt' } } },
    { type: 'model', weights: { a: { source: './weights.pt' } } },
    { type: 'model', weights: { a: { source: 'https://example.com/w.pt' }, b: { source: 'w.pt' } } },
    { type: 'model', weights: {} },
    { type: 'dataset', weights: { a: { source: 'w.pt' } } },
  ];

  // THE PREVIOUS VERSION OF THIS WAS TAUTOLOGICAL and a reviewer said so: it filtered
  // `weightStoredPaths` by membership in `weightStoredPaths`, and the config is built from that
  // same list, so it could not fail. The invariant is now stated over an INDEPENDENT set of stored
  // paths, including files that are not weights at all: for each of them, getting a per-file
  // weight of 1 and having a config key must be the same answer. A rule that drifted on either
  // side breaks it.
  const CANDIDATE_STORED_PATHS = [
    'weights.pt', 'model.onnx', 'model.pt', 'w.pt',
    'sample_input.h5', 'docs.zip', 'rdf.yaml', 'cover.png',
    'weights/model.pt',
  ];

  it.each(MANIFESTS.map((m, i) => [i, m]))('manifest %i', (_i, manifest) => {
    const config = deriveDownloadWeights(manifest as any);
    const stored = weightStoredPaths(manifest as any);
    // Collected rather than asserted one at a time, because jest's `expect` takes no message:
    // an empty array names nothing, and a failure names exactly the paths that disagree.
    const mismatches = CANDIDATE_STORED_PATHS.filter(
      path => Object.prototype.hasOwnProperty.call(config, path)
        !== isWeightStoredPath(stored, path),
    );
    expect(mismatches).toEqual([]);
    // And the zip key is there exactly when anything at all is counted.
    expect(Object.prototype.hasOwnProperty.call(config, ZIP_DOWNLOAD_KEY))
      .toBe(stored.length > 0);
  });
});
