import { useEffect, useState } from 'react';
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
}

export type LabelExamplesState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'unavailable'; label?: string }
  | { status: 'ready'; examples: ExampleView[]; label?: string };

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

/**
 * The examples the dataset owner marked for one label, ready to draw: the
 * image and the saved masks tinted in the label colour.
 *
 * Fetched when the label changes, so switching labels shows that label's
 * examples. A broker without examples (before 0.14.0), or a caller without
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
  const [state, setState] = useState<LabelExamplesState>({ status: 'idle' });

  useEffect(() => {
    if (!service || !labelName) {
      setState({ status: 'idle' });
      return;
    }
    let active = true;
    const closers: Array<() => void> = [];
    setState({ status: 'loading' });
    (async () => {
      let list: LabelExampleWithUrls[];
      try {
        list = await service.getLabelExampleUrls(labelName);
      } catch {
        if (active) setState({ status: 'unavailable', label: labelName });
        return;
      }
      const views = await Promise.all(
        (list ?? []).map(async (e): Promise<ExampleView> => {
          let imageUrl: string | null = null;
          let maskUrl: string | null = null;
          try {
            const opened = await openImageSource(imageSourceRefFor(await service.getImageUrl(e.stem)));
            // Cleanup may already have run while this was opening: close it
            // now, since the closers list has been drained.
            if (!active) {
              opened.close();
            } else {
              closers.push(() => opened.close());
              imageUrl = await opened.displayUrl(THUMB_PX);
            }
          } catch {
            imageUrl = null;
          }
          try {
            maskUrl = tintInstanceMask(await loadImg(e.png_read_url), colour);
          } catch {
            maskUrl = null;
          }
          return { key: `${e.user_folder ?? ''}/${e.stem}/${e.timestamp}`, stem: e.stem, imageUrl, maskUrl };
        }),
      );
      if (active) setState({ status: 'ready', examples: views, label: labelName });
    })();
    return () => {
      active = false;
      closers.forEach((c) => c());
    };
  }, [service, labelName, colour]);

  return state;
}
