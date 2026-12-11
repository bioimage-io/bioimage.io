import React from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { KernelProvider } from '../colab/KernelContext';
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
 * linked to is still reached by clicks from a dataset: "Train a model" opens
 * the split builder, which links to the dataset's training runs, and
 * "Continue to training" opens `:alias/finetune`.
 *
 * THE KERNEL PROVIDER, which is load-bearing and was missing. The finetune
 * route renders the dataset view from the colab feature, and that view calls
 * `useSharedKernel`, which throws outside a provider. Without this wrapper the
 * whole page went blank the moment a label was chosen, while the same view
 * reached through the Colab page worked, because `ColabPage` mounts one.
 *
 * It belongs HERE rather than inside `FinetunePage`, even though that page is
 * the single component both routes render and wrapping it looks like the
 * smaller change. `FinetunePage` is also rendered from inside `ColabPage`'s
 * provider, so a provider there would nest a second, independent kernel
 * context on the Colab route: a folder mounted on the inner kernel while the
 * outer status pill reports idle, with nothing to say the two disagree. This
 * component is a sibling route of `ColabPage` and never nested inside it, so
 * one provider here means exactly one context on either route.
 *
 * Worth knowing before you move this. The component DOES shadow a provider it
 * is rendered inside, rather than reusing it, so the safety above rests on the
 * routing and not on anything this file does. Render it inside another
 * provider and the inner tree gets this one. There is a case recording that,
 * named for what it measures.
 *
 * It costs nothing to mount. The provider starts idle with initialisation
 * gated behind `requestKernel`, so the Pyodide and worker spin-up still only
 * happens when a reader does something that needs Python.
 */
const TrainingPage: React.FC = () => (
  <KernelProvider>
    <Routes>
      <Route path=":alias/finetune" element={<FinetunePage />} />
      <Route path=":alias/runs" element={<TrainingRunsPage />} />
      {/* A dataset on its own is not an error, so it is not treated as one. */}
      <Route path=":alias" element={<Navigate to="finetune" replace />} />
      <Route path="" element={<Navigate to="/colab" replace />} />
    </Routes>
  </KernelProvider>
);

export default TrainingPage;
