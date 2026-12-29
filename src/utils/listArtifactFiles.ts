interface ListedFile {
  name: string;
  type?: string; size?: number; last_modified?: number;
}

/** The most entries asked for at once. */
const PAGE = 1000;

type Lister = { list_files: (args: Record<string, unknown>) => Promise<ListedFile[] | null> };

/** How each file was when it was listed, by its path. The same text means the same file. */
export type FileStates = Readonly<Record<string, string>>;

/**
 * Every file in an artifact, those in folders included, with its size and time.
 *
 * The artifact manager lists one folder at a time. It rejects when any part cannot be listed: a
 * list that is short of a folder would make the files in it look missing.
 */
export async function listFileStates(artifactManager: Lister, artifactId: string, version?: string): Promise<FileStates> {
  const states: Record<string, string> = {};
  const folders = [''];
  while (folders.length > 0) {
    const folder = folders.pop() as string;
    for (let offset = 0; ; offset += PAGE) {
      const entries = (await artifactManager.list_files({
        artifact_id: artifactId,
        ...(version ? { version } : {}),
        ...(folder ? { dir_path: folder } : {}),
        limit: PAGE,
        offset,
        _rkwargs: true,
      })) ?? [];
      entries.forEach(({ name, type, size, last_modified: time }) => {
        const path = folder ? `${folder}/${name}` : name;
        if (type === 'directory') folders.push(path);
        else states[path] = `${size ?? '?'} bytes, ${time ?? '?'}`;
      });
      if (entries.length < PAGE) break;
    }
  }
  return states;
}

/** The path of every file in an artifact, those in folders included. */
export async function listArtifactFiles(artifactManager: Lister, artifactId: string, version?: string): Promise<string[]> {
  return Object.keys(await listFileStates(artifactManager, artifactId, version));
}

/**
 * The files that somebody else changed, added or took away between two listings.
 *
 * `removed` are the files that are to be deleted anyway. It does not matter who does that.
 */
export function changedFiles(before: FileStates, now: FileStates, removed: ReadonlyArray<string> = []): string[] {
  return Array.from(new Set([...Object.keys(before), ...Object.keys(now)]))
    .filter((path) => before[path] !== now[path] && !(now[path] === undefined && removed.includes(path)))
    .sort();
}

/**
 * The size of one file, from the listing of its folder.
 *
 * Not from the headers of its download. A page can read the one with the full size only where the
 * storage allows it, and elsewhere it sees the size of the piece it asked for. Null when the server
 * does not list the file or its size: nothing may be assumed then.
 */
export async function sizeOfArtifactFile(
  artifactManager: { list_files: (args: Record<string, unknown>) => Promise<ListedFile[] | null> },
  artifactId: string,
  path: string,
  version?: string,
): Promise<number | null> {
  const cut = path.lastIndexOf('/');
  const folder = path.slice(0, Math.max(0, cut));
  const wanted = path.slice(cut + 1);
  for (let offset = 0; ; offset += PAGE) {
    const entries = (await artifactManager.list_files({
      artifact_id: artifactId,
      ...(version ? { version } : {}),
      ...(folder ? { dir_path: folder } : {}),
      limit: PAGE,
      offset,
      _rkwargs: true,
    })) ?? [];
    const size = entries.find(({ name, type }) => name === wanted && type !== 'directory')?.size;
    if (typeof size === 'number') return size;
    if (entries.length < PAGE) return null;
  }
}
