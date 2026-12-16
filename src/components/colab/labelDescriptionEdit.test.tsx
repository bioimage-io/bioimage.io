import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import LabelManager from './LabelManager';
import { DatasetLabelRef } from './datasetApi';

const mockUpdate = jest.fn();
jest.mock('./brokerApi', () => ({
  ...jest.requireActual('./brokerApi'),
  createLabel: jest.fn(),
  updateLabelDescription: (...a: unknown[]) => mockUpdate(...a),
}));

const labels = (description: string): DatasetLabelRef[] => [{ name: 'cells', description } as DatasetLabelRef];

const view = (ls: DatasetLabelRef[], onChanged = jest.fn()) => (
  <LabelManager
    server={{}}
    artifactId="bioimage-io/annotation-abc"
    role="owner"
    labels={ls}
    labelTotals={{}}
    totalImages={4}
    selectedLabel="cells"
    shownLabels={['cells']}
    onToggleShown={jest.fn()}
    colours={{ cells: '#e69f00' }}
    onLabelsChanged={jest.fn()}
    onDeleteLabel={jest.fn()}
    onDescriptionChanged={onChanged}
  />
);

describe('editing a label description', () => {
  beforeEach(() => mockUpdate.mockResolvedValue({}));

  it('saves through the broker and shows the new text, even while a re-read still has the old one', async () => {
    const onChanged = jest.fn();
    const { rerender } = render(view(labels('old text'), onChanged));
    await userEvent.click(screen.getByTestId('label-edit-description-cells'));
    const input = screen.getByTestId('label-description-input-cells');
    await userEvent.clear(input);
    await userEvent.type(input, 'new text');
    await userEvent.click(screen.getByTestId('label-description-save-cells'));

    await waitFor(() => expect(screen.getByTestId('label-description-cells')).toHaveTextContent('new text'));
    expect(mockUpdate).toHaveBeenCalledWith({}, 'bioimage-io/annotation-abc', 'cells', 'new text');
    expect(onChanged).toHaveBeenCalledTimes(1);

    // The re-read answers with the text from before the save.
    rerender(view(labels('old text'), onChanged));
    expect(screen.getByTestId('label-description-cells')).toHaveTextContent('new text');
    // Then it catches up.
    rerender(view(labels('new text'), onChanged));
    expect(screen.getByTestId('label-description-cells')).toHaveTextContent('new text');
  });

  it('keeps the old text and says so when the save fails (control)', async () => {
    mockUpdate.mockRejectedValue(new Error('boom'));
    render(view(labels('old text')));
    await userEvent.click(screen.getByTestId('label-edit-description-cells'));
    await userEvent.type(screen.getByTestId('label-description-input-cells'), ' more');
    await userEvent.click(screen.getByTestId('label-description-save-cells'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save the description. Try again.');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByTestId('label-description-cells')).toHaveTextContent('old text');
  });
});
