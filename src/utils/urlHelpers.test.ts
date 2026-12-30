import { HYPHA_SERVER_URL } from '../config/hypha';
import { downloadAddress, isLargeFile, readAddress } from './urlHelpers';

const MB = 1024 * 1024;
const FILE = 'https://hypha.example.org/zoo/artifacts/a-model/files/weights.pt';

test.each([
  ['a small file', FILE, 10 * MB - 1, FILE],
  ['a file of unknown size', FILE, undefined, FILE],
  ['a large file', FILE, 10 * MB, `${FILE}?use_proxy=false`],
  ['a large file of a draft', `${FILE}?version=stage`, 900 * MB, `${FILE}?version=stage&use_proxy=false`],
])('the address to download %s', (_, url, size, expected) => {
  expect(downloadAddress(url, size)).toBe(expected);
  expect(isLargeFile(size)).toBe(expected !== url);
});

describe('the address of a file that is read without knowing its size', () => {
  const FOLDER = `${HYPHA_SERVER_URL}/zoo/artifacts/a-model/files/tests/`;
  const listing = jest.fn();
  beforeEach(() => { listing.mockReset(); global.fetch = listing as any; });
  const lists = (files: unknown, ok = true) => listing.mockResolvedValue({ ok, json: async () => files });

  test.each([
    ['large', 50 * MB, `${FOLDER}out put.npy?use_proxy=false`],
    ['small', 50, `${FOLDER}out put.npy?use_proxy=true`],
  ])('%s', async (_, size, expected) => {
    lists([{ name: 'in.npy', size: 900 * MB }, { name: 'out put.npy', size }].reverse());
    expect(await readAddress(`${FOLDER}out put.npy?use_proxy=true`)).toBe(expected);
    expect(listing).toHaveBeenCalledWith(FOLDER);
  });

  test('it stays when the server does not say', async () => {
    const url = `${FOLDER}out.npy?use_proxy=true`;
    lists([{ name: 'in.npy', size: 900 * MB }]);
    expect(await readAddress(url)).toBe(url);
    lists({ detail: 'no' }, false);
    expect(await readAddress(url)).toBe(url);
    listing.mockRejectedValue(new Error('no connection'));
    expect(await readAddress(url)).toBe(url);
  });

  test('it stays for a file elsewhere, and nobody is asked', async () => {
    const url = 'https://zenodo.org/records/1/files/out.npy';
    expect(await readAddress(url)).toBe(url);
    expect(listing).not.toHaveBeenCalled();
  });
});
