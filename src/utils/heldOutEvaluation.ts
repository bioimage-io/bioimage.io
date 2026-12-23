import { InstanceF1, instanceF1, pooledF1 } from './instanceF1';

/**
 * Score the base model and a fine-tuned run on the held-out images, the same
 * way for both: each model segments each image, and its instances are
 * matched against the saved annotation at IoU 0.5 (see instanceF1).
 *
 * The parts that touch the network are passed in, so the scoring itself is
 * tested without a server.
 */
export interface LabelImageLike {
  width: number;
  height: number;
  labels: ArrayLike<number>;
}

export interface EvaluationDeps {
  /** The saved annotation of one held-out image, as instance labels. */
  truth: (stem: string) => Promise<LabelImageLike>;
  /**
   * One model's segmentation of one image. `sessionId` null is the base
   * model, otherwise the fine-tuned run. The mask may come back smaller than
   * the image (large images are scaled down for inference).
   */
  segment: (stem: string, sessionId: string | null) => Promise<LabelImageLike>;
  /**
   * The image as pixels to draw, or null when there are none. Pixels and not
   * a URL: stored images are often TIFF, which a browser cannot show in an
   * <img>, and it fails without a word.
   */
  picture?: (stem: string) => Promise<HeldOutPicture | null>;
}

export interface HeldOutPicture {
  width: number;
  height: number;
  rgba: Uint8ClampedArray;
}

export interface ImageScore {
  stem: string;
  base: InstanceF1;
  tuned: InstanceF1;
}

/** One held-out image's two segmentations, at the annotation's size, for the before/after view. */
export interface HeldOutPreview {
  stem: string;
  width: number;
  height: number;
  base: Int32Array;
  tuned: Int32Array;
}

export interface HeldOutEvaluation {
  /** Pooled over the held-out images. */
  base: InstanceF1;
  tuned: InstanceF1;
  images: ImageScore[];
  /** How many images the scores rest on: shown beside them, never left out. */
  n: number;
  /** The first held-out image's masks, for the before/after slider. */
  preview: HeldOutPreview | null;
}

/** Nearest-neighbour resize of a label image, so a mask can be scored at the annotation's size. */
export function resizeLabelsNearest(src: LabelImageLike, width: number, height: number): Int32Array {
  const out = new Int32Array(width * height);
  if (src.width === width && src.height === height) {
    for (let i = 0; i < out.length; i += 1) out[i] = src.labels[i];
    return out;
  }
  for (let y = 0; y < height; y += 1) {
    const sy = Math.min(src.height - 1, Math.floor(((y + 0.5) * src.height) / height));
    for (let x = 0; x < width; x += 1) {
      const sx = Math.min(src.width - 1, Math.floor(((x + 0.5) * src.width) / width));
      out[y * width + x] = src.labels[sy * src.width + sx];
    }
  }
  return out;
}

export async function evaluateHeldOut(
  stems: readonly string[],
  sessionId: string,
  deps: EvaluationDeps,
): Promise<HeldOutEvaluation> {
  const images: ImageScore[] = [];
  let preview: HeldOutPreview | null = null;
  // One image at a time: each is two GPU inferences, and a burst would only
  // queue behind other users' work on the same service.
  for (const stem of stems) {
    const truth = await deps.truth(stem);
    const masks: Int32Array[] = [];
    const score = async (session: string | null) => {
      const resized = resizeLabelsNearest(await deps.segment(stem, session), truth.width, truth.height);
      masks.push(resized);
      return instanceF1(resized, truth.labels);
    };
    const base = await score(null);
    const tuned = await score(sessionId);
    images.push({ stem, base, tuned });
    if (!preview) preview = { stem, width: truth.width, height: truth.height, base: masks[0], tuned: masks[1] };
  }
  return {
    base: pooledF1(images.map((i) => i.base)),
    tuned: pooledF1(images.map((i) => i.tuned)),
    images,
    n: images.length,
    preview,
  };
}
