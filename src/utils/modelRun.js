import { hyphaWebsocketClient } from "hypha-rpc";
import yaml from 'js-yaml';
import {
  tfjsToImJoy,
  imjoyToTfjs,
  ImgPadder,
  ImgTiler,
  ImgTile,
  TileMerger,
  MeanTileMerger,
  getNpyEndianness,
  parseAxes,
  isImg2Img as checkImg2Img
} from "./imgProcess";
import { BIOIMAGEIO_MODEL_RUNNER_SERVICE_ID } from "./bioengineService";
import { resolveResultMember } from "./npyResult";
import { AnsweredError } from "./runAvailability";
import { describeUnusableOutput } from "./runnerErrors";
import { HYPHA_SERVER_URL } from "../config/hypha";
import { BIOIMAGEIO_YAML, RDF_YAML } from "./rdfFile";

// Base URL for accessing artifact files
const ARTIFACT_BASE_URL = `${HYPHA_SERVER_URL}/bioimage-io/artifacts`;

// Helper to construct artifact file URLs
export const getArtifactFileUrl = (artifactId, filePath) => {
  if (!artifactId || !filePath) return null;
  if (filePath.startsWith('http')) return filePath;
  return `${ARTIFACT_BASE_URL}/${artifactId}/files/${filePath}?use_proxy=true`;
};


// Get the min shape from spec in both old and new formats
export const getMinShape = (inputSpec) => {
  if (!inputSpec) return null;
  
  // Old format: shape.min is an array
  if (inputSpec.shape && Array.isArray(inputSpec.shape.min)) {
    return inputSpec.shape.min;
  }
  
  // New format: size information is in each axis object
  if (Array.isArray(inputSpec.axes)) {
    return inputSpec.axes.map(axis => {
      // For 'space' type axes, get the minimum size
      if (axis.type === 'space') {
        // A FIXED axis spells its extent as a plain number (`size: 256`); a flexible one as
        // a dict (`size: {min: 64, step: 16}`). Reading `.min` off a number gives undefined,
        // which used to fall through to the 1 below and told everything downstream that a
        // model with a hard 256x256 requirement would accept an image of any size at all.
        if (typeof axis.size === 'number') {
          return axis.size;
        }
        if (axis.size && typeof axis.size.min === 'number') {
          return axis.size.min;
        }
      }
      // For channel type, use default or 1
      if (axis.type === 'channel') {
        return axis.channel_names ? axis.channel_names.length : 1;
      }
      // For batch, default to 1
      if (axis.type === 'batch') {
        return 1;
      }
      return 1; // Default min size
    });
  }
  
  // Format where axes is a string and shape is a direct array
  if (typeof inputSpec.axes === 'string' && Array.isArray(inputSpec.shape)) {
    return inputSpec.shape;
  }
  
  return null;
};

// Get the step shape from spec in both old and new formats
export const getStepShape = (inputSpec) => {
  if (!inputSpec) return null;
  
  // Old format: shape.step is an array
  if (inputSpec.shape && Array.isArray(inputSpec.shape.step)) {
    return inputSpec.shape.step;
  }
  
  // New format: step information is in each axis object
  if (Array.isArray(inputSpec.axes)) {
    return inputSpec.axes.map(axis => {
      // For 'space' type axes, get the step size
      if (axis.type === 'space') {
        // A fixed extent (`size: 256`) has no flexibility, and 0 is how that is encoded
        // everywhere else: it is what 0.4.x RDFs put in `shape.step`, and it is the case
        // ImgPadder.getPaddedShape already branches on. Returning 1 here instead made a
        // fixed axis indistinguishable from a 1px-granular flexible one.
        if (typeof axis.size === 'number') {
          return 0;
        }
        // `step: 0` is legal and means the same thing, so test the type rather than
        // truthiness — `axis.size.step` of 0 used to fall through to the 1 below.
        if (axis.size && typeof axis.size.step === 'number') {
          return axis.size.step;
        }
      }
      // The padder must not make up channels. An image that has too few is not sent, see channelCount.
      if (axis.type === 'channel') return 0;
      return 1; // Default step size
    });
  }
  
  // Format where axes is a string and shape is a direct array: an explicit shape is a
  // fixed one, so every axis gets step 0. Only space axes are then treated as fixed (see
  // SPACE_AXES), so batch and channel keep whatever extent the image has.
  if (typeof inputSpec.axes === 'string' && Array.isArray(inputSpec.shape)) {
    return inputSpec.shape.map(() => 0);
  }
  
  return null;
};

