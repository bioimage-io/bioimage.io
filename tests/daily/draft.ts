import yaml from 'js-yaml';
import { BASE_URL } from '../baseUrl';
import { hyphaToken } from '../hyphaToken';
import { HYPHA_URL } from '../hyphaUrl';

/**
 * The one writable fixture these checks are allowed to touch.
 *
 * The side-effect budget for this suite forbids writing to any published artifact, so the edit
 * and test-run checks need a draft of their own. `bioimage-io/edit-tests` exists for exactly
 * that: world readable, a signed-in user may create a staged child and upload to it, and a
 * scheduled cleanup removes children left idle for more than a day.
 *
 * Two things about that collection shape this file, and both are measured rather than assumed:
 *
 *  - a signed-in user may create and upload but may NOT commit and may NOT delete. Detaching a
 *    child needs a permission on the collection that no ordinary account holds, so these checks
 *    cannot remove what they make. They therefore make ONE draft under a FIXED alias and reuse
 *    it on every run, rather than making a new one each time. The cleanup is what finally
 *    removes it, and reuse keeps the standing count at one instead of one per run.
 *  - the artifact store serves the draft's files to anonymous readers, which is what lets the
 *    runner fetch them.
 */

const COLLECTION = 'bioimage-io/edit-tests';

/** The fixed alias. One draft, reused, so the collection does not fill up with per-run copies. */
export const DRAFT_ALIAS = 'daily-check-affable-shark';
export const DRAFT_ID = `bioimage-io/${DRAFT_ALIAS}`;

/**
 * Where the fixture's heavy files come from.
 *
 * The draft itself holds only an rdf.yaml. Every `source` in it is an absolute URL into the
 * PUBLISHED affable-shark artifact, which the spec format allows, so the draft is about five
 * kilobytes rather than the two hundred and thirty megabytes a copy of the package would be.
 * Reading those files is read only and changes nothing about the published model: the artifact
 * store does not count an anonymous file read as a download, measured when this collection was
 * created.
 */
const SOURCE_FILES = 'https://hypha.aicell.io/bioimage-io/artifacts/affable-shark/files/';

const ARTIFACT_MANAGER = `${HYPHA_URL}/public/services/artifact-manager`;

