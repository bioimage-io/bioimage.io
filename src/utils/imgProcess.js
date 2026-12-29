/**
 * Functions for image processing.
 * Used in the test run form.
 */

import "@tensorflow/tfjs-backend-cpu";
import * as tf from "@tensorflow/tfjs-core";
import lodash from "lodash";


// Helper functions to handle different RDF format versions
// Parse the axes information for both old and new formats
export const parseAxes = (inputSpec) => {
  if (!inputSpec) return null;

  // Old format: axes is a string like "bczyx"
  if (typeof inputSpec.axes === 'string') {
    return inputSpec.axes;
  }
  
  // New format: axes is an array of objects
  if (Array.isArray(inputSpec.axes)) {
    // Map the array of axis objects to a string representation
    return inputSpec.axes.map(axis => {
      if (axis.type === 'batch') return 'b';
      if (axis.type === 'channel') return 'c';
      if (axis.type === 'space') {
        // Ensure we return a string and handle undefined/null cases explicitly
        return (axis.id && typeof axis.id === 'string') ? axis.id : '';
      }
      return '';
    }).join('');
  }
  
  return '';
};

/**
 * Check if the output is an image (has x and y dimensions)
 * @param {string|Array|Object} axes - Axes specification in either string format or array of objects
 * @returns {boolean} True if axes include both 'x' and 'y'
 */
export const isImg2Img = (axes) => {
  if (!axes) return false;
  
  // Convert axes to string format if it's in the new format
  let axesStr;
  if (typeof axes === 'string') {
    axesStr = axes;
  } else if (Array.isArray(axes)) {
    // Handle array of axis objects
    axesStr = parseAxes({ axes });
  } else if (axes.axes) {
    // Handle object with axes property
    axesStr = parseAxes(axes);
  } else {
    return false;
  }
  
  return axesStr && axesStr.includes('x') && axesStr.includes('y');
};

export function inferImgAxes(shape, order = "bcz") {
  /**
   * Infer the axes of an image.
   *
   * @param {Array} shape Shape of the image.
   * @returns {string} Axes string.
   */
  if (shape.length === 2) {
    return "yx";
  } else if (shape.length <= 5) {
    let minDimIdx = shape.indexOf(Math.min(...shape));
    let lowDimShape = shape.slice(); // Clone the shape array
    lowDimShape.splice(minDimIdx, 1); // Remove the smallest dimension
    let lowDimAxes = inferImgAxes(lowDimShape, order.slice(1));
    const insert = order[0];
    return insertCharAtPosition(lowDimAxes, insert, minDimIdx);
  } else {
    throw new Error(`Image shape [${shape.join(", ")}] is not supported.`);
  }
}

export function inferImgAxesViaSpec(shape, specAxes, fromIJ = false) {
  // Handle both string and array formats for specAxes
  let cleanSpecAxes;
  if (typeof specAxes === 'string') {
    // Already a string, just clean up any "undefined" strings
    cleanSpecAxes = specAxes.replace(/undefined/g, '');
  } else if (Array.isArray(specAxes)) {
    // It's an array of axis objects, parse it first
    cleanSpecAxes = parseAxes({ axes: specAxes });
  } else if (specAxes && specAxes.axes) {
    // It's an object with axes property
    cleanSpecAxes = parseAxes(specAxes);
  } else {
    throw new Error('Invalid specAxes format: expected string or array of axis objects');
  }
  
  let imgAxes;
  if (fromIJ) {
    if (shape.length === 2) {
      imgAxes = "yx";
    } else if (shape.length === 3) {
      imgAxes = "yxc";
    } else if (shape.length === 4) {
      if (cleanSpecAxes.includes("z")) {
        imgAxes = "zyxc";
      } else {
        imgAxes = "cyxb";
      }
    } else {
      throw new Error(`Image shape [${shape.join(", ")}] is not supported.`);
    }
  } else {
    let order = "bcz";
    if (!cleanSpecAxes.includes("c")) {
      order = "bz";
    } else if (shape.length === 3 && !cleanSpecAxes.includes("z") && !cleanSpecAxes.includes("b")) {
      // Only channels are left. Taken for a batch they would become an image each.
      order = "c";
    } else if (!cleanSpecAxes.includes("z")) {
      order = "bc";
    } else if (!cleanSpecAxes.includes("b")) {
      order = "cz";
    }
    imgAxes = inferImgAxes(shape, order);
  }
  return imgAxes;
}


