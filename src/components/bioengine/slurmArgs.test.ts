import { attachedFlag } from './slurmArgs';

test('pass-through values are attached with =, also when empty', () => {
  expect(attachedFlag('--further-slurm-args', '--partition=gpu')).toBe('--further-slurm-args="--partition=gpu"');
  expect(attachedFlag('--gpu-slurm-flag', '')).toBe('--gpu-slurm-flag=""');
});

test('quotes and backslashes in a pass-through value are escaped, $ is not', () => {
  expect(attachedFlag('--further-slurm-args', '--comment="a b" --partition=gpu')).toBe(
    '--further-slurm-args="--comment=\\"a b\\" --partition=gpu"',
  );
  expect(attachedFlag('--f', 'a\\b')).toBe('--f="a\\\\b"');
  expect(attachedFlag('--f', '--output=$HOME/x')).toBe('--f="--output=$HOME/x"');
});
