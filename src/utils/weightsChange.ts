/** The files and addresses a model takes its weights from, as its yaml names them. */
function weightSources(model: any): string[] {
  const entries = model?.weights && typeof model.weights === 'object' ? Object.values<any>(model.weights) : [];
  return entries
    .flatMap((entry) => [entry?.source, entry?.external_data?.source])
    .filter((source) => typeof source === 'string' && source !== '')
    .map((source: string) => source.replace(/^\.\//, ''));
}

/** The upload page stores `weights/model.pt` as `model.pt` and leaves the yaml as it is. */
const sameFile = (a: string, b: string) => a === b || a.endsWith(`/${b}`) || b.endsWith(`/${a}`);

export interface WeightsChangeInput {
  /** The published yaml, read. */
  published: unknown;
  /** The yaml as it will be published. */
  draft: unknown;
  /** Every file that is added, replaced, edited or deleted. */
  paths: ReadonlyArray<string>;
  /** Files whose downloads are counted. They are the weights, whatever the yaml says. */
  counted?: ReadonlyArray<string>;
}

/**
 * Do people get other weights after this publish?
 *
 * The bytes of a weights file can change, and the yaml can point to another file. Both count, and a file
 * counts as weights when either yaml says so. Looking at the published yaml alone, a new file that the
 * new yaml names would be published into a version that people have cited.
 */
export function weightsChange({ published, draft, paths, counted = [] }: WeightsChangeInput): boolean {
  const before = weightSources(published);
  const after = weightSources(draft);
  const only = (list: string[], other: string[]) => list.some((source) => !other.includes(source));
  if (only(before, after) || only(after, before)) return true;
  const weights = [...before, ...after, ...counted];
  return paths.some((path) => weights.some((weight) => sameFile(weight, path.replace(/^\.\//, ''))));
}
