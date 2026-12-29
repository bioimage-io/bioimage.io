import { updateRdfFileReference } from './sha-handling';

const YAML = `# by hand
documentation: {source: ./README.md, sha256: old}  # read me
tags: [a, b]
weights:
  onnx:
    source: weights.onnx
`;

it('changes only the checksum of the file that was given', () => {
  expect(updateRdfFileReference(YAML, 'README.md', 'new')).toEqual({
    updated: true, found: true, oldSha256: 'old', newRdfContent: YAML.replace('old', 'new'),
  });
});

it('adds a checksum where there was none', () => {
  expect(updateRdfFileReference(YAML, 'weights.onnx', 'new').newRdfContent).toBe(`${YAML}    sha256: new\n`);
});

it('leaves the text alone when the file is not named in it, or has that checksum', () => {
  expect(updateRdfFileReference(YAML, 'other.txt', 'new')).toMatchObject({ updated: false, found: false, newRdfContent: YAML });
  expect(updateRdfFileReference(YAML, 'README.md', 'old')).toMatchObject({ updated: false, found: true, newRdfContent: YAML });
});
