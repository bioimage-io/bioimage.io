/**
 * Which files a model descriptor says it has, so validation can notice when one is missing.
 *
 * The spec validation the Validate button runs is a check of the DESCRIPTOR against the format.
 * It is handed `rdf_dict` and nothing else, so it cannot know which files are actually present,
 * and a package whose `weights.pt` has been deleted while the YAML still names it reports
 * "Validation Passed". Measured in the uploader review: that package, and a draft with its
 * documentation deleted, both passed, with Upload enabled.
 *
 * This is the missing half: the paths the descriptor references, compared against the files that
 * are really there.
 *
 * BOTH SPEC VERSIONS. 0.4.x puts test and sample tensors in top-level lists of plain strings
 * (`test_inputs`, `test_outputs`, `sample_inputs`, `sample_outputs`); 0.5.x puts them per tensor
 * as `{source: ...}` under `inputs[i].test_tensor` and `outputs[i].sample_tensor`. Both are read,
 * because a package of either version can be uploaded.
 *
 * WHAT IT DELIBERATELY DOES NOT READ. Anything whose `source` is not a file in the package: a
 * remote URL, a DOI, a `training_data` pointing at another zoo entry. Those are references to
 * things elsewhere, and reporting them as missing files would make the check cry wolf on almost
 * every real model. The locations below are listed one by one rather than collected by walking
 * for every `source` key anywhere, for the same reason.
 */

/** An entry that is either a bare path or a `{ source }` object, as both spec versions allow. */
type FileRef = string | { source?: unknown } | null | undefined;

export interface ReferencingManifest {
  [key: string]: any;
}

/** Is this a path inside the package, rather than a reference to something elsewhere? */
function isLocalPath(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const path = value.trim();
  if (!path) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) return false;   // http://, https://, s3://
  if (/^10\.\d{4,9}\//.test(path)) return false;             // a DOI
  if (path.startsWith('/')) return false;                    // absolute: not a package path
  return true;
}

/**
 * The path a ref names, or null when it names no file in the package.
 *
 * RDF 0.4 packs THREE non-path shapes into the very fields this reads, and taking them literally
 * is a false positive on a healthy model. Measured against the 185 published models by the
 * collection lane: 18 carry `<file>:<callable>` and 2 carry a module path, so a literal reading
 * would have failed Validate on 20 models that are fine and rejected any new 0.4.x upload with an
 * architecture reference. Seven more carry `conda:environment.yaml` under `dependencies`, which
 * this now reads, by the same rule.
 *
 *     architecture   "unet.py:UNet2D"                <file>:<callable>, the file is BEFORE the colon
 *     architecture   "monai.networks.nets.UNet"      an import path, naming no file at all
 *     dependencies   "conda:environment.yaml"        <manager>:<file>, the file is AFTER the colon
 *
 * The caller cannot do this itself: by the time it has a string, the shape is gone.
 */
/**
 * File types a descriptor really names, so an extension written in capitals is not mistaken for
 * a class. Only consulted when the case rule would otherwise skip the value, so a type missing
 * from this set costs nothing unless its extension is also capitalised.
 */
const FILE_EXTENSIONS = new Set([
  'png', 'jpg', 'jpeg', 'gif', 'tif', 'tiff', 'bmp', 'svg', 'webp',
  'npy', 'npz', 'pt', 'pth', 'ckpt', 'onnx', 'h5', 'hdf5', 'pb', 'safetensors', 'bin', 'pkl',
  'yaml', 'yml', 'json', 'md', 'txt', 'csv', 'tsv', 'cfg', 'ini', 'toml',
  'py', 'ijm', 'zip', 'gz', 'tar', 'xml', 'html',
]);

