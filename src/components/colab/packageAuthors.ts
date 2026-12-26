import yaml from 'js-yaml';

/**
 * Who a built model package credits, changed without building it again.
 *
 * The names stand in one place, the `authors` list of the package's
 * description file. The weights do not contain them, so a package that was
 * built for a download can still be published with authors added afterwards.
 */

export interface PackageAuthor {
  name: string;
  affiliation?: string;
}

/** The description file of a package: `bioimageio.yaml`, or `rdf.yaml` in the older layout. */
export function descriptionFileOf(files: readonly { name: string }[] | undefined): string | null {
  const names = (files ?? []).map((f) => f.name);
  return ['bioimageio.yaml', 'rdf.yaml'].find((name) => names.includes(name)) ?? null;
}

/**
 * `text` with its `authors` replaced and every other line as it was.
 *
 * The file is not read and written as a whole: that would turn 30.0 into 30
 * and rewrap long texts, in a file that describes a tested model.
 */
export function withAuthors(text: string, authors: readonly PackageAuthor[]): string {
  const lines = text.split('\n');
  const start = lines.findIndex((line) => /^authors:/.test(line));
  if (start < 0) throw new Error('The package description has no list of authors.');
  let end = start + 1;
  // A list may stand at the margin ("- name: ...") or be indented.
  while (end < lines.length && /^(\s|-\s|#|$)/.test(lines[end])) end += 1;
  const named = authors.map(({ name, affiliation }) => ({
    name: name.trim(),
    ...(affiliation?.trim() ? { affiliation: affiliation.trim() } : {}),
  }));
  const block = yaml.dump({ authors: named }, { lineWidth: -1 }).trimEnd().split('\n');
  const changed = [...lines.slice(0, start), ...block, ...lines.slice(end)].join('\n');

  // Read both, and let nothing through that changed more than the names.
  const before = yaml.load(text) as Record<string, unknown>;
  const after = yaml.load(changed) as Record<string, unknown>;
  const rest = (doc: Record<string, unknown>) => JSON.stringify({ ...doc, authors: null });
  if (JSON.stringify(after.authors) !== JSON.stringify(named) || rest(before) !== rest(after)) {
    throw new Error('The authors could not be written into the package description.');
  }
  return end === lines.length && text.endsWith('\n') && !changed.endsWith('\n') ? `${changed}\n` : changed;
}
