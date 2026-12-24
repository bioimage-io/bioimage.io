/**
 * Collects the files of a published app for a new version.
 *
 * A new version holds exactly the files that are uploaded with it, so a file
 * this module leaves out is missing from the app. It therefore returns every
 * file, or throws and names the ones it could not read. Files the person did
 * not edit are passed on byte for byte, whatever their type: decoding them to
 * text and back would damage images, arrays and text in other encodings.
 */

export interface AppUploadFile {
  name: string;
  content: string;
  type: 'text' | 'base64';
}

interface ListedFile {
  name: string;
  type?: string;
}

interface CollectOptions {
  /** New text for existing files, by path. */
  edited?: Record<string, string>;
  /** Files the person created, by path. */
  added?: Record<string, string>;
  /** Paths the person deleted. The only published files that may be left out. */
  deleted?: Set<string>;
}

// Hypha returns one folder level per call, at most this many entries at a time.
const LIST_PAGE_SIZE = 1000;
const PARALLEL_READS = 4;
const READ_ATTEMPTS = 3;
const RETRY_DELAY_MS = 500;

export class UnreadableFilesError extends Error {
  constructor(public readonly files: string[]) {
    super(`${files.length === 1 ? 'This file' : 'These files'} could not be read: ${files.join(', ')}.`);
    this.name = 'UnreadableFilesError';
    Object.setPrototypeOf(this, UnreadableFilesError.prototype);
  }
}

/** A new file has the name of a published one, which it would replace unseen. */
export class ExistingFilesError extends Error {
  constructor(public readonly files: string[]) {
    super(`${files.length === 1 ? 'This new file has' : 'These new files have'} the name of a file that is already in the app: ${files.join(', ')}.`);
    this.name = 'ExistingFilesError';
    Object.setPrototypeOf(this, ExistingFilesError.prototype);
  }
}

/** Keeps a new, empty folder visible. Never a reason to replace an existing file. */
export const isFolderPlaceholder = (path: string): boolean => /(^|\/)\.gitkeep$/.test(path);

/** Paths of all files in the current version, including every subfolder. */
export async function listAppFiles(artifactManager: any, artifactId: string): Promise<string[]> {
  const paths: string[] = [];
  const pending = [''];
  while (pending.length > 0) {
    const dir = pending.pop() as string;
    let offset = 0;
    for (;;) {
      const page: ListedFile[] = (await artifactManager.list_files({
        artifact_id: artifactId,
        ...(dir ? { dir_path: dir } : {}),
        limit: LIST_PAGE_SIZE,
        offset,
        _rkwargs: true,
      })) || [];
      for (const entry of page) {
        const name = entry.name.replace(/\/$/, '');
        // Names may be relative to the folder or full paths.
        const path = dir && !name.startsWith(`${dir}/`) ? `${dir}/${name}` : name;
        if (entry.type === 'directory' || entry.name.endsWith('/')) pending.push(path);
        else paths.push(path);
      }
      offset += page.length;
      if (page.length < LIST_PAGE_SIZE) break;
    }
  }
  return paths;
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  // In slices, because spreading a large array overflows the call stack.
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...Array.from(bytes.subarray(i, i + 0x8000)));
  }
  return btoa(binary);
}

async function readFile(artifactManager: any, artifactId: string, path: string): Promise<Uint8Array> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      const url = await artifactManager.get_file({ artifact_id: artifactId, file_path: path, _rkwargs: true });
      const res = await fetch(url);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return new Uint8Array(await res.arrayBuffer());
    } catch (err) {
      if (attempt === READ_ATTEMPTS) throw err;
      await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS * attempt));
    }
  }
}

/** Every file of the next version. Throws rather than leave one out or replace one unseen. */
export async function collectAppFiles(
  artifactManager: any,
  artifactId: string,
  { edited = {}, added = {}, deleted = new Set() }: CollectOptions = {},
): Promise<AppUploadFile[]> {
  const kept = (await listAppFiles(artifactManager, artifactId)).filter(path => !deleted.has(path));
  const clashes = kept.filter(path => added[path] !== undefined && !isFolderPlaceholder(path));
  if (clashes.length > 0) throw new ExistingFilesError(clashes.sort());

  // A deleted file that was created again is in `added`, and its new content counts.
  const written: Record<string, string> = {};
  Object.entries(edited).forEach(([path, content]) => { if (!deleted.has(path)) written[path] = content; });
  Object.entries(added).forEach(([path, content]) => { if (!kept.includes(path)) written[path] = content; });

  const files: AppUploadFile[] = Object.entries(written).map(([name, content]) => ({ name, content, type: 'text' }));
  const unreadable: string[] = [];

  const queue = kept.filter(path => written[path] === undefined);
  await Promise.all(Array.from({ length: PARALLEL_READS }, async () => {
    for (let path = queue.shift(); path !== undefined; path = queue.shift()) {
      const bytes = await readFile(artifactManager, artifactId, path).catch(() => null);
      if (bytes) files.push({ name: path, content: toBase64(bytes), type: 'base64' });
      else unreadable.push(path);
    }
  }));

  if (unreadable.length > 0) throw new UnreadableFilesError(unreadable.sort());
  return files;
}