export function insertCharAtPosition(originalString, charToInsert, position) {
  return (
    originalString.substring(0, position) +
    charToInsert +
    originalString.substring(position)
  );
}

function getConstructor(tpstr) {
  /**
Int8Array	int8	int8
Int16Array	int16	int16
Int32Array	int32	int32
Uint8Array	uint8	uint8
Uint16Array	uint16	uint16
Uint32Array	uint32	uint32
Float32Array	float32	float32
Float64Array	float64	float64
   */
  let Constructor;
  if (tpstr == "uint8") {
    Constructor = Uint8Array;
  } else if (tpstr == "int8") {
    Constructor = Int8Array;
  } else if (tpstr == "uint16") {
    Constructor = Uint16Array;
  } else if (tpstr == "int16") {
    Constructor = Int16Array;
  } else if (tpstr == "uint32") {
    Constructor = Uint32Array;
  } else if (tpstr == "int32") {
    Constructor = Int32Array;
  } else if (tpstr == "float32") {
    Constructor = Float32Array;
  } else if (tpstr == "float64") {
    Constructor = Float64Array;
  } else if (tpstr == "bool") {
    Constructor = Uint8Array;
  } else {
    throw new Error("Unsupported dtype: " + tpstr);
  }
  return Constructor;
}

function reverseEndianness(arrayBuffer, bytesPerElement) {
  let uint8Array = new Uint8Array(arrayBuffer);
  for (let i = 0; i < uint8Array.length; i += bytesPerElement) {
    for (let j = i, k = i + bytesPerElement - 1; j < k; j++, k--) {
      [uint8Array[j], uint8Array[k]] = [uint8Array[k], uint8Array[j]];
    }
  }
  return arrayBuffer;
}

export function imjoyToTfjs(arr) {
  // patch for older image.js
  if(arr._rvalue instanceof ArrayBuffer){
    arr._rvalue = new Uint8Array(arr._rvalue)
  }
  let buffer = new ArrayBuffer(arr._rvalue.length);
  let bufferView = new Uint8Array(buffer);
  bufferView.set(arr._rvalue);
  const Constructor = getConstructor(arr._rdtype);
  let tarr = new Constructor(buffer);
  if (arr._rdtype === "bool") {
    // convert 1 to 255
    for (let i = 0; i < tarr.length; i++) {
      if (tarr[i] === 1) {
        tarr[i] = 255;
      }
    }
  }
  const tensor = tf.tensor(Array.from(tarr), arr._rshape);
  tensor._rdtype = arr._rdtype;
  return tensor;
}

export function tfjsToImJoy(tensor, reverseEnd = false, dtype = null) {
  const data = tensor.dataSync();
  if (dtype === null) {
    dtype = tensor._rdtype;
  }
  const Constructor = getConstructor(dtype);
  let casted = new Constructor(data.length);
  for (let i = 0; i < data.length; i++) {
    casted[i] = data[i];
  }
  if (reverseEnd) {
    casted = new Constructor(
      reverseEndianness(casted.buffer, Constructor.BYTES_PER_ELEMENT)
    );
  }
  const value = new Uint8Array(casted.buffer);
  const ijarr = {
    _rtype: "ndarray",
    _rdtype: dtype,
    _rshape: tensor.shape,
    _rvalue: value,
  };
  return ijarr;
}

