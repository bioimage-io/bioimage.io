import {
  verifyUploadedFiles,
  describeVerificationProblems,
  describeBytes,
  ExpectedFile,
  StoredFile,
} from './uploadVerification';

const MiB = 1024 * 1024;

describe('an upload that arrived intact', () => {
  it('verifies every file and reports nothing', () => {
    const expected: ExpectedFile[] = [
      { path: 'rdf.yaml', size: 2048 },
      { path: 'weights.pt', size: 115785997 },
    ];
    const stored: StoredFile[] = [
      { name: 'rdf.yaml', size: 2048, type: 'file' },
      { name: 'weights.pt', size: 115785997, type: 'file' },
    ];
    const result = verifyUploadedFiles(expected, stored);
    expect(result.problems).toEqual([]);
    expect(result.verified).toEqual(['rdf.yaml', 'weights.pt']);
    expect(result.allVerified).toBe(true);
    expect(describeVerificationProblems(result)).toBeNull();
  });

  it('a zero byte file matches a zero byte file, rather than reading as absent', () => {
    const result = verifyUploadedFiles([{ path: 'empty.txt', size: 0 }], [
      { name: 'empty.txt', size: 0, type: 'file' },
    ]);
    expect(result.allVerified).toBe(true);
    expect(result.problems).toEqual([]);
  });

  it('ignores other files already in the artifact', () => {
    const result = verifyUploadedFiles([{ path: 'rdf.yaml', size: 10 }], [
      { name: 'rdf.yaml', size: 10, type: 'file' },
      { name: 'something-else.bin', size: 999, type: 'file' },
    ]);
    expect(result.allVerified).toBe(true);
  });
});

describe('a truncated upload, which is the failure worth catching', () => {
  // Measured against the live server: a 7 MiB file whose upload sent 3 MiB is listed as 3 MiB,
  // so the stored size reports what arrived and this comparison is meaningful.
  it('reports a short file, with both sizes', () => {
    const result = verifyUploadedFiles([{ path: 'weights.pt', size: 7 * MiB }], [
      { name: 'weights.pt', size: 3 * MiB, type: 'file' },
    ]);
    expect(result.allVerified).toBe(false);
    expect(result.verified).toEqual([]);
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0]).toMatchObject({
      path: 'weights.pt',
      kind: 'short',
      expectedBytes: 7 * MiB,
      actualBytes: 3 * MiB,
    });
    expect(result.problems[0].message).toContain('3.0 MB');
    expect(result.problems[0].message).toContain('7.0 MB');
  });

  it('reports a file longer than the one that was sent, rather than passing it', () => {
    const result = verifyUploadedFiles([{ path: 'weights.pt', size: 100 }], [
      { name: 'weights.pt', size: 200, type: 'file' },
    ]);
    expect(result.problems[0].kind).toBe('long');
    expect(result.allVerified).toBe(false);
  });

  it('reports a file that never arrived', () => {
    const result = verifyUploadedFiles(
      [
        { path: 'rdf.yaml', size: 10 },
        { path: 'weights.pt', size: 7 * MiB },
      ],
      [{ name: 'rdf.yaml', size: 10, type: 'file' }],
    );
    expect(result.verified).toEqual(['rdf.yaml']);
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0].kind).toBe('missing');
    expect(result.problems[0].actualBytes).toBeUndefined();
  });

  it('reports every broken file, not just the first', () => {
    const result = verifyUploadedFiles(
      [
        { path: 'a.bin', size: 100 },
        { path: 'b.bin', size: 100 },
        { path: 'c.bin', size: 100 },
      ],
      [
        { name: 'a.bin', size: 50, type: 'file' },
        { name: 'c.bin', size: 100, type: 'file' },
      ],
    );
    expect(result.problems.map((problem) => [problem.path, problem.kind])).toEqual([
      ['a.bin', 'short'],
      ['b.bin', 'missing'],
    ]);
    expect(result.verified).toEqual(['c.bin']);
  });
});

