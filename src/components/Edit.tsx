import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import Editor from '@monaco-editor/react';
import { CommentsHeldContext, hasTextUnderway, useCommentsHeld } from './Comments';
import KeepSession from './KeepSession';
import { useHyphaStore } from '../store/hyphaStore';
import { LinearProgress, Dialog as MuiDialog, TextField, FormControlLabel, Checkbox, Tooltip } from '@mui/material';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { ArtifactInfo } from '../types/artifact';
import { useDropzone } from 'react-dropzone';
import { useFillToWindowBottom } from '../hooks/useFillToWindowBottom';
import ModelTester, { TestResult } from './ModelTester';
import ModelValidator from './ModelValidator';
import AdvancedOptions from './AdvancedOptions';
import HintTooltip from './HintTooltip';
import FileNotice from './FileNotice';
import { describeLoadFailure, requireFile, sizeFromFirstBytes } from '../utils/fileLoad';
import { useModelRunnerConnection } from '../hooks/useModelRunnerConnection';
import ReviewPublishArtifact from './ReviewPublishArtifact';
import { useReviewChecklist } from '../hooks/useReviewChecklist';
import yaml from 'js-yaml';
import RDFEditor from './RDFEditor';
import { uploadFile } from '../utils/uploadInParts';
import { createUploadLog, describeError, scrubbedError } from '../utils/uploadLog';
import { keepTrying } from '../utils/serverPatience';
import { holdSession } from '../utils/sessionHold';
import { showToast } from '../store/toastStore';
import { testAfterPublishing } from '../utils/publishedModelTest';
import { shortenWords } from '../utils/shortenWords';
import { UploadHttpError } from '../utils/uploadRetry';
import { previewContent, storedFileProblem, waitingMessage, wholePercent } from '../utils/editPageUpload';
import { calculateSHA256, calculateFileSHA256 } from '../utils/sha256';
import { getArtifactRights, getIsReviewer, buildContributorPermissions } from '../utils/roles';
import { canRemoveFile } from '../utils/preparedVersion';
import { isInternalArtifactFile } from '../utils/internalFiles';
import { BIOIMAGEIO_YAML, RDF_YAML, isRdfFileName, endsWithRdfFileName, detectRdfFileName } from '../utils/rdfFile';
import { HYPHA_SERVER_URL } from '../config/hypha';
import { resolveTestReportUrl, extractFilePath } from '../utils/urlHelpers';
import { updateManifestSha256, updateRdfFileReference } from '../utils/sha-handling';
import { logFailure } from '../utils/failureLog';
import { mintZenodoVersion } from '../utils/zenodoMint';
import { emojiFieldError } from '../utils/idEmoji';

// Helper function to extract weight file paths from manifest
const extractWeightFiles = (manifest: any): string[] => {
  if (!manifest || !manifest.weights) return [];
  
  const weightFiles: string[] = [];
  Object.entries(manifest.weights).forEach(([_, weightInfo]: [string, any]) => {
    if (weightInfo && weightInfo.source) {
      // Handle paths that might start with ./ or just be filenames
      let path = weightInfo.source;
      if (path.startsWith('./')) {
        path = path.substring(2);
      }
      weightFiles.push(path);
    }
  });
  
  return weightFiles;
};

// Helper function to recursively update sha256 values for source fields in manifest - Removed (replaced by updateManifestSha256)
// Helper function to find and update sha256 for a specific source file in manifest - Removed (replaced by updateRdfFileReference)


// Add this interface for size-only file info
interface SizeInfo {
  fileSize: number;
  type: 'size-only';
}

interface FileNode {
  name: string;
  path: string;
  content?: string | ArrayBuffer | SizeInfo;
  isDirectory: boolean;
  children?: FileNode[];
  edited?: boolean;
  fileSize?: number;
}

// Add this interface for the tab type
interface ContentTab {
  id: 'files' | 'review';
  label: string;
  icon: React.ReactNode;
}



// Add this type definition near other interfaces
interface KeyboardShortcut {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  handler: () => void;
}

// Add interface for validation result
interface ValidationResult {
  success: boolean;
  errors: string[];
}

/**
 * Max last-modified time across a model artifact's content files. Mirrors the
 * model-runner's `latest_remote_modified` (model_cache/cache.py) so the
 * test-report staleness check compares like for like. Returns null when no
 * file carries a timestamp.
 */
const maxModelFileMtime = (fileList: any[]): number | null => {
  const mtimes = (fileList || [])
    // Exclude internal files (e.g. comments.json): a new review comment must
    // not bump the model's mtime and falsely mark its test report as stale.
    .filter(f => f?.type === 'file' && typeof f?.last_modified === 'number' && !isInternalArtifactFile(f?.name))
    .map(f => f.last_modified as number);
  return mtimes.length ? Math.max(...mtimes) : null;
};

interface EditProps {
  /** Told whether there is something on the page that is not saved yet. */
  onUnsaved: (hasUnsaved: boolean) => void;
}

