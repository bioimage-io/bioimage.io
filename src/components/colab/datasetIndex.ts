/**
 * Reading a BioImage.IO dataset index (format 0.1.x) and turning it into the
 * imports the annotation service already knows how to do.
 *
 * The format is specified in public/datasets/dataset-index.md and written by
 * public/datasets/index_dataset.py. An `ngff` entry carries the same field
 * names the service records for a remote image (store_root, multiscale_path,
 * region, planes, level0_shape, ...), so importing one is a single
 * `import_ngff_image` call with nothing looked up from the provider.
 *
 * Pure apart from `importDatasetIndex`, whose one side effect is the import
 * function it is handed, so the whole module is testable without a server.
 */

import yaml from 'js-yaml';
import type { ImageSourceRef } from './imageSource';
import type { PixelRegion } from './ngffLayout';

export const DATASET_INDEX_FORMAT = 'bioimageio-dataset-index';
/** Minor versions this reader understands. A patch version only adds optional fields. */
const SUPPORTED_VERSION = /^0\.1\.\d+$/;
const IMAGE_ID = /^[A-Za-z0-9._-]+$/;
const DATASET_ID = /^[a-z0-9][a-z0-9._-]*$/;
/** The annotation service uses a label name as a folder name, so it refuses anything else. */
const LABEL_NAME = /^[a-z0-9._-]+$/;

export interface NgffIndexSource {
  kind: 'ngff';
  store_root: string;
  multiscale_path?: string | null;
  region?: PixelRegion | null;
  planes?: Record<string, number> | null;
  axes: string[];
  axis_roles: { y: number; x: number; c?: number | null };
  level0_shape: number[];
  dataset_paths: string[];
  level_shapes: number[][];
  level_chunks: number[][];
  levels?: number;
  zarr_format?: 2 | 3;
  codecs?: string[];
  content_hint?: string | null;
  read_cost?: { chunks?: number; raw_bytes?: number };
}

export interface FilesIndexSource {
  kind: 'files';
  format: 'tiff' | 'png' | 'jpeg';
  files: { url: string; channel?: string }[];
  compression?: string;
  samples_per_file?: number;
  read_cost?: { files?: number; raw_bytes?: number };
}

export interface DatasetIndexImage {
  id: string;
  name?: string;
  width: number;
  height: number;
  dtype: string;
  channels?: string[] | null;
  pixel_size?: { x?: number; y?: number; unit?: string };
  source: NgffIndexSource | FilesIndexSource;
  ground_truth?: unknown[];
  metadata?: Record<string, unknown>;
}

export type AnnotationTask = 'instance' | 'semantic' | 'classification';

/**
 * One label. `id` is what lands in an exported mask, so it travels with the
 * index: two people creating a dataset from the same index get the same id
 * for the same class, and their exports stay comparable.
 */
export interface IndexLabel {
  id: number;
  name: string;
  color?: string;
  guide?: string;
}

/** 0 is background and 255 the uint8 ignore value, so a label id lies between. */
export const LABEL_ID_MIN = 1;
export const LABEL_ID_MAX = 254;

export interface DatasetIndex {
  format: typeof DATASET_INDEX_FORMAT;
  format_version: string;
  id: string;
  name: string;
  description: string;
  license: string;
  access: { mode: 'public' | 'signed'; credential?: string };
  /** The dataset's task and label set, in the annotation schema's shape. */
  annotation?: { task: AnnotationTask; labels: IndexLabel[] };
  provider?: { name: string; url?: string | null };
  citation?: { text: string; doi?: string }[];
  images: DatasetIndexImage[];
  [key: string]: unknown;
}

export class DatasetIndexError extends Error {
  constructor(public readonly problems: string[]) {
    super(
      problems.length === 1
        ? `This dataset index cannot be opened: ${problems[0]}`
        : `This dataset index cannot be opened (${problems.length} problems). First: ${problems[0]}`,
    );
    this.name = 'DatasetIndexError';
  }
}

