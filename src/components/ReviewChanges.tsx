import React, { useMemo, useState } from 'react';
import { Dialog as MuiDialog, useMediaQuery } from '@mui/material';
import { ChevronRightIcon, ExclamationTriangleIcon, XMarkIcon } from '@heroicons/react/24/outline';
import { Compared, compareFile, LoadBefore } from '../utils/compareFiles';
import { DiffLine, foldUnchanged } from '../utils/lineDiff';
import { COMPARE_AT_ONCE_BYTES, isLargeText, ReviewFile } from '../utils/publishReview';
import { PublishDecision } from '../utils/publishDecision';

interface ReviewChangesProps {
  files: ReviewFile[];
  /** The lines of the texts. Everything is compared before this opens, except of what says that it is not. */
  compared: Readonly<Record<string, Compared>>;
  decision: PublishDecision;
  /** Where the changes go, in one sentence. */
  target: string | null;
  /** About changes that were not made in this browser, which cannot be listed. */
  elsewhere?: string | null;
  loadBefore: LoadBefore;
  onCancel: () => void;
  onGoToVersion: () => void;
  onConfirm: () => void;
}

const STATUS = {
  added: { word: 'Added', className: 'bg-green-50 text-green-800 ring-green-600/20' },
  changed: { word: 'Changed', className: 'bg-blue-50 text-blue-800 ring-blue-600/20' },
  removed: { word: 'Removed', className: 'bg-red-50 text-red-800 ring-red-600/20' },
  unchanged: { word: 'Unchanged', className: 'bg-white text-gray-500 ring-gray-300' },
};

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`;

const sizeText = (bytes: number): string => {
  if (bytes < 1000) return `${bytes} B`;
  const steps = ['KB', 'MB', 'GB'];
  let size = bytes / 1000;
  let step = 0;
  while (size >= 999.5 && step < steps.length - 1) { size /= 1000; step += 1; }
  return `${size < 9.95 ? size.toFixed(1) : Math.round(size)} ${steps[step]}`;
};

const SizeChange: React.FC<{ file: ReviewFile }> = ({ file: { sizeBefore, sizeAfter } }) => (
  <span className="whitespace-nowrap text-xs tabular-nums text-gray-500">
    {sizeBefore !== null && sizeText(sizeBefore)}
    {sizeBefore !== null && sizeAfter !== null && <><span aria-hidden="true"> → </span><span className="sr-only"> before, now </span></>}
    {sizeAfter !== null && sizeText(sizeAfter)}
  </span>
);

const LineCount: React.FC<{ added: number; removed: number }> = ({ added, removed }) => (
  <span className="whitespace-nowrap text-xs font-medium tabular-nums">
    <span className="sr-only">{`${count(added, 'line')} added, ${removed} removed`}</span>
    <span aria-hidden="true" className="text-green-700">+{added}</span>{' '}
    <span aria-hidden="true" className="text-red-700">−{removed}</span>
  </span>
);

/** What differs within two lines that took each other's place. */
const differing = (a: string, b: string): [number, number] => {
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end += 1;
  return [start, end];
};

/** For each changed line the part to mark. Only where the same number of lines was taken out and put in. */
const markedParts = (lines: DiffLine[]): Map<DiffLine, [number, number]> => {
  const marks = new Map<DiffLine, [number, number]>();
  for (let i = 0; i < lines.length;) {
    let middle = i;
    while (middle < lines.length && lines[middle].kind === 'removed') middle += 1;
    let end = middle;
    while (end < lines.length && lines[end].kind === 'added') end += 1;
    if (middle > i && end - middle === middle - i) {
      for (let j = 0; j < middle - i; j += 1) {
        const [before, after] = [lines[i + j], lines[middle + j]];
        const [from, to] = differing(before.text, after.text);
        // With next to nothing in common the whole line is new, and a mark would only be noise.
        if (from + to >= Math.min(before.text.length, after.text.length) / 3) {
          marks.set(before, [from, before.text.length - to]);
          marks.set(after, [from, after.text.length - to]);
        }
      }
    }
    i = Math.max(end, i + 1);
  }
  return marks;
};

const LINE = {
  same: { sign: ' ', word: '', row: '', number: 'text-gray-400', mark: '' },
  added: { sign: '+', word: 'added', row: 'bg-green-50', number: 'bg-green-100/70 text-green-800', mark: 'bg-green-200' },
  removed: { sign: '−', word: 'removed', row: 'bg-red-50', number: 'bg-red-100/70 text-red-800', mark: 'bg-red-200' },
};

/** The lines of one file, the unchanged stretches folded. */
const Lines: React.FC<{ lines: DiffLine[] }> = ({ lines }) => {
  const parts = useMemo(() => foldUnchanged(lines), [lines]);
  const marks = useMemo(() => markedParts(lines), [lines]);
  const [open, setOpen] = useState<ReadonlySet<number>>(new Set());
  const row = (line: DiffLine) => {
    const look = LINE[line.kind];
    const mark = marks.get(line);
    const number = `select-none px-2 text-right align-top tabular-nums ${look.number}`;
    return (
      <tr key={`${line.kind}-${'before' in line ? line.before : ''}-${'after' in line ? line.after : ''}`} data-line={line.kind} className={look.row}>
        <td className={`${number} hidden sm:table-cell`}>{'before' in line ? line.before : ''}</td>
        <td className={number}>
          <span className="hidden sm:inline">{'after' in line ? line.after : ''}</span>
          <span className="sm:hidden">{'after' in line ? line.after : line.before}</span>
        </td>
        <td className="select-none pl-2 pr-1 align-top text-gray-500">
          <span aria-hidden="true">{look.sign}</span>
          {look.word && <span className="sr-only">{look.word}</span>}
        </td>
        <td className="w-full whitespace-pre-wrap break-words pr-3 text-gray-900 [overflow-wrap:anywhere]">
          {mark
            ? <>{line.text.slice(0, mark[0])}<span className={`rounded-sm ${look.mark}`}>{line.text.slice(mark[0], mark[1])}</span>{line.text.slice(mark[1])}</>
            : line.text || ' '}
        </td>
      </tr>
    );
  };
  return (
    <table className="w-full border-collapse font-mono text-xs leading-5">
      <tbody>
        {parts.map((part, index) => (part.folded && !open.has(index) ? (
          <tr key={`fold-${index}`}>
            <td colSpan={4} className="p-0">
              <button
                type="button"
                onClick={() => setOpen((now) => new Set(now).add(index))}
                className="w-full bg-gray-50 px-3 py-1 text-left font-sans text-xs text-gray-500 transition-colors duration-150 hover:bg-blue-50 hover:text-blue-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500"
              >
                {`Show ${count(part.lines.length, 'unchanged line')}`}
              </button>
            </td>
          </tr>
        ) : <React.Fragment key={`part-${index}`}>{part.lines.map(row)}</React.Fragment>))}
      </tbody>
    </table>
  );
};

const Label: React.FC<{ status: ReviewFile['status'] }> = ({ status }) => (
  <span className={`rounded-full px-2 py-0.5 text-xs font-medium ring-1 ring-inset ${STATUS[status].className}`}>{STATUS[status].word}</span>
);

/** A file that stays the same has nothing to show. */
const UnchangedRow: React.FC<{ file: ReviewFile }> = ({ file }) => (
  <li data-testid="review-unchanged" data-path={file.path} className="flex items-center gap-3 border-b border-gray-100 px-3 py-2 last:border-b-0 sm:px-4">
    <span aria-hidden="true" className="w-4 flex-shrink-0" />
    <span className="min-w-0 flex-1 break-words font-mono text-[13px] text-gray-500 [overflow-wrap:anywhere]">{file.path}</span>
    {file.sizeAfter !== null && <span className="whitespace-nowrap text-xs tabular-nums text-gray-500">{sizeText(file.sizeAfter)}</span>}
    <Label status="unchanged" />
  </li>
);

const FileRow: React.FC<{ file: ReviewFile; compared?: Compared; isComparing: boolean; onCompare: () => void }> = ({ file, compared, isComparing, onCompare }) => {
  const [isOpen, setIsOpen] = useState(false);
  const lines = compared && 'lines' in compared ? compared : null;
  const compareButton = (label: string) => (
    <button
      type="button"
      onClick={onCompare}
      disabled={isComparing}
      className="rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-700 transition-[background-color,transform] duration-150 ease-out hover:bg-gray-50 active:scale-[0.98] disabled:cursor-not-allowed disabled:text-gray-400"
    >
      {isComparing ? 'Comparing...' : label}
    </button>
  );
  const text = 'px-4 py-3 text-sm text-gray-600';
  return (
    <li data-testid="review-file" data-path={file.path} className="border-b border-gray-200 last:border-b-0">
      <button
        type="button"
        aria-expanded={isOpen}
        onClick={() => setIsOpen(!isOpen)}
        className="flex w-full items-center gap-3 px-3 py-2.5 text-left transition-colors duration-150 hover:bg-gray-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-blue-500 sm:px-4"
      >
        <ChevronRightIcon aria-hidden="true" className={`h-4 w-4 flex-shrink-0 stroke-2 text-gray-400 transition-transform duration-150 ease-out ${isOpen ? 'rotate-90' : ''}`} />
        <span className="min-w-0 flex-1">
          <span className="block break-words font-mono text-[13px] text-gray-900 [overflow-wrap:anywhere]">{file.path}</span>
          {file.isText && !lines && (
            <span className="block text-xs text-gray-500">{compared ? 'The lines could not be compared' : 'Large file, the lines are not compared yet'}</span>
          )}
        </span>
        {lines ? <LineCount added={lines.added} removed={lines.removed} /> : <SizeChange file={file} />}
        <Label status={file.status} />
      </button>
      {isOpen && (
        <div className="border-t border-gray-100 bg-white">
          {file.note && <p className={`${text} border-b border-gray-100`}>{file.note}</p>}
          {!file.isText ? (
            <p className={text}>This file is not text, so there are no lines to compare. <SizeChange file={file} /></p>
          ) : lines ? (
            lines.added + lines.removed > 0 ? <Lines lines={lines.lines} />
              : <p className={text}>{lines.lines.length === 0 ? 'The file is empty.' : 'Only the line endings differ.'}</p>
          ) : compared ? (
            <div className={`${text} flex flex-wrap items-center gap-3`}>
              The published text could not be loaded, so the lines cannot be shown. You can publish all the same.
              {compareButton('Try again')}
            </div>
          ) : (
            <div className={`${text} flex flex-wrap items-center gap-3`}>
              {`This file is larger than ${sizeText(COMPARE_AT_ONCE_BYTES)}, so its lines are compared only when you ask for it.`}
              {compareButton('Show changes')}
            </div>
          )}
        </div>
      )}
    </li>
  );
};

/**
 * Everything a publish will change, before it does. Nothing has been written while this is open, so Cancel has
 * nothing to undo. It is the same view when the version has to be raised first. Then Publish is off.
 */
const ReviewChanges: React.FC<ReviewChangesProps> = ({ files, compared: comparedBefore, decision, target, elsewhere, loadBefore, onCancel, onGoToVersion, onConfirm }) => {
  const isPhone = useMediaQuery('(max-width: 639px)');
  const [compared, setCompared] = useState<Record<string, Compared>>(comparedBefore);
  const [comparing, setComparing] = useState<readonly string[]>([]);
  const compareNow = async (file: ReviewFile) => {
    setComparing((now) => [...now, file.path]);
    const result = await compareFile(file, loadBefore);
    setCompared((now) => ({ ...now, [file.path]: result }));
    setComparing((now) => now.filter((path) => path !== file.path));
  };

  const changedFiles = files.filter(({ status }) => status !== 'unchanged');
  const unchangedCount = files.length - changedFiles.length;
  const known = changedFiles.map(({ path }) => compared[path]).filter((one): one is Extract<Compared, { lines: DiffLine[] }> => !!one && 'lines' in one);
  const added = known.reduce((sum, one) => sum + one.added, 0);
  const removed = known.reduce((sum, one) => sum + one.removed, 0);
  /** Texts whose lines are in no count: too large to compare without being asked, or not to be loaded. */
  const uncounted = changedFiles.filter(({ path, isText }) => isText && !(compared[path] && 'lines' in compared[path])).length;

  const where = decision.action === 'publish-in-place' ? target : decision.body;

  return (
    <MuiDialog
      open
      onClose={onCancel}
      // Whoever closes it says where to go on from.
      disableRestoreFocus
      fullScreen={isPhone}
      maxWidth="md"
      fullWidth
      aria-labelledby="review-changes-title"
      PaperProps={{ 'data-testid': 'publish-confirm-dialog', sx: isPhone ? {} : { borderRadius: '12px', maxHeight: '85vh' } } as any}
    >
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-start justify-between gap-4 border-b border-gray-200 px-4 py-4 sm:px-6">
          <div className="min-w-0">
            <h3 id="review-changes-title" data-testid="publish-version-title" className="text-lg font-semibold text-gray-900">{decision.title}</h3>
            {files.length > 0 && (
              <p data-testid="review-summary" className="mt-1 text-sm text-gray-600">
                {count(changedFiles.length, 'file')} changed
                {known.length > 0 && <>, <span className="font-medium text-green-700">{count(added, 'line')} added</span>, <span className="font-medium text-red-700">{removed.toLocaleString('en')} removed</span></>}
                {unchangedCount > 0 && `, ${unchangedCount.toLocaleString('en')} unchanged`}
                {uncounted > 0 && <span data-testid="review-uncounted">{`. The lines of ${count(uncounted, 'file')} are not counted.`}</span>}
              </p>
            )}
          </div>
          <button
            type="button"
            onClick={onCancel}
            aria-label="Close"
            className="-mr-1.5 rounded-md p-1.5 text-gray-400 transition-colors duration-150 hover:bg-gray-100 hover:text-gray-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          >
            <XMarkIcon className="h-5 w-5" aria-hidden="true" />
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-4 sm:px-6">
          {where && <p data-testid="publish-version-body" className="text-sm text-gray-700">{where}</p>}
          {decision.caution && (
            <div role="alert" className="flex gap-3 rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
              <ExclamationTriangleIcon aria-hidden="true" className="h-5 w-5 flex-shrink-0 text-amber-600" />
              <div>
                <p id="publish-version-caution" data-testid="publish-version-caution">{decision.caution}</p>
                <button
                  type="button"
                  onClick={onGoToVersion}
                  className="mt-2 rounded-md border border-amber-400 bg-white px-3 py-1.5 text-sm font-medium text-amber-900 transition-[background-color,transform] duration-150 ease-out hover:bg-amber-100 active:scale-[0.98] focus:outline-none focus-visible:ring-2 focus-visible:ring-amber-600"
                >
                  Go to the version field
                </button>
              </div>
            </div>
          )}
          {elsewhere && (
            <p data-testid="publish-had-unpublished" className="rounded-md border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">{elsewhere}</p>
          )}
          {files.length > 0 && (
            <ul data-testid="publish-changes-list" aria-label={unchangedCount > 0 ? 'Files of the new version' : 'Changed files'} className="overflow-hidden rounded-lg border border-gray-200">
              {files.map((file) => (file.status === 'unchanged' ? <UnchangedRow key={file.path} file={file} /> : (
                <FileRow
                  key={file.path}
                  file={file}
                  compared={compared[file.path]}
                  isComparing={comparing.includes(file.path)}
                  onCompare={() => { void compareNow(file); }}
                />
              )))}
            </ul>
          )}
          {decision.showRecommendations && (
            <details data-testid="publish-version-recommendations" className="text-sm text-gray-600">
              <summary className="cursor-pointer rounded font-medium text-blue-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">When is a new version the right choice?</summary>
              <div className="mt-2 grid gap-4 sm:grid-cols-2">
                <div>
                  <p className="font-medium text-gray-800">Create one when</p>
                  <ul className="mt-1 list-disc space-y-1 pl-5">
                    <li>the weight files changed</li>
                    <li>the architecture or what the model does changed</li>
                    <li>the inputs or outputs changed, so earlier code may stop working</li>
                  </ul>
                </div>
                <div>
                  <p className="font-medium text-gray-800">Keep the version for</p>
                  <ul className="mt-1 list-disc space-y-1 pl-5">
                    <li>metadata, tags, links and citations</li>
                    <li>the documentation text</li>
                    <li>cover images</li>
                    <li>fixing a typo</li>
                  </ul>
                </div>
              </div>
            </details>
          )}
        </div>

        <div className="flex flex-col gap-3 border-t border-gray-200 px-4 py-3 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <p data-testid={decision.isBlocked ? undefined : 'publish-no-undo'} className="text-sm text-gray-500">
            {decision.isBlocked ? '' : 'This cannot be undone from this page.'}
          </p>
          <div className="flex gap-3">
            <button
              type="button"
              onClick={onCancel}
              data-testid="publish-version-cancel"
              className="h-10 flex-1 rounded-md border border-gray-300 bg-white px-4 text-sm font-medium text-gray-700 transition-[background-color,transform] duration-150 ease-out hover:bg-gray-50 active:scale-[0.98] sm:flex-none"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={onConfirm}
              disabled={decision.isBlocked}
              aria-describedby={decision.isBlocked ? 'publish-version-caution' : undefined}
              data-testid="publish-version-confirm"
              className="h-10 flex-1 whitespace-nowrap rounded-md bg-blue-600 px-5 text-sm font-medium text-white transition-[background-color,transform] duration-150 ease-out enabled:hover:bg-blue-700 enabled:active:scale-[0.98] disabled:cursor-not-allowed disabled:bg-gray-200 disabled:text-gray-500 sm:flex-none"
            >
              {decision.confirmLabel}
            </button>
          </div>
        </div>
      </div>
    </MuiDialog>
  );
};

export default ReviewChanges;
