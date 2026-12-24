import type { DatasetIndex, ImageUrl } from '../colab/brokerApi';
import { imageUrlWhenHere, nextImage } from './waitingImage';

const HERE: ImageUrl = { stem: 'a', kind: 'file', read_url: 'https://example.invalid/a' };
const waits = (online = true): ImageUrl => ({ stem: 'a', kind: 'pending', online });

/** Answers in turn, the last one again and again. */
const service = (answers: ImageUrl[], online = true) => {
  const left = [...answers];
  return {
    getImageUrl: jest.fn(async () => (left.length > 1 ? left.shift()! : left[0])),
    requestPendingImage: jest.fn(async () => ({ state: 'pending' as const, online })),
  };
};
const open = (s: ReturnType<typeof service>, over: Partial<Parameters<typeof imageUrlWhenHere>[2]> = {}) => {
  const onWaiting = jest.fn();
  const got = imageUrlWhenHere(s, 'a', {
    isManager: () => false, signal: new AbortController().signal, onWaiting, pollMs: 1, giveUpMs: 1000, ...over,
  });
  return { got, onWaiting };
};

it('asks nobody for an image that is there', async () => {
  const s = service([HERE]);
  const { got, onWaiting } = open(s);
  expect(await got).toBe(HERE);
  expect(s.requestPendingImage).not.toHaveBeenCalled();
  expect(onWaiting).not.toHaveBeenCalled();
});

it('asks once for an image that waits, says so once, and opens it when it is there', async () => {
  const s = service([waits(), waits(), waits(), HERE]);
  const { got, onWaiting } = open(s);
  expect(await got).toBe(HERE);
  expect(s.requestPendingImage).toHaveBeenCalledTimes(1);
  expect(onWaiting).toHaveBeenCalledTimes(1);
});

it.each([
  ['at once', [waits(false)], true, 0],
  ['when the request finds nobody', [waits()], false, 1],
  ['when the provider leaves meanwhile', [waits(), waits(), waits(false)], true, 1],
])('says that the computer is not connected, %s', async (_when, answers, online, asked) => {
  const s = service(answers, online);
  await expect(open(s).got).rejects.toMatchObject({ reason: 'offline', message: expect.stringMatching(/provider's computer, which is not connected now/) });
  expect(s.requestPendingImage).toHaveBeenCalledTimes(asked);
  await expect(open(service(answers, online), { isManager: () => true }).got).rejects.toMatchObject({ message: expect.stringMatching(/^This image is not uploaded yet\. Mount the folder again/) });
});

it('waits on through a fault that passes, and reports one that stays', async () => {
  const s = service([waits(), HERE]);
  s.getImageUrl.mockImplementationOnce(async () => waits()).mockImplementationOnce(async () => { throw new Error("Image 'a' is not in dataset"); });
  expect(await open(s).got).toBe(HERE);
  const broken = service([waits()]);
  broken.getImageUrl.mockImplementationOnce(async () => waits()).mockImplementation(async () => { throw new Error('storage is down'); });
  await expect(open(broken, { giveUpMs: 5 }).got).rejects.toThrow('storage is down');
});

it('says so when the user waits for too many already, and passes any other refusal on', async () => {
  const refusing = (message: string) => {
    const s = service([waits()]);
    s.requestPendingImage.mockImplementation(async () => { throw new Error(message); });
    return open(s).got;
  };
  await expect(refusing('ValueError: too_many_requests: you are waiting for 5 images')).rejects.toMatchObject({
    reason: 'busy', message: 'You are waiting for several images already. Try again when one of them has arrived.',
  });
  await expect(refusing('PermissionError: no')).rejects.toThrow('PermissionError: no');
});

it('stops when the image does not come, and when the user stops', async () => {
  await expect(open(service([waits()]), { giveUpMs: 5 }).got).rejects.toMatchObject({ reason: 'late' });
  const stop = new AbortController();
  const { got } = open(service([waits()]), { signal: stop.signal, pollMs: 60_000 });
  setTimeout(() => stop.abort(), 5);
  await expect(got).rejects.toMatchObject({ reason: 'stopped' });
});

describe('the next image', () => {
  const index = (over: Partial<DatasetIndex>): DatasetIndex => ({
    images: [{ stem: 'a' }, { stem: 'b' }], embeddings: {}, labels: [], my_annotations: {}, role: 'annotator', ...over,
  });
  const next = (over: Partial<DatasetIndex>, random = 0) => nextImage(index(over), 'cells', () => random);
  const mine = (...stems: string[]) => ({ cells: Object.fromEntries(stems.map((s) => [s, { latest_ts: '1' }])) });
  const w = [{ stem: 'off', online: false }, { stem: 'on', online: true }];

  it('is an uploaded one first, then a waiting one on a connected computer', () => {
    expect(next({ pending_images: w }, 0.99)).toEqual({ stem: 'b' });
    expect(next({ pending_images: w, my_annotations: mine('a', 'b') })).toEqual({ stem: 'on' });
    expect(next({ pending_images: w, images: [] })).toEqual({ stem: 'on' });
  });

  it('is none, and says why', () => {
    const offline = [{ stem: 'off', online: false }];
    expect(next({ images: [] })).toMatchObject({ none: 'empty', message: 'This dataset has no images yet.' });
    expect(next({ my_annotations: mine('a', 'b') })).toMatchObject({ none: 'done', total: 2, message: 'You have annotated all 2 images for "cells".' });
    expect(next({ images: [], pending_images: offline })).toMatchObject({
      none: 'waiting', message: "1 image is on the provider's computer, not uploaded yet. It is not connected now.",
    });
    expect(next({ my_annotations: mine('a', 'b'), pending_images: offline })).toMatchObject({
      none: 'waiting', message: 'You have annotated every uploaded image for "cells". 1 image is on the provider\'s computer, not uploaded yet. It is not connected now.',
    });
  });

  it('tells a visitor how many wait, without names', () => {
    expect(next({ images: [], pending_count: 3 })).toMatchObject({ message: "3 images are on the provider's computer, not uploaded yet. Log in to open them." });
  });

  it('is the same as before with a broker that knows no waiting images', () => {
    expect(next({}, 0.5)).toEqual({ stem: 'b' });
  });
});
