import { renderHook, waitFor } from '@testing-library/react';
import { useLabelExamples } from './useLabelExamples';

jest.mock('../../colab/imageSource', () => ({
  openImageSource: async () => ({ displayUrl: async () => 'blob:image', close: () => {} }),
}));
jest.mock('../../colab/LabelOverlayPreview', () => ({ tintInstanceMask: (_img: unknown, colour: string) => `tinted ${colour}` }));

it('repaints the masks of the examples in a new colour without reading them again', async () => {
  const RealImage = global.Image;
  global.Image = class { onload?: () => void; set src(_v: string) { setTimeout(() => this.onload?.()); } } as any;
  const service = {
    getLabelExampleUrls: jest.fn(async () => [{ stem: 'a', timestamp: '1', png_read_url: 'https://example.invalid/a.png' }]),
    getImageUrl: jest.fn(async () => ({ url: 'https://example.invalid/a' })),
  } as any;
  const { result, rerender } = renderHook(({ colour }) => useLabelExamples(service, 'cells', colour), { initialProps: { colour: '#e69f00' } });
  const masks = () => (result.current.status === 'ready' ? result.current.examples.map((e) => e.maskUrl) : result.current.status);
  await waitFor(() => expect(masks()).toEqual(['tinted #e69f00']));
  rerender({ colour: '#123456' });
  await waitFor(() => expect(masks()).toEqual(['tinted #123456']));
  expect(service.getLabelExampleUrls).toHaveBeenCalledTimes(1);
  global.Image = RealImage;
});
