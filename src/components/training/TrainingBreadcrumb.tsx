import React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import FlowStepBar from '../colab/FlowStepBar';
import { FlowStepId, flowStepPath, flowSteps, recallDoneCounts } from '../colab/datasetFlow';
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
  /**
   * This page's step in the five-step flow, to show the step bar under the
   * trail. The training pages do not load the dataset's counts, so earlier
   * steps show as open rather than done; none is ever shown locked.
   */
  step?: FlowStepId;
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
  const { alias, step } = props;
  if (!step) return <Crumbs {...props} />;
  // What the dataset page last measured in this tab, positive counts only
  // (see recallDoneCounts); unknown otherwise.
  const steps = flowSteps({ here: step, ...recallDoneCounts(alias), hasFinishedRun: null });
  const artifactId = toArtifactId(alias);
  const ids = { artifactId, alias, annotateQuery: (l: string) => buildAnnotateQuery(artifactId, l) };
  return (
    <>
      <Crumbs {...props} />
      <div className="mb-4 px-3 py-2 bg-white border border-gray-200 rounded-xl">
        <FlowStepBar
          steps={steps}
          // No label is known here, so Annotate opens the dataset page, where one is picked.
          onGo={(s) => navigate(flowStepPath(s, ids, null) ?? `/colab/${alias}`)}
        />
      </div>
    </>
  );
};

export default TrainingBreadcrumb;
