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
  /** The user has typed a name for the new split, which also starts it. */
  named = false,
): string | null {
  if (current !== null && found.some((s) => s.name === current)) return current;
  if (named || hasUnsavedChoices(assignment)) return null;
  return found[0]?.name ?? null;
}

/**
 * Whether the page knows what the selected split holds, so images may be
 * assigned to it. A saved split is selected by name first and its contents
 * arrive seconds later, or not at all if the read fails. Until they are those
 * of the split selected NOW, every image looks unused, and assigning one could
 * add an image held out for scoring to a split a model was trained on.
 *
 * The label counts as well as the name: splits of different labels often share
 * one ("default"), so after a change of label the name alone would accept the
 * other label's split.
 */
export function splitContentsKnown(
  selected: string | null,
  label: string,
  loaded: { name: string; label: string } | null,
): boolean {
  return selected === null || (loaded?.name === selected && loaded.label === label);
}

/**
 * What to say in place of the counts while the selected split's contents are
 * not known, or null when they are. "0 train, 6 unused" at that moment is a
 * statement about a split nobody has read yet.
 */
export function splitPendingText(known: boolean, loading: boolean): string | null {
  if (known) return null;
  return loading ? 'Loading split...' : 'Split not loaded';
}
