import React, { useEffect, useId, useState, useRef } from 'react';
import Tooltip from '@mui/material/Tooltip';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import { DatasetLabelRef, LabelTotals } from './datasetApi';
import { labelProgress } from './labelProgress';
import { createLabel } from './brokerApi';
import { LABEL_PALETTE } from './ImagePreview';

export interface LabelManagerProps {
  server: any;
  artifactId: string;
  role: 'owner' | 'manager';
  /** Already sorted by the parent (percentage annotated desc, then total desc). */
  labels: DatasetLabelRef[];
  labelTotals: Record<string, LabelTotals>;
  totalImages: number;
  selectedLabel: string;
  onSelectLabel: (label: string) => void;
  onLabelsChanged: () => void;
  onAnnotateLabel: (label: string) => void;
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
}

const rgb = ([r, g, b]: [number, number, number]) => `rgb(${r}, ${g}, ${b})`;

// F4 (colab-rework-plan.md): list/create labels via `broker.create_label`,
// with per-label annotated counts. Each row's inline "Annotate" action jumps
// straight into annotation for that label, skipping LabelSelectDialog (F4a)
// since the label is already explicit here.
const LabelManager: React.FC<LabelManagerProps> = ({
  server,
  artifactId,
  labels,
  labelTotals,
  totalImages,
  selectedLabel,
  onSelectLabel,
  onLabelsChanged,
  onAnnotateLabel,
  onDeleteLabel,
  openNewLabelForm = 0,
}) => {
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

  const handleCreate = async () => {
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await createLabel(server, artifactId, name.trim(), description.trim());
      setName('');
      setDescription('');
      setShowForm(false);
      onLabelsChanged();
    } catch (err) {
      setError((err as Error).message || 'Failed to create label.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="bg-white rounded-2xl border border-gray-200 p-4 h-full flex flex-col">
      <div className="flex items-center justify-between mb-3 shrink-0">
        <h3 className="text-sm font-semibold text-gray-900">Labels</h3>
        <button
          onClick={() => setShowForm((s) => !s)}
          className="text-xs font-medium text-purple-600 hover:text-purple-700 transition-colors"
        >
          {showForm ? 'Cancel' : '+ New label'}
        </button>
      </div>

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
            onChange={(e) => setDescription(e.target.value)}
            className="w-full px-3 py-1.5 text-sm border border-gray-300 rounded-lg focus:ring-2 focus:ring-purple-500 focus:border-purple-500"
          />
          {error && <p className="text-xs text-red-600">{error}</p>}
          <button
            onClick={handleCreate}
            disabled={busy || !name.trim()}
            className="w-full px-3 py-1.5 bg-purple-600 text-white rounded-lg hover:bg-purple-700 disabled:bg-gray-300 text-sm font-medium transition-colors"
          >
            {busy ? 'Creating...' : 'Create'}
          </button>
        </div>
      )}

      {labels.length === 0 ? (
        <p className="text-sm text-gray-400">No labels yet. Create one to start annotating.</p>
      ) : (
        <div className="space-y-1.5 flex-1 min-h-0 overflow-y-auto -mx-1 px-1">
          {labels.map((label, i) => {
            const progress = labelProgress(labelTotals[label.name], totalImages);
            return (
              <div
                key={label.name}
                onClick={() => onSelectLabel(label.name)}
                className={`px-3 py-2 rounded-lg cursor-pointer transition-colors ${
                  selectedLabel === label.name
                    ? 'bg-purple-50 border border-purple-300'
                    : 'border border-transparent hover:bg-gray-50'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className="w-2.5 h-2.5 rounded-full shrink-0"
                    style={{ backgroundColor: rgb(LABEL_PALETTE[i % LABEL_PALETTE.length]) }}
                  />
                  <span className="text-sm font-medium text-gray-800 truncate">{label.name}</span>
                  <Tooltip
                    title={label.description?.trim() || 'No description provided'}
                    placement="top"
                    arrow
                  >
                    <InfoOutlinedIcon
                      sx={{ fontSize: '0.9rem', color: 'text.disabled', cursor: 'help', flexShrink: 0 }}
                      onClick={(e) => e.stopPropagation()}
                    />
                  </Tooltip>
                </div>
                {selectedLabel === label.name && (
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onAnnotateLabel(label.name);
                      }}
                      title={`Annotate ${label.name}`}
                      className="text-xs font-medium text-purple-600 hover:text-purple-700"
                    >
                      Annotate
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
                {progress.sentence && (
                  // One sentence with its denominator and its unit, replacing
                  // `8 · 53%`, where the two numbers answered different
                  // questions. The bar is the same figure as the sentence and
                  // not a second one, which is the whole point of computing it
                  // in one place.
                  <div className="mt-1.5 pl-[18px]" data-testid={`label-progress-${label.name}`}>
                    <p className="text-xs text-gray-500">{progress.sentence}</p>
                    <div className="mt-1 h-1 rounded-full bg-gray-100 overflow-hidden">
                      <div
                        className="h-1 rounded-full origin-left transition-transform duration-300 motion-reduce:transition-none"
                        style={{
                          backgroundColor: rgb(LABEL_PALETTE[i % LABEL_PALETTE.length]),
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