const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v);
const isObj = (v: unknown): v is Record<string, any> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Parse and validate an index from its YAML (or JSON) text. Throws
 * `DatasetIndexError` listing every problem found, never a partial index.
 */
export function parseDatasetIndex(text: string): DatasetIndex {
  let doc: unknown;
  try {
    doc = yaml.load(text);
  } catch (err: any) {
    throw new DatasetIndexError([`it is not valid YAML (${err?.reason || err?.message || err}).`]);
  }
  const problems = validateDatasetIndex(doc);
  if (problems.length) throw new DatasetIndexError(problems);
  return doc as DatasetIndex;
}

/** Every problem with `doc` as a format 0.1.x index; empty when it is valid. */
export function validateDatasetIndex(doc: unknown): string[] {
  const errs: string[] = [];
  if (!isObj(doc)) return ['the file is not a dataset index (not a mapping).'];
  if (doc.format !== DATASET_INDEX_FORMAT) {
    errs.push(`"format" must be "${DATASET_INDEX_FORMAT}".`);
    return errs;
  }
  if (!SUPPORTED_VERSION.test(String(doc.format_version ?? ''))) {
    errs.push(
      `format version ${JSON.stringify(doc.format_version)} is not one this page reads (0.1.x).`,
    );
    return errs;
  }
  if (typeof doc.id !== 'string' || !DATASET_ID.test(doc.id)) errs.push('"id" is missing or malformed.');
  for (const key of ['name', 'description', 'license']) {
    if (typeof doc[key] !== 'string') errs.push(`"${key}" is missing.`);
  }
  const access = doc.access;
  if (!isObj(access) || (access.mode !== 'public' && access.mode !== 'signed')) {
    errs.push('"access.mode" must be "public" or "signed".');
  } else {
    if (access.mode === 'signed' && typeof access.credential !== 'string') {
      errs.push('"access.credential" names the stored credential and is required for a signed index.');
    }
    for (const key of Object.keys(access)) {
      if (!['mode', 'credential', 'note'].includes(key)) {
        errs.push(`"access.${key}" is not allowed: an index never holds a secret.`);
      }
    }
  }
  if (doc.annotation !== undefined) errs.push(...validateAnnotation(doc.annotation));
  if (!Array.isArray(doc.images) || doc.images.length === 0) {
    errs.push('"images" must list at least one image.');
    return errs;
  }
  const seen = new Set<string>();
  doc.images.forEach((im: unknown, i: number) => {
    let where = `image ${i + 1}`;
    if (!isObj(im)) {
      errs.push(`${where} is not a mapping.`);
      return;
    }
    if (typeof im.id !== 'string' || !IMAGE_ID.test(im.id)) {
      errs.push(`${where}: "id" is missing or has characters other than letters, digits, ".", "_" and "-".`);
    } else {
      where = `image "${im.id}"`;
      if (seen.has(im.id)) errs.push(`${where} appears twice.`);
      seen.add(im.id);
    }
    if (!isInt(im.width) || !isInt(im.height) || im.width < 1 || im.height < 1) {
      errs.push(`${where}: width and height must be positive whole numbers.`);
    }
    if (typeof im.dtype !== 'string') errs.push(`${where}: "dtype" is missing.`);
    const src = im.source;
    if (!isObj(src)) {
      errs.push(`${where}: "source" is missing.`);
    } else if (src.kind === 'ngff') {
      errs.push(...validateNgff(src, where, im.width, im.height));
    } else if (src.kind === 'files') {
      errs.push(...validateFiles(src, where, im));
    } else {
      errs.push(`${where}: source kind ${JSON.stringify(src.kind)} is not "ngff" or "files".`);
    }
  });
  return errs;
}

