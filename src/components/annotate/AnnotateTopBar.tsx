import React, { useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Popover, Tooltip } from '@mui/material';
import { useAnnotationStore } from '../../store/annotationStore';
import { isSmallImageDims, SMALL_IMAGE_WARNING_TEXT } from '../../utils/imageSize';
import type { ImageFacts } from '../colab/imageFacts';
import { floatingPanelSx } from './floatingPanelStyles';

/** Its height at every window size, and where the boxes below it start. */
export const TOP_BAR_HEIGHT = 48;

/** Everything in the bar has this height, so it stands on one line. */
const CONTROL = 'h-8 rounded-lg transition-[background-color,transform] duration-150 ease-out active:scale-[0.97] '
  + 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-purple-600 motion-reduce:transition-none motion-reduce:active:scale-100';

const Chevron: React.FC<{ d: string; size?: number }> = ({ d, size = 16 }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="flex-shrink-0">
    <path d={d} />
  </svg>
);
const LEFT = 'M15 5l-7 7 7 7';
const RIGHT = 'M9 5l7 7-7 7';

export interface AnnotateTopBarProps {
  /** Where the back button goes is the dataset's own page, not the list of datasets. */
  backToDataset: boolean;
  onBack?: () => void;
  /** Asked before the logo leads away. False keeps the page. */
  mayLeave: () => boolean;
  /** The image on screen, or null while there is none, or none that may be shown. */
  imageName: string | null;
  /** The images before and after it, in the order of the dataset. */
  previous: string | null;
  next: string | null;
  onOpenImage: (stem: string) => void;
  /** Another image cannot be opened now, because this one is being worked on. */
  busy?: boolean;
  onBrowse: () => void;
  /** "3 of 10". */
  position?: string;
  facts?: ImageFacts;
  /** The run whose model answers here, when the page was opened with one. */
  fineTunedRun?: string;
  onNextTrain?: () => void;
  account: React.ReactNode;
}

/**
 * The bar above the image: the way back on the left, the image in the middle,
 * the account on the right.
 *
 * The middle is as wide as the name needs and gives way first, so a long file
 * name gets shorter and never lies on a button. Its last letters stay, because
 * they are what tells "scan_0001" from "scan_0002".
 */
