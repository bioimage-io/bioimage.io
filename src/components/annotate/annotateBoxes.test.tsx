import React from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useAnnotationStore } from '../../store/annotationStore';
import ActionPanel from './ActionPanel';
import AnnotateLayout from './AnnotateLayout';
import SaveButton from './SaveButton';
import ToolBar from './ToolBar';
import { usePanelExpansion } from './hooks/usePanelExpansion';

/** What the boxes hold and do. That they never cover each other needs a browser. */

const act_ = {
  onUndo: jest.fn(), onResetView: jest.fn(), onZoomIn: jest.fn(), onZoomOut: jest.fn(), onClearAll: jest.fn(),
  onToggleCLAHE: jest.fn(), onOpenMaskFilter: jest.fn(), onUploadAnnotation: jest.fn(), onShowTutorial: jest.fn(),
};
const save = jest.fn();
const Page: React.FC<{ isSaving?: boolean; lowContrast?: boolean }> = ({ isSaving = false, lowContrast = false }) => (
  <AnnotateLayout
    tools={<ToolBar onOpenCellposeConfig={jest.fn()} onOpenSamBoxConfig={jest.fn()} cellposeAvailable microSamAvailable isRunningCellpose={false} />}
    labels={null}
    actions={<ActionPanel {...act_} isCLAHEActive={false} isLowContrast={lowContrast} />}
    save={<SaveButton onSave={save} isSaving={isSaving} />}
  />
);
const tools = () => screen.getByRole('toolbar', { name: 'Annotation tools' });
const actions = () => screen.getByRole('toolbar', { name: 'Annotation actions' });
const names = (box: HTMLElement) => Array.from(box.querySelectorAll('button')).map((b) => b.getAttribute('aria-label'));

/** A window of this size, as the layout asks for it. */
const windowOf = (width: number, height: number) => {
  window.matchMedia = ((query: string) => ({
    matches: query.replace('@media ', '').split(' and ').every((part) => {
      const [, what, value] = part.match(/\(([a-z-]+): ?([^)]+)\)/)!;
      if (what === 'orientation') return (value === 'portrait') === (height >= width);
      const size = what.endsWith('width') ? width : height;
      return what.startsWith('max') ? size <= parseFloat(value) : size >= parseFloat(value);
    }),
    media: query, addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {},
  })) as any;
};

beforeEach(() => {
  jest.clearAllMocks();
  localStorage.clear();
  windowOf(1920, 1080);
  usePanelExpansion.setState({ open: { tools: true, labels: true, actions: true }, helpTexts: true });
  useAnnotationStore.setState({ canUndo: true, imageWidth: 520, imageHeight: 696 });
});

it('Actions holds the image group, the annotations group and the help, and no Save', () => {
  render(<Page />);
  expect(names(actions())).toEqual([
    'Collapse actions',
    'Fit to Image', 'Zoom In', 'Zoom Out', 'Enhance Contrast',
    'Undo', 'Clear All masks of this label', 'Filter Masks by Area', 'Import Annotation',
    'Show tutorial', 'Show help texts',
  ]);
});

it('shows Clear All like the other actions, and presses it', async () => {
  render(<Page />);
  const colour = (name: string) => getComputedStyle(within(actions()).getByText(name)).color;
  expect(colour('Clear All')).toBe(colour('Filter Masks'));
  await userEvent.click(screen.getByText('Clear All'));
  expect(act_.onClearAll).toHaveBeenCalledTimes(1);
});

it('keeps Save out of the boxes, the same size and colour while it saves', async () => {
  const { rerender } = render(<Page />);
  const button = screen.getByRole('button', { name: 'Save Annotation' });
  const look = () => { const s = getComputedStyle(button); return [s.width, s.height, s.backgroundColor, s.opacity]; };
  const before = look();
  await userEvent.click(button);
  expect(save).toHaveBeenCalledTimes(1);
  rerender(<Page isSaving />);
  expect(button).toHaveTextContent('Saving…');
  expect(button).toBeDisabled();
  expect(look()).toEqual(before);
  expect(button.closest('[data-box]')).toHaveAttribute('data-box', 'save');
});

it('leaves only names and keys without the help texts, and remembers it', async () => {
  render(<Page lowContrast />);
  expect(screen.getAllByTestId('row-help').length).toBeGreaterThan(10);
  await userEvent.click(screen.getByRole('switch', { name: 'Show help texts', checked: true }));
  expect(screen.getByRole('switch', { name: 'Show help texts' })).not.toBeChecked();
  // What is wrong with the image is not a help text.
  expect(screen.getAllByTestId('row-help').map((e) => e.textContent)).toEqual(['Low contrast detected']);
  expect(within(tools()).getByRole('button', { name: 'Draw Mask' })).toHaveTextContent('Draw MaskD');
  expect(localStorage.getItem('bioimage-annotate-help-texts')).toBe('false');
});

