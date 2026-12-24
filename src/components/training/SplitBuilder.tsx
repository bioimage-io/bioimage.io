import React, { useState } from 'react';
import { SplitDoc, SplitSummary } from '../colab/brokerApi';
import { splitValueFor } from './splitAssignment';
import { splitNameProblem } from './splitName';
import {
  RUNS_PAGE,
  SPLIT_LABELS,
  SPLIT_ACTION,
  SPLIT_FIRST,
  VALIDATION_FALLBACK_INFO,
} from './trainingVocabulary';
import InfoButton from './InfoButton';
import ContinueToTraining from './ContinueToTraining';

export interface SplitBuilderRow {
  stem: string;
  annotationCount: number;
}

export interface SplitBuilderProps {
  label: string;
  alias: string;
  // Compact listing rows for the split-name dropdown only (broker v0.7.0
  // `list_splits` never returns membership arrays) — full train/test/
  // annotation_counts/checkpoint for the SELECTED split comes separately via
  // `activeSplit` below, fetched by the parent with `getSplit`.
  existingSplits: SplitSummary[];
  splitsLoading: boolean;
  activeSplitName: string | null;
  activeSplit: SplitDoc | null;
  // True while the full doc for `activeSplitName` is being fetched — locked
  // train/test membership isn't known yet, so staging changes or starting
  // training during this window would race against stale (empty) state.
  activeSplitLoading: boolean;
  /** The selected saved split's own contents have been read. */
  splitRead: boolean;
  /** That, and the images to choose from. Nothing can be chosen or saved before. */
  splitKnown: boolean;
  /** Shown in place of the counts while the split's contents are not known. */
  splitPending: string | null;
  /** Images left that Auto-distribute keeps held out, when those are the only ones; else 0. */
  heldOutOnly: number;
  onSelectSplit: (name: string | null) => void;
  newSplitName: string;
  onNewSplitNameChange: (value: string) => void;
  trainPercent: number;
  onTrainPercentChange: (value: number) => void;
  onAutoDistribute: () => void;
  rows: SplitBuilderRow[];
  assignment: Record<string, 'train' | 'test' | 'unused'>;
  isSaving: boolean;
  saveError: string | null;
  onSaveSplit: () => void;
  onContinueToTraining: () => void;
}

const badgeClass = (value: 'train' | 'test' | 'unused') =>
  value === 'train'
    ? 'bg-blue-100 text-blue-700'
    : value === 'test'
    ? 'bg-amber-100 text-amber-700'
    : 'bg-gray-100 text-gray-500';

