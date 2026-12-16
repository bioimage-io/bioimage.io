import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import LabelManager, { MAX_LABEL_DESCRIPTION_CHARS } from './LabelManager';
import { MAX_LABELS_PER_DATASET } from './labelColours';

jest.mock('./brokerApi', () => ({
  ...jest.requireActual('./brokerApi'),
  createLabel: jest.fn(),
  updateLabelDescription: jest.fn(),
}));

const labelsOf = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ name: `l${i + 1}`, description: '' }));

const baseProps = (n: number) => ({
  server: {},
  artifactId: 'bioimage-io/annotation-abc',
  role: 'owner',
  labels: labelsOf(n),
  labelTotals: {},
  totalImages: 0,
  selectedLabel: '',
  shownLabels: [],
  onToggleShown: jest.fn(),
  colours: {},
  onLabelsChanged: jest.fn(),
  onDeleteLabel: jest.fn(),
});

const mount = (n: number) => render(<LabelManager {...(baseProps(n) as any)} />);

describe('a dataset holds at most eight labels', () => {
  it('offers a new label below the cap, and says how many are used', () => {
    mount(MAX_LABELS_PER_DATASET - 1);
    expect(screen.getByRole('button', { name: '+ New label' })).toBeEnabled();
    expect(screen.getByTestId('label-count')).toHaveTextContent(`7/${MAX_LABELS_PER_DATASET}`);
  });

  it('refuses a ninth label at the cap', () => {
    mount(MAX_LABELS_PER_DATASET);
    const add = screen.getByRole('button', { name: '+ New label' });
    expect(add).toBeDisabled();
    expect(add).toHaveAttribute('title', 'A dataset holds at most 8 labels.');
    // Visible text, not only the tooltip, which never shows on touch.
    expect(screen.getByTestId('label-cap-note')).toHaveTextContent('8 of 8 labels. Remove one to add another.');
  });

  // A dataset from before the cap: the owner is told why some labels are grey.
  it('tells the owner of a dataset with more than eight labels that only eight get a colour', () => {
    mount(MAX_LABELS_PER_DATASET + 2);
    expect(screen.getByTestId('label-over-cap-note')).toHaveTextContent(
      'Only the first 8 labels get a colour and a key. Remove some to use the others.',
    );
    expect(screen.queryByTestId('label-cap-note')).toBeNull();
  });

  // Never a count that disagrees with the counter: a manager of an over-cap
  // dataset sees the real count and the rule, not "8 of 8 labels".
  it('tells a manager the real count and the rule, not "8 of 8"', () => {
    render(<LabelManager {...({ ...baseProps(MAX_LABELS_PER_DATASET + 2), role: 'manager' } as any)} />);
    expect(screen.getByTestId('label-over-cap-note')).toHaveTextContent(
      '10 labels: only the first 8 get a colour and a key.',
    );
    expect(screen.queryByTestId('label-cap-note')).toBeNull();
    expect(screen.queryByText(/Remove some to use the others/)).toBeNull();
  });

  it('shows no cap note below the cap', () => {
    mount(MAX_LABELS_PER_DATASET - 1);
    expect(screen.queryByTestId('label-cap-note')).toBeNull();
  });

  // On the fields themselves: a test of the constant alone would stay green
  // with both attributes deleted.
  it("caps a new label's description at 140 characters", () => {
    expect(MAX_LABEL_DESCRIPTION_CHARS).toBe(140);
    mount(1);
    fireEvent.click(screen.getByRole('button', { name: '+ New label' }));
    expect(screen.getByLabelText('Label description (optional)')).toHaveAttribute('maxLength', '140');
  });

  it('caps an edited description at 140 characters', () => {
    render(
      <LabelManager
        {...({ ...baseProps(1), selectedLabel: 'l1' } as any)}
      />,
    );
    fireEvent.click(screen.getByTestId('label-edit-description-l1'));
    expect(screen.getByTestId('label-description-input-l1')).toHaveAttribute('maxLength', '140');
  });
});