jest.setTimeout(30_000);

it('closes each box alike, and every icon keeps its name', async () => {
  render(<Page />);
  const open = names(actions());
  for (const noun of ['toolbar', 'actions']) {
    await userEvent.click(screen.getByRole('button', { name: `Collapse ${noun}` }));
    expect(screen.getByRole('button', { name: `Expand ${noun}` })).toBeInTheDocument();
  }
  expect(names(actions()).slice(1)).toEqual(open.slice(1));
  expect(within(tools()).queryByText('Draw Mask')).toBeNull();
  await userEvent.click(within(tools()).getByRole('button', { name: 'Cut Mask' }));
  expect(useAnnotationStore.getState().activeTool).toBe('cutter');
  expect(screen.getByRole('button', { name: 'Save Annotation' })).toBeInTheDocument();
});

it.each([
  [1920, 1080, 'corners', true],
  [1366, 768, 'corners', true],
  [844, 390, 'low', true],
  [667, 375, 'low', false],
  [390, 844, 'stacked', false],
  [1080, 1920, 'corners', true],
])('on a page of %i x %i stands as %s', (width, height, layout, staysOpen) => {
  windowOf(width, height);
  render(<Page />);
  expect(screen.getByTestId('annotate-boxes')).toHaveAttribute('data-layout', layout);
  expect(usePanelExpansion.getState().open.tools).toBe(staysOpen);
});

it('has one box open at a time on a phone', async () => {
  windowOf(390, 844);
  render(<Page />);
  await userEvent.click(screen.getByRole('button', { name: 'Expand toolbar' }));
  await userEvent.click(screen.getByRole('button', { name: 'Expand actions' }));
  expect(usePanelExpansion.getState().open).toEqual({ tools: false, labels: false, actions: true });
});

it('opens the boxes again as they were left, once the page is large again', () => {
  localStorage.setItem('bioimage-labels-expanded', 'false');
  windowOf(700, 600);
  const { rerender } = render(<Page />);
  expect(Object.values(usePanelExpansion.getState().open)).toEqual([false, false, false]);
  windowOf(1366, 768);
  rerender(<Page />);
  expect(usePanelExpansion.getState().open).toEqual({ tools: true, labels: false, actions: true });
});

it('lets only the half of a phone page with an open box give way', async () => {
  windowOf(375, 667);
  render(<Page />);
  const halves = () => ['top', 'bottom'].map((half) => getComputedStyle(screen.getByTestId(`annotate-boxes-${half}`)).flexShrink);
  expect(halves()).toEqual(['0', '0']);
  await userEvent.click(screen.getByRole('button', { name: 'Expand toolbar' }));
  expect(halves()).toEqual(['1', '0']);
  await userEvent.click(screen.getByRole('button', { name: 'Expand actions' }));
  expect(halves()).toEqual(['0', '1']);
});

it('comes back after a reload with the help texts as they were', () => {
  localStorage.setItem('bioimage-annotate-help-texts', 'false');
  jest.isolateModules(() => {
    expect(require('./hooks/usePanelExpansion').usePanelExpansion.getState().helpTexts).toBe(false);
  });
});

it('moves the focus along when a box is opened or closed with the keyboard', async () => {
  render(<Page />);
  screen.getByRole('button', { name: 'Collapse actions' }).focus();
  await userEvent.keyboard('{Enter}');
  expect(screen.getByRole('button', { name: 'Expand actions' })).toHaveFocus();
  await userEvent.keyboard('{Enter}');
  expect(screen.getByRole('button', { name: 'Collapse actions' })).toHaveFocus();
});

it('shows the tutorial from the Actions box, open and closed', async () => {
  render(<Page />);
  await userEvent.click(screen.getByRole('button', { name: 'Show tutorial' }));
  await userEvent.click(screen.getByRole('button', { name: 'Collapse actions' }));
  await userEvent.click(screen.getByRole('button', { name: 'Show tutorial' }));
  expect(act_.onShowTutorial).toHaveBeenCalledTimes(2);
  await userEvent.click(screen.getByRole('button', { name: 'Show help texts', pressed: true }));
  expect(screen.getByRole('button', { name: 'Show help texts' })).toHaveAttribute('aria-pressed', 'false');
});
