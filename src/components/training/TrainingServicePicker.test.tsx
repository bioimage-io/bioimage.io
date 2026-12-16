import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import TrainingServicePicker from './TrainingServicePicker';
import { useHyphaStore } from '../../store/hyphaStore';
import { getTrainingServiceOverride, setTrainingServiceOverride } from '../../utils/trainingServicePin';

const caps = { gpus: { cellpose: { available: true, device_name: 'Tesla T4', total_mb: 14911 } }, models: [] };

function withServer(getService: jest.Mock) {
  useHyphaStore.setState({ server: { getService } as any });
}

async function typeAndApply(id: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Change' }));
  fireEvent.change(screen.getByLabelText('Fine-tuning service id'), { target: { value: id } });
  await act(async () => {
    fireEvent.click(screen.getByTestId('training-service-apply'));
  });
}

describe('the training service picker checks an id before using it', () => {
  beforeEach(() => {
    window.localStorage.clear();
    setTrainingServiceOverride(null);
  });

  it('uses a fine-tuning service that answers, and shows its GPU', async () => {
    withServer(jest.fn().mockResolvedValue({ get_training_capabilities: jest.fn().mockResolvedValue(caps) }));
    render(<TrainingServicePicker />);
    await typeAndApply('my-ws/model-finetune');
    expect(getTrainingServiceOverride()).toBe('my-ws/model-finetune');
    expect(screen.getByTestId('training-service-gpu')).toHaveTextContent('Tesla T4, 15 GB');
  });

  it('keeps the form open with the reason, and changes nothing, for an id that does not run', async () => {
    withServer(jest.fn().mockRejectedValue(new Error("KeyError: 'Service not found: x/*:typo@*'")));
    render(<TrainingServicePicker />);
    await typeAndApply('x/typo');
    expect(getTrainingServiceOverride()).toBeNull();
    expect(screen.getByRole('alert')).toHaveTextContent('No service with this id is running.');
    expect(screen.getByLabelText('Fine-tuning service id')).toHaveAttribute('aria-invalid', 'true');
  });

  it('shows Checking while it waits, and a later edit discards the verdict', async () => {
    let answer: (v: unknown) => void = () => {};
    withServer(jest.fn().mockReturnValue(new Promise((r) => { answer = r; })));
    render(<TrainingServicePicker />);
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    fireEvent.change(screen.getByLabelText('Fine-tuning service id'), { target: { value: 'a/one' } });
    fireEvent.click(screen.getByTestId('training-service-apply'));
    expect(screen.getByTestId('training-service-apply')).toHaveTextContent('Checking…');
    expect(screen.getByTestId('training-service-apply')).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Fine-tuning service id'), { target: { value: 'a/two' } });
    await act(async () => {
      answer({ get_training_capabilities: jest.fn().mockResolvedValue(caps) });
    });
    expect(getTrainingServiceOverride()).toBeNull();
  });

  it('resets to the shared service without a check', async () => {
    const getService = jest.fn();
    withServer(getService);
    setTrainingServiceOverride('my-ws/model-finetune');
    render(<TrainingServicePicker />);
    fireEvent.click(screen.getByRole('button', { name: 'Change' }));
    fireEvent.click(screen.getByRole('button', { name: 'Reset' }));
    expect(getTrainingServiceOverride()).toBeNull();
    expect(getService).not.toHaveBeenCalled();
  });
});
