import { BEAT_MS, shareWaitingImages, startTicker } from './waitingImages';
import { holdFolder, onUploaded, releaseFolder, setWaiting, uploadFromFolder, useMountedFolder } from '../../store/mountedFolder';

const mockPending = jest.fn();
const mockManifest = jest.fn();
jest.mock('./brokerApi', () => ({
  syncPendingImages: (...a: unknown[]) => mockPending(...a),
  syncImageManifest: (...a: unknown[]) => mockManifest(...a),
}));

const ID = 'bioimage-io/annotation-abc';
const SERVER = {};
const upload = jest.fn();
const images = ['a', 'b', 'c'].map((stem) => ({ stem, format: 'png' }));
/** The names of each call, with null for "no change". */
const lists = () => mockPending.mock.calls.map((c) => c[3]);
const beats = async (n = 1) => {
  for (let i = 0; i < n; i += 1) {
    jest.advanceTimersByTime(BEAT_MS);
    for (let k = 0; k < 20; k += 1) await Promise.resolve();
  }
};
const settle = () => beats(0).then(async () => { for (let k = 0; k < 20; k += 1) await Promise.resolve(); });

let stop: () => void = () => {};
beforeEach(() => {
  jest.useFakeTimers();
  mockPending.mockResolvedValue({ requested: [], resend: false });
  mockManifest.mockResolvedValue({});
  upload.mockImplementation(async (name: string) => ({ name: name.replace('.png', '.tif'), uploaded: true }));
  holdFolder({ artifactId: ID, name: 'plate', service: { upload_image: upload }, images });
  setWaiting(ID, images);
  jest.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(async () => {
  stop();
  await settle();
  releaseFolder();
  jest.useRealTimers();
});

it('sends the names once, then only says it is still here', async () => {
  stop = shareWaitingImages(SERVER, ID);
  await settle();
  expect(useMountedFolder.getState().shared).toBe(true);
  await beats(2);
  expect(lists()).toEqual([['a', 'b', 'c'], null, null]);
  expect(upload).not.toHaveBeenCalled();
});

it('uploads exactly what somebody opened, and takes it off the list', async () => {
  const seen: string[] = [];
  const off = onUploaded((i) => seen.push(i.name));
  mockPending.mockResolvedValueOnce({ requested: ['b'], resend: false });
  stop = shareWaitingImages(SERVER, ID);
  await settle();
  expect(upload.mock.calls).toEqual([['b.png']]);
  expect(mockManifest).toHaveBeenCalledTimes(1);
  expect(seen).toEqual(['b.tif']);
  await beats();
  expect(lists()).toEqual([['a', 'b', 'c'], ['a', 'c']]);
  off();
});

it('uploads nothing that this page did not list', async () => {
  mockPending.mockResolvedValue({ requested: ['../secret', 'z'], resend: false });
  stop = shareWaitingImages(SERVER, ID);
  await beats(2);
  expect(mockPending).toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
});

it('uploads one image once, for the provider and an annotator at the same time', async () => {
  let done: (v: unknown) => void = () => {};
  upload.mockReturnValue(new Promise((r) => { done = r; }));
  mockPending.mockResolvedValue({ requested: ['a'], resend: false });
  const here = uploadFromFolder(ID, images[0]);
  stop = shareWaitingImages(SERVER, ID);
  await beats(3);
  // It says it is still here while the upload runs.
  expect(mockPending.mock.calls.length).toBeGreaterThan(2);
  done({ name: 'a.tif', uploaded: true });
  await here;
  await settle();
  expect(upload).toHaveBeenCalledTimes(1);
});

it.each([
  ['throws', () => upload.mockRejectedValue(new Error('connection lost'))],
  // What the service in the kernel answers for a file it cannot read or send.
  ['answers that it failed', () => upload.mockResolvedValue({ name: 'a.tif', uploaded: false, error: 'cannot read' })],
])('keeps an image waiting when the upload %s, and leaves it alone for a while', async (_how, fail) => {
  fail();
  const seen = jest.fn();
  const off = onUploaded(seen);
  mockPending.mockResolvedValue({ requested: ['a'], resend: false });
  stop = shareWaitingImages(SERVER, ID);
  await beats(3);
  expect(upload).toHaveBeenCalledTimes(1);
  expect(seen).not.toHaveBeenCalled();
  expect(useMountedFolder.getState().waiting).toHaveLength(3);
  // Still on the list, so it can be asked for again, and is tried again later.
  expect(lists().filter(Boolean)).toEqual([['a', 'b', 'c']]);
  await beats(8);
  expect(upload).toHaveBeenCalledTimes(2);
  off();
});

it('leaves out a name the service refuses, and sends the others', async () => {
  const odd = ['', 'a/b', 'a\\b', 'tab\there', '..', ' ', '\u00a0', ' . ', 'x'.repeat(201)];
  setWaiting(ID, [...odd.map((stem) => ({ stem, format: 'png' })), ...images]);
  stop = shareWaitingImages(SERVER, ID);
  await settle();
  expect(lists()).toEqual([['a', 'b', 'c']]);
});

it('sends the list again when the service forgot it', async () => {
  mockPending.mockResolvedValueOnce({ requested: [], resend: false }).mockResolvedValueOnce({ requested: [], resend: true });
  stop = shareWaitingImages(SERVER, ID);
  await settle();
  await beats(2);
  expect(lists()).toEqual([['a', 'b', 'c'], null, ['a', 'b', 'c']]);
});

it('pauses after an error, then sends the list again', async () => {
  mockPending.mockRejectedValueOnce(new Error('connection lost'));
  stop = shareWaitingImages(SERVER, ID);
  await settle();
  await beats(3);
  expect(lists()).toEqual([['a', 'b', 'c']]);
  await beats();
  expect(lists()).toEqual([['a', 'b', 'c'], ['a', 'b', 'c']]);
});

it('ends with an empty list', async () => {
  stop = shareWaitingImages(SERVER, ID);
  await settle();
  stop();
  await settle();
  expect(lists()).toEqual([['a', 'b', 'c'], []]);
  expect(useMountedFolder.getState().shared).toBe(false);
  await beats(3);
  expect(mockPending).toHaveBeenCalledTimes(2);
});

it('gives up at once on a service without this call', async () => {
  mockPending.mockResolvedValue(null);
  stop = shareWaitingImages(SERVER, ID);
  await beats(3);
  stop();
  await settle();
  expect(mockPending).toHaveBeenCalledTimes(1);
  expect(useMountedFolder.getState().shared).toBe(false);
});

it('waits until the images of the dataset are known', async () => {
  holdFolder({ artifactId: ID, name: 'plate', service: { upload_image: upload }, images });
  stop = shareWaitingImages(SERVER, ID);
  await beats();
  expect(mockPending).not.toHaveBeenCalled();
  setWaiting(ID, images.slice(1));
  await beats();
  expect(lists()).toEqual([['b', 'c']]);
});

it('ticks from a worker where there is one, and ends it', () => {
  const terminate = jest.fn();
  const made: any[] = [];
  (global as any).Worker = function FakeWorker(this: any) { this.terminate = terminate; made.push(this); };
  const real = [URL.createObjectURL, URL.revokeObjectURL];
  URL.createObjectURL = () => 'blob:x';
  URL.revokeObjectURL = () => {};
  const fn = jest.fn();
  const end = startTicker(1000, fn);
  jest.advanceTimersByTime(5000);
  expect(fn).not.toHaveBeenCalled();
  made[0].onmessage();
  expect(fn).toHaveBeenCalledTimes(1);
  // A page that forbids such a worker falls back to its own timer.
  made[0].onerror();
  jest.advanceTimersByTime(1000);
  expect(fn).toHaveBeenCalledTimes(2);
  end();
  jest.advanceTimersByTime(5000);
  expect(terminate).toHaveBeenCalled();
  expect(fn).toHaveBeenCalledTimes(2);
  delete (global as any).Worker;
  [URL.createObjectURL, URL.revokeObjectURL] = real as any;
});