export function pick(tensor, idxes) {
  const sliceBegin = [];
  for (let i = 0; i < tensor.shape.length; i++) {
    if (idxes[i] === null) {
      sliceBegin.push(0);
    } else {
      sliceBegin.push(idxes[i]);
    }
  }
  const sliceSize = [];
  for (let i = 0; i < tensor.shape.length; i++) {
    if (idxes[i] === null) {
      sliceSize.push(tensor.shape[i]);
    } else {
      sliceSize.push(1);
    }
  }
  const subTensor = tf.slice(tensor, sliceBegin, sliceSize);
  const newShape = [];
  for (let i = 0; i < tensor.shape.length; i++) {
    if (idxes[i] === null) {
      newShape.push(tensor.shape[i]);
    }
  }
  return tf.reshape(subTensor, newShape);
}

export function mapAxes(inputArray, inputAxes, outputAxes) {
  if (inputAxes.length !== inputArray.shape.length) {
    throw new Error(
      `Number of axes ${inputAxes.length} and dimension of input ${inputArray.shape.length} don't match`
    );
  }

  const pickIdxes = [];
  inputAxes.split("").forEach((axName, axIdx) => {
    const axLen = inputArray.shape[axIdx];
    if (!outputAxes.includes(axName)) {
      let pickIdx = 0;
      if ("zyx".includes(axName)) {
        pickIdx = Math.floor(axLen / 2);
      }
      pickIdxes.push(pickIdx);
    } else {
      pickIdxes.push(null);
    }
  });
  let axes = inputAxes.split("").filter((name, idx) => pickIdxes[idx] === null);

  let newArray = pick(inputArray, pickIdxes);

  outputAxes.split("").forEach((axName) => {
    if (!inputAxes.includes(axName)) {
      newArray = tf.reshape(newArray, newArray.shape.concat([1]));
      axes.push(axName);
    }
  });

  const transposeIdxes = [];
  for (let i = 0; i < outputAxes.length; i++) {
    const axName = outputAxes[i];
    const axIdx = axes.indexOf(axName);
    transposeIdxes.push(axIdx);
  }

  newArray = tf.transpose(newArray, transposeIdxes);
  newArray._rdtype = inputArray._rdtype;

  return newArray;
}

export const splitBy = (tensor, by, specAxes) => {
  const byIdx = specAxes.indexOf(by);
  const byLen = tensor.shape[byIdx];
  const splited = [];
  for (let i = 0; i < byLen; i++) {
    const pickIdx = [];
    for (let j = 0; j < tensor.shape.length; j++) {
      if (j === byIdx) {
        pickIdx.push(i);
      } else {
        pickIdx.push(null);
      }
    }
    const subArr = pick(tensor, pickIdx);
    splited.push(subArr);
  }
  return splited;
};

export function splitForShow(tensor, specAxes) {
  if (!specAxes.includes("x") || !specAxes.includes("y")) {
    throw new Error("Unsupported axes: " + specAxes);
  }
  const hasC = specAxes.includes("c");
  const lenC = tensor.shape[specAxes.indexOf("c")];
  const hasZ = specAxes.includes("z");
  const lenZ = tensor.shape[specAxes.indexOf("z")];
  let newImgs = [];
  if (specAxes.length === 2) {
    newImgs.push(tensor);
  } else if (specAxes.length === 3) {
    if (hasC) {
      if (lenC === 3) {
        if (tensor._rdtype === "uint8") {
          newImgs.push(mapAxes(tensor, specAxes, "yxc"));
        } else {
          newImgs.push(mapAxes(tensor, specAxes, "cyx"));
        }
      } else if (lenC === 1) {
        newImgs.push(mapAxes(tensor, specAxes, "yx"));
      } else {
        newImgs.push(mapAxes(tensor, specAxes, "cyx"));
      }
    } else if (hasZ) {
      newImgs.push(mapAxes(tensor, specAxes, "zyx"));
    } else {
      // b, y, x
      newImgs = splitBy(tensor, "b", specAxes);
    }
  } else if (specAxes.length === 4) {
    if (hasC && hasZ) {
      if (lenC == 3) {
        newImgs.push(mapAxes(tensor, specAxes, "zyxc"));
      } else if (lenC == 1) {
        newImgs.push(mapAxes(tensor, specAxes, "zyx"));
      } else if (lenZ == 1) {
        newImgs.push(mapAxes(tensor, specAxes, "cyx"));
      } else {
        // split by c
        splitBy(tensor, "c", specAxes).map((arrs) => {
          const subAxes = specAxes.replace("c", "");
          newImgs = newImgs.concat(splitForShow(arrs, subAxes));
        });
      }
    } else {
      // b,c,y,x or b,z,y,x
      // split by b
      splitBy(tensor, "b", specAxes).map((arrs) => {
        const subAxes = specAxes.replace("b", "");
        newImgs = newImgs.concat(splitForShow(arrs, subAxes));
      });
    }
  } else if (specAxes.length === 5) {
    // b,c,z,y,x
    // split by b
    splitBy(tensor, "b", specAxes).map((arrs) => {
      const subAxes = specAxes.replace("b", "");
      newImgs = newImgs.concat(splitForShow(arrs, subAxes));
    });
  } else {
    throw new Error("Unsupported axes: " + specAxes);
  }
  return newImgs;
}

