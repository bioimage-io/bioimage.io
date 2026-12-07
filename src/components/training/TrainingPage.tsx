import React from 'react';
import { Link, Navigate, Route, Routes } from 'react-router-dom';
import FinetunePage from '../../pages/FinetunePage';
import TrainingRunsPage from '../../pages/TrainingRunsPage';
import { FINETUNE_PAGE, RUNS_PAGE } from './trainingVocabulary';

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
 * Both pages need a dataset, so both are under `:alias`. `/training/:alias` on
 * its own goes to the configuration page, because that is where a reader who
 * typed a dataset wants to start.
 */

/**
 * What `/training` shows with no dataset named.
 *
 * It does not list datasets. The dataset list is the Colab page's, and a second
 * copy here would be a second thing to keep correct. So this says where to go
 * and sends the reader there in one click.
 */
const TrainingLanding: React.FC = () => (
  <div className="min-h-screen bg-gradient-to-br from-gray-50 via-purple-50/30 to-blue-50/30">
    <div className="max-w-[1100px] mx-auto px-6 py-10">
      <h1 className="text-2xl font-bold text-gray-900">Train a model</h1>
      <p className="mt-2 max-w-2xl text-sm text-gray-600">
        Training starts from an annotated dataset. Open a dataset on the Colab page and choose{' '}
        {FINETUNE_PAGE} on it, and you will land back here with that dataset selected.
      </p>
      <p className="mt-1 max-w-2xl text-sm text-gray-600">
        Once a dataset has runs, {RUNS_PAGE} shows their progress and loss.
      </p>
      <Link
        to="/colab"
        className="mt-5 inline-block px-4 py-2 rounded-xl bg-purple-600 text-white text-sm font-medium shadow-sm hover:bg-purple-700 transition-colors active:scale-[0.98]"
      >
        Go to your datasets
      </Link>
    </div>
  </div>
);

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
