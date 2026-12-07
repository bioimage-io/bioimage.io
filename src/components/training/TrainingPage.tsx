import React from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import FinetunePage from '../../pages/FinetunePage';
import TrainingRunsPage from '../../pages/TrainingRunsPage';
import TrainingLanding from './TrainingLanding';

/**
 * The model training surface, at `/training/*`.
 *
 * Training gets its own page rather than a tab on the Colab page, because the
 * two have different audiences: the Colab page is where a dataset is connected
 * and annotated, and training is what someone does with a dataset that already
 * has annotations. The dataset overview and the annotation tool stay where they
 * are; only the training half moved here.
 *
 * This component owns the subtree so the routes sit next to the components that
 * serve them, which is how `ColabPage` is arranged too.
 *
 * Both dataset pages need a dataset, so both are under `:alias`.
 * `/training/:alias` on its own goes to the configuration page, because that is
 * where a reader who typed a dataset wants to start.
 *
 * `/training` on its own now has content of its own, in `TrainingLanding`. It
 * used to be three sentences and a button to somewhere else, which a
 * click-through called a dead end; that component's header has the reasoning.
 */
const TrainingPage: React.FC = () => (
  <Routes>
    <Route path=":alias/finetune" element={<FinetunePage />} />
    <Route path=":alias/runs" element={<TrainingRunsPage />} />
    {/* A dataset on its own is not an error, so it is not treated as one. */}
    <Route path=":alias" element={<Navigate to="finetune" replace />} />
    <Route path="" element={<TrainingLanding />} />
  </Routes>
);

export default TrainingPage;