// Axis letters that carry a spatial extent. Only these can be FIXED in the sense the tiler
// and padder act on: v0.4 RDFs also put step 0 on batch and channel, and that means "take
// what the image has", not "force this extent".
const SPACE_AXES = 'xyz';

/** Per-axis booleans: true where the input axis is a space axis with a fixed extent. */
export const getFixedAxisMask = (inputSpec) => {
  const axes = parseAxes(inputSpec);
  const stepShape = getStepShape(inputSpec);
  if (!axes || !stepShape) return null;
  return axes.split('').map((a, i) => SPACE_AXES.includes(a) && stepShape[i] === 0);
};

/** The padder that brings an input tensor to a shape the model accepts. */
export const createInputPadder = (inputSpec) =>
  new ImgPadder(
    undefined,
    getMinShape(inputSpec),
    getStepShape(inputSpec),
    0,
    getFixedAxisMask(inputSpec)
  );

// Get the data type from spec in both old and new formats
export const getDataType = (inputSpec) => {
  if (!inputSpec) return 'float32'; // Default
  
  // Old format: data_type is directly on the input spec
  if (typeof inputSpec.data_type === 'string') {
    return inputSpec.data_type;
  }
  
  // New format: data type is in the data object
  if (inputSpec.data && inputSpec.data.type) {
    return inputSpec.data.type;
  }
  
  return 'float32'; // Default to float32
};

// Get the halo information for output spec in both old and new formats
export const getHalo = (outputSpec) => {
  if (!outputSpec) return null;
  
  // Old format: halo is directly on the output spec
  if (Array.isArray(outputSpec.halo)) {
    return outputSpec.halo;
  }
  
  // New format: halo might be on individual space axes
  if (Array.isArray(outputSpec.axes)) {
    const haloValues = [];
    for (const axis of outputSpec.axes) {
      if (axis.type === 'space' && axis.halo !== undefined) {
        haloValues.push(axis.halo);
      } else {
        haloValues.push(0); // Default no halo
      }
    }
    return haloValues.length > 0 ? haloValues : null;
  }
  
  return null;
};

// Utility functions to handle both old and new RDF formats
export const getRdfTensorUrl = (rdf, type, index = 0) => {
  if (!rdf) return null;
  
  let url = null;
  
  // New format: tensors are defined in inputs/outputs with sample_tensor and test_tensor
  if (type.includes('input') && rdf.inputs && rdf.inputs.length > 0) {
    const input = rdf.inputs[index];
    if (type.includes('test') && input.test_tensor && input.test_tensor.source) {
      url = input.test_tensor.source;
    } else if (type.includes('sample') && input.sample_tensor && input.sample_tensor.source) {
      url = input.sample_tensor.source;
    }
  } else if (type.includes('output') && rdf.outputs && rdf.outputs.length > 0) {
    const output = rdf.outputs[index];
    if (type.includes('test') && output.test_tensor && output.test_tensor.source) {
      url = output.test_tensor.source;
    } else if (type.includes('sample') && output.sample_tensor && output.sample_tensor.source) {
      url = output.sample_tensor.source;
    }
  }
  
  // Old format: tensors are defined directly in the RDF
  if (!url) {
    if (type === 'test_inputs' && rdf.test_inputs && rdf.test_inputs.length > index) {
      url = rdf.test_inputs[index];
    } else if (type === 'test_outputs' && rdf.test_outputs && rdf.test_outputs.length > index) {
      url = rdf.test_outputs[index];
    } else if (type === 'sample_inputs' && rdf.sample_inputs && rdf.sample_inputs.length > index) {
      url = rdf.sample_inputs[index];
    } else if (type === 'sample_outputs' && rdf.sample_outputs && rdf.sample_outputs.length > index) {
      url = rdf.sample_outputs[index];
    }
  }
  
  // If URL is not an absolute URL (doesn't start with http/https), build the full URL
  if (url && !url.startsWith('http')) {
    url = getArtifactFileUrl(rdf.id, url);
  }
  
  return url;
};

