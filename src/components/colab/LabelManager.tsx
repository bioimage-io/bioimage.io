import React, { useEffect, useId, useState, useRef } from 'react';
import { DatasetLabelRef, LabelTotals } from './datasetApi';
import { labelProgress } from './labelProgress';
import { createLabel, DatasetLabel, LabelExample, updateLabelDescription } from './brokerApi';
import { exampleStems } from './labelExamples';
import DatasetLabelColour from './DatasetLabelColour';
import LabelExamples from './LabelExamples';
import { LABEL_COLOUR_UNCOLOURED, MAX_LABELS_PER_DATASET, MAX_SHOWN_LABELS, OVER_CAP_NOTE, needsOutline, overCapCountNote } from './labelColours';
import { showToast } from '../../store/toastStore';

/** Annotators read a label's description every time they pick it, so it is one short line. */
export const MAX_LABEL_DESCRIPTION_CHARS = 140;

export interface LabelManagerProps {
  server: any;
  artifactId: string;
  role: 'owner' | 'manager';
  /** Already sorted by the parent (percentage annotated desc, then total desc). */
  labels: DatasetLabelRef[];
  /** The labels are not read yet, so an empty list says nothing. */
  loading?: boolean;
  /** They could not be read. */
  failed?: boolean;
  labelTotals: Record<string, LabelTotals>;
  totalImages: number;
  /** The label the per-label panels (progress view, annotation browser) follow. */
  selectedLabel: string;
  /** Labels overlaid on the image, in the order they were shown. */
  shownLabels: string[];
  /**
   * Click on a row: a hidden label is shown and followed, a shown label is
   * followed, and the followed label is hidden.
   */
  onToggleShown: (label: string) => void;
  /** Colour of each label that has one (every shown label does). */
  colours: Record<string, string | null>;
  onLabelsChanged: () => void;
  onDeleteLabel: (label: string) => void;
  /**
   * Opens the new-label form from outside.
   *
   * A counter rather than a boolean, because the host is not a controller
   * here: it wants to say "open now", and a boolean would need resetting
   * afterwards or the form could never be closed again by its own Cancel.
   * Any increase opens it. 0 is the resting value and opens nothing, so a
   * host that does not pass it behaves exactly as before.
   */
  openNewLabelForm?: number;
  /** Each label's examples. They are listed, and left out of progress. */
  examples?: Record<string, LabelExample[]>;
  /** Called after a description was changed here. */
  onDescriptionChanged?: () => void;
  artifactManager?: any;
  /** Images that are uploaded, to draw an example on. */
  imageStems?: readonly string[];
  /** With this, examples can be added and removed at each label. */
  onExamplesChanged?: (label: string, examples: LabelExample[]) => void;
  onDrawExample?: (label: string, stem: string) => void;
  /** Labels whose colour the owner chose. */
  chosenColours?: readonly string[];
  /** With this, the colour of each label can be chosen for everybody. */
  onLabelRecords?: (labels: DatasetLabel[]) => void;
}

const NO_COLOUR = '#d1d5db';

