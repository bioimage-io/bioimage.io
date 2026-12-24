/** Fits the narrowest place a status line has on the edit page, about 220 px. */
export const LONGEST_WORD = 24;

/**
 * The text with its long words shortened in the middle, so that a line of it can always wrap.
 *
 * It is there for file names, which can be long and have no space to wrap at. Their end is kept,
 * since that is what tells `model-epoch-10.pth` from `model-epoch-20.pth`.
 */
export const shortenWords = (text: string, longest: number = LONGEST_WORD): string =>
  text.replace(/\S+/g, (word) => {
    if (word.length <= longest) return word;
    const end = Math.floor((longest - 1) * 0.6);
    return `${word.slice(0, longest - 1 - end)}…${word.slice(-end)}`;
  });
