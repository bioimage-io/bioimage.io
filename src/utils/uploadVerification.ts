/**
 * Checking that what was uploaded is what arrived, before it is published.
 *
 * THE PROBLEM THIS SOLVES. An upload that is interrupted does not usually fail loudly. It leaves a
 * SHORT object: the request completed, the status was 200, and the file in the artifact is a
 * truncated copy of the one on disk. Nothing in the upload path notices, the manifest records the
 * sha256 of the WHOLE local file, and a contributor publishes a model whose weights are a prefix
 * of the weights they tested. The failure surfaces later as an inference error nobody can trace.
 *
 * The check is the size the artifact manager itself reports, which was measured to be
 * the size that ACTUALLY ARRIVED rather than the size that was intended: a file whose upload sent
 * only 3 MiB of an intended 7 MiB is listed as 3145728 bytes. That catches truncation and a file
 * that never uploaded at all, which together are the realistic corruptions. It cannot catch bytes
 * that changed in flight without changing the length, and `verifyUploadedFiles` says so in what it
 * returns rather than implying a guarantee it does not give.
 *
 * DO NOT use the artifact's own `file_count` for any of this. It reads 0 for a staged draft holding
 * three files and ten megabytes, measured at the same time as the above.
 */

/** What the local side believes it uploaded. */
export interface ExpectedFile {
  /** The path within the artifact, as passed to `put_file`. */
  path: string;
  /** The local file's size in bytes. */
  size: number;
}

/**
 * One entry as the artifact manager lists it.
 *
 * `size` is OPTIONAL on purpose, because the server omits the key rather than sending zero when it
 * has no size for an entry. Defaulting a missing size to 0 would report every such file as
 * truncated; defaulting it to the expected size would report every one as fine. Neither is true,
 * so it is reported as unverifiable.
 */
export interface StoredFile {
  name: string;
  size?: number;
  type?: string;
}

export type ProblemKind =
  /** Not in the listing at all. The upload never happened, or went somewhere else. */
  | 'missing'
  /** Fewer bytes arrived than were sent. An interrupted upload. */
  | 'short'
  /** More bytes than were sent, which should be impossible and so is worth saying out loud. */
  | 'long'
  /** The server reported no size, so this file was NOT checked either way. */
  | 'unverifiable';

export interface VerificationProblem {
  path: string;
  kind: ProblemKind;
  expectedBytes: number;
  /** What the server reported, or undefined when it reported nothing. */
  actualBytes?: number;
  /** Plain wording, safe to show a contributor. */
  message: string;
}

export interface VerificationResult {
  /** Files whose stored size matched exactly. */
  verified: string[];
  problems: VerificationProblem[];
  /**
   * True only when every expected file was checked AND matched. False when anything is wrong and
   * ALSO when something could not be checked, so an unverifiable file never reads as a pass.
   */
  allVerified: boolean;
}

/** Bytes as a contributor would read them, for a message about their own file. */
export function describeBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return `${bytes} bytes`;
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return unit === 0 ? `${value} ${units[unit]}` : `${value.toFixed(1)} ${units[unit]}`;
}

/**
 * Compare what was uploaded against what the artifact holds.
 *
 * `stored` is whatever listing the caller gathered. It is NOT assumed to be recursive: the artifact
 * manager lists one directory at a time, so a caller uploading into subdirectories has to gather
 * those listings and pass the files it found. An expected file that the caller never listed shows
 * up as `missing`, which is the right way round: a verification that quietly skips what it was not
 * given would pass an artifact nobody looked at.
 */
export function verifyUploadedFiles(
  expected: ExpectedFile[],
  stored: StoredFile[],
): VerificationResult {
  const files = new Map<string, StoredFile>();
  for (const entry of stored) {
    // Directories carry no useful size and would collide with a file of the same name.
    if (entry.type === 'directory') continue;
    files.set(entry.name, entry);
  }

  const verified: string[] = [];
  const problems: VerificationProblem[] = [];

  for (const file of expected) {
    const found = files.get(file.path);

    if (!found) {
      problems.push({
        path: file.path,
        kind: 'missing',
        expectedBytes: file.size,
        message: `${file.path} did not arrive. Add it on the edit page.`,
      });
      continue;
    }

    // Deliberately not `found.size ?? 0`: a file the server reports no size for has not been
    // checked, and calling that zero would accuse an intact file of being empty.
    if (typeof found.size !== 'number' || !Number.isFinite(found.size)) {
      problems.push({
        path: file.path,
        kind: 'unverifiable',
        expectedBytes: file.size,
        message: `${file.path} could not be checked, because the server reported no size for it.`,
      });
      continue;
    }

    if (found.size === file.size) {
      verified.push(file.path);
      continue;
    }

    const kind: ProblemKind = found.size < file.size ? 'short' : 'long';
    const detail =
      kind === 'short'
        ? `only ${describeBytes(found.size)} of ${describeBytes(file.size)} arrived`
        : `${describeBytes(found.size)} arrived but the file is ${describeBytes(file.size)}`;
    problems.push({
      path: file.path,
      kind,
      expectedBytes: file.size,
      actualBytes: found.size,
      message: `${file.path} did not upload completely: ${detail}. Replace it on the edit page.`,
    });
  }

  return {
    verified,
    problems,
    allVerified: problems.length === 0 && expected.length > 0,
  };
}

/**
 * One line for a contributor, or null when there is nothing to tell them.
 *
 * Separate from the result so a caller can render problems its own way. The wording names the files
 * rather than counting them, because "2 files failed to upload" sends someone hunting.
 */
export function describeVerificationProblems(result: VerificationResult): string | null {
  if (result.problems.length === 0) return null;

  const unverifiable = result.problems.filter((problem) => problem.kind === 'unverifiable');
  const broken = result.problems.filter((problem) => problem.kind !== 'unverifiable');

  const parts: string[] = [];
  if (broken.length > 0) {
    parts.push(broken.map((problem) => problem.message).join(' '));
  }
  if (unverifiable.length > 0) {
    const names = unverifiable.map((problem) => problem.path).join(', ');
    parts.push(
      `These files could not be checked, so replace them on the edit page if anything looks wrong: ${names}.`,
    );
  }
  return parts.join(' ');
}
