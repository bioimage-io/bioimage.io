import { useCallback, useRef, MutableRefObject } from 'react';
import VectorSource from 'ol/source/Vector';
import { importGeoJSON } from '../exportAnnotation';
import { Label, useAnnotationStore } from '../../../store/annotationStore';
import { groupByLabel, labelSnapshot } from '../perLabelSave';
import { isPermissionRefusal } from '../../colab/brokerApi';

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
  getMyAnnotationUrl: (
    stem: string,
    label?: string,
  ) => Promise<{ exists?: boolean; geojson_read_url: string } | null>;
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
  /**
   * Every label of the dataset. Annotation is per image, so a restore loads
   * the caller's latest save of EACH label for the image, each feature stamped
   * with its own label. Read through a ref for the same reason as activeLabel.
   * Empty or absent: only the active label is restored.
   */
  labels?: Label[];
  /**
   * Resolves once the dataset's labels are known (discovery finished or
   * failed). An image can open before discovery answers, and restoring then
   * would load only the label in the URL. Waited for at most 10 s.
   */
  waitForLabels?: () => Promise<Label[] | void>;
  /** The page's image-load generation counter, for abandoning a stale load. */
  imageLoadSeqRef: MutableRefObject<number>;
  /** Cleared on a successful restore: restored work is not unsaved work. */
  hasUnsavedRef: MutableRefObject<boolean>;
  /**
   * Filled with a snapshot of each label restored for the image (reset at
   * the start of every restore), so Save rewrites only labels that changed.
   * An explicit empty save is recorded as an empty snapshot.
   */
  restoredRef?: MutableRefObject<Map<string, string>>;
}

export const useRestoreSavedAnnotation = ({
  service,
  waitForVectorSource,
  addBanner,
  activeLabel,
  labels,
  waitForLabels,
  imageLoadSeqRef,
  hasUnsavedRef,
  restoredRef,
}: Options) => {
  const waitForLabelsRef = useRef(waitForLabels);
  waitForLabelsRef.current = waitForLabels;
  const labelsRef = useRef(labels);
  labelsRef.current = labels;
  // Written on every render, read at call time, so the callback always stamps
  // the CURRENT label without depending on it.
  const activeLabelRef = useRef(activeLabel);
  activeLabelRef.current = activeLabel;

  // Said once per dataset, not again on every image.
  const toldForRef = useRef<AnnotationUrlSource | null>(null);

  return useCallback(
    async (stem: string, imageHeightPx: number, mySeq: number) => {
      if (!service) {
        console.warn('[AnnotatePage] restore skipped: no annotation service yet');
        return;
      }
      if (restoredRef) restoredRef.current = new Map();
      try {
        let discovered: Label[] | void = undefined;
        if (waitForLabelsRef.current) {
          discovered = await Promise.race([
            waitForLabelsRef.current(),
            new Promise<void>((r) => setTimeout(r, 10_000)),
          ]);
          if (mySeq !== imageLoadSeqRef.current) return;
        }
        // The labels discovery handed over win over the props: the page may
        // not have re-rendered since discovery wrote them.
        const active = activeLabelRef.current;
        const known = discovered && discovered.length > 0 ? discovered : labelsRef.current ?? [];
        const all = known.length > 0 ? known : active ? [active] : [];
        // One read per label, in parallel. A label with nothing saved is null.
        const found = await Promise.all(
          all.map(async (label) => {
            const saved = await service.getMyAnnotationUrl(stem, label.id);
            if (!saved || !saved.exists) return null;
            const res = await fetch(saved.geojson_read_url);
            if (!res.ok) throw new Error(`HTTP ${res.status} reading the saved annotation for ${label.name}`);
            return { label, data: await res.json() };
          }),
        );
        if (mySeq !== imageLoadSeqRef.current) return;
        const restored = found.filter((f): f is { label: Label; data: any } => !!f);
        if (restored.length === 0) {
          console.log('[AnnotatePage] No saved annotation of yours for', stem);
          return;
        }

        const vs = await waitForVectorSource();
        if (mySeq !== imageLoadSeqRef.current) return;
        if (!vs) throw new Error('the annotation canvas never became ready');
        vs.clear();
        // No overlap trimming: this has to reproduce what was stored, not
        // re-resolve it like a fresh draw would. With trimming on, reloading
        // and saving rewrites the user's masks a little on every cycle. Each
        // label's features are stamped with THAT label, not the active one.
        for (const { label, data } of restored) {
          // An explicit empty save ("none of this label in this image") has
          // no features, and importGeoJSON refuses an empty file.
          if (!Array.isArray(data?.features) || data.features.length === 0) continue;
          importGeoJSON(vs, data, imageHeightPx, label, { trimOverlaps: false });
        }
        // The restored state is the baseline, so an undo must not be able to
        // step back past it into the empty canvas, and it is not unsaved work.
        useAnnotationStore.setState({ undoStack: [], canUndo: false });
        hasUnsavedRef.current = false;
        if (restoredRef) {
          const byLabel = groupByLabel(vs.getFeatures(), active?.id ?? '');
          const map = new Map<string, string>();
          for (const { label } of restored) map.set(label.id, labelSnapshot(byLabel.get(label.id) ?? []));
          restoredRef.current = map;
        }
        const count = vs.getFeatures().length;
        console.log('[AnnotatePage] Restored', count, 'saved masks for', stem, 'across', restored.length, 'label(s)');
        const which = restored.map((r) => r.label.name).join(', ');
        addBanner(
          `Loaded your saved annotation for this image (${count} mask${count === 1 ? '' : 's'}: ${which}). Saving replaces it.`,
          'info',
          8000,
        );
      } catch (err: any) {
        const detail = err?.message || String(err);
        if (isPermissionRefusal(detail)) {
          // The normal answer to a visitor who may look but not annotate, so
          // there is no annotation of theirs to miss, and no fault to log.
          console.info('[AnnotatePage] no saved annotation to restore: this visitor may not annotate here');
          if (mySeq !== imageLoadSeqRef.current || toldForRef.current === service) return;
          toldForRef.current = service;
          addBanner(
            detail.includes("User 'anonymous'")
              ? 'You can look at this dataset. Log in to save annotations.'
              : 'You can look at this dataset, but your account cannot save annotations to it.',
            'info',
            8000,
          );
          return;
        }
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
    [service, waitForVectorSource, addBanner, imageLoadSeqRef, hasUnsavedRef, restoredRef],
  );
};

export default useRestoreSavedAnnotation;
