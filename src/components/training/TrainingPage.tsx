import React from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import FinetunePage from '../../pages/FinetunePage';
import TrainingRunsPage from '../../pages/TrainingRunsPage';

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
 * `/training` on its own redirects to `/colab`. The dataset page is the one
 * front door to training, and the user menu's single "Train a model" entry
 * opens it. A second landing page here listing the same datasets was a
 * second way in to the same workflow, which confused readers. Every page it
 * linked to is still reached by clicks from a dataset: "Continue to training"
 * opens `:alias/finetune`, and the split view links to the dataset's runs.
 */
const TrainingPage: React.FC = () => (
  <Routes>
    <Route path=":alias/finetune" element={<FinetunePage />} />
    <Route path=":alias/runs" element={<TrainingRunsPage />} />
    {/* A dataset on its own is not an error, so it is not treated as one. */}
    <Route path=":alias" element={<Navigate to="finetune" replace />} />
    <Route path="" element={<Navigate to="/colab" replace />} />
  </Routes>
);

export default TrainingPage;
