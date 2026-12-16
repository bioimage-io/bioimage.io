import React from 'react';
import { fireEvent, render } from '@testing-library/react';
import { useAnnotationStore } from '../../../store/annotationStore';
import { strokeGate } from '../strokeGate';
import { useLabelNumberKeys } from './useLabelNumberKeys';

function Page({ onSelect }: { onSelect: (id: string) => void }) {
  useLabelNumberKeys(onSelect);
  return (
    <div>
      <input aria-label="name" />
      <button type="button">canvas tool</button>
      <div role="dialog">
        <button type="button">dialog button</button>
      </div>
    </div>
  );
}

const labels = [
  { id: 'cells', name: 'cells', color: '#e69f00' },
  { id: 'nuclei', name: 'nuclei', color: '#56b4e9' },
];

beforeEach(() => {
  useAnnotationStore.setState({ labels } as any);
  strokeGate.end();
  document.querySelectorAll('[aria-modal]').forEach((n) => n.remove());
});

const setup = () => {
  const onSelect = jest.fn();
  const utils = render(<Page onSelect={onSelect} />);
  return { onSelect, ...utils };
};

describe('number keys select a label', () => {
  it('selects the label at that position', () => {
    const { onSelect, getByText } = setup();
    fireEvent.keyDown(getByText('canvas tool'), { key: '2' });
    expect(onSelect).toHaveBeenCalledWith('nuclei');
  });

  it('ignores a number past the last label', () => {
    const { onSelect } = setup();
    fireEvent.keyDown(window, { key: '5' });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('ignores typing, and a modifier', () => {
    const { onSelect, getByLabelText } = setup();
    fireEvent.keyDown(getByLabelText('name'), { key: '1' });
    fireEvent.keyDown(window, { key: '1', ctrlKey: true });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('ignores a press from inside a dialog, and while a modal is open', () => {
    const { onSelect, getByText } = setup();
    fireEvent.keyDown(getByText('dialog button'), { key: '1' });
    expect(onSelect).not.toHaveBeenCalled();
    const modal = document.createElement('div');
    modal.setAttribute('aria-modal', 'true');
    document.body.appendChild(modal);
    fireEvent.keyDown(getByText('canvas tool'), { key: '1' });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('ignores a press while a stroke is open, so the stroke keeps its label', () => {
    const { onSelect, getByText } = setup();
    strokeGate.begin();
    fireEvent.keyDown(getByText('canvas tool'), { key: '2' });
    expect(onSelect).not.toHaveBeenCalled();
    strokeGate.end();
    fireEvent.keyDown(getByText('canvas tool'), { key: '2' });
    expect(onSelect).toHaveBeenCalledWith('nuclei');
  });
});
