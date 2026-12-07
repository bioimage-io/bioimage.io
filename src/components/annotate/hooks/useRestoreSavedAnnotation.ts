import { useCallback, useRef, MutableRefObject } from 'react';
import VectorSource from 'ol/source/Vector';
import { importGeoJSON } from '../exportAnnotation';
import { Label, useAnnotationStore } from '../../../store/annotationStore';

/**
 * Put the caller's own saved annotation for (label, stem) back on the canvas.
 *
 * WHY THIS IS A HOOK AND NOT A CALLBACK INSIDE THE PAGE.
 *
 * The returned callback's IDENTITY is load-bearing. The page's image loader
 * depends on it, and the effect that picks an image when there is no `image=`
 * parameter depends on the loader. That effect only marks itself done once an
 * image has finished opening, so anything that gives it a new identity
 * mid-load makes it fire again, pick a different image at random, and abandon
 * the first fetch. On a whole slide that fetch is seconds long, which is the
 * case this work exists for.
 *
 * The active label is therefore read through a ref rather than captured, and
 * is deliberately NOT a dependency. Encapsulating that here means the rule
 * lives next to the reason for it, and means it can be tested: see
 * `useRestoreSavedAnnotation.test.ts`, which asserts the identity survives a
 * label change and that the label actually used is the current one.
 */

/** Only the part of the annotation service this needs. */
interface AnnotationUrlSource {
  getMyAnnotationUrl: (stem: string) => Promise<{ exists?: boolean; geojson_read_url: string } | null>;
}

type AddBanner = (message: string, kind: 'info' | 'warning', timeoutMs: number, detail?: string) => void;

interface Options {
  service: AnnotationUrlSource | null;
  /** Resolves once the drawing layer exists, or null if it never does. */
  waitForVectorSource: (timeoutMs?: number) => Promise<VectorSource | null>;
  addBanner: AddBanner;
  /**
   * The label a restored feature is stamped with. Read through a ref, so a
   * label arriving while an image is opening does not rebuild the callback.
   */
  activeLabel: Label | null;
  /** The page's image-load generation counter, for abandoning a stale load. */
  imageLoadSeqRef: MutableRefObject<number>;
  /** Cleared on a successful restore: restored work is not unsaved work. */
  hasUnsavedRef: MutableRefObject<boolean>;
}

export const useRestoreSavedAnnotation = ({
  service,
  waitForVectorSource,
  addBanner,
  activeLabel,
  imageLoadSeqRef,
  hasUnsavedRef,
}: Options) => {
  // Written on every render, read at call time, so the callback always stamps
  // the CURRENT label without depending on it.
  const activeLabelRef = useRef(activeLabel);
  activeLabelRef.current = activeLabel;

  return useCallback(
    async (stem: string, imageHeightPx: number, mySeq: number) => {
      if (!service) {
        console.warn('[AnnotatePage] restore skipped: no annotation service yet');
        return;
      }
      try {
        const saved = await service.getMyAnnotationUrl(stem);
        if (mySeq !== imageLoadSeqRef.current) return;
        if (!saved || !saved.exists) {
          console.log('[AnnotatePage] No saved annotation of yours for', stem);
          return;
        }

        const res = await fetch(saved.geojson_read_url);
        if (!res.ok) throw new Error(`HTTP ${res.status} reading the saved annotation`);
        const data = await res.json();
        if (mySeq !== imageLoadSeqRef.current) return;

        const vs = await waitForVectorSource();
        if (mySeq !== imageLoadSeqRef.current) return;
        if (!vs) throw new Error('the annotation canvas never became ready');
        vs.clear();
        // No overlap trimming: this has to reproduce what was stored, not
        // re-resolve it like a fresh draw would. With trimming on, reloading
        // and saving rewrites the user's masks a little on every cycle.
        importGeoJSON(vs, data, imageHeightPx, activeLabelRef.current, { trimOverlaps: false });
        // The restored state is the baseline, so an undo must not be able to
        // step back past it into the empty canvas, and it is not unsaved work.
        useAnnotationStore.setState({ undoStack: [], canUndo: false });
        hasUnsavedRef.current = false;
        const count = vs.getFeatures().length;
        console.log('[AnnotatePage] Restored', count, 'saved masks for', stem);
        addBanner(
          `Loaded your saved annotation for this image (${count} mask${count === 1 ? '' : 's'}). Saving replaces it.`,
          'info',
          8000,
        );
      } catch (err: any) {
        const detail = err?.message || String(err);
        console.error('[AnnotatePage] restoreSavedAnnotation failed:', detail);
        if (mySeq !== imageLoadSeqRef.current) return;
        addBanner(
          'Could not load your saved annotation for this image. It is still stored, but it is not shown here, and saving now would replace it.',
          'warning',
          0,
          detail,
        );
      }
    },
    // `activeLabel` is deliberately ABSENT, and that is the whole point of
    // this hook. Listing it here puts this callback, and the image loader
    // with it, in the no-deep-link effect's dependencies, so a label arriving
    // mid-load re-picks and re-fetches the image. The refs are refs and so
    // are stable by construction.
    [service, waitForVectorSource, addBanner, imageLoadSeqRef, hasUnsavedRef],
  );
};

export default useRestoreSavedAnnotation;