// Lists and creates labels (`broker.create_label`), with per-label progress.
// Annotation is per IMAGE, so there is no per-label Annotate here: a row click
// shows or hides that label on the image, and the dot is its colour.
const LabelManager: React.FC<LabelManagerProps> = ({
  server,
  artifactId,
  role,
  labels,
  loading = false,
  failed = false,
  labelTotals,
  totalImages,
  selectedLabel,
  shownLabels,
  onToggleShown,
  colours,
  onLabelsChanged,
  onDeleteLabel,
  openNewLabelForm = 0,
  examples = {},
  onDescriptionChanged,
  artifactManager,
  imageStems = [],
  onExamplesChanged,
  onDrawExample,
  chosenColours = [],
  onLabelRecords,
}) => {
  // Editing one label's description (manager or owner): the label being
  // edited, the draft, and the state of the save.
  const [editing, setEditing] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const [savingDescription, setSavingDescription] = useState(false);
  const [descriptionError, setDescriptionError] = useState<string | null>(null);
  // Descriptions this page saved, shown until a re-read of the labels agrees.
  // The re-read goes through the label's metadata file, which a click-test
  // measured returning the text from BEFORE the save, so without this the row
  // could show the old description right after a successful Save.
  const [savedDescriptions, setSavedDescriptions] = useState<Record<string, string>>({});
  useEffect(() => {
    setSavedDescriptions((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const l of labels) {
        if (l.name in next && (l.description ?? '').trim() === next[l.name]) {
          delete next[l.name];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [labels]);
  const saveDescription = async (labelName: string) => {
    setSavingDescription(true);
    setDescriptionError(null);
    try {
      const text = draft.trim();
      await updateLabelDescription(server, artifactId, labelName, text);
      setSavedDescriptions((prev) => ({ ...prev, [labelName]: text }));
      setEditing(null);
      onDescriptionChanged?.();
      showToast('Description saved');
    } catch (err) {
      const msg = String((err as Error)?.message ?? '');
      setDescriptionError(
        /Unknown method|has no attribute|method not found/i.test(msg)
          ? 'The annotation service is too old to edit descriptions. Try again after it is updated.'
          : 'Could not save the description. Try again.',
      );
    } finally {
      setSavingDescription(false);
    }
  };
  const [showForm, setShowForm] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Opens on an INCREASE, which is what the prop documents, and not merely on
  // a positive value.
  //
  // `> 0` looked equivalent and was not. This component is unmounted whenever
  // the host opens its finetune view, so the sequence "open the form, cancel
  // it, go to training, come back" remounted it with the counter still at its
  // old value and the effect reopened an empty form the user had dismissed.
  // That repeated for the life of the page, on every round trip.
  //
  // The ref is seeded with the CURRENT value rather than 0, so a mount is not
  // an increase. Seeding it at 0 would reproduce the bug exactly.
  const lastOpenRequest = useRef(openNewLabelForm);
  useEffect(() => {
    if (openNewLabelForm > lastOpenRequest.current) setShowForm(true);
    lastOpenRequest.current = openNewLabelForm;
  }, [openNewLabelForm]);

  const fieldId = useId();
  const nameId = `${fieldId}-label-name`;
  const descriptionId = `${fieldId}-label-description`;

  // A dataset holds at most MAX_LABELS_PER_DATASET labels: one palette colour
  // and one number key each. Enforced here only; the broker has no cap yet.
  const atLabelCap = labels.length >= MAX_LABELS_PER_DATASET;

  const handleCreate = async () => {
    if (!name.trim() || atLabelCap) return;
    setBusy(true);
    setError(null);
    try {
      await createLabel(server, artifactId, name.trim(), description.trim());
      setName('');
      setDescription('');
      setShowForm(false);
      onLabelsChanged();
      showToast(`Label ${name.trim()} added`);
    } catch (err) {
      setError((err as Error).message || 'Failed to create label.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bg-white rounded-2xl border border-gray-200 p-4 h-full flex flex-col">
      <div className="flex items-center justify-between mb-3 shrink-0">
        <h3 className="text-sm font-semibold text-gray-900">
          Labels
          <span className="ml-1.5 text-xs font-normal text-gray-400 tabular-nums" data-testid="label-count">
            {labels.length}/{MAX_LABELS_PER_DATASET}
          </span>
        </h3>
        <button
          onClick={() => setShowForm((s) => !s)}
          disabled={atLabelCap && !showForm}
          title={atLabelCap && !showForm ? `A dataset holds at most ${MAX_LABELS_PER_DATASET} labels.` : undefined}
          className="text-xs font-medium text-purple-600 hover:text-purple-700 transition-colors disabled:text-gray-300 disabled:cursor-not-allowed"
        >
          {showForm ? 'Cancel' : '+ New label'}
        </button>
      </div>
      {/* Visible, not a tooltip: a title never shows on touch or in a screenshot. */}
      {labels.length > MAX_LABELS_PER_DATASET ? (
        // A dataset from before the cap. Labels past the eighth are grey and
        // have no number key on the annotate page. The owner is told how to
        // fix it, anyone else the real count, never one that disagrees with
        // the counter above.
        <p className="-mt-2 mb-3 text-xs text-gray-400 shrink-0" data-testid="label-over-cap-note">
          {role === 'owner' ? OVER_CAP_NOTE : overCapCountNote(labels.length)}
        </p>
      ) : (
        atLabelCap &&
        !showForm && (
          <p className="-mt-2 mb-3 text-xs text-gray-400 shrink-0" data-testid="label-cap-note">
            {MAX_LABELS_PER_DATASET} of {MAX_LABELS_PER_DATASET} labels. Remove one to add another.
          </p>
        )
      )}

      {showForm && (
        <div className="mb-3 p-3 bg-gray-50 rounded-xl space-y-2 shrink-0">
          {/*
            Both fields had a placeholder standing in for a label, so their
            accessible name was empty: a screen reader announced them unnamed
            and an accessible-name locator could not reach them. The labels are
            `sr-only` rather than visible because this form sits in a narrow
            sidebar column and two extra text rows would push the label list
            itself below the fold. A visually hidden <label> is a real label,
            not an aria patch: it is announced, and it is clickable.
          */}
          <label htmlFor={nameId} className="sr-only">Label name</label>
          <input
            id={nameId}
            type="text"
            placeholder="Label name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-purple-500"
            autoFocus
          />
          <label htmlFor={descriptionId} className="sr-only">Label description (optional)</label>
          <input
            id={descriptionId}
            type="text"
            placeholder="Description (optional)"
            value={description}
            maxLength={MAX_LABEL_DESCRIPTION_CHARS}
            onChange={(e) => setDescription(e.target.value)}
            className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-purple-500"
          />
          {error && <p className="text-xs text-red-600">{error}</p>}
          <button
            onClick={handleCreate}
            disabled={busy || !name.trim() || atLabelCap}
            className="w-full px-3 py-1.5 bg-purple-600 text-white rounded-lg hover:bg-purple-700 disabled:bg-gray-300 text-sm font-medium transition-colors"
          >
            {busy ? 'Creating...' : 'Create'}
          </button>
        </div>
      )}

      {labels.length === 0 ? (
        <p className="text-sm text-gray-400">
          {failed
            ? 'Could not read the labels. Refresh the list to try again.'
            : loading
            ? 'Loading labels...'
            : 'No labels yet. Create one to start annotating.'}
        </p>
      ) : (
        <div className="space-y-1.5 flex-1 min-h-0 overflow-y-auto -mx-1 px-1">
          {labels.map((label) => {
            const labelExamples = examples[label.name] ?? [];
            const stemsOfExamples = exampleStems(labelExamples);
            // Count images, not marked saves: two saves of one image are one image.
            const exampleImages = stemsOfExamples.size;
            const progress = labelProgress(labelTotals[label.name], totalImages, stemsOfExamples);
            const shown = shownLabels.includes(label.name);
            const capped = !shown && shownLabels.length >= MAX_SHOWN_LABELS;
            const colour = colours[label.name] ?? null;
            const description =
              label.name in savedDescriptions ? savedDescriptions[label.name] : label.description?.trim();
            return (
              <div
                key={label.name}
                role="checkbox"
                aria-checked={shown}
                aria-disabled={capped}
                data-selected={selectedLabel === label.name ? 'true' : 'false'}
                tabIndex={0}
                data-testid={`label-row-${label.name}`}
                title={
                  capped
                    ? `At most ${MAX_SHOWN_LABELS} labels can be shown at once. Hide one to show another.`
                    : !shown
                      ? `Show ${label.name} on the image`
                      : selectedLabel === label.name
                        ? `Hide ${label.name} on the image`
                        : `Select ${label.name}`
                }
                onClick={() => {
                  if (!capped) onToggleShown(label.name);
                }}
                onKeyDown={(e) => {
                  if ((e.key === ' ' || e.key === 'Enter') && e.target === e.currentTarget) {
                    e.preventDefault();
                    if (!capped) onToggleShown(label.name);
                  }
                }}
                className={`px-3 py-2 rounded-lg transition-colors ${
                  capped ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'
                } ${
                  shown
                    ? selectedLabel === label.name
                      ? 'bg-purple-50 border border-purple-300'
                      : 'bg-gray-50 border border-gray-200'
                    : 'border border-transparent hover:bg-gray-50'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  {/*
                    The label's colour, fixed for the dataset (see labelColours).
                    Grey until the dataset's label order has loaded.
                  */}
                  {onLabelRecords && colour && (colour !== LABEL_COLOUR_UNCOLOURED || chosenColours.includes(label.name)) ? (
                    <DatasetLabelColour
                      server={server}
                      artifactId={artifactId}
                      name={label.name}
                      colour={colour}
                      chosen={chosenColours.includes(label.name)}
                      onSaved={onLabelRecords}
                    />
                  ) : (
                    <span
                      aria-hidden="true"
                      data-testid={`label-colour-${label.name}`}
                      data-colour={colour ?? ''}
                      className={`w-3.5 h-3.5 rounded-full shrink-0 ring-1 ${
                        colour && needsOutline(colour) ? 'ring-gray-500' : 'ring-black/10'
                      }`}
                      style={{ backgroundColor: colour ?? NO_COLOUR }}
                    />
                  )}
                  <span className="text-sm font-medium text-gray-800 truncate">{label.name}</span>
                </div>
                {selectedLabel === label.name && (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        setEditing(label.name);
                        setDraft(label.name in savedDescriptions ? savedDescriptions[label.name] : label.description ?? '');
                        setDescriptionError(null);
                      }}
                      title={`Edit the description of "${label.name}"`}
                      aria-label={`Edit the description of ${label.name}`}
                      data-testid={`label-edit-description-${label.name}`}
                      className="text-gray-300 hover:text-purple-600 transition-colors"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.2 5.2l3.6 3.6M4 20l4.2-.9L19.4 7.9a1.6 1.6 0 000-2.3l-1-1a1.6 1.6 0 00-2.3 0L4.9 15.8 4 20z" />
                      </svg>
                    </button>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteLabel(label.name);
                      }}
                      title={`Delete label "${label.name}"`}
                      className="text-gray-300 hover:text-red-500 transition-colors"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                      </svg>
                    </button>
                  </div>
                )}
                </div>
                {editing === label.name ? (
                  // Clicks and keys here belong to the editor, not to the row.
                  <div
                    className="mt-1 pl-[22px]"
                    onClick={(e) => e.stopPropagation()}
                    onKeyDown={(e) => e.stopPropagation()}
                  >
                    <textarea
                      value={draft}
                      maxLength={MAX_LABEL_DESCRIPTION_CHARS}
                      onChange={(e) => setDraft(e.target.value)}
                      rows={2}
                      autoFocus
                      aria-label={`Description of ${label.name}`}
                      data-testid={`label-description-input-${label.name}`}
                      placeholder="What annotators should mark for this label"
                      className="w-full text-xs border border-gray-200 rounded-md px-2 py-1 focus:outline-none focus:ring-2 focus:ring-purple-300"
                    />
                    <div className="mt-1 flex items-center gap-2">
                      <button
                        onClick={() => saveDescription(label.name)}
                        disabled={savingDescription}
                        data-testid={`label-description-save-${label.name}`}
                        className="px-2 py-0.5 text-xs font-medium rounded-md bg-purple-600 text-white hover:bg-purple-700 disabled:opacity-50"
                      >
                        {savingDescription ? 'Saving...' : 'Save'}
                      </button>
                      <button
                        onClick={() => setEditing(null)}
                        disabled={savingDescription}
                        className="px-2 py-0.5 text-xs font-medium rounded-md text-gray-600 hover:bg-gray-100"
                      >
                        Cancel
                      </button>
                    </div>
                    {descriptionError && (
                      <p className="mt-1 text-xs text-red-600" role="alert">
                        {descriptionError}
                      </p>
                    )}
                  </div>
                ) : (
                  <p
                    className={`mt-0.5 pl-[22px] text-xs line-clamp-2 ${description ? 'text-gray-500' : 'text-gray-300 italic'}`}
                    data-testid={`label-description-${label.name}`}
                  >
                    {description || 'No description'}
                  </p>
                )}
                {onExamplesChanged && editing !== label.name && (
                  <LabelExamples
                    server={server}
                    artifactManager={artifactManager}
                    artifactId={artifactId}
                    label={label.name}
                    colour={colour ?? NO_COLOUR}
                    examples={labelExamples}
                    imageStems={imageStems}
                    onChanged={(next) => onExamplesChanged(label.name, next)}
                    onDraw={(stem) => onDrawExample?.(label.name, stem)}
                  />
                )}
                {progress.sentence && (
                  // One sentence with its denominator and its unit, replacing
                  // `8 · 53%`, where the two numbers answered different
                  // questions. The bar is the same figure as the sentence and
                  // not a second one, which is the whole point of computing it
                  // in one place.
                  <div className="mt-1.5 pl-[22px]" data-testid={`label-progress-${label.name}`}>
                    <p className="text-xs text-gray-500">{progress.sentence}</p>
                    {exampleImages > 0 && (
                      <p className="text-xs text-amber-700" data-testid={`label-examples-${label.name}`}>
                        {exampleImages === 1
                          ? '1 example image, not counted'
                          : `${exampleImages} example images, not counted`}
                      </p>
                    )}
                    <div className="mt-1 h-1 rounded-full bg-gray-100 overflow-hidden">
                      <div
                        className="h-1 rounded-full origin-left transition-transform duration-300 motion-reduce:transition-none"
                        style={{
                          backgroundColor: colour ?? NO_COLOUR,
                          // scaleX rather than width: a transform stays off
                          // the layout path, and this is the only thing on
                          // this row that moves.
                          transform: `scaleX(${(progress.percent ?? 0) / 100})`,
                          transitionTimingFunction: 'cubic-bezier(0.23, 1, 0.32, 1)',
                        }}
                      />
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

export default LabelManager;