// Helper to check if RDF has a specific tensor type (works with both formats)
export const rdfHasTensor = (rdf, type) => {
  if (!rdf) return false;
  
  // Check old format
  if (rdf[type] !== undefined && rdf[type].length > 0) {
    return true;
  }
  
  // Check new format
  if (type.includes('input') && rdf.inputs && rdf.inputs.length > 0) {
    const input = rdf.inputs[0];
    if (type.includes('test') && input.test_tensor && input.test_tensor.source) {
      return true;
    } else if (type.includes('sample') && input.sample_tensor && input.sample_tensor.source) {
      return true;
    }
  } else if (type.includes('output') && rdf.outputs && rdf.outputs.length > 0) {
    const output = rdf.outputs[0];
    if (type.includes('test') && output.test_tensor && output.test_tensor.source) {
      return true;
    } else if (type.includes('sample') && output.sample_tensor && output.sample_tensor.source) {
      return true;
    }
  }
  
  return false;
};

// Helper to safely get the identifier (id, name, or index) from input/output specs
export const getTensorIdentifier = (tensorSpec, fallbackIndex = 0) => {
  if (!tensorSpec) return `tensor_${fallbackIndex}`;
  
  // Try id first
  if (tensorSpec.id && typeof tensorSpec.id === 'string') {
    return tensorSpec.id;
  }
  
  // Try name as fallback
  if (tensorSpec.name && typeof tensorSpec.name === 'string') {
    return tensorSpec.name;
  }
  
  // Try type as fallback (for some legacy formats)
  if (tensorSpec.type && typeof tensorSpec.type === 'string') {
    return tensorSpec.type;
  }
  
  // Use index-based fallback
  return `tensor_${fallbackIndex}`;
};

export const loadCellposeRdf = () => {
  const cellposeRdf = {
    id: "cellpose-python",
    name: "Cellpose",
    nickname: "cellpose-python",
    nickname_icon: "🌸",
    description: "Cellpose model for segmenting nuclei and cytoplasms.",
    inputs: [
      {
        axes: "cyx",
        data_type: "float32",
        shape: {
          min: [1, 64, 64],
          step: [1, 16, 16],
        },
      },
    ],
    outputs: [
      {
        axes: "cyx",
      },
    ],
    sample_inputs: [
      "https://zenodo.org/api/records/6647674/files/sample_input_0.tif/content",
    ],
    additional_parameters: [
      {
        name: "Cellpose Parameters",
        parameters: [
          {
            name: "diameter",
            type: "number",
            default: 30,
            description: "Diameter of the nuclei in pixels.",
          },
          {
            name: "model_type",
            type: "string",
            default: "nuclei",
            description: "Type of cells to segment.",
            enum: ["nuclei", "cyto"],
          },
          {
            name: "flow_threshold",
            type: "number",
            default: 0.4,
            description: "Threshold for the flow.",
          }
        ],
      },
    ],
  };
  return cellposeRdf;
};


class BioEngineExecutor {
  constructor(serverUrl) {
    this.serverUrl = serverUrl;
    // Most recent in-flight infer request id (for UI persistence / resume).
    this.currentRequestId = null;
  }

  async init(token = null, serviceId = BIOIMAGEIO_MODEL_RUNNER_SERVICE_ID) {
    const connectOptions = {
      server_url: this.serverUrl,
      method_timeout: 360,
      name: "client",
    };
    
    // Add token if provided
    if (token) {
      connectOptions.token = token;
    }
    
    const server = await hyphaWebsocketClient.connectToServer(connectOptions);
    
    // Use the provided service ID
    this.runner = await server.getService(serviceId, {mode: "select:min:get_load"});
    console.log("Runner initialized with service:", serviceId);
  }