describe('a file the server reported no size for', () => {
  // THE TRAP THIS GUARDS. The server omits the size key rather than sending zero when it has
  // none. `size ?? 0` would then accuse an intact file of being empty, and `size ?? expected`
  // would pass a file nobody checked. It is neither: it was not checked.
  it('is reported as unverifiable, not as empty', () => {
    const result = verifyUploadedFiles([{ path: 'weights.pt', size: 7 * MiB }], [
      { name: 'weights.pt', type: 'file' },
    ]);
    expect(result.problems).toHaveLength(1);
    expect(result.problems[0].kind).toBe('unverifiable');
    expect(result.problems[0].message).not.toMatch(/did not upload completely/);
  });

  it('does not count as verified, because a check that could not run is not a pass', () => {
    const result = verifyUploadedFiles([{ path: 'weights.pt', size: 7 * MiB }], [
      { name: 'weights.pt', type: 'file' },
    ]);
    expect(result.allVerified).toBe(false);
    expect(result.verified).toEqual([]);
  });

  it.each([null, undefined, NaN, 'big'])('treats a size of %p as unverifiable', (size) => {
    const result = verifyUploadedFiles([{ path: 'f.bin', size: 10 }], [
      { name: 'f.bin', size: size as unknown as number, type: 'file' },
    ]);
    expect(result.problems[0].kind).toBe('unverifiable');
  });
});

describe('what cannot be mistaken for a pass', () => {
  // A verification with nothing to verify is the shape every vacuous green check has.
  it('does not report success when nothing was expected', () => {
    const result = verifyUploadedFiles([], [{ name: 'rdf.yaml', size: 10, type: 'file' }]);
    expect(result.allVerified).toBe(false);
    expect(result.problems).toEqual([]);
  });

  it('does not report success when nothing was listed', () => {
    const result = verifyUploadedFiles([{ path: 'rdf.yaml', size: 10 }], []);
    expect(result.allVerified).toBe(false);
    expect(result.problems[0].kind).toBe('missing');
  });

  // A directory entry carries no size and must not stand in for the file of the same name.
  it('does not let a directory of the same name satisfy a file', () => {
    const result = verifyUploadedFiles([{ path: 'weights', size: 100 }], [
      { name: 'weights', type: 'directory' },
    ]);
    expect(result.problems[0].kind).toBe('missing');
  });
});

describe('what a contributor is told', () => {
  it('names the files rather than counting them', () => {
    const result = verifyUploadedFiles(
      [
        { path: 'weights.pt', size: 7 * MiB },
        { path: 'rdf.yaml', size: 10 },
      ],
      [{ name: 'weights.pt', size: 1 * MiB, type: 'file' }],
    );
    const message = describeVerificationProblems(result)!;
    expect(message).toContain('weights.pt');
    expect(message).toContain('rdf.yaml');
    expect(message).not.toMatch(/2 files/);
  });

  it('keeps an unverifiable file separate from a broken one', () => {
    const result = verifyUploadedFiles(
      [
        { path: 'broken.bin', size: 100 },
        { path: 'unknown.bin', size: 100 },
      ],
      [
        { name: 'broken.bin', size: 1, type: 'file' },
        { name: 'unknown.bin', type: 'file' },
      ],
    );
    const message = describeVerificationProblems(result)!;
    expect(message).toContain('broken.bin did not upload completely');
    expect(message).toContain('could not be checked');
  });

  // The punctuation rules for user-visible strings, asserted rather than assumed.
  it('uses no em dash, en dash or semicolon in anything shown to a user', () => {
    const result = verifyUploadedFiles(
      [
        { path: 'a.bin', size: 100 },
        { path: 'b.bin', size: 100 },
        { path: 'c.bin', size: 100 },
      ],
      [
        { name: 'a.bin', size: 1, type: 'file' },
        { name: 'b.bin', size: 500, type: 'file' },
        { name: 'c.bin', type: 'file' },
      ],
    );
    const strings = [
      ...result.problems.map((problem) => problem.message),
      describeVerificationProblems(result)!,
    ];
    expect(strings).not.toHaveLength(0);
    for (const text of strings) {
      expect(text).not.toMatch(/[—–;]/);
    }
  });
});

describe('describeBytes', () => {
  it.each([
    [0, '0 bytes'],
    [512, '512 bytes'],
    [1024, '1.0 KB'],
    [1536, '1.5 KB'],
    [1024 * 1024, '1.0 MB'],
    [115785997, '110.4 MB'],
    [1024 ** 3, '1.0 GB'],
    [1024 ** 4, '1.0 TB'],
    [1024 ** 5, '1024.0 TB'], // stops at the largest unit rather than running off the end
  ])('%i reads as %s', (bytes, text) => {
    expect(describeBytes(bytes as number)).toBe(text);
  });

  it('does not pretend to format a number that is not a size', () => {
    expect(describeBytes(NaN)).toBe('NaN bytes');
    expect(describeBytes(-1)).toBe('-1 bytes');
  });
});
