import { isFinalAnswer, keepTrying, PATIENCE } from './serverPatience';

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