const Edit: React.FC<EditProps> = ({ onUnsaved }) => {
  // get edit version from url
  const { version } = useParams<{ version: string }>();
  const { artifactId } = useParams<{ artifactId: string }>();
  const routerNavigate = useNavigate();
  // A publish or a load can end after somebody has left. The page is gone then, and what it still wants to
  // do to the address would take them away from where they are now, with all they have typed there.
  const isHere = useRef(true);
  useEffect(() => {
    isHere.current = true;
    return () => { isHere.current = false; };
  }, []);
  const navigate = useCallback<typeof routerNavigate>((...to: [any, any?]) => {
    if (isHere.current) routerNavigate(...to);
  }, [routerNavigate]);
  const [searchParams, setSearchParams] = useSearchParams();
  
  // Determine where to navigate back to
  const getBackPath = () => {
    const referrerParam = searchParams.get('from');
    if (referrerParam) {
      return referrerParam;
    }
    
    // Check document.referrer for common paths
    const referrer = document.referrer;
    if (referrer.includes('/review')) {
      return '/review';
    }
    if (referrer.includes('/my-artifacts')) {
      return '/my-artifacts';
    }
    
    // Default fallback
    return '/my-artifacts';
  };
  const [files, setFiles] = useState<FileNode[]>([]);
  // Detects whether the artifact uses 'bioimageio.yaml' (new) or 'rdf.yaml' (legacy).
  // Prefers bioimageio.yaml; default for new artifacts is bioimageio.yaml.
  const rdfFileName = useMemo(() => detectRdfFileName(files), [files]);
  const [selectedFile, setSelectedFile] = useState<FileNode | null>(null);
  const { artifactManager, isLoggedIn, server, user, showError } = useHyphaStore();
  // Shared runner connection + Advanced Options state. `conn.modelRunners` is
  // the effective runner (override-aware) shared by ModelValidator and
  // ModelTester; the Server URL / Service ID override lives in a shared store
  // so the Advanced Options popover is identical on every page.
  const conn = useModelRunnerConnection();
  const modelRunners = conn.modelRunners;

  const [uploadStatus, setUploadStatus] = useState<{
    message: string;
    severity: 'info' | 'success' | 'error';
    progress?: number;
  } | null>(null);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  // Files whose last load failed, by path, with the reason. Without this a failure looks like a load
  // that is still going on.
  const [loadFailures, setLoadFailures] = useState<Record<string, string>>({});
  const loadsRunning = useRef(new Map<string, ReturnType<typeof loadFileContent>>());
  const [unsavedChanges, setUnsavedChanges] = useState<{[key: string]: string}>({});
  const [showComments, setShowComments] = useState(false);
  const [activeTab, setActiveTab] = useState<'files' | 'review'>(() => {
    const tabParam = searchParams.get('tab');
    if (tabParam?.startsWith('@')) {
      return 'files';
    }
    return (tabParam as 'files' | 'review') || 'files';
  });
  const [artifactInfo, setArtifactInfo] = useState<ArtifactInfo | null>(null);
  // THE CHECKLIST IS OWNED HERE, not by the review tab, and that is the whole point of putting
  // it this high. Switching to Files unmounts the review tab, and a reviewer goes to Files to
  // read the documentation and look at the weights, which is exactly when they have most to
  // mark. Held one level down, every tick made before that trip is gone on the way back.
  // Keyed to the artifact, so a move from one model's edit page to another's starts a clean
  // checklist rather than carrying the previous model's marks over.
  const reviewChecklist = useReviewChecklist(artifactId);
  /** Text of the Advanced Artifact Editor. */
  const [hasUnsavedRecord, setHasUnsavedRecord] = useState(false);
  const hasUnsaved = Object.keys(unsavedChanges).length > 0 || reviewChecklist.isUnderway || hasUnsavedRecord;
  useEffect(() => {
    onUnsaved(hasUnsaved);
    return () => onUnsaved(false);
  }, [hasUnsaved, onUnsaved]);
  const [showPublishDialog, setShowPublishDialog] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState<string | null>(null);
  const [isStaged, setIsStaged] = useState<boolean>(version === 'stage');
  // The code editors fill what is left under the toolbars, so their last line stays in the window.
  const statusBarRef = useRef<HTMLDivElement>(null);
  const { ref: contentAreaRef, height: contentAreaHeight } =
    useFillToWindowBottom<HTMLDivElement>(statusBarRef);
  // Whether the artifact has a pending staged version on the server. `isStaged`
  // only tracks the ROUTE (/edit/<id>/stage), so on the published route it is
  // false even for an artifact that is in fact staged. `read()` without a
  // version never returns the `staging` field, so this is probed separately
  // with `read({ version: 'stage' })`. Used to label the stage button honestly.
  const [hasStagedVersion, setHasStagedVersion] = useState(false);
  const [showNewVersionDialog, setShowNewVersionDialog] = useState(false);
  // Weight-change safeguard: set when a user tries to add/overwrite/delete a
  // model weight file while editing an already-published version in place.
  // Changing weights of a published (committed) version would silently mutate a
  // citable release, so we block it and steer the user to create a new version.
  const [weightGuard, setWeightGuard] = useState<{ fileName: string } | null>(null);
  const [newVersionCopyFiles, setNewVersionCopyFiles] = useState(true);
  const [isCreatingVersion, setIsCreatingVersion] = useState(false);
  const [copyProgress, setCopyProgress] = useState<{
    current: number;
    total: number;
    file: string;
  } | null>(null);

  const [isContentValid, setIsContentValid] = useState<boolean>(true);
  const [hasContentChanged, setHasContentChanged] = useState<boolean>(false);
  const [isSidebarOpen, setIsSidebarOpen] = useState(() => {
    return window.innerWidth >= 1024; // 1024px is the lg breakpoint in Tailwind
  });
  // On a wide window the file panel is a column beside the editor. On a narrow one it lies ON TOP of
  // the editor, so a panel left open while the window shrinks, or while the browser is zoomed in,
  // hides the text and the caret. It closes when that happens and the menu button reopens it.
  useEffect(() => {
    if (!window.matchMedia) return;
    const wide = window.matchMedia('(min-width: 1024px)');
    const onChange = (event: MediaQueryListEvent) => {
      if (!event.matches) setIsSidebarOpen(false);
    };
    wide.addEventListener('change', onChange);
    return () => wide.removeEventListener('change', onChange);
  }, []);
  // Reviewer = may edit/commit/discard ANY model (collection rw+ or site-admin).
  // See utils/roles.ts. Whole-model deletion is not available from the editor —
  // it goes through the Deletion Request flow (mark) + admin finalize.
  const [isReviewer, setIsReviewer] = useState(false);
  // `canEditArtifact` is broader than `isReviewer`: it also covers the
  // per-artifact uploader/editor case (Hypha grants `edit`/`commit`/`put_file`
  // tokens on the artifact's `_permissions[user.id]` to uploaders, even when
  // they aren't in the collection-level permissions map). Use this in any
  // gate that semantically asks "may this user write to THIS artifact".
  const [canEditArtifact, setCanEditArtifact] = useState(false);
  // `canStageArtifact` is the STRICT subset of canEditArtifact that maps to
  // actual Hypha server-side 'edit' permission on the artifact itself.
  // Collection admins have `canEditArtifact` but NOT necessarily `canStageArtifact`
  // because Hypha's `artifact.edit({ stage: true })` checks `_permissions[user.id]`,
  // not the collection-level role. Gate Stage/Commit/Discard on this flag so
  // collection admins don't see buttons that will always fail with PermissionError.
  const [canStageArtifact, setCanStageArtifact] = useState(false);
  const [lastVersion, setLastVersion] = useState<string | null>(null);
  const [artifactType, setArtifactType] = useState<string | null>(null);
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [imageDimensions, setImageDimensions] = useState<{ width: number; height: number } | null>(null);
  const [editVersion, setEditVersion] = useState<string | undefined>(version);
  const [isLoadingFiles, setIsLoadingFiles] = useState<boolean>(false);
  const [shaDialogState, setShaDialogState] = useState<{
    isOpen: boolean;
    fileName: string;
    resolve: (value: boolean) => void;
  } | null>(null);

  const [overwriteDialogState, setOverwriteDialogState] = useState<{
    isOpen: boolean;
    fileName: string;
    resolve: (value: boolean) => void;
  } | null>(null);
  // Stored test report fetched from the test-report collection (model-runner v1.13.2+).
  const [storedTestReport, setStoredTestReport] = useState<TestResult | null>(null);
  const [isTestReportOutdated, setIsTestReportOutdated] = useState(false);
  // Max last-modified time across the model's content files. This mirrors how
  // the model-runner computes the report's `latest_remote_modified` (see
  // model_cache/cache.py) so staleness is an apples-to-apples file-mtime
  // comparison. Using the artifact's `last_modified` instead would
  // false-positive, because any manifest edit bumps it.
  const [latestModelFileModified, setLatestModelFileModified] = useState<number | null>(null);
  // Result from the most recent ModelTester run — powers the Review &
  // Publish gate (must have run a test) and the confirm-on-fail dialog
  // inside ReviewPublishArtifact (Submit for Review needs an extra
  // confirmation when status !== 'passed').
  const [lastTestResult, setLastTestResult] = useState<TestResult | null>(null);
  // Whether the user has initiated a Test Model run at least once this session.
  // Required (for a brand-new model) before Review & Publish enables — a run
  // counts even if it fails, so reviewers can see the model and help debug.
  // Reset when the artifact / staging version changes.
  const [hasTestedThisSession, setHasTestedThisSession] = useState(false);

  useEffect(() => {
    setEditVersion(version);
    setIsStaged(version === 'stage');
  }, [version]);

  // Load the stored test report from the dedicated test-report collection whenever
  // the artifact or staging mode changes. Shows inline in the Test Model pill so
  // the editor always reflects the current test outcome without re-running.
  useEffect(() => {
    // New artifact / staging version — a prior session's test run no longer counts.
    setHasTestedThisSession(false);
    if (!artifactId || !artifactType || artifactType !== 'model') {
      setStoredTestReport(null);
      setIsTestReportOutdated(false);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        // Cache-bust: the report file is overwritten in place when a model is
        // re-tested, so a plain fetch can serve a stale (e.g. previously-failed)
        // copy from the browser cache. Matches ModelTester's loadStoredReport.
        const url = `${resolveTestReportUrl(artifactId, isStaged)}&t=${Date.now()}`;
        const res = await fetch(url);
        if (cancelled || !res.ok) {
          setStoredTestReport(null);
          setIsTestReportOutdated(false);
          return;
        }
        const data = await res.json();
        if (cancelled) return;
        setStoredTestReport(data as TestResult);
        // Staleness is derived separately (see effect below) once both the
        // report and the current max content-file mtime are known.
      } catch {
        if (!cancelled) {
          setStoredTestReport(null);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [artifactId, artifactType, isStaged, artifactInfo?.id]);

  // Derive test-report staleness: the report is outdated only when a model
  // content file changed after the test ran. Both sides are file mtimes,
  // matching the model-runner's own comparison, so manifest-only edits never
  // false-positive.
  useEffect(() => {
    const reportModified = (storedTestReport as any)?.latest_remote_modified;
    setIsTestReportOutdated(
      reportModified != null &&
      latestModelFileModified != null &&
      latestModelFileModified > (reportModified as number)
    );
  }, [storedTestReport, latestModelFileModified]);

  // Auto-dismiss uploadStatus after 3s once it's a final state (success or
  // error) or a fire-and-forget info without progress. In-flight progress
  // updates (info + numeric progress) stay put so the LinearProgress keeps
  // rendering until the operation completes.
  useEffect(() => {
    if (!uploadStatus?.message) return;
    if (uploadStatus.severity === 'info' && typeof uploadStatus.progress === 'number') return;
    const t = setTimeout(() => setUploadStatus(null), 3000);
    return () => clearTimeout(t);
  }, [uploadStatus]);

  useEffect(() => {
    // Read isConnecting from live store state (not the stale closure) so we
    // don't redirect while an auto-login is still in flight. Effects fire in
    // mounting order: LoginButton sets isConnecting=true synchronously before
    // this effect runs, but the closure value is frozen at render time.
    const currentlyConnecting = useHyphaStore.getState().isConnecting;
    if (!isLoggedIn && !currentlyConnecting) {
      navigate('/');
    }
  }, [isLoggedIn, navigate]);

  useEffect(() => {
    if (artifactId && artifactManager && isLoggedIn) {
      loadArtifactFiles(version);
    }
  }, [artifactId, artifactManager, isLoggedIn, version]);

  useEffect(() => {
    if (artifactInfo?.versions && artifactInfo.versions.length > 0) {
      const lastVersionObj = artifactInfo.versions[artifactInfo.versions.length - 1];
      setLastVersion(lastVersionObj.version);
    } else {
      setLastVersion(null);
    }
  }, [artifactInfo]);

  // Hypha reports the staging intent via a marker entry in `artifactInfo.staging`
  // (see hypha artifact.py `convert_legacy_staging` / `edit`): 'edit_version'
  // overwrites the latest committed version in place, 'new_version' appends a
  // fresh version, 'new_artifact' is a never-committed draft.
  const stagingIntent = useMemo<string | null>(() => {
    const marker = (artifactInfo?.staging || []).find((s: any) => s && s._intent);
    return (marker?._intent as string) ?? null;
  }, [artifactInfo?.staging]);

  // True only when the current session edits an already-published version in
  // place. Weight-file changes are blocked in this state (see weightGuard).
  const isEditingPublishedInPlace =
    (artifactInfo?.versions?.length ?? 0) > 0 && stagingIntent === 'edit_version';

  // Whether a file path is a declared model weight file. Mirrors the green
  // "weight" badge in the file list: checks the committed config.download_weights
  // map, the staged download_weight flags, and the manifest `weights[*].source`.
  const isWeightFilePath = (path: string): boolean => {
    const normalized = path.startsWith('./') ? path.substring(2) : path;
    const downloadWeights = artifactInfo?.config?.download_weights;
    if (downloadWeights && (downloadWeights[path] > 0 || downloadWeights[normalized] > 0)) {
      return true;
    }
    const staged = artifactInfo?.staging;
    if (Array.isArray(staged) && staged.some(
      (item: any) => item?.path === path && item?.download_weight > 0
    )) {
      return true;
    }
    return extractWeightFiles(artifactInfo?.manifest).some(
      (weightPath) => weightPath === normalized ||
        normalized.endsWith(`/${weightPath}`) ||
        weightPath.endsWith(`/${normalized}`)
    );
  };

  const isTextFile = (filename: string): boolean => {
    const textExtensions = [
      '.txt', '.yml', '.yaml', '.json', '.md', '.py', 
      '.js', '.ts', '.jsx', '.tsx', '.css', '.html',
      '.ijm'
    ];
    return textExtensions.some(ext => filename.toLowerCase().endsWith(ext));
  };

  const isImageFile = (filename: string): boolean => {
    const imageExtensions = ['.png', '.jpg', '.jpeg', '.gif'];
    return imageExtensions.some(ext => filename.toLowerCase().endsWith(ext));
  };

  const formatFileSize = (bytes: number): string => {
    if (bytes === 0) return '0 Bytes';
    const k = 1024;
    const sizes = ['Bytes', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
  };

  const getImageDataUrl = async (content: string | ArrayBuffer, fileName: string): Promise<string> => {
    if (typeof content === 'string') {
      const encoder = new TextEncoder();
      const uint8Array = encoder.encode(content);
      content = uint8Array.buffer as ArrayBuffer;
    }
    
    const extension = fileName.toLowerCase().split('.').pop() || '';
    const bytes = new Uint8Array(content as ArrayBuffer);
    const binary = bytes.reduce((data, byte) => data + String.fromCharCode(byte), '');
    const base64 = btoa(binary);
    
    const mimeType = `image/${extension === 'jpg' ? 'jpeg' : extension}`;
    return `data:${mimeType};base64,${base64}`;
  };

  const getEditorLanguage = (filename: string): string => {
    const extension = filename.toLowerCase().split('.').pop() || '';
    const languageMap: Record<string, string> = {
      'py': 'python',
      'js': 'javascript',
      'ts': 'typescript',
      'jsx': 'javascript',
      'tsx': 'typescript',
      'css': 'css',
      'html': 'html',
      'json': 'json',
      'yml': 'yaml',
      'yaml': 'yaml',
      'md': 'markdown',
      'txt': 'plaintext',
      'ijm': 'javascript'
    };
    return languageMap[extension] || 'plaintext';
  };

  // Read the artifact manifest fresh from the server (stage version).
  // Used right before merging `file_sha256` so concurrent uploads don't
  // clobber each other by writing back a stale React snapshot of the manifest.
  const readLatestManifest = async (): Promise<Record<string, any>> => {
    const fallback = (artifactInfo?.manifest as Record<string, any>) || {};
    if (!artifactManager || !artifactId) return fallback;
    try {
      const fresh = await artifactManager.read({
        artifact_id: artifactId,
        version: 'stage',
        _rkwargs: true
      });
      return (fresh?.manifest as Record<string, any>) || fallback;
    } catch (error) {
      console.error('Failed to read latest manifest from server; falling back to local snapshot', error);
      return fallback;
    }
  };

  // Commit only if the artifact is still in staging mode on the server.
  // The auto-stage shortcut for writers (handleSave / onDrop / handleDeleteFile)
  // can race with itself: a concurrent click, the setTimeout(handleSave, 100)
  // recursion that updates rdf.yaml, or a prior iteration in onDrop may have
  // already committed the same staging area. Reading first turns that race
  // from an `AssertionError: Artifact must be in staging mode to commit` into
  // a no-op, since the changes have already landed in the committed version.
  /**
   * Mint a Zenodo version for the artifact just committed.
   *
   * Real Zenodo is refused unless opted in, because a DOI is permanent: see
   * utils/zenodoMint. The outcome is logged rather than surfaced, except for a
   * genuine failure, which goes to the failure log so it can reach a report.
   */
  const mintAfterCommit = async (step: string) => {
    const outcome = await mintZenodoVersion({
      artifactManager,
      artifactId: artifactId!,
      config: (artifactInfo as any)?.config,
    });
    if (outcome.status === 'failed') {
      logFailure(outcome.error, {
        operation: 'edit',
        step: `zenodo-mint (${step}, target ${outcome.target})`,
        artifactId,
      });
    } else {
      console.log(`[zenodo-mint:${step}]`, JSON.stringify(outcome));
    }
  };

  const commitIfStaged = async (comment: string): Promise<void> => {
    if (!artifactManager || !artifactId) return;

    // Sync authors/maintainers into config.permissions before committing, so
    // the grant lands in base config (permission checks never read the staged
    // overlay). Read the authoritative staged state first — list/route state
    // may not carry `.staging`. Best-effort: a failure here must not block
    // the commit itself.
    try {
      const currentArtifact = await artifactManager.read({
        artifact_id: artifactId,
        stage: true,
        _rkwargs: true
      });
      if (currentArtifact.staging) {
        const currentConfig = (currentArtifact.config as Record<string, any>) || {};
        const contributorPermissions = buildContributorPermissions(
          currentArtifact.manifest,
          currentConfig.permissions as Record<string, string> | undefined,
          currentConfig.contributor_permission_keys as string[] | undefined,
        );
        await artifactManager.edit({
          artifact_id: artifactId,
          config: {
            ...currentConfig,
            permissions: contributorPermissions.permissions,
            contributor_permission_keys: contributorPermissions.contributorKeys
          },
          stage: true,
          _rkwargs: true
        });
      }
    } catch (permErr) {
      logFailure(permErr, { operation: 'edit', step: 'sync-contributor-permissions', artifactId });
    }

    // Don't gate on a client-side `staging` field: the default (committed) read
    // reports staging=null by backend design — it's only surfaced on a
    // stage=true read. Instead attempt the commit and treat the backend's
    // "Artifact must be in staging mode to commit" assertion (already committed /
    // nothing staged) as a no-op. This preserves the auto-stage race-tolerance
    // (handleSave / onDrop / the setTimeout recursion may have already committed).
    // Name the Hypha version after the model's own RDF version, so the two stop
    // drifting apart. Forward only: existing artifacts keep the version names
    // they already have, and migrating them is a separate decision nobody has taken.
    //
    // Only on a NEW version. An in-place edit_version must keep the name of the
    // version it is overwriting, and renaming it would silently move a published
    // identifier.
    //
    // The RDF version is used VERBATIM, not normalised and never invented. The
    // collection carries `0.1.0`, `1`, `1.2` and `1.0.0`, and the point of this
    // change is that the Hypha version mirrors whatever the model declares.
    const rdfVersion = String((artifactInfo?.manifest as any)?.version ?? '').trim();
    const existingVersionNames = (artifactInfo?.versions ?? []).map((v: any) => String(v?.version));
    const namingNewVersion = stagingIntent === 'new_version' && Boolean(rdfVersion);

    // The bump guard. Committing a new version while the RDF still declares the
    // version already published would either collide or silently produce two
    // Hypha versions claiming to be the same model version.
    if (namingNewVersion && existingVersionNames.includes(rdfVersion)) {
      throw new Error(
        `This model already has a published version ${rdfVersion}. ` +
          `Bump the \`version\` field in the RDF before publishing a new one, ` +
          `so the published version and the model's own version stay in step.`,
      );
    }

    try {
      await artifactManager.commit({
        artifact_id: artifactId,
        comment,
        ...(namingNewVersion ? { version: rdfVersion } : {}),
        _rkwargs: true
      });
    } catch (err) {
      const msg = String((err as any)?.message ?? err);
      if (/staging mode to commit|must be in staging/i.test(msg)) return;
      throw err;
    }
    // every model-change commit mints a Zenodo version. Runs AFTER
    // the commit succeeded and deliberately cannot fail it: the artifact state is
    // already correct, so a Zenodo outage must not read as a failed save.
    await mintAfterCommit('commit');
  };


  const handleStageForEditing = async () => {
    if (!artifactManager || !artifactId) return;
    try {
      setUploadStatus({ message: 'Preparing staged version for editing...', severity: 'info' });
      await artifactManager.edit({ artifact_id: artifactId, stage: true, _rkwargs: true });
      navigate(`/edit/${encodeURIComponent(artifactId)}/stage`);
    } catch (error) {
      logFailure(error, { operation: 'edit', step: 'edit(stage=true)', artifactId });
      setUploadStatus({ message: 'Failed to stage artifact for editing', severity: 'error' });
      showError('Failed to stage artifact for editing', error, artifactId);
    }
  };

  const handleCommitChanges = async () => {
    if (!artifactManager || !artifactId) return;
    try {
      setUploadStatus({ message: 'Committing changes...', severity: 'info' });
      await commitIfStaged('Updated model');
      navigate(`/edit/${encodeURIComponent(artifactId)}`);
    } catch (error) {
      logFailure(error, { operation: 'edit', step: 'commit', artifactId });
      setUploadStatus({ message: 'Failed to commit changes', severity: 'error' });
      showError('Failed to commit changes', error, artifactId);
    }
  };

  const handleDiscardChanges = async () => {
    // Temporarily disabled — see the disabled Discard button below. The Hypha
    // `discard` deletes in-place staged files from the committed version without
    // restoring them, permanently losing committed content. Guard here too so
    // the destructive call can never fire while the button is disabled.
    console.warn('Discard is temporarily disabled pending a Hypha backend fix.');
    return;
    // eslint-disable-next-line no-unreachable
    if (!artifactManager || !artifactId) return;
    try {
      setUploadStatus({ message: 'Discarding staged changes...', severity: 'info' });
      await artifactManager.discard({ artifact_id: artifactId, _rkwargs: true });
      navigate(`/edit/${encodeURIComponent(artifactId)}`);
    } catch (error) {
      logFailure(error, { operation: 'edit', step: 'discard', artifactId });
      setUploadStatus({ message: 'Failed to discard changes', severity: 'error' });
    }
  };

  const loadArtifactFiles = async (versionOverride?: string) => {
    if (!artifactManager || !artifactId || !server) return;
    // Use the override if provided, otherwise fall back to state
    const currentVersion = versionOverride || editVersion;
    const currentIsStaged = (versionOverride || version) === 'stage';
    try {
      setIsLoadingFiles(true);
      setUploadStatus({
        message: 'Loading files...',
        severity: 'info'
      });
      if (!artifactId) {
        setUploadStatus({
          message: 'No artifact ID',
          severity: 'error'
        });
        setIsLoadingFiles(false);
        return;
      }
      // Get artifact info
      const artifact = await artifactManager.read({
        artifact_id: artifactId,
        version: currentVersion,
        _rkwargs: true
      });
      console.log("DEBUG:", {artifact, currentVersion})
      if(!currentVersion) {
        // get the last value of .versions
        setEditVersion(artifact.versions[artifact.versions.length - 1].version);
      }

      // Set artifact type from manifest
      setArtifactType(artifact.manifest?.type || null);

      // Check collection admin status + per-artifact edit rights
      try {
        const collection = await artifactManager.read({
          artifact_id: 'bioimage-io/bioimage.io',
          _rkwargs: true
        });

        if (user) {
          // Collection-wide reviewer role (edit/commit/discard any model) and
          // the stricter delete-capable admin role. See utils/roles.ts.
          const isReviewer = getIsReviewer(user, collection.config);
          setIsReviewer(isReviewer);

          // Per-artifact rights reflect the actual Hypha permission on THIS
          // artifact, so staging gates on them (not the broad role).
          const { isUploader, hasArtifactEdit } = getArtifactRights(user, artifact);
          setCanEditArtifact(isReviewer || hasArtifactEdit || isUploader);
          setCanStageArtifact(hasArtifactEdit || isUploader);
        }
      } catch (error) {
        console.error('Error checking reviewer status:', error);
        setIsReviewer(false);
        setCanEditArtifact(false);
        setCanStageArtifact(false);
      }

      setArtifactInfo(artifact);

      // On the published route, find out whether a staged version is already
      // pending so the stage button can say "Continue" rather than "Stage".
      // Returns staging: null (rather than throwing) when nothing is staged.
      if (currentIsStaged) {
        setHasStagedVersion(true);
      } else {
        try {
          const staged = await artifactManager.read({
            artifact_id: artifactId,
            version: 'stage',
            _rkwargs: true
          });
          setHasStagedVersion(!!staged?.staging);
        } catch (error) {
          // Non-fatal: fall back to the plain "Stage for Editing" label.
          console.warn('Could not determine staging state:', error);
          setHasStagedVersion(false);
        }
      }

      // List all files using the correct version
      const fileList = await artifactManager.list_files({
        artifact_id: artifactId || '',
        version: currentIsStaged ? 'stage' : 'latest',
        _rkwargs: true
      });

      // Hide internal platform files (e.g. comments.json) from the file list so
      // they can't be accidentally edited or deleted — by anyone, incl. admins.
      const visibleFiles = (fileList || []).filter((file: any) => !isInternalArtifactFile(file.name));

      // Track the max content-file mtime so the test-report staleness check
      // compares like-for-like file mtimes.
      setLatestModelFileModified(maxModelFileMtime(visibleFiles));

      if (visibleFiles.length === 0) {
        setFiles([]);
        setUploadStatus({
          message: currentIsStaged ? 'New version created. Upload files to get started.' : 'No files found',
          severity: currentIsStaged ? 'info' : 'error'
        });
        setIsLoadingFiles(false);
        return;
      }

      // Convert the file list to FileNode format without fetching content
      const nodes: FileNode[] = visibleFiles.map((file: any) => ({
        name: file.name,
        path: file.name,
        isDirectory: file.type === 'directory',
        children: file.type === 'directory' ? [] : undefined,
      }));

      setFiles(nodes);
      setUploadStatus({
        message: 'Files loaded successfully',
        severity: 'success'
      });
      setIsLoadingFiles(false);

      // Preserve the current tab state
      const currentTab = searchParams.get('tab');
      if (currentTab) {
        // If we're in review tab or have a specific file selected, maintain that state
        if (currentTab === 'review' || currentTab.startsWith('@')) {
          handleTabChange(currentTab === 'review' ? 'review' : 'files', 
            currentTab.startsWith('@') ? currentTab.substring(1) : undefined);
        }
      }

    } catch (error) {
      console.error('Error loading artifact files:', error);
      setUploadStatus({
        message: 'Error loading files',
        severity: 'error'
      });
      setIsLoadingFiles(false);
    }
  };

  const loadFileContent = async (file: FileNode) => {
    if (!artifactManager || file.isDirectory) return;
    setLoadFailures(({ [file.path]: _earlier, ...others }) => others);

    try {
      setUploadStatus({
        message: 'Loading file content...',
        severity: 'info'
      });

      const url = await artifactManager.get_file({
        artifact_id: artifactId || '',
        file_path: file.path,
        version: editVersion,
        _rkwargs: true
      });
      
      // For text or image files, download the full content
      if (isTextFile(file.name) || isImageFile(file.name)) {
        const response = requireFile(await fetch(url));
        const content = isTextFile(file.name) ? 
          await response.text() : 
          await response.arrayBuffer();

        setUploadStatus({
          message: 'File loaded successfully',
          severity: 'success'
        });

        return content;
      } 
      // For unknown file types, just get the size using a HEAD request or Range request
      else {

        // If HEAD request fails or doesn't return content-length, try a Range request
        const rangeResponse = await fetch(url, {
          headers: {
            Range: 'bytes=0-1' // Just get the first byte to determine file existence and size
          }
        });
        const size = sizeFromFirstBytes(rangeResponse);

        setUploadStatus({
          message: 'File info loaded successfully',
          severity: 'success'
        });
        
        // Return a placeholder with size info
        return {
          fileSize: size,
          type: 'size-only' as const
        };
      }
    } catch (error) {
      console.error('Error fetching file content:', error);
      const reason = describeLoadFailure(error);
      setLoadFailures(prev => ({ ...prev, [file.path]: reason }));
      setUploadStatus({
        message: `${file.name} could not be loaded`,
        severity: 'error'
      });
    }
  };

  /**
   * The content of a file, loaded once however many ask for it at the same time.
   *
   * Choosing a file asks twice: the choice goes into the address, and the effect that follows the
   * address chooses it again. As two loads, one that failed could hide the one that worked.
   */
  const fetchFileContent = (file: FileNode): ReturnType<typeof loadFileContent> => {
    const key = `${artifactId}/${editVersion}/${file.path}`;
    const running = loadsRunning.current.get(key);
    if (running) return running;
    const load = loadFileContent(file).finally(() => loadsRunning.current.delete(key));
    loadsRunning.current.set(key, load);
    return load;
  };

  /**
   * Load a file into the editor.
   *
   * `preserveTab` loads the file WITHOUT switching to the Files tab. The
   * review panel derives its state (validation, unsaved changes, the Test
   * Model gate) from the loaded RDF file, so the RDF has to be read even when
   * the user asked for the Review tab. Rewriting the tab param there is what
   * made `?tab=review` deep links bounce into the editor.
   */
  const handleFileSelect = async (file: FileNode, options?: { preserveTab?: boolean }) => {
    // First check if the file still exists in our files array
    const fileExists = files.some(f => f.path === file.path);
    if (!fileExists) {
      setUploadStatus({
        message: `File ${file.name} no longer exists`,
        severity: 'error'
      });
      return;
    }

    // Only update URL if it's different from current selection
    const currentPath = searchParams.get('tab')?.substring(1);
    if (!options?.preserveTab && currentPath !== file.path) {
      handleTabChange('files', file.path);
    }
    
    setSelectedFile(file);
    setImageUrl(null);
    
    // Only fetch content if it hasn't been loaded yet. An empty file HAS been loaded, as ''.
    if (file.content == null) {
      const content = await fetchFileContent(file);
      if (content != null) {
        // Create updated file with content
        const updatedFile = { ...file, content };
        
        // Update selected file, unless another one was chosen while this was loading
        setSelectedFile(prev => prev?.path === file.path ? updatedFile : prev);
        
        // Update file in files array while preserving other files
        setFiles(prevFiles => 
          prevFiles.map(f => 
            f.path === file.path ? updatedFile : f
          )
        );

        // If the file is an image, generate URL
        if (isImageFile(file.name) && (typeof content === 'string' || content instanceof ArrayBuffer)) {
          try {
            const url = await getImageDataUrl(content, file.name);
            setImageUrl(url);
          } catch (error) {
            console.error('Error generating image URL:', error);
            setLoadFailures(prev => ({ ...prev, [file.path]: 'It is not an image this page can show.' }));
          }
        }
      }
    } else if (isImageFile(file.name) && (typeof file.content === 'string' || file.content instanceof ArrayBuffer)) {
      // If content is already loaded and it's an image, just generate the image URL
      try {
        const url = await getImageDataUrl(file.content, file.name);
        setImageUrl(url);
      } catch (error) {
        console.error('Error generating image URL:', error);
        setLoadFailures(prev => ({ ...prev, [file.path]: 'It is not an image this page can show.' }));
      }
    }
  };

  // Update the validateRdfContent function
  const validateRdfContent = (content: string, artifactId: string, artifactEmoji: string | null, userEmail: string): ValidationResult => {
    try {
      const manifest = yaml.load(content) as any;
      const errors: string[] = [];

      // Check if id matches
      const shortId = artifactId.split('/').pop() || '';
      if (manifest.id !== shortId) {
        errors.push(`The 'id' field must be "${shortId}"`);
      }

      // Check if id_emoji matches.
      //
      // ABSENT, NULL AND EMPTY ALL MEAN "this artifact has no assigned emoji", and all three
      // reach this line. The caller coerces the stored side with `|| null`, while a yaml file
      // that simply has no `id_emoji` key gives `undefined`. Comparing the two raw made
      // `undefined !== null` true, so the editor refused EVERY save on an artifact without an
      // emoji, including one that did not touch the emoji at all, and then asked for the field
      // to be set to the four-character string "null". `emojiFieldError` is where that comparison
      // and its wording now live, so both can be tested without the editor.
      const idEmojiError = emojiFieldError(artifactEmoji, manifest.id_emoji, "The 'id_emoji' field");
      if (idEmojiError) {
        errors.push(idEmojiError);
      }

      // Only check uploader email if not a reviewer (moderators may edit
      // other users' models, so their own email need not match the uploader).
      if (!isReviewer) {
        // Check uploader email only if it exists
        if (manifest.uploader?.email && manifest.uploader.email !== userEmail) {
          errors.push(`The uploader email must be "${userEmail}"`);
        }

        // Check legacy nickname fields
        if (manifest.config?.bioimageio?.nickname && manifest.config.bioimageio.nickname !== shortId) {
          errors.push(`Legacy nickname field 'config.bioimageio.nickname' must be "${shortId}"`);
        }
        // Same comparison as above, for the same reason. The surrounding test keeps the old
        // behaviour of ignoring the legacy field when it is absent: only a field that IS there
        // has to agree.
        if (manifest.config?.bioimageio?.nickname_icon) {
          const iconError = emojiFieldError(
            artifactEmoji,
            manifest.config.bioimageio.nickname_icon,
            "Legacy nickname field 'config.bioimageio.nickname_icon'",
          );
          if (iconError) {
            errors.push(iconError);
          }
        }
      }

      return {
        success: errors.length === 0,
        errors
      };
    } catch (error) {
      return {
        success: false,
        errors: ['Invalid YAML format']
      };
    }
  };

  const handleEditorChange = (value: string | undefined, file: FileNode) => {
    if (!value || !file) return;
    
    // Create updated file with new content
    const updatedFile = { ...file, content: value, edited: true };
    
    // Update files array while preserving other files
    setFiles(prevFiles => 
      prevFiles.map(f => 
        f.path === file.path ? updatedFile : f
      )
    );
    
    // Update selected file
    setSelectedFile(updatedFile);
    
    // Store unsaved changes
    setUnsavedChanges(prev => ({
      ...prev,
      [file.path]: value
    }));

    // If this is the RDF spec file, mark content as changed and invalidate previous validation
    if (endsWithRdfFileName(file.path)) {
      setHasContentChanged(true);
      setIsContentValid(false);
    }
  };

  const handleSave = async (file: FileNode, contentOverride?: string, sha256Override?: { path: string, sha: string }): Promise<boolean> => {
    // Determine content to save: priority to override, then unsaved changes
    const contentToSave = contentOverride || unsavedChanges[file.path];
    
    if (!artifactManager || !contentToSave) return false;

    // Saving is only allowed when the artifact is in staging mode.
    // Use the "Stage for Editing" button to create a staged session first.
    if (!isStaged) {
      setUploadStatus({
        message: 'Stage this artifact for editing before saving.',
        severity: 'error'
      });
      return false;
    }

    // Check if this is an RDF file with changes that haven't been validated
    // Use contentToSave for validation instead of looking up unsavedChanges again
    if (endsWithRdfFileName(file.path) && (hasContentChanged || contentOverride) && !isContentValid) {
      // If it's an RDF file and has changes that haven't been validated, run validation first
      if (!user?.email) {
        setValidationErrors(['You must be logged in to save changes']);
        return false;
      }

      // Validate the content
      const validation = validateRdfContent(
        contentToSave,
        artifactInfo?.id || "",
        artifactInfo?.manifest?.id_emoji || null,
        user.email
      );

      if (!validation.success) {
        // Show validation errors
        setValidationErrors(validation.errors);
        setUploadStatus({
          message: 'Validation failed. Please fix the errors before saving.',
          severity: 'error'
        });
        return false;
      }
      
      // Mark content as valid if validation passes
      setIsContentValid(true);
      setHasContentChanged(false);
    }

    try {
      setUploadStatus({
        message: 'Saving changes...',
        severity: 'info'
      });

      // Track the final content that was uploaded (may be modified during save)
      let finalSavedContent: string = contentToSave;

      try {
        // For the RDF spec file, validate content before saving
        if (endsWithRdfFileName(file.path)) {
          if (!user?.email) {
            setValidationErrors(['You must be logged in to save changes']);
            return false;
          }

          // Parse the YAML content
          let content = contentToSave;
          let manifest = yaml.load(content) as any;

          // Only add/update uploader info if not a reviewer and uploader is missing
          // (a moderator saving another user's model must not overwrite the uploader).
          if (!isReviewer) {
            if (!manifest.uploader?.email) {
              manifest.uploader = {
                ...manifest.uploader,
                email: user.email
              };
              // Update the content with new uploader info
              content = yaml.dump(manifest);
              // Update unsaved changes with new content if not using override
              if (!contentOverride) {
                setUnsavedChanges(prev => ({
                  ...prev,
                  [file.path]: content
                }));
              }
            }
          }

          // Proceed with full validation
          const validation = validateRdfContent(
            content,
            artifactInfo?.id || '',
            artifactInfo?.manifest?.id_emoji || null,
            user.email
          );

          if (!validation.success) {
            setValidationErrors(validation.errors);
            return false;
          }

          try {
            // Get the existing manifest to preserve fields like status.
            // Read fresh from the server (stage) so we don't overwrite concurrent
            // file_sha256 updates with a stale React snapshot.
            const existingManifest = await readLatestManifest();

            // Get file_sha256 map from the existing manifest
            const existingFileSha256Map: Record<string, string> = (existingManifest as any).file_sha256 || {};
            
            // Merge with override if provided to ensure we check against latest SHA even if artifactInfo is stale
            const fileSha256Map: Record<string, string> = {
              ...existingFileSha256Map,
              ...(sha256Override ? { [sha256Override.path]: sha256Override.sha } : {})
            };
            
            // Update sha256 values for all source fields in the manifest
            const { updated: sha256Updated, updatedPaths } = updateManifestSha256(manifest, fileSha256Map);
            
            if (sha256Updated) {
              // Re-dump the manifest with updated sha256 values
              content = yaml.dump(manifest);
              // Track the final content that will be saved
              finalSavedContent = content;
              // Update unsaved changes with new content if not using override
              if (!contentOverride) {
                setUnsavedChanges(prev => ({
                  ...prev,
                  [file.path]: content
                }));
              }
              
              // Show notifications for each updated file
              // updatedPaths.forEach(path => {
              //   // Don't show notification for the file we just manually overrode
              //   if (!sha256Override || path !== sha256Override.path) {
              //     addSha256Notification(path);
              //   }
              // });
              
              // Update files state and selectedFile to refresh the editor
              setFiles(prevFiles =>
                prevFiles.map(f =>
                  endsWithRdfFileName(f.path)
                    ? { ...f, content: content, edited: true }
                    : f
                )
              );

              // If the RDF spec file is currently selected, update selectedFile to refresh editor
              setSelectedFile(prev =>
                prev && endsWithRdfFileName(prev.path)
                  ? { ...prev, content: content, edited: true }
                  : prev
              );
            }
            
            // Update finalSavedContent with the content being uploaded
            finalSavedContent = content;
            
            // Merge the existing manifest with the new one from the editor
            // `status` is a platform-controlled field owned by the review flow
            // (request-review / revision / accepted / published / deletion-requested).
            // It isn't part of the bioimageio spec, so strip it from the user's
            // rdf.yaml-derived manifest — otherwise a user could set their own
            // status by adding a `status:` line. Keep the existing value instead.
            // (id / id_emoji are already enforced by validateRdfContent.)
            const manifestWithoutStatus: Record<string, any> = { ...(manifest || {}) };
            delete manifestWithoutStatus.status;
            const mergedManifest: Record<string, any> = {
              ...existingManifest,
              ...manifestWithoutStatus
            };

            // Upload the rdf.yaml file
            // Note: Regular users are blocked at the top of handleSave when not in staging mode
            // Collection admins can reach here when not staged (they create a temporary stage)
            // Calculate SHA256 before uploading
            let fileSha256: string | null = null;
            try {
              fileSha256 = await calculateSHA256(content);
              console.log('📄 Uploading file:', {
                name: file.name,
                path: file.path,
                size: content.length,
                sha256: fileSha256
              });
            } catch (error) {
              console.error('Error calculating SHA256:', error);
            }

            // Update file_sha256 in manifest
            if (fileSha256) {
              mergedManifest.file_sha256 = {
                ...((existingManifest as any).file_sha256 || {}),
                [file.path]: fileSha256
              };
            }

            // Get the presigned URL for uploading
            const presignedUrl = await artifactManager.put_file({
              artifact_id: artifactId,
              file_path: file.path,
              _rkwargs: true
            });

            // Upload the file content
            const response = await fetch(presignedUrl, {
              method: 'PUT',
              body: content,
              headers: {
                'Content-Type': '' // important for s3
              }
            });

            if (!response.ok) {
              throw new Error('Failed to upload file');
            }

            // Update the manifest
            await artifactManager.edit({
              artifact_id: artifactId,
              manifest: mergedManifest, // Use the merged manifest
              stage: isStaged,
              _rkwargs: true
            });

            // Update local state
            if ('type' in mergedManifest) { // Use mergedManifest here
              setArtifactType(mergedManifest.type as string);
            }
            
            // Update artifactInfo with new manifest
            setArtifactInfo(prev => prev ? {
              ...prev,
              manifest: {
                ...prev.manifest,
                ...mergedManifest // Use mergedManifest here
              }
            } : null);

          } catch (error) {
            console.error('Error saving RDF spec file:', error);
            setUploadStatus({
              message: `Error saving ${rdfFileName}`,
              severity: 'error'
            });
            return false;
          }
        } else {
          // Handle non-RDF files
          const content = contentToSave;
          
          // Calculate SHA256 before uploading
          let fileSha256: string | null = null;
          try {
            fileSha256 = await calculateSHA256(content);
            console.log('📄 Uploading file:', {
              name: file.name,
              path: file.path,
              size: typeof content === 'string' ? content.length : (content as ArrayBuffer).byteLength,
              sha256: fileSha256
            });
          } catch (error) {
            console.error('Error calculating SHA256:', error);
          }
          
          const presignedUrl = await artifactManager.put_file({
            artifact_id: artifactId,
            file_path: file.path,
            _rkwargs: true
          });

          const response = await fetch(presignedUrl, {
            method: 'PUT',
            body: content,
            headers: {
              'Content-Type': '' // important for s3
            }
          });

          if (!response.ok) {
            throw new Error('Failed to upload file');
          }

          // Update manifest with file_sha256
          if (fileSha256) {
            // Read fresh from the server so concurrent uploads of other
            // files don't lose their just-written file_sha256 entries.
            const existingManifest = await readLatestManifest();
            await artifactManager.edit({
              artifact_id: artifactId,
              manifest: {
                ...existingManifest,
                file_sha256: {
                  ...((existingManifest as any).file_sha256 || {}),
                  [file.path]: fileSha256
                }
              },
              stage: isStaged,
              _rkwargs: true
            });

            // Update local artifactInfo
            setArtifactInfo(prev => prev ? {
              ...prev,
              manifest: {
                ...prev.manifest,
                file_sha256: {
                  ...((prev.manifest as Record<string, any>)?.file_sha256 || {}),
                  [file.path]: fileSha256
                }
              } as typeof prev.manifest
            } : null);

            // Check if the RDF spec file needs sha256 update for this file
            try {
              const rdfFile = files.find(f => endsWithRdfFileName(f.path));
              if (rdfFile) {
                // Get the current RDF spec file content
                let rdfContent: string | null = null;
                if (unsavedChanges[rdfFileName]) {
                  rdfContent = unsavedChanges[rdfFileName];
                } else if (rdfFile.content && typeof rdfFile.content === 'string') {
                  rdfContent = rdfFile.content;
                } else if (!rdfFile.content) {
                  const fetchedContent = await fetchFileContent(rdfFile);
                  if (typeof fetchedContent === 'string') {
                    rdfContent = fetchedContent;
                  }
                }

                if (rdfContent) {
                  const { updated, newRdfContent } = updateRdfFileReference(
                    rdfContent,
                    file.name,
                    fileSha256
                  );

                  if (updated && newRdfContent) {
                    setUnsavedChanges(prev => ({
                      ...prev,
                      [rdfFileName]: newRdfContent
                    }));
                    setFiles(prevFiles =>
                      prevFiles.map(f =>
                        endsWithRdfFileName(f.path)
                          ? { ...f, content: newRdfContent, edited: true }
                          : f
                      )
                    );
                    setSelectedFile(prev =>
                      prev && endsWithRdfFileName(prev.path)
                        ? { ...prev, content: newRdfContent, edited: true }
                        : prev
                    );

                    // Trigger save for the RDF spec file (this will use the normal save flow)
                    const rdfFileNode: FileNode = {
                      name: rdfFileName,
                      path: rdfFileName,
                      content: newRdfContent,
                      isDirectory: false,
                      edited: true
                    };
                    // Use setTimeout to allow state to update before triggering save
                    setTimeout(() => {
                      handleSave(rdfFileNode, newRdfContent, { path: file.path, sha: fileSha256! });
                    }, 100);
                  }
                }
              }
            } catch (error) {
              console.error(`Error updating sha256 in ${rdfFileName}:`, error);
            }
          }
        }

        // Update the local state with the final saved content (which may have been modified during save)
        setFiles(prevFiles => prevFiles.map(f =>
          f.path === file.path
            ? { ...f, content: finalSavedContent, edited: false }
            : f
        ));

        // If this file is currently selected, update selectedFile too
        setSelectedFile(prev =>
          prev?.path === file.path
            ? { ...prev, content: finalSavedContent, edited: false }
            : prev
        );

        // Clear unsaved changes for this file
        setUnsavedChanges(prev => {
          const newState = { ...prev };
          delete newState[file.path];
          return newState;
        });

        setUploadStatus({
          message: 'Changes saved',
          severity: 'success'
        });

        // Refresh the max content-file mtime after a staged save: the file we
        // just wrote has a new mtime, so re-list and recompute. The derived
        // staleness effect picks this up and re-evaluates against the report.
        if (isStaged && storedTestReport) {
          try {
            const freshFiles = await artifactManager.list_files({
              artifact_id: artifactId,
              version: 'stage',
              _rkwargs: true,
            });
            setLatestModelFileModified(maxModelFileMtime(freshFiles));
          } catch {
            // Leave the current mtime/outdated flag unchanged if the re-list fails
          }
        }
        return true;

      } catch (error) {
        console.error('Error in save process:', error);
        setUploadStatus({
          message: 'Error saving changes',
          severity: 'error'
        });
        showError('Error saving changes', error, file?.path);
      }
    } catch (error) {
      console.error('Error in save process:', error);
      setUploadStatus({
        message: 'Error saving changes',
        severity: 'error'
      });
      showError('Error saving changes', error, file?.path);
    }
    return false;
  };

  /** A save there makes a draft when there was none. Without knowing it, a publish would throw that draft away. */
  const handleRecordSaved = ({ manifest, config, type }: ArtifactInfo) => {
    setArtifactInfo(prev => prev && { ...prev, manifest, config, type, staging: prev.staging ?? [{ _intent: 'edit_version' }] } as ArtifactInfo);
    setHasStagedVersion(true);
  };

  const handlePublish = async () => {
    try {
      setUploadStatus({
        message: 'Publishing artifact...',
        severity: 'info'
      });

      let artifact;
      // Only commit if artifact is in staging mode
      if (artifactInfo?.staging) {
        artifact = await artifactManager?.commit({
          artifact_id: artifactId,
          comment: `Published by ${user?.email}`,
          _rkwargs: true
        });
        // mint a Zenodo version for this commit too. Only on the
        // branch that actually committed; the else branch below just re-reads
        // state and changed nothing, so there is nothing to mint for.
        await mintAfterCommit('publish-flow');
      } else {
        // Already committed, just read the current state
        artifact = await artifactManager?.read({
          artifact_id: artifactId,
          _rkwargs: true
        });
      }

      // Sync authors/maintainers into config.permissions alongside the
      // download_weights patch below (this edit is already unstaged, so it
      // lands directly in base config where permission checks read from).
      const contributorPermissions = buildContributorPermissions(
        artifact.manifest,
        artifact.config?.permissions,
        artifact.config?.contributor_permission_keys,
      );

      // add create_zip_file to download_weights
      const newConfig = {
        ...artifact.config,
        download_weights:{
          ...artifact.config.download_weights,
          create_zip_file: 1.0
        },
        permissions: contributorPermissions.permissions,
        contributor_permission_keys: contributorPermissions.contributorKeys
      };

      // update the manifest
      const newManifest = {
        ...artifact.manifest,
        status: 'published'
      };

      await artifactManager?.edit({
        artifact_id: artifactId,
        config: newConfig,
        manifest: newManifest,
        _rkwargs: true
      });
      // On the server, so nothing here waits for it.
      void testAfterPublishing(server, { id: artifact.id ?? artifactId, manifest: newManifest });

      setUploadStatus({
        message: 'Changes committed successfully',
        severity: 'success'
      });
      
      setShowPublishDialog(false);
      
      // Clear edited flags after successful commit
      setFiles(prevFiles => 
        prevFiles.map(f => ({
          ...f,
          edited: false
        }))
      );

      // Navigate back to the appropriate page after successful publish
      navigate(getBackPath());

    } catch (error) {
      console.error('Error publishing artifact:', error);
      setUploadStatus({
        message: 'Error publishing artifact',
        severity: 'error'
      });
      showError('Error publishing artifact', error, artifactId);
    }
  };

  // Add helper function to get file size
  const getFileSize = (file: FileNode): number | undefined => {
    if (!file.content) return undefined;
    
    // If content is SizeInfo
    if (typeof file.content === 'object' && 'type' in file.content && file.content.type === 'size-only') {
      return file.content.fileSize;
    }
    
    // If content is ArrayBuffer
    if (file.content instanceof ArrayBuffer) {
      return file.content.byteLength;
    }
    
    // If content is string
    if (typeof file.content === 'string') {
      return file.content.length;
    }
    
    return undefined;
  };

  const renderFileContent = () => {
    if (!selectedFile) {
      return (
        <div className="h-[calc(100vh-145px)] flex items-center justify-center text-gray-500">
          Select a file to view or edit
        </div>
      );
    }

    if (selectedFile.isDirectory) {
      return (
        <FileNotice
          key={selectedFile.path}
          title={`${selectedFile.name} is a folder`}
          text="The files inside a folder cannot be opened on this page."
        />
      );
    }

    const failure = loadFailures[selectedFile.path];
    if (failure) {
      return (
        <FileNotice
          key={selectedFile.path}
          title={`${selectedFile.name} could not be loaded`}
          text={failure}
          onRetry={() => handleFileSelect({ ...selectedFile, content: undefined })}
        />
      );
    }

    if (selectedFile.content == null) {
      return (
        <div className="h-[calc(100vh-145px)] flex flex-col items-center justify-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mb-4"></div>
          <div className="text-xl font-semibold text-gray-700">Loading file content...</div>
        </div>
      );
    }

    if (endsWithRdfFileName(selectedFile.name)) {
      return (
        <div style={{ height: contentAreaHeight }}>
          <RDFEditor
            content={unsavedChanges[selectedFile.path] ?? 
              (typeof selectedFile.content === 'string' ? selectedFile.content : '')}
            onChange={(value) => handleEditorChange(value, selectedFile)}
            readOnly={false}
            showModeSwitch={true}
          />
        </div>
      );
    }

    if (isImageFile(selectedFile.name)) {
      // Get file size and type information
      const fileSize = getFileSize(selectedFile);
      const fileType = selectedFile.name.split('.').pop()?.toUpperCase() || 'Unknown';
      
      // Check if this is a cover image
      // covers entries are plain paths on older models and FileDescr objects on
      // spec 0.5.11+ ones; comparing the raw entry never matches the latter, so
      // the oversized-cover warning silently stopped firing for new models.
      const isCoverImage = artifactInfo?.manifest?.covers?.some(
        cover => extractFilePath(cover) === selectedFile.name
      );
      
      // Determine warning status for cover images
      const isTooBig = isCoverImage && imageDimensions && 
        (imageDimensions.width > 300 || imageDimensions.height > 160);
      
      return (
        <div className="flex flex-col items-center justify-center p-8">
          <div className="relative w-full max-w-4xl bg-white rounded-xl shadow-lg overflow-hidden">
            {/* File info badge */}
            <div className="absolute top-4 right-4 bg-black/70 backdrop-blur-sm text-white px-3 py-1.5 rounded-lg text-sm font-medium z-10 flex items-center gap-2">
              <span>{fileType}</span>
              <span>•</span>
              <span>{imageDimensions ? `${imageDimensions.width}×${imageDimensions.height}` : '...'}</span>
              <span>•</span>
              <span>{fileSize !== undefined ? formatFileSize(fileSize) : 'Unknown'}</span>
            </div>
            
            {/* Cover image warning */}
            {isCoverImage && (
              <div className={`absolute top-16 right-4 px-3 py-1.5 rounded-lg text-sm font-medium z-10 flex items-center gap-2 ${
                isTooBig ? 'bg-red-100 text-red-800' : 'bg-blue-100 text-blue-800'
              }`}>
                {isTooBig ? (
                  <>
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                    </svg>
                    <span>Cover image too large (max: 300×160)</span>
                  </>
                ) : (
                  <>
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                    </svg>
                    <span>Cover image (max: 300×160)</span>
                  </>
                )}
              </div>
            )}
            
            {/* Image container */}
            <div className="relative aspect-video bg-gray-900/5 flex items-center justify-center p-4">
              {imageUrl ? (
                <img 
                  src={imageUrl}
                  alt={selectedFile.name}
                  className="max-w-full max-h-[70vh] h-auto object-contain rounded-lg"
                  onLoad={() => checkImageDimensions(imageUrl, selectedFile.name)}
                />
              ) : (
                <div className="flex items-center justify-center h-40 w-full">
                  <div className="text-gray-400 flex flex-col items-center">
                    <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue-600 mb-2"></div>
                    <span>Loading image...</span>
                  </div>
                </div>
              )}
            </div>
            
            {/* File name footer */}
            <div className="px-4 py-3 bg-gray-50 border-t">
              <p className="text-sm text-gray-600 font-medium truncate">
                {selectedFile.name}
              </p>
            </div>
          </div>
        </div>
      );
    }

    if (isTextFile(selectedFile.name)) {
      return (
        <div className="p-4 box-border" style={{ height: contentAreaHeight }}>
          <Editor
            key={selectedFile.path}
            height="100%"
            language={getEditorLanguage(selectedFile.name)}
            value={unsavedChanges[selectedFile.path] ?? 
              (typeof selectedFile.content === 'string' ? selectedFile.content : '')}
            onChange={(value: string | undefined) => handleEditorChange(value ?? '', selectedFile)}
            options={{
              minimap: { enabled: false },
              scrollBeyondLastLine: true,
              wordWrap: 'on',
              lineNumbers: 'on',
              renderWhitespace: 'selection',
              folding: true,
              readOnly: false // Explicitly set readOnly to false
            }}
          />
        </div>
      );
    }

    // For binary or other unknown file types
    const fileSize = getFileSize(selectedFile);
    
    return (
      <div className="h-[calc(100vh-113px)] flex items-center justify-center">
        <div className="bg-gray-50 p-6 rounded-lg max-w-md w-full mx-4">
          <h3 className="font-medium text-lg mb-4">File Information</h3>
          <div className="space-y-2">
            <p><span className="font-medium">Name:</span> {selectedFile.name}</p>
            <p><span className="font-medium">Size:</span> {fileSize !== undefined ? formatFileSize(fileSize) : 'Unknown'}</p>
            <p><span className="font-medium">Type:</span> {selectedFile.name.split('.').pop()?.toUpperCase() || 'Unknown'}</p>
          </div>
          <p className="mt-4 text-sm text-gray-400">This file type cannot be previewed</p>
        </div>
      </div>
    );
  };

  // Define available tabs
  const tabs: ContentTab[] = [
    {
      id: 'files',
      label: 'Files',
      icon: (
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
        </svg>
      )
    },
    {
      id: 'review',
      label: 'Review',
      icon: (
        <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
        </svg>
      )
    }
  ];

  // Update renderContent to use activeTab
  const renderContent = () => {
    if (activeTab === 'review') {
      return (
        <ReviewPublishArtifact
          artifactInfo={artifactInfo}
          artifactId={artifactId!}
          isStaged={isStaged}
          isReviewer={isReviewer}
          onPublish={handlePublish}
          isContentValid={isContentValid}
          hasContentChanged={hasContentChanged}
          lastTestResult={lastTestResult}
          storedTestReport={storedTestReport}
          isStoredReportOutdated={isTestReportOutdated}
          rdfFileName={rdfFileName}
          checklist={reviewChecklist}
          onRecordSaved={handleRecordSaved}
          onUnsavedRecord={setHasUnsavedRecord}
        />
      );
    }
    return renderFileContent();
  };

  // Until then a new version would be prepared without the files of the published one.
  const knowsPublished = !!artifactInfo && artifactInfo.id.split('/').pop() === artifactId?.split('/').pop();

  // Update the navigation button
  const renderSidebarNav = () => (
    <>
      {/* Only show New Version button if not in staging mode */}
      {!isStaged && (
        <div className="p-4 border-b bg-white space-y-2">
          <button
            onClick={() => setShowNewVersionDialog(true)}
            disabled={!knowsPublished}
            className="w-full flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-lg transition-colors bg-white text-gray-700 border hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 6v6m0 0v6m0-6h6m-6 0H6" />
            </svg>
            New Version
          </button>
        </div>
      )}
    </>
  );

  // Update the publish confirmation dialog
  const renderPublishDialog = () => (
    <MuiDialog 
      open={showPublishDialog} 
      onClose={() => setShowPublishDialog(false)}
      maxWidth="sm"
      fullWidth
    >
      <div className="p-6">
        <h3 className="text-lg font-medium text-gray-900 mb-4">
          Confirm Publication
        </h3>
        <div className="space-y-6">
          {/* Add reviewer responsibility section */}
          <div className="bg-blue-50 border border-blue-200 rounded-lg p-4 text-sm text-blue-800">
            <h4 className="font-medium mb-2">Reviewer's Responsibility</h4>
            <ul className="list-disc pl-4 space-y-1">
              <li>Verify that the model meets BioImage.IO technical specifications</li>
              <li>Check that documentation is clear and complete</li>
              <li>Ensure all required files are present and valid</li>
              <li>Test model functionality with provided sample data</li>
            </ul>
          </div>

          <div className="text-sm text-gray-500 space-y-4">
            <p>
              You are about to publish this artifact to:
            </p>
            <ul className="list-disc pl-5 space-y-2">
              <li>The BioImage Model Zoo website</li>
              <li>Zenodo (with DOI assignment)</li>
            </ul>
            <p className="text-red-600 font-medium">
              ⚠️ Warning: This action cannot be undone. Once published, the artifact cannot be withdrawn from either platform.
            </p>
          </div>
        </div>
        <div className="mt-6 flex gap-3 justify-end">
          <button
            onClick={() => setShowPublishDialog(false)}
            className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-md hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500"
          >
            Cancel
          </button>
          <button
            onClick={handlePublish}
            className={`px-4 py-2 text-sm font-medium text-white border border-transparent rounded-md focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 bg-blue-600 hover:bg-blue-700`}
          >
            Confirm & Publish
          </button>
        </div>
      </div>
    </MuiDialog>
  );

  // Update URL when tab changes
  const handleTabChange = (tab: 'files' | 'review', filePath?: string) => {
    setActiveTab(tab);
    if (!isHere.current) return;
    const newParams = new URLSearchParams(searchParams);
    
    if (tab === 'files' && filePath) {
      newParams.set('tab', `@${filePath}`);
    } else {
      newParams.set('tab', tab);
    }
    
    // Use replace instead of push to avoid adding to browser history
    setSearchParams(newParams, { replace: true });
  };

  // Update the effect to handle @ prefix in URL
  useEffect(() => {
    if (artifactId && files.length > 0) {
      const tabParam = searchParams.get('tab');
      
      if (tabParam?.startsWith('@')) {
        // Extract file path from tab parameter
        const filePath = tabParam.substring(1);
        const fileToSelect = files.find(f => f.path === filePath);
        
        if (fileToSelect) {
          setActiveTab('files');
          handleFileSelect(fileToSelect);
        }
      } else {
        const tab = (tabParam as 'files' | 'review') || 'files';
        setActiveTab(tab);

        // If no specific file is selected and the RDF spec file exists, select it.
        // On the Review tab keep the tab param: the review panel needs the RDF
        // loaded for its validation and test gates, but selecting a file the
        // normal way rewrites `tab` to `@rdf.yaml` and drops the user into the
        // editor, so a `?tab=review` link could never open the review view.
        if (!selectedFile) {
          const rdfFile = files.find(file => endsWithRdfFileName(file.path));
          if (rdfFile) {
            handleFileSelect(rdfFile, { preserveTab: tab === 'review' });
          }
        }
      }
    }
  }, [artifactId, files, searchParams]); // Remove selectedFile from dependencies

  // Add this effect to handle tab state when staged status changes
  useEffect(() => {
    if (!isStaged && activeTab === 'review') {
      handleTabChange('files');
    }
  }, [isStaged]);

  // Helper prompt function for SHA update
  const promptShaUpdate = (fileName: string): Promise<boolean> => {
    return new Promise((resolve) => {
      setShaDialogState({
        isOpen: true,
        fileName,
        resolve
      });
    });
  };

  const promptOverwrite = (fileName: string): Promise<boolean> => {
    return new Promise((resolve) => {
      setOverwriteDialogState({
        isOpen: true,
        fileName,
        resolve,
      });
    });
  };

  const handleOverwriteDialogClose = (result: boolean) => {
    if (overwriteDialogState?.resolve) {
      overwriteDialogState.resolve(result);
    }
    setOverwriteDialogState(null);
  };

  const renderOverwriteDialog = () => (
    <MuiDialog
      open={!!overwriteDialogState?.isOpen}
      onClose={() => handleOverwriteDialogClose(false)}
      maxWidth="sm"
      fullWidth
    >
      <div className="p-6">
        <h3 className="text-lg font-medium text-gray-900 mb-4">
          Overwrite File?
        </h3>
        <p className="text-gray-600 mb-6">
          A file named "{overwriteDialogState?.fileName}" already exists in this artifact.
          <br /><br />
          Do you want to overwrite it?
        </p>
        <div className="flex justify-end space-x-3">
          <button
            onClick={() => handleOverwriteDialogClose(false)}
            className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-md hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500"
          >
            Cancel
          </button>
          <button
            onClick={() => handleOverwriteDialogClose(true)}
            className="px-4 py-2 text-sm font-medium text-white bg-blue-600 rounded-md hover:bg-blue-700 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500"
          >
            Overwrite
          </button>
        </div>
      </div>
    </MuiDialog>
  );

  // What the page holds at this moment, for work that outlives the render it started in.
  // The server as it is reached NOW. After a dropped connection the site makes a new one, and an
  // upload that began on the old one would go on calling something that no longer answers.
  const liveManager = useMemo(() => {
    const call = (method: string) => (config: Record<string, unknown>) => {
      const manager = useHyphaStore.getState().artifactManager;
      if (!manager) return Promise.reject(new Error('Connection is closed'));
      return manager[method](config);
    };
    return {
      put_file: call('put_file'),
      put_file_start_multipart: call('put_file_start_multipart'),
      put_file_complete_multipart: call('put_file_complete_multipart'),
      list_files: call('list_files'),
      get_file: call('get_file'),
      read: call('read'),
      edit: call('edit')
    };
  }, []);

  // The files being uploaded right now, by name.
  const uploadingRef = useRef(new Set<string>());
  // That includes the functions that talk to the server, which hold the connection they were made with.
  const latestRef = useRef({ files, unsavedChanges, handleSave, loadArtifactFiles });
  latestRef.current = { files, unsavedChanges, handleSave, loadArtifactFiles };

  // Add file upload handler
  const onDrop = useCallback(async (acceptedFiles: File[], source: string = 'the page') => {
    // Every file gets an account in the console that a contributor can copy and send to us.
    const refuseAll = (reason: string) =>
      acceptedFiles.forEach((f) => createUploadLog(f.name).notUploaded(`given through ${source}, ${reason}`));
    if (acceptedFiles.length === 0) createUploadLog('(no file)').notUploaded(`a drop on ${source} held no file`);

    if (!artifactManager || !artifactId) {
      refuseAll('the page is not connected to the server');
      return;
    }

    // Uploading files requires staging mode. Use "Stage for Editing" first.
    if (!isStaged) {
      setUploadStatus({
        message: 'Stage this artifact for editing before uploading files.',
        severity: 'error'
      });
      refuseAll('the model is not open for editing');
      return;
    }

    // Get the manifest to check for weight files
    let weightFilePaths: string[] = [];
    try {
      // Find the rdf.yaml file
      const rdfFile = files.find(file => endsWithRdfFileName(file.path));
      if (rdfFile) {
        // Load content if needed
        let rdfContent: string;
        if (!rdfFile.content) {
          const content = await fetchFileContent(rdfFile);
          if (typeof content === 'string') {
            rdfContent = content;
          } else {
            throw new Error(`Failed to load ${rdfFileName} content`);
          }
        } else {
          rdfContent = typeof rdfFile.content === 'string'
            ? rdfFile.content
            : new TextDecoder().decode(rdfFile.content as ArrayBuffer);
        }
        
        // Parse the manifest and extract weight files
        const manifest = yaml.load(rdfContent) as any;
        if (manifest && manifest.type === 'model') {
          weightFilePaths = extractWeightFiles(manifest);
        }
      }
    } catch (error) {
      acceptedFiles.forEach((f) =>
        createUploadLog(f.name).warn(`could not read ${rdfFileName} to see which files are weights, ${describeError(error)}`));
    }

    for (const file of acceptedFiles) {
      const log = createUploadLog(file.name);
      // Given again while it is still on its way, which is what people do when an upload seems stuck.
      // A second copy would only slow the first, so say so and leave the running one alone.
      if (uploadingRef.current.has(file.name)) {
        log.notUploaded('a file of this name is still being uploaded, and that upload goes on');
        showToast(`${file.name} is already being uploaded. Please wait for it to finish.`, 'info');
        continue;
      }
      uploadingRef.current.add(file.name);
      const releaseSession = holdSession();
      const stopWatching = log.watchPage();
      let shownPercent = 0;
      const showPause = (waitMs: number) =>
        setUploadStatus({
          message: waitingMessage(file.name, shownPercent, waitMs, navigator.onLine),
          severity: 'info',
          progress: shownPercent
        });
      // A call to the server as a step of the log, made again when the connection lets it down.
      const ask = <T,>(name: string, call: () => Promise<T>, result?: (value: T) => string) =>
        log.step(name, () => keepTrying(call, {
          onWait: (error, attempt, delay) => {
            log.waiting(name, error, attempt, delay);
            showPause(delay);
          }
        }), result);
      try {
        // Check if this is a weight file
        const isWeightFile = weightFilePaths.some((weightPath: string) => {
          const normalizedFilePath = file.name.startsWith('./') ? file.name.substring(2) : file.name;
          return normalizedFilePath === weightPath ||
                 normalizedFilePath.endsWith(`/${weightPath}`) ||
                 weightPath.endsWith(`/${normalizedFilePath}`);
        });

        // Safeguard: block changing model weights of an already-published
        // version in place. The user must create a new version instead. Checked
        // before any overwrite/checksum prompt so the user isn't asked to
        // confirm an upload that will be rejected.
        if (isWeightFile && isEditingPublishedInPlace) {
          setUploadStatus({
            message: `"${file.name}" is a model weight file. Create a new version to change model weights.`,
            severity: 'error'
          });
          setWeightGuard({ fileName: file.name });
          log.notUploaded('it is a weights file, and a published version is being edited in place');
          continue; // Skip this file, keep processing the rest
        }

        // Check if a file with this name already exists
        const existingFile = files.find(f => f.name === file.name || f.path === file.name);
        log.environment(
          `${artifactId}, staged as ${stagingIntent ?? 'unknown'}, ${artifactInfo?.versions?.length ?? 0} published version(s) | ` +
            `file of ${file.size} bytes given through ${source}, ${existingFile ? 'replaces an existing file' : 'new file'}` +
            `${isWeightFile ? ', weights' : ''}`
        );
        if (existingFile) {
          const shouldOverwrite = await promptOverwrite(file.name);
          if (!shouldOverwrite) {
            setUploadStatus({
              message: `Upload of ${file.name} cancelled`,
              severity: 'info'
            });
            log.notUploaded('overwriting the existing file was declined');
            continue; // Skip this file and continue with the next one
          }
        }

        setUploadStatus({
          message: `Processing ${file.name}...`,
          severity: 'info'
        });

        // Calculate SHA256 using chunked reading for large files
        let fileSha256: string | null = null;
        try {
          fileSha256 = await log.step('checksum', () => calculateFileSHA256(file, (progress) => {
            if (file.size > 10 * 1024 * 1024) { // Only show progress for files > 10MB
              setUploadStatus({
                message: `Calculating checksum for ${file.name}... ${Math.round(progress)}%`,
                severity: 'info',
                progress
              });
            }
          }), (sha) => `sha256 ${sha}`);
        } catch (error) {
          log.carryOn('going on without a checksum');
        }

        // Check if file is referenced in rdf.yaml and if SHA mismatches
        // This implements "Case 1: Uploading a New File (Prompt)" logic
        let rdfContentForPrompt: string | null = null;
        try {
          const rdfFile = files.find(f => endsWithRdfFileName(f.path));
          if (rdfFile && fileSha256) {
            if (unsavedChanges[rdfFileName]) {
              rdfContentForPrompt = unsavedChanges[rdfFileName];
            } else if (rdfFile.content && typeof rdfFile.content === 'string') {
              rdfContentForPrompt = rdfFile.content;
            } else if (!rdfFile.content) {
              const fetchedContent = await fetchFileContent(rdfFile);
              if (typeof fetchedContent === 'string') {
                rdfContentForPrompt = fetchedContent;
              }
            }

            if (rdfContentForPrompt) {
              const { found, updated } = updateRdfFileReference(rdfContentForPrompt, file.name, fileSha256);
              if (found && updated) {
                const shouldUpdate = await promptShaUpdate(file.name);
                
                if (!shouldUpdate) {
                  setUploadStatus({
                    message: `Upload of ${file.name} aborted by user.`,
                    severity: 'info'
                  });
                  log.notUploaded(`updating the reference in ${rdfFileName} was declined`);
                  continue; // Abort operation
                }
              }
            }
          }
        } catch (error) {
          log.warn(`could not check the reference in ${rdfFileName}, ${describeError(error)}`);
        }

        // The numeric progress is also what keeps this line on screen: a status without one is
        // cleared after three seconds, which left a long upload showing nothing at all.
        const showUploadProgress = wholePercent((percent) => {
          shownPercent = percent;
          setUploadStatus({
            message: `Uploading ${file.name}... ${percent}%`,
            severity: 'info',
            progress: percent
          });
        });
        showUploadProgress(0);

        // Get presigned URL for upload
        const putConfig: {
          artifact_id: string;
          file_path: string;
          download_weight?: number;
          _rkwargs: boolean;
        } = {
          artifact_id: artifactId,
          file_path: file.name,
          _rkwargs: true
        };
        
        if (isWeightFile) {
          putConfig.download_weight = 1;
        }
        
        // Closing or reloading the tab cuts the upload off, so the browser asks first.
        const warnBeforeLeaving = (event: BeforeUnloadEvent) => {
          event.preventDefault();
          event.returnValue = '';
        };
        window.addEventListener('beforeunload', warnBeforeLeaving);
        try {
          await uploadFile({
            artifactManager: liveManager,
            putConfig,
            body: file,
            log,
            onProgress: showUploadProgress,
            onFailure: (failure) => {
              if (failure.willRetry) showPause(failure.delayMs);
            },
            onWait: showPause
          });
        } finally {
          window.removeEventListener('beforeunload', warnBeforeLeaving);
        }

        // Ask the server what it holds before calling this a success. Failing to ask is not
        // evidence of a bad upload, so only an answer that disagrees stops here.
        let listing: Array<{ name?: string; size?: number }> | null = null;
        try {
          listing = await ask('check the stored size', () => liveManager.list_files({
            artifact_id: artifactId,
            version: 'stage',
            _rkwargs: true
          }), (held: Array<{ name?: string; size?: number }>) =>
            `the server holds ${held.find((f) => f.name === file.name)?.size ?? 'NO such file, not'} of ${file.size} bytes`);
        } catch (error) {
          log.carryOn('could not ask the server what it holds, going on');
        }
        const problem = listing && storedFileProblem(listing, file.name, file.size);
        if (problem) throw new Error(problem);

        // Update manifest with file_sha256 map (Metadata update)
        if (fileSha256) {
          // Read fresh from the server so back-to-back drops don't
          // overwrite each other's file_sha256 entries via a stale snapshot.
          await ask('update the manifest', async () => {
            // Read here and not through readLatestManifest, which answers a lost connection with the
            // page's older copy, and that would then be written over what the server holds.
            const existingManifest = (await liveManager.read({
              artifact_id: artifactId,
              version: 'stage',
              _rkwargs: true
            }))?.manifest || {};
            await liveManager.edit({
              artifact_id: artifactId,
              manifest: {
                ...existingManifest,
                file_sha256: {
                  ...((existingManifest as any).file_sha256 || {}),
                  [file.name]: fileSha256
                }
              },
              stage: isStaged,
              _rkwargs: true
            });
          });

          // Update local artifactInfo
          setArtifactInfo(prev => prev ? {
            ...prev,
            manifest: {
              ...prev.manifest,
              file_sha256: {
                ...((prev.manifest as Record<string, any>)?.file_sha256 || {}),
                [file.name]: fileSha256
              }
            } as typeof prev.manifest
          } : null);

          // Update rdf.yaml content (Case 1: Execution)
          try {
            // Re-fetch or reuse content (content may have changed if we process multiple files)
            // Read NOW rather than as it was at the drop. An upload takes minutes, and whatever was
            // typed meanwhile would be overwritten by the older text.
            const { files: filesNow, unsavedChanges: unsavedNow } = latestRef.current;
            const rdfFile = filesNow.find(f => endsWithRdfFileName(f.path));
            let rdfContent = rdfContentForPrompt; // Reuse what we read earlier if valid

            if (unsavedNow[rdfFileName]) {
                rdfContent = unsavedNow[rdfFileName];
            } else if (rdfFile && rdfFile.content && typeof rdfFile.content === 'string') {
                rdfContent = rdfFile.content;
            }

            if (rdfContent) {
              const { updated, newRdfContent } = updateRdfFileReference(
                rdfContent,
                file.name,
                fileSha256
              );

              if (updated) {
                setUnsavedChanges(prev => ({
                  ...prev,
                  [rdfFileName]: newRdfContent
                }));
                setFiles(prevFiles =>
                  prevFiles.map(f =>
                    endsWithRdfFileName(f.path)
                      ? { ...f, content: newRdfContent, edited: true }
                      : f
                  )
                );
                setSelectedFile(prev =>
                  prev && endsWithRdfFileName(prev.path)
                    ? { ...prev, content: newRdfContent, edited: true }
                    : prev
                );

                // Trigger save for the RDF spec file. It outlives the upload, so it holds the session itself.
                const releaseAfterSaving = holdSession();
                const rdfFileNode: FileNode = {
                  name: rdfFileName,
                  path: rdfFileName,
                  content: newRdfContent,
                  isDirectory: false,
                  edited: true
                };
                setTimeout(() => {
                  const saving = `save the new checksum into ${rdfFileName}`;
                  // Saving is several calls that report a failure on the page and keep the text there
                  // unsaved, so it starts only once the server answers.
                  ask('wait for the server before saving', () => liveManager.read({ artifact_id: artifactId, version: 'stage', _rkwargs: true }))
                    .then(() => latestRef.current.handleSave(rdfFileNode, newRdfContent, { path: file.name, sha: fileSha256! }))
                    .then((saved) => saved
                      ? log.info(`${saving}: done`)
                      : log.warn(`${saving}: FAILED, the text is still in the page and Save sends it again`))
                    .catch((error) => log.warn(`${saving}: FAILED, ${describeError(error)}, the text is still in the page and Save sends it again`))
                    .finally(releaseAfterSaving);
                }, 100);
              }
            }
          } catch (error) {
            console.error(`Error updating sha256 in ${rdfFileName}:`, error);
          }
        }

        // Add or update file in local state
        const content = await previewContent(
          file,
          isTextFile(file.name) ? 'text' : isImageFile(file.name) ? 'image' : 'other'
        );
        const newFile: FileNode = {
          name: file.name,
          path: file.name,
          content,
          isDirectory: false,
          edited: false // Set to false since we auto-commit the temp stage below
        };

        // Check if file already exists (was overwritten)
        const fileExists = files.some(f => f.name === file.name || f.path === file.name);
        if (fileExists) {
          // Update existing file
          setFiles(prev => prev.map(f =>
            (f.name === file.name || f.path === file.name) ? newFile : f
          ));
        } else {
          // Add new file
          setFiles(prev => [...prev, newFile]);
        }
        setSelectedFile(newFile);

        setUploadStatus({
          message: `${file.name} uploaded successfully${isWeightFile ? ' (marked as weight file)' : ''}`,
          severity: 'success'
        });

        // If we uploaded a weight file, refresh to update artifact info with new download_weights
        const held = listing?.find((f) => f.name === file.name)?.size;
        log.succeeded(held === undefined ? 'stored size not confirmed' : `${held} bytes stored`);
        if (isWeightFile) {
          latestRef.current.loadArtifactFiles();
        }
      } catch (error) {
        log.failed(error);
        logFailure(scrubbedError(error), { operation: 'upload', step: 'edit-page', artifactId, version: 'stage' });
        setUploadStatus({
          message: `Error uploading ${file.name}`,
          severity: 'error'
        });
        showError(`Error uploading ${file.name}`, scrubbedError(error), artifactId);
      } finally {
        uploadingRef.current.delete(file.name);
        releaseSession();
        stopWatching();
      }
    }

  }, [artifactId, artifactInfo, artifactManager, files, isReviewer, canEditArtifact, isStaged, stagingIntent, isEditingPublishedInPlace, unsavedChanges, fetchFileContent, handleSave]);

  const { getRootProps, isDragActive } = useDropzone({
    onDrop: (accepted, _rejected, event) => {
      const target = event?.target instanceof Element ? event.target : null;
      onDrop(accepted, target?.closest('[data-file-list]') ? 'a drop on the file list' : 'a drop on the page');
    },
    noClick: true,
    noKeyboard: true
  });

  // The files that are being deleted right now.
  const deletingRef = useRef(new Set<string>());
  const handleDeleteFile = async (file: FileNode) => {
    if (!artifactManager || !artifactId || deletingRef.current.has(file.path)) return;
    deletingRef.current.add(file.path);
    try {
      await deleteFile(file);
    } finally {
      deletingRef.current.delete(file.path);
    }
  };

  const deleteFile = async (file: FileNode) => {
    if (!artifactManager || !artifactId) return;

    // Deleting files requires staging mode. Use "Stage for Editing" first.
    if (!isStaged) {
      setUploadStatus({
        message: 'Stage this artifact for editing before deleting files.',
        severity: 'error'
      });
      return;
    }

    // Safeguard: deleting a model weight file from an already-published version
    // in place would silently alter a citable release. Require a new version.
    if (isEditingPublishedInPlace && isWeightFilePath(file.path)) {
      setShowDeleteConfirm(null);
      setUploadStatus({
        message: `"${file.name}" is a model weight file. Create a new version to change model weights.`,
        severity: 'error'
      });
      setWeightGuard({ fileName: file.name });
      return;
    }

    try {
      setUploadStatus({
        message: `Deleting ${file.name}...`,
        severity: 'info'
      });

      // For directories, remove the .keep placeholder file that represents the folder
      const filePath = file.isDirectory ? `${file.path}/.keep` : file.path;
      // Asked again every time. The list on this page may be older than what the server has.
      const { staging } = (await artifactManager.read({
        artifact_id: artifactId,
        version: 'stage',
        _rkwargs: true
      })) ?? {};
      const isThere = canRemoveFile(staging, filePath);
      if (isThere) {
        await artifactManager.remove_file({
          artifact_id: artifactId,
          file_path: filePath,
          _rkwargs: true
        });
      }

      // Remove the file from file_sha256 map in the manifest
      try {
        // Read fresh from the server so we don't drop file_sha256 entries
        // that other concurrent operations have just added.
        const existingManifest = await readLatestManifest();
        const fileSha256Map = (existingManifest as any).file_sha256 || {};
        
        if (file.name in fileSha256Map || file.path in fileSha256Map) {
          const updatedFileSha256 = { ...fileSha256Map };
          delete updatedFileSha256[file.name];
          delete updatedFileSha256[file.path];
          
          await artifactManager.edit({
            artifact_id: artifactId,
            manifest: {
              ...existingManifest,
              file_sha256: updatedFileSha256
            },
            stage: isStaged,
            _rkwargs: true
          });

          // Update local artifactInfo
          setArtifactInfo(prev => prev ? {
            ...prev,
            manifest: {
              ...prev.manifest,
              file_sha256: updatedFileSha256
            } as typeof prev.manifest
          } : null);

          console.log(`[SHA256 Cleanup] Removed ${file.name} from file_sha256 map`);
        }
      } catch (error) {
        console.error('Error removing file from file_sha256 map:', error);
      }

      // Clear selected file if it was the deleted one
      if (selectedFile?.path === file.path) {
        setSelectedFile(null);
        setImageUrl(null);
        // Clear any unsaved changes for this file
        setUnsavedChanges(prev => {
          const newState = { ...prev };
          delete newState[file.path];
          return newState;
        });
      }

      // Refresh the file list from the server
      await loadArtifactFiles();

      setUploadStatus(isThere ? {
        message: `${file.name} deleted successfully`,
        severity: 'success'
      } : {
        message: `${file.name} is not in the new version you are preparing, so nothing was deleted.`,
        severity: 'info'
      });
    } catch (error) {
      console.error('Error deleting file:', error);
      setUploadStatus({
        message: `Error deleting ${file.name}`,
        severity: 'error'
      });
      showError(`Error deleting ${file.name}`, error, artifactId);
    }
    setShowDeleteConfirm(null);
  };

  // Modify the file list rendering to include delete button and drag-drop zone
  const renderFileList = () => (
    <div className="flex-1 overflow-y-auto" data-file-list>
      {/* Add Files section with + File button */}
      <div className="mt-4">
        <div className="flex items-center justify-between px-4 mb-2">
          <h3 className="text-sm font-medium text-gray-700">Files</h3>
          {isStaged && (
            <label className="p-1 rounded-md hover:bg-gray-100 cursor-pointer text-gray-600 transition-colors">
              <input
                type="file"
                multiple
                title="Upload files"
                aria-label="Upload files"
                onChange={(e) => {
                  if (e.target.files) {
                    onDrop(Array.from(e.target.files), 'the plus button');
                    // Reset the input so the same file can be selected again
                    e.target.value = '';
                  }
                }}
                className="hidden"
              />
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v16m8-8H4" />
              </svg>
            </label>
          )}
        </div>
      </div>
      <div className="py-2">
        {isLoadingFiles ? (
          <div className="flex flex-col items-center justify-center h-48">
            <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-blue-600 mb-4"></div>
            <div className="text-xl font-semibold text-gray-700">Loading files...</div>
          </div>
        ) : files.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-48">
            <div className="text-xl font-semibold text-gray-700">No files found</div>
            <div className="text-sm text-gray-500 mt-2">This artifact doesn't contain any files</div>
          </div>
        ) : (
          files.map((file) => {
            return (
            <div
              key={file.path}
              onClick={() => handleFileSelect(file)}
              className={`group relative flex items-center px-4 py-2 cursor-pointer hover:bg-gray-50 ${
                selectedFile?.path === file.path ? 'bg-blue-50 hover:bg-blue-50' : ''
              }`}
            >
              {/* File icon and name */}
              <div
                className="flex items-center flex-1 min-w-0"
              >
                {/* File Icon */}
                <span className="flex-shrink-0">
                  {file.name.endsWith('.yaml') || file.name.endsWith('.yml') ? (
                    <svg className="w-4 h-4 text-amber-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                    </svg>
                  ) : file.name.match(/\.(png|jpg|jpeg|gif)$/i) ? (
                    <svg className="w-4 h-4 text-purple-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                    </svg>
                  ) : (
                    <svg className="w-4 h-4 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 21h10a2 2 0 002-2V9.414a1 1 0 00-.293-.707l-5.414-5.414A1 1 0 0012.586 3H7a2 2 0 00-2 2v14a2 2 0 002 2z" />
                    </svg>
                  )}
                </span>

                {/* File Name with Star for rdf.yaml */}
                <div className="flex items-center gap-2 flex-1">
                  <span className="truncate text-sm font-medium tracking-wide">
                    {file.name}
                  </span>
                  {isRdfFileName(file.name) && (
                    <svg className="w-4 h-4 text-yellow-400 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
                      <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
                    </svg>
                  )}
                </div>

                {/* Edit badge */}
                {(file.edited || unsavedChanges[file.path]) && (
                  <span className="text-[10px] bg-blue-100 text-blue-700 px-1.5 py-0.5 rounded-full uppercase tracking-wider font-medium">
                    edited
                  </span>
                )}

                {/* Download weight badge - updated to check both config.download_weights and staging */}
                {(
                  // Check in config.download_weights for published versions
                  (artifactInfo?.config?.download_weights && artifactInfo.config.download_weights[file.path] > 0) ||
                  // Check in staging array for staged files
                  (isStaged && artifactInfo?.staging && artifactInfo.staging.some(
                    (item: {path: string; download_weight: number}) => 
                      item.path === file.path && item.download_weight > 0
                  ))
                ) && (
                  <span className="text-[10px] bg-green-100 text-green-700 px-1.5 py-0.5 rounded-full uppercase tracking-wider font-medium ml-1">
                    weight
                  </span>
                )}
              </div>

                {/* Action buttons - hidden by default, shown on group hover */}
                <div className="absolute right-2 top-1/2 -translate-y-1/2 opacity-0 group-hover:opacity-100 flex items-center gap-1 transition-opacity">
                  {/* Download button */}
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      const downloadUrl = `${HYPHA_SERVER_URL}/bioimage-io/artifacts/${artifactId?.split('/').pop()}/files/${file.path}${editVersion && editVersion !== 'latest' ? `?version=${editVersion}` : ''}`;
                      window.open(downloadUrl, '_blank');
                    }}
                    title="Download file"
                    aria-label="Download file"
                    className="p-1 hover:bg-blue-100 rounded transition-colors"
                  >
                    <svg className="w-4 h-4 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                    </svg>
                  </button>
                  
                  {/* Delete button */}
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setShowDeleteConfirm(file.path);
                    }}
                    title="Delete file"
                    aria-label="Delete file"
                    className="p-1 hover:bg-red-100 rounded transition-colors"
                  >
                    <svg className="w-4 h-4 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                    </svg>
                  </button>
                </div>
            </div>
          );
          })
        )}
      </div>
    </div>
  );

  // Update the handleValidationComplete function
  const handleValidationComplete = (result: ValidationResult) => {
    setUploadStatus({
      message: result.success ? 'Validation successful!' : 'Validation failed',
      severity: result.success ? 'success' : 'error'
    });
    
    setIsContentValid(result.success);
    setHasContentChanged(false);

    // If validation failed and we're viewing rdf.yaml in form mode,
    // find the RDFEditor and switch it to YAML mode
    if (!result.success && selectedFile && endsWithRdfFileName(selectedFile.path)) {
      const rdfEditor = document.querySelector('[data-testid="rdf-editor"]');
      if (rdfEditor) {
        // Find and click the YAML mode button
        const yamlModeButton = rdfEditor.querySelector('[data-testid="yaml-mode-button"]');
        if (yamlModeButton instanceof HTMLButtonElement) {
          yamlModeButton.click();
        }
      }
    }

    // If validation successful, check for type changes in the RDF spec file
    if (result.success) {
      const rdfFile = files.find(file => endsWithRdfFileName(file.path));
      if (rdfFile) {
        try {
          const content = unsavedChanges[rdfFile.path] ??
            (typeof rdfFile.content === 'string' ? rdfFile.content : '');
          const rdfData = yaml.load(content);
          if (rdfData && typeof rdfData === 'object' && 'type' in rdfData) {
            setArtifactType(rdfData.type as string);
          }
        } catch (error) {
          console.error(`Error parsing ${rdfFileName}:`, error);
        }
      }
    }
  };

  const renderActionButtons = () => {
    // Get the latest content for the RDF spec file, including unsaved changes
    const getLatestRdfContent = () => {
      const rdfFile = files.find(file => endsWithRdfFileName(file.path));
      if (!rdfFile) return '';
      return unsavedChanges[rdfFile.path] ??
        (typeof rdfFile.content === 'string' ? rdfFile.content : '');
    };

    const isRdfFile = selectedFile ? endsWithRdfFileName(selectedFile.path) : false;
    const shouldDisableActions = isRdfFile && (!isContentValid || hasContentChanged);

    const showAdvancedButton = isLoggedIn && (isRdfFile || (artifactType === 'model' && artifactId));

    // "Has a committed (published) version" — true whenever the artifact has at
    // least one committed entry. Used to switch between the new-upload flow
    // (Review & Publish) and the update flow (Stage → edit → Commit/Discard).
    const hasPublishedVersion = lastVersion !== null;

    return (
      <>
      <div className="flex flex-wrap gap-2 w-full sm:w-auto">

        {/* Save button — disabled when viewing the published version of a model
            that already has a committed version (user must click "Stage for Editing" first). */}
        {selectedFile && isTextFile(selectedFile.name) && (
          <HintTooltip
            hint={!isStaged && hasPublishedVersion ? `Click "${hasStagedVersion ? 'Continue Editing Staged Version' : 'Stage for Editing'}" before saving changes.` : undefined}
            className="w-full sm:w-auto"
          >
            <button
              onClick={() => handleSave(selectedFile)}
              disabled={!unsavedChanges[selectedFile.path] || uploadStatus?.severity === 'info' || (!isStaged && hasPublishedVersion)}
              title={`Save (${navigator.platform.includes('Mac') ? '⌘' : 'Ctrl'}+S)`}
              className={`px-4 py-2 rounded-md font-medium transition-colors flex items-center justify-center gap-2 w-full sm:w-auto
                ${!unsavedChanges[selectedFile.path] || uploadStatus?.severity === 'info' || (!isStaged && hasPublishedVersion)
                  ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
                  : 'bg-gray-50 text-gray-700 hover:bg-gray-100 border border-gray-300'}`}
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7H5a2 2 0 00-2 2v9a2 2 0 002 2h14a2 2 0 002-2v-1M8 5a2 2 0 002 2h2a2 2 0 002-2M8 5a2 2 0 012-2h2a2 2 0 012 2m0 0h2a2 2 0 012 2v3m2 4H10m0 0l3-3m-3 3l3 3" />
              </svg>
              Save
            </button>
          </HintTooltip>
        )}

        {/* Advanced Options — shared popover (Server URL + Service ID + runner
            toggle + Reset Connection), identical on every page. */}
        {showAdvancedButton && (
          <AdvancedOptions
            serverUrl={conn.serverUrl}
            onServerUrlChange={conn.setServerUrl}
            serviceIdOverride={conn.serviceIdOverride}
            onServiceIdOverrideChange={conn.setServiceIdOverride}
            serviceIdPlaceholder={conn.baseRunners.activeServiceId ?? ''}
            toggleSelected={conn.toggleSelected}
            onSelectSite={conn.selectSite}
            siteAvailable={{ kth: conn.baseRunners.kth.available, denbi: conn.baseRunners.denbi.available }}
            siteLoading={conn.baseRunners.loading}
            onReset={conn.reset}
            isResetting={conn.isReconnecting || conn.isConnecting}
          />
        )}

        {/* Validator button */}
        {isRdfFile && (
          <div className="w-full sm:w-auto" title={`Run Validator (${navigator.platform.includes('Mac') ? '⌘' : 'Ctrl'}+R)`}>
            <ModelValidator
              rdfContent={getLatestRdfContent()}
              isDisabled={!server}
              onValidationComplete={(result) => {
                // Convert from ModelValidator ValidationResult to our local ValidationResult
                const convertedResult = {
                  success: result.success,
                  errors: result.success ? [] : [result.details]
                };
                handleValidationComplete(convertedResult);
              }}
              data-testid="model-validator-button"
              className="w-full sm:w-auto"
              modelRunners={modelRunners}
              hideRunnerToggle
            />
          </div>
        )}

        {/* Test Model — split button: trigger opens options dialog, result pill shows run outcome.
            The pill also reflects the stored test report from the collection so the editor always
            shows the current test status without requiring a fresh test run. */}
        {artifactType === 'model' && artifactId && (
          <ModelTester
            artifactId={artifactId}
            isStaged={isStaged}
            isDisabled={!server}
            onTestStart={() => setHasTestedThisSession(true)}
            onTestComplete={async (result) => {
              if (result) setLastTestResult(result);
              await loadArtifactFiles();
            }}
            storedTestReport={storedTestReport}
            isStoredReportOutdated={isTestReportOutdated}
            className="w-full sm:w-auto"
            modelRunners={modelRunners}
          />
        )}

        {/* Stage / Commit / Discard — update flow (artifact already published).
            Requires actual Hypha 'edit' permission on the artifact, so gated on
            canStageArtifact (not the broader canEditArtifact which includes
            collection admins who don't hold per-artifact Hypha edit rights). */}
        {canStageArtifact && hasPublishedVersion && (() => {
          if (!isStaged) {
            // Published view — offer to enter staging mode.
            return (
                <button
                  onClick={handleStageForEditing}
                  disabled={uploadStatus?.severity === 'info'}
                  className="px-4 py-2 rounded-md font-medium transition-colors flex items-center justify-center gap-2 w-full sm:w-auto bg-blue-600 text-white hover:bg-blue-700 disabled:bg-gray-100 disabled:text-gray-400 disabled:cursor-not-allowed"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                  </svg>
                  {hasStagedVersion ? 'Continue Editing Staged Version' : 'Stage for Editing'}
                </button>
              );
            }
            // Staged view — Commit and Discard.
            return (
              <>
                <button
                  onClick={handleCommitChanges}
                  disabled={uploadStatus?.severity === 'info'}
                  className="px-4 py-2 rounded-md font-medium transition-colors flex items-center justify-center gap-2 w-full sm:w-auto bg-blue-600 text-white hover:bg-blue-700 disabled:bg-gray-100 disabled:text-gray-400 disabled:cursor-not-allowed"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
                  </svg>
                  Commit
                </button>
                {/* Discard is temporarily disabled: the Hypha `discard` for an
                    in-place (edit_version) staging session deletes the edited
                    files from the committed version without restoring them,
                    permanently losing committed content. Re-enable once the
                    Hypha backend stages/discards in a separate prefix. */}
                <Tooltip
                  title="Temporarily disabled: discarding staged edits can delete committed files due to a Hypha bug. Commit your changes, or contact an admin to revert. Re-enabled once the backend is fixed."
                  placement="top"
                  arrow
                >
                  <span className="w-full sm:w-auto inline-flex">
                    <button
                      onClick={handleDiscardChanges}
                      disabled
                      aria-disabled="true"
                      className="px-4 py-2 rounded-md font-medium transition-colors flex items-center justify-center gap-2 w-full sm:w-auto bg-white text-red-400 border border-red-200 opacity-50 cursor-not-allowed"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                      </svg>
                      Discard
                    </button>
                  </span>
                </Tooltip>
              </>
            );
        })()}

        {/* Review & Publish — new-upload flow only (no committed version yet).
            Collection admins also see this so they can trigger review on their
            own new models; the actual commit in ReviewPublishArtifact uses
            the uploader's own Hypha permissions, which they do hold. */}
        {canEditArtifact && !hasPublishedVersion && (() => {
          if (!isStaged) return null;
          // A non-passing test no longer blocks submission — the confirmation
          // dialog in ReviewPublishArtifact is the safeguard there. But the user
          // must still have run Test Model at least once this session (a failing
          // run counts, so reviewers can see the model and help debug), OR a
          // remote test report must already exist for the artifact, OR the model
          // must already be under review.
          const isModel = artifactType === 'model' && !!artifactId;
          const isInReview = artifactInfo?.manifest?.status === 'in-review';
          const hasRemoteTestReport = storedTestReport != null;
          const testGateSatisfied =
            !isModel || hasTestedThisSession || hasRemoteTestReport || isInReview;
          const disabled = shouldDisableActions || !testGateSatisfied;
          const hint = !disabled ? undefined
            : shouldDisableActions
              ? (hasContentChanged
                  ? `Save your ${rdfFileName} changes first before reviewing and publishing.`
                  : `Fix the ${rdfFileName} validation errors first before reviewing and publishing.`)
              : 'Run Test Model at least once before submitting for review.';
          return (
            <HintTooltip hint={hint} className="w-full sm:w-auto">
              <button
                onClick={() => handleTabChange('review')}
                disabled={disabled}
                className={`px-4 py-2 rounded-md font-medium transition-colors flex items-center justify-center gap-2 w-full sm:w-auto
                  ${disabled
                    ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
                    : activeTab === 'review'
                      ? 'bg-blue-700 text-white'
                      : 'bg-blue-600 text-white hover:bg-blue-700'}`}
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                </svg>
                Review & Publish
              </button>
            </HintTooltip>
          );
        })()}
      </div>
      </>
    );
  };

  // Add delete confirmation dialog
  const renderDeleteConfirmDialog = () => (
    showDeleteConfirm && (
      <div className="fixed inset-0 bg-black bg-opacity-30 flex items-center justify-center z-50">
        <div className="bg-white rounded-lg p-6 max-w-md w-full mx-4">
          <h3 className="text-lg font-medium text-gray-900 mb-4">
            Delete File
          </h3>
          <p className="text-gray-500 mb-6">
            Are you sure you want to delete "{files.find(f => f.path === showDeleteConfirm)?.name}"? This action cannot be undone.
          </p>
          <div className="flex justify-end gap-3">
            <button
              onClick={() => setShowDeleteConfirm(null)}
              className="px-4 py-2 rounded-md text-gray-700 hover:bg-gray-100"
            >
              Cancel
            </button>
            <button
              onClick={() => {
                const file = files.find(f => f.path === showDeleteConfirm);
                // Closed at once, so that a second click has nothing to hit.
                setShowDeleteConfirm(null);
                if (file) handleDeleteFile(file);
              }}
              className="px-4 py-2 rounded-md bg-red-600 text-white hover:bg-red-700"
            >
              Delete
            </button>
          </div>
        </div>
      </div>
    )
  );

  // Weight-change safeguard dialog. Shown when a user tries to change a model
  // weight file while editing an already-published version in place. Offers to
  // create a new version (the existing New Version flow) where weight changes
  // are allowed.
  const renderWeightGuardDialog = () => (
    <MuiDialog
      open={!!weightGuard}
      onClose={() => setWeightGuard(null)}
      maxWidth="sm"
      fullWidth
    >
      <div className="p-6">
        <h3 className="text-lg font-medium text-gray-900 mb-4">
          Model weights are locked in a published version
        </h3>
        <div className="space-y-4 text-sm text-gray-600">
          <p>
            <span className="font-semibold text-gray-800">
              {weightGuard?.fileName}
            </span>{' '}
            is a model weight file, and this model already has a published
            version. Changing the weights of a published version would alter a
            citable release: the same version and DOI would then point to a
            different model.
          </p>
          <p>
            To update the model weights, create a new version. Your current
            files can be copied into it, and you can replace the weights there.
          </p>
        </div>
        <div className="mt-6 flex gap-3 justify-end">
          <button
            onClick={() => setWeightGuard(null)}
            className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-md hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500"
          >
            Cancel
          </button>
          <button
            onClick={() => {
              setWeightGuard(null);
              setShowNewVersionDialog(true);
            }}
            className="px-4 py-2 text-sm font-medium text-white border border-transparent rounded-md focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 bg-blue-600 hover:bg-blue-700"
          >
            Create New Version
          </button>
        </div>
      </div>
    </MuiDialog>
  );

  // Add function to handle new version creation
  const handleCreateNewVersion = async () => {
    if (!artifactManager || isCreatingVersion) return;

    setIsCreatingVersion(true);
    const releaseSession = holdSession();
    setCopyProgress(null);

    // Files that could not be copied into the new version, reported to the user
    // after the copy loop finishes.
    const copyFailures: string[] = [];

    try {
      // Remember the current committed version before entering staging
      const previousVersion = artifactInfo?.versions?.[artifactInfo.versions.length - 1]?.version;

      setUploadStatus({
        message: 'Creating new version...',
        severity: 'info'
      });

      // Create the new version in staging mode
      const newArtifact = await artifactManager.edit({
        artifact_id: artifactId,
        type: artifactType,
        stage: true,
        version: 'new',
        _rkwargs: true
      });
      console.log('new version created', newArtifact);

      // Copy files from previous version if requested
      if (newVersionCopyFiles && previousVersion) {
        try {
          setUploadStatus({
            message: 'Getting file list from previous version...',
            severity: 'info'
          });

          const fileList = await artifactManager.list_files({
            artifact_id: artifactId,
            version: previousVersion,
            _rkwargs: true
          });

          // Filter out directories, then copy smallest-first. Large files (model
          // weights, typically) are the ones that fail: each file is buffered as
          // a Blob in memory before being re-uploaded, so a multi-GB weight file
          // can exhaust the tab. Copying it last means every small file has
          // already landed in the new version, and only the weights need to be
          // uploaded manually afterwards.
          const filesToCopy = (fileList || [])
            .filter((file: any) => file.type !== 'directory')
            .sort((a: any, b: any) => (a.size ?? 0) - (b.size ?? 0));

          if (filesToCopy.length > 0) {
            setUploadStatus({
              message: `Copying ${filesToCopy.length} files to new version...`,
              severity: 'info'
            });

            for (let i = 0; i < filesToCopy.length; i++) {
              const file = filesToCopy[i];

              setCopyProgress({
                current: i + 1,
                total: filesToCopy.length,
                file: file.name
              });

              const copyLog = createUploadLog(`${file.name} (copied from ${previousVersion})`);
              const copyStep = <T,>(name: string, call: () => Promise<T>, result?: (value: T) => string) =>
                copyLog.step(name, () => keepTrying(call, {
                  onWait: (error, attempt, delay) => copyLog.waiting(name, error, attempt, delay)
                }), result);
              try {
                copyLog.environment(`${artifactId}, file ${i + 1} of ${filesToCopy.length}, ${file.size} bytes`);
                // Download from previous committed version. The address and the download belong
                // together: a new try gets a new address.
                const fileContent = await copyStep('download from the previous version', async () => {
                  const downloadUrl = await liveManager.get_file({
                    artifact_id: artifactId,
                    file_path: file.name,
                    version: previousVersion,
                    _rkwargs: true
                  });
                  const response = await fetch(downloadUrl);
                  if (!response.ok) throw new UploadHttpError(response.status, `Failed to download ${file.name}`);
                  return response.blob();
                }, (blob) => `${blob.size} bytes`);

                // Upload to new version staging, with the same retries as a dropped file. A
                // model's weights are by far the largest part, so its percentage is shown.
                await uploadFile({
                  artifactManager: liveManager,
                  log: copyLog,
                  putConfig: { artifact_id: artifactId, file_path: file.name, _rkwargs: true },
                  body: fileContent,
                  onProgress: wholePercent((percent) =>
                    setUploadStatus({
                      message: `Copying ${file.name}... ${percent}%`,
                      severity: 'info',
                      progress: percent
                    })
                  )
                });
                copyLog.succeeded(`${fileContent.size} bytes sent`);
              } catch (fileError) {
                copyLog.failed(fileError);
                copyFailures.push(file.name);
                setUploadStatus({
                  message: `Warning: Failed to copy ${file.name}. Continuing...`,
                  severity: 'error'
                });
              }
            }

            setCopyProgress(null);
          }
        } catch (copyError) {
          console.error('Error copying files:', copyError);
          setCopyProgress(null);
          setUploadStatus({
            message: 'Warning: New version created but failed to copy files. You can upload files manually.',
            severity: 'error'
          });
        }
      }

      // A file that failed to copy is not fatal (the version exists and holds
      // the rest of the files), but the user has to know which files they still
      // need to upload by hand. The status banner auto-dismisses after 3s and
      // the redirect below overwrites it, so raise the shared error dialog,
      // which persists until dismissed.
      if (copyFailures.length > 0) {
        showError(
          'New version created, but some files were not copied',
          new Error(
            `These files could not be copied from the previous version and must be uploaded manually: ${copyFailures.join(', ')}.`
          ),
          artifactId
        );
      } else {
        setUploadStatus({
          message: 'New version created successfully. Redirecting to edit mode...',
          severity: 'success'
        });
      }

      // Close the dialog
      setShowNewVersionDialog(false);

      // Redirect to the staging version after a short delay
      setTimeout(() => {
        const stagePath = `/edit/${encodeURIComponent(artifactId || '')}/stage`;
        navigate(stagePath);
      }, 1500);

    } catch (error) {
      console.error('Error creating new version:', error);
      setUploadStatus({
        message: 'Error creating new version',
        severity: 'error'
      });
      showError('Error creating new version', error, artifactId);
    } finally {
      releaseSession();
      setIsCreatingVersion(false);
    }
  };

  // Add new version dialog component
  const renderNewVersionDialog = () => (
    <MuiDialog 
      open={showNewVersionDialog} 
      onClose={() => setShowNewVersionDialog(false)}
      maxWidth="md"
      fullWidth
    >
      <div className="p-6">
        <h3 className="text-lg font-medium text-gray-900 mb-4">
          Create New Version
        </h3>
        
        {/* Show progress during creation */}
        {isCreatingVersion && (
          <div className="mb-6 bg-blue-50 border border-blue-200 rounded-lg p-4">
            <div className="flex items-start gap-3">
              <svg className="animate-spin w-5 h-5 text-blue-600 mt-0.5 flex-shrink-0" viewBox="0 0 24 24">
                <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
              </svg>
              <div className="flex-1">
                <h4 className="font-medium text-blue-900 mb-2">Creating New Version</h4>
                <div className="text-sm text-blue-800 mb-2">
                  {uploadStatus?.message || 'Processing...'}
                </div>
                {copyProgress && (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between text-sm text-blue-800">
                      <span>Copying files ({copyProgress.current}/{copyProgress.total})</span>
                      <span>{Math.round((copyProgress.current / copyProgress.total) * 100)}%</span>
                    </div>
                    <div className="w-full bg-blue-200 rounded-full h-2">
                      <div
                        className="bg-blue-600 h-2 rounded-full transition-all duration-300"
                        style={{ width: `${(copyProgress.current / copyProgress.total) * 100}%` }}
                      />
                    </div>
                    <div className="text-xs text-blue-700 truncate">
                      Current file: {copyProgress.file}
                    </div>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Warning and guidance section - only show when not creating */}
        {!isCreatingVersion && (
          <div className="space-y-4 mb-6">
            <div className="bg-blue-50 border border-blue-200 rounded-lg p-4">
              <div className="flex items-start gap-3">
                <svg className="w-5 h-5 text-blue-600 mt-0.5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
                <div className="text-sm text-blue-800">
                  <h4 className="font-semibold mb-2">When should you create a new version?</h4>
                  <div className="space-y-2">
                    <p><strong>Create new version when:</strong></p>
                    <ul className="list-disc pl-4 space-y-1">
                      <li>Model weight files have changed</li>
                      <li>Model architecture or functionality has been modified</li>
                      <li>Breaking changes to the model interface</li>
                      <li>Significant improvements that warrant a version bump</li>
                    </ul>

                    <p className="mt-3"><strong>You don't need a new version for:</strong></p>
                    <ul className="list-disc pl-4 space-y-1">
                      <li>Editing the RDF.yaml metadata file</li>
                      <li>Updating cover images or documentation</li>
                      <li>Fixing typos in descriptions</li>
                      <li>Adding or updating tags and citations</li>
                    </ul>
                  </div>
                </div>
              </div>
            </div>

            <FormControlLabel
              control={
                <Checkbox
                  checked={newVersionCopyFiles}
                  onChange={(e) => setNewVersionCopyFiles(e.target.checked)}
                />
              }
              label={
                <div className="ml-2">
                  <div className="font-medium">Copy existing files to new version</div>
                  <div className="text-sm text-gray-500">
                    Downloads all files from the current version and re-uploads them to the new version.
                    This may take several minutes for large models. Uncheck to start with a clean version.
                  </div>
                </div>
              }
            />
          </div>
        )}

        <div className="mt-6 flex gap-3 justify-end">
          <button
            onClick={() => setShowNewVersionDialog(false)}
            disabled={isCreatingVersion}
            className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-md hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            Cancel
          </button>
          <button
            onClick={handleCreateNewVersion}
            disabled={isCreatingVersion || !knowsPublished}
            className="px-4 py-2 text-sm font-medium text-white bg-blue-600 border border-transparent rounded-md hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
          >
            {isCreatingVersion ? (
              <>
                <svg className="animate-spin w-4 h-4" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                </svg>
                Creating...
              </>
            ) : (
              'Create New Version'
            )}
          </button>
        </div>
      </div>
    </MuiDialog>
  );

  // Add this handleValidate function before setupKeyboardShortcuts
  const handleValidate = () => {
    if (!selectedFile || !endsWithRdfFileName(selectedFile.path)) {
      return; // Only validate RDF files
    }

    if (!user?.email) {
      setValidationErrors(['You must be logged in to validate changes']);
      return;
    }

    // Get the latest content including unsaved changes
    const content = unsavedChanges[selectedFile.path] ?? 
      (typeof selectedFile.content === 'string' ? selectedFile.content : '');
    
    // Validate the content
    const validation = validateRdfContent(
      content,
      artifactInfo?.id || '',
      artifactInfo?.manifest?.id_emoji || '',
      user.email
    );

    // Update validation state and show results
    setIsContentValid(validation.success);
    setHasContentChanged(false);
    
    if (!validation.success) {
      setValidationErrors(validation.errors);
      setUploadStatus({
        message: 'Validation failed. Please fix the errors.',
        severity: 'error'
      });
    } else {
      setUploadStatus({
        message: 'Validation successful!',
        severity: 'success'
      });
    }
  };

  // Update setupKeyboardShortcuts to include handleValidate in dependencies
  const setupKeyboardShortcuts = useCallback(() => {
    const shortcuts: KeyboardShortcut[] = [
      {
        key: 's',
        ctrlKey: true,
        metaKey: true,
        handler: () => {
          if (selectedFile && isTextFile(selectedFile.name)) {
            handleSave(selectedFile);
          }
        }
      },
      {
        key: 'v',
        ctrlKey: true,
        metaKey: true,
        handler: () => {
          if (selectedFile && endsWithRdfFileName(selectedFile.path)) {
            handleValidate();
          }
        }
      }
    ];

    const handleKeyDown = (e: KeyboardEvent) => {
      shortcuts.forEach(shortcut => {
        if (
          e.key === shortcut.key &&
          (!shortcut.ctrlKey || e.ctrlKey) &&
          (!shortcut.metaKey || e.metaKey)
        ) {
          e.preventDefault();
          shortcut.handler();
        }
      });
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [selectedFile, handleSave, handleValidate, unsavedChanges, files]); // Add handleValidate

  // Add this useEffect to set up the keyboard shortcuts
  useEffect(() => {
    const cleanup = setupKeyboardShortcuts();
    return cleanup;
  }, [setupKeyboardShortcuts]);

  // Add this function near the top of the component
  const handleCopyId = () => {
    const id = artifactInfo?.id.split('/').pop() || '';
    navigator.clipboard.writeText(id);
    // Optionally add some visual feedback
    setUploadStatus({
      message: 'ID copied to clipboard',
      severity: 'success'
    });
  };

  // Add download function
  const handleDownload = () => {
    if (!artifactInfo) return;
    
    const id = artifactInfo.id.split('/').pop() || '';
    const versionParam = isStaged ? '?version=stage' : '';
    const downloadUrl = `${HYPHA_SERVER_URL}/bioimage-io/artifacts/${id}/create-zip-file${versionParam}`;
    
    window.open(downloadUrl, '_blank');
  };

  // Add ValidationErrorDialog
  const ValidationErrorDialog: React.FC<{
    open: boolean;
    errors: string[];
    onClose: () => void;
  }> = ({ open, errors, onClose }) => (
    <MuiDialog open={open} onClose={onClose} maxWidth="sm" fullWidth>
      <div className="p-6">
        <h3 className="text-lg font-medium text-gray-900 mb-4">
          Invalid RDF.yaml Content
        </h3>
        <div className="space-y-4">
          <div className="bg-red-50 border border-red-200 rounded-lg p-4">
            <ul className="list-disc pl-4 space-y-2 text-red-700">
              {errors.map((error, index) => (
                <li key={index}>{error}</li>
              ))}
            </ul>
          </div>
          <p className="text-sm text-gray-500">
            Please fix these issues before saving. The ID and emoji fields must match the artifact's assigned values.
          </p>
        </div>
        <div className="mt-6 flex justify-end">
          <button
            onClick={onClose}
            className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-md hover:bg-gray-50"
          >
            Close
          </button>
        </div>
      </div>
    </MuiDialog>
  );

  // Add this function before renderFileContent
  const checkImageDimensions = (url: string, fileName: string) => {
    const img = new Image();
    img.onload = () => {
      setImageDimensions({ width: img.width, height: img.height });
    };
    img.src = url;
  };

  // Add handler for deleting a version
  const handleShaDialogClose = (result: boolean) => {
    if (shaDialogState && shaDialogState.resolve) {
      shaDialogState.resolve(result);
    }
    setShaDialogState(null);
  };

  const renderShaDialog = () => (
    <MuiDialog 
      open={!!shaDialogState?.isOpen} 
      onClose={() => handleShaDialogClose(false)} // Treat closing as "No"
      maxWidth="sm"
      fullWidth
    >
      <div className="p-6">
        <h3 className="text-lg font-medium text-gray-900 mb-4">
          Update RDF Reference?
        </h3>
        <div className="space-y-4">
          <p className="text-sm text-gray-500">
            The file content for <span className="font-semibold text-gray-700">{shaDialogState?.fileName}</span> has changed since it was last referenced in <code className="bg-gray-100 px-1 py-0.5 rounded text-xs">{rdfFileName}</code>.
          </p>
          <p className="text-sm text-gray-500">
            Do you want to update the reference (SHA256) in <code className="bg-gray-100 px-1 py-0.5 rounded text-xs">{rdfFileName}</code>?
          </p>
        </div>
        <div className="mt-6 flex gap-3 justify-end">
          <button
            onClick={() => handleShaDialogClose(false)}
            className="px-4 py-2 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-md hover:bg-gray-50 focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500"
          >
            Abort Upload
          </button>
          <button
            onClick={() => handleShaDialogClose(true)}
            className="px-4 py-2 text-sm font-medium text-white border border-transparent rounded-md focus:outline-none focus:ring-2 focus:ring-offset-2 focus:ring-blue-500 bg-blue-600 hover:bg-blue-700"
          >
            Update & Continue
          </button>
        </div>
      </div>
    </MuiDialog>
  );

  return (
    // The WHOLE page takes a drop. It used to be the file list alone, and a file dropped anywhere
    // else was swallowed without a word.
    <div {...getRootProps()} className="flex flex-col" data-testid="edit-drop-zone">
      {isDragActive && (
        <div className="fixed inset-0 z-[100] pointer-events-none flex items-center justify-center bg-blue-50 bg-opacity-80 border-4 border-dashed border-blue-400">
          <div className="bg-white rounded-lg shadow px-6 py-4 text-lg font-medium text-blue-700">
            {isStaged ? 'Drop files to add them' : 'Start editing before adding files'}
          </div>
        </div>
      )}

      {/* Header - make it fixed for small screens */}
      <div className="bg-white px-4 py-2 flex justify-between items-center sticky top-0 border-b border-gray-200">
        <div className="flex items-center gap-2">
          {/* Toggle sidebar button */}
          <button
            onClick={() => setIsSidebarOpen(!isSidebarOpen)}
            className="p-2 rounded-md text-gray-500 hover:bg-gray-100 lg:hidden"
            aria-label="Toggle sidebar"
          >
            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>

          {/* Back button */}
          <button
            onClick={() => navigate(getBackPath())}
            className="flex items-center text-gray-600 hover:text-gray-900"
          >
            <svg className="w-5 h-5 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 19l-7-7m0 0l7-7m-7 7h18" />
            </svg>
            <span className="hidden sm:inline">
              {getBackPath().includes('/review') ? 'Back to Review Artifacts' : 'Back to My Artifacts'}
            </span>
          </button>
        </div>
      </div>

      <div className="flex flex-1 overflow-hidden relative lg:w-full">
        {/* Sidebar - update z-index */}
        <div className={`
          ${isSidebarOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'} 
          w-80 bg-gray-50 border-r border-gray-200 flex flex-col 
          fixed lg:relative 
          top-[48px] lg:top-0 bottom-0 left-0
          transition-transform duration-300 ease-in-out 
          z-20
          overflow-hidden
        `}>
          {/* As high as the window below the two bars, so a long file list scrolls by itself. When it
              made the page longer instead, the editor's first line went under the site header. */}
          <div className="flex flex-col h-full lg:max-h-[calc(100vh-105px)]">

          {/* Artifact Info Box - always visible */}
          <div className="border-t border-gray-200 bg-white p-4 space-y-2">
            {artifactInfo ? (
              <>
                <div className="flex items-center justify-between">
                  <p className="text-base text-gray-900 truncate max-w-[180px]" title={artifactInfo.manifest.name}>
                    {artifactInfo.manifest.name}
                  </p>
                  <span className="text-xs bg-blue-100 text-blue-800 px-2 py-1 rounded-full">
                    {isStaged ? 'stage' : (lastVersion || '')}
                  </span>
                </div>
                <div className="text-xs text-gray-500 font-mono mt-2 flex items-center gap-1">
                  {artifactInfo.manifest.id_emoji && (
                    <span 
                      role="img" 
                      aria-label="model emoji"
                      className="w-5 h-5 flex items-center justify-center bg-gray-100 rounded-full text-sm"
                    >
                      {artifactInfo.manifest.id_emoji}
                    </span>
                  )}
                  <code className="bg-gray-100 px-2 py-0.5 rounded select-all">
                    {artifactInfo.id.split('/').pop()}
                  </code>
                  <button
                    onClick={handleCopyId}
                    className="p-1 hover:bg-gray-100 rounded-md transition-colors"
                    title="Copy ID"
                  >
                    <svg className="w-4 h-4 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 5H6a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2v-1M8 5a2 2 0 002 2h2a2 2 0 002-2M8 5a2 2 0 012-2h2a2 2 0 012 2m0 0h2a2 2 0 012 2v3m2 4H10m0 0l3-3m-3 3l3 3" />
                    </svg>
                  </button>
                  <button
                    onClick={handleDownload}
                    className="p-1 hover:bg-gray-100 rounded-md transition-colors"
                    title="Download artifact"
                  >
                    <svg className="w-4 h-4 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                    </svg>
                  </button>
                </div>
                {/* Add status badge if artifact is staged */}
                {artifactInfo.staging !== null && (
                  <div className="mt-2">
                    <span className="text-xs bg-yellow-100 text-yellow-800 px-2 py-1 rounded-full">
                      status: {(artifactInfo.manifest as any)?.status || 'staged'}
                    </span>
                  </div>
                )}
               
              </>
            ) : (
              <div className="text-sm text-gray-500">Loading artifact info...</div>
            )}
          </div>
          {/* Navigation buttons */}
          {renderSidebarNav()}

          {/* Files list - always visible */}
          {renderFileList()}
          </div>
        </div>

        {/* Main content area */}
        <div className="w-full flex flex-col overflow-hidden min-h-[80vh]">
          {/* Status bar - only show when not in review tab */}
          {files.length > 0 && activeTab !== 'review' && (
            <div ref={statusBarRef} className="border-b border-gray-200 bg-white sticky top-0 z-10">
              <div className={`p-2 ${uploadStatus?.progress !== undefined ? 'pb-0' : ''}`}>
                <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
                  {/* Status section - add max width for large screens */}
                  <div className="flex-grow min-w-0 lg:max-w-[50%]">
                    {uploadStatus && (
                      <div className="flex items-center gap-2">
                        {/* It wraps instead of being cut off: the percentage is at the end. */}
                        <span title={uploadStatus.message} className={`text-base min-w-0 break-words ${
                          uploadStatus.severity === 'error' ? 'text-red-600' :
                          uploadStatus.severity === 'success' ? 'text-green-600' :
                          'text-blue-600'
                        }`}>
                          {shortenWords(uploadStatus.message)}
                        </span>
                      </div>
                    )}
                    {uploadStatus?.progress !== undefined && (
                      <LinearProgress
                        variant="determinate"
                        value={uploadStatus.progress}
                        sx={{ mt: 1, height: 4, borderRadius: 2 }}
                      />
                    )}
                  </div>

                  {/* Buttons section - add relative positioning and higher z-index */}
                  <div className="flex flex-wrap gap-2 lg:justify-end lg:flex-nowrap relative z-50">
                    {renderActionButtons()}
                  </div>
                </div>
              </div>

              {/* Progress bar at the bottom edge */}
              {uploadStatus?.progress !== undefined && (
                <LinearProgress 
                  variant="determinate" 
                  value={uploadStatus.progress} 
                  sx={{ 
                    height: 4,
                    borderRadius: 0,
                    marginTop: 1,
                  }}
                />
              )}
            </div>
          )}

          {/* Content area - update height calculation */}
          <div ref={contentAreaRef} className="flex-1 overflow-auto min-h-[calc(80vh-145px)]">
            {renderContent()}
          </div>
        </div>
      </div>

      {/* Publish Confirmation Dialog */}
      {renderPublishDialog()}

      {renderDeleteConfirmDialog()}

      {renderNewVersionDialog()}

      {renderWeightGuardDialog()}

      {renderShaDialog()}

      {renderOverwriteDialog()}

      {/* Add ValidationErrorDialog */}
      <ValidationErrorDialog
        open={validationErrors.length > 0}
        errors={validationErrors}
        onClose={() => setValidationErrors([])}
      />

      {/* Update overlay for mobile */}
      {isSidebarOpen && (
        <div 
          className="lg:hidden fixed inset-0 top-[48px] bg-black bg-opacity-50 z-10"
          onClick={() => setIsSidebarOpen(false)}
        />
      )}
    </div>
  );
};

/**
 * Every model gets a page of its own. The route is the same for all of them, so without the key React would
 * keep the page when only the model in the address changes, with the open file, the changes held in the
 * browser and every load that is still running. They would then be shown, and could be published, as the
 * ones of the other model.
 */
const EditPage: React.FC = () => {
  const { artifactId } = useParams<{ artifactId: string }>();
  // The comments of the review tab hold what is under way for each model on their own.
  const commentsHeld = useCommentsHeld();
  // Made once per model: every letter of a comment renders this component again.
  const [hasUnsaved, setHasUnsaved] = useState(false);
  const page = useMemo(() => <Edit key={artifactId} onUnsaved={setHasUnsaved} />, [artifactId]);
  return (
    <CommentsHeldContext.Provider value={commentsHeld}>
      {/* A connection that is away for some seconds would sign the person out, and what they wrote would go. */}
      {(hasUnsaved || hasTextUnderway(commentsHeld)) && <KeepSession />}
      {page}
    </CommentsHeldContext.Provider>
  );
};

export default EditPage; 