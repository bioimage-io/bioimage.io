import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  DatasetLabelRef,
  DatasetSummaryBasic,
  discoverLabelsWithStatus,
  getAnnotatedStems,
  listImages,
  listMyDatasetsBasic,
  pLimit,
  toAlias,
} from './datasetApi';
import { SharedDatasetSummary, getDataset, listMyDatasets as listSharedDatasets } from './brokerApi';
import { datasetProgress } from './datasetProgress';
import { DatasetSources, DatasetThumb, sourcesOf } from './datasetSources';
import DatasetCard from './DatasetCard';
import { inStoredOrder } from './labelColours';
import CreateDatasetModal from './CreateDatasetModal';
import LabelSelectDialog from './LabelSelectDialog';

export interface DatasetListProps {
  user: any;
  server: any;
  artifactManager: any;
  onRequireLogin: () => void;
}

// F2 (colab-rework-plan.md): the /colab landing state once no dataset is
// selected. Own datasets read directly (owner already holds `*`); shared
// datasets come from the broker's index, which is the only place role
// (manager/annotator/public) and the "shared with you" membership live.
//
// §23.4 item 5: cards render as soon as name + description are known (phase
// 1), then each card hydrates its own labels and per-label annotation-file
// counts independently (phase 2) behind a skeleton, never blocking on the
// slowest dataset in the list. Own datasets need a per-artifact label-
// discovery call (`ownLabels` starts undefined = loading); the broker
// already bundles labels into its single "shared with you" call, so that
// column only has counts left to hydrate.
/**
 * How many of this page's artifact reads may be in flight at once.
 *
 * Exported so a test can size its fixture against it rather than against a
 * number copied by hand: a case that only discriminates at one concurrency
 * stops discriminating the moment somebody changes it. A test that asserts the
 * PEAK must still use its own literal, because the thing it is guarding
 * against is this constant being raised.
 */
export const LIST_CONCURRENCY = 4;

