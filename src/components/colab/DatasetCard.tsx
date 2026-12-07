import React from 'react';
import { LABEL_PALETTE } from './ImagePreview';
import { BrokerRole } from './brokerApi';
import { formatDatasetDescription } from './datasetApi';
import { DatasetProgress } from './datasetProgress';

export interface DatasetCardLabel {
  name: string;
  description?: string;
}

export interface DatasetCardProps {
  name: string;
  description?: string;
  role?: BrokerRole;
  labels: DatasetCardLabel[];
  labelsLoading?: boolean;
  /**
   * How far the whole dataset has got. A PROP, not derived here, for the same
   * reason `AnnotationStatsView` takes one: the moment a component works a
   * progress figure out for itself there are two definitions of it in the app,
   * which is the defect `labelProgress` exists to close. `null` or absent
   * means not known yet, and nothing is rendered.
   */
  progress?: DatasetProgress | null;
  onOpen: () => void;
}

// `owner` is deliberately absent. The row's own section heading says whose
// dataset it is, so the pill repeated it on every row of the longest section.
// The two that stay differ BETWEEN rows of the shared section and change what
// opening the dataset does, which is the only thing a pill is worth.
const ROLE_STYLES: Record<string, string> = {
  manager: 'bg-blue-50 text-blue-700 ring-1 ring-blue-100',
  annotator: 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-100',
  public: 'bg-gray-100 text-gray-600 ring-1 ring-gray-200',
};

const rgb = ([r, g, b]: [number, number, number]) => `rgb(${r}, ${g}, ${b})`;

/**
 * One full-width row per dataset.
 *
 * F2 landing card (colab-rework-plan.md): every role gets exactly ONE entry
 * point here, regardless of what happens after the click (owner/manager go
 * straight to the dataset, annotators are routed through LabelSelectDialog by
 * the caller). The corrected design rules out a second, role-conditional entry
 * point on the row itself, which is why the whole row is the button and the
 * chevron is an icon inside it rather than a second control beside it.
 */
const DatasetCard: React.FC<DatasetCardProps> = ({
  name,
  description,
  role,
  labels,
  labelsLoading,
  progress,
  onOpen,
}) => {
  const pill = role && ROLE_STYLES[role] ? role : null;

  return (
    <button
      type="button"
      onClick={onOpen}
      data-testid="dataset-row"
      className="group w-full text-left bg-white rounded-xl border border-gray-200 hover:border-blue-300 hover:shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 active:scale-[0.998] transition-all px-5 py-4"
    >
      <div className="flex items-baseline gap-2">
        <h3 className="font-semibold text-gray-900 truncate" title={name}>
          {name}
        </h3>
        {pill && (
          <span
            data-testid="dataset-role"
            className={`shrink-0 text-xs font-medium px-2 py-0.5 rounded-full ${ROLE_STYLES[pill]}`}
          >
            {pill}
          </span>
        )}
        <span className="flex-1" />
        <svg
          className="w-4 h-4 shrink-0 text-gray-300 group-hover:text-blue-500 transition-colors"
          fill="none"
          viewBox="0 0 24 24"
          stroke="currentColor"
          strokeWidth={2}
          aria-hidden="true"
        >
          <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
        </svg>
      </div>

      <p className="text-sm text-gray-500 truncate mt-0.5">{formatDatasetDescription(description)}</p>

      <div className="mt-3 flex items-center gap-3">
        <div className="flex flex-wrap gap-1.5 min-h-[1.25rem]">
          {labelsLoading ? (
            <>
              <span className="h-5 w-16 rounded-full bg-gray-100 animate-pulse" />
              <span className="h-5 w-20 rounded-full bg-gray-100 animate-pulse" />
            </>
          ) : labels.length === 0 ? (
            <span className="text-xs text-gray-400">No labels yet</span>
          ) : (
            // The NAME and its colour, and no number. The chip used to carry
            // a bare count: `cells · 8` beside `8 of 15 images annotated` is
            // the same 8 printed twice, once without a denominator and once
            // with, which is the ambiguity the figure exists to remove. On a
            // dataset with eleven labels it was eleven `· 0`s. The per-label
            // breakdown, with its own denominators, is on the dataset page.
            labels.map((label, i) => (
              <span
                key={label.name}
                className="text-xs font-medium px-2 py-0.5 rounded-full text-white"
                style={{ backgroundColor: rgb(LABEL_PALETTE[i % LABEL_PALETTE.length]) }}
              >
                {label.name}
              </span>
            ))
          )}
        </div>

        {progress?.sentence && (
          <div className="ml-auto flex items-center gap-2 shrink-0" data-testid="dataset-progress">
            <p className="text-xs text-gray-500 tabular-nums">{progress.sentence}</p>
            <div className="w-16 h-1 rounded-full bg-gray-100 overflow-hidden">
              <div
                className="h-1 rounded-full bg-blue-500 origin-left transition-transform duration-300 motion-reduce:transition-none"
                data-testid="dataset-progress-fill"
                style={{
                  transform: `scaleX(${(progress.percent ?? 0) / 100})`,
                  transitionTimingFunction: 'cubic-bezier(0.23, 1, 0.32, 1)',
                }}
              />
            </div>
          </div>
        )}
      </div>
    </button>
  );
};

export default DatasetCard;
