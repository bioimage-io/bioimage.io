// Dropping images, or a folder of them, onto the dataset page.
//
// A drop COPIES files into the dataset, the same as "Add images": it goes
// through the same presigned upload and the same extension filter. It is not
// a mount, which keeps a live handle on a folder.

import { useEffect, useRef, useState } from 'react';

/** True for a drag that carries files, not text or a link from the page. */
export function isFileDrag(dt: DataTransfer | null | undefined): boolean {
  return !!dt && Array.from(dt.types || []).includes('Files');
}

/** The subset of the File System Entry API a drop hands over. */
interface Entry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (ok: (f: File) => void, fail: (e: unknown) => void) => void;
  createReader?: () => { readEntries: (ok: (es: Entry[]) => void, fail: (e: unknown) => void) => void };
}

const hidden = (name: string) => name.startsWith('.');

async function walk(entry: Entry, out: File[]): Promise<void> {
  if (hidden(entry.name)) return;
  if (entry.isFile && entry.file) {
    out.push(await new Promise<File>((ok, fail) => entry.file!(ok, fail)));
    return;
  }
  if (entry.isDirectory && entry.createReader) {
    const reader = entry.createReader();
    // readEntries answers in batches (100 in Chromium) and an empty batch
    // means the end, so one call would silently drop the rest of a big folder.
    for (;;) {
      const batch = await new Promise<Entry[]>((ok, fail) => reader.readEntries(ok, fail));
      if (batch.length === 0) break;
      for (const child of batch) await walk(child, out);
    }
  }
}

/**
 * Every file in a drop, with folders walked. Entries are taken synchronously,
 * before the first await, because a DataTransfer is emptied once the drop
 * event returns.
 */
export async function filesFromDrop(dt: DataTransfer): Promise<File[]> {
  const items = Array.from(dt.items || []);
  const entries = items
    .filter((item) => item.kind === 'file')
    .map((item) => (item as DataTransferItem & { webkitGetAsEntry?: () => Entry | null }).webkitGetAsEntry?.() ?? null);
  if (entries.length === 0 || entries.some((e) => e === null)) {
    return Array.from(dt.files || []).filter((f) => !hidden(f.name));
  }
  const out: File[] = [];
  for (const entry of entries as Entry[]) await walk(entry, out);
  return out;
}

/**
 * Listen for files dragged anywhere over the window while `enabled`, and say
 * whether one is over it now. Counting enter and leave is what keeps the
 * overlay from flickering as the pointer crosses child elements.
 *
 * While `blocked`, while not `enabled`, or while any dialog is open, a drop is
 * swallowed and ignored: no overlay, no files handed over. Swallowed, not
 * left alone: a file drop nobody prevents makes the browser open the file in
 * place of the page, so the listeners stay on whether or not drops are taken.
 */
export function useFileDrop(enabled: boolean, onFiles: (files: File[]) => void, blocked = false): boolean {
  const [dragging, setDragging] = useState(false);
  const depth = useRef(0);
  const onFilesRef = useRef(onFiles);
  onFilesRef.current = onFiles;
  const blockedRef = useRef(blocked);
  blockedRef.current = blocked;
  // A dialog in front of the page, the caller's or any other: files dropped on
  // it are not meant for the dataset behind it. The drop is still swallowed,
  // so the browser does not navigate away to the file.
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const isBlocked = () =>
    !enabledRef.current ||
    blockedRef.current ||
    !!document.querySelector('[role="dialog"], [role="alertdialog"], [aria-modal="true"]');

  useEffect(() => {
    if (!enabled) {
      depth.current = 0;
      setDragging(false);
    }
  }, [enabled]);

  useEffect(() => {
    const enter = (e: DragEvent) => {
      if (!isFileDrag(e.dataTransfer)) return;
      e.preventDefault();
      if (isBlocked()) return;
      depth.current += 1;
      setDragging(true);
    };
    const over = (e: DragEvent) => {
      if (!isFileDrag(e.dataTransfer)) return;
      // Without this the browser opens the dropped file in the tab.
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = isBlocked() ? 'none' : 'copy';
    };
    const leave = (e: DragEvent) => {
      if (!isFileDrag(e.dataTransfer)) return;
      depth.current = Math.max(0, depth.current - 1);
      if (depth.current === 0) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      if (!isFileDrag(e.dataTransfer)) return;
      e.preventDefault();
      depth.current = 0;
      setDragging(false);
      if (isBlocked()) return;
      const dt = e.dataTransfer as DataTransfer;
      void filesFromDrop(dt).then((files) => {
        if (files.length > 0) onFilesRef.current(files);
      });
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
    // isBlocked reads refs, so the listeners never need replacing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return dragging;
}
