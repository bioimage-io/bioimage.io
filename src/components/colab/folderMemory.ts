/**
 * Which images of a mounted folder are not uploaded yet, kept in this browser.
 *
 * A mount ends with the page: after a reload the browser gives no access to
 * the folder until the person picks it again. Without this the images that
 * were not uploaded would silently vanish from the list, as if the dataset had
 * lost them. With it they stay listed, and opening one says what to do.
 */

export interface LocalImage {
  stem: string;
  format: string;
}

export interface RememberedFolder {
  name: string;
  /** Images of the folder that are not in the dataset yet. */
  images: LocalImage[];
}

const key = (artifactId: string) => `colab-folder:${artifactId}`;

export function rememberFolder(artifactId: string, folder: RememberedFolder): void {
  try {
    if (folder.images.length === 0) localStorage.removeItem(key(artifactId));
    else localStorage.setItem(key(artifactId), JSON.stringify(folder));
  } catch {
    // Storage full or blocked: only the reminder after a reload is lost.
  }
}

export function recallFolder(artifactId: string): RememberedFolder | null {
  try {
    const folder = JSON.parse(localStorage.getItem(key(artifactId)) || 'null');
    if (typeof folder?.name !== 'string' || !Array.isArray(folder.images)) return null;
    const images = folder.images.filter((i: any) => typeof i?.stem === 'string' && typeof i?.format === 'string');
    return images.length > 0 ? { name: folder.name, images } : null;
  } catch {
    return null;
  }
}

export function forgetFolder(artifactId: string): void {
  try {
    localStorage.removeItem(key(artifactId));
  } catch {
    // Nothing stored, nothing to forget.
  }
}
