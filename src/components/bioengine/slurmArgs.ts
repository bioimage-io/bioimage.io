/**
 * Pieces of the SLURM start command the worker setup wizard generates.
 */

/**
 * Emit a flag whose value may itself start with a dash, e.g.
 * `--further-slurm-args="--partition=gpu"`.
 *
 * The value MUST be attached with `=`, not separated by a space. The worker
 * parses its command line with argparse, which accepts a value beginning with
 * `-` only when that value ALSO contains a space. The shell removes the quotes
 * before argparse sees the token, so `--further-slurm-args "--partition=gpu"`
 * arrives as two flags and the worker exits 2 with "expected one argument".
 * The attached form parses for one directive, for ten, and for the empty string.
 *
 * Quotes and backslashes in the value are escaped, so `--comment="a b"` reaches
 * the worker as typed. `$` is left alone: a path such as `$HOME/logs` should
 * still expand.
 */
export const attachedFlag = (flag: string, value: string): string =>
  `${flag}="${value.replace(/[\\"]/g, '\\$&')}"`;

/** The account names typed into the field, split on commas, spaces and newlines. */
export const parseSlurmAccounts = (raw: string): string[] =>
  Array.from(new Set(raw.split(/[\s,]+/).filter(Boolean)));

/** Names SLURM accounts use. Anything else would need shell quoting. */
export const isSlurmAccountName = (name: string): boolean => /^[A-Za-z0-9_][A-Za-z0-9_.@:+-]*$/.test(name);

/**
 * Whether `--further-slurm-args` already picks an account. Same rule as the
 * worker, which refuses to start when it gets that together with
 * `--slurm-accounts`.
 */
export const furtherArgsSetAccount = (furtherArgs: string): boolean =>
  (furtherArgs.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) || [])
    .map(token => token.replace(/["']/g, ''))
    .some(token => token.startsWith('--account') || token.startsWith('-A'));

export type SlurmAccountsProblem = 'set-twice' | 'invalid-name' | null;

/** Why the accounts field is left out of the command, or null when it is fine. */
export const slurmAccountsProblem = (raw: string, furtherArgs: string): SlurmAccountsProblem => {
  const accounts = parseSlurmAccounts(raw);
  if (accounts.length === 0) return null;
  if (!accounts.every(isSlurmAccountName)) return 'invalid-name';
  return furtherArgsSetAccount(furtherArgs) ? 'set-twice' : null;
};

export interface SlurmSiteOptions {
  accounts: string;
  furtherArgs: string;
  minGpuPowerWatts: number | '';
}

/** `--slurm-accounts` and `--gpu-min-power-watts`, each only when set and valid. */
export const slurmSiteArgs = ({ accounts, furtherArgs, minGpuPowerWatts }: SlurmSiteOptions): string[] => {
  const args: string[] = [];
  const names = parseSlurmAccounts(accounts);
  if (names.length > 0 && slurmAccountsProblem(accounts, furtherArgs) === null) {
    args.push(`--slurm-accounts ${names.join(',')}`);
  }
  if (minGpuPowerWatts !== '' && minGpuPowerWatts > 0) {
    args.push(`--gpu-min-power-watts ${minGpuPowerWatts}`);
  }
  return args;
};
