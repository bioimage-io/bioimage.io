import { MAX_PREVIEW_BYTES, previewContent, storedFileProblem, waitingMessage, wholePercent } from './editPageUpload';

/** A File that records whether anyone read it, and can claim any size without holding it. */
const fakeFile = (size: number) => {
  const file = {
    size,
    text: jest.fn().mockResolvedValue('hello'),
    arrayBuffer: jest.fn().mockResolvedValue(new ArrayBuffer(4)),
  };
  return file as typeof file & File;
};

describe('previewContent', () => {
  it('never reads a weights file, which is what crashed the tab', async () => {
    const file = fakeFile(1218485102);
    expect(await previewContent(file, 'other')).toEqual({ type: 'size-only', fileSize: 1218485102 });
    expect(file.text).not.toHaveBeenCalled();
    expect(file.arrayBuffer).not.toHaveBeenCalled();
  });

  it('does not read an oversized file either, whatever its extension says', async () => {
    for (const kind of ['text', 'image'] as const) {
      const file = fakeFile(MAX_PREVIEW_BYTES + 1);
      expect(await previewContent(file, kind)).toEqual({ type: 'size-only', fileSize: file.size });
      expect(file.text).not.toHaveBeenCalled();
      expect(file.arrayBuffer).not.toHaveBeenCalled();
    }
  });

  it('keeps text as text and an image as bytes, so both can be shown', async () => {
    expect(await previewContent(fakeFile(5), 'text')).toBe('hello');
    expect(await previewContent(fakeFile(4), 'image')).toBeInstanceOf(ArrayBuffer);
  });
});

describe('storedFileProblem', () => {
  it('is silent only when the file is there at the size that was sent', () => {
    expect(storedFileProblem([{ name: 'a.pth', size: 10 }], 'a.pth', 10)).toBeNull();
  });
  it('names a file the server does not list', () => {
    expect(storedFileProblem([{ name: 'b.pth', size: 10 }], 'a.pth', 10)).toMatch(/does not list it/);
  });
  it('names a file that arrived cut short', () => {
    expect(storedFileProblem([{ name: 'a.pth', size: 7 }], 'a.pth', 10)).toMatch(/7 of 10 bytes/);
  });
});

describe('wholePercent', () => {
  it('reports each whole percentage once', () => {
    const seen: number[] = [];
    const report = wholePercent((p) => seen.push(p));
    [0, 0.4, 0.9, 1.1, 1.8, 100, 100].forEach(report);
    expect(seen).toEqual([0, 1, 100]);
  });
});

describe('waitingMessage', () => {
  it('says it goes on by itself, and tells offline from a server problem', () => {
    expect(waitingMessage('w.pth', 40, 4000, false)).toMatch(/paused at 40%.*offline.*by itself/i);
    expect(waitingMessage('w.pth', 40, 4000, true)).toMatch(/paused at 40%.*again in 4s/i);
  });
});
