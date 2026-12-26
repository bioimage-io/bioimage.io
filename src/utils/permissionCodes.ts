/** The codes that Hypha knows, see `_VALID_PERMISSION_CODES` in its `artifact.py`. */
const CODES = ['n', 'l', 'l+', 'lv', 'lv+', 'lf', 'lf+', 'r', 'r+', 'rw', 'rd+', 'rw+', '*'];

/**
 * What is wrong with the permissions of a record, or null. Hypha checks them when something is published, and not
 * when a draft is saved. A wrong one would stop the publish of that draft half way.
 */
export function wrongPermission(permissions: unknown): string | null {
  if (permissions === undefined || permissions === null) return null;
  if (typeof permissions !== 'object' || Array.isArray(permissions)) return 'The permissions must be a list of names, each with a code.';
  for (const [who, code] of Object.entries(permissions as Record<string, unknown>)) {
    // A list of operations is allowed as well.
    if (Array.isArray(code) || (typeof code === 'string' && CODES.includes(code))) continue;
    return `Invalid permission code '${code}' for '${who}'. Valid codes: ${CODES.join(', ')}.`;
  }
  return null;
}
