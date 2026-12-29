/**
 * Version numbers of models. The collection does not use one scheme: it carries `0.1.0`, `1`, `1.2` and
 * `1.0.0`. Only a run of numbers with dots can be reasoned about. For anything else, `v1` or `1.0-beta`, there
 * is no next one, and none is made up.
 */

/** A version we can reason about: only digits and dots, at least one digit, no empty parts. */
export function isBumpable(version: string | null | undefined): boolean {
  const text = String(version ?? '').trim();
  if (!text) return false;
  return /^[0-9]+(\.[0-9]+)*$/.test(text);
}

/**
 * The next major version of a model, after every version it has: 1.4.2 gives 2.0.0 and 0.1.0 gives 1.0.0.
 * Null when `current` is not a plain dotted number, because then nobody can say what comes next.
 */
export function nextMajorVersion(
  current: string | null | undefined,
  published: Array<string | null | undefined> = [],
): string | null {
  if (!isBumpable(current)) return null;
  const majors = [current, ...published].filter(isBumpable).map((version) => Number(String(version).trim().split('.')[0]));
  return `${Math.max(...majors) + 1}.0.0`;
}

/**
 * Replace the `version` field in a descriptor's TEXT, leaving everything else byte for byte.
 *
 * Deliberately a text edit and not a parse-and-dump. Re-serialising the descriptor would reorder
 * keys, drop comments and rewrite quoting across a file the user wrote, which is a large and
 * invisible change to make while they were only publishing. This touches one line.
 *
 * Matches a top-level `version:` only, meaning no leading whitespace, so a `version:` nested
 * under `weights:` or inside an author entry is left alone. Returns null when there is no
 * top-level version line to replace, or when there is more than one, because both cases mean the
 * caller's assumption about the file is wrong and it should not write a guess back.
 */
export function withVersion(descriptorText: string, version: string): string | null {
  const lines = descriptorText.split('\n');
  const hits: number[] = [];
  lines.forEach((line, index) => {
    if (/^version\s*:/.test(line)) hits.push(index);
  });
  if (hits.length !== 1) return null;
  const original = lines[hits[0]];
  // Keep any trailing comment the user had on that line.
  const comment = original.match(/\s+#.*$/);
  lines[hits[0]] = `version: ${version}${comment ? comment[0] : ''}`;
  return lines.join('\n');
}
