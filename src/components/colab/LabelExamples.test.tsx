import React, { useState } from 'react';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { LABEL_COLOUR_UNCOLOURED } from './labelColours';
import LabelManager from './LabelManager';
import { useToastStore } from '../../store/toastStore';
import { markMySave } from './labelExamples';
import type { LabelExample } from './brokerApi';

/** Adding and removing the examples of a label, right at the label. */

const mockBroker = { mark: jest.fn(), unmark: jest.fn(), colour: jest.fn() };
let mockPairs: () => Promise<any[]>;
jest.mock('./brokerApi', () => ({
  ...jest.requireActual('./brokerApi'),
  markLabelExample: (_s: any, _a: any, target: any) => mockBroker.mark(target),
  unmarkLabelExample: (_s: any, _a: any, target: any) => mockBroker.unmark(target),
  setLabelColour: (_s: any, _a: any, name: string, colour: string | null) => mockBroker.colour(name, colour),
  getLabelExampleUrls: async () => [],
  getImageUrl: async (_s: any, _a: any, stem: string) => ({ stem, kind: 'file', read_url: stem }),
}));
jest.mock('./datasetApi', () => ({
  ...jest.requireActual('./datasetApi'),
  listLatestPairs: () => mockPairs(),
  listAnnotationPairs: () => mockPairs(),
}));
jest.mock('./imageSource', () => ({
  openImageSource: async (ref: string) => ({ displayUrl: async () => `blob:${ref}`, close: () => {} }),
}));

const pair = (stem: string, userFolder = 'user-1', timestamp = '20261224-091558') =>
  ({ userFolder, stem, timestamp, pngPath: `${userFolder}/${stem}.png`, geojsonPath: '' });
const example = (stem: string): LabelExample => ({ stem, timestamp: '20261224-091558', user_folder: 'user-1' });
const toggled = jest.fn();
const drawn = jest.fn();

const Host: React.FC<{ first?: LabelExample[] }> = ({ first = [] }) => {
  const [examples, setExamples] = useState<Record<string, LabelExample[]>>({ cells: first });
  return (
    <LabelManager
      server={{}} artifactManager={{ get_file: async () => 'png' }} artifactId="bioimage-io/a" role="owner"
      labels={[{ name: 'cells', description: 'Round things' }, { name: 'nuclei', description: '' }] as any}
      labelTotals={{}} totalImages={3} selectedLabel="cells" shownLabels={[]} onToggleShown={toggled} colours={{ cells: '#e69f00' }}
      onLabelsChanged={() => {}} onDeleteLabel={() => {}} examples={examples} imageStems={['a', 'b']}
      onExamplesChanged={(label, next) => setExamples((prev) => ({ ...prev, [label]: next }))} onDrawExample={drawn}
    />
  );
};
const add = (label = 'cells') => screen.getByTestId(`label-add-example-${label}`);
const row = (label = 'cells') => within(screen.getByTestId(`label-example-row-${label}`));
const thumbs = () => row().queryAllByTestId('label-example-thumb').length;

// jsdom loads no images.
const RealImage = global.Image;
beforeAll(() => { global.Image = class { onload?: () => void; set src(_v: string) { setTimeout(() => this.onload?.()); } } as any; });
afterAll(() => { global.Image = RealImage; });

beforeEach(() => {
  jest.clearAllMocks();
  mockPairs = async () => [pair('a'), pair('b', 'user-2')];
});

it('offers an example at every label, and does not press the label itself', async () => {
  render(<Host />);
  expect(add('nuclei')).toBeEnabled();
  await userEvent.click(add());
  expect(await screen.findByRole('dialog', { name: 'Add an example of cells' })).toBeInTheDocument();
  expect(toggled).not.toHaveBeenCalled();
});

it('makes a saved annotation an example, and shows it at the label', async () => {
  mockBroker.mark.mockResolvedValue({ examples: [example('b')] });
  render(<Host />);
  await userEvent.click(add());
  expect(await screen.findByRole('button', { name: /^a Saved .*2026/ })).toHaveAttribute('aria-pressed', 'true');
  await userEvent.click(screen.getByRole('button', { name: /^b Saved/ }));
  expect(await screen.findByAltText('Preview of b')).toBeInTheDocument();
  await userEvent.click(screen.getByRole('button', { name: 'Use as example' }));
  expect(mockBroker.mark).toHaveBeenCalledWith({ label: 'cells', userFolder: 'user-2', stem: 'b', timestamp: '20261224-091558' });
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(thumbs()).toBe(1);
});

it('does not offer what is an example already', async () => {
  render(<Host first={[example('a')]} />);
  await userEvent.click(add());
  await screen.findByRole('button', { name: /^b Saved/ });
  expect(screen.queryByRole('button', { name: /^a Saved/ })).toBeNull();
});

it('goes to drawing when nothing is saved, on the image that is picked', async () => {
  mockPairs = async () => [];
  render(<Host />);
  await userEvent.click(add());
  await userEvent.click(await screen.findByRole('button', { name: 'b' }));
  await userEvent.click(screen.getByRole('button', { name: 'Draw on this image' }));
  expect(drawn).toHaveBeenCalledWith('cells', 'b');
});

it('says when the saved annotations cannot be read, and that is not "none"', async () => {
  mockPairs = async () => { throw new Error('no'); };
  render(<Host />);
  await userEvent.click(add());
  expect(await screen.findByText('Could not read the saved annotations. Close this and try again.')).toBeInTheDocument();
});

it('takes no fourth, and says why', () => {
  render(<Host first={[example('a'), example('b'), example('c')]} />);
  expect(add()).toBeDisabled();
  expect(screen.getByText('3 examples at most. Remove one to add another.')).toBeInTheDocument();
});

