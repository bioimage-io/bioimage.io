import React, { useCallback, useRef, useState, MutableRefObject } from 'react';
import { Label } from '../../../store/annotationStore';
import ConfirmDialog from '../ConfirmDialog';
import { findHiddenSaves, HiddenSaves, replaceQuestion } from '../savedMasks';
import { Options as RestoreOptions, useRestoreSavedAnnotation } from './useRestoreSavedAnnotation';

interface Options extends Omit<RestoreOptions, 'restoredRef' | 'failureBannerRef' | 'retryRef'> {
  removeBanner: (id: number) => void;
  /** The image on the canvas, or null while none has opened. */
  image: { stem: string; height: number } | null;
  setLoading: (loading: boolean) => void;
  /** Read when used, since both are made after this hook. */
  pageRef: MutableRefObject<{
    /** Open the current image again. */
    reopen: () => void;
    /** Save, having agreed that these labels are replaced. */
    save: (agreed: string[]) => void;
  }>;
}

/**
 * The caller's stored masks of the open image: showing them, trying again what
 * could not be read, and asking before a save replaces any the page does not
 * show.
 */
export function useSavedMasks({ removeBanner, image, setLoading, pageRef, ...options }: Options) {
  const { service, labels, imageLoadSeqRef } = options;
  // What was read for each label. See `restoredRef` in the restore hook.
  const readRef = useRef<Map<string, string>>(new Map());
  const failureBannerRef = useRef<number | null>(null);
  const retryRef = useRef<() => void>(() => {});
  const [asked, setAsked] = useState<HiddenSaves | null>(null);
  const restore = useRestoreSavedAnnotation({ ...options, restoredRef: readRef, failureBannerRef, retryRef });

  const hideFailure = useCallback(() => {
    if (failureBannerRef.current !== null) removeBanner(failureBannerRef.current);
    failureBannerRef.current = null;
  }, [removeBanner]);

  /** Another image has opened. */
  const forget = useCallback(() => {
    readRef.current = new Map();
    hideFailure();
  }, [hideFailure]);

  /** A save is done. What was written is in `readRef`, and a read that still
   *  runs is about what was there before, so it is dropped with the old map. */
  const saved = useCallback(() => {
    readRef.current = new Map(readRef.current);
    hideFailure();
  }, [hideFailure]);

  retryRef.current = async () => {
    // Without the image there is no size to place the masks by.
    if (!image) { pageRef.current.reopen(); return; }
    const mySeq = imageLoadSeqRef.current;
    hideFailure();
    // Covers the page as on the first read, so nothing is drawn meanwhile.
    setLoading(true);
    try {
      await restore(image.stem, image.height, mySeq, true);
    } finally {
      if (mySeq === imageLoadSeqRef.current) setLoading(false);
    }
  };

  /** Whether these labels may be written now. If not, the user is asked. */
  const mayWrite = async (stem: string, toWrite: string[], agreed: string[]): Promise<boolean> => {
    if (!service) return false;
    const open = toWrite.filter((label) => !agreed.includes(label));
    const hidden = await findHiddenSaves(open, readRef.current, (label) => service.getMyAnnotationUrl(stem, label));
    if (hidden.stored.length + hidden.unknown.length === 0) return true;
    setAsked({ stored: [...hidden.stored, ...agreed], unknown: hidden.unknown });
    return false;
  };

  const nameOf = (id: string) => labels?.find((l: Label) => l.id === id)?.name ?? id;
  const dialog = asked && (
    <ConfirmDialog
      open
      title="Replace your saved masks?"
      message={replaceQuestion(asked, nameOf) ?? ''}
      confirmLabel="Save and replace"
      onConfirm={() => { setAsked(null); pageRef.current.save([...asked.stored, ...asked.unknown]); }}
      onCancel={() => setAsked(null)}
      other={{ label: 'Load saved masks', onClick: () => { setAsked(null); retryRef.current(); } }}
    />
  );

  return { readRef, restore, forget, saved, hideFailure, mayWrite, dialog };
}
