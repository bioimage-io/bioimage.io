import React, { useEffect, useState } from 'react';
import { listAnnotationPairs, withStageRetry } from './datasetApi';
import { hexToRgb } from './labelColours';

/**
 * Tint an instance-mask PNG (instance id packed as `(r << 8) | g`, 0 is
 * background) in one label colour: a translucent fill, and an opaque outline
 * where a pixel borders a different instance or the background, so touching
 * instances of the same label stay apart. Returns a data URL, or null when the
 * pixels cannot be read (a cross-origin image without CORS).
 */
export function tintInstanceMask(img: HTMLImageElement, colour: string): string | null {
  const canvas = document.createElement('canvas');
  canvas.width = img.naturalWidth || img.width;
  canvas.height = img.naturalHeight || img.height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0);
  let data: ImageData;
  try {
    data = ctx.getImageData(0, 0, canvas.width, canvas.height);
  } catch {
    return null;
  }
  const { width: w, height: h } = canvas;
  const px = data.data;
  const ids = new Uint32Array(w * h);
  for (let i = 0, p = 0; i < ids.length; i++, p += 4) ids[i] = (px[p] << 8) | px[p + 1];
  const [r, g, b] = hexToRgb(colour);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const p = i * 4;
      const id = ids[i];
      if (id === 0) {
        px[p + 3] = 0;
        continue;
      }
      const edge =
        (x > 0 && ids[i - 1] !== id) ||
        (x < w - 1 && ids[i + 1] !== id) ||
        (y > 0 && ids[i - w] !== id) ||
        (y < h - 1 && ids[i + w] !== id);
      px[p] = r;
      px[p + 1] = g;
      px[p + 2] = b;
      px[p + 3] = edge ? 255 : 110;
    }
  }
  ctx.putImageData(data, 0, 0);
  return canvas.toDataURL('image/png');
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

export interface LabelOverlayPreviewProps {
  artifactManager: any;
  artifactId: string;
  stem: string;
  imageUrl: string;
  imageLoading?: boolean;
  /** Shown labels in display order, each with its colour. */
  labels: { name: string; colour: string }[];
  /** Bumped by the page to refetch (after a refresh). */
  refreshTick?: number;
}

type LayerState = { status: 'loading' } | { status: 'none' } | { status: 'ready'; url: string };

/**
 * The raw image with the LATEST saved annotation of every shown label laid
 * over it, each label in its own colour. A label with no annotation for this
 * image is listed as such under the image rather than silently missing.
 */
const LabelOverlayPreview: React.FC<LabelOverlayPreviewProps> = ({
  artifactManager,
  artifactId,
  stem,
  imageUrl,
  imageLoading,
  labels,
  refreshTick = 0,
}) => {
  const [layers, setLayers] = useState<Record<string, LayerState>>({});
  const labelKey = labels.map((l) => `${l.name}=${l.colour}`).join('|');

  useEffect(() => {
    let active = true;
    setLayers(Object.fromEntries(labels.map((l) => [l.name, { status: 'loading' } as LayerState])));
    labels.forEach(async ({ name, colour }) => {
      let state: LayerState = { status: 'none' };
      try {
        const pairs = await listAnnotationPairs(artifactManager, artifactId, name, stem);
        // Newest save across every annotator of this label.
        const latest = [...pairs].sort((a, b) => b.timestamp.localeCompare(a.timestamp))[0];
        if (latest) {
          const url: string = await withStageRetry(() =>
            artifactManager.get_file({
              artifact_id: artifactId,
              file_path: latest.pngPath,
              stage: true,
              _rkwargs: true,
            }),
          );
          const tinted = tintInstanceMask(await loadImage(url), colour);
          if (tinted) state = { status: 'ready', url: tinted };
        }
      } catch {
        state = { status: 'none' };
      }
      if (active) setLayers((prev) => ({ ...prev, [name]: state }));
    });
    return () => {
      active = false;
    };
    // labelKey stands in for `labels`, whose identity changes every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [artifactManager, artifactId, stem, labelKey, refreshTick]);

  if (imageLoading || !imageUrl) {
    return (
      <div className="w-full h-full min-h-[300px] flex items-center justify-center bg-black/5 rounded-lg animate-pulse text-sm text-gray-400">
        Loading image...
      </div>
    );
  }

  const missing = labels.filter((l) => layers[l.name]?.status === 'none');
  const loading = labels.some((l) => layers[l.name]?.status === 'loading');

  return (
    <div className="flex flex-col items-center max-w-full max-h-full min-h-0" data-testid="label-overlay-preview">
      <div className="relative inline-block max-w-full max-h-full min-h-0">
        <img src={imageUrl} alt={stem} className="block max-w-full max-h-[56vh] object-contain rounded-lg shadow-lg" />
        {labels.map((l) => {
          const layer = layers[l.name];
          return layer?.status === 'ready' ? (
            <img
              key={l.name}
              src={layer.url}
              alt=""
              aria-hidden
              data-testid={`overlay-${l.name}`}
              className="absolute inset-0 w-full h-full rounded-lg pointer-events-none"
              style={{ imageRendering: 'pixelated' }}
            />
          ) : null;
        })}
      </div>
      {(missing.length > 0 || loading) && (
        <p className="mt-2 text-xs text-gray-500">
          {loading ? 'Loading annotations...' : `Not annotated on this image: ${missing.map((l) => l.name).join(', ')}`}
        </p>
      )}
    </div>
  );
};

export default LabelOverlayPreview;
