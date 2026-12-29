import * as tf from '@tensorflow/tfjs-core';
import { channelCountProblem } from './channelCount';
import { inferImgAxesViaSpec, processForShow } from './imgProcess';
import { createInputPadder } from './modelRun';

const c = (n) => ({ type: 'channel', channel_names: Array.from({ length: n }, (_, i) => `c${i}`) });
const y = { type: 'space', id: 'y', size: 2 };
const x = { type: 'space', id: 'x', size: 2 };
const b = { type: 'batch' };
const older = (channels, step) => ({ axes: 'bcyx', shape: { min: [1, channels, 2, 2], step: [0, step, 1, 1] } });

test.each([
  ['one of two', { axes: [b, c(2), y, x] }, [1, 1, 2, 2], 'This image has 1 channel and the model takes 2.'],
  ['one of three', { axes: [b, c(3), y, x] }, [1, 1, 2, 2], 'This image has 1 channel and the model takes 3.'],
  ['two of three', { axes: [b, c(3), y, x] }, [1, 2, 2, 2], 'This image has 2 channels and the model takes 3.'],
  ['one of three, at the end', { axes: [b, y, x, c(3)] }, [1, 2, 2, 1], 'This image has 1 channel and the model takes 3.'],
  ['one of three, no batch', { axes: [c(3), y, x] }, [1, 2, 2], 'This image has 1 channel and the model takes 3.'],
  ['a colour image for one channel', { axes: [b, c(1), y, x] }, [1, 3, 2, 2], 'This image has 3 channels and the model takes 1.'],
  ['one of three, the older way', older(3, 0), [1, 1, 2, 2], 'This image has 1 channel and the model takes 3.'],
  ['one of three, the older way as a list', { axes: 'bcyx', shape: [1, 3, 2, 2] }, [1, 1, 2, 2], 'This image has 1 channel and the model takes 3.'],
])('an image is not sent with %s', (_, input, shape, says) => {
  expect(channelCountProblem(input, shape)).toBe(`${says} Please see the model's description for how to prepare the image.`);
});

test.each([
  ['as many channels as the model takes', { axes: [b, c(3), y, x] }, [1, 3, 2, 2]],
  ['a model without channels', { axes: [b, y, x] }, [1, 2, 2]],
  ['the older way', older(3, 0), [1, 3, 2, 2]],
  ['the older way, more channels allowed', older(1, 1), [1, 4, 2, 2]],
])('an image is sent with %s', (_, input, shape) => expect(channelCountProblem(input, shape)).toBeNull());

test('the padder makes up no channels, and takes none from the result', () => {
  const padder = createInputPadder({ axes: [b, c(3), y, x] });
  const [sent, pad] = padder.pad(tf.zeros([1, 1, 1, 1]));
  expect(sent.shape).toEqual([1, 1, 2, 2]);
  expect(padder.crop(tf.zeros([1, 3, 2, 2]), pad).shape).toEqual([1, 3, 1, 1]);
});

test('the sample of a model without a batch is one image with its channels, not an image for each', () => {
  const input = [c(3), y, x];
  const sample = tf.zeros([3, 40, 50]);
  sample._rdtype = 'float32';
  const axes = inferImgAxesViaSpec(sample.shape, input);
  expect(axes).toBe('cyx');
  expect(processForShow(sample, axes).map((shown) => shown._rshape)).toEqual([[3, 40, 50]]);
  // With a batch that the model does not name.
  expect(inferImgAxesViaSpec([1, 3, 40, 50], input)).toBe('bcyx');
});
