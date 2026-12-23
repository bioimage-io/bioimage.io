/**
 * Why a name for a new split cannot be used, or null when it can.
 *
 * The same rule as the annotation service, which refuses anything else.
 */
export function splitNameProblem(name: string): string | null {
  if (!name.trim()) return 'Enter a name for the split.';
  return /^[a-z0-9._-]+$/.test(name.trim())
    ? null
    : 'Use only lower-case letters (a to z), numbers, dots, dashes and underscores.';
}
