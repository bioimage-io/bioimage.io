import React, { useState } from 'react';
import { getSplit, listSplits } from '../colab/brokerApi';
import { getAnnotatedStems } from '../colab/datasetApi';
import { resolveExportSplit } from './Finetune';
import { annotateMoreToEvaluate, HELD_OUT, heldOutStems } from '../../utils/heldOut';
import { evaluateHeldOut, EvaluationDeps, HeldOutEvaluation, HeldOutPicture } from '../../utils/heldOutEvaluation';
import { makeEvaluationDeps } from '../../utils/heldOutEvaluationDeps';
import BeforeAfterSlider from './BeforeAfterSlider';

/**
 * D8: how the fine-tuned run does against the base model on annotated images
 * it never trained or validated on, as F1 at IoU 0.5, with the number of
 * images beside the score. Cellpose runs only: a micro-SAM run gets no number.
 */
type State =
  | { kind: 'idle' }
  | { kind: 'running'; step: string }
  | { kind: 'annotate-more'; n: number }
  | { kind: 'none-held-out' }
  | { kind: 'no-split' }
  | { kind: 'done'; result: HeldOutEvaluation; picture: HeldOutPicture | null }
  | { kind: 'error'; message: string };

export interface HeldOutScoreProps {
  server: any;
  artifactManager: any;
  artifactId: string;
  annotationLabel: string;
  sessionId: string;
  modelType: string;
  /** For tests: the network half of the evaluation. */
  depsFor?: () => EvaluationDeps;
}

const pct = (f1: number | null) => (f1 === null ? 'no score' : `${Math.round(f1 * 100)}%`);

export const isCellposeModel = (modelType: string) => modelType.startsWith('cp');

const HeldOutScore: React.FC<HeldOutScoreProps> = ({
  server, artifactManager, artifactId, annotationLabel, sessionId, modelType, depsFor,
}) => {
  const [state, setState] = useState<State>({ kind: 'idle' });

  const run = async () => {
    setState({ kind: 'running', step: 'Finding held-out images...' });
    try {
      // Strict: files that could not be read are an error to say, not "no
      // annotated images", which would ask the user to annotate more.
      const annotated = Array.from(await getAnnotatedStems(artifactManager, artifactId, annotationLabel, true));
      const more = annotateMoreToEvaluate(annotated.length);
      if (more > 0) {
        setState({ kind: 'annotate-more', n: more });
        return;
      }
      // Without the split the run trained from, nothing says which images it
      // saw, and scoring "held-out" images could score its own training
      // images. No split, no score.
      const resolved = resolveExportSplit(await listSplits(server, artifactId, annotationLabel), sessionId);
      if (!resolved) {
        setState({ kind: 'no-split' });
        return;
      }
      const split = await getSplit(server, artifactId, annotationLabel, resolved.split.name);
      // A micro-SAM run is shown, not scored (one image, both models).
      const held = heldOutStems(annotated, split).slice(0, cellpose ? HELD_OUT : 1);
      if (held.length === 0) {
        setState({ kind: 'none-held-out' });
        return;
      }
      setState({ kind: 'running', step: cellpose ? `Scoring ${held.length} held-out images...` : 'Segmenting a held-out image...' });
      const deps = depsFor
        ? depsFor()
        : makeEvaluationDeps({ server, artifactManager, artifactId, label: annotationLabel, modelType });
      const result = await evaluateHeldOut(held, sessionId, deps);
      const picture = result.preview && deps.picture ? await deps.picture(result.preview.stem).catch(() => null) : null;
      setState({ kind: 'done', result, picture });
    } catch (err) {
      setState({ kind: 'error', message: (err as Error)?.message || 'Could not score this run.' });
    }
  };

  const cellpose = isCellposeModel(modelType);

  return (
    <div className="mt-3 text-xs text-gray-700" data-testid="held-out-score">
      {state.kind === 'idle' && (
        <button
          type="button"
          onClick={() => void run()}
          className="px-3 py-1.5 bg-white border border-gray-200 rounded-md text-xs font-medium text-gray-700 hover:border-purple-300 hover:bg-purple-50 hover:text-purple-700 transition-colors"
        >
          {cellpose ? 'Score on held-out images' : 'Show before and after'}
        </button>
      )}
      {state.kind === 'running' && <span className="text-gray-500">{state.step}</span>}
      {state.kind === 'annotate-more' && (
        <span data-testid="held-out-annotate-more">Annotate {state.n} more to evaluate.</span>
      )}
      {state.kind === 'no-split' && (
        <span data-testid="held-out-no-split">Cannot tell which images this run trained on, so there is nothing to score it on.</span>
      )}
      {state.kind === 'none-held-out' && (
        <span data-testid="held-out-none">Every annotated image is in this run's split, so none is held out to score on.</span>
      )}
      {state.kind === 'done' && cellpose && (
        <span data-testid="held-out-result">
          F1@0.5 base {pct(state.result.base.f1)}, fine-tuned {pct(state.result.tuned.f1)} (n={state.result.n} held-out
          {state.result.n === 1 ? ' image' : ' images'})
        </span>
      )}
      {state.kind === 'done' && state.result.preview && (
        <BeforeAfterSlider preview={state.result.preview} picture={state.picture} />
      )}
      {state.kind === 'error' && (
        <span className="text-red-600" role="alert" data-testid="held-out-error">
          {state.message}{' '}
          <button type="button" onClick={() => void run()} className="underline">
            Try again
          </button>
        </span>
      )}
    </div>
  );
};

export default HeldOutScore;
