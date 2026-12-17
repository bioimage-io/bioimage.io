import React from 'react';
import { labelColoursFor, needsOutline } from './labelColours';
import { BrokerRole } from './brokerApi';
import { formatDatasetDescription } from './datasetApi';
import { DatasetProgress } from './datasetProgress';
import type { DatasetSources } from './datasetSources';

export interface DatasetCardLabel {
  name: string;
  description?: string;
}

export interface DatasetCardProps {
  name: string;
  description?: string;
  role?: BrokerRole;
  /** In the broker's stored order: each chip's colour is derived from it. */
  labels: DatasetCardLabel[];
  labelsLoading?: boolean;
  /**
   * False when `labels` came from the files only, without the broker's order.
   * The chips are then drawn grey: a colour from the wrong order would
   * belong to another label on the dataset page.
   */
  labelOrderKnown?: boolean;
  /**
   * How far the whole dataset has got. A PROP, not derived here, for the same
   * reason `AnnotationStatsView` takes one: the moment a component works a
   * progress figure out for itself there are two definitions of it in the app,
   * which is the defect `labelProgress` exists to close. `null` or absent
   * means not known yet, and nothing is rendered.
   */
  progress?: DatasetProgress | null;
  /**
   * Images by source. Absent or null until the listing answers, and then
   * nothing is drawn rather than a zero that has not been measured.
   */
  sources?: Pick<DatasetSources, 'uploaded' | 'linked'> | null;
  /** The thumbnail tile, rendered by the caller (it needs the server). */
  thumbnail?: React.ReactNode;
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

const PENDING_COLOUR = '#9ca3af';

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
  labelOrderKnown = true,
  progress,
  sources,
  thumbnail,
  onOpen,
}) => {
  const pill = role && ROLE_STYLES[role] ? role : null;

  return (
    <button
      type="button"
      onClick={onOpen}
      data-testid="dataset-row"
      className="group w-full text-left bg-white rounded-xl border border-gray-200 hover:border-blue-300 hover:shadow-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 active:scale-[0.998] transition-all px-5 py-4 flex gap-4"
    >
      {thumbnail}
      <div className="min-w-0 flex-1">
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

      {sources && sources.uploaded + sources.linked > 0 && (
        <div className="mt-1.5 flex items-center gap-1.5" data-testid="dataset-sources">
          {sources.uploaded > 0 && (
            <span
              data-testid="dataset-source-uploaded"
              className="inline-flex items-center gap-1 rounded-md bg-gray-100 px-1.5 py-0.5 text-[11px] font-medium text-gray-600 tabular-nums"
            >
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                <path d="M12 16V4m0 0l-4 4m4-4l4 4M4 16v3a1 1 0 001 1h14a1 1 0 001-1v-3" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              {sources.uploaded} uploaded
            </span>
          )}
          {sources.linked > 0 && (
            <span
              data-testid="dataset-source-linked"
              className="inline-flex items-center gap-1 rounded-md bg-indigo-50 px-1.5 py-0.5 text-[11px] font-medium text-indigo-700 tabular-nums"
            >
              <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                <path d="M10 14a4 4 0 005.66 0l3-3a4 4 0 00-5.66-5.66l-1 1M14 10a4 4 0 00-5.66 0l-3 3a4 4 0 005.66 5.66l1-1" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              {sources.linked} OME-Zarr
            </span>
          )}
        </div>
      )}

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
            // The same colour the label has on the dataset and annotate pages
            // (labelColours), as a dot: text on a yellow or white chip would
            // not read.
            (() => {
              const colours = labelOrderKnown ? labelColoursFor(labels) : {};
              return labels.map((label) => {
                const colour = colours[label.name] ?? PENDING_COLOUR;
                return (
                  <span
                    key={label.name}
                    data-testid={`dataset-label-chip-${label.name}`}
                    data-colour={colours[label.name] ?? ''}
                    className="inline-flex items-center gap-1.5 text-xs font-medium px-2 py-0.5 rounded-full bg-white text-gray-700 ring-1 ring-gray-200"
                  >
                    <span
                      aria-hidden="true"
                      className={`w-2 h-2 rounded-full ${needsOutline(colour) ? 'ring-1 ring-gray-500' : ''}`}
                      style={{ backgroundColor: colour }}
                    />
                    {label.name}
                  </span>
                );
              });
            })()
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
      </div>
    </button>
  );
};

export default DatasetCard;
