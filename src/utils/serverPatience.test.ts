import {
  answerWithin, gotNoAnswer, isFinalAnswer, keepTrying, NoAnswerError, PATIENCE, patienceOfASave, SAVE_PATIENCE,
} from './serverPatience';

const sleep = async () => {};

describe('keepTrying', () => {
  it('asks again after a lost connection and returns the answer', async () => {
    const call = jest.fn().mockRejectedValueOnce(new Error('Connection is closed')).mockResolvedValue('yes');
    const waits: number[] = [];
    await expect(keepTrying(call, { sleep, onWait: (_e, n) => waits.push(n) })).resolves.toBe('yes');
    expect(waits).toEqual([1]);
  });
  it('does not ask again when the server has said no', async () => {
    const call = jest.fn().mockRejectedValue(new Error("Traceback\nPermissionError: User does not have permission 'put_file'"));
    await expect(keepTrying(call, { sleep })).rejects.toThrow(/PermissionError/);
    expect(call).toHaveBeenCalledTimes(1);
  });
  it('gives up in the end', async () => {
    const call = jest.fn().mockRejectedValue(new Error('Method call time out'));
    await expect(keepTrying(call, { sleep })).rejects.toThrow();
    expect(call).toHaveBeenCalledTimes(PATIENCE.maxAttempts);
  });
});

it('tells a refusal from trouble that may pass', () => {
  expect(isFinalAnswer(new Error('ValueError: Upload session expired or not found'))).toBe(true);
  ['Connection is closed', 'Method call time out: edit', 'Traceback\nbotocore.exceptions.EndpointConnectionError: x', 'Failed to fetch'].forEach(
    (m) => expect(isFinalAnswer(new Error(m))).toBe(false),
  );
});

describe('a step of a save', () => {
  const never = () => new Promise<string>(() => {});

  it('is made again when its call is lost', async () => {
    const call = jest.fn().mockImplementationOnce(never).mockResolvedValue('saved');
    await expect(patienceOfASave(0, { sleep })(call, 5)).resolves.toBe('saved');
    expect(call).toHaveBeenCalledTimes(2);
  });
  it('ends when no call is answered, and says that this was the reason', async () => {
    const call = jest.fn().mockImplementation(never);
    const error = await patienceOfASave(0, { sleep })(call, 5).catch((e) => e);
    expect(call).toHaveBeenCalledTimes(SAVE_PATIENCE.maxAttempts);
    expect(gotNoAnswer(error)).toBe(true);
  });
  it('is not made again after a refusal', async () => {
    const call = jest.fn().mockRejectedValue(new Error("PermissionError: User does not have permission 'edit'"));
    const error = await patienceOfASave(0, { sleep })(call, 1000).catch((e) => e);
    expect(call).toHaveBeenCalledTimes(1);
    expect(gotNoAnswer(error)).toBe(false);
  });
  it('tells the call when nobody waits any more, and only then', async () => {
    let signal: AbortSignal | undefined;
    await expect(answerWithin(5, (s) => { signal = s; return never(); })).rejects.toBeInstanceOf(NoAnswerError);
    expect(signal!.aborted).toBe(true);
    await answerWithin(5, async (s) => { signal = s; });
    expect(signal!.aborted).toBe(false);
  });
  it('has one limit for all its calls, and more time for a long text', async () => {
    let time = 0;
    const slow = () => { time += 20000; return Promise.reject(new Error('Connection is closed')); };
    const ask = patienceOfASave(0, { sleep, now: () => time });
    await expect(ask(slow)).rejects.toThrow('Connection is closed');
    expect(time).toBe(60000);
    await expect(ask(slow)).rejects.toThrow('Connection is closed');
    expect(time).toBe(80000);

    time = 0;
    await expect(patienceOfASave(100000, { sleep, now: () => time })(slow)).rejects.toThrow();
    expect(time).toBe(60000);
  });
  it('still makes a first try late in a save, so a slow save is not cut off', async () => {
    let time = 0;
    const ask = patienceOfASave(0, { sleep, now: () => time });
    time = 500000;
    await expect(ask(async () => 'saved')).resolves.toBe('saved');
  });
});