// Shown in place of the Labels box while a data split is made or extended. It
// is presentational: the split's state is in DatasetOverview, which also draws
// the image list on the left with a badge per row, so the two share one
// `assignment` map. Nothing here is about a model or a training run: the Train
// page asks for those.
const SplitBuilder: React.FC<SplitBuilderProps> = ({
  label,
  alias,
  existingSplits,
  splitsLoading,
  activeSplitName,
  activeSplit,
  activeSplitLoading,
  splitRead,
  splitKnown,
  splitPending,
  heldOutOnly,
  onSelectSplit,
  newSplitName,
  onNewSplitNameChange,
  trainPercent,
  onTrainPercentChange,
  onAutoDistribute,
  rows,
  assignment,
  isSaving,
  saveError,
  onSaveSplit,
  onContinueToTraining,
}) => {
  const isNewSplit = activeSplitName === null;

  const lockedTrainCount = activeSplit?.train.length ?? 0;
  const lockedTestCount = activeSplit?.test.length ?? 0;
  const stagedTrainCount = rows.filter((r) => assignment[r.stem] === 'train').length;
  const stagedTestCount = rows.filter((r) => assignment[r.stem] === 'test').length;
  // LOCKED ROWS ARE NOT UNUSED. A row already committed to the split carries
  // no staged assignment, by design: committed membership lives in
  // `activeSplit` and is never written into the staging map. Reading the
  // staging map alone therefore counted every committed row a second time,
  // here, as unused. Measured on a dataset with six annotated images, this
  // line said "6 unused" while the list beside it said UNUSED (1), and
  // nothing told the reader which to believe.
  const stagedUnusedCount = rows.filter(
    (r) => splitValueFor(r.stem, activeSplit, assignment) === 'unused',
  ).length;
  const trainCount = lockedTrainCount + stagedTrainCount;
  const testCount = lockedTestCount + stagedTestCount;

  const hasStagedChanges = stagedTrainCount > 0 || stagedTestCount > 0;
  const nameProblem = isNewSplit ? splitNameProblem(newSplitName) : null;
  const saveDisabled =
    isSaving ||
    nameProblem !== null ||
    !splitKnown ||
    (!isNewSplit && !hasStagedChanges) ||
    (isNewSplit && stagedTrainCount === 0);

  // The Train page reads the SAVED split, so changes that are only on this
  // page would silently be left out of the run.
  const blocked = isNewSplit
    ? SPLIT_FIRST
    : hasStagedChanges
    ? 'Save your changes to the split first'
    : activeSplitLoading || !splitRead
    ? 'Loading the split...'
    : lockedTrainCount === 0
    ? 'This split has no training images yet'
    : null;
  const [hintShown, setHintShown] = useState(false);
  const pointAtSave = hintShown && (isNewSplit || hasStagedChanges);

  return (
    <div className="bg-white rounded-2xl border border-gray-200 p-4 h-full flex flex-col overflow-y-auto">
      <div className="mb-3 shrink-0 flex items-start justify-between gap-2">
        <div>
          <div className="flex items-center gap-1.5">
            <h3 className="text-sm font-semibold text-gray-900">Data split</h3>
            {/* The section's ONE visible sentence is below; everything else a
                reader needs about splits is in here. The add-only rule in
                particular existed only in the Colab guide, which is not where
                anyone is standing when it bites them. */}
            <InfoButton label="splits">
              A split records which of your annotated images train the model and which ones it is
              scored against. Splits are named, so you can keep more than one, and they are
              add-only: you can extend a split with images annotated later, but an image already in
              it cannot be moved or removed.
            </InfoButton>
          </div>
          <p className="text-xs text-gray-400 mt-0.5">
            Choose the images on the left that train "{label}" and the ones that check it.
          </p>
        </div>
        <a
          href={`/#/training/${alias}/runs`}
          className="text-xs font-medium text-purple-600 hover:text-purple-700 shrink-0 whitespace-nowrap"
        >
          {RUNS_PAGE}
        </a>
      </div>

      <div className="mb-3 shrink-0 space-y-1.5">
        <label className="block text-xs font-medium text-gray-500">Split</label>
        <select
          value={activeSplitName ?? '__new__'}
          onChange={(e) => onSelectSplit(e.target.value === '__new__' ? null : e.target.value)}
          disabled={splitsLoading || isSaving}
          className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-purple-500 disabled:opacity-50"
        >
          <option value="__new__">+ New split</option>
          {existingSplits.map((s) => (
            <option key={s.name} value={s.name}>
              {s.name}
              {s.checkpoint ? ' (trained)' : ''}
            </option>
          ))}
        </select>
        {isNewSplit && (
          <input
            type="text"
            value={newSplitName}
            onChange={(e) => onNewSplitNameChange(e.target.value)}
            placeholder="Split name"
            disabled={isSaving}
            aria-invalid={nameProblem !== null}
            aria-describedby={nameProblem ? 'split-name-problem' : undefined}
            className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-purple-500"
          />
        )}
        {nameProblem && (
          <p id="split-name-problem" role="status" className="text-xs text-red-600">
            {nameProblem}
          </p>
        )}
      </div>

      <div className="mb-3 shrink-0">
        <label className="block text-xs font-medium text-gray-500 mb-1">
          Train percentage: {trainPercent}%
        </label>
        <div className="flex items-center gap-2">
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            value={trainPercent}
            onChange={(e) => onTrainPercentChange(Number(e.target.value))}
            className="flex-1"
          />
          <button
            onClick={onAutoDistribute}
            disabled={stagedUnusedCount === 0 || !splitKnown || heldOutOnly > 0}
            aria-describedby={heldOutOnly > 0 ? 'auto-distribute-held-out' : undefined}
            className="px-3 py-1.5 bg-white border border-gray-200 rounded-lg hover:border-purple-300 hover:bg-purple-50 text-xs font-medium text-gray-700 transition-colors disabled:opacity-50 shrink-0"
          >
            Auto-distribute
          </button>
        </div>
        {heldOutOnly > 0 && (
          <p id="auto-distribute-held-out" data-testid="held-out-only" className="mt-1.5 text-xs text-gray-500">
            {heldOutOnly === 1 ? 'The image left is' : `The ${heldOutOnly} images left are`} kept out of training, to score the model on.
          </p>
        )}
      </div>

      {/* ONE SOURCE OF TRUTH FOR THE SPLIT. These counts and the image list's
          own section headers both read `SPLIT_LABELS`, so the two cannot say
          "Test" and "validation" for the same images again. The wire key stays
          `test`, which is the annotation service's vocabulary; what the reader
          sees is what the trainer does with them. */}
      <div className="mb-3 shrink-0 flex items-center gap-3 text-xs text-gray-500">
        {splitPending ? (
          <span data-testid="split-pending" role="status">{splitPending}</span>
        ) : (
        <>
        <span data-testid="split-count-train" className={`px-2 py-0.5 rounded-full ${badgeClass('train')}`}>
          {trainCount} {SPLIT_LABELS.train.toLowerCase()}
        </span>
        <span data-testid="split-count-validation" className={`px-2 py-0.5 rounded-full ${badgeClass('test')}`}>
          {testCount} {SPLIT_LABELS.test.toLowerCase()}
        </span>
        <span data-testid="split-count-unused" className={`px-2 py-0.5 rounded-full ${badgeClass('unused')}`}>
          {stagedUnusedCount} {SPLIT_LABELS.unused.toLowerCase()}
        </span>
        </>
        )}
        {/* The sentence that replaced the "Validation fraction" field. */}
        <InfoButton label="the validation images" align="right">
          {VALIDATION_FALLBACK_INFO}
        </InfoButton>
      </div>

      {isNewSplit && splitKnown && stagedTrainCount === 0 && rows.length > 0 && (
        <p className="mb-3 shrink-0 text-xs text-gray-500">Choose at least one training image first.</p>
      )}

      {saveError && (
        <p className="mb-3 shrink-0 text-sm text-red-600 bg-red-50 border border-red-100 rounded-lg px-3 py-2">
          {saveError}
        </p>
      )}

      <div
        data-testid="save-split-frame"
        data-highlighted={pointAtSave || undefined}
        className={`mb-2 shrink-0 rounded-lg transition-shadow duration-150 ${
          pointAtSave ? 'ring-2 ring-purple-400 ring-offset-2' : ''
        }`}
      >
        <button
          onClick={onSaveSplit}
          disabled={saveDisabled}
          className="w-full px-3.5 py-2 bg-gradient-to-r from-purple-600 to-pink-600 text-white rounded-lg hover:from-purple-700 hover:to-pink-700 text-sm font-medium shadow-sm transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
        >
          {isSaving && (
            <svg className="animate-spin w-4 h-4" viewBox="0 0 24 24" fill="none">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" />
            </svg>
          )}
          {isNewSplit ? SPLIT_ACTION : 'Extend data split'}
        </button>
      </div>

      <ContinueToTraining
        blocked={blocked}
        onContinue={onContinueToTraining}
        onHint={setHintShown}
        hintAbove
        wrapperClassName="w-full shrink-0"
        className="w-full px-3.5 py-2 bg-white border border-gray-200 rounded-lg hover:border-purple-300 hover:bg-purple-50 text-sm font-medium text-gray-700 transition-[background-color,border-color,transform] duration-150"
      />
    </div>
  );
};

export default SplitBuilder;
