import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import LabelBar from './LabelBar';
import { usePanelExpansion } from './hooks/usePanelExpansion';

const labels = [
  { id: 'er', name: 'er', color: '#e69f00', guide: 'Endoplasmic reticulum' },
  { id: 'mito', name: 'mito', color: '#56b4e9', guide: '' },
  { id: 'nucleus', name: 'nucleus', color: '#ffffff', guide: '' },
];

const mount = (over: Partial<React.ComponentProps<typeof LabelBar>> = {}) => {
  const props = {
    labels,
    activeLabel: labels[0],
    onSelectLabel: jest.fn(),
    hiddenLabels: [] as string[],
    onToggleHidden: jest.fn(),
    opacity: 0.25,
    onOpacityChange: jest.fn(),
    onColourChange: jest.fn(),
    ...over,
  };
  render(<LabelBar {...props} />);
  return props;
};

beforeEach(() => usePanelExpansion.setState({ open: { tools: true, labels: true, actions: true }, helpTexts: true }));

describe('the label bar on the annotate page', () => {
  it('lists every label with its number key, and marks the active one', () => {
    mount();
    expect(screen.getByTestId('label-bar-row-er')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('label-bar-row-mito')).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByTestId('label-bar-row-nucleus')).toHaveAttribute('aria-keyshortcuts', '3');
  });

  it('makes a pressed row the label being drawn', async () => {
    const p = mount();
    await userEvent.click(screen.getByTestId('label-bar-row-mito'));
    expect(p.onSelectLabel).toHaveBeenCalledWith('mito');
  });

  it('hides another label with its eye, and never the active one', async () => {
    const p = mount();
    expect(screen.getByTestId('label-bar-eye-er')).toBeDisabled();
    await userEvent.click(screen.getByRole('button', { name: 'Hide mito' }));
    expect(p.onToggleHidden).toHaveBeenCalledWith('mito');
  });

  it('offers to show a hidden label again', () => {
    mount({ hiddenLabels: ['mito'] });
    expect(screen.getByRole('button', { name: 'Show mito' })).toHaveAttribute('aria-pressed', 'true');
  });

  it('sets the mask opacity from one slider', () => {
    const p = mount();
    fireEvent.change(screen.getByRole('slider', { name: 'Mask opacity' }), { target: { value: '60' } });
    expect(p.onOpacityChange).toHaveBeenCalledWith(0.6);
  });

  it("keeps the active label's description and up to three examples in view", () => {
    const ex = (k: string) => ({ key: k, stem: k, imageUrl: `blob:${k}`, maskUrl: null });
    mount({ examples: { status: 'ready', label: 'er', examples: [ex('a'), ex('b'), ex('c'), ex('d')] } });
    expect(screen.getByTestId('label-guide-description')).toHaveTextContent('Endoplasmic reticulum');
    expect(screen.getAllByTestId('label-guide-example')).toHaveLength(3);
  });

  it("does not show another label's examples while they are still the previous label's", () => {
    const ex = { key: 'a', stem: 'a', imageUrl: 'blob:a', maskUrl: null };
    mount({ activeLabel: labels[1], examples: { status: 'ready', label: 'er', examples: [ex] } });
    expect(screen.queryByTestId('label-guide')).toBeNull();
  });

  // Click-test finding: the page passed a field the label does not have, so
  // no description ever showed. The bar now reads the label's own guide.
  it("shows the active label's description, and follows a switch to another label", () => {
    const { rerender } = render(
      <LabelBar labels={labels} activeLabel={labels[0]} onSelectLabel={jest.fn()} hiddenLabels={[]}
        onToggleHidden={jest.fn()} opacity={0.25} onOpacityChange={jest.fn()} onColourChange={jest.fn()} />,
    );
    expect(screen.getByTestId('label-guide-description')).toHaveTextContent('Endoplasmic reticulum');
    const withGuide = { ...labels[1], guide: 'Mitochondria, the whole organelle' };
    rerender(
      <LabelBar labels={[labels[0], withGuide, labels[2]]} activeLabel={withGuide} onSelectLabel={jest.fn()}
        hiddenLabels={[]} onToggleHidden={jest.fn()} opacity={0.25} onOpacityChange={jest.fn()} onColourChange={jest.fn()} />,
    );
    expect(screen.getByTestId('label-guide-description')).toHaveTextContent('Mitochondria, the whole organelle');
    rerender(
      <LabelBar labels={labels} activeLabel={labels[2]} onSelectLabel={jest.fn()} hiddenLabels={[]}
        onToggleHidden={jest.fn()} opacity={0.25} onOpacityChange={jest.fn()} onColourChange={jest.fn()} />,
    );
    expect(screen.queryByTestId('label-guide-description')).toBeNull();
  });

  it('outlines a white swatch so it reads on a white panel', () => {
    mount();
    expect(screen.getByTestId('label-bar-swatch-nucleus')).toHaveStyle('box-shadow: inset 0 0 0 1.5px #1f2937');
    expect(screen.getByTestId('label-bar-swatch-er')).toHaveStyle('box-shadow: none');
  });

  it('changes the colour of a label from a palette or freely, and resets it only when it is changed', async () => {
    const mine = { ...labels[1], color: '#123456', defaultColor: '#56b4e9' };
    const p = mount({ labels: [labels[0], mine] });
    await userEvent.click(screen.getByRole('button', { name: 'Colour of mito' }));
    await userEvent.click(screen.getByRole('button', { name: 'Use #009e73' }));
    fireEvent.change(screen.getByLabelText('Other colour'), { target: { value: '#abcdef' } });
    await userEvent.click(screen.getByRole('button', { name: 'Reset to default' }));
    expect((p.onColourChange as jest.Mock).mock.calls).toEqual([['mito', '#009e73'], ['mito', '#abcdef'], ['mito', null]]);
    expect(p.onSelectLabel).not.toHaveBeenCalled();
  });

  it('offers no reset for a label in its default colour', async () => {
    const p = mount();
    await userEvent.click(screen.getByRole('button', { name: 'Colour of er' }));
    await userEvent.click(screen.getByRole('button', { name: 'Reset to default' }));
    expect(p.onColourChange).not.toHaveBeenCalled();
  });

  it('closed, still switches labels, and says which one is drawn', async () => {
    const p = mount();
    await userEvent.click(screen.getByRole('button', { name: 'Collapse labels' }));
    expect(screen.getByRole('button', { name: 'er' })).toHaveAttribute('aria-pressed', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'mito' }));
    expect(p.onSelectLabel).toHaveBeenCalledWith('mito');
  });

  it('hides the description, not the example pictures, with the help texts', () => {
    usePanelExpansion.setState({ helpTexts: false });
    const ex = { key: 'a', stem: 'a', imageUrl: 'blob:a', maskUrl: null };
    mount({ examples: { status: 'ready', label: 'er', examples: [ex] } });
    expect(screen.queryByTestId('label-guide-description')).toBeNull();
    expect(screen.getAllByTestId('label-guide-example')).toHaveLength(1);
  });

  it('closed, offers no label while they are loading', async () => {
    const p = mount({ loading: true });
    await userEvent.click(screen.getByRole('button', { name: 'Collapse labels' }));
    expect(screen.getByRole('button', { name: 'mito' })).toBeDisabled();
    expect(p.onSelectLabel).not.toHaveBeenCalled();
  });

  it('does not speak of an order when there is one label', () => {
    mount({ labels: labels.slice(0, 1), orderUnknown: true });
    expect(screen.queryByTestId('label-bar-note')).toBeNull();
  });

  it('marks a label as not in this image, unless it has masks there', async () => {
    const onToggleNone = jest.fn();
    mount({ onToggleNone, markedEmpty: new Set(['er']) });
    const box = screen.getByLabelText('No er in this image');
    expect(box).toBeChecked();
    await userEvent.click(box);
    expect(onToggleNone).toHaveBeenCalledTimes(1);
  });

  it('cannot mark a label with masks as not in this image', () => {
    mount({ onToggleNone: jest.fn(), activeHasMasks: true });
    expect(screen.getByLabelText('No er in this image')).toBeDisabled();
  });

  it('gives the description of every label on hover, with the help texts off too', () => {
    usePanelExpansion.setState({ helpTexts: false });
    mount();
    expect(screen.getByTitle('er: Endoplasmic reticulum')).toBeInTheDocument();
    expect(screen.getByTitle('mito')).toBeInTheDocument();
  });
});
