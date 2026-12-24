import { decodeLabelMask, getImagePixelsCHW } from '../components/annotate/hooks/useHyphaService';
import { getImageUrl } from '../components/colab/brokerApi';
import { listAnnotationPairs, withStageRetry } from '../components/colab/datasetApi';
import { resolvePinnedTrainingService } from './trainingServicePin';
import { decodeAnnotationPng } from './annotationMaskDecode';
import { stretchContrast } from '../components/colab/datasetSources';
import type { EvaluationDeps, HeldOutPicture, LabelImageLike } from './heldOutEvaluation';

/** Channel-first RGB bytes, as sent to the model, as an RGBA picture stretched to full contrast. */
export function pictureFromCHW(chw: ArrayLike<number>, width: number, height: number): HeldOutPicture {
  const n = width * height;
  const rgba = new Uint8ClampedArray(n * 4);
  for (let i = 0; i < n; i += 1) {
    rgba[i * 4] = chw[i];
    rgba[i * 4 + 1] = chw[n + i];
    rgba[i * 4 + 2] = chw[2 * n + i];
    rgba[i * 4 + 3] = 255;
  }
  stretchContrast(rgba);
  return { width, height, rgba };
}

/**
 * The network half of an evaluation: the saved annotation of an image, and a
 * model's segmentation of it. Both models run on the training service the
 * page trains with (the user's own service id, and the pinned replica), the
 * same handle every other training call uses: a run's checkpoint lives on the
 * worker that trained it, so the fine-tuned half fails anywhere else. Kept
 * apart from the scoring so that is tested without a server.
 */
export function makeEvaluationDeps(opts: {
  server: any;
  artifactManager: any;
  artifactId: string;
  label: string;
  modelType: string;
}): EvaluationDeps {
  const { server, artifactManager, artifactId, label, modelType } = opts;
  const truths = new Map<string, LabelImageLike>();
  // The pixels the model was given, kept to draw: already decoded, whatever
  // format the image is stored in, and no second download.
  const pictures = new Map<string, HeldOutPicture>();
  let svc: any = null;

  const truth = async (stem: string): Promise<LabelImageLike> => {
    const cached = truths.get(stem);
    if (cached) return cached;
    // The newest saved annotation of the image, whoever made it.
    const pairs = await listAnnotationPairs(artifactManager, artifactId, label, stem);
    if (pairs.length === 0) throw new Error(`No saved annotation for ${stem}.`);
    const url = await withStageRetry(() =>
      artifactManager.get_file({ artifact_id: artifactId, file_path: pairs[0].pngPath, stage: true, _rkwargs: true }),
    );
    const res = await fetch(url as string);
    if (!res.ok) throw new Error(`Could not read the annotation of ${stem} (HTTP ${res.status}).`);
    const decoded = decodeAnnotationPng(await res.arrayBuffer());
    truths.set(stem, decoded);
    return decoded;
  };

  const segment = async (stem: string, sessionId: string | null): Promise<LabelImageLike> => {
    const t = await truth(stem);
    const image = await getImageUrl(server, artifactId, stem);
    if (image.kind === 'ngff') {
      throw new Error(`${stem} is a linked OME-Zarr source, which is not scored here.`);
    }
    if (image.kind === 'pending') throw new Error(`${stem} is not uploaded yet.`);
    const { chw, scaledW, scaledH } = await getImagePixelsCHW(image.read_url, t.width, t.height);
    if (!pictures.has(stem)) pictures.set(stem, pictureFromCHW(chw, scaledW, scaledH));
    if (!svc) svc = await resolvePinnedTrainingService(server);
    const result = await svc.infer({
      input_arrays: [{ _rtype: 'ndarray', _rvalue: chw, _rshape: [3, scaledH, scaledW], _rdtype: 'uint8' }],
      model_type: modelType,
      ...(sessionId ? { session_id: sessionId } : {}),
      _rkwargs: true,
    });
    const output = Array.isArray(result) ? result[0]?.output : null;
    if (!output || output._rtype !== 'ndarray') throw new Error(`The model returned no mask for ${stem}.`);
    const { maskData, w, h } = decodeLabelMask(output);
    return { width: w, height: h, labels: maskData };
  };

  const picture = async (stem: string) => pictures.get(stem) ?? null;

  return { truth, segment, picture };
}