function refPath(ref: FileRef): string | null {
  const raw = typeof ref === 'string' ? ref : (ref && typeof ref === 'object' ? ref.source : null);
  if (typeof raw !== 'string') return null;
  const value = raw.trim();
  if (!value) return null;
  // A scheme, a DOI or an absolute path is not a package file, whatever else it is.
  if (!isLocalPath(value)) return null;

  const colon = value.indexOf(':');
  if (colon !== -1) {
    const left = value.slice(0, colon);
    const right = value.slice(colon + 1);
    // `<manager>:<file>`: the right side looks like a file and the left does not.
    if (right.includes('.') && !left.includes('/') && !left.includes('.')) {
      return strip(right);
    }
    // `<file>:<callable>`: the left side looks like a file.
    if (left.includes('.')) return strip(left);
    // Neither side looks like a file, so this names none.
    return null;
  }

  // A dotted import path with no separator and a capitalised last segment names a CLASS, not a
  // file: `monai.networks.nets.UNet`. A real filename's extension is lower case, which is what
  // keeps `cover.png` and `weights.pt` out of this branch.
  //
  // EXCEPT that an extension may be written in capitals. `cover.final.PNG` is a file and was
  // being skipped by the case rule alone, so a missing one passed in silence. An extension that
  // is recognised wins over the capitalisation, and the case rule still decides everything else,
  // which keeps the skip narrow: a name is only treated as a class when it is not a known file
  // type AND its last segment is capitalised.
  if (!value.includes('/') && (value.match(/\./g) || []).length >= 2) {
    const last = value.slice(value.lastIndexOf('.') + 1);
    if (last && last !== last.toLowerCase() && !FILE_EXTENSIONS.has(last.toLowerCase())) return null;
  }
  return strip(value);
}

/** Drop a leading `./`, which names the same stored file. */
function strip(path: string): string {
  const trimmed = path.trim();
  return trimmed.startsWith('./') ? trimmed.slice(2) : trimmed;
}

function pushRef(into: Map<string, string>, where: string, ref: FileRef): void {
  const path = refPath(ref);
  if (path && !into.has(path)) into.set(path, where);
}

function pushList(into: Map<string, string>, where: string, value: unknown): void {
  if (!Array.isArray(value)) return;
  value.forEach((entry, i) => pushRef(into, `${where}[${i}]`, entry as FileRef));
}

/** Attachments are a list, or in format 0.4 a list under `files`. */
function pushAttachments(into: Map<string, string>, where: string, value: unknown): void {
  pushList(into, where, value);
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    pushList(into, `${where}.files`, (value as { files?: unknown }).files);
  }
}

/**
 * Every package file the descriptor references, as path -> the field that named it.
 *
 * The field is carried so a failure can say WHERE the reference is, not just that something is
 * missing: "weights.pytorch_state_dict.source names weights.pt" is actionable, "weights.pt is
 * missing" sends the reader hunting.
 */
