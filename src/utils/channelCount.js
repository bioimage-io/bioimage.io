import { parseAxes } from './imgProcess';
import { getMinShape, getStepShape } from './modelRun';

/**
 * What to say when an image does not have the number of channels that the model takes, or null when it does.
 * `shape` is the shape of the image in the order of the model's axes.
 *
 * What belongs in each channel depends on the model, so none is made up here and none is left out: a wrong channel
 * gives a wrong result that looks like a right one.
 */
export const channelCountProblem = (input, shape) => {
  const at = parseAxes(input).indexOf('c');
  if (at < 0) return null;
  const has = shape[at];
  const takes = getMinShape(input)?.[at];
  // The older way to write a model down can allow for more channels, in steps.
  const step = getStepShape(input)?.[at];
  if (!takes || has === takes || (step > 0 && has > takes && (has - takes) % step === 0)) return null;
  return `This image has ${has} channel${has === 1 ? '' : 's'} and the model takes ${takes}. Please see the model's description for how to prepare the image.`;
};