  /**
   * Load a model's description, preferring the v0.5 filename.
   *
   * `bioimageio.yaml` is the current name and `rdf.yaml` is the 0.4-era one. A
   * model upgraded to format_version 0.5 carries only the former, so a hardcoded
   * `rdf.yaml` fetch 404s on it. Measured on stupendous-sheep (2026-10-01):
   * removing rdf.yaml after a v0.5 upgrade made this method throw, which
   * disables Run Model entirely for that model.
   *
   * Tried in order rather than guessing from the manifest's format_version,
   * because the filename and the declared version are independent: a 0.4
   * description can sit in bioimageio.yaml and vice versa.
   */
  async loadModelRdf(nickname) {
    // Same precedence as findRdfFile/detectRdfFileName, from one definition.
    const candidates = [BIOIMAGEIO_YAML, RDF_YAML];
    const failures = [];
    for (const name of candidates) {
      try {
        const res = await fetch(getArtifactFileUrl(nickname, name));
        if (!res.ok) {
          failures.push(`${name}: ${res.status} ${res.statusText}`);
          continue;
        }
        const rdf = yaml.load(await res.text());
        rdf.id = nickname;
        return rdf;
      } catch (error) {
        failures.push(`${name}: ${error.message}`);
      }
    }
    // Report every candidate, so a reader can tell "wrong name" from "no model".
    console.error('Error loading model RDF:', failures.join('; '));
    throw new Error(`Failed to load model RDF for ${nickname} (${failures.join('; ')})`);
  }

  async execute(modelId, inputs = null, progressCallback = null) {
    let ret;
    try {
      ret = await this.runner.infer({
        model_id: modelId,
        inputs: inputs,
        _rkwargs: true,
      });
    } catch (error) {
      // The id that is still here belongs to the tile before, which is done.
      this.currentRequestId = null;
      throw error;
    }

    // Only the v1.15+ async API is supported: infer() returns a request_id
    // string (format: ij-<hex12>). A runner that returns a result dict directly
    // is an older API and is rejected so the new async path is always exercised.
    if (typeof ret !== 'string') {
      throw new Error(
        'This model-runner uses an unsupported API. Select a runner on v1.15 or newer.'
      );
    }

    const request_id = ret;
    // Expose the in-flight request id so the UI can persist it (survive a page
    // refresh) and later reconnect to it via pollInfer.
    this.currentRequestId = request_id;
    return await this.pollInfer(request_id, progressCallback);
  }

  // Poll an existing infer request_id to completion, forwarding each status dict
  // to progressCallback. Used both by execute() (fresh run) and to reconnect to
  // a request that was already in flight (resume after refresh).
  async pollInfer(request_id, progressCallback = null) {
    const MAX_POLLS = 180; // 6 minutes at 2 s inter-poll delay
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));

    for (let i = 0; i < MAX_POLLS; i++) {
      const status = await this.runner.get_infer_status({ request_id, _rkwargs: true });

      if (progressCallback) {
        progressCallback(status);
      }

      if (status.result != null) {
        if (typeof status.result !== 'object') {
          throw new AnsweredError(describeUnusableOutput(status.result, 'result'));
        }
        if ('error' in status.result) {
          throw new AnsweredError(status.result.error);
        }
        return status.result;
      }

      await sleep(2000);
    }

    throw new Error('Inference timed out after 6 minutes.');
  }

  // Whether the connected runner exposes the cancel_request method (model-runner
  // v1.15.36+). Older workers don't, so the UI feature-detects on this before
  // offering a Cancel button.
  get canCancel() {
    return typeof this.runner?.cancel_request === 'function';
  }

  // Best-effort, idempotent cancel of an in-flight request (test or infer).
  // Returns the runner's { request_id, state, cancelled } dict.
  async cancelRequest(request_id) {
    return await this.runner.cancel_request({ request_id, _rkwargs: true });
  }

  // async runCellpose(array, additionalParameters = {}) {
  //   console.log("Running cellpose with parameters: ", additionalParameters);
  //   const ret = await this.runner.execute({
  //     inputs: [array, additionalParameters],
  //     model_name: "cellpose-python",
  //     decode_json: true,
  //     _rkwargs: true,
  //   });
  //   return ret;
  // }
}

export class ModelRunnerEngine {
  constructor(serverUrl = HYPHA_SERVER_URL) {
    this.bioengineExecutor = new BioEngineExecutor(serverUrl);
    this.rdf = null;
    this.inputEndianness = null;
    this.modelId = null;
  }

  async init(token = null, serviceId = BIOIMAGEIO_MODEL_RUNNER_SERVICE_ID) {
    await this.bioengineExecutor.init(token, serviceId);
  }

