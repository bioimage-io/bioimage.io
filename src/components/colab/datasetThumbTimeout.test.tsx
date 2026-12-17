import React from 'react';
import { act, render } from '@testing-library/react';
import { DatasetThumb, THUMB_CONCURRENCY, THUMB_TIMEOUT_MS } from './datasetSources';

/**
 * A store that never answers must not hold a thumbnail slot for good: two of
 * them would otherwise stop every later thumbnail on the list. Its own file,
 * because the slots are shared module state.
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

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await act(async () => { await Promise.resolve(); });
};

it('frees a stalled thumbnail slot after the time limit, so later thumbnails start', async () => {
  jest.useFakeTimers();
  try {
    mockGetImageUrl.mockResolvedValue('https://h/img.png');
    render(
      <>
        {[1, 2, 3, 4].map((i) => (
          <DatasetThumb key={i} server={{}} artifactId={`bioimage-io/d${i}`} stem="img" />
        ))}
      </>,
    );
    await flush();
    expect(mockGetImageUrl).toHaveBeenCalledTimes(THUMB_CONCURRENCY);
    await act(async () => { jest.advanceTimersByTime(THUMB_TIMEOUT_MS - 1); });
    await flush();
    expect(mockGetImageUrl).toHaveBeenCalledTimes(THUMB_CONCURRENCY);
    await act(async () => { jest.advanceTimersByTime(1); });
    await flush();
    expect(mockGetImageUrl).toHaveBeenCalledTimes(4);
  } finally {
    jest.useRealTimers();
  }
});
