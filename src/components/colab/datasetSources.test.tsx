import React from 'react';
import { render, screen } from '@testing-library/react';
import DatasetCard from './DatasetCard';
import { sourcesOf, stretchContrast, thumbSize } from './datasetSources';

describe('sourcesOf', () => {
  it('counts uploaded and linked images, and names the first', () => {
    expect(
      sourcesOf([
        { stem: 'a', state: 'local' },
        { stem: 'b', state: 'remote' },
        { stem: 'c', state: 'local' },
      ] as any),
    ).toEqual({ uploaded: 2, linked: 1, firstStem: 'a' });
  });
  it('has no first image in an empty dataset', () => {
    expect(sourcesOf([])).toEqual({ uploaded: 0, linked: 0, firstStem: null });
  });
});

const card = (sources: any) =>
  render(<DatasetCard name="Cells" labels={[]} sources={sources} thumbnail={<span data-testid="thumb" />} onOpen={jest.fn()} />);

describe('the dataset card says where its images come from', () => {
  it('shows both sources in one card', () => {
    card({ uploaded: 12, linked: 3 });
    expect(screen.getByTestId('dataset-source-uploaded')).toHaveTextContent('12 uploaded');
    expect(screen.getByTestId('dataset-source-linked')).toHaveTextContent('3 OME-Zarr');
    expect(screen.getByTestId('thumb')).toBeInTheDocument();
  });
  it('leaves out a source with no images', () => {
    card({ uploaded: 0, linked: 2 });
    expect(screen.queryByTestId('dataset-source-uploaded')).toBeNull();
    expect(screen.getByTestId('dataset-source-linked')).toBeInTheDocument();
  });
  it('says nothing until the listing has answered', () => {
    card(null);
    expect(screen.queryByTestId('dataset-sources')).toBeNull();
  });
});

describe('thumbSize', () => {
  it('scales the long axis to 112 px and keeps the aspect', () => {
    expect(thumbSize(1008, 1008)).toEqual({ w: 112, h: 112 });
    expect(thumbSize(12000, 1600)).toEqual({ w: 112, h: 15 });
  });
  it('never upscales a small image', () => {
    expect(thumbSize(64, 32)).toEqual({ w: 64, h: 32 });
  });
});

const grey = (values: number[]) => new Uint8ClampedArray(values.flatMap((v) => [v, v, v, 255]));

describe('stretchContrast', () => {
  it('spreads a dim image over the whole range', () => {
    const px = grey(Array.from({ length: 200 }, (_, i) => 10 + (i % 31)));
    stretchContrast(px);
    const reds = Array.from(px).filter((_, i) => i % 4 === 0);
    expect(Math.min(...reds)).toBe(0);
    expect(Math.max(...reds)).toBe(255);
    expect(px[3]).toBe(255);
  });
  it('leaves an image that already spans the range alone', () => {
    const values = Array.from({ length: 256 }, (_, i) => i);
    const px = grey(values);
    stretchContrast(px);
    expect(Array.from(px)).toEqual(Array.from(grey(values)));
  });
  it('leaves a flat image alone', () => {
    const px = grey([7, 7, 7, 7]);
    stretchContrast(px);
    expect(px[0]).toBe(7);
  });
});