  getInputMinShape() {
    if (!this.rdf || !this.rdf.inputs || !this.rdf.inputs[0]) {
      throw new Error("RDF data not loaded properly");
    }
    
    const inputSpec = this.rdf.inputs[0];
    const axes = parseAxes(inputSpec); // Use the new helper
    if (!axes) {
      throw new Error("Could not parse axes information from input spec");
    }
    
    const minShape = getMinShape(inputSpec); // Use the new helper
    if (!minShape) {
      throw new Error("Could not get minimum shape from input spec");
    }
    
    // return something like {x: 64, y: 64, z: 16}
    const res = axes.split("").reduce((acc, cur, i) => {
      if (i < minShape.length) {
        acc[cur] = minShape[i];
      }
      return acc;
    }, {});
    return res;
  }

  /**
   * Per-axis step, keyed by axis letter, e.g. {b: 1, c: 1, y: 0, x: 0}.
   * A step of 0 marks an axis the model accepts at exactly one size.
   */
  getInputStepShape() {
    if (!this.rdf || !this.rdf.inputs || !this.rdf.inputs[0]) {
      throw new Error("RDF data not loaded properly");
    }

    const inputSpec = this.rdf.inputs[0];
    const axes = parseAxes(inputSpec);
    if (!axes) {
      throw new Error("Could not parse axes information from input spec");
    }

    const stepShape = getStepShape(inputSpec);
    if (!stepShape) {
      throw new Error("Could not get step shape from input spec");
    }

    return axes.split("").reduce((acc, cur, i) => {
      if (i < stepShape.length) {
        acc[cur] = stepShape[i];
      }
      return acc;
    }, {});
  }

  /** Space axis letters the model accepts at exactly one size, e.g. ["y", "x"]. */
  getFixedAxes() {
    const stepShape = this.getInputStepShape();
    return Object.keys(stepShape).filter((a) => SPACE_AXES.includes(a) && stepShape[a] === 0);
  }

  getInputMaxShape() {
    if (!this.rdf || !this.rdf.inputs || !this.rdf.inputs[0]) {
      throw new Error("RDF data not loaded properly");
    }
    
    const inputSpec = this.rdf.inputs[0];
    const axes = parseAxes(inputSpec); // Use the new helper
    if (!axes) {
      throw new Error("Could not parse axes information from input spec");
    }
    
    const minShape = getMinShape(inputSpec); // Use the new helper
    if (!minShape) {
      throw new Error("Could not get minimum shape from input spec");
    }
    
    const maxShape = minShape.map(() => undefined);
    return axes.split("").reduce((acc, cur, i) => {
      if (i < maxShape.length) {
        acc[cur] = maxShape[i];
      }
      return acc;
    }, {});
  }

  getDefaultTileSizes() {
    const inputMinShape = this.getInputMinShape();
    const tileSizes = Object.assign({}, inputMinShape);
    const fixedAxes = this.getFixedAxes();
    const xyFactor = 4;
    // Give a flexible model room to work in by taking tiles a few multiples above its
    // minimum. A FIXED axis has no multiples: the model accepts exactly inputMinShape, so
    // leave it there. Scaling it up produced a tile the model rejects outright.
    if ('x' in tileSizes && !fixedAxes.includes('x')) {
      tileSizes.x = xyFactor * inputMinShape.x;
    }
    if ('y' in tileSizes && !fixedAxes.includes('y')) {
      tileSizes.y = xyFactor * inputMinShape.y;
    }
    return tileSizes;
  }

  getDefaultTileOverlaps() {
    if (!this.rdf || !this.rdf.inputs || !this.rdf.inputs[0] || !this.rdf.outputs || !this.rdf.outputs[0]) {
      throw new Error("RDF data not loaded properly");
    }
    
    const inputSpec = this.rdf.inputs[0];
    const outputSpec = this.rdf.outputs[0];
    const axes = parseAxes(inputSpec); // Use the new helper
    
    if (!axes) {
      throw new Error("Could not parse axes information from input spec");
    }
    
    let overlaps = {};
    const halo = getHalo(outputSpec); // Use the new helper
    
    if (halo) {
      // Fixed axes keep the 2*halo overlap too: overlap only shifts tile starts, never a
      // tile's shape, and ImgTile.merge splits each overlap at its midpoint, so the halo
      // pixels at every tile edge are discarded and the merged mask has no seams.
      axes.split("").forEach((a, i) => {
        if (i < halo.length && parseAxes(outputSpec)?.includes(a) && a !== "z") {
          overlaps[a] = 2 * halo[i];
        } else {
          overlaps[a] = 0;
        }
      });
    } else {
      overlaps = axes.split("").reduce((acc, cur) => {
        acc[cur] = 0;
        return acc;
      }, {});
    }
    return overlaps;
  }

