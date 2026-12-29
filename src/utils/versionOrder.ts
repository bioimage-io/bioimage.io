/**
 * Which of two model versions is the later one.
 *
 * The published models write the version in many ways: '0.1.0', 1, 1.2, '1', or not at all. So a number
 * and its text are the same version, and `1.0` and `1.0.0` are too. What is not made of numbers and dots
 * cannot be ordered, and then the answer is null: the person publishing is asked, nothing is assumed.
 */
export type VersionLike = string | number | null | undefined;

function parts(value: VersionLike): number[] | null {
  const text = String(value ?? '').trim();
  return /^\d+(\.\d+)*$/.test(text) ? text.split('.').map(Number) : null;
}

/** Negative when `a` is older, 0 when they are the same, positive when `a` is newer, null when unknown. */
export function compareVersions(a: VersionLike, b: VersionLike): number | null {
  const pa = parts(a);
  const pb = parts(b);
  if (!pa || !pb) return null;
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const difference = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

/** The latest of these, or null when none of them can be ordered. */
export function latestVersion(versions: ReadonlyArray<VersionLike>): string | null {
  return versions.reduce<string | null>((latest, version) => {
    if (!parts(version)) return latest;
    return latest === null || (compareVersions(version, latest) as number) > 0 ? String(version).trim() : latest;
  }, null);
}
