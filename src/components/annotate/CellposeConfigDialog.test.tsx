import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useCellposeConfig } from './CellposeConfigDialog';

/**
 * Closing the segmentation dialog while a run goes. The page behind it stays
 * covered until the run ends, so a dialog that closed took the only way to stop
 * the run with it. Cancel is that way, and the only one.
 */

const cancelRun = jest.fn();
const measure = jest.fn();

const Page: React.FC<{ running: boolean; resultReady?: boolean; onShowPreview?: () => Promise<void>; needsRerun?: () => boolean; livePreviewReady?: boolean }> = ({ running, resultReady = false, onShowPreview, needsRerun, livePreviewReady = resultReady }) => {
  const { openDialog, setConfig, dialogElement } = useCellposeConfig({
    isRunning: running,
    resultReady,
    livePreviewReady,
    onShowPreview,
    needsRerun,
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
/** Closing runs a fade first, which takes longer on a busy machine. */
const closes = () => waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), { timeout: 4000 });
/** For a dialog that must stay open: looks again after the time a fade takes. */
const closed = () => new Promise<boolean>((resolve) => {
  setTimeout(() => resolve(screen.queryByRole('dialog') === null), 600);
});

beforeEach(() => {
  window.localStorage.clear();
  cancelRun.mockClear();
});

describe.each([['Escape', pressEscape], ['a click beside it', clickBeside]])('%s', (_name, tryToClose) => {
  it('does nothing while a run goes', async () => {
    await open({ running: true });
    tryToClose();
    expect(await closed()).toBe(false);
    expect(cancelRun).not.toHaveBeenCalled();
  });

  it('closes the dialog when nothing runs', async () => {
    await open({ running: false });
    tryToClose();
    await closes();
  });
});

it.each([false, true])('offers Cancel during a run, which stops it and closes (earlier result: %s)', async (resultReady) => {
  await open({ running: true, resultReady });
  expect(screen.queryByRole('button', { name: 'Done' })).toBeNull();
  await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(cancelRun).toHaveBeenCalledTimes(1);
  await closes();
});

it('offers Done for a result once nothing runs, and stops no run with it', async () => {
  await open({ running: false, resultReady: true });
  await userEvent.click(screen.getByRole('button', { name: 'Done' }));
  expect(cancelRun).not.toHaveBeenCalled();
  await closes();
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

describe('settings that only a new run can apply', () => {
  const NOTE = 'Some settings are not applied yet. Re-run to use them.';

  it('says so, and leaves Done usable', async () => {
    const onShowPreview = jest.fn(async () => {});
    await open({ running: false, resultReady: true, onShowPreview, needsRerun: () => true });
    expect(screen.getByText(NOTE)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(onShowPreview).toHaveBeenCalledTimes(1);
    await closes();
  });

  it('says so too when the server made the masks and nothing can be refined here', async () => {
    await open({ running: false, resultReady: true, livePreviewReady: false, needsRerun: () => true });
    expect(screen.getByText(NOTE)).toBeInTheDocument();
  });

  it('keeps the setting for the next run when Done is pressed', async () => {
    await open({ running: false, resultReady: true, onShowPreview: () => new Promise(() => {}), needsRerun: () => true });
    await userEvent.click(screen.getByRole('button', { name: /Compute Flow Field/ }));
    await userEvent.type(screen.getByPlaceholderText('No rescaling (original scale)'), '31');
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    expect(JSON.stringify(Object.values({ ...window.localStorage }))).toMatch(/diameter[^0-9]*31/);
  });

  it.each([
    ['nothing differs', { running: false, resultReady: true, needsRerun: () => false }],
    ['a run is going', { running: true, resultReady: true, needsRerun: () => true }],
    ['there is no result yet', { running: false, resultReady: false, needsRerun: () => true }],
  ])('says nothing when %s', async (_when, props) => {
    await open(props);
    expect(screen.queryByText(NOTE)).toBeNull();
  });
});

it('does not close a dialog opened after Done was still working on the last one', async () => {
  let finish: () => void = () => {};
  await open({ running: false, resultReady: true, onShowPreview: () => new Promise<void>((resolve) => { finish = resolve; }) });
  await userEvent.click(screen.getByRole('button', { name: 'Done' }));
  pressEscape();
  await closes();
  await userEvent.click(screen.getByText('open'));
  await act(async () => { finish(); });
  expect(await closed()).toBe(false);
});