async function call(method: string, payload: unknown): Promise<any> {
  const res = await fetch(`${ARTIFACT_MANAGER}/${method}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${hyphaToken()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`artifact-manager ${method} answered ${res.status}: ${text.slice(0, 400)}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** The manifest the fixture draft carries. Small, valid, and pointing at published files. */
export function draftManifest(name: string) {
  return {
    name,
    description: 'A throwaway draft used by an automated daily check of the website. Not a real model.',
    type: 'model',
    format_version: '0.5.7',
    id: DRAFT_ALIAS,
    // Required for the editor to be able to save at all. Its pre-save check compares the yaml's
    // `id_emoji` with the one on the stored manifest, and an artifact that has none fails that
    // comparison against `null`, so the Save is refused with a message asking for the literal
    // string "null". Measured on production. The fixture carries an emoji so that the edit check
    // tests saving rather than re-measuring that defect, which is tracked on its own.
    id_emoji: '\u{1F9EA}',
    license: 'MIT',
    tags: ['automated-check'],
    documentation: `${SOURCE_FILES}documentation.md`,
    covers: [`${SOURCE_FILES}cover.png`],
    authors: [{ name: 'Automated website check' }],
    cite: [{ text: 'bioimage.io', url: 'https://bioimage.io' }],
    inputs: [
      {
        id: 'raw',
        axes: [
          { type: 'batch' },
          { type: 'channel', channel_names: ['raw'] },
          { type: 'space', id: 'y', size: 256 },
          { type: 'space', id: 'x', size: 256 },
        ],
        test_tensor: { source: `${SOURCE_FILES}test_input_0.npy` },
        sample_tensor: { source: `${SOURCE_FILES}sample_input_0.tif` },
        preprocessing: [{ id: 'zero_mean_unit_variance' }],
        data: { type: 'float32' },
      },
    ],
    outputs: [
      {
        id: 'probabilities',
        axes: [
          { type: 'batch' },
          { type: 'channel', channel_names: ['fg', 'boundary'] },
          { type: 'space', id: 'y', size: 256 },
          { type: 'space', id: 'x', size: 256 },
        ],
        test_tensor: { source: `${SOURCE_FILES}test_output_0.npy` },
        sample_tensor: { source: `${SOURCE_FILES}sample_output_0.tif` },
        data: { type: 'float32' },
      },
    ],
    weights: {
      torchscript: {
        source: `${SOURCE_FILES}weights-torchscript.pt`,
        sha256: '8410950508655a300793b389c815dc30b1334062fc1dadb1e15e55a93cbb99a0',
        pytorch_version: '1.13',
      },
    },
  };
}

/**
 * Make sure the fixture draft exists, and return its id.
 *
 * Idempotent on purpose: the first run after a cleanup recreates it, every other run finds it.
 * `overwrite` is what makes that safe, and it is scoped to this one alias in this one
 * collection.
 */
export async function ensureDraft(): Promise<string> {
  const manifest = draftManifest('Daily check: nuclei segmentation');
  await call('create', {
    parent_id: COLLECTION,
    alias: DRAFT_ALIAS,
    type: 'model',
    stage: true,
    manifest,
    overwrite: true,
  });

  const presigned = await call('put_file', { artifact_id: DRAFT_ID, file_path: 'rdf.yaml' });
  const url = typeof presigned === 'string' ? presigned : presigned.url;
  const put = await fetch(url, { method: 'PUT', body: yamlFor(manifest) });
  if (!put.ok) {
    throw new Error(`uploading the fixture rdf.yaml answered ${put.status}`);
  }
  return DRAFT_ID;
}

/** Read the draft's manifest back, with staging in view. A plain read reports staging as null. */
export async function readDraft(): Promise<any> {
  return call('read', { artifact_id: DRAFT_ID, version: 'stage' });
}

/** Put a small file into the draft. */
export async function putDraftFile(name: string, text: string): Promise<void> {
  const presigned = await call('put_file', { artifact_id: DRAFT_ID, file_path: name });
  const put = await fetch(typeof presigned === 'string' ? presigned : presigned.url, { method: 'PUT', body: text });
  if (!put.ok) throw new Error(`uploading ${name} answered ${put.status}`);
}

/** The files the artifact store holds for the draft, with their sizes. */
export async function stagedFiles(): Promise<Array<{ name: string; size: number }>> {
  return call('list_files', { artifact_id: DRAFT_ID, version: 'stage' });
}

/** The text of one of the draft's files, as the artifact store holds it now. */
export async function stagedText(name: string): Promise<string> {
  const url = await call('get_file', { artifact_id: DRAFT_ID, file_path: name, version: 'stage' });
  const res = await fetch(typeof url === 'string' ? url : url.url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`reading ${name} answered ${res.status}`);
  return res.text();
}

/**
 * The editor route for the fixture draft.
 *
 * The id is encoded whole, workspace included, because that is what the site's own navigation
 * puts in the address: the editor hands its route parameter straight to the artifact store, and
 * a bare alias does not resolve there. Measured: a bare alias renders the editor shell with
 * "No files found" and an artifact-store error in the console, which reads exactly like a
 * broken editor.
 */
export function draftEditUrl(): string {
  return `${BASE_URL}/#/edit/${encodeURIComponent(DRAFT_ID)}/stage`;
}

/**
 * The manifest as yaml, through the same library the site itself depends on.
 *
 * Not hand rolled. A fixture whose serialiser can surprise it is a fixture that reports site
 * faults that are not there, and `js-yaml` is already a dependency of this project, so using it
 * here adds nothing to install.
 */
export function yamlFor(value: unknown): string {
  return yaml.dump(value, { lineWidth: 120, noRefs: true });
}