function validateAnnotation(ann: unknown): string[] {
  const errs: string[] = [];
  if (!isObj(ann) || !['instance', 'semantic', 'classification'].includes(ann.task)) {
    errs.push('"annotation.task" must be instance, semantic or classification.');
  }
  const labels = isObj(ann) ? ann.labels : undefined;
  if (!Array.isArray(labels) || labels.length === 0) return [...errs, '"annotation.labels" must list at least one label.'];
  const ids = new Set<number>();
  const names = new Set<string>();
  labels.forEach((lab: any, j: number) => {
    const where = `label ${j + 1}`;
    if (!isObj(lab) || typeof lab.name !== 'string' || !lab.name) {
      errs.push(`${where} has no name.`);
      return;
    }
    if (!LABEL_NAME.test(lab.name)) {
      errs.push(`label "${lab.name}": the name must be lower case letters, digits, ".", "_" or "-".`);
    }
    if (!isInt(lab.id) || lab.id < LABEL_ID_MIN || lab.id > LABEL_ID_MAX) {
      errs.push(`label "${lab.name}": id must be a whole number from ${LABEL_ID_MIN} to ${LABEL_ID_MAX}.`);
    } else if (ids.has(lab.id)) {
      errs.push(`label "${lab.name}": id ${lab.id} is used twice.`);
    } else {
      ids.add(lab.id);
    }
    if (names.has(lab.name)) errs.push(`label "${lab.name}" appears twice.`);
    names.add(lab.name);
    if (lab.color !== undefined && !/^#[0-9a-fA-F]{6}$/.test(String(lab.color))) {
      errs.push(`label "${lab.name}": colour must be #rrggbb.`);
    }
  });
  return errs;
}

function validateNgff(src: Record<string, any>, where: string, w: unknown, h: unknown): string[] {
  const errs: string[] = [];
  const root = src.store_root;
  if (typeof root !== 'string' || !/^https?:\/\//.test(root) || !root.endsWith('/')) {
    errs.push(`${where}: "store_root" must be an http(s) URL ending in "/".`);
  } else if (root.includes('?') || /\/t\/[^/]+\//.test(root)) {
    errs.push(`${where}: "store_root" holds a query string or a credential.`);
  }
  for (const key of ['axes', 'level0_shape', 'dataset_paths', 'level_shapes', 'level_chunks']) {
    if (!Array.isArray(src[key]) || src[key].length === 0) errs.push(`${where}: "${key}" must be a non-empty list.`);
  }
  const roles = src.axis_roles;
  if (!isObj(roles) || !isInt(roles.y) || !isInt(roles.x)) errs.push(`${where}: "axis_roles" needs y and x.`);
  if (errs.length) return errs;

  const axes: string[] = src.axes;
  const shape: number[] = src.level0_shape;
  if (axes.length !== shape.length) return [`${where}: ${axes.length} axes but a ${shape.length}-dimensional shape.`];
  if (src.level_shapes.length !== src.dataset_paths.length || src.level_chunks.length !== src.dataset_paths.length) {
    errs.push(`${where}: "level_shapes" and "level_chunks" need one entry per dataset path.`);
  } else if (JSON.stringify(src.level_shapes[0]) !== JSON.stringify(shape)) {
    errs.push(`${where}: "level0_shape" must equal the first entry of "level_shapes".`);
  }
  const W = shape[roles.x];
  const H = shape[roles.y];
  let expected: [number, number] = [W, H];
  const region = src.region;
  if (region !== null && region !== undefined) {
    if (!isObj(region) || !['x', 'y', 'width', 'height'].every((k) => isInt(region[k]))) {
      errs.push(`${where}: "region" needs whole-number x, y, width and height.`);
    } else if (
      region.x < 0 || region.y < 0 || region.width < 1 || region.height < 1
      || region.x + region.width > W || region.y + region.height > H
    ) {
      errs.push(`${where}: "region" lies outside the ${W}x${H} image.`);
    } else {
      expected = [region.width, region.height];
    }
  }
  if (w !== expected[0] || h !== expected[1]) {
    errs.push(`${where}: width and height (${w}x${h}) do not match the source (${expected[0]}x${expected[1]}).`);
  }
  const planes: Record<string, unknown> = isObj(src.planes) ? src.planes : {};
  const roleDims = new Set<number>([roles.y, roles.x]);
  if (isInt(roles.c)) roleDims.add(roles.c);
  shape.forEach((size, d) => {
    if (roleDims.has(d)) return;
    const name = axes[d];
    const value = planes[name];
    if (value !== undefined) {
      if (!isInt(value) || value < 0 || value >= size) {
        errs.push(`${where}: plane ${name}=${String(value)} is outside 0 to ${size - 1}.`);
      }
    } else if (size > 1) {
      errs.push(`${where}: axis "${name}" has ${size} slices and the index chooses none.`);
    }
  });
  for (const name of Object.keys(planes)) {
    const d = axes.indexOf(name);
    if (d < 0 || roleDims.has(d)) errs.push(`${where}: plane "${name}" is not a non-spatial axis of this image.`);
  }
  return errs;
}

