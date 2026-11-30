/**
 * What `config.download_weights` has to say for a model's downloads to be counted.
 *
 * Hypha attributes a download to the entry in `config.download_weights` whose KEY matches what
 * was fetched, so a file with no entry is downloaded without being counted and the model's
 * download figure under-reports it. Measured 2026-11-27: 22 of 185 models in the collection have
 * no `download_weights` at all, because nothing in the site or the upload skill ever set it; only
 * a one-off script did.
 *
 * Only weight files count. That is the owner's instruction and it is also the only reading that
 * gives a comparable number: counting a cover image or a sample input would inflate a model whose
 * thumbnail happens to be popular.
 *
 * THE ZIP KEY IS `create-zip-file`, WITH HYPHENS. It is the name of the HTTP endpoint the site
 * calls to download a whole model (`/artifacts/<id>/create-zip-file`), used in ArtifactCard,
 * MyArtifacts, ApiDocs and the edit page. An underscored `create_zip_file` matches no endpoint and
 * so counts nothing; see the note on the publish path in the row that introduced this file.
 */

/** One entry of a descriptor's `weights` section, as both RDF 0.4.x and 0.5.x write it. */
interface WeightEntry {
  source?: string;
}

/** The subset of a descriptor this needs. Deliberately loose: it is fed parsed YAML. */
export interface WeightsManifest {
  type?: string;
  weights?: Record<string, WeightEntry | null | undefined> | null;
}

/** The key Hypha counts a whole-model zip download under. Hyphens, not underscores. */
export const ZIP_DOWNLOAD_KEY = 'create-zip-file';

/**
 * The paths of a descriptor's weight files, as they are stored in the artifact.
 *
 * A `source` is written relative, and `./weights.pt` and `weights.pt` are the same stored file,
 * so the prefix is stripped: an entry keyed `./weights.pt` would match nothing, since the counter
 * compares against the stored path.
 *
 * A remote `source` (an http URL, which the spec allows) is NOT a file in this artifact and is
 * dropped: giving it a weight would create an entry nothing can ever match.
 */
export function extractWeightFilePaths(manifest: WeightsManifest | null | undefined): string[] {
  const weights = manifest?.weights;
  if (!weights || typeof weights !== 'object') return [];
  const paths: string[] = [];
  for (const entry of Object.values(weights)) {
    const source = entry?.source;
    if (typeof source !== 'string' || !source) continue;
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(source)) continue;   // remote, not a file here
    const path = source.startsWith('./') ? source.slice(2) : source;
    if (path && !paths.includes(path)) paths.push(path);
  }
  return paths;
}

/**
 * The path the upload page stores a file under.
 *
 * IT FLATTENS A DIRECTORY UPLOAD. A file picked from a folder arrives with a path like
 * `weights/model.pt` and is stored as `model.pt`, which the upload loop does deliberately. A
 * review found the consequence: the config was keyed on the DESCRIPTOR's `weights/model.pt`, so
 * that key could never match a download, while the file itself was counted under `model.pt` by a
 * second rule somewhere else. One rule, applied to both the key and the file, is the fix.
 */
export function storedUploadPath(filePath: string, fileName: string): string {
  const path = filePath.startsWith('./') ? filePath.slice(2) : filePath;
  return path.includes('/') ? fileName : path;
}

/**
 * The descriptor's weight files, as the UPLOAD PAGE will store them.
 *
 * The skill's uploader keeps a package's directories, so it uses `extractWeightFilePaths`
 * unchanged; the page flattens, so it needs this. The difference is a property of the two
 * uploaders, not of the descriptor, which is why it is a separate function rather than a flag.
 */
export function weightStoredPaths(manifest: WeightsManifest | null | undefined): string[] {
  // NOT A MODEL, SO NOTHING IS COUNTED, and the check belongs HERE rather than only in the
  // function that builds the config. Found by this module's own test: without it a dataset that
  // declares a `weights` section got `download_weight` 1 on the file while its config stayed
  // empty, and Hypha merges those per-file weights into the config at commit. That is the same
  // shape of defect a review had just found in the two rules this module replaced.
  if (manifest?.type !== 'model') return [];
  const out: string[] = [];
  for (const source of extractWeightFilePaths(manifest)) {
    const name = source.slice(source.lastIndexOf('/') + 1);
    const stored = storedUploadPath(source, name);
    if (stored && !out.includes(stored)) out.push(stored);
  }
  return out;
}

/**
 * Is this stored file one of the weight files, and so the one case that gets `download_weight` 1?
 *
 * EXACT equality against a stored path, and that is the whole point. The upload page used to ask
 * whether either path ENDED WITH the other, which counts `sample_input.h5` as a weight whenever
 * some weight file is called `input.h5`, and a review found the same looseness in the skill, where
 * any file ending `.h5` or `.zip` was given weight 1. Hypha merges those per-file weights into
 * `config.download_weights` at commit, so a loose rule there puts a non-weight file into the
 * counted set no matter what the config said at creation.
 */
export function isWeightStoredPath(storedWeightPaths: string[], storedPath: string): boolean {
  return storedWeightPaths.includes(storedPath);
}

/**
 * `config.download_weights` for a model uploaded through the WEBSITE, or `{}` when there is
 * nothing to count.
 *
 * Returns `{}` rather than just the zip key for a non-model or a descriptor with no weights,
 * because a dataset has no weight files and a zip entry on its own would count a download the
 * owner's instruction excludes.
 */
export function deriveDownloadWeights(
  manifest: WeightsManifest | null | undefined,
): Record<string, number> {
  if (manifest?.type !== 'model') return {};
  const paths = weightStoredPaths(manifest);
  if (paths.length === 0) return {};
  const out: Record<string, number> = {};
  for (const path of paths) out[path] = 1;
  out[ZIP_DOWNLOAD_KEY] = 1;
  return out;
}
