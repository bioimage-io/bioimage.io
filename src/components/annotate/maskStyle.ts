import { needsOutline } from '../colab/labelColours';

/** The outline drawn around white and near-white masks, so they read on a bright image. */
export const LIGHT_MASK_OUTLINE = '#1f2937';

export interface MaskStyleSpec {
  /** Fill colour with alpha, `#rrggbbaa`. */
  fill: string;
  /** Stroke colour, `#rrggbb` or `#rrggbbaa`. */
  stroke: string;
  strokeWidth: number;
}

const alphaHex = (a: number) =>
  Math.round(Math.min(1, Math.max(0, a)) * 255)
    .toString(16)
    .padStart(2, '0');

/**
 * How one mask is drawn, or null when its label is hidden.
 *
 * - `opacity` is the fill opacity of the ACTIVE label's masks. Other labels'
 *   masks are drawn at half of it with a thinner, fainter edge, because only
 *   the active label is edited, but they stay visible so the annotator sees
 *   every label on the image at once.
 * - A white or near-white colour gets a dark edge: a white fill on a bright
 *   image is otherwise invisible.
 */
export function maskStyleSpec(args: {
  color: string;
  isActive: boolean;
  hidden: boolean;
  opacity: number;
  edgeWidth?: number;
}): MaskStyleSpec | null {
  const { color, isActive, hidden, opacity, edgeWidth } = args;
  if (hidden) return null;
  const fill = color + alphaHex(isActive ? opacity : opacity / 2);
  const outline = needsOutline(color);
  const stroke = outline ? LIGHT_MASK_OUTLINE : isActive ? color : color + '99';
  const strokeWidth = isActive ? edgeWidth || 2 : outline ? 1.5 : 1;
  return { fill, stroke, strokeWidth };
}

/**
 * The label a number key selects: "1" is the first label of the dataset,
 * up to "8". Any other key, or a number past the last label, selects nothing.
 */
export function labelForKey<T>(labels: readonly T[], key: string): T | null {
  if (!/^[1-8]$/.test(key)) return null;
  return labels[Number(key) - 1] ?? null;
}
