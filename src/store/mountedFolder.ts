import { create } from 'zustand';
import type { LocalImage } from '../components/colab/folderMemory';

/**
 * The folder mounted in this tab, above the pages that use it.
 *
 * A provider opens an image to annotate it, and the annotate page replaces the
 * dataset page. The folder has to stay readable meanwhile, for that provider's
 * next image and for everybody who asks for one that is not uploaded yet. It
 * lives as long as the Python kernel that reads it, see `WaitingImagesShare`.
 */
export interface MountedFolder {
  artifactId: string;
  name: string;
  /** The service in the kernel: `list_local_images`, `upload_image`. */
  service: any;
  images: LocalImage[];
}

export interface UploadedImage {
  artifactId: string;
  stem: string;
  /** The stored file name, which the upload chooses. */
  name: string;
}

interface State {
  folder: MountedFolder | null;
  /** In the folder and not in the dataset. Null until the dataset's own images are known. */
  waiting: LocalImage[] | null;
  /** The annotation service knows the waiting images, so annotators can ask for one. */
  shared: boolean;
}

const EMPTY: State = { folder: null, waiting: null, shared: false };

export const useMountedFolder = create<State>(() => EMPTY);

export const holdFolder = (folder: MountedFolder) => useMountedFolder.setState({ ...EMPTY, folder });
export const releaseFolder = () => useMountedFolder.setState(EMPTY);
export const setShared = (shared: boolean) => useMountedFolder.setState({ shared });

/** The mounted folder of this dataset, or null. */
export const folderOf = (artifactId: string): MountedFolder | null => {
  const { folder } = useMountedFolder.getState();
  return folder?.artifactId === artifactId ? folder : null;
};

export function setWaiting(artifactId: string, waiting: LocalImage[]): void {
  if (folderOf(artifactId)) useMountedFolder.setState({ waiting });
}

const listeners = new Set<(image: UploadedImage) => void>();
/** Called for every image uploaded from the folder, whoever asked for it. */
export function onUploaded(listener: (image: UploadedImage) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const running = new Map<string, Promise<UploadedImage>>();

let mounts = 0;
let lastPath: string | null = null;

/**
 * A place in the kernel's file system for the next folder, never used before.
 *
 * The service of a folder reads whatever is at its path when a call arrives.
 * With one path for all folders, a late call for one dataset would read the
 * folder of the next, and store a picture of the wrong dataset under a name
 * both have.
 *
 * `old` is the path before. It has to be unmounted FIRST: the kernel reads all
 * its folders again when it takes a new one, and an old one that was deleted or
 * renamed meanwhile would make every later mount fail. An upload that has
 * not read its file yet then fails, and the image stays "not uploaded".
 */
export function nextMountPath(): { path: string; old: string | null } {
  const old = lastPath;
  mounts += 1;
  lastPath = `/mnt-${mounts}`;
  return { path: lastPath, old };
}

/**
 * Uploads one image of the folder. Two people may want the same one at the
 * same time, the provider here and an annotator elsewhere: that is one upload.
 */
export function uploadFromFolder(artifactId: string, item: LocalImage): Promise<UploadedImage> {
  const key = `${artifactId}/${item.stem}`;
  const already = running.get(key);
  if (already) return already;
  const upload = (async () => {
    const folder = folderOf(artifactId);
    if (!folder) throw new Error('The folder is not mounted.');
    const result = await folder.service.upload_image(`${item.stem}.${item.format}`);
    // It answers instead of raising when it could not read or send the file.
    if (!result?.uploaded) throw new Error(result?.error || 'the file could not be read or sent');
    // The stored name comes from the service: the upload transcodes to
    // OME-TIFF, so the extension is not the local one.
    const image = { artifactId, stem: item.stem, name: result.name || `${item.stem}.tif` };
    if (folderOf(artifactId)) {
      useMountedFolder.setState((s) => ({ waiting: s.waiting && s.waiting.filter((i) => i.stem !== item.stem) }));
    }
    listeners.forEach((l) => l(image));
    return image;
  })().finally(() => running.delete(key));
  running.set(key, upload);
  return upload;
}
