import { bytesToSend } from './packageFile';

/** jsdom's Blob has no arrayBuffer(). */
const hex = (blob: Blob) => new Promise<string>((resolve) => {
  const reader = new FileReader();
  reader.onload = () => resolve(Buffer.from(reader.result as ArrayBuffer).toString('hex'));
  reader.readAsArrayBuffer(blob);
});
const hexOf = (text: string) => Buffer.from(text).toString('hex');
const zipped = (bytes: number[]) => ({ async: async () => new Uint8Array(bytes) });

it('sends the text on the page for an edited file, wherever it came from', async () => {
  for (const source of [{ handle: zipped([1]) }, { file: new Blob(['old']) }]) {
    expect(await hex(await bytesToSend({ name: 'a.md', content: 'new', edited: true, ...source }))).toBe(hexOf('new'));
    expect((await bytesToSend({ name: 'a.md', content: '', edited: true, ...source })).size).toBe(0);
  }
});

it('sends any other file as it was given, not as it was read for the editor', async () => {
  const file = new Blob([new Uint8Array([0xe9])]);
  expect(await bytesToSend({ name: 'a.txt', content: '\ufffd', file })).toBe(file);
  expect(await hex(await bytesToSend({ name: 'a.txt', content: '\ufffd', handle: zipped([0xe9]) }))).toBe('e9');
  expect((await bytesToSend({ name: 'a.txt', handle: zipped([]) })).size).toBe(0);
});

it('never falls back to the old file when an edited text is gone', async () => {
  await expect(bytesToSend({ name: 'a.md', edited: true, file: new Blob(['old']) })).rejects.toThrow('a.md');
  await expect(bytesToSend({ name: 'a.md' })).rejects.toThrow('nothing to upload');
});
