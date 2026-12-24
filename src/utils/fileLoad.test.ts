import { describeLoadFailure, FileLoadError, requireFile, sizeFromFirstBytes } from './fileLoad';

describe('requireFile', () => {
  it('never lets an error page through as the file', () => {
    expect(() => requireFile({ ok: false, status: 404 } as Response)).toThrow(FileLoadError);
    const good = { ok: true, status: 206 } as Response;
    expect(requireFile(good)).toBe(good);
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