  isImg2Img() {
    if (!this.rdf || !this.rdf.outputs || !this.rdf.outputs[0]) {
      return false;
    }
    return checkImg2Img(this.rdf.outputs[0]);
  }

  async detectInputEndianness() {
    const testInputUrl = getRdfTensorUrl(this.rdf, 'test_inputs');
    if (testInputUrl) {
      try {
        this.inputEndianness = await getNpyEndianness(testInputUrl);
        console.log("Input endianness: " + this.inputEndianness);
      } catch (error) {
        console.error("Failed to detect input endianness:", error);
        // Default to big-endian if detection fails
        this.inputEndianness = ">";
      }
    } else {
      // No test inputs available, set default endianness
      this.inputEndianness = ">";
      console.log("No test inputs available. Default endianness set to: " + this.inputEndianness);
    }
  }

  async loadModel(modelId) {
    this.modelId = modelId;
    if (modelId === "cellpose-python") {
      this.rdf = loadCellposeRdf();
    } else {
      this.rdf = await this.bioengineExecutor.loadModelRdf(modelId);
      this.detectInputEndianness();
    }
  }

  /**
   * Get URL for a file inside the current model's artifact
   * @param {string} filePath - Path to the file relative to the artifact root
   * @returns {string} Full URL to the file
   */
  getModelFileUrl(filePath) {
    if (!this.modelId) {
      throw new Error("Model ID not set, call loadModel first");
    }
    return getArtifactFileUrl(this.modelId, filePath);
  }

  async submitTensor(tensor, additionalParameters = undefined, progressCallback = undefined) {
    if (!this.rdf || !this.rdf.inputs || !this.rdf.inputs[0]) {
      throw new Error("RDF data not loaded properly");
    }

    const reverseEnd = this.inputEndianness === "<";
    const data_type = getDataType(this.rdf.inputs[0]); // Use the new helper
    const reshapedImg = tfjsToImJoy(tensor, reverseEnd, data_type);
    const modelId = this.modelId;
    const resp = await this.bioengineExecutor.execute(modelId, reshapedImg, progressCallback ?? null);
    // get output tensor name with fallback
    const outputTensorName = getTensorIdentifier(this.rdf.outputs[0], 0);
    // Check the answer here, where `resp` is still in scope, so the message can name what
    // actually came back. One line further on the value is alone and a decoder can only
    // report that it is unreadable, not what it was. That is how a runner answering with a
    // link to the output surfaced as a TypeError out of imjoyToTfjs.
    //
    // It judges everything EXCEPT a string. A result too large to inline arrives as a
    // download URL, and the next line follows it, so a string is decided by trying it rather
    // than by inspecting it. An object needs no such care: `resolveResultMember` passes one
    // through untouched, so checking its fields here is the same as checking them after.
    const unusable = describeUnusableOutput(resp, outputTensorName);
    if (unusable) {
      // The response shape, for whoever reads the console after the banner. Keys only:
      // a value may be a megabyte of pixels.
      console.error(
        'Runner answered with keys:',
        resp && typeof resp === 'object' ? Object.keys(resp) : typeof resp,
        '| wanted:',
        outputTensorName
      );
      throw new Error(unusable);
    }
    // A large output arrives as a download URL instead of an inline array.
    return await resolveResultMember(resp[outputTensorName]);
  }

