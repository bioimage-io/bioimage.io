import { act, render, screen } from '@testing-library/react';
import { beginSending, isSendingNow, useIsSending } from './sending';
import { isSessionHeld } from './sessionHold';

const Shown = () => <p>{useIsSending() ? 'sending' : 'nothing'}</p>;

test('counts what is on its way, holds the session with it, and tells the page', () => {
  render(<Shown />);
  expect(screen.getByText('nothing')).toBeInTheDocument();
  let endFirst = () => {};
  let endSecond = () => {};
  act(() => { endFirst = beginSending(); endSecond = beginSending(); });
  expect(screen.getByText('sending')).toBeInTheDocument();
  expect(isSessionHeld()).toBe(true);
  // Twice is once.
  act(() => { endFirst(); endFirst(); });
  expect(screen.getByText('sending')).toBeInTheDocument();
  act(() => endSecond());
  expect(screen.getByText('nothing')).toBeInTheDocument();
  expect(isSessionHeld()).toBe(false);
});

test('goes on when the page is left, and a page that is opened then knows of it', () => {
  const first = render(<Shown />);
  let end = () => {};
  act(() => { end = beginSending(); });
  first.unmount();
  expect(isSendingNow()).toBe(true);
  render(<Shown />);
  expect(screen.getByText('sending')).toBeInTheDocument();
  act(() => end());
  expect(screen.getByText('nothing')).toBeInTheDocument();
});