function validateFiles(src: Record<string, any>, where: string, im: Record<string, any>): string[] {
  const errs: string[] = [];
  if (!['tiff', 'png', 'jpeg'].includes(src.format)) errs.push(`${where}: file format must be tiff, png or jpeg.`);
  if (!Array.isArray(src.files) || src.files.length === 0) return [...errs, `${where}: "files" is empty.`];
  src.files.forEach((f: any, j: number) => {
    if (!isObj(f) || typeof f.url !== 'string' || !/^https?:\/\//.test(f.url)) {
      errs.push(`${where}: file ${j + 1} has no http(s) URL.`);
    } else if (f.url.includes('?')) {
      errs.push(`${where}: file ${j + 1} has a query string (a signed URL expires).`);
    }
  });
  if (src.files.length > 1) {
    const names = src.files.map((f: any) => f?.channel);
    if (!names.every((n: unknown) => typeof n === 'string' && n)) {
      errs.push(`${where}: every file needs a channel name when there is more than one.`);
    } else if (JSON.stringify(im.channels) !== JSON.stringify(names)) {
      errs.push(`${where}: "channels" must list the files' channels in order.`);
    }
  }
  return errs;
}

/**
 * The reader's handle for an `ngff` entry, so a page can show the image
 * straight from the index (a preview before anything is imported). The plane
 * travels with the level-0 shape it indexes, which is what lets every pyramid
 * level derive its own slice.
 */
export function imageSourceRefForIndexEntry(image: DatasetIndexImage): ImageSourceRef | null {
  const src = image.source;
  if (src.kind !== 'ngff') return null;
  const planes = src.planes && Object.keys(src.planes).length > 0
    ? { planes: src.planes, shape: src.level0_shape }
    : null;
  return {
    kind: 'ngff',
    storeRoot: src.store_root,
    multiscalePath: src.multiscale_path || undefined,
    region: src.region ?? null,
    planes,
  };
}

/** What opening an index will do with each image, decided before anything is written. */
export type ImportStep =
  | { id: string; action: 'import-ngff'; source: NgffIndexSource }
  | { id: string; action: 'unsupported'; reason: string };

export function planDatasetIndexImport(index: DatasetIndex): ImportStep[] {
  return index.images.map((image) => {
    if (image.source.kind === 'ngff') return { id: image.id, action: 'import-ngff', source: image.source };
    return {
      id: image.id,
      action: 'unsupported',
      reason:
        'Images stored as separate files (for example one TIFF per channel) cannot be linked yet. '
        + 'Only OME-Zarr images can be linked without copying them.',
    };
  });
}

export type ImportOutcome =
  | { id: string; status: 'imported' }
  | { id: string; status: 'already' }
  | { id: string; status: 'skipped'; reason: string }
  | { id: string; status: 'failed'; reason: string };