  async runOneTensor(tensor, padder, additionalParameters = undefined, progressCallback = undefined) {
    if (!this.rdf || !this.rdf.outputs || !this.rdf.outputs[0]) {
      throw new Error("RDF data not loaded properly");
    }
    
    console.log("Input tile shape: " + tensor.shape);
    const [paddedTensor, padArr] = padder.pad(tensor);
    console.log("Padded tile shape: " + paddedTensor.shape);
    const startTime = performance.now();
    let outImg = await this.submitTensor(paddedTensor, additionalParameters, progressCallback);
    const endTime = performance.now();
    console.log("Output tile shape: " + outImg._rshape);
    console.log("Execution time: " + (endTime - startTime).toFixed(2) + "ms");
    const outTensor = imjoyToTfjs(outImg);
    
    const outputSpec = this.rdf.outputs[0];
    const isImageOutput = checkImg2Img(outputSpec);

    if (!isImageOutput) {
      return outTensor;
    }

    // Adjust padding array to match output tensor rank
    // This handles cases where the model removes dimensions (e.g., batch dimension)
    const adjustedPadArr = outTensor.shape.length === padArr.length
      ? padArr
      : padArr.slice(padArr.length - outTensor.shape.length);

    const cropedTensor = padder.crop(outTensor, adjustedPadArr);
    return cropedTensor;
  }

  /**
   * Run model with tiling strategy
   * @param {Object} tensor - Input tensor
   * @param {Object} inputSpec - Input specification
   * @param {Object} outputSpec - Output specification
   * @param {Object} tileSizes - Tile sizes for each axis
   * @param {Object} tileOverlaps - Tile overlaps for each axis
   * @param {Object|undefined} additionalParameters - Additional model parameters
   * @param {Function|undefined} reportFunc - Function to report progress
   * @param {boolean} enableTiling - Whether to enable tiling (default: false)
   * @returns {Promise<Object>} - Output tensor
   */
  async runTiles(
    tensor,
    inputSpec,
    outputSpec,
    tileSizes,
    tileOverlaps,
    additionalParameters = undefined,
    reportFunc = undefined,
    enableTiling = false,
    progressCallback = undefined
  ) {
    if (!reportFunc) {
      reportFunc = (msg) => {
        console.log(msg);
      };
    }

    const inputAxes = parseAxes(inputSpec); // Use the new helper
    const minShape = getMinShape(inputSpec); // Use the new helper
    const stepShape = getStepShape(inputSpec); // Use the new helper

    if (!inputAxes || !minShape) {
      throw new Error("Invalid input specification");
    }

    let padder = createInputPadder(inputSpec);

    // A fixed axis (step 0) accepts exactly one extent, and padding can only grow an axis,
    // never shrink it. So an image larger than that extent can be run ONLY by tiling it,
    // whatever the tiling checkbox says. Tiling defaults to off, which is why a fixed-size
    // model used to fail outright on any image bigger than its own input.
    const oversizedFixedAxes = inputAxes
      .split("")
      .filter(
        (a, i) => SPACE_AXES.includes(a) && stepShape[i] === 0 && tensor.shape[i] > minShape[i]
      );
    // Tiles can only be stitched back together when the output is an image. A classifier
    // with a fixed input would merge to the result of one tile, so refuse instead.
    if (!enableTiling && oversizedFixedAxes.length > 0 && !checkImg2Img(outputSpec)) {
      const fixedSize = inputAxes
        .split("")
        .map((a, i) => (SPACE_AXES.includes(a) && stepShape[i] === 0 ? minShape[i] : null))
        .filter((v) => v !== null)
        .join(" by ");
      throw new Error(
        `This model only accepts images of ${fixedSize} pixels. Crop or resize the image to that size and run it again.`
      );
    }
    const forceTiling = !enableTiling && oversizedFixedAxes.length > 0;

    // Only a flexible model can honour a caller's custom tile geometry; when tiling is
    // forced, the geometry is dictated by the model's fixed extent.
    let effectiveTileSizes = tileSizes;
    let effectiveTileOverlaps = tileOverlaps;
    if (forceTiling) {
      // Tile only the fixed axes. A flexible space axis (e.g. z on a 3D model) stays whole,
      // so the model still sees the full extent there rather than minimum-size slabs.
      const defaults = this.getDefaultTileSizes();
      effectiveTileSizes = {};
      inputAxes.split("").forEach((a, i) => {
        effectiveTileSizes[a] = stepShape[i] === 0 ? defaults[a] : tensor.shape[i];
      });
      effectiveTileOverlaps = this.getDefaultTileOverlaps();
      console.log(
        "Tiling forced, fixed input axes exceeded:",
        oversizedFixedAxes.join(", "),
        "tensor:",
        tensor.shape,
        "fixed extent:",
        minShape
      );
      // Keep the reason visible: the per-tile progress messages would otherwise replace it.
      const innerReport = reportFunc;
      reportFunc = (msg) =>
        innerReport(`Image is larger than this model's fixed input size, so it runs in tiles. ${msg}`);
    }

    // Check if tiling is disabled or if tensor is small enough to process without tiling
    if (!enableTiling && !forceTiling) {
      console.log("Tiling disabled - Running on whole tensor");
      reportFunc("Running the model on whole image (tiling disabled)...");
      const result = await this.runOneTensor(tensor, padder, additionalParameters, progressCallback);
      console.log("Output tensor shape:", result.shape);
      return result;
    }

    // Tiling enabled - proceed with original tiling logic
    // Only space axes are tiled. A batch or channel axis is passed whole: a tile of the
    // model's minimum channel count would run an RGB image once per colour channel and
    // stack the results, instead of letting the model reject the channel mismatch.
    const tileSize = inputAxes
      .split("")
      .map((a, i) => (SPACE_AXES.includes(a) ? effectiveTileSizes[a] : tensor.shape[i]));
    // An overlap of half the tile or more leaves almost nothing new per tile (and one of
    // the full tile or more cannot advance at all), so cap it at half the tile size.
    const overlap = inputAxes
      .split("")
      .map((a, i) =>
        SPACE_AXES.includes(a)
          ? Math.min(effectiveTileOverlaps[a] || 0, Math.floor(tileSize[i] / 2))
          : 0
      );

    console.log("Input tensor shape:", tensor.shape, "tile size:", tileSize, "overlap:", overlap);
    const tiler = new ImgTiler(tensor.shape, tileSize, overlap);
    const nTiles = tiler.getNTiles();
    console.log("Number of tiles in each dimension: " + nTiles);
    const inTiles = tiler.getTiles();
    console.log("Number of tiles: " + inTiles.length);
    const outTiles = [];
    for (let i = 0; i < inTiles.length; i++) {
      reportFunc(`Running the model... (${i + 1}/${inTiles.length})`);
      const tile = inTiles[i];
      console.log(tile);
      tile.slice(tensor);
      const outTensor = await this.runOneTensor(
        tile.data,
        padder,
        additionalParameters,
        progressCallback
      );
      const outTile = new ImgTile(tile.starts, tile.ends, tile.indexes);
      outTile.data = outTensor;
      outTiles.push(outTile);
    }
    
    const isImageOutput = checkImg2Img(outputSpec);
    
    let merger;
    if (isImageOutput) {
      merger = new TileMerger(tensor.shape);
    } else {
      merger = new MeanTileMerger(tensor.shape);
    }
    const res = merger.mergeTiles(outTiles).data;
    console.log("Output image shape after merging: " + res.shape);
    return res;
  }

