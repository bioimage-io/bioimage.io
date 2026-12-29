/** The storage answered, but not with the file. */
export class FileLoadError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`the storage answered ${status}`);
    this.name = 'FileLoadError';
    this.status = status;
    // Restores the prototype for `instanceof` where classes are compiled down.
    Object.setPrototypeOf(this, FileLoadError.prototype);
  }
}

/**
 * The response, once it is known to hold the file.
 *
 * A refusal has a body too, an error page of the storage. Read without this check it was shown as
 * the file, and for the yaml that meant one press of Save from replacing the real one.
 */
export function requireFile(response: Response): Response {
  if (!response.ok) throw new FileLoadError(response.status);
  return response;
}

/**
 * The text of the first of these files that exists.
 *
 * Only a file that is not there leads on to the next name. After any other failure the next one could
 * be an old file beside the real one, or its absence would hide the reason.
 */
export async function loadFirstOf(urls: string[]): Promise<string> {
  let missing: unknown;
  for (const url of urls) {
    try {
      return await requireFile(await fetch(url)).text();
    } catch (error) {
      if (!(error instanceof FileLoadError && error.status === 404)) throw error;
      missing = error;
    }
  }
  throw missing;
}

/** The size of a file, from the answer to a request for its first bytes. */
export function sizeFromFirstBytes(response: Response): number {
  // There is no first byte to give: the file is there and empty. The length in the headers is that
  // of the storage's error page.
  if (response.status === 416) return 0;
  requireFile(response);
  // "bytes 0-1/12345", where 12345 is the size of the file.
  const total = (response.headers.get('content-range') ?? '').match(/bytes \d+-\d+\/(\d+)/);
  return parseInt(total?.[1] ?? response.headers.get('content-length') ?? '0', 10);
}

/**
 * Why a file could not be loaded, for the person looking at the page.
 *
 * In a draft a missing file is usually one still to come. In something published it is just missing.
 */
export function describeLoadFailure(
  error: unknown,
  online: boolean = navigator.onLine,
  published: boolean = false,
): string {
  const text = error instanceof Error ? error.message : String(error);
  const status = error instanceof FileLoadError ? error.status : undefined;
  if (status === 404 || /FileNotFoundError|does not exist|Not Found/.test(text)) {
    return published ? 'The file is missing.' : 'It is not in this version. It may not have been uploaded yet.';
  }
  if (!online) return 'You are offline. Try again when the connection is back.';
  if (status === 401 || status === 403 || /PermissionError/.test(text)) {
    return 'You do not have access to it.';
  }
  if (status !== undefined) return `The storage could not deliver it (error ${status}).`;
  return 'The connection to the storage failed.';
}
