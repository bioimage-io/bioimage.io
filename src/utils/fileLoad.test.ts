import { describeLoadFailure, FileLoadError, loadFirstOf, requireFile, sizeFromFirstBytes } from './fileLoad';

describe('requireFile', () => {
  it('never lets an error page through as the file', () => {
    expect(() => requireFile({ ok: false, status: 404 } as Response)).toThrow(FileLoadError);
    const good = { ok: true, status: 206 } as Response;
    expect(requireFile(good)).toBe(good);
  });
});

describe('loadFirstOf', () => {
  const real = global.fetch;
  afterEach(() => { global.fetch = real; });
  const answers = (...given: (number | Error)[]) => {
    const asked: string[] = [];
    global.fetch = jest.fn(async (url: any) => {
      asked.push(url);
      const next = given[asked.length - 1];
      if (next instanceof Error) throw next;
      return { ok: next === 200, status: next, text: async () => `text of ${url}` } as Response;
    }) as any;
    return asked;
  };

  it('goes on to the second name when the first is not there', async () => {
    answers(404, 200);
    await expect(loadFirstOf(['new', 'old'])).resolves.toBe('text of old');
  });

  it('shows no old file in place of one that could not be delivered', async () => {
    const asked = answers(503, 200);
    await expect(loadFirstOf(['new', 'old'])).rejects.toMatchObject({ status: 503 });
    expect(asked).toEqual(['new']);
  });

  it('says that nothing is there when no name is', async () => {
    answers(404, 404);
    await expect(loadFirstOf(['new', 'old'])).rejects.toMatchObject({ status: 404 });
  });

  it('passes a lost connection on', async () => {
    answers(new TypeError('Failed to fetch'));
    await expect(loadFirstOf(['new', 'old'])).rejects.toThrow('Failed to fetch');
  });
});

describe('describeLoadFailure', () => {
  it.each([
    [new FileLoadError(404), true, /not in this version/],
    [new Error('Traceback\nFileNotFoundError: x'), true, /not in this version/],
    [new FileLoadError(403), true, /do not have access/],
    [new FileLoadError(503), true, /error 503/],
    [new TypeError('Failed to fetch'), true, /connection to the storage failed/],
    [new TypeError('Failed to fetch'), false, /offline/],
  ])('%s, online %s', (error, online, expected) => {
    expect(describeLoadFailure(error, online)).toMatch(expected);
  });

  it('does not tell a visitor of something published that a file may still come', () => {
    expect(describeLoadFailure(new FileLoadError(404), true, true)).toBe('The file is missing.');
    expect(describeLoadFailure(new FileLoadError(503), true, true)).toMatch(/error 503/);
  });

  it('shows no address and no traceback', () => {
    const shown = describeLoadFailure(new Error('RemoteError: Traceback https://s.example/x?X-Amz-Signature=abc'), true);
    expect(shown).not.toMatch(/https|Traceback|Signature/);
  });
});

describe('sizeFromFirstBytes', () => {
  const answer = (status: number, headers: Record<string, string>) =>
    ({ ok: status < 400, status, headers: { get: (name: string) => headers[name] ?? null } } as unknown as Response);

  it('reads the size of the file, not of the piece that was sent', () => {
    expect(sizeFromFirstBytes(answer(206, { 'content-range': 'bytes 0-1/12345', 'content-length': '2' }))).toBe(12345);
    expect(sizeFromFirstBytes(answer(200, { 'content-length': '77' }))).toBe(77);
  });

  it('gives an empty file no size, although the refusal has a length', () => {
    expect(sizeFromFirstBytes(answer(416, { 'content-length': '559' }))).toBe(0);
  });

  it('does not take the length of an error page for a size', () => {
    expect(() => sizeFromFirstBytes(answer(403, { 'content-length': '559' }))).toThrow(FileLoadError);
  });
});