  /** The most recent in-flight infer request id (for persistence / resume). */
  get currentRequestId() {
    return this.bioengineExecutor?.currentRequestId ?? null;
  }

  /** Before a new run, so that nothing of an earlier one is taken for it. */
  forgetRequest() {
    if (this.bioengineExecutor) this.bioengineExecutor.currentRequestId = null;
  }

  /** Whether the connected runner supports cancel_request (v1.15.36+). */
  get canCancel() {
    return this.bioengineExecutor?.canCancel ?? false;
  }

  /**
   * Cancel an in-flight infer request by id. Best-effort and idempotent — a
   * finished run is a no-op. Returns the runner's { request_id, state,
   * cancelled } dict.
   */
  async cancelRequest(request_id) {
    return await this.bioengineExecutor.cancelRequest(request_id);
  }

  /**
   * Reconnect to an infer request that was already submitted (e.g. before a page
   * refresh) and poll it to completion, forwarding progress. Returns the raw
   * infer result. NOTE: for a tiled run this reconnects to the last tile only;
   * the merged output is not reconstructed here — callers use it mainly to
   * follow the run's per-step progress to completion.
   */
  async resumeInfer(request_id, progressCallback = undefined) {
    return await this.bioengineExecutor.pollInfer(request_id, progressCallback ?? null);
  }
}


