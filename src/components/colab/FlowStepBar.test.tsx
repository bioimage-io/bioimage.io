import React from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import FlowStepBar from './FlowStepBar';
import { flowSteps } from './datasetFlow';

const steps = flowSteps({ here: 'labels', imageCount: 5, labelCount: 0, annotatedCount: 0, hasFinishedRun: false });

describe('the step bar', () => {
  it('marks the current step, and says which are done and locked', () => {
    render(<FlowStepBar steps={steps} onGo={jest.fn()} />);
    expect(screen.getByTestId('flow-step-labels')).toHaveAttribute('aria-current', 'step');
    expect(screen.getByTestId('flow-step-data')).toHaveAccessibleName('Data (done)');
    expect(screen.getByTestId('flow-step-annotate')).toHaveAccessibleName('Annotate (locked)');
  });

  it('goes to a done step when it is pressed', async () => {
    const onGo = jest.fn();
    render(<FlowStepBar steps={steps} onGo={onGo} />);
    await userEvent.click(screen.getByTestId('flow-step-data'));
    expect(onGo).toHaveBeenCalledWith('data');
  });

  it('cannot open a locked step, and names the step to finish first', async () => {
    const onGo = jest.fn();
    render(<FlowStepBar steps={steps} onGo={onGo} />);
    const annotate = screen.getByTestId('flow-step-annotate');
    expect(annotate).toBeDisabled();
    expect(annotate).toHaveAttribute('title', 'Finish Labels first');
    await userEvent.click(annotate);
    expect(onGo).not.toHaveBeenCalled();
  });

  it('does nothing when the current step is pressed', async () => {
    const onGo = jest.fn();
    render(<FlowStepBar steps={steps} onGo={onGo} />);
    await userEvent.click(screen.getByTestId('flow-step-labels'));
    expect(onGo).not.toHaveBeenCalled();
  });

  it('draws an unmeasured step plain: its number, no tick, no circle, still a link', async () => {
    const onGo = jest.fn();
    const unknown = flowSteps({ here: 'train', imageCount: null, labelCount: null, annotatedCount: null, hasFinishedRun: null });
    render(<FlowStepBar steps={unknown} onGo={onGo} />);
    const data = screen.getByTestId('flow-step-data');
    expect(data).toHaveAttribute('data-state', 'unknown');
    expect(data).toHaveAccessibleName('Data');
    expect(data).toHaveTextContent('1Data');
    expect(data.querySelector('svg')).toBeNull();
    expect(data.querySelector('.border')).toBeNull();
    await userEvent.click(data);
    expect(onGo).toHaveBeenCalledWith('data');
  });
});
