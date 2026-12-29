import { compareFiles } from './compareFiles';
import type { ReviewFile } from './publishReview';

const row = (path: string, more: Partial<ReviewFile> = {}): ReviewFile => ({
  path, status: 'changed', isText: true, sizeBefore: 10, sizeAfter: 12, after: 'one\n2\n', ...more,
});

it('compares one text after the other, says how far it is, and leaves out what has no lines to compare', async () => {
  let open = 0;
  const loadBefore = jest.fn(async () => {
    open += 1;
    expect(open).toBe(1);
    await new Promise((done) => { setTimeout(done, 5); });
    open -= 1;
    return 'one\ntwo\n';
  });
  const progress = jest.fn();
  const compared = await compareFiles([
    row('a.txt'), row('b.txt'), row('new.txt', { status: 'added' }), row('gone.txt', { status: 'removed', after: null }),
    row('w.onnx', { isText: false }), row('big.txt', { sizeAfter: 900_000 }), row('keep.txt', { status: 'unchanged' }),
  ], loadBefore, progress);
  expect(loadBefore.mock.calls).toEqual([['a.txt'], ['b.txt'], ['gone.txt']]);
  expect(progress.mock.calls).toEqual([[1, 4], [2, 4], [3, 4], [4, 4]]);
  expect(Object.keys(compared)).toEqual(['a.txt', 'b.txt', 'new.txt', 'gone.txt']);
  expect(compared['a.txt']).toMatchObject({ added: 1, removed: 1 });
  expect(compared['new.txt']).toMatchObject({ added: 2, removed: 0 });
  expect(compared['gone.txt']).toMatchObject({ added: 0, removed: 2 });
});

it('does not keep anybody waiting for a server that does not answer', async () => {
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  const start = Date.now();
  const now = jest.spyOn(Date, 'now');
  now.mockReturnValue(start);
  const loadBefore = jest.fn(async () => { now.mockReturnValue(start + 31_000); throw new Error('no answer'); });
  const compared = await compareFiles([row('a.txt'), row('b.txt'), row('new.txt', { status: 'added' })], loadBefore, () => {});
  expect(loadBefore).toHaveBeenCalledTimes(1);
  expect(compared['b.txt']).toEqual({ failed: true });
  expect(compared['new.txt']).toMatchObject({ added: 2 });
  now.mockRestore();
});

it('waits no longer than half a minute in all, also in the middle of a file', async () => {
  jest.useFakeTimers();
  const loadBefore = jest.fn(() => new Promise<string>((resolve) => { setTimeout(() => resolve('one\n'), 20_000); }));
  let compared: Record<string, unknown> | undefined;
  void compareFiles([row('a.txt'), row('b.txt'), row('c.txt')], loadBefore, () => {}).then((all) => { compared = all; });
  for (let second = 0; second < 29; second += 1) { jest.advanceTimersByTime(1000); for (let i = 0; i < 10; i += 1) await Promise.resolve(); }
  expect(compared).toBeUndefined();
  for (let second = 0; second < 2; second += 1) { jest.advanceTimersByTime(1000); for (let i = 0; i < 20; i += 1) await Promise.resolve(); }
  jest.useRealTimers();
  expect(loadBefore).toHaveBeenCalledTimes(2);
  expect(compared).toMatchObject({ 'a.txt': { added: 1 }, 'b.txt': { failed: true }, 'c.txt': { failed: true } });
});