/** The annotation service's own import, narrowed to what an index entry supplies. */
export type ImportNgffFn = (
  storeRoot: string,
  stem: string,
  multiscalePath: string | undefined,
  region: PixelRegion | null,
  planes: Record<string, number> | null,
) => Promise<unknown>;

/** The annotation service's reading of a store, as far as the change check needs it. */
export type ProbeNgffFn = (
  storeRoot: string,
  multiscalePath: string | undefined,
) => Promise<{ content_hint?: string | null; level0_shape?: number[] | null }>;

/** A sentence when the store no longer matches the index entry, else null. */
export function ngffSourceChanged(
  src: NgffIndexSource,
  probe: { content_hint?: string | null; level0_shape?: number[] | null },
): string | null {
  if (src.content_hint && probe.content_hint && probe.content_hint !== src.content_hint) {
    return 'The store changed since it was indexed (its metadata differs). Index it again.';
  }
  if (probe.level0_shape && JSON.stringify(probe.level0_shape) !== JSON.stringify(src.level0_shape)) {
    return `The store changed since it was indexed (its size is now ${probe.level0_shape.join(' x ')}). Index it again.`;
  }
  return null;
}

/**
 * Import every image of an index into a dataset, one at a time, and report
 * each outcome. Never throws for one image: a dead source fails that image and
 * the rest still import. An image the dataset already has is reported as
 * `already`, so opening the same index twice is harmless.
 */
export async function importDatasetIndex(
  index: DatasetIndex,
  importNgff: ImportNgffFn,
  options: {
    onProgress?: (done: number, total: number, last: ImportOutcome) => void;
    signal?: AbortSignal;
    /** When given, each store is read once (per store, not per image) and an image whose store changed since indexing fails. */
    probeNgff?: ProbeNgffFn;
  } = {},
): Promise<ImportOutcome[]> {
  if (index.access?.mode !== 'public') {
    // Nothing serves signed access yet, and linking private images as public
    // would give a dataset that no annotator can open.
    throw new DatasetIndexError(['this index uses private (signed) sources, which cannot be opened yet.']);
  }
  const steps = planDatasetIndexImport(index);
  const outcomes: ImportOutcome[] = [];
  const probes = new Map<string, ReturnType<ProbeNgffFn>>();
  for (const step of steps) {
    if (options.signal?.aborted) break;
    let outcome: ImportOutcome;
    if (step.action === 'unsupported') {
      outcome = { id: step.id, status: 'skipped', reason: step.reason };
    } else {
      const s = step.source;
      try {
        if (options.probeNgff) {
          const key = `${s.store_root}\n${s.multiscale_path || ''}`;
          if (!probes.has(key)) probes.set(key, options.probeNgff(s.store_root, s.multiscale_path || undefined));
          const changed = ngffSourceChanged(s, await probes.get(key)!);
          if (changed) throw new Error(changed);
        }
        await importNgff(
          s.store_root,
          step.id,
          s.multiscale_path || undefined,
          s.region ?? null,
          s.planes && Object.keys(s.planes).length > 0 ? s.planes : null,
        );
        outcome = { id: step.id, status: 'imported' };
      } catch (err: any) {
        const message = String(err?.message || err);
        outcome = /is already an image of this dataset/.test(message)
          ? { id: step.id, status: 'already' }
          : { id: step.id, status: 'failed', reason: lastLine(message) };
      }
    }
    outcomes.push(outcome);
    options.onProgress?.(outcomes.length, steps.length, outcome);
  }
  return outcomes;
}

/** A Python traceback relayed over RPC ends with the sentence worth showing. */
function lastLine(message: string): string {
  const lines = message.split('\n').map((l) => l.trim()).filter(Boolean);
  const last = lines[lines.length - 1] || message;
  return last.replace(/^[A-Za-z_.]*(Error|Exception):\s*/, '');
}
