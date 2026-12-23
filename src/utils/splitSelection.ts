/**
 * Which split is open once the list of saved splits arrives.
 *
 * The list takes seconds to load, and the page can be used before then. A
 * selection that still exists is kept. With none, the first saved split is
 * opened, UNLESS the user has already started assigning images to a new one:
 * opening another split then would silently lay their choices over it, and
 * saving would add images to a split they never picked, possibly one a model
 * was already trained on.
 */
export type SplitValue = 'train' | 'test' | 'unused';

export function hasUnsavedChoices(assignment: Record<string, SplitValue>): boolean {
  return Object.values(assignment).some((v) => v !== 'unused');
}

export function splitAfterListing(
  current: string | null,
  found: readonly { name: string }[],
  assignment: Record<string, SplitValue>,
): string | null {
  if (current !== null && found.some((s) => s.name === current)) return current;
  if (hasUnsavedChoices(assignment)) return null;
  return found[0]?.name ?? null;
}
