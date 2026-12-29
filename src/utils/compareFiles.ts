import { countLines, diffLines, DiffLine } from './lineDiff';
import { isLargeText, ReviewFile } from './publishReview';

export type Compared = { lines: DiffLine[]; added: number; removed: number } | { failed: true };

/** The text of a file before the publish. */
export type LoadBefore = (path: string) => Promise<string>;

/** Longer than this nobody waits for the review. What is not compared by then says so, and can be asked for. */
const GIVE_UP_AFTER_MS = 30_000;

const within = (ms: number, work: Promise<Compared>): Promise<Compared> => {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<Compared>((resolve) => { timer = setTimeout(() => resolve({ failed: true }), Math.max(0, ms)); });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
};

export async function compareFile(file: ReviewFile, loadBefore: LoadBefore): Promise<Compared> {
  try {
    const before = file.status === 'added' ? '' : await loadBefore(file.path);
    const after = file.after === null ? '' : typeof file.after === 'string' ? file.after : await file.after.text();
    const lines = diffLines(before, after);
    return { lines, ...countLines(lines) };
  } catch (error) {
    console.warn(`${file.path} could not be compared:`, error);
    return { failed: true };
  }
}

/**
 * The lines of every text that changes, except of very large ones. One file after the other: many requests at
 * once would only make each of them slower.
 */
export async function compareFiles(
  files: readonly ReviewFile[], loadBefore: LoadBefore, onProgress: (file: number, of: number) => void,
): Promise<Record<string, Compared>> {
  const texts = files.filter((file) => file.isText && file.status !== 'unchanged' && !isLargeText(file));
  const giveUpAt = Date.now() + GIVE_UP_AFTER_MS;
  const compared: Record<string, Compared> = {};
  for (let i = 0; i < texts.length; i += 1) {
    onProgress(i + 1, texts.length);
    const { path, status } = texts[i];
    const left = giveUpAt - Date.now();
    // A new file needs nothing from the server.
    if (status === 'added') compared[path] = await compareFile(texts[i], loadBefore);
    else compared[path] = left > 0 ? await within(left, compareFile(texts[i], loadBefore)) : { failed: true };
  }
  return compared;
}
