import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { HeldOutPicture, HeldOutPreview } from '../../utils/heldOutEvaluation';

/**
 * One held-out image with the base model's instances on the left of a
 * divider and the fine-tuned run's on the right. The divider is a range
 * input, so it works by keyboard as well as by drag.
 */

/**
 * RGBA for one segmentation drawn over an image: each instance's outline in
 * full colour and its inside lightly tinted, background transparent. An
 * outline pixel is one whose right or lower neighbour has another label.
 */
export function maskOverlayRGBA(labels: ArrayLike<number>, width: number, height: number, rgb: [number, number, number]): Uint8ClampedArray {
  const out = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = y * width + x;
      const v = labels[i];
      if (v === 0) continue;
      const edge =
        (x + 1 < width && labels[i + 1] !== v) ||
        (y + 1 < height && labels[i + width] !== v) ||
        x === 0 || y === 0 || x === width - 1 || y === height - 1 ||
        (x > 0 && labels[i - 1] !== v) ||
        (y > 0 && labels[i - width] !== v);
      out[i * 4] = rgb[0];
      out[i * 4 + 1] = rgb[1];
      out[i * 4 + 2] = rgb[2];
      out[i * 4 + 3] = edge ? 255 : 60;
    }
  }
  return out;
}

const BASE_RGB: [number, number, number] = [230, 159, 0];
const TUNED_RGB: [number, number, number] = [86, 180, 233];

/** One RGBA image on a canvas that fills the figure. */
const Layer: React.FC<{ rgba: Uint8ClampedArray; width: number; height: number; testId: string }> = ({ rgba, width, height, testId }) => {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = ref.current?.getContext('2d');
    if (!ctx) return;
    ctx.putImageData(new ImageData(rgba, width, height), 0, 0);
  }, [rgba, width, height]);
  return <canvas ref={ref} width={width} height={height} className="absolute inset-0 w-full h-full" data-testid={testId} />;
};

const BeforeAfterSlider: React.FC<{ preview: HeldOutPreview; picture: HeldOutPicture | null }> = ({ preview, picture }) => {
  const [split, setSplit] = useState(50);
  const { width, height, base, tuned } = preview;
  const before = useMemo(() => maskOverlayRGBA(base, width, height, BASE_RGB), [base, width, height]);
  const after = useMemo(() => maskOverlayRGBA(tuned, width, height, TUNED_RGB), [tuned, width, height]);
  return (
    <figure className="mt-2 max-w-sm" data-testid="before-after">
      <div className="relative w-full overflow-hidden rounded-md bg-gray-900" style={{ aspectRatio: `${width} / ${height}` }}>
        {picture && <Layer rgba={picture.rgba} width={picture.width} height={picture.height} testId="picture-layer" />}
        <div className="absolute inset-0" style={{ clipPath: `inset(0 ${100 - split}% 0 0)` }} data-testid="before-clip">
          <Layer rgba={before} width={width} height={height} testId="before-layer" />
        </div>
        <div className="absolute inset-0" style={{ clipPath: `inset(0 0 0 ${split}%)` }} data-testid="after-clip">
          <Layer rgba={after} width={width} height={height} testId="after-layer" />
        </div>
        <div className="absolute inset-y-0 w-px bg-white/80 pointer-events-none" style={{ left: `${split}%` }} />
      </div>
      {!picture && (
        <p className="mt-1 text-[11px] text-gray-500" data-testid="picture-missing">
          The image could not be shown, only the outlines.
        </p>
      )}
      <input
        type="range"
        min={0}
        max={100}
        value={split}
        onChange={(e) => setSplit(Number(e.target.value))}
        aria-label="Base model on the left, fine-tuned run on the right"
        className="w-full mt-1"
      />
      <figcaption className="flex justify-between text-[11px] text-gray-500">
        <span>Base model</span>
        <span>{preview.stem}</span>
        <span>Fine-tuned</span>
      </figcaption>
    </figure>
  );
};

export default BeforeAfterSlider;
