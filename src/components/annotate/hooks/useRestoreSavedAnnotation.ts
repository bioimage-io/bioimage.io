import { useCallback, useRef, MutableRefObject } from 'react';
import VectorSource from 'ol/source/Vector';
import { importGeoJSON } from '../exportAnnotation';
import { Label } from '../../../store/annotationStore';
import type { BannerAction } from '../FloatingBanners';
import { labelSnapshot } from '../perLabelSave';
import { addStoredMasks, StoredLabel } from '../savedMasks';
import { isPermissionRefusal, withRetry } from '../../colab/brokerApi';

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

type AddBanner = (message: string, kind: 'info' | 'warning', timeoutMs: number, detail?: string, action?: BannerAction) => number | void;

export interface Options {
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
  /** Left as it was by a restore: restored work is not unsaved work. */
  hasUnsavedRef: MutableRefObject<boolean>;
  /**
   * Filled with a snapshot of each label READ for the image, so Save rewrites
   * only labels that changed. Nothing saved, and an explicit empty save, are
   * both an empty snapshot. A label that is absent was not read, so Save must
   * not replace what is stored for it without asking.
   *
   * A new map is made for every image, and by the page after a save. A read
   * that ends after its map was replaced is dropped.
   */
  restoredRef?: MutableRefObject<Map<string, string>>;
  /** The banner of a failed read, so it does not outlive its image. */
  failureBannerRef?: MutableRefObject<number | null>;
  /** What "Try again" does: call the returned callback with `missingOnly`. */
  retryRef?: MutableRefObject<() => void>;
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
  failureBannerRef,
  retryRef,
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
    async (stem: string, imageHeightPx: number, mySeq: number, missingOnly = false) => {
      if (!service) {
        console.warn('[AnnotatePage] restore skipped: no annotation service yet');
        return;
      }
      const read = missingOnly && restoredRef ? restoredRef.current : new Map<string, string>();
      if (restoredRef) restoredRef.current = read;
      const stale = () => mySeq !== imageLoadSeqRef.current || (!!restoredRef && restoredRef.current !== read);
      try {
        let discovered: Label[] | void = undefined;
        if (waitForLabelsRef.current) {
          discovered = await Promise.race([
            waitForLabelsRef.current(),
            new Promise<void>((r) => setTimeout(r, 10_000)),
          ]);
          if (stale()) return;
        }
        // The labels discovery handed over win over the props: the page may
        // not have re-rendered since discovery wrote them.
        const active = activeLabelRef.current;
        const known = discovered && discovered.length > 0 ? discovered : labelsRef.current ?? [];
        const all = (known.length > 0 ? known : active ? [active] : []).filter((label) => !read.has(label.id));
        // One read per label, in parallel. A label with nothing saved is null.
        // One failed label must not hide the masks of the others.
        const failed: { label: Label; error: any }[] = [];
        const found = await Promise.all(
          all.map(async (label) => {
            try {
              // The service tries this call three times itself.
              const saved = await service.getMyAnnotationUrl(stem, label.id);
              if (!saved || !saved.exists) return { label, data: null };
              const data = await withRetry(async () => {
                const res = await fetch(saved.geojson_read_url);
                if (!res.ok) throw new Error(`HTTP ${res.status} reading the saved annotation for ${label.name}`);
                const body = await res.json();
                if (!Array.isArray(body?.features)) throw new Error('the stored file is not an annotation');
                return body;
              });
              return { label, data };
            } catch (error) {
              failed.push({ label, error });
              return null;
            }
          }),
        );
        if (stale()) return;

        const answered = found.filter((f): f is { label: Label; data: any } => !!f);
        const restored = answered.filter((f) => f.data);
        if (restored.length > 0) {
          const vs = await waitForVectorSource();
          if (stale()) return;
          if (!vs) throw new Error('the annotation canvas never became ready');
          // Putting stored masks back is not unsaved work. Masks drawn before
          // this, after a first try that failed, still are.
          const hadUnsaved = hasUnsavedRef.current;
          let count = 0;
          const back: StoredLabel[] = [];
          const snapshots = new Map<string, string>();
          for (const { label, data } of restored) {
            // An explicit empty save ("none of this label in this image") has
            // no features, and importGeoJSON refuses an empty file.
            const stored = new VectorSource();
            if (data.features.length > 0) {
              try {
                // No overlap trimming among the stored masks: this has to
                // reproduce what was stored, not re-resolve it like a fresh
                // draw would. With trimming on, reloading and saving rewrites
                // the user's masks a little on every cycle. Each label's
                // features are stamped with THAT label, not the active one.
                importGeoJSON(stored, data, imageHeightPx, label, { trimOverlaps: false });
              } catch (error) {
                failed.push({ label, error });
                continue;
              }
            }
            const features = stored.getFeatures();
            back.push({ labelId: label.id, masks: stored });
            snapshots.set(label.id, labelSnapshot(features));
            count += features.length;
          }
          const gaveWay = addStoredMasks(vs, back);
          // Only now, or a label that was not placed would count as shown.
          snapshots.forEach((snapshot, id) => read.set(id, snapshot));
          hasUnsavedRef.current = hadUnsaved;
          const shown = restored.filter((r) => read.has(r.label.id));
          if (shown.length > 0) {
            console.log('[AnnotatePage] Restored', count, 'saved masks for', stem, 'across', shown.length, 'label(s)');
            const which = shown.map((r) => r.label.name).join(', ');
            addBanner(
              `Loaded your saved annotation for this image (${count} mask${count === 1 ? '' : 's'}: ${which}). Saving replaces it.`,
              'info',
              8000,
            );
            if (gaveWay > 0) {
              addBanner(
                `${gaveWay} of the masks you added since overlapped your saved ones and ${gaveWay === 1 ? 'was' : 'were'} cut or removed. Press Ctrl+Z to keep yours instead.`,
                'warning',
                20000,
              );
            }
          }
        } else if (failed.length === 0) {
          console.log('[AnnotatePage] No saved annotation of yours for', stem);
        }
        for (const { label, data } of answered) if (!data) read.set(label.id, '');

        if (failed.length > 0) {
          throw Object.assign(
            new Error(failed.map(({ label, error }) => `${label.name}: ${error?.message || String(error)}`).join('\n')),
            { labels: failed.map(({ label }) => label.name) },
          );
        }
      } catch (err: any) {
        const detail = err?.message || String(err);
        if (isPermissionRefusal(detail)) {
          // The normal answer to a visitor who may look but not annotate, so
          // there is no annotation of theirs to miss, and no fault to log.
          console.info('[AnnotatePage] no saved annotation to restore: this visitor may not annotate here');
          if (stale() || toldForRef.current === service) return;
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
        if (stale()) return;
        const which = Array.isArray(err?.labels) ? ` for ${err.labels.join(', ')}` : '';
        const bannerId = addBanner(
          `Could not load saved masks${which} on this image. Anything you saved before is still stored.`,
          'warning',
          0,
          detail,
          retryRef ? { label: 'Try again', onClick: () => retryRef.current() } : undefined,
        );
        if (failureBannerRef && typeof bannerId === 'number') failureBannerRef.current = bannerId;
      }
    },
    // `activeLabel` is deliberately ABSENT, and that is the whole point of
    // this hook. Listing it here puts this callback, and the image loader
    // with it, in the no-deep-link effect's dependencies, so a label arriving
    // mid-load re-picks and re-fetches the image. The refs are refs and so
    // are stable by construction.
    [service, waitForVectorSource, addBanner, imageLoadSeqRef, hasUnsavedRef, restoredRef, failureBannerRef, retryRef],
  );
};

export default useRestoreSavedAnnotation;
