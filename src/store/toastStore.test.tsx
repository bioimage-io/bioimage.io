import React from 'react';
import { act, render, screen } from '@testing-library/react';
import Snackbar from '../components/Snackbar';
import { TOAST_MS, showToast, useToastStore } from './toastStore';

/** The site-wide toast, as App mounts it. */
const Mounted: React.FC = () => {
  const toast = useToastStore();
  return (
    <Snackbar
      isOpen={toast.open}
      message={toast.message}
      messageId={toast.id}
      type={toast.type}
      duration={TOAST_MS}
      onClose={toast.close}
    />
  );
};

beforeEach(() => {
  act(() => useToastStore.setState({ open: false, message: '', id: 0 }));
});

it('shows a success for three seconds, then goes', () => {
  jest.useFakeTimers();
  try {
    render(<Mounted />);
    act(() => showToast('Image deleted'));
    expect(screen.getByRole('status')).toHaveTextContent('Image deleted');
    act(() => { jest.advanceTimersByTime(TOAST_MS - 1); });
    expect(screen.queryByRole('status')).not.toBeNull();
    act(() => { jest.advanceTimersByTime(1); });
    expect(screen.queryByRole('status')).toBeNull();
  } finally {
    jest.useRealTimers();
  }
});

it('restarts the three seconds for a newer message, even the same text', () => {
  jest.useFakeTimers();
  try {
    render(<Mounted />);
    act(() => showToast('Saved'));
    act(() => { jest.advanceTimersByTime(2000); });
    act(() => showToast('Saved'));
    act(() => { jest.advanceTimersByTime(2000); });
    expect(screen.getByRole('status')).toHaveTextContent('Saved');
    act(() => { jest.advanceTimersByTime(1000); });
    expect(screen.queryByRole('status')).toBeNull();
  } finally {
    jest.useRealTimers();
  }
});

it('lasts no more than three seconds', () => {
  expect(TOAST_MS).toBeLessThanOrEqual(3000);
});