export function processForShow(tensor, specAxes) {
  /**
    Process the image for showing.
    ImageJ.JS only supports:
      [height, width]
      [height, width, 1]
      [height, width, 3] (will show as RGB image)
      [z-stack, height, width]
      [z-stack, height, width, 1]
      [z-stack, height, width, 3] (will show as a stack of RGB image)
   */
  const isImageOutput = isImg2Img(specAxes);
  let splitedArrs;
  if (isImageOutput) {
    splitedArrs = splitForShow(tensor, parseAxes({ axes: specAxes }));
  } else {
    if (specAxes.length > 2 && specAxes.includes("b")) {
      splitedArrs = splitBy(tensor, "b", specAxes);
    } else {
      splitedArrs = [tensor];
    }
  }
  return splitedArrs.map((arr) => {
    arr._rdtype = tensor._rdtype;
    return tfjsToImJoy(arr);
  });
}

function getNpyDtype(buffer) {
  const headerLength = new DataView(buffer.slice(8, 10)).getUint8(0);
  const hcontents = new TextDecoder("utf-8").decode(
    new Uint8Array(buffer.slice(10, 10 + headerLength))
  );
  const header = JSON.parse(
    hcontents
      .toLowerCase() // True -> true
      .replace(/'/g, '"')
      .replace("(", "[")
      .replace(/,*\),*/g, "]")
  );
  return header.descr;
}

export async function getNpyEndianness(url) {
  // Add cache-busting parameter to prevent service worker caching issues
  const cacheBustUrl = url + (url.includes('?') ? '&' : '?') + '_t=' + Date.now();
  const resp = await fetch(cacheBustUrl, {
    headers: {
      Range: "bytes=0-999",
    },
    cache: 'no-store', // Prevent caching of partial response
  });
  if (!resp.ok) {
    console.error(resp);
    return null;
  }
  const arrayBuffer = await resp.arrayBuffer();
  const npyDtype = getNpyDtype(arrayBuffer);
  return npyDtype[0];
}

export class ImgPadder {
  /**
   * @param fixedAxisMask optional per-axis booleans. A step-0 axis marked true is a FIXED
   *   space axis and is padded to exactly padMin[d]. A step-0 axis NOT marked (v0.4 RDFs put
   *   step 0 on batch and channel too) keeps the tensor's own extent, as it always did.
   */
  constructor(fixedPaddedShape, padMin, padStep, padValue = 0, fixedAxisMask = undefined) {
    this.fixedPaddedShape = fixedPaddedShape;
    this.padMin = padMin;
    this.padStep = padStep;
    this.padValue = padValue;
    this.fixedAxisMask = fixedAxisMask;
  }

