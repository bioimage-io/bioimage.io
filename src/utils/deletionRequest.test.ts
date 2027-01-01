import { declineDeletion, requestDeletion } from './deletionRequest';

const user = { id: 'reviewer-1', email: 'reviewer@example.org' };
const model = { id: 'bioimage-io/fish' };
const MISSING = "An error occurred (404) when calling the HeadObject operation: Not Found. FileNotFoundError: File 'comments.json' does not exist in the artifact.";
const EARLIER = [{ id: 'a', content: 'an earlier comment' }];

/** `reads` is what the server answers when the thread is asked for. */
function setup(reads: 'thread' | 'missing' | 'no address' | 'refused' | 'broken') {
  const written: any[] = [];
  const manifests: any[] = [];
  const manager = {
    read: async () => ({ manifest: { name: 'Fish', request_deletion: { reason: 'old' } } }),
    edit: async (args: any) => { manifests.push(args.manifest); },
    get_file: async () => {
      if (reads === 'missing') throw new Error(MISSING);
      if (reads === 'no address') throw new Error('An error occurred (503) when calling the HeadObject operation: Slow Down. File does not exist in the artifact.');
      return 'get';
    },
    put_file: async () => 'put',
  };
  global.fetch = jest.fn(async (url: string, init?: any) => {
    if (url === 'put') { written.push(JSON.parse(init.body).comments); return { ok: true, status: 200 }; }
    if (reads === 'refused') return { ok: false, status: 503, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => (reads === 'broken' ? {} : { comments: [...EARLIER] }) };
  }) as any;
  return { manager, written, manifests };
}

const original = global.fetch;
beforeEach(() => { jest.spyOn(console, 'error').mockImplementation(() => undefined); });
afterEach(() => { global.fetch = original; jest.restoreAllMocks(); });

describe.each([
  ['a request for a deletion', requestDeletion],
  ['declining one', declineDeletion],
])('%s', (_name, act) => {
  it('adds the reason to the comments that are there', async () => {
    const { manager, written } = setup('thread');
    await act(manager, model, 'not needed', user);
    expect(written).toHaveLength(1);
    expect(written[0]).toHaveLength(2);
    expect(written[0][0]).toEqual(EARLIER[0]);
    expect(written[0][1].content).toContain('not needed');
  });

  it('starts the comments where there are none', async () => {
    const { manager, written } = setup('missing');
    await act(manager, model, 'not needed', user);
    expect(written[0]).toHaveLength(1);
  });

  it.each(['no address', 'refused', 'broken'] as const)('writes no comments when the old ones could not be read (%s)', async reads => {
    const { manager, written } = setup(reads);
    await act(manager, model, 'not needed', user).catch(() => undefined);
    expect(written).toEqual([]);
  });
});

it('keeps the reason of a request in the record when the comment cannot be saved', async () => {
  const { manager, manifests } = setup('refused');
  await requestDeletion(manager, model, 'not needed', user);
  expect(manifests[0].request_deletion.reason).toBe('not needed');
});

it('tells when the reason for declining was not saved', async () => {
  const { manager } = setup('refused');
  await expect(declineDeletion(manager, model, 'not needed', user)).rejects.toThrow('could not be read');
});
