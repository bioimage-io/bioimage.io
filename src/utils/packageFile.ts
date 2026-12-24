/** The parts of a file on the upload page that decide what is uploaded. */
export interface PackageFile {
  name: string;
  /** What the page has read of it, or what the person has typed since. */
  content?: string | ArrayBuffer;
  /** Changed on the page. */
  edited?: boolean;
  /** Chosen from the disk. */
  file?: Blob;
  /** An entry of a ZIP. */
  handle?: { async(type: 'uint8array'): Promise<Uint8Array> };
}

/**
 * The bytes to upload for a file. The checksum in the manifest is made from the same bytes.
 *
 * An edited file is what the person sees in the editor, also when it is empty. Any other goes
 * exactly as it was given: read as text and written again it would lose a byte order mark, and every
 * letter that is not UTF-8.
 */
export async function bytesToSend(file: PackageFile): Promise<Blob> {
  if (file.edited) {
    if (file.content === undefined) throw new Error(`the edited text of ${file.name} is gone`);
    return new Blob([file.content]);
  }
  // Not read into memory. A request streams it from the disk.
  if (file.file) return file.file;
  if (file.handle) return new Blob([await file.handle.async('uint8array')]);
  if (file.content !== undefined) return new Blob([file.content]);
  throw new Error(`there is nothing to upload for ${file.name}`);
}
