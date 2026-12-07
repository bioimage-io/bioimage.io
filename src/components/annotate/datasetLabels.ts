import { Label } from '../../store/annotationStore';
import { DatasetLabelRef } from '../colab/datasetApi';

/**
 * The dataset's real labels, for the annotation page.
 *
 * Before this existed, the page's label state was three hardcoded demo values
 * (`Cell`, `Nucleus`, `Background`) that nothing ever replaced: the store's
 * `labels` had no setter, and `setActiveLabel` was reachable only from a panel
 * that nothing mounted. So every drawn and every imported feature was stamped
 * with `label: "cell"` and the colour `#0084ff`, in every dataset, whatever the
 * dataset's label actually was, and an annotator never saw their own label's
 * colour.
 *
 * The real label was already on the page the whole time, as the `?label=` query
 * parameter. It just never reached the store.
 */

/**
 * Colours assigned to labels until the dataset record carries one.
 *
 * The schema's label set gives each label an explicit colour, and that is where
 * this belongs. Until the field exists, a colour has to be DERIVED, and it has
 * to be derived from the name rather than from the position in the list: two
 * annotators opening the same dataset must see the same colour for the same
 * label, and a list order that depends on a directory listing is not something
 * to bet that on.
 *
 * Deliberately not a random or generated palette. These are picked to stay
 * distinguishable against both a bright-field and a dark electron-microscopy
 * image, which is what this tool is pointed at.
 */
export const LABEL_PALETTE = [
  '#2563eb', // blue
  '#e11d48', // rose
  '#16a34a', // green
  '#d97706', // amber
  '#9333ea', // violet
  '#0891b2', // cyan
  '#dc2626', // red
  '#4d7c0f', // olive
] as const;

/**
 * A stable colour for a label name.
 *
 * FNV-1a, which is used here only because it is short, deterministic and has no
 * dependencies. Nothing about this is cryptographic and nothing should treat it
 * as such. Two different names CAN collide onto one colour; with eight entries
 * that is expected rather than a defect, and the name is always rendered beside
 * the swatch so a collision is never the only thing telling two labels apart.
 */
export const colorForLabel = (name: string): string => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < name.length; i += 1) {
    hash ^= name.charCodeAt(i);
    // >>> 0 keeps this in 32 unsigned bits; without it the multiply below
    // drifts into the float range and the result stops being stable.
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return LABEL_PALETTE[hash % LABEL_PALETTE.length];
};

export interface AnnotationLabels {
  /** Every label of the dataset, in the order the broker listed them. */
  labels: Label[];
  /**
   * The label this annotation session is for, or null when the page was opened
   * without one. Null means the caller should leave the store's default alone
   * rather than guess, because guessing here is what stamps the wrong name onto
   * a user's work.
   */
  active: Label | null;
}

type GuideState = NonNullable<Label['guideState']>;

const toLabel = (name: string, guide: string, guideState: GuideState): Label => ({
  id: name,
  name,
  color: colorForLabel(name),
  guide,
  guideState,
});

/**
 * Map what `discoverLabels` returns, plus the session's `?label=`, onto the
 * store's label state.
 *
 * `id` is the label NAME as the broker knows it, because that is the string the
 * save path already uses for the directory (`label_<name>/`) and the string a
 * feature should carry. The schema's stable INTEGER id is a different thing and
 * is not invented here: a provisional integer that reached an exported mask
 * would be a wrong answer that looks like a right one, so this module does not
 * produce one at all.
 *
 * The session's label is included even when discovery did not return it. The
 * URL is what the save path keys on, so a label that is being annotated but is
 * missing from the listing must still appear, or the page would show a set that
 * does not contain the thing the user is doing.
 *
 * `guideState` carries where the guide text stands, which `guide: ''` cannot
 * say on its own: nobody wrote one ('loaded'), the read did not succeed
 * ('unavailable', from `descriptionUnavailable`), or nothing has been read yet
 * ('loading', which is this function called with no listing at all). Only the
 * first entitles the UI to say that no guidance exists, and only the second
 * entitles it to say the guide could not be loaded.
 */
export const toAnnotationLabels = (
  discovered: DatasetLabelRef[] | null | undefined,
  sessionLabel: string | null | undefined,
): AnnotationLabels => {
  const seen = new Set<string>();
  const labels: Label[] = [];

  for (const ref of discovered ?? []) {
    const name = (ref?.name ?? '').trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    labels.push(toLabel(name, (ref?.description ?? '').trim(), ref?.descriptionUnavailable ? 'unavailable' : 'loaded'));
  }

  const session = (sessionLabel ?? '').trim();
  if (session && !seen.has(session)) {
    seen.add(session);
    // Called with no listing at all: this is the first synchronous pass, where
    // the page has only the URL label and discovery has not answered, so the
    // guide is still LOADING. Called with a listing that does not contain this
    // label: there is no source for a guide, so it is unavailable.
    labels.push(toLabel(session, '', discovered ? 'unavailable' : 'loading'));
  }

  return {
    labels,
    active: session ? labels.find((l) => l.id === session) ?? null : null,
  };
};
