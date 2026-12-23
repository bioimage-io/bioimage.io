import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import BeforeAfterSlider, { maskOverlayRGBA, splitAt } from './BeforeAfterSlider';

describe('maskOverlayRGBA', () => {
  it('leaves background transparent, outlines an instance, and tints its inside', () => {
    // 3x3 with one instance filling the middle row: every pixel of it touches
    // the border or background, so all are outline.
    const labels = Int32Array.from([0, 0, 0, 7, 7, 7, 0, 0, 0]);
    const out = maskOverlayRGBA(labels, 3, 3, [10, 20, 30]);
    expect(out[3]).toBe(0); // background alpha
    expect(Array.from(out.slice(12, 16))).toEqual([10, 20, 30, 255]); // outline
  });

  it('tints an inside pixel lighter than the outline', () => {
    const labels = new Int32Array(25).fill(1); // 5x5, one instance
    const out = maskOverlayRGBA(labels, 5, 5, [1, 2, 3]);
    expect(out[12 * 4 + 3]).toBe(60); // centre pixel
    expect(out[0 * 4 + 3]).toBe(255); // corner pixel
  });
});

describe('BeforeAfterSlider', () => {
  // jsdom has no canvas: the layers render as elements, the drawing is not exercised here.
  beforeAll(() => {
    (HTMLCanvasElement.prototype as any).getContext = () => null;
  });
  const picture = { width: 2, height: 1, rgba: new Uint8ClampedArray(8).fill(200) };
  const preview = { stem: 'disks-5', width: 2, height: 1, base: Int32Array.from([1, 0]), tuned: Int32Array.from([1, 2]) };

  it('names its two sides and moves the divider with the slider', () => {
    const { container } = render(<BeforeAfterSlider preview={preview} picture={picture} />);
    const slider = screen.getByRole('slider', { name: 'Base model on the left, fine-tuned run on the right' });
    expect(screen.getByTestId('after-clip')).toHaveStyle({ clipPath: 'inset(0 0 0 50%)' });
    fireEvent.change(slider, { target: { value: '20' } });
    expect(screen.getByTestId('after-clip')).toHaveStyle({ clipPath: 'inset(0 0 0 20%)' });
    expect(screen.getByTestId('before-clip')).toHaveStyle({ clipPath: 'inset(0 80% 0 0)' });
    // Drawn from pixels: an <img> cannot show a stored TIFF, and says nothing.
    expect(screen.getByTestId('picture-layer')).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
    expect(screen.queryByTestId('picture-missing')).toBeNull();
    expect(screen.getByText('Base model')).toBeInTheDocument();
    expect(screen.getByText('Fine-tuned')).toBeInTheDocument();
  });

  it('says so when the image itself cannot be shown', () => {
    render(<BeforeAfterSlider preview={preview} picture={null} />);
    expect(screen.getByTestId('picture-missing')).toHaveTextContent('The image could not be shown, only the outlines.');
    expect(screen.getByTestId('before-layer')).toBeInTheDocument();
  });

  it('moves the divider by dragging on the image, and only while the button is held', () => {
    render(<BeforeAfterSlider preview={preview} picture={picture} />);
    const image = screen.getByTestId('before-after-image');
    image.getBoundingClientRect = () => ({ left: 100, width: 200 }) as DOMRect;
    const slider = screen.getByRole('slider');
    const at = (type: string, clientX: number) => fireEvent(image, new MouseEvent(type, { bubbles: true, button: 0, clientX }));
    at('pointermove', 280);
    expect(slider).toHaveValue('50');
    at('pointerdown', 150);
    expect(slider).toHaveValue('25');
    at('pointermove', 260);
    expect(slider).toHaveValue('80');
    at('pointerup', 260);
    at('pointermove', 120);
    expect(slider).toHaveValue('80');
  });

  it('shows each outline colour beside its model', () => {
    render(<BeforeAfterSlider preview={preview} picture={picture} />);
    expect(screen.getByTestId('base-colour')).toHaveStyle({ backgroundColor: 'rgb(230, 159, 0)' });
    expect(screen.getByTestId('base-colour').parentElement).toHaveTextContent('Base model');
    expect(screen.getByTestId('tuned-colour')).toHaveStyle({ backgroundColor: 'rgb(86, 180, 233)' });
    expect(screen.getByTestId('tuned-colour').parentElement).toHaveTextContent('Fine-tuned');
  });
});

it('keeps the divider on the image', () => {
  expect(splitAt(0, { left: 100, width: 200 })).toBe(0);
  expect(splitAt(999, { left: 100, width: 200 })).toBe(100);
  expect(splitAt(5, { left: 0, width: 0 })).toBe(50);
});
