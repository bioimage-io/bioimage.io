import { act, renderHook, waitFor } from '@testing-library/react';
import { useLabelExamples } from './useLabelExamples';

const mockClosed: string[] = [];
const mockOpen: { fail: boolean } = { fail: false };
jest.mock('../../colab/imageSource', () => ({
  openImageSource: async () => {
    if (mockOpen.fail) throw new Error('no network');
    return { displayUrl: async () => 'blob:image', close: () => { mockClosed.push('image'); } };
  },
}));
jest.mock('../../colab/LabelOverlayPreview', () => ({ tintInstanceMask: () => 'tinted' }));

const RealImage = global.Image;
let arrive: Array<() => void> = [];
beforeEach(() => {
  arrive = [];
  mockClosed.length = 0;
  mockOpen.fail = false;
  global.Image = class { onload?: () => void; set src(_v: string) { arrive.push(() => this.onload?.()); } } as any;
});
afterEach(() => { global.Image = RealImage; });

const makeService = () => {
  const asked: string[] = [];
  return {
    asked,
    getLabelExampleUrls: async (label: string) => { asked.push(label); return [{ stem: label, timestamp: '1', png_read_url: 'https://example.invalid/m.png' }]; },
    getImageUrl: async () => ({ url: 'https://example.invalid/i' }),
  } as any;
};
const open = (service: any) => renderHook(({ s, label }) => useLabelExamples(s, label, '#e69f00'), { initialProps: { s: service, label: 'cells' } });
const first = (state: any) => (state.status === 'ready' ? [state.examples[0].stem, !!state.examples[0].loading, state.examples[0].maskUrl] : state.status);
const load = async () => { await waitFor(() => expect(arrive.length).toBe(1)); await act(async () => { arrive.splice(0).forEach((f) => f()); }); };

it('says that an example is loading until its pictures are there', async () => {
  const { result } = open(makeService());
  await waitFor(() => expect(first(result.current)).toEqual(['cells', true, null]));
  await load();
  await waitFor(() => expect(first(result.current)).toEqual(['cells', false, 'tinted']));
});

it('shows the examples of a label again at once, and lets go of them with the service', async () => {
  const service = makeService();
  const { result, rerender, unmount } = open(service);
  await load();
  rerender({ s: service, label: 'nuclei' });
  await load();
  rerender({ s: service, label: 'cells' });
  expect(first(result.current)).toEqual(['cells', false, 'tinted']);
  expect(service.asked).toEqual(['cells', 'nuclei']);
  expect(mockClosed).toEqual([]);

  const other = makeService();
  rerender({ s: other, label: 'cells' });
  expect(mockClosed).toHaveLength(2);
  await load();
  expect(other.asked).toEqual(['cells']);
  unmount();
  expect(mockClosed).toHaveLength(3);
});

it('reads a label again when a picture was missing', async () => {
  const service = makeService();
  mockOpen.fail = true;
  const { result, rerender } = open(service);
  await load();
  await waitFor(() => expect(first(result.current)).toEqual(['cells', false, 'tinted']));
  mockOpen.fail = false;
  rerender({ s: service, label: 'nuclei' });
  await load();
  rerender({ s: service, label: 'cells' });
  await load();
  expect(service.asked).toEqual(['cells', 'nuclei', 'cells']);
});

it('reads a label again after a while, because the links to its pictures expire', async () => {
  const service = makeService();
  const { result, rerender } = open(service);
  await load();
  rerender({ s: service, label: 'nuclei' });
  await load();
  const later = Date.now() + 21 * 60 * 1000;
  const clock = jest.spyOn(Date, 'now').mockImplementation(() => later);
  rerender({ s: service, label: 'cells' });
  await load();
  clock.mockRestore();
  expect(service.asked).toEqual(['cells', 'nuclei', 'cells']);
  expect(mockClosed).toHaveLength(1);
  await waitFor(() => expect(first(result.current)).toEqual(['cells', false, 'tinted']));
});

it('asks again for a label that had no examples', async () => {
  const service = makeService();
  service.getLabelExampleUrls = jest.fn(async () => []);
  const { result, rerender } = open(service);
  await waitFor(() => expect(result.current.status).toBe('ready'));
  rerender({ s: service, label: 'nuclei' });
  await waitFor(() => expect(result.current).toMatchObject({ status: 'ready', label: 'nuclei' }));
  rerender({ s: service, label: 'cells' });
  await waitFor(() => expect(service.getLabelExampleUrls).toHaveBeenCalledTimes(3));
});
