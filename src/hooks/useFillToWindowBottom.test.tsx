import React, { useRef } from 'react';
import { act, render, screen } from '@testing-library/react';
import { fillHeight, MIN_FILL_HEIGHT_PX, useFillToWindowBottom } from './useFillToWindowBottom';

describe('fillHeight', () => {
  it('ends the element at the bottom of the window', () => {
    // The two positions measured on the edit page, where the old fixed offset overshot.
    expect(213 + fillHeight(213, 1000)).toBe(1000);
    expect(261 + fillHeight(261, 800)).toBe(800);
  });

  it('never goes below a usable height', () => {
    expect(fillHeight(800, 844)).toBe(MIN_FILL_HEIGHT_PX);
  });

  it('still fits the window at 200% zoom on a laptop', () => {
    // 1440x900 zoomed in is 720x450 to the page, and the toolbars take 244 of it.
    expect(244 + fillHeight(244, 450)).toBe(450);
  });
});

describe('useFillToWindowBottom', () => {
  let top = 200;
  const Probe: React.FC = () => {
    const bar = useRef<HTMLDivElement>(null);
    const { ref, height } = useFillToWindowBottom<HTMLDivElement>(bar);
    return (
      <>
        <div ref={bar} />
        <div ref={ref} data-testid="fill" style={{ height }} />
      </>
    );
  };

  beforeEach(() => {
    top = 200;
    // jsdom lays nothing out, so the position a browser would report is supplied.
    jest
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(() => ({ top } as DOMRect));
    Object.defineProperty(window, 'innerHeight', { value: 900, configurable: true, writable: true });
  });
  afterEach(() => jest.restoreAllMocks());

  it('follows the toolbar when it wraps and the window when it resizes', () => {
    render(<Probe />);
    expect(screen.getByTestId('fill').style.height).toBe('700px');
    act(() => {
      top = 300;
      (window as any).innerHeight = 1000;
      window.dispatchEvent(new Event('resize'));
    });
    expect(screen.getByTestId('fill').style.height).toBe('700px');
    act(() => {
      top = 400;
      window.dispatchEvent(new Event('resize'));
    });
    expect(screen.getByTestId('fill').style.height).toBe('600px');
  });
});