  getPaddedShape(shape) {
    let paddedShape = [];
    if (this.fixedPaddedShape) {
      // Explicit shape
      paddedShape = this.fixedPaddedShape;
    } else {
      // Implicit shape
      // infer from the min and step
      const min = this.padMin;
      const step = this.padStep;
      for (let d = 0; d < shape.length; d++) {
        if (step[d] === 0 && this.fixedAxisMask && this.fixedAxisMask[d]) {
          // A FIXED space axis: min[d] is the only extent the model accepts and therefore
          // the only legal padded shape. Pushing shape[d] here made the padder an exact no-op
          // on every fixed axis: an undersized tensor was never padded up, and an oversized
          // one was handed to the model untouched, which is what produced
          // "Input height (N) doesn't match model (256)".
          paddedShape.push(min[d]);
        } else if (step[d] === 0) {
          // Step 0 on a batch or channel axis (the v0.4 convention) is not a size the
          // padder may impose: padding a grayscale image to 3 channels, or splitting an RGB
          // one per channel, would hand the model something the user never supplied.
          paddedShape.push(shape[d]);
        } else {
          const pad = Math.max(
            0,
            Math.ceil((shape[d] - min[d]) / step[d]) * step[d]
          );
          paddedShape.push(pad + min[d]);
        }
      }
    }
    return paddedShape;
  }

  pad(tensor, position = "center") {
    const paddedShape = this.getPaddedShape(tensor.shape);
    const pad = [];
    for (let d = 0; d < tensor.shape.length; d++) {
      if (paddedShape[d] < tensor.shape[d]) {
        // ImgPadder has no `inputSpec` field, so the previous message threw a TypeError of
        // its own while reporting this one, hiding both the shapes and the real cause.
        throw new Error(
          `Cannot pad tensor of shape [${tensor.shape}] to [${paddedShape}]: ` +
            `axis ${d} is larger than the model accepts. Padding cannot shrink an axis, ` +
            `so an oversized input has to be tiled instead.`
        );
      }
      const diff = paddedShape[d] - tensor.shape[d];
      if (position === "center") {
        pad.push([Math.floor(diff / 2), Math.ceil(diff / 2)]);
      } else if (position === "begin") {
        pad.push([0, diff]);
      } else if (position === "end") {
        pad.push([diff, 0]);
      } else {
        throw new Error(`Invalid position: ${position}`);
      }
    }
    const res = tf.pad(tensor, pad, this.padValue);
    res._rdtype = tensor._rdtype;
    return [res, pad];
  }

  crop(tensor, pad, halo = undefined) {
    let res;
    if (halo) {
      res = tf.slice(
        tensor,
        pad.map((p, i) => p[0] + halo[i]),
        tensor.shape.map((s, i) => s - pad[i][0] - pad[i][1] - halo[i] * 2)
      );
    } else {
      res = tf.slice(
        tensor,
        pad.map((p) => p[0]),
        tensor.shape.map((s, i) => s - pad[i][0] - pad[i][1])
      );
    }
    res._rdtype = tensor._rdtype;
    return res;
  }
}

export class ImgTile {
  constructor(starts, ends, indexes) {
    this.starts = starts;
    this.ends = ends;
    this.indexes = indexes;
    this.shape = ends.map((e, i) => e - this.starts[i]);
    this.data = null;
  }

  slice(tensor) {
    this.data = tf.slice(tensor, this.starts, this.shape);
    this.data._rdtype = tensor._rdtype;
  }

  merge(another, axis) {
    const newStarts = this.starts.slice();
    const newEnds = this.ends.slice();
    newEnds[axis] = another.ends[axis];
    const overlap = this.ends[axis] - another.starts[axis];
    if (overlap < 0) {
      throw new Error("Cannot merge tiles with negative overlap.");
    }
    let newData;
    if (this.data === null || another.data === null) {
      newData = null;
    } else {
      if (overlap === 0) {
        newData = tf.concat([this.data, another.data], axis);
      } else {
        const size1 = this.data.shape.slice();
        size1[axis] -= Math.ceil(overlap / 2);
        const starts1 = size1.map(() => 0);
        const firstPart = tf.slice(this.data, starts1, size1);
        const size2 = another.data.shape.slice();
        size2[axis] -= Math.floor(overlap / 2);
        const starts2 = size2.map(() => 0);
        starts2[axis] += Math.floor(overlap / 2);
        const secondPart = tf.slice(another.data, starts2, size2);
        newData = tf.concat([firstPart, secondPart], axis);
      }
      newData._rdtype = this.data._rdtype;
    }
    const newTile = new ImgTile(newStarts, newEnds, this.indexes);
    newTile.data = newData;
    return newTile;
  }