const DatasetList: React.FC<DatasetListProps> = ({ user, server, artifactManager, onRequireLogin }) => {
  const navigate = useNavigate();

  const [ownDatasets, setOwnDatasets] = useState<DatasetSummaryBasic[] | null>(null);
  const [ownLabels, setOwnLabels] = useState<Record<string, DatasetLabelRef[]>>({});
  // Whether each own dataset's labels are in the broker's stored order, which
  // the chip colours are derived from. False when only the files were read.
  const [ownLabelOrderKnown, setOwnLabelOrderKnown] = useState<Record<string, boolean>>({});
  const [sharedDatasets, setSharedDatasets] = useState<SharedDatasetSummary[] | null>(null);
  // The annotated STEMS, not their count. The row's one progress figure is the
  // intersection across labels (see `datasetProgress`), which the sizes alone
  // cannot give: 3 and 3 could be the same three images or six different ones.
  // The per-label chip count is `.size` of these, derived at render.
  const [labelStems, setLabelStems] = useState<Record<string, Record<string, Set<string>>>>({});
  // The DENOMINATOR, one listing per dataset. A dataset whose listing has not
  // answered, or was refused, stays absent rather than 0, so the row says
  // nothing instead of claiming the dataset is empty.
  const [imageTotals, setImageTotals] = useState<Record<string, number>>({});
  // By source, from the same listing. Absent until it answers, like the total.
  const [imageSources, setImageSources] = useState<Record<string, DatasetSources>>({});
  const [error, setError] = useState<string | null>(null);
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [labelDialogFor, setLabelDialogFor] = useState<SharedDatasetSummary | null>(null);

  useEffect(() => {
    let active = true;
    const limit = pLimit(LIST_CONCURRENCY);
    /**
     * NEVER await this from inside another `limit(...)` task.
     *
     * `pLimit` releases a slot only when a task's promise settles, so a task
     * that waits for another limited task holds its slot while that one sits
     * in the queue behind it. Four such tasks hold all four slots and nothing
     * in the queue ever starts again.
     *
     * That is not hypothetical, and it is what this change fixes. Measured on
     * the live page with 14 owned datasets: four rows resolved, the other ten
     * were still pulsing their loading skeleton when the run ended at t+113s,
     * and no label chip ever showed a count. There is no error, no warning and
     * no failed request; the page simply never finishes. A standalone
     * reproduction of this exact limiter puts the threshold at
     * `LIST_CONCURRENCY` datasets for your own column.
     *
     * So every caller schedules it from OUTSIDE a limited task, after that
     * task has released its slot.
     */
    const collectLabelCounts = (artifactId: string, labels: Array<{ name: string }>) =>
      Promise.all(
        labels.map((label) =>
          limit(async () => {
            try {
              const stems = await getAnnotatedStems(artifactManager, artifactId, label.name);
              if (active) {
                setLabelStems((prev) => ({
                  ...prev,
                  [artifactId]: { ...prev[artifactId], [label.name]: stems },
                }));
              }
            } catch {
              // best-effort count
            }
          }),
        ),
      );

    // The denominator. One extra listing per dataset, alongside the label
    // discovery and the per-label reads this effect already makes, because a
    // progress figure without its denominator is the defect on the dataset
    // page that `labelProgress` was written to close, and a count here with
    // no total would be the same thing on the list.
    const collectImageTotal = (artifactId: string) =>
      limit(async () => {
        try {
          const images = await listImages(artifactManager, artifactId);
          if (active) {
            setImageTotals((prev) => ({ ...prev, [artifactId]: images.length }));
            setImageSources((prev) => ({ ...prev, [artifactId]: sourcesOf(images) }));
          }
        } catch {
          // Left ABSENT, not zeroed. An annotator refused the listing would
          // otherwise see "0 of 0" on a dataset full of images.
        }
      });

    // Each column resolves independently so "Your datasets" and "Shared with
    // you" each show their own spinner only while that column's own fetch is
    // in flight, instead of a single joint spinner gating both
    // (colab-rework-plan.md §21 item 3).
    (async () => {
      try {
        const own = await listMyDatasetsBasic(artifactManager, user);
        if (!active) return;
        setOwnDatasets(own);
        // Phase 2: each dataset's labels (and, once known, its label
        // counts) hydrate independently — one slow `discoverLabels` call
        // never holds up the rest of the column.
        own.forEach((d) => {
          collectImageTotal(d.artifact_id);
          limit(async () => {
            let files: DatasetLabelRef[] = [];
            let order: Array<{ name: string }> | null = null;
            const [filesRead, orderRead] = await Promise.allSettled([
              discoverLabelsWithStatus(artifactManager, d.artifact_id),
              server ? getDataset(server, d.artifact_id) : Promise.reject(new Error('not connected')),
            ]);
            if (filesRead.status === 'fulfilled') files = filesRead.value.labels;
            const filesComplete = filesRead.status === 'fulfilled' && filesRead.value.listed;
            if (orderRead.status === 'fulfilled') order = orderRead.value.labels ?? [];
            if (!active) return [];
            // The broker's stored order first (the chip colours come from
            // it, as on the dataset page), then any label only the files have.
            // When the files were really read, they are the whole listing, so
            // a label only the record lists is left out, as on the dataset
            // page. A refused listing is not: the record's labels then stay.
            const labels = order
              ? (inStoredOrder(order, files, filesComplete) as DatasetLabelRef[])
              : files;
            setOwnLabels((prev) => ({ ...prev, [d.artifact_id]: labels }));
            setOwnLabelOrderKnown((prev) => ({ ...prev, [d.artifact_id]: order !== null }));
            return labels;
          }).then((labels) => {
            // Outside the task above, so its slot is already free.
            if (active && labels.length) collectLabelCounts(d.artifact_id, labels);
          });
        });
      } catch (err) {
        if (active) setError((err as Error).message || 'Failed to load your datasets.');
      }
    })();

    (async () => {
      try {
        const shared = server ? await listSharedDatasets(server).catch(() => ({ shared: [] })) : { shared: [] };
        if (!active) return;
        const sharedList = shared.shared || [];
        setSharedDatasets(sharedList);
        sharedList.forEach((d) => {
          collectImageTotal(d.artifact_id);
          // Not wrapped in `limit`: each read inside it is limited already,
          // and the wrapper only added a slot held while they queued.
          collectLabelCounts(d.artifact_id, d.labels);
        });
      } catch (err) {
        if (active) setError((err as Error).message || 'Failed to load shared datasets.');
      }
    })();

    return () => {
      active = false;
    };
  }, [artifactManager, server, user]);

  const handleCreateClick = () => {
    if (!user?.email) {
      onRequireLogin();
      return;
    }
    setShowCreateModal(true);
  };

  const openOwnDataset = (artifactId: string) => {
    navigate(`/colab/${toAlias(artifactId)}`);
  };

  const openSharedDataset = (dataset: SharedDatasetSummary) => {
    if (dataset.role === 'manager') {
      navigate(`/colab/${toAlias(dataset.artifact_id)}`);
    } else {
      setLabelDialogFor(dataset);
    }
  };

  const ownLoading = ownDatasets === null;

  const progressOf = (artifactId: string, labels: Array<{ name: string }>) =>
    datasetProgress(
      labelStems[artifactId],
      labels.map((label) => label.name),
      imageTotals[artifactId] ?? 0,
    );

  // ABSENT when empty, not present and empty. The review's step 1 finding was
  // two dashed boxes saying nothing is there, taking two thirds of the page.
  // A section nobody has shared anything into is not news.
  const sharedToShow = sharedDatasets && sharedDatasets.length > 0 ? sharedDatasets : null;

  return (
    <div className="w-full max-w-5xl mx-auto px-4 py-10">
      <div className="flex items-center justify-between mb-8">
        <div>
          <h1 className="text-2xl font-semibold text-gray-900">Your annotation datasets</h1>
          <p className="text-sm text-gray-500 mt-1">Create a dataset, or open one shared with you.</p>
        </div>
        <button
          onClick={handleCreateClick}
          className="px-5 py-2.5 bg-gradient-to-r from-purple-600 to-pink-600 text-white rounded-xl hover:from-purple-700 hover:to-pink-700 font-medium shadow-sm hover:shadow-md active:scale-[0.98] transition-all"
        >
          Create dataset
        </button>
      </div>

      {error && (
        <div className="mb-6 p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-600">{error}</div>
      )}

      {/* STACKED, not two columns. A row carries the whole width, so a name
          has room to be read and the state of the dataset has somewhere to
          live. The second column took half the width whether or not anything
          was in it. */}
      <div className="space-y-10">
        <section>
          <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide mb-3">Your datasets</h2>
          {ownLoading ? (
            <div className="flex items-center justify-center py-16">
              <svg className="w-8 h-8 animate-spin text-purple-600" fill="none" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
              </svg>
            </div>
          ) : ownDatasets && ownDatasets.length > 0 ? (
            <div className="grid grid-cols-1 gap-3">
              {ownDatasets.map((dataset) => (
                <DatasetCard
                  key={dataset.artifact_id}
                  name={dataset.name}
                  description={dataset.description}
                  labels={ownLabels[dataset.artifact_id] ?? []}
                  labelsLoading={ownLabels[dataset.artifact_id] === undefined}
                  labelOrderKnown={ownLabelOrderKnown[dataset.artifact_id] ?? false}
                  progress={progressOf(dataset.artifact_id, ownLabels[dataset.artifact_id] ?? [])}
                  sources={imageSources[dataset.artifact_id] ?? null}
                  thumbnail={
                    <DatasetThumb
                      server={server}
                      artifactId={dataset.artifact_id}
                      stem={imageSources[dataset.artifact_id]?.firstStem ?? null}
                    />
                  }
                  onOpen={() => openOwnDataset(dataset.artifact_id)}
                />
              ))}
            </div>
          ) : (
            <div className="text-sm text-gray-400 border border-dashed border-gray-200 rounded-xl p-6 text-center">
              No datasets yet. Create one to get started.
            </div>
          )}
        </section>

        {/* No spinner either, and nothing at all until there is something.
            A section that is empty for most people must not announce itself
            twice, once as a spinner and once as a box saying it is empty. */}
        {sharedToShow && (
          <section>
            <h2 className="text-sm font-semibold text-gray-500 uppercase tracking-wide mb-3">Shared with you</h2>
            <div className="grid grid-cols-1 gap-3">
              {sharedToShow.map((dataset) => (
                <DatasetCard
                  key={dataset.artifact_id}
                  name={dataset.name}
                  description={dataset.description}
                  role={dataset.role}
                  labels={dataset.labels}
                  progress={progressOf(dataset.artifact_id, dataset.labels)}
                  sources={imageSources[dataset.artifact_id] ?? null}
                  thumbnail={
                    <DatasetThumb
                      server={server}
                      artifactId={dataset.artifact_id}
                      stem={imageSources[dataset.artifact_id]?.firstStem ?? null}
                    />
                  }
                  onOpen={() => openSharedDataset(dataset)}
                />
              ))}
            </div>
          </section>
        )}
      </div>

      {showCreateModal && (
        <CreateDatasetModal
          server={server}
          user={user}
          artifactManager={artifactManager}
          onClose={() => setShowCreateModal(false)}
          onCreated={(artifactId, folderHandle) =>
            navigate(`/colab/${toAlias(artifactId)}`, { state: { folderHandle } })
          }
        />
      )}

      {labelDialogFor && (
        <LabelSelectDialog
          artifactManager={artifactManager}
          artifactId={labelDialogFor.artifact_id}
          role={labelDialogFor.role}
          onClose={() => setLabelDialogFor(null)}
          onSelect={(label) => {
            const artifactId = labelDialogFor.artifact_id;
            setLabelDialogFor(null);
            navigate(`/colab/annotate?session_id=${encodeURIComponent(artifactId)}&label=${encodeURIComponent(label)}`);
          }}
        />
      )}
    </div>
  );
};

export default DatasetList;
