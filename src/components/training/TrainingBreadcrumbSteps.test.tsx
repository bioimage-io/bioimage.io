import React from 'react';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router-dom';
import TrainingBreadcrumb from './TrainingBreadcrumb';
import { rememberAnnotationSaved, rememberFlowCounts } from '../colab/datasetFlow';

const Where = () => {
  const l = useLocation();
  return <span data-testid="where">{l.pathname + l.search}</span>;
};

const mount = (step?: 'train' | 'evaluate') =>
  render(
    <MemoryRouter>
      <TrainingBreadcrumb alias="annotation-abc" datasetName="Cells" here="Train a model" step={step} />
      <Where />
    </MemoryRouter>,
  );

describe('the step bar on the training pages', () => {
  it('marks Train on the training page, and locks nothing', () => {
    mount('train');
    expect(screen.getByTestId('flow-step-train')).toHaveAttribute('aria-current', 'step');
    expect(document.querySelectorAll('[aria-disabled], :disabled')).toHaveLength(0);
  });

  it('goes to the runs page from Evaluate & export', async () => {
    mount('train');
    await userEvent.click(screen.getByTestId('flow-step-evaluate'));
    expect(screen.getByTestId('where')).toHaveTextContent('/training/annotation-abc/runs');
  });

  it.each([['data', '1'], ['labels', '2'], ['annotate', '3']])('tells the dataset page that %s is meant, by click and by key', async (step, key) => {
    mount('evaluate');
    await userEvent.click(screen.getByTestId(`flow-step-${step}`));
    expect(screen.getByTestId('where').textContent).toBe(`/colab/annotation-abc?show=${step}`);
    cleanup();
    mount('evaluate');
    fireEvent.keyDown(document.body, { key });
    expect(screen.getByTestId('where').textContent).toBe(`/colab/annotation-abc?show=${step}`);
  });

  it('stays where it is for the step of the page', () => {
    mount('train');
    fireEvent.keyDown(document.body, { key: '4' });
    expect(screen.getByTestId('where').textContent).toBe('/');
  });

  // These pages do not load the dataset, so they show what the dataset page
  // measured in this tab, and claim nothing when it has not been opened.
  it('claims nothing on a deep link: earlier steps are neutral, not open', () => {
    window.sessionStorage.clear();
    mount('train');
    for (const id of ['data', 'labels', 'annotate']) {
      const step = screen.getByTestId(`flow-step-${id}`);
      expect(step).toHaveAttribute('data-state', 'unknown');
      expect(step).not.toBeDisabled();
      expect(step).not.toHaveTextContent('(done)');
    }
  });

  it('shows done from what the dataset page measured', () => {
    window.sessionStorage.clear();
    rememberFlowCounts('annotation-abc', { imageCount: 9, labelCount: 2, annotatedCount: 4 });
    mount('train');
    for (const id of ['data', 'labels', 'annotate']) {
      expect(screen.getByTestId(`flow-step-${id}`)).toHaveAttribute('data-state', 'done');
    }
  });

  // The V1 path: the dataset page measured nothing annotated, then a save on
  // the annotate page, then training. The bar on the runs page must not say
  // Annotate is not done, or lock Train behind it.
  it('after a save on the annotate page, the runs page neither reopens Annotate nor locks Train', () => {
    window.sessionStorage.clear();
    rememberFlowCounts('annotation-abc', { imageCount: 10, labelCount: 1, annotatedCount: 0 });
    rememberAnnotationSaved('annotation-abc');
    mount('evaluate');
    expect(screen.getByTestId('flow-step-annotate')).toHaveAttribute('data-state', 'done');
    expect(screen.getByTestId('flow-step-train')).not.toHaveAttribute('aria-disabled');
  });

  it('reads a kept 0 as not measured, so it never locks a step', () => {
    window.sessionStorage.clear();
    rememberFlowCounts('annotation-abc', { imageCount: 10, labelCount: 1, annotatedCount: 0 });
    mount('evaluate');
    expect(screen.getByTestId('flow-step-annotate')).toHaveAttribute('data-state', 'unknown');
    expect(screen.getByTestId('flow-step-train')).not.toHaveAttribute('aria-disabled');
    expect(screen.getByTestId('flow-step-train')).not.toHaveAttribute('data-state', 'locked');
  });

  it('shows only the trail when no step is given', () => {
    mount();
    expect(screen.queryByTestId('flow-step-bar')).toBeNull();
  });
});
