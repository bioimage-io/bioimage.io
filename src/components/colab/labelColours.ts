/**
 * One colour per label, the same on every page and for every person.
 *
 * A label's colour is a property of the LABEL, never of the page showing it,
 * the order a page happened to load its labels in, or what one browser
 * remembers. Both the dataset overview and the annotation page call
 * `labelColourIndexes` with the dataset's labels IN THE BROKER'S STORED ORDER
 * (creation order), and nothing else feeds it:
 *
 * - A label that carries a `colour_index` keeps it. That field is the stored
 *   form, written by the broker once it assigns one at creation.
 * - Every other label takes the first palette index no other label holds,
 *   settled in stored order. With at most eight labels (the cap) every label
 *   gets its own colour.
 *
 * Until the broker stores the index, deleting an older label shifts the
 * derived index of later labels by one. Nothing is cached in the browser on
 * purpose: a per-browser assignment let two pages, or two people, show one
 * label in two colours.
 */

export const MAX_SHOWN_LABELS = 8;

/**
 * A dataset holds at most this many labels. It equals MAX_SHOWN_LABELS on
 * purpose: every label of a dataset can be on screen at once, each in its own
 * palette colour, and each bound to one number key (1 to 8) on the annotate
 * page. Enforced by the UI only; the broker does not cap labels yet.
 */
export const MAX_LABELS_PER_DATASET = 8;

/**
 * Eight distinct colours: the Okabe-Ito set without black, which disappears
 * on dark fluorescence images, plus white. These stay apart for the common
 * colour-vision deficiencies and read on both grey electron-microscopy and
 * dark fluorescence images. White is last, so only a dataset's eighth label
 * gets it, and it is drawn with a dark outline
 * (needsOutline) so it still reads on a bright image.
 */
/** A label past the first eight, or one whose place in the order is not known yet. */
export const LABEL_COLOUR_UNCOLOURED = '#9ca3af';

/** Shown to the owner of a dataset with more labels than colours. */
export const OVER_CAP_NOTE = `Only the first ${MAX_SHOWN_LABELS} labels get a colour and a key. Remove some to use the others.`;

/** The same rule for someone who cannot remove labels, with the real count. */
export function overCapCountNote(count: number): string {
  return `${count} labels: only the first ${MAX_SHOWN_LABELS} get a colour and a key.`;
}

export const LABEL_COLOUR_PALETTE: readonly string[] = [
  '#e69f00', // orange
  '#56b4e9', // sky blue
  '#009e73', // bluish green
  '#f0e442', // yellow
  '#d55e00', // vermillion
  '#cc79a7', // reddish purple
  '#0072b2', // blue
  '#ffffff', // white, drawn with an outline
];

/**
 * Whether a colour is light enough to vanish on a bright image or a white
 * background, so its swatch and its masks need a dark outline. True for the
 * palette's white and for any near-white colour.
 */
export function needsOutline(hex: string): boolean {
  const h = normaliseHex(hex);
  if (!h) return false;
  const r = parseInt(h.slice(1, 3), 16);
  const g = parseInt(h.slice(3, 5), 16);
  const b = parseInt(h.slice(5, 7), 16);
  // Relative luminance, sRGB approximated by a 2.2 gamma: precise enough to
  // tell near-white from everything else in the palette.
  const lin = (c: number) => Math.pow(c / 255, 2.2);
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b) > 0.85;
}

const HEX = /^#[0-9a-f]{6}$/;

export function normaliseHex(value: string): string | null {
  const v = String(value || '').trim().toLowerCase();
  return HEX.test(v) ? v : null;
}

/** What the colour of a label is decided from: its name, and a stored index if it has one. */
export interface ColouredLabelRef {
  name: string;
  /** The stored palette index, 0 to 7. Ignored when missing, out of range, or held by an earlier label. */
  colour_index?: unknown;
  /** The colour the dataset's owner chose for everybody, '#rrggbb'. It goes before the palette. */
  colour?: unknown;
}

