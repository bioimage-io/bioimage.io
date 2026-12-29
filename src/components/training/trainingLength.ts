import { MIN_IMAGES_TO_HOLD_BACK } from './trainingVocabulary';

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
 * A form nobody touched sends none of these: the trainer then decides, and
 * makes at least 500 training steps however few the images are.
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
    about: 'The quickest way to see whether your annotations train at all.',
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

/** The steps a run makes at least when no number of epochs is given. */
export const MIN_TRAINING_STEPS = 500;

/**
 * About how many steps a run of a chosen length makes, counted as the trainer
 * counts. A Cellpose epoch is every training image once. micro-SAM draws crops,
 * at least 100 an epoch. Without validation images the trainer first takes a
 * fifth away, from 10 images on.
 */
export function estimatedSteps(run: {
  backend: string;
  epochs: number;
  trainImages: number;
  validationImages: number;
  /** The page shows the number at 1 only, see there. */
  batchSize: number;
  samplesPerEpoch: number;
}): number {
  const { backend, epochs, trainImages, validationImages, batchSize, samplesPerEpoch } = run;
  const images =
    validationImages > 0 || trainImages < MIN_IMAGES_TO_HOLD_BACK
      ? trainImages
      : trainImages - Math.round(trainImages * 0.2);
  const perEpoch = backend === 'cellpose' ? images : samplesPerEpoch || Math.max(100, images);
  return epochs * Math.ceil(perEpoch / Math.max(1, batchSize));
}
