import React from 'react';
import { render, waitFor } from '@testing-library/react';
import { DatasetThumb, THUMB_CONCURRENCY } from './datasetSources';

/**
 * A plain PNG has no smaller level, so each thumbnail decodes the dataset's
 * whole first image. The list must not start all of them at once.
 */

const mockGetImageUrl = jest.fn();
jest.mock('./brokerApi', () => ({
  ...jest.requireActual('./brokerApi'),
  getImageUrl: (...a: unknown[]) => mockGetImageUrl(...a),
}));
jest.mock('./imageSource', () => ({
  ...jest.requireActual('./imageSource'),
  openImageSource: () => new Promise(() => {}),
}));

it('decodes at most a few thumbnails at a time', async () => {
  mockGetImageUrl.mockResolvedValue('https://h/img.png');
  render(
    <>
      {[1, 2, 3, 4, 5, 6].map((i) => (
        <DatasetThumb key={i} server={{}} artifactId={`bioimage-io/d${i}`} stem="img" />
      ))}
    </>,
  );
  await waitFor(() => expect(mockGetImageUrl).toHaveBeenCalledTimes(THUMB_CONCURRENCY));
  await new Promise((r) => setTimeout(r, 20));
  expect(mockGetImageUrl).toHaveBeenCalledTimes(THUMB_CONCURRENCY);
  expect(THUMB_CONCURRENCY).toBeLessThan(6);
});
