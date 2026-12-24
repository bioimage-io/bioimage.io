import { LONGEST_WORD, shortenWords } from './shortenWords';

it('leaves a text of ordinary words alone', () => {
  const text = 'Uploading checkpoint.pth... 72%';
  expect(shortenWords(text)).toBe(text);
});

it('shortens a long file name in the middle and nothing else', () => {
  const short = shortenWords('Uploading nuclei-segmentation-unet-2d-boundary-epoch-10.pth... 72%');
  expect(short).toMatch(/^Uploading nuclei\S*…\S*10\.pth\.\.\. 72%$/);
  expect(Math.max(...short.split(' ').map((word) => word.length))).toBe(LONGEST_WORD);
});

it('keeps two names apart that differ at the end', () => {
  const name = (epoch: number) => shortenWords(`nuclei-segmentation-unet-2d-boundary-epoch-${epoch}.pth`);
  expect(name(10)).not.toBe(name(20));
});
