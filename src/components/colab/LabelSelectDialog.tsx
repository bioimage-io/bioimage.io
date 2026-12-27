import React, { useEffect, useState } from 'react';
import {
  DatasetLabelRef,
  discoverLabelsWithStatus,
  getAnnotatedStems,
  pLimit,
} from './datasetApi';

// F4a (colab-rework-plan.md): shared by the landing page (F2, annotator/public
// "Open" on a shared dataset) and the dataset overview's provisional
// owner/manager annotation entry (F4). Reads labels directly through
// datasetApi + withStageRetry against the artifact-manager, not the broker:
// once a dataset appears in "shared with you" the broker has already granted
// read access, so a direct read always succeeds and sidesteps broker
// round-trips for something this simple.
export interface LabelSelectDialogProps {
  artifactManager: any;
  artifactId: string;
  role?: 'owner' | 'manager' | 'annotator' | 'public' | 'none';
  onClose: () => void;
  onSelect: (label: string) => void;
  canCreateLabel?: boolean;
  onCreateLabel?: () => void;
  /**
   * Refuse a label with no annotations, for the callers where picking one is a
   * dead end.
   *
   * OPT-IN, and that is the point. Two of the three callers open this dialog to
   * START annotating, where a label with nothing in it yet is exactly the one
   * you want. Only the training route cannot use one: a run on a label with no
   * masks is accepted, ingests nothing and dies with "No training pairs with
   * foreground labels after ingestion". A click-through picked one ("soma", 0
   * annotated) from a dialog that showed the count and let it through anyway.
   */
  requireAnnotations?: boolean;
}

const LabelSelectDialog: React.FC<LabelSelectDialogProps> = ({
  artifactManager,
  artifactId,
  role,
  onClose,
  onSelect,
  canCreateLabel = false,
  onCreateLabel,
  requireAnnotations = false,
}) => {
  const [labels, setLabels] = useState<DatasetLabelRef[] | null>(null);
  const [counts, setCounts] = useState<Record<string, number>>({});
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    setError(null);

    (async () => {
      try {
        const { labels: found, listed } = await discoverLabelsWithStatus(artifactManager, artifactId);
        if (!active) return;
        // Not read is not the same as none.
        if (!listed && found.length === 0) {
          setError('Could not read the labels of this dataset.');
          return;
        }
        setLabels(found);

        const limit = pLimit(4);
        await Promise.all(
          found.map((label) =>
            limit(async () => {
              try {
                const stems = await getAnnotatedStems(artifactManager, artifactId, label.name, true);
                if (active) {
                  setCounts((prev) => ({ ...prev, [label.name]: stems.size }));
                }
              } catch {
                // best-effort count, leave the label without one
              }
            }),
          ),
        );
      } catch (err) {
        if (active) setError((err as Error).message || 'Failed to load labels.');
      }
    })();

    return () => {
      active = false;
    };
  }, [artifactManager, artifactId, attempt]);

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Choose a label"
        className="bg-white rounded-2xl shadow-lg max-w-sm w-full mx-4 max-h-[80vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="p-5 border-b border-gray-200 flex items-center justify-between">
          <h2 className="text-base font-semibold text-gray-900">Choose a label</h2>
          <button onClick={onClose} className="text-gray-400 hover:text-gray-600 transition-colors">
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-2">
          {error && (
            <div className="flex items-center justify-between gap-3 p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-600">
              <span>{error}</span>
              <button
                type="button"
                onClick={() => setAttempt((n) => n + 1)}
                className="shrink-0 font-medium underline hover:no-underline"
              >
                Try again
              </button>
            </div>
          )}

          {!error && labels === null && (
            <div className="flex items-center justify-center py-6">
              <svg className="w-6 h-6 animate-spin text-purple-600" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
              </svg>
            </div>
          )}

          {labels !== null && labels.length === 0 && (
            <div className="text-center py-6">
              <p className="text-sm text-gray-500 mb-3">No labels have been created for this dataset yet.</p>
              {canCreateLabel && onCreateLabel ? (
                <button
                  onClick={onCreateLabel}
                  className="px-4 py-2 bg-purple-600 text-white rounded-lg hover:bg-purple-700 text-sm font-medium transition-colors"
                >
                  Create label
                </button>
              ) : (
                <p className="text-xs text-gray-400">
                  {role === 'owner' || role === 'manager'
                    ? 'Open the dataset overview to create one.'
                    : 'Ask the dataset owner to create one.'}
                </p>
              )}
            </div>
          )}

          {labels !== null &&
            labels.map((label) => {
              const count = counts[label.name];
              // KNOWN TO BE ZERO, not merely unknown. The count is fetched
              // per label and a failed read leaves it undefined, which must
              // stay selectable: refusing a label because its count could not
              // be read would block a label that is perfectly usable.
              const empty = requireAnnotations && count === 0;
              return (
                <button
                  key={label.name}
                  onClick={() => onSelect(label.name)}
                  disabled={empty}
                  className={`w-full text-left px-4 py-3 rounded-xl border transition-colors flex items-center justify-between gap-3 ${
                    empty
                      ? 'border-gray-200 bg-gray-50 cursor-not-allowed'
                      : 'border-gray-200 hover:border-purple-400 hover:bg-purple-50'
                  }`}
                >
                  <div className="min-w-0">
                    <div className={`font-medium truncate ${empty ? 'text-gray-400' : 'text-gray-900'}`}>
                      {label.name}
                    </div>
                    {empty ? (
                      // The REASON, visible rather than hovered. A greyed row
                      // with no explanation is the same dead end one click
                      // later.
                      <div className="text-xs text-amber-700">
                        Nothing is annotated for this label yet, so there is nothing to train on.
                      </div>
                    ) : (
                      label.description && (
                        <div className="text-xs text-gray-500 truncate">{label.description}</div>
                      )
                    )}
                  </div>
                  <span className="text-xs text-gray-400 shrink-0">
                    {count !== undefined ? `${count} annotated` : ''}
                  </span>
                </button>
              );
            })}
        </div>
      </div>
    </div>
  );
};

export default LabelSelectDialog;
