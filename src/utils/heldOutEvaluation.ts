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
}

export interface ImageScore {
  stem: string;
  base: InstanceF1;
  tuned: InstanceF1;
}

export interface HeldOutEvaluation {
  /** Pooled over the held-out images. */
  base: InstanceF1;
  tuned: InstanceF1;
  images: ImageScore[];
  /** How many images the scores rest on: shown beside them, never left out. */
  n: number;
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
  // One image at a time: each is two GPU inferences, and a burst would only
  // queue behind other users' work on the same service.
  for (const stem of stems) {
    const truth = await deps.truth(stem);
    const score = async (session: string | null) => {
      const pred = await deps.segment(stem, session);
      return instanceF1(resizeLabelsNearest(pred, truth.width, truth.height), truth.labels);
    };
    const base = await score(null);
    const tuned = await score(sessionId);
    images.push({ stem, base, tuned });
  }
  return {
    base: pooledF1(images.map((i) => i.base)),
    tuned: pooledF1(images.map((i) => i.tuned)),
    images,
    n: images.length,
  };
}
