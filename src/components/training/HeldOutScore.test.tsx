import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import HeldOutScore from './HeldOutScore';

/**
 * The held-out score: never a bare number, nothing below four annotated
 * images, and only images the run's split never used.
 */

const mockAnnotated = { value: [] as string[] };
const mockUnreadable = { value: false };
const mockSplit = { value: { train: [] as string[], test: [] as string[] } };
// What listSplits answers: by default one split whose checkpoint points at the
// run (the exact path resolveExportSplit takes first).
const mockSplits = { value: [{ name: 's1', label: 'cells', checkpoint: { session_id: 'run-1', model_type: 'cpsam' } }] as any[] };
jest.mock('../colab/datasetApi', () => ({
  ...jest.requireActual('../colab/datasetApi'),
  getAnnotatedStems: async (_am: unknown, _id: unknown, _label: unknown, strict?: boolean) => {
    // As the real one: unreadable files are an error only when asked strictly.
    if (mockUnreadable.value && strict) throw new Error('Could not read the annotations of this dataset.');
    return new Set(mockUnreadable.value ? [] : mockAnnotated.value);
  },
}));
jest.mock('../colab/brokerApi', () => ({
  ...jest.requireActual('../colab/brokerApi'),
  listSplits: async () => mockSplits.value,
  getSplit: async (_s: unknown, _a: unknown, _l: unknown, name: string) => ({ name, label: 'cells', ...mockSplit.value }),
}));

const img = (labels: number[]) => ({ width: labels.length, height: 1, labels: Int32Array.from(labels) });

const scored: string[] = [];
const deps = () => ({
  truth: async () => img([1, 1, 2, 2]),
  segment: async (stem: string, session: string | null) => {
    scored.push(`${stem}:${session ?? 'base'}`);
    return session ? img([1, 1, 2, 2]) : img([1, 1, 0, 0]);
  },
});

const mount = (modelType = 'cpsam') =>
  render(
    <HeldOutScore
      server={{}}
      artifactManager={{}}
      artifactId="bioimage-io/annotation-abc"
      annotationLabel="cells"
      sessionId="run-1"
      modelType={modelType}
      depsFor={deps}
    />,
  );

beforeEach(() => {
  scored.length = 0;
  mockUnreadable.value = false;
  mockSplits.value = [{ name: 's1', label: 'cells', checkpoint: { session_id: 'run-1', model_type: 'cpsam' } }];
});

it('scores base and fine-tuned on the held-out images, with n beside the numbers', async () => {
  mockAnnotated.value = ['a', 'b', 'c', 'd', 'e', 'f'];
  mockSplit.value = { train: ['a', 'b', 'c'], test: ['d'] };
  mount();
  await userEvent.click(screen.getByRole('button', { name: 'Score on held-out images' }));
  const result = await screen.findByTestId('held-out-result');
  expect(result).toHaveTextContent('F1@0.5 base 67%, fine-tuned 100% (n=2 held-out images)');
  // Only e and f, which the split never used.
  expect(scored.sort()).toEqual(['e:base', 'e:run-1', 'f:base', 'f:run-1']);
});

it('asks for more annotations below four, and scores nothing', async () => {
  mockAnnotated.value = ['a', 'b', 'c'];
  mount();
  await userEvent.click(screen.getByRole('button', { name: 'Score on held-out images' }));
  expect(await screen.findByTestId('held-out-annotate-more')).toHaveTextContent('Annotate 1 more to evaluate.');
  expect(scored).toEqual([]);
});

it('says so when the split used every annotated image', async () => {
  mockAnnotated.value = ['a', 'b', 'c', 'd'];
  mockSplit.value = { train: ['a', 'b', 'c'], test: ['d'] };
  mount();
  await userEvent.click(screen.getByRole('button', { name: 'Score on held-out images' }));
  expect(await screen.findByTestId('held-out-none')).toBeInTheDocument();
  expect(scored).toEqual([]);
});

it('shows a micro-SAM run before and after on one held-out image, with no score', async () => {
  mockAnnotated.value = ['a', 'b', 'c', 'd', 'e', 'f'];
  mockSplit.value = { train: ['a', 'b', 'c'], test: ['d'] };
  mount('vit_b_lm');
  expect(screen.queryByRole('button', { name: 'Score on held-out images' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Show before and after' }));
  expect(await screen.findByTestId('before-after')).toBeInTheDocument();
  expect(screen.queryByTestId('held-out-result')).toBeNull();
  // One image, both models: two inferences, not four.
  expect(scored.sort()).toEqual(['e:base', 'e:run-1']);
});

it('shows the before and after view beside a Cellpose score', async () => {
  mockAnnotated.value = ['a', 'b', 'c', 'd', 'e', 'f'];
  mockSplit.value = { train: ['a', 'b', 'c'], test: ['d'] };
  mount();
  await userEvent.click(screen.getByRole('button', { name: 'Score on held-out images' }));
  await screen.findByTestId('held-out-result');
  expect(screen.getByTestId('before-after')).toHaveTextContent('e');
});

// Review round 11: with two splits and neither pointing at the run, nothing
// says which images it trained on, so nothing may be called held out.
it("scores nothing when the run's split cannot be found", async () => {
  mockAnnotated.value = ['a', 'b', 'c', 'd', 'e', 'f'];
  mockSplit.value = { train: ['a', 'b', 'c'], test: ['d'] };
  mockSplits.value = [
    { name: 'old', label: 'cells', checkpoint: { session_id: 'other-run', model_type: 'cpsam' } },
    { name: 'new', label: 'cells', checkpoint: null },
  ];
  mount();
  await userEvent.click(screen.getByRole('button', { name: 'Score on held-out images' }));
  expect(await screen.findByTestId('held-out-no-split')).toBeInTheDocument();
  expect(scored).toEqual([]);
});

it('says the annotations could not be read, instead of asking for more of them', async () => {
  mockUnreadable.value = true;
  mount();
  await userEvent.click(screen.getByRole('button', { name: 'Score on held-out images' }));
  expect(await screen.findByTestId('held-out-error')).toHaveTextContent('Could not read the annotations of this dataset.');
  expect(screen.queryByTestId('held-out-annotate-more')).toBeNull();
  expect(scored).toEqual([]);
});
