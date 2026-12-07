import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import CopyId from './CopyId';

/**
 * The confirmation is the thing worth testing here, not the copy.
 *
 * A copy button that says "Copied" whether or not anything reached the
 * clipboard is worse than no button: the person walks away and pastes
 * something stale. Two of the five cases below are about the failure paths
 * for exactly that reason, and the first version of this component failed
 * one of them, because `await navigator.clipboard?.writeText(v)` resolves to
 * undefined when the API is absent and the next line confirmed regardless.
 */

const withClipboard = (impl: unknown) => {
  Object.defineProperty(navigator, 'clipboard', {
    value: impl,
    configurable: true,
    writable: true,
  });
};

afterEach(() => {
  withClipboard(undefined);
});

describe('copying an identifier', () => {
  it('puts the value on the clipboard', async () => {
    const writeText = jest.fn().mockResolvedValue(undefined);
    withClipboard({ writeText });
    render(<CopyId value="annotation-abc-123" what="dataset identifier" />);
    await userEvent.click(screen.getByRole('button', { name: 'Copy dataset identifier' }));
    expect(writeText).toHaveBeenCalledWith('annotation-abc-123');
  });

  it('confirms only after the write resolves', async () => {
    const writeText = jest.fn().mockResolvedValue(undefined);
    withClipboard({ writeText });
    render(<CopyId value="annotation-abc-123" />);
    const button = screen.getByTestId('copy-id');
    expect(button).toHaveAttribute('data-copied', 'false');
    await userEvent.click(button);
    await waitFor(() => expect(button).toHaveAttribute('data-copied', 'true'));
  });

  it('does NOT confirm when the browser has no clipboard API', async () => {
    // The case the first version got wrong. Nothing was written, so nothing
    // may be claimed.
    withClipboard(undefined);
    render(<CopyId value="annotation-abc-123" />);
    const button = screen.getByTestId('copy-id');
    await userEvent.click(button);
    // Give any pending microtask the chance to set the flag before asserting
    // it did not, so this is not just a race the assertion wins.
    await Promise.resolve();
    expect(button).toHaveAttribute('data-copied', 'false');
  });

  it('does NOT confirm when the browser refuses the write', async () => {
    const writeText = jest.fn().mockRejectedValue(new Error('NotAllowedError'));
    withClipboard({ writeText });
    render(<CopyId value="annotation-abc-123" />);
    const button = screen.getByTestId('copy-id');
    await userEvent.click(button);
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    expect(button).toHaveAttribute('data-copied', 'false');
  });

  it('names what it copies, so it can be reached without sight of the icon', () => {
    render(<CopyId value="annotation-abc-123" what="dataset identifier" />);
    expect(screen.getByRole('button', { name: 'Copy dataset identifier' })).toBeInTheDocument();
  });
});
