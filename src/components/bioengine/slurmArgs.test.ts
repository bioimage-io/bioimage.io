import { attachedFlag, furtherArgsSetAccount, parseSlurmAccounts, slurmAccountsProblem, slurmSiteArgs } from './slurmArgs';

const site = (accounts: string, furtherArgs = '', minGpuPowerWatts: number | '' = '') =>
  slurmSiteArgs({ accounts, furtherArgs, minGpuPowerWatts });

test('nothing is emitted while both fields are empty', () => {
  expect(site('')).toEqual([]);
  expect(site('  , ')).toEqual([]);
});

test('accounts keep their order, however they are separated', () => {
  expect(parseSlurmAccounts(' proj-b,proj-a  proj-c,,proj-b')).toEqual(['proj-b', 'proj-a', 'proj-c']);
  expect(site('naiss2026-1-2, naiss2026-3-4')).toEqual(['--slurm-accounts naiss2026-1-2,naiss2026-3-4']);
});

test.each(['--account=x', '--account x --partition=gpu', '-A x', '-Ax', '--partition=gpu "--account=x"'])(
  'accounts are left out when Further SLURM Args already has one: %s',
  (further) => {
    expect(furtherArgsSetAccount(further)).toBe(true);
    expect(slurmAccountsProblem('proj-a', further)).toBe('set-twice');
    expect(site('proj-a', further)).toEqual([]);
  },
);

test.each(['', '--partition=gpu', '-C thin --qos=high', '--comment=my--account', '--constraint=x-A'])(
  'other sbatch directives do not count as an account: %s',
  (further) => {
    expect(furtherArgsSetAccount(further)).toBe(false);
    expect(site('proj-a', further)).toEqual(['--slurm-accounts proj-a']);
  },
);

test.each(['proj;rm', '$(id)', '<your-project>', '--x'])('a name that needs quoting is refused, not emitted: %s', (name) => {
  expect(slurmAccountsProblem(name, '')).toBe('invalid-name');
  expect(site(name)).toEqual([]);
});

test('the power floor is emitted only when positive, since the worker refuses 0', () => {
  expect(site('', '', 100)).toEqual(['--gpu-min-power-watts 100']);
  expect(site('', '', 0)).toEqual([]);
  expect(site('', '', '')).toEqual([]);
});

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
