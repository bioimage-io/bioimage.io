// Where a dataset's images come from, and a thumbnail of the first one, for
// its card on the dataset list.

import React, { useEffect, useState } from 'react';
import { getImageUrl, imageSourceRefFor } from './brokerApi';
import { pLimit } from './datasetApi';
import type { DatasetImage } from './datasetApi';
import { openImageSource } from './imageSource';

export interface DatasetSources {
  /** Images whose pixels are files in the dataset (uploaded or added). */
  uploaded: number;
  /** Images that are a link to an external OME-Zarr store. */
  linked: number;
  /** The first image by name, for the thumbnail. Null when there is none. */
  firstStem: string | null;
}

/** Count a listing by source. Pure. */
export function sourcesOf(images: readonly Pick<DatasetImage, 'stem' | 'state'>[]): DatasetSources {
  let linked = 0;
  for (const image of images) if (image.state === 'remote') linked += 1;
  return {
    uploaded: images.length - linked,
    linked,
    firstStem: images.length > 0 ? images[0].stem : null,
  };
}

/** Long axis the thumbnail is decoded at: twice its on-screen size, for sharp edges. */
export const THUMB_LONG_AXIS = 112;

/** The thumbnail's size: the long axis at THUMB_LONG_AXIS, never upscaled. Pure. */
export function thumbSize(width: number, height: number): { w: number; h: number } {
  const long = Math.max(width, height, 1);
  const scale = Math.min(1, THUMB_LONG_AXIS / long);
  return { w: Math.max(1, Math.round(width * scale)), h: Math.max(1, Math.round(height * scale)) };
}

/**
 * Stretch a thumbnail's contrast in place, from its 1st to its 99.5th
 * percentile of intensity onto 0..255, when it uses only a narrow part of the
 * range. Microscopy is often dim (a 16-bit stack shown in 8 bits, a dark
 * brightfield), and a near-black tile reads as broken. An image that already
 * spans the range is left exactly as it is. Alpha is untouched. Pure.
 */
export function stretchContrast(rgba: Uint8ClampedArray): void {
  const hist = new Uint32Array(256);
  let n = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    hist[rgba[i]] += 1;
    hist[rgba[i + 1]] += 1;
    hist[rgba[i + 2]] += 1;
    n += 3;
  }
  if (n === 0) return;
  const at = (q: number) => {
    let seen = 0;
    for (let v = 0; v < 256; v += 1) {
      seen += hist[v];
      if (seen >= q * n) return v;
    }
    return 255;
  };
  const lo = at(0.01);
  const hi = at(0.995);
  // Already uses most of the range, or flat: nothing to stretch.
  if (hi - lo >= 200 || hi <= lo) return;
  const scale = 255 / (hi - lo);
  for (let i = 0; i < rgba.length; i += 4) {
    rgba[i] = (rgba[i] - lo) * scale;
    rgba[i + 1] = (rgba[i + 1] - lo) * scale;
    rgba[i + 2] = (rgba[i + 2] - lo) * scale;
  }
}

/**
 * The first image of a dataset, small. The same route the dataset page uses
 * (a presigned URL from the broker, then the shared image reader), so a
 * linked OME-Zarr image draws from its coarsest level and a TIFF decodes. A
 * failure leaves the neutral tile: a missing thumbnail is not worth an error.
 */
/**
 * Thumbnails decoded at once, across the whole list. A plain PNG, JPEG or
 * flat TIFF has no smaller level, so each thumbnail downloads and decodes the
 * dataset's full first image: unbounded, a long list would do all of that at
 * the same moment.
 */
export const THUMB_CONCURRENCY = 2;
const thumbLimit = pLimit(THUMB_CONCURRENCY);

/**
 * How long one thumbnail may hold its slot. A store that never answers (a
 * stalled remote OME-Zarr) would otherwise keep the slot for good, and two
 * of them would stop every later thumbnail on the list. The image read
 * itself cannot be cancelled, so a thumbnail that arrives after this is
 * dropped and its tile stays neutral.
 */
export const THUMB_TIMEOUT_MS = 20_000;

export const DatasetThumb: React.FC<{ server: any; artifactId: string; stem: string | null }> = ({
  server,
  artifactId,
  stem,
}) => {
  const [url, setUrl] = useState<string | null>(null);
  const [shown, setShown] = useState(false);

  useEffect(() => {
    if (!server || !stem) return;
    let cancelled = false;
    let timedOut = false;
    const gone = () => cancelled || timedOut;
    let close: (() => void) | null = null;
    const work = async () => {
      if (gone()) return;
      try {
        const handle = await openImageSource(imageSourceRefFor(await getImageUrl(server, artifactId, stem)));
        if (gone()) {
          handle.close();
          return;
        }
        close = () => handle.close();
        // Drawn onto a small canvas rather than taken from displayUrl, which
        // hands a PNG or JPEG back at full size: a list of datasets would
        // otherwise decode every first image at full resolution.
        const drawable = await handle.getDrawable(handle.levelForLongAxis(THUMB_LONG_AXIS));
        const { w, h } = thumbSize(handle.width, handle.height);
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(drawable, 0, 0, w, h);
        const pixels = ctx.getImageData(0, 0, w, h);
        stretchContrast(pixels.data);
        ctx.putImageData(pixels, 0, 0);
        const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, 'image/png'));
        if (gone() || !blob) return;
        const objectUrl = URL.createObjectURL(blob);
        const closeHandle = close;
        close = () => {
          closeHandle?.();
          URL.revokeObjectURL(objectUrl);
        };
        setUrl(objectUrl);
      } catch {
        // Neutral tile.
      }
    };
    void thumbLimit(() => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const limit = new Promise<void>((done) => {
        timer = setTimeout(() => {
          timedOut = true;
          done();
        }, THUMB_TIMEOUT_MS);
      });
      return Promise.race([work(), limit]).finally(() => clearTimeout(timer));
    });
    return () => {
      cancelled = true;
      close?.();
    };
  }, [server, artifactId, stem]);

  return (
    <span
      aria-hidden="true"
      data-testid="dataset-thumb"
      className="relative block h-14 w-14 shrink-0 overflow-hidden rounded-lg bg-gray-100 ring-1 ring-inset ring-black/5"
    >
      {url && (
        <img
          src={url}
          alt=""
          onLoad={() => setShown(true)}
          className={`h-full w-full object-cover transition-opacity duration-200 ease-out motion-reduce:transition-none ${
            shown ? 'opacity-100' : 'opacity-0'
          }`}
        />
      )}
    </span>
  );
};
