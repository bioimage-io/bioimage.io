import { makeHyphaSaveOps, ArtifactManagerLike } from './hyphaSaveOps';

function stubManager() {
  const calls: Array<{ fn: string; args: any }> = [];
  const am: ArtifactManagerLike = {
    edit: async (args) => { calls.push({ fn: 'edit', args }); },
    commit: async (args) => { calls.push({ fn: 'commit', args }); },
    discard: async (args) => { calls.push({ fn: 'discard', args }); },
    put_file: async (args) => { calls.push({ fn: 'put_file', args }); return `https://signed/${args.file_path}`; },
    remove_file: async (args) => { calls.push({ fn: 'remove_file', args }); },
    list_files: async (args) => { calls.push({ fn: 'list_files', args }); return []; },
  };
  return { am, calls };
}

function ops(opts: {
  published?: Record<string, string>;
  now?: Record<string, string | null>;
  /**
   * Left UNSET by default on purpose, so every existing case runs against an adapter that was
   * given no way to name a version. That is the shape a caller has today, and it is what makes
   * the refusal below a real assertion rather than one arranged to pass.
   */
  versionNameForNew?: () => string | null;
} = {}) {
  const { am, calls } = stubManager();
  const puts: Array<{ url: string; body: any }> = [];
  const o = makeHyphaSaveOps({
    artifactManager: am,
    artifactId: 'ws/model',
    putBytes: async (url, body) => { puts.push({ url, body }); },
    readPublished: async (p) => (opts.now && p in opts.now ? opts.now[p] : (opts.published?.[p] ?? null)),
    openPublished: async (p) => {
      const text = opts.published?.[p];
      return text === undefined ? null : (text as unknown as Blob);
    },
    publishedBefore: opts.published ?? {},
    ...(opts.versionNameForNew ? { versionNameForNew: opts.versionNameForNew } : {}),
  });
  return { o, calls, puts };
}

describe('the stage argument, which is the whole difference between the two save kinds', () => {
  // A new version keeps ONLY re-uploaded files, a publish in place changes the version that is there.
  // Getting the pair wrong does not throw.
  it('an in-place save stages WITHOUT version: new', async () => {
    const { o, calls } = ops();
    await o.stage(false);
    expect(calls).toHaveLength(1);
    expect(calls[0].fn).toBe('edit');
    expect(calls[0].args.stage).toBe(true);
    expect(calls[0].args).not.toHaveProperty('version');
  });

  it('a new-version save stages WITH version: new', async () => {
    const { o, calls } = ops();
    await o.stage(true);
    expect(calls[0].args.stage).toBe(true);
    expect(calls[0].args.version).toBe('new');
  });
});

describe('uploads', () => {
  it('text goes through put_file then the signed URL', async () => {
    const { o, calls, puts } = ops();
    await o.uploadText('doc.md', '# hello');
    expect(calls.map(c => c.fn)).toEqual(['put_file']);
    expect(calls[0].args.file_path).toBe('doc.md');
    expect(puts).toEqual([{ url: 'https://signed/doc.md', body: '# hello' }]);
  });

  // THE MEMORY PROPERTY. The File must be handed to the request as-is. Reading it first would put
  // a multi-GB weight in memory.
  it('a held file is passed through as the body, never read first', async () => {
    const { o, puts } = ops();
    const fake: any = {
      name: 'weights.pt',
      size: 4e9,
      arrayBuffer: () => { throw new Error('must not read the file'); },
      text: () => { throw new Error('must not read the file'); },
    };
    await o.uploadFile('weights.pt', fake);
    expect(puts).toHaveLength(1);
    // The same object reached the request, so nothing copied or decoded it.
    expect(puts[0].body).toBe(fake);
  });
});

describe('carrying a file into a new version', () => {
  it('re-uploads the published bytes, because a new stage keeps only what it is given', async () => {
    const { o, calls, puts } = ops({ published: { 'doc.md': 'published text' } });
    await o.carry('doc.md');
    expect(calls.map(c => c.fn)).toEqual(['put_file']);
    expect(puts[0].body).toBe('published text');
  });

  // Doing nothing would LOOK like success and silently drop the file from the new version, which
  // is a failure that was measured.
  it('THROWS when the published bytes cannot be read, rather than silently dropping the file', async () => {
    const { o } = ops({ published: {} });
    await expect(o.carry('missing.md')).rejects.toThrow(/cannot carry missing\.md/i);
  });
});

describe('remove, commit and discard pass the artifact id', () => {
  it('each calls its own method once', async () => {
    const { o, calls } = ops();
    await o.remove('old.txt');
    await o.commit(false);
    await o.discard();
    expect(calls.map(c => c.fn)).toEqual(['remove_file', 'commit', 'discard']);
    expect(calls.every(c => c.args.artifact_id === 'ws/model')).toBe(true);
    expect(calls[0].args.file_path).toBe('old.txt');
  });
});

