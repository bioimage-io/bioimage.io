/**
 * The stored μSAM embedding of one image, and the wait it needs first.
 *
 * A linked OME-Zarr region is on screen before the dataset has its own copy
 * of it (see `materialise.ts`). The broker can only hand out embedding URLs
 * for that copy, so asking earlier is refused. A press during the copy
 * therefore waits for it instead of failing.
 */

import type { EmbeddingUrls } from './brokerApi';

const KERNEL_FAILED = 'Python did not start. Reload the page to try again.';

/** What a user reads when μSAM cannot run for want of a copy. */
export const noCopyText = (reason: string): string =>
  `μSAM needs a copy of this image in the dataset, and it could not be made. ${reason}`;

/** There is no copy, and the message says why in words for the user. */
export class NotInDatasetError extends Error {}

interface Copy {
  settled: boolean;
  /** Resolves to the reason there is no copy, or `null` when there is one. */
  outcome: Promise<string | null>;
  settle: (reason: string | null) => void;
}

/** Which images still have to be copied into the dataset, by stem. */
export class CopyGate {
  private copies = new Map<string, Copy>();
  private kernelFailed = false;

  /** This image is remote. Uses of its copy wait from here on. Idempotent. */
  expect(stem: string): void {
    if (this.copies.has(stem)) return;
    this.add(stem);
    if (this.kernelFailed) this.settle(stem, KERNEL_FAILED);
  }

  /** A copy attempt starts now, which reopens an earlier failure. */
  begin(stem: string): void {
    if (this.copies.get(stem)?.settled !== false) this.add(stem);
  }

  /** Whether a use of this image's copy would have to wait. */
  isPending(stem: string): boolean {
    return this.copies.get(stem)?.settled === false;
  }

  /** The copy attempt ended: `null` when the copy exists, else why not. */
  settle(stem: string, reason: string | null): void {
    this.begin(stem);
    const copy = this.copies.get(stem)!;
    copy.settled = true;
    copy.settle(reason);
  }

  /** The kernel that writes the copies failed to start, or came back. */
  setKernelFailed(failed: boolean): void {
    this.kernelFailed = failed;
    if (!failed) return;
    this.copies.forEach((copy, stem) => {
      if (!copy.settled) this.settle(stem, KERNEL_FAILED);
    });
  }

  /** Resolves once the dataset holds the image. Rejects when it will not. */
  async wait(stem: string): Promise<void> {
    const reason = (await this.copies.get(stem)?.outcome) ?? null;
    if (reason !== null) throw new NotInDatasetError(noCopyText(reason));
  }

  private add(stem: string): void {
    let settle: Copy['settle'] = () => {};
    const outcome = new Promise<string | null>((resolve) => { settle = resolve; });
    this.copies.set(stem, { settled: false, outcome, settle });
  }
}

/**
 * `work`, given up on as soon as `signal` aborts. The work itself goes on: the
 * copy and the encode are shared with whatever asks for them next.
 */
export function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new DOMException('Cancelled', 'AbortError'));
    if (signal.aborted) stop();
    else signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

export interface StoreEmbeddingOptions {
  service: {
    getEmbeddingUrls(stem: string, modelType: string): Promise<EmbeddingUrls>;
    computeMicroSamEmbeddingToArtifact(
      imageUrl: string, width: number, height: number, uploadUrl: string, modelType: string,
    ): Promise<void>;
  };
  gate: CopyGate;
  stem: string;
  modelType: string;
  /** The image on screen now, read when asked rather than captured. */
  activeStem: () => string | null;
  /** The full-resolution size of `stem` itself, never of what is on screen. */
  size: { width: number; height: number };
}

/** Compute and store the embedding, unless the dataset already has it. */
export async function storeEmbedding(opts: StoreEmbeddingOptions): Promise<void> {
  const { service, gate, stem, modelType, activeStem, size } = opts;
  await gate.wait(stem);
  const urls = await service.getEmbeddingUrls(stem, modelType);
  if (urls.exists) return;
  if (activeStem() !== stem) {
    throw new Error('Active image changed before the embedding could be computed');
  }
  await service.computeMicroSamEmbeddingToArtifact(
    urls.image_read_url, size.width, size.height, urls.embedding_put_url, modelType,
  );
}
