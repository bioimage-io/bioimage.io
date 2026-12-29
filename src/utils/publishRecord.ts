import yaml from 'js-yaml';
import { changeYaml } from './changeYaml';
import { updateManifestSha256 } from './sha-handling';

export interface PublishRecordInput {
  /** The yaml as it will be published, before its checksums are looked at. */
  descriptor: string;
  descriptorPath: string;
  /** The checksum of every file this publish sends, and null for every one it removes. */
  files: Readonly<Record<string, string | null>>;
  /** What the server holds about the model now. */
  record: Readonly<Record<string, any>>;
  sha256: (text: string) => Promise<string>;
}

/**
 * The yaml and the model's record that belong to the files being published.
 *
 * The yaml names files with their checksums. Left as they were, a model whose documentation was edited
 * fails for everybody who loads it. And the site shows name and description from the record, so a yaml
 * published alone changes nothing that people see.
 */
export async function publishRecord(input: PublishRecordInput): Promise<{ descriptor: string; record: Record<string, any> }> {
  const { descriptorPath, files, record, sha256 } = input;
  const checksums: Record<string, string> = { ...(record.file_sha256 ?? {}) };
  for (const [path, checksum] of Object.entries(files)) {
    if (checksum === null) delete checksums[path];
    else checksums[path] = checksum;
  }

  const model = (yaml.load(input.descriptor) ?? {}) as Record<string, any>;
  // Only the files of this publish. The yaml may name a checksum that differs for a reason of its own.
  const sent = Object.fromEntries(Object.entries(files).filter(([, checksum]) => checksum !== null)) as Record<string, string>;
  const { updated } = updateManifestSha256(model, sent);
  const descriptor = updated ? changeYaml(input.descriptor, model) : input.descriptor;
  checksums[descriptorPath] = await sha256(descriptor);

  // The review sets the status. A `status:` line in the yaml must not.
  const { status: _status, ...fromYaml } = model;
  return { descriptor, record: { ...record, ...fromYaml, file_sha256: checksums } };
}
