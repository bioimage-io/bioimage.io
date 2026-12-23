/**
 * What the edit page needs around an upload, beyond sending the bytes.
 *
 * A contributor dropped a 1.2 GB weights file here on two days and it was never added. The page
 * read the whole file back as TEXT once it was uploaded, to have something to show in the file
 * list. A string that long does not fit in a browser tab, and the tab crashed.
 */

/** What the file list keeps for a file it cannot show: its size and nothing else. */
export interface SizeOnlyContent {
  type: 'size-only';
  fileSize: number;
}

/** Text this long is not worth opening in the editor, and far longer crashes the tab. */
export const MAX_PREVIEW_BYTES = 20 * 1024 * 1024;

/**
 * The content to keep in the page for a file that was just uploaded.
 *
 * Only a file the page can really display is read, and as the type its preview expects. Anything
 * else, weights above all, is represented by its size, exactly as when it is opened from the
 * server.
 */
export async function previewContent(
  file: File,
  kind: 'text' | 'image' | 'other',
): Promise<string | ArrayBuffer | SizeOnlyContent> {
  if (file.size <= MAX_PREVIEW_BYTES) {
    if (kind === 'text') return file.text();
    if (kind === 'image') return file.arrayBuffer();
  }
  return { type: 'size-only', fileSize: file.size };
}

/**
 * Compare what the server says it holds with what was sent. Returns the sentence to show when they
 * differ, or null when the file is there at the right size.
 */
export function storedFileProblem(
  listing: Array<{ name?: string; size?: number }>,
  name: string,
  size: number,
): string | null {
  const stored = listing.find((f) => f.name === name);
  if (!stored) return `${name} was sent, but the server does not list it. Please upload it again.`;
  if (typeof stored.size === 'number' && stored.size !== size) {
    return `${name} was stored incompletely (${stored.size} of ${size} bytes). Please upload it again.`;
  }
  return null;
}

/**
 * What to show while a failed request waits to be tried again.
 *
 * Never an instruction: the upload carries on by itself, and saying so is what keeps somebody from
 * reloading the page, which would stop it.
 */
export function waitingMessage(name: string, percent: number, waitMs: number, online: boolean): string {
  const soFar = `Upload of ${name} is paused at ${percent}%`;
  if (!online) return `${soFar}. You are offline. It continues by itself when the connection is back.`;
  return `${soFar} after a connection problem. Trying again in ${Math.max(1, Math.round(waitMs / 1000))}s.`;
}

/** Calls `report` only when the whole percentage changes, so a long upload is not a render storm. */
export function wholePercent(report: (percent: number) => void): (percent: number) => void {
  let last = -1;
  return (percent) => {
    const whole = Math.max(0, Math.min(100, Math.floor(percent)));
    if (whole === last) return;
    last = whole;
    report(whole);
  };
}
