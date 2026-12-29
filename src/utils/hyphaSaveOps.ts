/**
 * The Hypha calls a Save makes, as the operations the executor needs.
 *
 * WHY THIS IS A MODULE AND NOT A LITERAL INSIDE THE COMPONENT. The edit page has no component
 * tests, so anything written inline there is verified only by reading it and by a browser pass.
 * This adapter is the part that can be pinned without either: it is a mapping from six operations
 * onto `artifactManager`, and a stub artifact manager can record exactly which call each one
 * makes with which arguments.
 *
 * That matters more here than it would elsewhere, because the arguments carry the whole meaning.
 * `stage: true` with `version: 'new'` opens a NEW version whose stage keeps only re-uploaded
 * files; `stage: true` without it writes into the published version as files arrive. Getting that
 * pair wrong does not throw, it silently drops files or publishes early, and both were
 * measured. So the pair is asserted.
 *
 * WHAT IT DOES NOT DO: decide anything. The plan decides the order, the version rules decide
 * whether this is a new version, and the executor decides what happens on failure. This only
 * performs.
 */
import { SaveOps } from './runSavePlan';
import { FileLike } from './editSession';

/** The slice of the Hypha artifact manager a Save uses. */
export interface ArtifactManagerLike {
  edit(args: any): Promise<any>;
  commit(args: any): Promise<any>;
  discard(args: any): Promise<any>;
  put_file(args: any): Promise<string>;
  remove_file(args: any): Promise<any>;
  list_files(args: any): Promise<Array<{ name: string; last_modified?: number }>>;
}

export interface HyphaSaveOpsConfig {
  artifactManager: ArtifactManagerLike;
  artifactId: string;
  /** The model's record as it will be published. It is staged with the files, so it goes live with them. */
  record?: Readonly<Record<string, unknown>>;
  /** Sends one file, with parts and further tries. Without it a file goes as one request. */
  sendFile?: (path: string, body: Blob) => Promise<void>;
  /** Uploads the bytes to the presigned URL. Injected so a test need not run a real PUT. */
  putBytes: (presignedUrl: string, body: Blob | string) => Promise<void>;
  /** The staged version was there before, see SaveOps. */
  keepsStaged?: boolean;
  /** For a prepared version: is this file in it? */
  isStaged?: (path: string) => Promise<boolean>;
  /** Runs once the version is open for writing, for what belongs to it besides the files. */
  afterStage?: () => Promise<void>;
  /** Reads a published TEXT file for the post-failure verification. Text only, by design. Null when it is not there. */
  readPublished: (path: string) => Promise<string | null>;
  /** Runs before anything goes live, and stops the publish when it throws. */
  beforeCommit?: () => Promise<void>;
  /** Copies a published file into the new version. */
  carryFile?: (path: string) => Promise<void>;
  /** Reads a published file whole. Only for a carry without `carryFile`. */
  openPublished: (path: string) => Promise<Blob | null>;
  /** The bytes that were published before the Save, by path, for comparison. Null for a file the model did not have. */
  publishedBefore: Readonly<Record<string, string | null>>;
  /**
   * The NAME to give a version this Save creates, or null when the caller has decided the
   * service should name it.
   *
   * Required for a new-version Save and deliberately not defaulted. The name is a decision
   * about a published identifier, made from the descriptor's declared version and the versions
   * already out, and this adapter holds neither. If it quietly omitted the argument the service
   * would assign a positional name (v1, v2), which is exactly the behaviour the naming work
   * removed from the edit page, so `commit` refuses rather than letting it back in by default.
   */
  versionNameForNew?: () => string | null;
  /** The name for a version that was found staged as a new one, and is published without the plan saying so. */
  versionNameForStaged?: string | null;
}

export function makeHyphaSaveOps(cfg: HyphaSaveOpsConfig): SaveOps {
  const { artifactManager: am, artifactId } = cfg;

  const upload = async (path: string, body: Blob | string) => {
    if (cfg.sendFile) {
      await cfg.sendFile(path, typeof body === 'string' ? new Blob([body]) : body);
      return;
    }
    const url = await am.put_file({ artifact_id: artifactId, file_path: path, _rkwargs: true });
    await cfg.putBytes(url, body);
  };

  return {
    keepsStaged: cfg.keepsStaged,

    // THE VERSION ARGUMENT IS THE WHOLE DIFFERENCE. 'new' opens a fresh version, whose stage keeps
    // only what is re-uploaded into it, which is why the plan carries every unchanged file over.
    // Omitting it changes the published version in place.
    stage: async (newVersion) => {
      await am.edit({
        artifact_id: artifactId,
        stage: true,
        ...(newVersion ? { version: 'new' } : {}),
        ...(cfg.record ? { manifest: cfg.record } : {}),
        _rkwargs: true,
      });
      await cfg.afterStage?.();
    },

    uploadText: (path, content) => upload(path, content),

    // Passed straight through as the request body, never read first. A File is a Blob, so this
    // streams it; calling arrayBuffer() here would put a multi-GB weight in memory, which is the
    // one thing the design forbids.
    uploadFile: (path, file) => upload(path, file as unknown as Blob),

    // A new version keeps only the files that are written into it, so every unchanged one is read from
    // the published version and sent again. Hypha has no copy of its own to call.
    carry: async (path) => {
      if (cfg.carryFile) {
        await cfg.carryFile(path);
        return;
      }
      const blob = await cfg.openPublished(path);
      if (blob === null) throw new Error(`cannot carry ${path} into the new version: it could not be read`);
      await upload(path, blob);
    },

    remove: async (path) => {
      // Asked to remove a file that a prepared version does not have, the server removes it from the
      // published one.
      if (cfg.isStaged && !(await cfg.isStaged(path))) return;
      await am.remove_file({ artifact_id: artifactId, file_path: path, _rkwargs: true });
    },

    // Without a name the service numbers the version by position (v1, v2), which is not the version the
    // model declares. So it refuses.
    commit: async (newVersion) => {
      let version: string | null = cfg.versionNameForStaged ?? null;
      if (newVersion) {
        if (!cfg.versionNameForNew) {
          throw new Error(
            'A new version cannot be published without deciding its name first. The save plan '
            + 'asked for a new version, but no name was supplied, and letting the service pick '
            + 'one would name it by position rather than after the version the model declares.',
          );
        }
        version = cfg.versionNameForNew();
      }
      await cfg.beforeCommit?.();
      await am.commit({
        artifact_id: artifactId,
        ...(version ? { version } : {}),
        _rkwargs: true,
      });
    },

    discard: async () => {
      await am.discard({ artifact_id: artifactId, _rkwargs: true });
    },

    // COMPARES BYTES, not timestamps or presence. The question after a failed Save is whether the
    // published file is what it was, and a file that exists with different contents answers yes
    // to presence and no to the thing that matters. A path with no recorded "before" cannot be
    // compared, and is said to be that: not knowing is neither unchanged nor changed.
    verifyPublished: async (paths) => {
      const restored: string[] = [];
      const unchecked: string[] = [];
      for (const path of paths) {
        const before = cfg.publishedBefore[path];
        if (before === undefined) unchecked.push(path);
        else if ((await cfg.readPublished(path)) === before) restored.push(path);
      }
      return { restored, unchecked };
    },
  };
}
