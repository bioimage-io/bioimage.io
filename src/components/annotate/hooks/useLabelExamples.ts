import { useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
import { imageSourceRefFor, ImageUrl, LabelExampleWithUrls } from '../../colab/brokerApi';
import { openImageSource } from '../../colab/imageSource';
import { tintInstanceMask } from '../../colab/LabelOverlayPreview';

/** One example as the label panel draws it. */
export interface ExampleView {
  key: string;
  stem: string;
  /** The image, small. Null when it could not be read. */
  imageUrl: string | null;
  /** The saved masks, tinted in the label colour. Null when they could not be read. */
  maskUrl: string | null;
  /** Its pictures are still on their way. */
  loading?: boolean;
}

export type LabelExamplesState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'unavailable'; label?: string }
  | { status: 'ready'; examples: ExampleView[]; label?: string };

/** What was read for an example, before its masks get a colour. */
type ReadExample = Omit<ExampleView, 'maskUrl'> & { mask: HTMLImageElement | null };
type ReadState = Exclude<LabelExamplesState, { status: 'ready' }> | { status: 'ready'; examples: ReadExample[]; label?: string };

/** What was read is shown again for this long. The links to the pictures expire after about an hour. */
const KEEP_MS = 20 * 60 * 1000;

/** Long axis of an example thumbnail, in pixels. The panel is 320 px wide. */
const THUMB_PX = 256;

function loadImg(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

/** One image and its masks. What cannot be read is null, and the rest shows. */
async function readParts(imageUrlOf: () => Promise<ImageUrl>, maskUrlOf: (() => Promise<string>) | null) {
  let imageUrl: string | null = null;
  let close = () => {};
  try {
    const opened = await openImageSource(imageSourceRefFor(await imageUrlOf()));
    close = () => opened.close();
    imageUrl = await opened.displayUrl(THUMB_PX);
  } catch {
    imageUrl = null;
  }
  let mask: HTMLImageElement | null = null;
  try {
    if (maskUrlOf) mask = await loadImg(await maskUrlOf());
  } catch {
    mask = null;
  }
  return { imageUrl, mask, close };
}

/** The same for one annotation outside the list of examples, already in a colour. */
export async function readExample(
  imageUrlOf: () => Promise<ImageUrl>,
  maskUrlOf: (() => Promise<string>) | null,
  colour: string,
): Promise<{ imageUrl: string | null; maskUrl: string | null; close: () => void }> {
  const { imageUrl, mask, close } = await readParts(imageUrlOf, maskUrlOf);
  let maskUrl: string | null = null;
  try {
    if (mask) maskUrl = tintInstanceMask(mask, colour);
  } catch {
    // The image shows without its masks.
  }
  return { imageUrl, maskUrl, close };
}

/**
 * The examples the dataset owner marked for one label, ready to draw: the
 * image and the saved masks tinted in the label colour.
 *
 * Fetched when a label is shown, and kept for a while: people switch between
 * labels all the time. An example whose pictures are not
 * there yet is marked as loading. A broker without examples (before 0.14.0), or a caller without
 * annotator access, gives `unavailable`, which the panel leaves out rather
 * than reporting as an error: the examples are a help, not the task.
 */
export function useLabelExamples(
  service:
    | {
        getLabelExampleUrls: (label: string) => Promise<LabelExampleWithUrls[]>;
        getImageUrl: (stem: string) => Promise<ImageUrl>;
      }
    | null
    | undefined,
  labelName: string | null | undefined,
  colour: string,
): LabelExamplesState {
  const [state, setState] = useState<ReadState>({ status: 'idle' });
  // What was read completely. A label with a gap or without examples is read
  // again next time.
  const kept = useRef(new Map<string, { examples: ReadExample[]; at: number; close: () => void }>());

  useEffect(() => {
    const all = kept.current;
    return () => {
      all.forEach((k) => k.close());
      all.clear();
    };
  }, [service]);

  useEffect(() => {
    if (!service || !labelName) {
      setState({ status: 'idle' });
      return;
    }
    const known = kept.current.get(labelName);
    if (known && Date.now() - known.at < KEEP_MS) {
      setState({ status: 'ready', examples: known.examples, label: labelName });
      return;
    }
    known?.close();
    kept.current.delete(labelName);
    const at = Date.now();
    let active = true;
    let closers: Array<() => void> = [];
    setState({ status: 'loading' });
    (async () => {
      let list: LabelExampleWithUrls[];
      try {
        list = (await service.getLabelExampleUrls(labelName)) ?? [];
      } catch {
        if (active) setState({ status: 'unavailable', label: labelName });
        return;
      }
      const views = list.map((e): ReadExample => ({
        key: `${e.user_folder ?? ''}/${e.stem}/${e.timestamp}`, stem: e.stem, imageUrl: null, mask: null, loading: true,
      }));
      const show = () => { if (active) setState({ status: 'ready', examples: [...views], label: labelName }); };
      show();
      await Promise.all(list.map(async (e, i) => {
        const { imageUrl, mask, close } = await readParts(() => service.getImageUrl(e.stem), async () => e.png_read_url);
        // Cleanup may already have run while this was opening: close it
        // now, since the closers list has been drained.
        if (!active) { close(); return; }
        closers.push(close);
        views[i] = { key: views[i].key, stem: e.stem, imageUrl, mask };
        show();
      }));
      if (active && views.length > 0 && views.every((v) => v.imageUrl && v.mask)) {
        const mine = closers;
        closers = [];
        kept.current.set(labelName, { examples: views, at, close: () => mine.forEach((c) => c()) });
      }
    })();
    return () => {
      active = false;
      closers.forEach((c) => c());
    };
  }, [service, labelName]);

  // Apart from the reading, so that a colour picked by the user repaints the
  // masks without fetching anything again. Deferred, since a colour picker
  // sends many values while it is dragged.
  const shownColour = useDeferredValue(colour);
  return useMemo<LabelExamplesState>(() => {
    if (state.status !== 'ready') return state;
    return {
      ...state,
      examples: state.examples.map(({ mask, ...example }) => {
        let maskUrl: string | null = null;
        try {
          if (mask) maskUrl = tintInstanceMask(mask, shownColour);
        } catch {
          // The example shows without its masks.
        }
        return { ...example, maskUrl };
      }),
    };
  }, [state, shownColour]);
}
