import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { POLL_LIMIT, POLL_MS, useRightEdgeOf } from './useRightEdgeOf';

function Probe({ gone = false }: { gone?: boolean }) {
  const edge = useRightEdgeOf('#bar', 248, gone);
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

  it('observes the new element when the old one was taken away and put back', () => {
    const observed: Element[] = [];
    const original = (global as any).ResizeObserver;
    (global as any).ResizeObserver = class {
      observe(el: Element) { observed.push(el); }
      disconnect() {}
    };
    try {
      mountBar(236);
      const { rerender } = render(<Probe />);
      act(() => { jest.advanceTimersByTime(POLL_MS); });
      document.querySelector('#bar')!.remove();
      rerender(<Probe gone />);
      mountBar(300);
      rerender(<Probe />);
      act(() => { jest.advanceTimersByTime(POLL_MS); });
      expect(screen.getByTestId('edge')).toHaveTextContent('300');
      expect(observed[observed.length - 1]).toBe(document.querySelector('#bar'));
    } finally {
      (global as any).ResizeObserver = original;
    }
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
