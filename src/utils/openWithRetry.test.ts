import { openWithRetry } from './openWithRetry';

const never = () => new Promise<string>(() => {});
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

/** Runs it with tries that end as given, and lets the test ask for another one. */
const start = (tries: Array<() => Promise<string>>, isCurrent = () => true) => {
  const asks: Array<() => void> = [];
  const log: string[] = [];
  let next = 0;
  const result = openWithRetry({
    open: () => { log.push('open'); return tries[next++](); },
    askedAgain: () => new Promise<void>((resolve) => asks.push(resolve)),
    isCurrent,
    onFailure: (error) => log.push(`failed: ${(error as Error).message}`),
    onAgain: () => log.push('again'),
  });
  return { result, log, askAgain: () => asks[asks.length - 1]() };
};

it('opens once when it answers', async () => {
  const { result, log } = start([async () => 'viewer']);
  expect(await result).toBe('viewer');
  expect(log).toEqual(['open']);
});

it('opens again when asked, while the first try never answers', async () => {
  const { result, log, askAgain } = start([never, async () => 'viewer']);
  await settled();
  expect(log).toEqual(['open']);
  askAgain();
  expect(await result).toBe('viewer');
  // The rest of the first try is cleared before the second one starts.
  expect(log).toEqual(['open', 'again', 'open']);
});

it('waits for somebody after a try that failed, and can be asked more than once', async () => {
  const { result, log, askAgain } = start([
    async () => { throw new Error('timed out'); }, never, async () => 'viewer',
  ]);
  await settled();
  expect(log).toEqual(['open', 'failed: timed out']);
  askAgain();
  await settled();
  expect(log).toEqual(['open', 'failed: timed out', 'again', 'open']);
  askAgain();
  expect(await result).toBe('viewer');
});

it('keeps quiet about a failure once something else has taken its place', async () => {
  let current = true;
  let fail: (error: Error) => void = () => {};
  const { log } = start([() => new Promise<string>((_resolve, reject) => { fail = reject; })], () => current);
  current = false;
  fail(new Error('timed out'));
  await settled();
  expect(log).toEqual(['open']);
});