describe('committing a new version has to name it', () => {
  // The name of a published version is an identifier people cite, and the service names one by
  // POSITION (v1, v2) when the commit does not say otherwise. The edit page names it after the
  // version the descriptor declares. This adapter is on a second path to the same commit, so the
  // two must not disagree, and the failure mode if they do is silent: a correct-looking save that
  // publishes 0.2.0 under the name v1.
  it('an in-place commit sends NO version, because it updates the version already published', async () => {
    const { o, calls } = ops();
    await o.commit(false);
    expect(calls).toHaveLength(1);
    expect(calls[0].fn).toBe('commit');
    // Asserting the ABSENCE. Sending a name here would rename a published version.
    expect('version' in calls[0].args).toBe(false);
  });

  it('a new-version commit sends the name it was given', async () => {
    const { o, calls } = ops({ versionNameForNew: () => '0.2.0' });
    await o.commit(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].args.version).toBe('0.2.0');
  });

  it('REFUSES a new version when no name was decided, rather than letting the service pick', async () => {
    // No versionNameForNew, which is the shape of every caller today.
    const { o, calls } = ops();
    await expect(o.commit(true)).rejects.toThrow(/cannot be published without deciding its name/i);
    // And it refused BEFORE calling the service: a commit that threw after committing would have
    // published the badly named version anyway.
    expect(calls).toHaveLength(0);
  });

  it('passes no version when the decision says the service should name it', async () => {
    // A caller is allowed to decide positional naming deliberately. The refusal above is for
    // having made no decision at all, which is a different thing from having decided this.
    const { o, calls } = ops({ versionNameForNew: () => null });
    await o.commit(true);
    expect(calls).toHaveLength(1);
    expect('version' in calls[0].args).toBe(false);
  });
});

describe('verifying the published files after a failed save', () => {
  it('confirms a path whose bytes are back to what was published', async () => {
    const { o } = ops({ published: { 'a.md': 'A', 'b.md': 'B' }, now: { 'a.md': 'A', 'b.md': 'B' } });
    expect(await o.verifyPublished(['a.md', 'b.md'])).toEqual({ restored: ['a.md', 'b.md'], unchecked: [] });
  });

  // THE CASE THAT MATTERS. A file that exists but holds the half-saved bytes must NOT be
  // confirmed: presence is not the question, the bytes are.
  it('does NOT confirm a path whose bytes differ, even though the file exists', async () => {
    const { o } = ops({ published: { 'a.md': 'A', 'b.md': 'B' }, now: { 'a.md': 'A', 'b.md': 'CHANGED' } });
    expect(await o.verifyPublished(['a.md', 'b.md'])).toEqual({ restored: ['a.md'], unchecked: [] });
  });

  it('does not confirm a path that has gone missing', async () => {
    const { o } = ops({ published: { 'a.md': 'A' }, now: { 'a.md': null } });
    expect(await o.verifyPublished(['a.md'])).toEqual({ restored: [], unchecked: [] });
  });

  it('takes an added file that is gone again for restored, and one that stayed for changed', async () => {
    const { o } = ops({ published: { 'new.png': null, 'left.png': null } as any, now: { 'new.png': null, 'left.png': 'x' } });
    expect(await o.verifyPublished(['new.png', 'left.png'])).toEqual({ restored: ['new.png'], unchecked: [] });
  });

  // Not knowing what was there is not the same as it being unchanged.
  it('CONTROL a path with no recorded "before" is said to be unchecked, not assumed fine', async () => {
    const { o } = ops({ published: {}, now: { 'c.md': 'anything' } });
    expect(await o.verifyPublished(['c.md'])).toEqual({ restored: [], unchecked: ['c.md'] });
  });
});

it('removes a file from a prepared version only when that version has it', async () => {
  const remove_file = jest.fn();
  const o = makeHyphaSaveOps({
    artifactManager: { remove_file } as any,
    artifactId: 'a',
    putBytes: async () => {},
    readPublished: async () => null,
    openPublished: async () => null,
    publishedBefore: {},
    isStaged: async (path) => path === 'there.txt',
  });
  await o.remove('only-published.onnx');
  expect(remove_file).not.toHaveBeenCalled();
  await o.remove('there.txt');
  expect(remove_file).toHaveBeenCalledTimes(1);
});

it('publishes nothing when the check before the commit fails', async () => {
  const commit = jest.fn();
  const o = makeHyphaSaveOps({
    artifactManager: { commit } as any,
    artifactId: 'a',
    putBytes: async () => {},
    readPublished: async () => null,
    openPublished: async () => null,
    publishedBefore: {},
    beforeCommit: async () => { throw new Error('did not arrive whole'); },
  });
  await expect(o.commit(false)).rejects.toThrow('did not arrive whole');
  expect(commit).not.toHaveBeenCalled();
});