it('shows the reason when the service refuses one, and stays open', async () => {
  mockBroker.mark.mockRejectedValue(new Error('ValueError: too_many_examples: this label already has 3'));
  render(<Host />);
  await userEvent.click(add());
  await screen.findByRole('button', { name: /^a Saved/ });
  await userEvent.click(screen.getByRole('button', { name: 'Use as example' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('This label already has 3 examples. Remove one to add another.');
  expect(screen.getByRole('button', { name: 'Use as example' })).toBeEnabled();
});

it('removes an example', async () => {
  mockBroker.unmark.mockResolvedValue({ examples: [example('b')] });
  render(<Host first={[example('a'), example('b')]} />);
  await userEvent.click(row().getByRole('button', { name: 'Remove the example on a' }));
  expect(mockBroker.unmark).toHaveBeenCalledWith({ label: 'cells', userFolder: 'user-1', stem: 'a', timestamp: '20261224-091558' });
  await waitFor(() => expect(thumbs()).toBe(1));
});

it("marks the caller's own save, and nobody else's of the same second", async () => {
  mockBroker.mark.mockResolvedValue({ examples: [example('a')] });
  mockPairs = async () => [pair('a', 'user-1', '20261224-100000'), pair('a', 'user-1')];
  await markMySave({}, {}, 'x', 'cells', 'a', '20261224-091558');
  expect(mockBroker.mark).toHaveBeenCalledWith({ label: 'cells', userFolder: 'user-1', stem: 'a', timestamp: '20261224-091558' });
  mockPairs = async () => [pair('a', 'user-1'), pair('a', 'user-2')];
  await expect(markMySave({}, {}, 'x', 'cells', 'a', '20261224-091558')).rejects.toThrow('save_not_found');
});

describe('the colour of a label for everybody', () => {
  const saved = jest.fn();
  const manager = (chosen: string[] = [], colour = '#e69f00') => render(
    <LabelManager
      server={{}} artifactId="bioimage-io/a" role="owner" labels={[{ name: 'cells' }] as any} labelTotals={{}} totalImages={0}
      selectedLabel="" shownLabels={[]} onToggleShown={toggled} colours={{ cells: colour }} onLabelsChanged={() => {}}
      onDeleteLabel={() => {}} chosenColours={chosen} onLabelRecords={saved}
    />,
  );
  const openPicker = () => userEvent.click(screen.getByRole('button', { name: 'Colour of cells' }));

  it('is stored once, when the picker closes, and the label itself is not pressed', async () => {
    mockBroker.colour.mockResolvedValue({ labels: [{ name: 'cells', colour: '#0072b2' }] });
    manager();
    await openPicker();
    expect(screen.getByRole('button', { name: 'Reset to default' })).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(screen.getByRole('button', { name: 'Use #009e73' }));
    await userEvent.click(screen.getByRole('button', { name: 'Use #0072b2' }));
    expect(mockBroker.colour).not.toHaveBeenCalled();
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(saved).toHaveBeenCalledWith([{ name: 'cells', colour: '#0072b2' }]));
    expect(mockBroker.colour.mock.calls).toEqual([['cells', '#0072b2']]);
    expect(toggled).not.toHaveBeenCalled();
  });

  it('goes back to the default, and stores nothing when nothing is picked', async () => {
    mockBroker.colour.mockResolvedValue({ labels: [{ name: 'cells' }] });
    manager(['cells'], '#112233');
    await openPicker();
    await userEvent.keyboard('{Escape}');
    expect(mockBroker.colour).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await openPicker();
    await userEvent.click(screen.getByRole('button', { name: 'Reset to default' }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(mockBroker.colour.mock.calls).toEqual([['cells', null]]));
  });

  it('is not offered for a label past the eighth, which has none', () => {
    manager([], LABEL_COLOUR_UNCOLOURED);
    expect(screen.queryByRole('button', { name: 'Colour of cells' })).toBeNull();
    expect(screen.getByTestId('label-colour-cells')).toHaveAttribute('data-colour', LABEL_COLOUR_UNCOLOURED);
  });

  it('keeps a second choice that is made while the first is being stored', async () => {
    let finish: (v: any) => void = () => {};
    mockBroker.colour.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; })).mockResolvedValue({ labels: [] });
    manager();
    const pick = async (name: string) => {
      await openPicker();
      await userEvent.click(screen.getByRole('button', { name }));
    };
    await pick('Use #009e73');
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await pick('Use #0072b2');
    await act(async () => finish({ labels: [] }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(mockBroker.colour.mock.calls).toEqual([['cells', '#009e73'], ['cells', '#0072b2']]));
  });

  it('stores a reset that is picked while a colour is being stored', async () => {
    let finish: (v: any) => void = () => {};
    mockBroker.colour.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; })).mockResolvedValue({ labels: [] });
    manager();
    await openPicker();
    await userEvent.click(screen.getByRole('button', { name: 'Use #009e73' }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await openPicker();
    await userEvent.click(screen.getByRole('button', { name: 'Reset to default' }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(mockBroker.colour.mock.calls).toEqual([['cells', '#009e73'], ['cells', null]]));
    await act(async () => finish({ labels: [] }));
  });

  it('says when the service cannot store it yet', async () => {
    mockBroker.colour.mockRejectedValue(new Error("AttributeError: 'x' has no attribute 'set_label_colour'"));
    manager();
    await openPicker();
    await userEvent.click(screen.getByRole('button', { name: 'Use #009e73' }));
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(useToastStore.getState().message).toMatch(/too old to store a colour/));
    expect(saved).not.toHaveBeenCalled();
  });
});