  mergeMean(another) {
    const newStarts = this.starts.slice();
    const newEnds = this.ends.slice();
    const newData = tf.add(this.data, another.data).div(2);
    newData._rdtype = this.data._rdtype;
    const newTile = new ImgTile(newStarts, newEnds, this.indexes);
    newTile.data = newData;
    return newTile;
  }
}

const cartesian = (...a) =>
  a.reduce((a, b) => a.flatMap((d) => b.map((e) => [d, e].flat())));

export class ImgTiler {
  constructor(imgShape, tileShape, overlap = undefined) {
    this.imgShape = imgShape;
    this.tileShape = tileShape;
    if (overlap === undefined) {
      overlap = tileShape.map(() => 0);
    }
    this.overlap = overlap;
  }

  getNTiles() {
    const overlap = this.overlap;
    const tileShape = this.tileShape;
    const imgShape = this.imgShape;
    // The fewest tiles whose last one still reaches the image edge: tile i starts at
    // i * (s - overlap), so n tiles cover (n - 1) * (s - overlap) + s pixels. The old
    // ceil(img / (s - overlap)) added a redundant tile whenever the image was longer than
    // s - overlap, e.g. 2 tiles for an image no larger than one tile.
    const nTiles = tileShape.map((s, i) => {
      const stride = s - overlap[i];
      if (stride <= 0) {
        throw new Error(
          `Tile overlap (${overlap[i]}) must be smaller than the tile size (${s}) on axis ${i}.`
        );
      }
      return Math.max(1, Math.ceil((imgShape[i] - overlap[i]) / stride));
    });
    return nTiles;
  }

  getTiles() {
    const overlap = this.overlap;
    const tileShape = this.tileShape;
    const imgShape = this.imgShape;
    const nTiles = this.getNTiles();
    const tileIndexes = cartesian(
      ...nTiles.map((n) => Array.from(Array(n).keys()))
    );
    const starts = tileIndexes.map((idx) => {
      return idx.map((i, j) => {
        return i * (tileShape[j] - overlap[j]);
      });
    });
    const ends = starts.map((s) => {
      return s.map((v, i) => {
        return Math.min(v + tileShape[i], imgShape[i]);
      });
    });
    const tiles = starts.map((s, i) => {
      return new ImgTile(s, ends[i], tileIndexes[i]);
    });
    return tiles;
  }
}

export class TileMerger {
  constructor(imgShape) {
    this.imgShape = imgShape;
  }

  mergeTiles(tiles) {
    for (let d = 0; d < this.imgShape.length; d++) {
      const newTiles = [];
      const key = (t) => {
        const res = [];
        t.indexes.map((idx, j) => {
          if (j !== d) {
            res.push(idx);
          }
        });
        return res.join("-");
      };
      const groups = lodash.groupBy(tiles, key);
      for (let k in groups) {
        const v = groups[k];
        v.sort((a, b) => a.indexes[d] - b.indexes[d]);
        if (v.length > 1) {
          let merged = v[0];
          for (let i = 1; i < v.length; i++) {
            merged = merged.merge(v[i], d);
          }
          newTiles.push(merged);
        } else {
          newTiles.push(v[0]);
        }
      }
      tiles = newTiles;
    }
    const res = tiles[0];
    return res;
  }
}

export class MeanTileMerger extends TileMerger {
  constructor(imgShape) {
    super(imgShape);
  }

  mergeTiles(tiles) {
    const merged = tiles[0];
    for (let i = 1; i < tiles.length; i++) {
      merged.mergeMean(tiles[i]);
    }
    return merged;
  }
}
