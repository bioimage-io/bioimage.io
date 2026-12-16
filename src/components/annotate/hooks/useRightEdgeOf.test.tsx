import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { POLL_LIMIT, POLL_MS, useRightEdgeOf } from './useRightEdgeOf';

function Probe() {
  const edge = useRightEdgeOf('#bar', 248);
  return <p data-testid="edge">{edge}</p>;
}

beforeEach(() => jest.useFakeTimers());
afterEach(() => {
  jest.useRealTimers();
  document.body.innerHTML = '';
});

const mountBar = (right: number) => {
  const bar = document.createElement('div');
  bar.id = 'bar';
  bar.getBoundingClientRect = () => ({ right } as DOMRect);
  document.body.appendChild(bar);
};

describe('useRightEdgeOf', () => {
  it('keeps the fallback until the element exists, then reads its right edge', () => {
    render(<Probe />);
    expect(screen.getByTestId('edge')).toHaveTextContent('248');
    mountBar(236);
    act(() => {
      jest.advanceTimersByTime(POLL_MS);
    });
    expect(screen.getByTestId('edge')).toHaveTextContent('236');
  });

  it('stops polling on a page that never renders the element', () => {
    const spy = jest.spyOn(document, 'querySelector');
    render(<Probe />);
    act(() => {
      jest.advanceTimersByTime(POLL_MS * (POLL_LIMIT + 20));
    });
    const calls = spy.mock.calls.filter(([sel]) => sel === '#bar').length;
    // One measurement on mount, then one per try.
    expect(calls).toBe(POLL_LIMIT + 1);
    spy.mockRestore();
  });
});
