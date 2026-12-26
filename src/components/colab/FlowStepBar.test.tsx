import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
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

  it('cannot open a locked step, and says what is missing on hover, focus, tap and key', async () => {
    const onGo = jest.fn();
    render(<FlowStepBar steps={steps} onGo={onGo} />);
    const annotate = screen.getByTestId('flow-step-annotate');
    expect(annotate).toHaveAttribute('aria-disabled', 'true');
    expect(annotate).toBeEnabled();
    const says = () => screen.findByRole('tooltip', { name: 'Add a label first' });
    const silent = () => waitFor(() => expect(screen.queryByRole('tooltip')).toBeNull());

    await userEvent.hover(annotate);
    await says();
    await userEvent.unhover(annotate);
    await silent();
    fireEvent.click(annotate);
    await says();
    expect(annotate).toHaveFocus();
    act(() => annotate.blur());
    await silent();
    fireEvent.keyDown(document.body, { key: '3' });
    await says();
    expect(annotate).toHaveFocus();
    expect(annotate).toHaveAccessibleDescription('Add a label first');
    expect(onGo).not.toHaveBeenCalled();
  });

  it('goes to a step with its number key, and says which key it is', async () => {
    const onGo = jest.fn();
    render(<FlowStepBar steps={steps} onGo={onGo} />);
    fireEvent.keyDown(document.body, { key: '1' });
    fireEvent.keyDown(document.body, { key: '2' });
    expect(onGo.mock.calls).toEqual([['data'], ['labels']]);
    ['6', '0', 'a'].forEach((key) => fireEvent.keyDown(document.body, { key }));
    fireEvent.keyDown(document.body, { key: '1', repeat: true });
    expect(onGo).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId('flow-step-data')).toHaveAttribute('aria-keyshortcuts', '1');
    expect(screen.getByTestId('flow-step-data')).toHaveTextContent(/^1Data/);
  });

  it('leaves the number keys to a text field, a dialog and the browser', () => {
    const onGo = jest.fn();
    const { rerender } = render(<><FlowStepBar steps={steps} onGo={onGo} /><input aria-label="field" /><textarea aria-label="area" /><select aria-label="list" /></>);
    ['field', 'area', 'list'].forEach((name) => fireEvent.keyDown(screen.getByLabelText(name), { key: '1' }));
    fireEvent.keyDown(document.body, { key: '1', ctrlKey: true });
    rerender(<><FlowStepBar steps={steps} onGo={onGo} /><div role="dialog" aria-modal="true" aria-label="open"><button>inside</button></div></>);
    fireEvent.keyDown(screen.getByText('inside'), { key: '1' });
    rerender(<><FlowStepBar steps={steps} onGo={onGo} /><div role="menu"><button role="menuitem">item</button></div></>);
    fireEvent.keyDown(screen.getByText('item'), { key: '1' });
    rerender(<><FlowStepBar steps={steps} onGo={onGo} /><div role="dialog" aria-modal="true" aria-label="open" /></>);
    fireEvent.keyDown(document.body, { key: '1' });
    expect(onGo).not.toHaveBeenCalled();
  });

  it('tells the page also about the step it is on, and shows the way forward at the end', async () => {
    const onGo = jest.fn();
    render(<FlowStepBar steps={steps} onGo={onGo} next={<button>Next: annotate</button>} />);
    await userEvent.click(screen.getByTestId('flow-step-labels'));
    expect(onGo).toHaveBeenCalledWith('labels');
    expect(screen.getByTestId('next-step')).toHaveTextContent('Next: annotate');
  });

  it('draws an unmeasured step plain: its number, no tick, still a link', async () => {
    const onGo = jest.fn();
    const unknown = flowSteps({ here: 'train', imageCount: null, labelCount: null, annotatedCount: null, hasFinishedRun: null });
    render(<FlowStepBar steps={unknown} onGo={onGo} />);
    const data = screen.getByTestId('flow-step-data');
    expect(data).toHaveAttribute('data-state', 'unknown');
    expect(data).toHaveAccessibleName('Data');
    expect(data).toHaveTextContent('1Data');
    expect(data.querySelector('svg')).toBeNull();
    await userEvent.click(data);
    expect(onGo).toHaveBeenCalledWith('data');
  });
});
