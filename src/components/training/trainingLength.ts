/**
 * HOW LONG to train, as a choice a biologist can make.
 *
 * A click-through found the run form showing seven raw hyperparameters with no
 * fold: learning rate 0.00001, validation fraction, samples per epoch, objects
 * per batch, patch size, batch size, epochs. Six of the seven are things only
 * someone who already trains models has an opinion about, and the seventh,
 * epochs, is the one everyone has an opinion about and nobody states in epochs.
 *
 * So epochs gets a front end: three named lengths, with the epoch count shown
 * beside each so the mapping is visible rather than hidden. Everything else
 * moved under "Advanced" at its existing default.
 *
 * THE NUMBERS ARE EPOCH COUNTS, NOT QUALITY CLAIMS. "Standard" does not mean
 * "this will be good"; it means 20 epochs. The info text says so, because a
 * label that implies a result the page cannot promise is worse than a number.
 * 5 is the trainer's own default for `n_epochs`, which is why Short is 5 and
 * not something rounder.
 */

export interface TrainingLengthOption {
  id: 'short' | 'standard' | 'long';
  /** What the user reads. */
  label: string;
  /** The `n_epochs` value this writes. */
  epochs: number;
  /** One line, behind the info button. */
  about: string;
}

export const TRAINING_LENGTHS: TrainingLengthOption[] = [
  {
    id: 'short',
    label: 'Short',
    epochs: 5,
    about: 'The trainer’s own default. Quickest way to see whether your annotations train at all.',
  },
  {
    id: 'standard',
    label: 'Standard',
    epochs: 20,
    about: 'Four times the work of a short run, and the usual choice once a short one looks sensible.',
  },
  {
    id: 'long',
    label: 'Long',
    epochs: 50,
    about: 'Ten times the work of a short run. Worth it on a larger set of annotations, not on a handful.',
  },
];

/** The epoch count the form starts at. */
export const DEFAULT_TRAINING_LENGTH =
  TRAINING_LENGTHS.find((l) => l.id === 'standard') ?? TRAINING_LENGTHS[0];

/**
 * Which named length a raw epoch count is, or null for one that is not any of
 * them.
 *
 * Null is a real state, not a fallback: the Advanced fold still holds the epoch
 * field, so a reader can type 7, and the page then shows no length selected and
 * says what the number is. Snapping 7 to "Short" would be the page overruling
 * what it was told.
 */
export function lengthForEpochs(raw: string | number | null | undefined): TrainingLengthOption | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return TRAINING_LENGTHS.find((l) => l.epochs === n) ?? null;
}
