import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import FlowStepBar from '../colab/FlowStepBar';
import { FlowCounts, FlowStepId, flowStepPath, flowSteps, recallDoneCounts } from '../colab/datasetFlow';
import { getDatasetIndex, listSplits } from '../colab/brokerApi';
import { buildAnnotateQuery, toArtifactId } from '../colab/datasetApi';

/**
 * The trail above both training pages.
 *
 * A review found the two reading as different products: one had a breadcrumb
 * and the other a Back button, and the accent colours differed as well, so
 * moving between them looked like leaving one place for another rather than
 * taking a step in one flow. They are the same flow, so they get the same
 * trail.
 *
 * The dataset is named, not aliased. The pages showed the raw
 * `annotation-mst3ebzz-o5px` while the dataset page beside them showed "HPA
 * Demo Dataset"; the alias remains the fallback, because an unreadable name
 * must not cost a reader their way back.
 */

export interface TrainingBreadcrumbProps {
  alias: string;
  /** The dataset's display name, when it could be read. */
  datasetName?: string | null;
  /** Where the reader is, the last crumb, not a link. */
  here: string;
  /** This page's step in the five-step flow, to show the step bar under the trail. */
  step?: FlowStepId;
  /** To read which steps are done, when the dataset page has not measured it in this tab. */
  server?: any;
  /** Whether the dataset has a data split: null while that is being read. Left out, it is read here. */
  hasSplit?: boolean | null;
  /** The page's one way forward, at the right end of the step bar. */
  next?: React.ReactNode;
}

const complete = (c: FlowCounts) => c.imageCount !== null && c.labelCount !== null && c.annotatedCount !== null;

/**
 * Which steps before training are done, for a page opened by its link.
 *
 * A data split answers all three: it holds annotated images of a label.
 * Without one, the dataset's index tells images and labels; whether anything
 * is annotated stays unknown, and is drawn so.
 */
function useDoneCounts(alias: string, server: any, hasSplit: boolean | null | undefined): FlowCounts {
  const kept = recallDoneCounts(alias);
  const known = complete(kept);
  const [read, setRead] = useState<FlowCounts | null>(null);
  useEffect(() => {
    setRead(null);
    if (known || !server || hasSplit === null) return undefined;
    let active = true;
    const id = toArtifactId(alias);
    (async () => {
      try {
        const split = hasSplit ?? (await listSplits(server, id)).length > 0;
        if (split) {
          if (active) setRead({ imageCount: 1, labelCount: 1, annotatedCount: 1 });
          return;
        }
        const index = await getDatasetIndex(server, id);
        if (active) {
          setRead({ imageCount: index.images.length || null, labelCount: index.labels.length || null, annotatedCount: null });
        }
      } catch {
        // Not read: the steps stay plain, which claims nothing.
      }
    })();
    return () => {
      active = false;
    };
  }, [alias, server, hasSplit, known]);
  return {
    imageCount: kept.imageCount ?? read?.imageCount ?? null,
    labelCount: kept.labelCount ?? read?.labelCount ?? null,
    annotatedCount: kept.annotatedCount ?? read?.annotatedCount ?? null,
  };
}

const Crumbs: React.FC<TrainingBreadcrumbProps> = ({ alias, datasetName, here }) => (
  <nav className="mb-4 flex items-center gap-2 text-xs text-gray-500" aria-label="Breadcrumb">
    {/* "Your datasets", not the page's own name: on the configuration page
        that name, "Train a model", is also the last crumb, and a trail
        starting and ending on the same words reads as going nowhere. */}
    <Link to="/colab" className="hover:text-gray-700 transition-colors">
      Your datasets
    </Link>
    <span aria-hidden="true">/</span>
    <Link to={`/colab/${alias}`} className="hover:text-gray-700 transition-colors">
      {datasetName || alias}
    </Link>
    <span aria-hidden="true">/</span>
    <span className="text-gray-700">{here}</span>
  </nav>
);

const TrainingBreadcrumb: React.FC<TrainingBreadcrumbProps> = (props) => {
  const navigate = useNavigate();
  const { alias, step, server, hasSplit, next } = props;
  const counts = useDoneCounts(alias, step ? server : null, hasSplit);
  if (!step) return <Crumbs {...props} />;
  const steps = flowSteps({ here: step, ...counts, hasFinishedRun: null });
  const artifactId = toArtifactId(alias);
  const ids = { artifactId, alias, annotateQuery: (l: string) => buildAnnotateQuery(artifactId, l) };
  return (
    <>
      <Crumbs {...props} />
      <div className="mb-4 px-3 py-2 bg-white border border-gray-200 rounded-xl">
        <FlowStepBar
          steps={steps}
          // No label is known here, so the dataset page takes the first one for Annotate.
          onGo={(s) => { if (s !== step) navigate(flowStepPath(s, ids, null)); }}
          next={next}
        />
      </div>
    </>
  );
};

export default TrainingBreadcrumb;
