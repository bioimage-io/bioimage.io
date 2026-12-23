import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useCellposeConfig } from './CellposeConfigDialog';

/**
 * Closing the segmentation dialog while a run goes. The page behind it stays
 * covered until the run ends, so a dialog that closed took the only way to stop
 * the run with it. Cancel is that way, and the only one.
 */

const cancelRun = jest.fn();
const measure = jest.fn();

const Page: React.FC<{ running: boolean; resultReady?: boolean; onShowPreview?: () => Promise<void> }> = ({ running, resultReady = false, onShowPreview }) => {
  const { openDialog, setConfig, dialogElement } = useCellposeConfig({
    isRunning: running,
    resultReady,
    livePreviewReady: resultReady,
    onShowPreview,
    keepOpenAfterApply: true,
    onRun: () => {},
    onCancelRun: cancelRun,
    onMeasureDiameter: measure,
  });
  return (
    <>
      <button type="button" onClick={openDialog}>open</button>
      <button type="button" onClick={() => setConfig((c) => ({ ...c, backend: 'cellpose' }))}>use Cellpose</button>
      {dialogElement}
    </>
  );
};

const open = async (props: React.ComponentProps<typeof Page>) => {
  render(<Page {...props} />);
  await userEvent.click(screen.getByText('use Cellpose'));
  await userEvent.click(screen.getByText('open'));
  return screen.findByRole('dialog');
};
const pressEscape = () => fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
const clickBeside = () => {
  const beside = document.querySelector('.MuiDialog-container') as HTMLElement;
  fireEvent.mouseDown(beside);
  fireEvent.click(beside);
};
/** Closing runs a fade first, so "closed" is waited for and "open" is given the same time. */
const closed = () => new Promise<boolean>((resolve) => {
  setTimeout(() => resolve(screen.queryByRole('dialog') === null), 600);
});

beforeEach(() => {
  window.localStorage.clear();
  cancelRun.mockClear();
});

describe.each([['Escape', pressEscape], ['a click beside it', clickBeside]])('%s', (_name, act) => {
  it('does nothing while a run goes', async () => {
    await open({ running: true });
    act();
    expect(await closed()).toBe(false);
    expect(cancelRun).not.toHaveBeenCalled();
  });

  it('closes the dialog when nothing runs', async () => {
    await open({ running: false });
    act();
    expect(await closed()).toBe(true);
  });
});

it.each([false, true])('offers Cancel during a run, which stops it and closes (earlier result: %s)', async (resultReady) => {
  await open({ running: true, resultReady });
  expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(cancelRun).toHaveBeenCalledTimes(1);
  expect(await closed()).toBe(true);
});

it('offers Done for a result once nothing runs, and stops no run with it', async () => {
  await open({ running: false, resultReady: true });
  await userEvent.click(screen.getByRole('button', { name: 'Done' }));
  expect(cancelRun).not.toHaveBeenCalled();
  expect(await closed()).toBe(true);
});

it.each([true, false])('takes Measure in image, which closes the dialog, only when nothing runs (running: %s)', async (running) => {
  // The button sits in the run section, which an earlier result would fold away.
  await open({ running });
  const button = screen.getByRole('button', { name: 'Measure in image' });
  if (running) expect(button).toBeDisabled();
  else expect(button).toBeEnabled();
});

it('starts no new run while Done still works on the last result, which would close the dialog over it', async () => {
  await open({ running: false, resultReady: true, onShowPreview: () => new Promise(() => {}) });
  await userEvent.click(screen.getByRole('button', { name: /Compute Flow Field/ }));
  const rerun = screen.getByRole('button', { name: 'Re-run on Server' });
  expect(rerun).toBeEnabled();
  await userEvent.click(screen.getByRole('button', { name: 'Done' }));
  expect(rerun).toBeDisabled();
});

it('holds no preview during a run, which would drop the result of the run', async () => {
  await open({ running: true, resultReady: true, onShowPreview: async () => {} });
  expect(screen.getByRole('button', { name: /Show preview/i })).toBeDisabled();
});