export function referencedFiles(manifest: ReferencingManifest | null | undefined): Map<string, string> {
  const found = new Map<string, string>();
  if (!manifest || typeof manifest !== 'object') return found;

  pushRef(found, 'documentation', manifest.documentation);
  pushList(found, 'covers', manifest.covers);
  // An icon is an emoji or a file.
  const { icon } = manifest as Record<string, unknown>;
  if (typeof icon !== 'string' || icon.includes('.')) pushRef(found, 'icon', icon as FileRef);

  // ATTACHMENTS COME IN TWO SHAPES and both are live. 0.5 writes a list; 0.4 writes
  // `attachments: {files: [...]}`, which 33 of the 185 published models use. Reading only the
  // list meant a missing attachment passed in silence on all 33.
  pushAttachments(found, 'attachments', manifest.attachments);

  pushRef(found, 'environment', (manifest as Record<string, unknown>).environment as FileRef);
  pushRef(found, 'dependencies', (manifest as Record<string, unknown>).dependencies as FileRef);

  // 0.4.x: top-level lists of plain paths.
  pushList(found, 'test_inputs', manifest.test_inputs);
  pushList(found, 'test_outputs', manifest.test_outputs);
  pushList(found, 'sample_inputs', manifest.sample_inputs);
  pushList(found, 'sample_outputs', manifest.sample_outputs);

  // 0.5.x: per-tensor objects.
  for (const side of ['inputs', 'outputs'] as const) {
    const tensors = manifest[side];
    if (!Array.isArray(tensors)) continue;
    tensors.forEach((tensor: any, i: number) => {
      if (!tensor || typeof tensor !== 'object') return;
      pushRef(found, `${side}[${i}].test_tensor`, tensor.test_tensor);
      pushRef(found, `${side}[${i}].sample_tensor`, tensor.sample_tensor);
    });
  }

  // Weights, and the architecture file a pytorch_state_dict entry can carry.
  const weights = manifest.weights;
  if (weights && typeof weights === 'object') {
    for (const [format, entry] of Object.entries(weights as Record<string, any>)) {
      if (!entry || typeof entry !== 'object') continue;
      pushRef(found, `weights.${format}.source`, entry);
      // The second file of an ONNX model whose weights are stored apart from it.
      pushRef(found, `weights.${format}.external_data`, entry.external_data);
      pushRef(found, `weights.${format}.architecture`, entry.architecture);
      // THE ENVIRONMENT A WEIGHTS ENTRY DECLARES. 43 of the 185 published models carry this as
      // `{source: ...}`, for example `conda.yaml` or `environment.yml`, and it was unread, so a
      // missing environment file passed in silence on all 43. The `<manager>:<file>` string form
      // needs no special case: refPath takes the part after the colon.
      pushRef(found, `weights.${format}.dependencies`, entry.dependencies);
      pushAttachments(found, `weights.${format}.attachments`, entry.attachments);
    }
  }

  return found;
}

export interface MissingFile {
  path: string;
  /** The descriptor field that named it, for a message the uploader can act on. */
  field: string;
}

/**
 * The referenced files that are NOT among `available`, in descriptor order.
 *
 * `available` is compared after the same `./` normalisation, and case-sensitively, because object
 * storage is: a package with `Weights.pt` really does not satisfy a descriptor naming `weights.pt`.
 *
 * `exactPaths` is for a list that comes from the storage. Its paths are what a reference has to be, so
 * a `weights.pt` in some folder is no stand-in for the one that is gone.
 */
export function missingReferencedFiles(
  manifest: ReferencingManifest | null | undefined,
  available: Iterable<string> | null | undefined,
  { exactPaths = false }: { exactPaths?: boolean } = {},
): MissingFile[] {
  const have: string[] = [];
  for (const name of Array.from(available || [])) {
    if (typeof name !== 'string') continue;
    const path = name.trim();
    if (path) have.push(path.startsWith('./') ? path.slice(2) : path);
  }
  const exact = new Set(have);
  const missing: MissingFile[] = [];
  for (const [path, field] of Array.from(referencedFiles(manifest))) {
    // A LEADING DIRECTORY IS NOT A MISSING FILE. A zip or a folder upload carries its own top
    // directory, so the file list reads `my-model/weights.pt` while the descriptor beside it
    // says `weights.pt`. Comparing only exactly would report EVERY reference as missing and
    // block every directory and zip upload, which is a far worse failure than the one this
    // check exists to catch. So a reference is satisfied by an exact path or by any file whose
    // path ends with it after a slash, at any depth.
    const satisfied = exact.has(path) || (!exactPaths && have.some(name => name.endsWith(`/${path}`)));
    if (!satisfied) missing.push({ path, field });
  }
  return missing;
}

/** One sentence naming what is missing and where it was named, or "" when nothing is. */
export function describeMissingFiles(missing: MissingFile[]): string {
  if (missing.length === 0) return '';
  const list = missing.map(m => `${m.path} (named by ${m.field})`).join(', ');
  const count = missing.length === 1 ? 'file' : 'files';
  return `The descriptor references ${missing.length} ${count} that ${missing.length === 1 ? 'is' : 'are'} not in this model: ${list}. Add the ${count}, or remove the reference.`;
}
