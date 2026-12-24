// The flattening the validator's file list depends on. The fault these cases
// guard against: a complete folder upload reported as missing every file it referenced.
import { flattenFilePaths } from './fileTree';
import { missingReferencedFiles } from './referencedFiles';

describe('flattening the upload page file tree', () => {
  test('a flat list is returned as its paths', () => {
    expect(flattenFilePaths([{ path: 'rdf.yaml' }, { path: 'weights.pt' }]))
      .toEqual(['rdf.yaml', 'weights.pt']);
  });

  test('a file inside a directory is found, which is the case a top-level map misses', () => {
    expect(flattenFilePaths([
      { path: 'nested', isDirectory: true, children: [{ path: 'nested/weights.pt' }] },
    ])).toEqual(['nested/weights.pt']);
  });

  test('a directory itself is never offered as a file', () => {
    expect(flattenFilePaths([{ path: 'empty', isDirectory: true, children: [] }])).toEqual([]);
    expect(flattenFilePaths([
      { path: 'w', isDirectory: true, children: [{ path: 'w/a.pt' }] },
    ])).toEqual(['w/a.pt']);
  });

  test('./ is stripped so it compares against a reference written either way', () => {
    expect(flattenFilePaths([{ path: './doc.md' }])).toEqual(['doc.md']);
  });

  test('a path appearing twice is listed once', () => {
    expect(flattenFilePaths([{ path: 'a.md' }, { path: './a.md' }])).toEqual(['a.md']);
  });

  test('CONTROL nothing in, nothing out', () => {
    expect(flattenFilePaths([])).toEqual([]);
    expect(flattenFilePaths(null)).toEqual([]);
    expect(flattenFilePaths(undefined)).toEqual([]);
    expect(flattenFilePaths([null as never, { path: '' }])).toEqual([]);
  });
});

describe('a complete folder upload, against the resolver that does the comparing', () => {
  // A folder upload sets every path from webkitRelativePath, so each begins with the chosen
  // folder's name, while the descriptor beside it says `weights.pt`. The resolver treats a
  // reference as satisfied by any file whose path ends with it after a slash, so the flattening
  // is all this page has to supply.
  const manifest = {
    weights: { torchscript: { source: 'weights.pt' } },
    documentation: 'doc.md',
  };

  test('a folder-prefixed complete package is missing nothing', () => {
    const tree = [{
      path: 'mymodel',
      isDirectory: true,
      children: [
        { path: 'mymodel/rdf.yaml' }, { path: 'mymodel/doc.md' }, { path: 'mymodel/weights.pt' },
      ],
    }];
    expect(missingReferencedFiles(manifest, flattenFilePaths(tree))).toEqual([]);
  });

  test('a genuinely missing file is STILL reported inside a folder package', () => {
    const tree = [{
      path: 'mymodel',
      isDirectory: true,
      children: [{ path: 'mymodel/rdf.yaml' }, { path: 'mymodel/doc.md' }],
    }];
    const missing = missingReferencedFiles(manifest, flattenFilePaths(tree));
    expect(missing.map((m) => m.path)).toEqual(['weights.pt']);
  });

  test('a nested reference inside a folder package resolves', () => {
    const tree = [{
      path: 'pkg',
      isDirectory: true,
      children: [
        { path: 'pkg/rdf.yaml' },
        { path: 'pkg/w', isDirectory: true, children: [{ path: 'pkg/w/weights.pt' }] },
      ],
    }];
    const m = { weights: { torchscript: { source: 'w/weights.pt' } } };
    expect(missingReferencedFiles(m, flattenFilePaths(tree))).toEqual([]);
  });

  test('CONTROL a flat package still works, so the prefix handling is not the only path', () => {
    const tree = [{ path: 'rdf.yaml' }, { path: 'doc.md' }, { path: 'weights.pt' }];
    expect(missingReferencedFiles(manifest, flattenFilePaths(tree))).toEqual([]);
  });

  test('CONTROL an empty tree reports both references, not none', () => {
    expect(missingReferencedFiles(manifest, flattenFilePaths([])).map((m) => m.path).sort())
      .toEqual(['doc.md', 'weights.pt']);
  });
});