function storedIndex(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < LABEL_COLOUR_PALETTE.length
    ? value
    : null;
}

/**
 * The palette index of every label, from the labels in the broker's stored
 * order. Stored indexes first (the earlier label wins if two claim one), then
 * every other label the first free index, in order.
 *
 * Only the first eight labels in stored order get an index. A dataset older
 * than the cap can have more, and those have none: they are drawn grey
 * (LABEL_COLOUR_UNCOLOURED) and get no number key, rather than repeating a
 * colour another label already has.
 */
export function labelColourIndexes(labels: readonly ColouredLabelRef[]): Record<string, number> {
  const out: Record<string, number> = {};
  const held = new Set<number>();
  const unique = labels
    .filter((l, i) => l && l.name && labels.findIndex((o) => o.name === l.name) === i)
    .slice(0, LABEL_COLOUR_PALETTE.length);
  for (const l of unique) {
    const idx = storedIndex(l.colour_index);
    if (idx !== null && !held.has(idx)) {
      out[l.name] = idx;
      held.add(idx);
    }
  }
  unique.forEach((l) => {
    if (l.name in out) return;
    let idx = 0;
    while (held.has(idx)) idx += 1;
    out[l.name] = idx;
    held.add(idx);
  });
  return out;
}

/** The colour of every label, by name. See `labelColourIndexes`. */
export function labelColoursFor(labels: readonly ColouredLabelRef[]): Record<string, string> {
  const indexes = labelColourIndexes(labels);
  const out: Record<string, string> = {};
  for (const name of Object.keys(indexes)) {
    // The first of a name counts, as for its index.
    const chosen = labels.find((l) => l?.name === name)?.colour;
    out[name] = (typeof chosen === 'string' && normaliseHex(chosen)) || LABEL_COLOUR_PALETTE[indexes[name]];
  }
  return out;
}

/**
 * A dataset's labels in the broker's stored order (the order every colour is
 * derived from), keeping what a page read about each one from the files.
 * Labels only the files have go last, by name, so every page puts them in the
 * same order whatever order it read them in.
 *
 * A label the record lists but the files lack still counts, unless
 * `filesComplete` says `found` is the dataset's whole file listing. Then it is
 * dropped, so it cannot hold one of the eight colours (and number keys) while
 * no page can show it. A page that knows only some labels (the annotate page
 * before discovery) leaves it out, and keeps the record's places.
 */
export function inStoredOrder<T extends { name: string; description?: string }>(
  order: readonly { name: string; description?: string; colour_index?: unknown; colour?: unknown }[],
  found: readonly T[],
  filesComplete = false,
): Array<(T | { name: string; description: string }) & { colour_index?: unknown; colour?: unknown }> {
  const byName = new Map(found.map((l) => [l.name, l]));
  const listed = new Set(order.map((l) => l.name));
  const kept = filesComplete ? order.filter((o) => byName.has(o.name)) : order;
  return [
    // The record's colour and colour_index are kept on every listed label:
    // they fix the label's colour, and the files do not carry them.
    ...kept.map((o) => ({
      ...(byName.get(o.name) ?? { name: o.name, description: o.description ?? '' }),
      colour_index: o.colour_index,
      ...(o.colour === undefined ? {} : { colour: o.colour }),
    })),
    ...found.filter((l) => !listed.has(l.name)).sort((a, b) => byCodePoint(a.name, b.name)),
  ];
}

/** Locale-independent, so two browsers sort the same names the same way. */
export function byCodePoint(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Whether one more label may be shown. The overview disables the show toggle
 * of every hidden label when this is false.
 */
export function canShowAnother(shown: readonly string[]): boolean {
  return shown.length < MAX_SHOWN_LABELS;
}

/** "#rrggbb" to [r, g, b]. */
export function hexToRgb(hex: string): [number, number, number] {
  const h = normaliseHex(hex) ?? LABEL_COLOUR_PALETTE[0];
  return [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
}
