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
