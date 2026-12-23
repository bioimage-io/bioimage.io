/**
 * Cutting a file into upload parts, and deciding whether to bother.
 *
 * WHY THIS IS ARITHMETIC IN ITS OWN FILE. Multipart upload has three hard limits that interact,
 * and every one of them fails late and unhelpfully. A part below the minimum is accepted by the
 * browser and rejected by S3 when the upload is COMPLETED, after every byte has been sent. Too
 * many parts is refused by the server before anything is sent. Both are off-by-one territory, both
 * depend on the file size, and neither is reachable from a component test. So the boundaries are
 * computed here, where a test can ask for a 5 GiB file without having one.
 *
 * THE LIMITS, and where each comes from:
 *
 *   5 MiB minimum per part, except the last.  S3's rule. The last part may be any size, which is
 *                                             why it is the remainder and not padded.
 *   5 GiB maximum per part.                   S3's rule.
 *   10,000 parts maximum.                     Enforced by the server before it signs anything:
 *                                             `put_file_start_multipart` raises "The maximum
 *                                             number of parts is 10,000."
 *
 * The 10,000 cap is the one that bites on real models, because it turns the part size into a
 * FUNCTION of the file size rather than a constant. A fixed 5 MiB part is fine up to 50 GB and
 * silently impossible above it. So the part size is derived, never assumed.
 */

/** S3 will not accept a part below this, except the final one. */
export const MIN_PART_BYTES = 5 * 1024 * 1024;

/** S3 will not accept a part above this. */
export const MAX_PART_BYTES = 5 * 1024 * 1024 * 1024;

/** The server refuses more than this before signing anything. */
export const MAX_PARTS = 10000;

/**
 * Preferred part size when the file is small enough to allow a choice.
 *
 * This doubles as the point where multipart starts, because a file that fits in one part gets no
 * benefit from the multipart path and acquires a failure mode it did not have: an upload that is
 * started and never completed leaves a dangling multipart upload on the bucket. So a file of this
 * size or less goes through a single PUT. See `planParts` returning null.
 */
export const DEFAULT_PART_BYTES = 16 * 1024 * 1024;

export interface Part {
  /** 1-based, as S3 and the server number them. Starting at 0 is rejected on completion. */
  partNumber: number;
  /** Byte offset of the first byte, for `file.slice(start, end)`. */
  start: number;
  /** Byte offset one past the last byte. */
  end: number;
  size: number;
}

export interface PartPlan {
  parts: Part[];
  partSize: number;
  totalBytes: number;
}

/**
 * How to upload a file of this size, or null when a single PUT is the better answer.
 *
 * NULL MEANS "ONE PART WOULD DO", and returning it rather than a one-part plan is deliberate. A
 * single-part multipart upload sends the same bytes, adds a start and a complete call, and gains a
 * failure mode: abandon it and a dangling multipart upload is left on the bucket. The caller has a
 * simpler path for that case, so it is told to use it.
 *
 * Throws when the file cannot be uploaded at all within the limits, which is better than a plan
 * that will be rejected after the bytes are sent.
 */
export function planParts(
  totalBytes: number,
  targetPartSize: number = DEFAULT_PART_BYTES,
): PartPlan | null {
  if (!Number.isFinite(totalBytes) || totalBytes < 0) {
    throw new Error(`cannot plan an upload of ${totalBytes} bytes`);
  }

  // THE PART SIZE IS DERIVED FROM THE CAP, not taken from the caller. Honouring a 16 MiB request
  // for a 500 GB file would need 32,000 parts and be refused by the server, so the requested size
  // is a floor to rise from rather than a value to use.
  const forcedByPartCap = Math.ceil(totalBytes / MAX_PARTS);

  if (forcedByPartCap > MAX_PART_BYTES) {
    // Only reachable above 10,000 * 5 GiB, about 48 TiB. Said plainly rather than left to produce
    // a plan S3 will reject.
    throw new Error(
      `a file of ${totalBytes} bytes cannot be uploaded: it needs parts larger than the ${MAX_PART_BYTES} byte maximum`,
    );
  }

  // The caller's preference is CLAMPED, not trusted. It is a floor to rise from and a ceiling to
  // stay under, and the clamp has to happen before the single-PUT decision below: a 6 GiB target
  // for a 6 GiB file would otherwise return null and send the caller to do a single PUT of a file
  // above S3's 5 GiB limit for one object, which fails after every byte is sent.
  const partSize = Math.max(
    Math.min(targetPartSize, MAX_PART_BYTES),
    forcedByPartCap,
    MIN_PART_BYTES,
  );

  // Decided on the EFFECTIVE part size, not on a separate threshold constant, so the two can
  // never disagree about where multipart begins. Safe now that partSize cannot exceed the
  // single-object maximum.
  if (totalBytes <= partSize) return null;

  const parts: Part[] = [];
  for (let start = 0, n = 1; start < totalBytes; start += partSize, n += 1) {
    const end = Math.min(start + partSize, totalBytes);
    parts.push({ partNumber: n, start, end, size: end - start });
  }

  return { parts, partSize, totalBytes };
}

/**
 * Whether a plan satisfies the limits, as a check a test can run over a plan it did not build.
 *
 * Kept separate from `planParts` so it can act as an independent oracle: a planner that is wrong in
 * the same way as its own validation would pass both.
 */
export function partPlanProblems(plan: PartPlan): string[] {
  const problems: string[] = [];
  const { parts, totalBytes } = plan;

  if (parts.length === 0) problems.push('no parts');
  if (parts.length > MAX_PARTS) problems.push(`${parts.length} parts exceeds the ${MAX_PARTS} maximum`);

  parts.forEach((part, index) => {
    const isLast = index === parts.length - 1;
    if (part.partNumber !== index + 1) problems.push(`part ${index} is numbered ${part.partNumber}`);
    if (part.size <= 0) problems.push(`part ${part.partNumber} is empty`);
    if (part.size > MAX_PART_BYTES) problems.push(`part ${part.partNumber} is above the maximum size`);
    // The final part is exempt, which is the whole reason this is a loop with an index.
    if (!isLast && part.size < MIN_PART_BYTES) {
      problems.push(`part ${part.partNumber} is ${part.size} bytes, below the ${MIN_PART_BYTES} minimum`);
    }
    if (index > 0 && part.start !== parts[index - 1].end) {
      problems.push(`part ${part.partNumber} does not start where part ${part.partNumber - 1} ended`);
    }
  });

  const covered = parts.reduce((sum, part) => sum + part.size, 0);
  if (covered !== totalBytes) problems.push(`parts cover ${covered} bytes of ${totalBytes}`);
  if (parts.length > 0 && parts[0].start !== 0) problems.push('the first part does not start at 0');

  return problems;
}