const AnnotateTopBar: React.FC<AnnotateTopBarProps> = ({
  backToDataset, onBack, mayLeave, imageName, previous, next, onOpenImage, busy = false, onBrowse, position, facts, fineTunedRun, onNextTrain, account,
}) => {
  const [open, setOpen] = useState(false);
  const nameRef = useRef<HTMLButtonElement | null>(null);
  const width = useAnnotationStore((s) => s.imageWidth);
  const height = useAnnotationStore((s) => s.imageHeight);
  const small = isSmallImageDims(width, height);

  const step = (stem: string | null, words: string, d: string) => (
    <Tooltip title={busy ? 'Wait until this image is done' : stem ? `${words}: ${stem}` : `There is no ${words.toLowerCase()}`}>
      <span className="flex-shrink-0">
        <button
          type="button"
          aria-label={words}
          // Not `disabled`: at the last image that would take the focus away.
          aria-disabled={busy || !stem || undefined}
          onClick={() => { if (stem && !busy) onOpenImage(stem); }}
          className={`${CONTROL} flex w-8 items-center justify-center ${stem && !busy ? 'text-slate-700 hover:bg-white' : 'cursor-default text-slate-400 active:scale-100'}`}
        >
          <Chevron d={d} />
        </button>
      </span>
    </Tooltip>
  );

  const rows: [string, string][] = [
    ['Size', width && height ? `${width} × ${height} px` : ''],
    ['Channels', facts?.channels ? String(facts.channels) : ''],
    ['Time points', facts?.timePoints ? String(facts.timePoints) : ''],
    ['Z slices', facts?.slices ? String(facts.slices) : ''],
    ['Pixel size', facts?.pixelSize ?? ''],
    ['Image', position ?? ''],
  ];

  return (
    <header
      data-testid="annotate-top-bar"
      className="absolute inset-x-0 top-0 grid items-center gap-3 border-b border-slate-200 bg-slate-50 px-3"
      style={{ zIndex: 1200, height: TOP_BAR_HEIGHT, gridTemplateColumns: '1fr minmax(0, max-content) 1fr' }}
    >
      <div className="flex items-center gap-2 justify-self-start">
        <Link
          to="/"
          aria-label="BioImage.IO"
          title="BioImage.IO"
          onClick={(e) => { if (!mayLeave()) e.preventDefault(); }}
          className={`${CONTROL} hidden w-8 items-center justify-center sm:flex hover:bg-white`}
        >
          <img src={`${process.env.PUBLIC_URL}/static/img/bioimage-io-icon.svg`} alt="" className="h-6 w-6" />
        </Link>
        {onBack && (
          <button
            type="button"
            onClick={onBack}
            aria-label={backToDataset ? 'Back to dataset' : 'Back'}
            className={`${CONTROL} flex items-center gap-1 border border-slate-300 bg-white pl-1.5 pr-3 text-[13px] font-semibold text-slate-800 hover:bg-slate-100`}
          >
            <Chevron d={LEFT} />
            {backToDataset ? <span>Back<span className="hidden sm:inline"> to dataset</span></span> : 'Back'}
          </button>
        )}
      </div>

      <div className="flex min-w-0 items-center justify-center gap-1" data-testid="annotate-header-middle">
        {imageName && (
          <>
            {step(previous, 'Previous image', LEFT)}
            <button
              ref={nameRef}
              type="button"
              onClick={() => setOpen(true)}
              aria-haspopup="dialog"
              aria-expanded={open}
              aria-label={`${imageName}. Show image details`}
              title={imageName}
              data-testid="annotate-image-name"
              className={`${CONTROL} flex min-w-0 max-w-[560px] items-center gap-1 overflow-hidden px-2 text-[13px] font-semibold text-slate-900 hover:bg-white`}
            >
              <span className="flex min-w-0 overflow-hidden whitespace-pre">
                <span className="truncate">{imageName.slice(0, -8)}</span>
                <span className="flex-shrink-0">{imageName.slice(-8)}</span>
              </span>
              {small && <span aria-hidden="true" className="h-1.5 w-1.5 flex-shrink-0 rounded-full bg-amber-500" />}
              <Chevron d="M6 9l6 6 6-6" size={14} />
            </button>
            {step(next, 'Next image', RIGHT)}
          </>
        )}
      </div>

      <div className="flex items-center gap-2 justify-self-end">
        {onNextTrain && (
          <button
            type="button"
            onClick={onNextTrain}
            data-testid="annotate-next-train"
            aria-label="Next: train"
            className={`${CONTROL} flex items-center gap-1 whitespace-nowrap bg-purple-600 pl-3 pr-2 text-[13px] font-semibold text-white hover:bg-purple-700`}
          >
            <span><span className="hidden sm:inline">Next: </span>train</span>
            <Chevron d={RIGHT} size={14} />
          </button>
        )}
        {/* The avatar as a block, or its icon stands on the text line, 4 px too high. */}
        <div className="flex h-8 items-center [&_[aria-label^='User_profile']]:block">{account}</div>
      </div>

      <Popover
        open={open && !!imageName}
        anchorEl={nameRef.current}
        onClose={() => setOpen(false)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'center' }}
        transformOrigin={{ vertical: 'top', horizontal: 'center' }}
        transitionDuration={150}
        slotProps={{ paper: { role: 'dialog', 'aria-label': 'Image details', sx: { ...floatingPanelSx, mt: 0.75, width: 300, p: 2 } } as any }}
      >
        <p className="break-words text-sm font-semibold text-slate-900">{imageName}</p>
        <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-[13px]">
          {rows.filter(([, value]) => value).map(([name, value]) => (
            <React.Fragment key={name}>
              <dt className="text-slate-500">{name}</dt>
              <dd className="text-right text-slate-800">{value}</dd>
            </React.Fragment>
          ))}
        </dl>
        {small && <p className="mt-2 text-xs text-amber-700">{SMALL_IMAGE_WARNING_TEXT}</p>}
        {fineTunedRun && (
          <p className="mt-2 break-words text-xs text-slate-600">Interactive segmentation uses your fine-tuned model from run {fineTunedRun}.</p>
        )}
        <button
          type="button"
          disabled={busy}
          onClick={() => { setOpen(false); onBrowse(); }}
          className={`${CONTROL} mt-3 w-full border border-slate-300 bg-white text-[13px] font-semibold text-slate-800 hover:bg-slate-100 disabled:opacity-50`}
        >
          Browse all images
        </button>
      </Popover>
    </header>
  );
};

export default AnnotateTopBar;
