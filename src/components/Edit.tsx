import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import Editor from './CodeEditor';
import { useKeepPlace } from '../hooks/useKeepPlace';
import { CommentsHeldContext, hasTextUnderway, isMissingFileError, useCommentsHeld } from './Comments';
import KeepSession from './KeepSession';
import { endLogin } from '../utils/endLogin';
import { useHyphaStore } from '../store/hyphaStore';
import { LinearProgress, Dialog as MuiDialog } from '@mui/material';
import UnsavedChangesDialog from './UnsavedChangesDialog';
import {
  EditSession, emptySession, applyChange, revertPath, undo, redo, hasChanges,
  discardAll, textContents, typeText, withFoldersOpened, resultingPaths,
} from '../utils/editSession';
import { matchesShortcut } from '../utils/keyboardShortcut';
import { useLocation, useNavigate, useNavigationType, useParams, useSearchParams } from 'react-router-dom';
import { ArtifactInfo } from '../types/artifact';
import { useDropzone } from 'react-dropzone';
import { useFillToWindowBottom } from '../hooks/useFillToWindowBottom';
import ModelTester, { TestResult } from './ModelTester';
import ModelValidator from './ModelValidator';
import HintTooltip from './HintTooltip';
import FileNotice from './FileNotice';
import { describeLoadFailure, requireFile, sizeFromFirstBytes } from '../utils/fileLoad';
import ReviewChanges from './ReviewChanges';
import { Spinner } from './Spinner';
import { CHECKSUM_AT_ONCE_BYTES, CHECKSUM_LATER, ReviewFile, reviewFiles } from '../utils/publishReview';
import { useModelRunnerConnection } from '../hooks/useModelRunnerConnection';
import ReviewPublishArtifact from './ReviewPublishArtifact';
import { useReviewChecklist } from '../hooks/useReviewChecklist';
import yaml from 'js-yaml';
import RDFEditor from './RDFEditor';
import { uploadFile } from '../utils/uploadInParts';
import { createUploadLog, describeError, scrubbedError } from '../utils/uploadLog';
import { answerWithin, AskForSave, gotNoAnswer, keepTrying, patienceOfASave, SAVE_PATIENCE } from '../utils/serverPatience';
import { beginSending } from '../utils/sending';
import { useFollowLogin } from '../hooks/useFollowLogin';
import { showToast } from '../store/toastStore';
import { testAfterPublishing } from '../utils/publishedModelTest';
import { shortenWords } from '../utils/shortenWords';
import { changedFiles, FileStates, listArtifactFiles, listFileStates, sizeOfArtifactFile } from '../utils/listArtifactFiles';
import { isMac, isSaveShortcut } from '../utils/saveShortcut';
import { publishRecord } from '../utils/publishRecord';
import { ExpectedFile } from '../utils/uploadVerification';
import { remoteFile } from '../utils/remoteFile';
import { UploadHttpError } from '../utils/uploadRetry';
import { previewContent, storedFileProblem, waitingMessage, wholePercent } from '../utils/editPageUpload';
import { calculateSHA256, calculateFileSHA256 } from '../utils/sha256';
import { getArtifactRights, getIsReviewer, buildContributorPermissions } from '../utils/roles';
import { canRemoveFile, isInPreparedVersion } from '../utils/preparedVersion';
import { isInternalArtifactFile } from '../utils/internalFiles';
import { BIOIMAGEIO_YAML, RDF_YAML, isRdfFileName, endsWithRdfFileName, detectRdfFileName, findRdfFile } from '../utils/rdfFile';
import { HYPHA_SERVER_URL } from '../config/hypha';
import { downloadAddress, extractFilePath, isLargeFile, resolveTestReportUrl } from '../utils/urlHelpers';
import { changeYaml } from '../utils/changeYaml';
import { updateManifestSha256, updateRdfFileReference } from '../utils/sha-handling';
import { logFailure } from '../utils/failureLog';
import { mintZenodoVersion } from '../utils/zenodoMint';
import { emojiFieldError } from '../utils/idEmoji';

import { publishDecision, PublishDecision } from '../utils/publishDecision';
import { Compared, compareFiles } from '../utils/compareFiles';
import { publishSummary, PublishSummary } from '../utils/publishSummary';
import { weightsChange } from '../utils/weightsChange';
import { extractWeightFilePaths, ZIP_DOWNLOAD_KEY } from '../utils/downloadWeights';
import { savePlan, saveBlockedBecause } from '../utils/savePlan';
import { runSavePlan, describeFailure } from '../utils/runSavePlan';
import { makeHyphaSaveOps } from '../utils/hyphaSaveOps';
import { formatLastUpdated, lastUpdatedMoved } from '../utils/lastUpdated';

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


/**
 * What the confirmation dialog is showing, and what pressing its confirm button will do.
 *
 * The three fields answer three different questions and none of them can be derived from another:
 * the DECISION says whether this publish goes in place or into a new version and what the heading
 * says, the SUMMARY lists the files, and `leaveTo` records that the user reached this dialog by
 * trying to navigate away, so a successful publish continues to where they were going.
 */
interface PublishConfirmState {
  decision: PublishDecision;
  /**
   * Null when nothing is held in the browser. That is not "nothing to publish": it is the model
   * found already staged, whose unpublished changes were made somewhere else and so cannot be
   * listed here. The dialog says that rather than showing an empty list.
   */
  summary: PublishSummary | null;
  /** Every file as it is and as it would be. */
  files: ReviewFile[];
  /** The lines of the texts, worked out before the dialog opens. */
  compared: Record<string, Compared>;
  /** Where to go after publishing, when Publish was chosen from the leave dialog. */
  leaveTo?: string | null;
  /** The version this publish creates, or null when it changes the published one. */
  newVersion: string | null;
  /** The changes as they are listed, a deleted folder as the files in it. */
  session: EditSession;
  /** Every published file, those in folders too. */
  publishedPaths: string[];
  /** How those files were when Publish was pressed. */
  states: FileStates;
  /** The held changes the question is about. With others in the meantime it has to be asked again. */
  held: EditSession;
  /** The server already had unpublished changes. They are published as well. */
  hadUnpublished: boolean;
  /** These are a new version that is being prepared. */
  preparesNew: boolean;
}

/** How the published model looked when editing began. A publish checks that nobody else has changed it. */
interface EditBaseline {
  artifactId: string;
  mtime: number | null;
  version: string | null;
}

const CHANGED_ELSEWHERE = 'The unpublished version of this model was changed elsewhere, so nothing was published. '
  + 'Reload the page to see what is there now.';

/** A text larger than this is not opened in the editor. */
const LARGEST_TEXT = 20 * 1024 * 1024;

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
  /** As the server lists it. */
  fileSize?: number;
  /** The version in the address when it had been read. */
  readAt?: string;
}

// Add this interface for the tab type
interface ContentTab {
  id: 'files' | 'review';
  label: string;
  icon: React.ReactNode;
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

/**
 * The address as it is at this moment.
 *
 * For work that began before it changed, and for the moment between a click that changes it and the next
 * render. What the page got from the router is the old address then, and writing that brings it back.
 */
const addressNow = () => {
  const [path, query = ''] = window.location.hash.replace(/^#/, '').split('?');
  return { path, params: new URLSearchParams(query) };
};

/** Where the question before leaving goes on when Logout was pressed. No address. */
const TO_LOGOUT = 'logout';

interface EditProps {
  /** Whether a comment, a reply or an edited comment has text that is not posted yet. */
  isCommenting: boolean;
}

const Edit: React.FC<EditProps> = ({ isCommenting }) => {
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
  const [searchParams] = useSearchParams();
  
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
  const [chosenFile, setSelectedFile] = useState<FileNode | null>(null);
  const { artifactManager, isLoggedIn, server, user, showError, logout, connectionStatus } = useHyphaStore();
  // Where a validation and a test run. One setting on every page.
  const conn = useModelRunnerConnection();

  const [uploadStatus, setUploadStatus] = useState<{
    message: string;
    severity: 'info' | 'success' | 'error';
    progress?: number;
    /** Still running, so it stays until its end is reported. */
    busy?: boolean;
    /** The load that failed. When the same one works later, this is not true any more. */
    ofLoading?: string;
  } | null>(null);
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  // Files whose last load failed, by path, with the reason. Without this a failure looks like a load
  // that is still going on.
  const [loadFailures, setLoadFailures] = useState<Record<string, string>>({});
  const loadsRunning = useRef(new Map<string, ReturnType<typeof loadFileContent>>());
  // THE BROWSER-HELD EDITS, and their undo history. The session is the source of truth; the
  // `unsavedChanges` map below is DERIVED from it.
  //
  // Why both: the component reads held text in about twenty-five places, all of them expecting
  // `unsavedChanges[path]` to be a string. Deriving that view lets the session carry the change
  // kinds a string map cannot express (an add, a replace, a rename, a delete, and a File held by
  // reference rather than read into memory) without retyping every read site, and it keeps ONE
  // source of truth instead of a session plus a parallel map that can drift apart.
  //
  // Writers go through the session. There is no setUnsavedChanges any more, deliberately: a
  // second writer into the derived view is exactly the drift this shape exists to prevent.
  const [heldEdits, setHeldEdits] = useState<EditSession>(emptySession);
  const heldEditsRef = useRef(heldEdits);
  /** The yaml of the last publish from this page. */
  const sentDescriptorRef = useRef<string | null>(null);
  heldEditsRef.current = heldEdits;
  const unsavedChanges = useMemo(() => textContents(heldEdits), [heldEdits]);
  // Every kind of change counts, also a file that was only added or deleted.
  const hasUnsavedEdits = hasChanges(heldEdits);

  // WHAT THE FILE LIST SHOWS: the model's files, plus anything ADDED in the browser and not yet
  // saved. Without this an added file is invisible, because the list renders what Hypha returned
  // and a held add is by definition not there yet. A browser run found exactly that: selecting a
  // file in edit mode put it in the session and changed nothing on screen, which reads as the
  // control having done nothing. It is the same fault the pending badges fix for an edit or a
  // delete, except an add needs a ROW rather than a badge, because there is nothing to badge.
  const listedFiles = useMemo(() => {
    const known = new Set(files.map((f) => f.path));
    const added = Object.values(heldEdits.changes)
      // Also as text, once somebody has typed into it.
      .filter((c) => (c.kind === 'add' || c.kind === 'edit') && !known.has(c.path))
      .map((c) => ({
        name: c.path.split('/').pop() || c.path,
        path: c.path,
        isDirectory: false,
      } as FileNode));
    return [...files, ...added];
  }, [files, heldEdits]);

  // THE CHOSEN FILE AS IT IS SHOWN. `files` holds what is published, and never what was changed in the
  // browser. A file that was added or put in place of another one is read from the disk it is on.
  const chosenChange = chosenFile ? heldEdits.changes[chosenFile.path] : undefined;
  const heldFile = chosenChange?.kind === 'add' || chosenChange?.kind === 'replace' ? chosenChange.file as unknown as File : null;
  const [heldContent, setHeldContent] = useState<{ file: File; content: NonNullable<FileNode['content']> } | null>(null);
  const selectedFile = useMemo<FileNode | null>(() => {
    if (!chosenFile) return null;
    if (heldFile) return { ...chosenFile, content: heldContent?.file === heldFile ? heldContent.content : undefined };
    // Its text is in the held edits.
    if (chosenChange?.kind === 'edit' && chosenFile.content == null) return { ...chosenFile, content: '' };
    return chosenFile;
  }, [chosenFile, chosenChange, heldFile, heldContent]);
  useEffect(() => {
    if (!chosenFile) return;
    const { path, content: published } = chosenFile;
    let left = false;
    const show = async () => {
      if (!heldFile) {
        // Back to the published picture after an undo.
        if (isImageFile(path) && published instanceof ArrayBuffer) setImageUrl(await getImageDataUrl(published, path));
        return;
      }
      const content = isTextFile(path) && heldFile.size <= LARGEST_TEXT ? await heldFile.text()
        : isImageFile(path) ? await heldFile.arrayBuffer()
          : { type: 'size-only' as const, fileSize: heldFile.size };
      const url = content instanceof ArrayBuffer ? await getImageDataUrl(content, path) : null;
      if (left) return;
      setLoadFailures(({ [path]: _earlier, ...others }) => others);
      setHeldContent({ file: heldFile, content });
      if (url) setImageUrl(url);
    };
    show().catch((error) => {
      console.error('Could not read a file given to this page:', error);
      if (!left) setLoadFailures((prev) => ({ ...prev, [path]: 'It cannot be read from your disk any more. Was it moved or changed?' }));
    });
    return () => { left = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chosenFile?.path, heldFile]);
  // An added file that was taken out again, or undone, is not there to be shown any more.
  useEffect(() => {
    if (chosenFile && files.length > 0 && !listedFiles.some((f) => f.path === chosenFile.path)) setSelectedFile(null);
  }, [chosenFile, files, listedFiles]);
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
  /** Something in the review tab that is not posted or saved yet: a comment, a review, the model's record. */
  const hasWritten = isCommenting || reviewChecklist.isUnderway || hasUnsavedRecord;
  /** What the person would lose with the page or with their login. */
  const hasOwnWork = hasUnsavedEdits || hasWritten;
  /**
   * The record's `last_modified` as it stood before the publish that is running, or null when no
   * publish has run in this page's life.
   *
   * THIS IS WHAT MAKES AN IN-PLACE SAVE VISIBLE. The save rewrites the files inside the published
   * version and adds no version, so the version number and its date are the same afterwards and
   * the page would otherwise be identical to the page before. Holding the earlier value lets the
   * published view say that the model moved, and say when, instead of leaving the user to decide
   * from an unchanged page whether their work was taken.
   *
   * It survives the navigation back to the published route because both routes are the same
   * `Route` element, `/edit/:artifactId/:version?`, so React keeps this component mounted and
   * only the parameter changes.
   */
  const [publishedBefore, setPublishedBefore] = useState<{
    /** The model it was. */
    artifactId: string;
    lastModified: number | null;
    /** The version that was out, and the new one, if the publish made one. */
    version: string | null;
    newVersion: string | null;
  } | null>(null);
  const [showPublishDialog, setShowPublishDialog] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState<string | null>(null);
  // Discard throws away everything changed since Edit, and there is no undo, so it asks first.
  const [showDiscardConfirm, setShowDiscardConfirm] = useState<boolean>(false);
  const [isStaged, setIsStaged] = useState<boolean>(version === 'stage' || !version);
  // The code editors fill what is left under the toolbars, so their last line stays in the window.
  const statusBarRef = useRef<HTMLDivElement>(null);
  const { ref: contentAreaRef, height: contentAreaHeight } =
    useFillToWindowBottom<HTMLDivElement>(statusBarRef);
  // Whether the artifact has a pending staged version on the server. `isStaged`
  // only tracks the ROUTE. `read()` without a version never returns the `staging`
  // field, so this is probed separately with `read({ version: 'stage' })`.
  const [hasStagedVersion, setHasStagedVersion] = useState(false);
  // The one dialog Publish opens. While it is set, nothing has been written and the user is looking at
  // what will change, together with the question of a new version where there is one.
  const publishButtonRef = useRef<HTMLButtonElement>(null);
  /** Checking from the press of Publish until its question is there, publishing from the answer to the end. */
  const [publishStep, setPublishStep] = useState<'checking' | 'publishing' | null>(null);
  const [wantsVersionField, setWantsVersionField] = useState(false);
  const [publishConfirm, setPublishConfirm] = useState<PublishConfirmState | null>(null);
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
  // There the panel starts below the bar with the button that closes it. Where that is depends on
  // what stands above, for example the notice that the servers cannot be reached.
  const topBarRef = useRef<HTMLDivElement>(null);
  const [listTop, setListTop] = useState(0);
  useEffect(() => {
    if (!isSidebarOpen) return;
    const measure = () => setListTop(Math.max(0, topBarRef.current?.getBoundingClientRect().bottom ?? 0));
    measure();
    const above = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    above?.observe(document.body);
    window.addEventListener('scroll', measure, { passive: true });
    window.addEventListener('resize', measure);
    return () => {
      above?.disconnect();
      window.removeEventListener('scroll', measure);
      window.removeEventListener('resize', measure);
    };
  }, [isSidebarOpen]);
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
  // Worked out here and not kept in a state of its own, which would follow a moment later.
  const publishedVersions = artifactInfo?.versions ?? [];
  const lastVersion: string | null = publishedVersions.length > 0 ? publishedVersions[publishedVersions.length - 1].version : null;
  /** The page has the record of this model, so it can tell whether the model is published. */
  const knowsPublished = !!artifactInfo && artifactInfo.id.split('/').pop() === artifactId?.split('/').pop();
  // As long as the page does not know the model it counts as published. The other way round, whatever was
  // done in the first moment went straight to the server.
  const mayBePublished = lastVersion !== null || !knowsPublished;
  /** What the server would test: a draft it holds, or else the published model. It never has the held edits. */
  const testsDraft = isStaged && (hasStagedVersion || !mayBePublished);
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
  // Taken when edit mode opens, by the button or by its address, which is also what a reload does.
  const [editBaseline, setEditBaseline] = useState<EditBaseline | null>(null);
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

  // The page opens ready to edit. An address without a version leads there, and leaves no entry of its own
  // behind, or the back button would come here again and again.
  useEffect(() => {
    if (artifactId && !version) {
      const query = addressNow().params.toString();
      navigate(`/edit/${encodeURIComponent(artifactId)}/stage${query && `?${query}`}`, { replace: true });
    }
  }, [artifactId, version, navigate]);

  useEffect(() => {
    setEditVersion(version);
    setIsStaged(version === 'stage' || !version);
    if (version !== 'stage') setEditBaseline(null);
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
        const url = `${resolveTestReportUrl(artifactId, testsDraft)}&t=${Date.now()}`;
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
  }, [artifactId, artifactType, testsDraft, artifactInfo?.id]);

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

  // Auto-dismiss uploadStatus after 3s once it's a success or a
  // fire-and-forget info without progress. An error stays until something else
  // happens: whoever looked away would take a failed save for a good one. In-flight progress
  // updates (info + numeric progress) stay put so the LinearProgress keeps
  // rendering until the operation completes.
  useEffect(() => {
    if (!uploadStatus?.message) return;
    if (uploadStatus.busy || uploadStatus.severity === 'error') return;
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
    // With something of theirs on it the page stays, and says that a login brings them back to work.
    if (!isLoggedIn && !currentlyConnecting && !hasOwnWork) {
      navigate('/');
    }
  }, [isLoggedIn, navigate, hasOwnWork]);

  useEffect(() => {
    if (artifactId && version && artifactManager && isLoggedIn) {
      loadArtifactFiles(version);
    }
  }, [artifactId, artifactManager, isLoggedIn, version]);

  // Hypha reports the staging intent via a marker entry in `artifactInfo.staging`
  // (see hypha artifact.py `convert_legacy_staging` / `edit`): 'edit_version'
  // overwrites the latest committed version in place, 'new_version' appends a
  // fresh version, 'new_artifact' is a never-committed draft.
  const stagingIntent = useMemo<string | null>(() => {
    const marker = (artifactInfo?.staging || []).find((s: any) => s && s._intent);
    return (marker?._intent as string) ?? null;
  }, [artifactInfo?.staging]);

  // HELD MODE: a published model is open for editing, so every file edit stays
  // in the browser until Save. Nothing may write to Hypha while this is true.
  //
  // Defined once, at component scope, because the two ways to save a single
  // file had drifted apart: the per-file button was already gated on this
  // condition while the Ctrl/Cmd+S shortcut was not, so the keyboard route
  // still wrote to Hypha before Save and silently made "private until Save"
  // false. Both now read this.
  const editsAreHeld = isStaged && mayBePublished;
  const publishedAddress = `/edit/${encodeURIComponent(artifactId ?? '')}/${encodeURIComponent(lastVersion ?? '')}`;
  /** Nothing can be changed here: this is one of the published versions, or somebody else's model. */
  const isLocked = !isStaged || (knowsPublished && lastVersion !== null && !canStageArtifact);
  const notTested = !hasUnsavedEdits ? undefined : testsDraft
    ? 'It tests the draft as it is saved, not what you have changed since.'
    : `It tests version ${lastVersion} as published, not your unpublished changes.`;
  const whyLocked = knowsPublished && !canStageArtifact
    ? 'You do not have permission to change this model. Ask one of its maintainers.'
    : `This is version ${version} as it was published, so it cannot be changed here.`;
  /** A new version was opened on the server, by a program for example, and is not published yet. */
  const preparesNewVersion = editsAreHeld && stagingIntent === 'new_version';
  const versionShown = !isStaged ? version : lastVersion === null || hasStagedVersion ? 'draft' : lastVersion;

  // With every edit of the yaml taken back there is nothing to check any more.
  const holdsDescriptor = unsavedChanges[rdfFileName] !== undefined;
  useEffect(() => {
    if (!editsAreHeld || holdsDescriptor) return;
    setHasContentChanged(false);
    setIsContentValid(true);
  }, [editsAreHeld, holdsDescriptor]);

  // Edits made in edit mode are held in the browser and are not in Hypha until
  // Save, so closing the tab or hitting Back loses them with nothing to recover
  // from. Warn before that happens.
  //
  // The browser decides the wording and ignores ours, so there is nothing to
  // style here: the only contract is that preventDefault() runs and returnValue
  // is set, which is what makes Chrome and Safari show the dialog at all. The
  // guard is gated on there being something to lose, because a confirm dialog on
  // every navigation away from a page the user only read is worse than none.
  // Where to go once the user confirms leaving. Null means no prompt is open.
  // beforeunload below covers closing the tab, and it does NOT fire for
  // navigate() under a HashRouter, which is how the Back button leaves this
  // page. useBlocker cannot cover it either: it needs a data router and the app
  // mounts a plain HashRouter. So in-app exits are guarded explicitly here.
  const [pendingLeaveTo, setPendingLeaveTo] = useState<string | null>(null);

  // The question is answered by a publish that has ended, and the one before a publish takes its place.
  useEffect(() => {
    if (!hasOwnWork || publishConfirm !== null) setPendingLeaveTo(null);
  }, [hasOwnWork, publishConfirm]);

  /** Navigate, unless changes or something written would be lost without the user saying so. */
  const leaveEditPage = (to: string) => {
    if (hasOwnWork) {
      setPendingLeaveTo(to);
      return;
    }
    navigate(to);
  };
  // The links of the site's header leave this page as well, and so does Logout there. They are outside of
  // this component.
  //
  // `useBlocker` is the framework answer and is unavailable here: it needs a data router, and
  // the app mounts a plain HashRouter. So this intercepts the CLICK instead, in the capture
  // phase so it runs before the router's own handler, and routes the decision through the same
  // dialog the Back button uses rather than a second, different-looking prompt.
  //
  // It catches clicks on links. A navigate() from another component would still get past it.
  useEffect(() => {
    if (!hasOwnWork) return;
    const intercept = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0) return;
      if ((event.target as Element | null)?.closest?.('[data-ends-login]')) {
        event.preventDefault();
        event.stopPropagation();
        setPendingLeaveTo(TO_LOGOUT);
        return;
      }
      // Let a modified click on a link through: the user is opening a new tab, so this page stays put and
      // the edits are not at risk.
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchorEl = (event.target as Element | null)?.closest?.('a[href]');
      if (!anchorEl) return;
      const href = anchorEl.getAttribute('href') || '';
      if (!href.startsWith('#/')) return;              // not an in-app route
      const to = href.slice(1);                        // "#/models" -> "/models"
      const here = `${window.location.hash.slice(1) || '/'}`;
      if (to === here) return;                         // going nowhere
      event.preventDefault();
      event.stopPropagation();
      setPendingLeaveTo(to);
    };
    document.addEventListener('click', intercept, true);
    return () => document.removeEventListener('click', intercept, true);
  }, [hasOwnWork]);

  useEffect(() => {
    if (!hasOwnWork) return;
    const warn = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';            // required by Chrome for the dialog to appear
      return '';                     // required by Safari and older Firefox
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasOwnWork]);

  // The browser's own Back button. `beforeunload` never fires for it under a HashRouter, because
  // moving between two hashes does not unload the document, and the click guard above
  // cannot see it because there is no click.
  //
  // Reacting to popstate after the fact does not work, and it is worth saying why so nobody
  // tries it again: the router registers its own history listener when it mounts, which is
  // before this component exists, so by the time our handler runs the router has already set
  // the new location and this component is on its way out. Pushing the old hash back then only
  // changes the address bar, after the dialog's owner has unmounted.
  //
  // So the entry is TRAPPED in advance instead. While edits are held, a duplicate of the
  // current entry sits on top of the stack. A Back press pops that duplicate, which leaves the
  // URL exactly as it was, so the router sees no route change and this component stays mounted;
  // the handler then puts the duplicate back and opens the same dialog every other exit uses.
  //
  // The duplicate stays when nothing is held any more, and there may be several of them. One Back press then goes
  // on by itself until the address is another one, so it leaves the page as always.
  const trapped = useRef<string | null>(null);
  // Whether the duplicate is the entry the page is on. After a link on this page, such as Back to Edit, it is
  // not, and a Back press that comes to it is an ordinary one.
  const isOnTrap = useRef(false);
  const goesBackFrom = useRef<string | null>(null);
  const hasOwnWorkRef = useRef(hasOwnWork);
  hasOwnWorkRef.current = hasOwnWork;
  const setTrap = useCallback(() => {
    window.history.pushState({ asksBeforeLeaving: true }, '', window.location.href);
    trapped.current = window.location.href;
    isOnTrap.current = true;
    goesBackFrom.current = null;
  }, []);
  const location = useLocation();
  const navigationType = useNavigationType();
  useEffect(() => {
    if (navigationType === 'PUSH') isOnTrap.current = false;
  }, [location, navigationType]);
  useEffect(() => {
    if (hasOwnWork && !(trapped.current !== null && window.history.state?.asksBeforeLeaving)) setTrap();
  }, [hasOwnWork, setTrap]);
  useEffect(() => {
    const onPop = () => {
      const wasOnTrap = isOnTrap.current;
      isOnTrap.current = !!window.history.state?.asksBeforeLeaving;
      if (goesBackFrom.current !== null) {
        if (window.location.href === goesBackFrom.current) window.history.back();
        else goesBackFrom.current = null;
        return;
      }
      if (trapped.current === null) return;
      if (window.location.href !== trapped.current) {
        // Another address of this same page, such as another tab, comes here as well and is no Back press.
        // Nothing is lost by it. The trap is set for the new address then.
        const { hash } = window.location;
        const thisPage = `#/edit/${encodeURIComponent(artifactId ?? '')}`;
        const isThisPage = hash.startsWith(thisPage) && /^($|[/?])/.test(hash.slice(thisPage.length));
        trapped.current = null;
        if (isThisPage && hasOwnWorkRef.current) setTrap();
        return;
      }
      if (!wasOnTrap) {
        // Still the same page. With work on it the trap has to be on top again.
        if (hasOwnWorkRef.current && !isOnTrap.current) setTrap();
        return;
      }
      // The duplicate has just been consumed.
      trapped.current = null;
      if (!hasOwnWorkRef.current) {
        goesBackFrom.current = window.location.href;
        window.history.back();
        return;
      }
      // Set again before asking, so a second Back press while the dialog is open cannot get past it either.
      setTrap();
      // One question at a time. This one is about more.
      setAsksBeforePublish(false);
      setPublishConfirm(null);
      setPendingLeaveTo(getBackPath());
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [artifactId]);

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
      const fresh = await liveManager.read({
        artifact_id: artifactId,
        version: 'stage',
        silent: true,
        _rkwargs: true
      });
      return (fresh?.manifest as Record<string, any>) || fallback;
    } catch (error) {
      console.error('Failed to read latest manifest from server; falling back to local snapshot', error);
      return fallback;
    }
  };

  // Whatever this page reads for itself is `silent`. The server counts every address that it gives for a file of
  // weights as a download, and a file that is carried over is read in many pieces. It counts a view for each
  // look at the record.

  /** A file of a published version, to be copied into a new one without holding it in the browser. */
  const publishedFile = async (path: string, version?: string) => {
    const size = await keepTrying(() => sizeOfArtifactFile(liveManager, artifactId || '', path, version));
    if (size === null) throw new Error(`The server does not say how large ${path} is, so it was not copied.`);
    const address = (): Promise<string> => keepTrying(() => liveManager.get_file({
      artifact_id: artifactId, file_path: path, ...(version ? { version } : {}),
      silent: true,
      // From the storage itself. The server would load every piece into its own memory.
      ...(isLargeFile(size) ? { use_proxy: false } : {}), _rkwargs: true,
    }));
    return remoteFile(size, address);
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
      artifactManager: useHyphaStore.getState().artifactManager,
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

  /**
   * The part of the staged version that is not in the files: who may edit the model, and which
   * downloads are counted.
   *
   * Authors and maintainers get their rights through config.permissions, before the commit, so that
   * they land in the committed config. Permission checks never read the staged one. A failure is
   * logged and does not block the publish.
   */
  const syncConfig = async (downloadWeights?: Record<string, number>): Promise<void> => {
    try {
      const current = await keepTrying<any>(() => liveManager.read({ artifact_id: artifactId, stage: true, silent: true, _rkwargs: true }));
      if (!current.staging) return;
      const config = (current.config as Record<string, any>) || {};
      const contributors = buildContributorPermissions(
        current.manifest,
        config.permissions as Record<string, string> | undefined,
        config.contributor_permission_keys as string[] | undefined,
      );
      await keepTrying(() => liveManager.edit({
        artifact_id: artifactId,
        config: {
          ...config,
          permissions: contributors.permissions,
          contributor_permission_keys: contributors.contributorKeys,
          ...(downloadWeights ? { download_weights: downloadWeights } : {}),
        },
        stage: true,
        _rkwargs: true
      }));
    } catch (error) {
      logFailure(error, { operation: 'edit', step: 'sync-contributor-permissions', artifactId });
    }
  };

  const commitIfStaged = async (comment: string, versionOverride?: string): Promise<void> => {
    if (!artifactManager || !artifactId) return;

    await syncConfig();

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
    // `versionOverride` exists because Publish Changes bumps the descriptor's version inside the
    // draft moments before committing, and `artifactInfo` is a snapshot taken before that write.
    // Reading the version off the snapshot would name the Hypha version after the OLD number,
    // which is exactly the drift this naming was introduced to stop.
    const rdfVersion = String(
      versionOverride ?? (artifactInfo?.manifest as any)?.version ?? '',
    ).trim();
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


  // WHY THE PAGE NEVER OPENS A DRAFT ON THE SERVER BY ITSELF. A draft for every page that is opened would
  // stay behind when the tab is closed. And it is the wrong shape for what people change: a new version in
  // Hypha starts EMPTY, so publishing one with a single changed file drops all others. Everything is held in
  // the browser instead, and Publish opens what it needs. The reads with version 'stage' fall through to the
  // published version when the server holds no draft.
  //
  // The names differ from what people read: the API says stage, commit and discard, and so does this file.

  /**
   * Publish, the one control of edit mode. This decides and asks, and writes nothing: it checks that
   * nobody else has changed the model, works out from the yaml whether this is a new version, lists
   * what will change and opens the dialog. `confirmPublish` does the writing.
   *
   * The decision is utils/publishDecision, the list utils/publishSummary, the order and the recovery
   * utils/savePlan and utils/runSavePlan, and the calls utils/hyphaSaveOps.
   */
  const handlePublishPressed = async (leaveTo?: string | null): Promise<boolean> => {
    // Counted as a save: what is typed while this looks at the model would not be in the question.
    setSavesRunning((n) => n + 1);
    setPublishStep('checking');
    setUploadStatus(null);
    // The button says that it is busy. What it is busy with is worth a line only when it takes long.
    let step = 'Checking the model...';
    let isLong = false;
    const report = () => { if (isLong) setUploadStatus({ message: step, severity: 'info', busy: true }); };
    const timer = setTimeout(() => { isLong = true; report(); }, 3000);
    try {
      return await askToPublish(leaveTo, (now) => { step = now; report(); });
    } catch (error) {
      logFailure(error, { operation: 'edit', step: 'prepare-publish', artifactId });
      setUploadStatus({ message: 'Failed to publish changes', severity: 'error' });
      showError('Failed to publish changes', error, artifactId);
      return false;
    } finally {
      clearTimeout(timer);
      setPublishStep(null);
      setSavesRunning((n) => n - 1);
    }
  };

  /** The text of a published file, or of the version that is being prepared. */
  const loadPublishedText = async (path: string): Promise<string> => {
    const shown = files.find((file) => file.path === path)?.content;
    if (typeof shown === 'string') return shown;
    // Once, and not for long: the others wait for it, and the review does without it.
    return answerWithin(20000, async (signal) => {
      const url = await liveManager.get_file({
        artifact_id: artifactId, file_path: path, version: preparesNewVersion ? 'stage' : lastVersion ?? undefined, silent: true, _rkwargs: true,
      }) as string;
      return requireFile(await fetch(url, { cache: 'no-store', signal })).text();
    });
  };

  /**
   * What the server has of this model now, and whether that is still what this page works on.
   *
   * Asked when Publish is pressed, and once more when the question is answered. It can stay open for
   * minutes. Without the version that was being prepared, the same calls would go to the PUBLISHED one.
   */
  const lookAtServer = async (): Promise<{ versions: any[]; hasUnpublished: boolean; changed: string | null }> => {
    const versions: any[] = (await liveManager.read({ artifact_id: artifactId, silent: true, _rkwargs: true }) as any)?.versions ?? [];
    // Not from the page: it was loaded a while ago, and a failed publish may have thrown away what was there.
    const staging = (await liveManager.read({ artifact_id: artifactId, version: 'stage', silent: true, _rkwargs: true }) as any)?.staging;
    const look = { versions, hasUnpublished: Boolean(staging), changed: null };
    if (preparesNewVersion !== Boolean(staging?.some?.((entry: any) => entry?._intent === 'new_version'))) {
      return { ...look, changed: CHANGED_ELSEWHERE };
    }
    // Where the server gives no times this cannot tell, and does not block: refusing every publish would
    // be worse than the race it guards against.
    const mtimeNow = maxModelFileMtime(await liveManager.list_files({
      artifact_id: artifactId, ...(lastVersion ? { version: lastVersion } : {}), _rkwargs: true,
    }) as any);
    const versionNow = versions.length > 0 ? versions[versions.length - 1].version : null;
    const base = editBaseline?.artifactId === artifactId ? editBaseline : null;
    const block = saveBlockedBecause(heldEdits, base?.mtime, mtimeNow);
    return block?.reason === 'changed-elsewhere' || (base && String(versionNow) !== String(base.version))
      ? {
        ...look,
        changed: 'This model changed since you started editing, so publishing now could overwrite '
          + 'somebody else\'s work. Reload the page to see the current version.',
      }
      : look;
  };

  /** Why the answer to the question does not count any more, or null when it does. */
  const changedWhileAsking = async (confirm: PublishConfirmState): Promise<string | null> => {
    try {
      const now = await lookAtServer();
      if (now.changed) return now.changed;
      if (now.hasUnpublished !== confirm.hadUnpublished) return CHANGED_ELSEWHERE;
      // Every file, also in folders. In a version that is being prepared somebody else may work on others.
      const states = await listFileStates(liveManager as any, artifactId!, confirm.preparesNew ? 'stage' : lastVersion ?? undefined);
      const removed = Object.values(confirm.session.changes).filter((change) => change.kind === 'delete').map((change) => change.path);
      const changed = changedFiles(confirm.states, states, removed).filter((path) => !isInternalArtifactFile(path));
      if (changed.length === 0) return null;
      const names = changed.length > 3 ? `${changed.slice(0, 3).join(', ')} and ${changed.length - 3} more files` : changed.join(', ');
      return `${names} ${changed.length === 1 ? 'was' : 'were'} changed elsewhere, so nothing was published. Reload the page to see what is there now.`;
    } catch (error) {
      logFailure(error, { operation: 'edit', step: 'prepare-publish', artifactId });
      return 'The published model could not be read, so nothing was published. Please try again.';
    }
  };

  const askToPublish = async (leaveTo: string | null | undefined, report: (step: string) => void): Promise<boolean> => {
    if (!artifactManager || !artifactId) return false;

    const say = (message: string, severity: 'info' | 'error') => {
      setUploadStatus({ message, severity });
      return false;
    };
    // Nothing held is not always nothing to publish. A model found already staged, by an API user or by
    // the flow this page used to have, has unpublished changes that this browser did not make. This page
    // is the only place to deal with them, so that case goes to the dialog, which says so.
    const isHeld = hasChanges(heldEdits);
    if (!isHeld && !hasStagedVersion) return say('There is nothing to publish.', 'info');

    // What the server has now, and the published yaml. That comes last: in a version somebody else has
    // published in the meantime it may not be there.
    let versionsNow: any[];
    let states: FileStates;
    let publishedPaths: string[];
    let hadUnpublished: boolean;
    let currentText: string | null;
    let publishedText: string | null;
    try {
      const now = await lookAtServer();
      versionsNow = now.versions;
      hadUnpublished = now.hasUnpublished;
      setHasStagedVersion(hadUnpublished);
      if (now.changed) return say(now.changed, 'error');
      // A version that is already being prepared on the server has files of its own.
      states = await listFileStates(liveManager as any, artifactId, preparesNewVersion ? 'stage' : lastVersion ?? undefined);
      publishedPaths = Object.keys(states);
      const rdfFile = files.find((f) => f.path === rdfFileName);
      const loaded = typeof rdfFile?.content === 'string' ? rdfFile.content : rdfFile ? await fetchFileContent(rdfFile) : null;
      if (rdfFile && typeof loaded !== 'string') throw new Error(`${rdfFileName} could not be loaded`);
      currentText = typeof loaded === 'string' ? loaded : null;
      publishedText = currentText;
      if (preparesNewVersion && rdfFile) {
        const yamlAt = (place: { version?: string }) => keepTrying(async () => {
          const url = await liveManager.get_file({ artifact_id: artifactId, file_path: rdfFileName, ...place, silent: true, _rkwargs: true }) as string;
          return requireFile(await fetch(url, { cache: 'no-store' })).text();
        });
        publishedText = await yamlAt(lastVersion ? { version: lastVersion } : {});
        // The yaml names the version. One that was put there since this page read it is not the one on
        // screen, unless a publish of this page put it there and then failed.
        const prepared = await yamlAt({ version: 'stage' });
        if (prepared !== currentText && prepared !== sentDescriptorRef.current) return say(CHANGED_ELSEWHERE, 'error');
      }
    } catch (error) {
      logFailure(error, { operation: 'edit', step: 'prepare-publish', artifactId });
      return say('The published model could not be read, so nothing was published. Please try again.', 'error');
    }

    // The yaml is checked before anything is asked. A bad file costs the user a message, not a
    // half-saved model.
    const heldDescriptor = unsavedChanges[rdfFileName];
    if (heldDescriptor !== undefined && !descriptorIsValid(heldDescriptor)) {
      return say(`${rdfFileName} is not valid, so nothing was published. Fix the errors and publish again.`, 'error');
    }
    const publishedModel = readYaml(publishedText);
    const draftModel = readYaml(heldDescriptor ?? currentText);

    // IN PLACE OR A NEW VERSION. The version the user typed is the one that decides, against the one in
    // the published yaml. Compared as text: it is a number in some models, and 1 and '1' are one version.
    const versionOf = (model: any) => String(model?.version ?? '').trim();
    const publishedVersion = versionOf(publishedModel) || versionOf(artifactInfo?.manifest) || null;
    const draftVersion = versionOf(draftModel) || publishedVersion;
    const newVersion = draftVersion !== publishedVersion ? draftVersion : null;
    if (preparesNewVersion && !newVersion) {
      return say(`You are preparing a new version. Raise the version in ${rdfFileName} above ${publishedVersion ?? 'the published one'}, then publish it.`, 'error');
    }

    const opened = withFoldersOpened(heldEdits, publishedPaths);
    // What is gone already does not have to be deleted.
    const session = {
      ...opened,
      changes: Object.fromEntries(Object.entries(opened.changes)
        .filter(([path, change]) => change.kind !== 'delete' || publishedPaths.includes(path))),
    };
    const decision = publishDecision({
      publishedVersion,
      draftVersion,
      weightChanged: weightsChange({
        published: publishedModel,
        draft: draftModel,
        paths: Object.keys(session.changes).filter((path) => path !== rdfFileName),
        counted: Object.entries(artifactInfo?.config?.download_weights ?? {})
          .filter(([path, weight]) => path !== ZIP_DOWNLOAD_KEY && Number(weight) > 0).map(([path]) => path),
      }),
      existingVersions: versionsNow.map((v: any) => v?.version),
    });
    const summary = publishSummary({
      session,
      published: publishedPaths.map((path) => ({ path })),
      target: newVersion ? 'new-version' : 'in-place',
      versionName: draftVersion,
    });
    if (summary === null && !hadUnpublished) return say('There is nothing to publish.', 'info');

    if (newVersion && versionsNow.some((v: any) => String(v?.version) === newVersion)) {
      return say(`This model already has a version ${newVersion}. Choose another version in ${rdfFileName}.`, 'error');
    }
    // The yaml as it will be sent, with the checksums of the files that change.
    const descriptorNow = heldDescriptor ?? currentText;
    let descriptorAfter = descriptorNow;
    if (descriptorNow !== null && summary !== null) {
      const checksums: Record<string, string | null> = {};
      for (const change of Object.values(session.changes)) {
        if (change.path === rdfFileName) continue;
        if (change.kind === 'delete') checksums[change.path] = null;
        if (change.kind === 'edit') checksums[change.path] = await calculateSHA256(change.content);
        if (change.kind === 'add' || change.kind === 'replace') {
          const file = change.file as unknown as Blob;
          checksums[change.path] = file.size > CHECKSUM_AT_ONCE_BYTES ? CHECKSUM_LATER : await calculateFileSHA256(file);
        }
      }
      descriptorAfter = (await publishRecord({
        descriptor: descriptorNow, descriptorPath: rdfFileName, files: checksums, record: {}, sha256: calculateSHA256,
      })).descriptor;
    }
    const changedNow = summary === null ? [] : reviewFiles({
      session, states, descriptorPath: rdfFileName, descriptorBefore: currentText, descriptorAfter, isTextFile,
      // With a draft from elsewhere nobody here can say which files stay the same. The dialog says so instead.
      withUnchanged: newVersion !== null && !hadUnpublished,
    });
    const compared = await compareFiles(changedNow, loadPublishedText, (file, of) => report(`Comparing files, ${file} of ${of}`));
    setUploadStatus(null);
    setPublishConfirm({
      decision, summary, files: changedNow, compared, newVersion, session, publishedPaths, states, held: heldEdits, hadUnpublished,
      preparesNew: preparesNewVersion, leaveTo: leaveTo ?? null,
    });
    return true;
  };

  const readYaml = (text: string | null): any => {
    try {
      return text === null ? null : yaml.load(text);
    } catch {
      return null;
    }
  };

  /** Checks the yaml, and shows what is wrong with it. */
  const descriptorIsValid = (text: string): boolean => {
    if (!user?.email) {
      setValidationErrors(['You must be logged in to publish changes.']);
      return false;
    }
    const check = validateRdfContent(text, artifactInfo?.id || '', artifactInfo?.manifest?.id_emoji || null, user.email);
    if (!check.success) setValidationErrors(check.errors);
    return check.success;
  };

  /**
   * Carry out the publish the user has just confirmed. The ONLY path from this page that writes.
   *
   * Split from the question deliberately: everything that decides is above, everything that writes
   * is here, and the dialog is the line between them. That is what makes "nothing is uploaded
   * before you confirm" a property of the code's shape rather than of its ordering.
   */
  const confirmPublish = async (confirm: PublishConfirmState): Promise<boolean> => {
    // Counted as a save, so that nothing else can be started while it runs.
    setSavesRunning((n) => n + 1);
    setPublishStep('publishing');
    const releaseSession = beginSending();
    try {
      return await publishConfirmed(confirm);
    } catch (error) {
      logFailure(error, { operation: 'edit', step: 'publish-confirmed', artifactId });
      showError('Failed to publish changes', error, artifactId);
      return false;
    } finally {
      // Whatever way it ended, it has ended. While the page says that it is busy nothing can be pressed.
      setUploadStatus((now) => (now?.busy ? { message: 'Failed to publish changes', severity: 'error' } : now));
      releaseSession();
      setPublishStep(null);
      setSavesRunning((n) => n - 1);
    }
  };

  const publishConfirmed = async (confirm: PublishConfirmState): Promise<boolean> => {
    if (!artifactManager || !artifactId || confirm.decision.isBlocked) return false;
    setPublishConfirm(null);
    if (heldEditsRef.current !== confirm.held) {
      setUploadStatus({ message: 'Something was changed since you pressed Publish, so nothing was published. Please press it again.', severity: 'error' });
      return false;
    }
    setUploadStatus({ message: 'Checking the model...', severity: 'info', busy: true });
    const changed = await changedWhileAsking(confirm);
    if (changed) {
      setUploadStatus({ message: changed, severity: 'error' });
      return false;
    }

    const newVersion = confirm.decision.action === 'new-version' ? confirm.newVersion : null;

    // NOTHING HELD, BUT THE PUBLISHED VERSION IS STAGED: publishing is the commit of what is already there,
    // with the record as it was staged. A new version that was prepared goes the way of every other publish
    // instead: its name and its record come from its yaml, as the dialog says.
    if (confirm.summary === null && !confirm.preparesNew) {
      try {
        setUploadStatus({ message: 'Publishing changes...', severity: 'info', busy: true });
        await commitIfStaged('Updated model');
        setHeldEdits(discardAll());
        await loadArtifactFiles();
        navigate(confirm.leaveTo ?? `/edit/${encodeURIComponent(artifactId)}`, { replace: !confirm.leaveTo });
        setUploadStatus({ message: 'Changes published.', severity: 'success' });
        return true;
      } catch (error) {
        logFailure(error, { operation: 'edit', step: 'publish-found-staged', artifactId });
        showError('Failed to publish changes', error, artifactId);
        return false;
      }
    }

    try {
      return await publishHeldEdits(confirm, newVersion);
    } catch (error) {
      logFailure(error, { operation: 'edit', step: 'publish-held-edits', artifactId });
      showError('Failed to publish changes', error, artifactId);
      return false;
    }
  };

  /**
   * Stage, upload every held change with the descriptor LAST, then commit.
   *
   * Everything that can be decided is decided elsewhere and tested there. This gathers the
   * inputs, supplies the Hypha calls, and reports what came back.
   */
  const publishHeldEdits = async (confirm: PublishConfirmState, newVersion: string | null): Promise<boolean> => {
    if (!artifactManager || !artifactId) return false;
    const { publishedPaths } = confirm;

    const heldDescriptor = unsavedChanges[rdfFileName];

    // Every file that changes, by its checksum. A file of any size is read in pieces for this.
    const report = (message: string) => setUploadStatus({ message, severity: 'info', busy: true });
    const checksums: Record<string, string | null> = {};
    for (const change of Object.values(confirm.session.changes)) {
      if (change.path === rdfFileName) continue;
      if (change.kind === 'delete') checksums[change.path] = null;
      if (change.kind === 'edit') checksums[change.path] = await calculateSHA256(change.content);
      if (change.kind === 'add' || change.kind === 'replace') {
        report(`Calculating checksum for ${change.path}...`);
        checksums[change.path] = await calculateFileSHA256(change.file as unknown as Blob);
      }
    }
    const rdfFile = files.find((f) => f.path === rdfFileName);
    const descriptorNow = heldDescriptor
      ?? (typeof rdfFile?.content === 'string' ? rdfFile.content : rdfFile ? await fetchFileContent(rdfFile) : null);
    let record: Record<string, any> | undefined;
    let session = confirm.session;
    if (typeof descriptorNow === 'string') {
      const settled = await publishRecord({
        descriptor: descriptorNow,
        descriptorPath: rdfFileName,
        files: checksums,
        // Not readLatestManifest: that answers a lost connection with the page's older copy, and that would
        // then be published over what the server holds.
        record: (await keepTrying<any>(() => liveManager.read({ artifact_id: artifactId, version: 'stage', silent: true, _rkwargs: true })))?.manifest ?? {},
        sha256: calculateSHA256,
      });
      record = settled.record;
      if (settled.descriptor !== descriptorNow) {
        session = applyChange(session, { kind: 'edit', path: rdfFileName, content: settled.descriptor });
      }
      sentDescriptorRef.current = settled.descriptor;
    }

    const plan = savePlan({
      session,
      descriptorPath: rdfFileName,
      publishedPaths,
      // One that is already prepared has every file. Copying them again would undo what was changed in it.
      newVersion: newVersion !== null && !confirm.preparesNew,
    });

    // THE PUBLISHED BYTES OF THE TEXT FILES ABOUT TO CHANGE, captured before anything is staged,
    // so a failed save can be checked against them. Text only, and that is a real limit rather
    // than an oversight: the check compares bytes, and a weight cannot be compared that way
    // without reading it. A binary file is therefore reported as unconfirmed on failure, which
    // is the safe direction.
    const publishedBefore: Record<string, string | null> = {};
    for (const step of plan) {
      if (step.op !== 'upload' && step.op !== 'remove') continue;
      const path = step.path;
      if (!publishedPaths.includes(path)) {
        // Not on the model, and after a failure it must not be there either.
        publishedBefore[path] = null;
        continue;
      }
      if (!isTextFile(path)) continue;
      try {
        const url = await liveManager.get_file({
          artifact_id: artifactId, file_path: path, version: lastVersion ?? undefined, silent: true, _rkwargs: true,
        });
        const response = await fetch(url);
        if (response.ok) publishedBefore[path] = await response.text();
      } catch {
        // Leaving it out means the path is reported as unconfirmed if the save fails, which is
        // the honest answer: not having read it is not the same as knowing it is unchanged.
      }
    }

    // In a new version exactly its own weights are counted, and the download of the whole model. What
    // the last version counted may not be there any more.
    let countedDownloads: Record<string, number> | undefined;
    if (newVersion && record?.type === 'model') {
      const paths = resultingPaths(publishedPaths.map((path) => ({ path })), session);
      const weights = extractWeightFilePaths(record)
        .map((path) => (paths.includes(path) ? path : path.slice(path.lastIndexOf('/') + 1)))
        .filter((path) => paths.includes(path));
      countedDownloads = Object.fromEntries([...weights, ...(weights.length > 0 ? [ZIP_DOWNLOAD_KEY] : [])].map((path) => [path, 1]));
    }

    const sent: ExpectedFile[] = [];
    const sendFile = async (path: string, body: Blob, send?: ReturnType<typeof remoteFile>['send']) => {
      const log = createUploadLog(path);
      let shown = 0;
      const pause = (waitMs: number) => report(waitingMessage(path, shown, waitMs, navigator.onLine));
      try {
        await uploadFile({
          artifactManager: liveManager,
          putConfig: { artifact_id: artifactId, file_path: path, _rkwargs: true },
          body,
          ...(send ? { send } : {}),
          log,
          onProgress: wholePercent((percent) => {
            shown = percent;
            setUploadStatus({ message: `${send ? 'Copying' : 'Uploading'} ${path}... ${percent}%`, severity: 'info', progress: percent });
          }),
          onFailure: (failure) => {
            if (failure.willRetry) pause(failure.delayMs);
          },
          onWait: pause,
        });
        log.succeeded(`${body.size} bytes sent`);
        sent.push({ path, size: body.size });
      } catch (error) {
        log.failed(error);
        throw error;
      }
    };

    const ops = makeHyphaSaveOps({
      artifactManager: {
        ...liveManager,
        commit: (config: Record<string, unknown>) => endStaging('commit', config),
        discard: (config: Record<string, unknown>) => endStaging('discard', config),
      } as any,
      artifactId,
      record,
      versionNameForNew: () => newVersion,
      versionNameForStaged: confirm.preparesNew ? newVersion : null,
      keepsStaged: confirm.preparesNew,
      ...(confirm.preparesNew ? {
        isStaged: async (path: string) => isInPreparedVersion((await keepTrying<any>(() =>
          liveManager.read({ artifact_id: artifactId, version: 'stage', silent: true, _rkwargs: true })))?.staging, path),
      } : {}),
      sendFile,
      // An upload that was cut off ends with a success as well. Better no publish than a short file.
      beforeCommit: async () => {
        const problems: string[] = [];
        for (const { path, size } of sent) {
          const held = await keepTrying(() => sizeOfArtifactFile(liveManager, artifactId, path, 'stage'));
          if (held !== size) problems.push(`${path} (${held ?? 'none'} of ${size} bytes)`);
        }
        if (problems.length > 0) throw new Error(`These files did not arrive whole: ${problems.join(', ')}`);
      },
      carryFile: async (path) => {
        const file = await publishedFile(path, lastVersion ?? undefined);
        await sendFile(path, file.body, file.send);
      },
      putBytes: async (presignedUrl, body) => {
        const response = await fetch(presignedUrl, {
          method: 'PUT',
          body: body as any,
          headers: { 'Content-Type': '' },
        });
        if (!response.ok) throw new Error(`upload failed with ${response.status}`);
      },
      afterStage: () => syncConfig(countedDownloads),
      readPublished: async (path) => {
        const paths = await listArtifactFiles(liveManager as any, artifactId, lastVersion ?? undefined);
        if (!paths.includes(path)) return null;
        // There, and it was not before. Its bytes do not matter then.
        if (publishedBefore[path] === null) return '';
        const url = await liveManager.get_file({
          artifact_id: artifactId, file_path: path, version: lastVersion ?? undefined, silent: true, _rkwargs: true,
        });
        const response = await fetch(url);
        return response.ok ? await response.text() : null;
      },
      openPublished: async (path) => {
        const url = await liveManager.get_file({
          artifact_id: artifactId, file_path: path, version: lastVersion ?? undefined, silent: true, _rkwargs: true,
        });
        const response = await fetch(url);
        return response.ok ? await response.blob() : null;
      },
      publishedBefore,
    });

    // The checksums of large files take minutes. This is the last moment before the first write.
    const changed = await changedWhileAsking(confirm);
    if (changed) {
      setUploadStatus({ message: changed, severity: 'error' });
      return false;
    }

    // READ BEFORE THE WRITE, because afterwards there is nothing to compare against. This is the
    // only field an in-place publish moves, so it is the only evidence the page can show the user
    // that the save was taken.
    setPublishedBefore({
      artifactId,
      lastModified: typeof artifactInfo?.last_modified === 'number' ? artifactInfo.last_modified : null,
      version: lastVersion,
      newVersion,
    });

    const outcome = await runSavePlan(plan, ops, (p) => {
      report(`${p.label} (${p.step} of ${p.total})`);
    });

    if (!outcome.ok) {
      // The wording distinguishes a rollback that was CHECKED from one that was not, which is
      // the difference between an inconvenience and something the user has to act on.
      const alsoLost = confirm.hadUnpublished && outcome.recovery?.discarded
        ? ' The unpublished changes this model already had were thrown away with it. Files that they had already replaced may stay replaced.' : '';
      if (outcome.recovery?.discarded) setHasStagedVersion(false);
      setUploadStatus({ message: `${describeFailure(outcome)}${alsoLost}`, severity: 'error' });
      // Forget the baseline. A failed publish may still have written some files and then rolled
      // back, so the record's timestamp can have moved without the user's changes being live. A
      // "your changes are published" line off the back of that would be exactly the wrong claim.
      setPublishedBefore(null);
      // Putting the files back gives them new times. That was this page, and not somebody else.
      const { recovery } = outcome;
      if (recovery?.discarded && recovery.unrestored.length === 0) {
        const listed = await liveManager.list_files({ artifact_id: artifactId, ...(lastVersion ? { version: lastVersion } : {}), _rkwargs: true }).catch(() => null);
        if (listed) setEditBaseline((base) => base && { ...base, mtime: maxModelFileMtime(listed as any) });
      }
      return false;
    }

    await mintAfterCommit('publish');

    // Nothing is held any more, and nothing is left staged: the commit above ended edit mode.
    setHeldEdits(discardAll());
    setUploadStatus({ message: 'Changes published.', severity: 'success' });

    // LEAVE EDIT MODE, and this is not cosmetic. A browser run found the fault it fixes: the
    // commit above ends staging, `editsAreHeld` is defined in terms of staging, and the page
    // stayed on the /stage route still showing the edit controls. So held mode was over while the
    // edit UI was still on screen, and the NEXT edit went straight through to the published model
    // with nothing holding it. A later Discard could not take it back, because there was no
    // staged state to discard.
    //
    // The design says a model is never left in edit mode by the website, and that is what makes
    // this correct rather than a workaround: once Save has committed there is nothing to be in
    // edit mode for, so the page returns to the published view.
    // ORDER MATTERS, and this was measured rather than reasoned about. Navigating first and
    // reloading after put the URL straight back: traced through a browser run, the hash went
    // /stage -> the published route -> /stage again, the last step during loadArtifactFiles.
    // That reload re-selects the open file, which rewrites the query string from a closure
    // captured BEFORE the navigation, so it restores the pathname that closure was built with.
    // Reloading first and navigating last leaves nothing afterwards to undo it.
    await latestRef.current.loadArtifactFiles();
    // WHERE TO, and the leave dialog is why this is a parameter. A publish started from "Publish"
    // in the leave dialog has to end up where the user was going, and a second navigation after
    // this one would remount the edit page on the way. One navigation, to one destination.
    navigate(confirm.leaveTo ?? `/edit/${encodeURIComponent(artifactId)}`, { replace: !confirm.leaveTo });
    return true;
  };



  /** Throws away what is held in the browser, and the draft on the server when the model came with one. */
  const handleDiscardChanges = async () => {
    if (!artifactManager || !artifactId) return;
    setShowDiscardConfirm(false);
    const endSending = beginSending();
    try {
      setUploadStatus({ message: 'Discarding changes...', severity: 'info' });
      // Drop the browser-held edits FIRST. Discarding the draft removes what was SAVED to it,
      // and cannot touch what is still only in this browser, so without this line the unsaved
      // edits survive a discard and the next save would write changes the user believed they had
      // thrown away. It also stops the beforeunload warning firing on the navigation below.
      setHeldEdits(discardAll());
      // NO HYPHA CALL IN THE ORDINARY CASE, which is the whole point: there is nothing staged to
      // discard, because entering edit mode no longer stages. This used to call `discard`
      // unconditionally, and it existed only to undo the stage that entering edit mode opened.
      //
      // It is still called for a model FOUND already staged. The website must not CREATE that
      // state, but it can still meet one left by an older session or another route, and for that
      // model Discard must really drop the staged version. `hasStagedVersion` is the page's own
      // state, read when the model loaded, so deciding this costs no extra call either.
      if (hasStagedVersion) {
        await artifactManager.discard({ artifact_id: artifactId, _rkwargs: true });
      }
      navigate(`/edit/${encodeURIComponent(artifactId)}`, { replace: true });
    } catch (error) {
      logFailure(error, { operation: 'edit', step: 'discard', artifactId });
      setUploadStatus({ message: 'Failed to discard changes', severity: 'error' });
      showError('Failed to discard changes', error, artifactId);
    } finally {
      endSending();
    }
  };

  const loadsRef = useRef({ begun: 0, done: 0, what: '' });
  const loadArtifactFiles = async (versionOverride?: string) => {
    if (!artifactManager || !artifactId || !server) return;
    // Use the override if provided, otherwise fall back to state
    const currentVersion = versionOverride || editVersion;
    const currentIsStaged = (versionOverride || version) === 'stage';
    // Another load may begin before this one is done, for another version. Then what this one
    // has read is not for this page any more. One of the same version counts until a later one
    // is done: that one may fail.
    const loads = loadsRef.current;
    loads.begun += 1;
    const thisLoad = loads.begun;
    const what = `${artifactId}/${currentVersion}`;
    loads.what = what;
    const isOvertaken = () => loads.what !== what || loads.done > thisLoad;
    try {
      setIsLoadingFiles(true);
      sayOfLoading('', { message: 'Loading files...', severity: 'info' });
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
        silent: true,
        _rkwargs: true
      });
      if (isOvertaken()) return;
      console.log("DEBUG:", {artifact, currentVersion})
      if(!currentVersion) {
        // get the last value of .versions
        setEditVersion(artifact.versions[artifact.versions.length - 1].version);
      }

      // Set artifact type from manifest
      setArtifactType(artifact.manifest?.type || null);

      // Per-artifact rights reflect the actual Hypha permission on THIS artifact, so staging gates on them
      // and not on the broad role. They need nothing but the record, so a collection that cannot be read
      // does not lock the page.
      const rights = user && getArtifactRights(user, artifact);
      const ownRights = !!rights && (rights.hasArtifactEdit || rights.isUploader);
      if (user) setCanStageArtifact(ownRights);
      let isReviewer = false;

      try {
        const collection = await artifactManager.read({
          artifact_id: 'bioimage-io/bioimage.io',
          silent: true,
          _rkwargs: true
        });

        if (user) {
          // Collection-wide reviewer role (edit/commit/discard any model) and
          // the stricter delete-capable admin role. See utils/roles.ts.
          isReviewer = getIsReviewer(user, collection.config);
          setIsReviewer(isReviewer);

          setCanEditArtifact(isReviewer || ownRights);
        }
      } catch (error) {
        console.error('Error checking reviewer status:', error);
        setIsReviewer(false);
        setCanEditArtifact(ownRights);
      }

      if (isOvertaken()) return;
      // Somebody who is no editor of this model gets the published version, and no word of a draft.
      const published = artifact.versions?.length ? artifact.versions[artifact.versions.length - 1].version : null;
      if (user && currentIsStaged && published !== null && !ownRights && !isReviewer && !hasChanges(heldEditsRef.current)) {
        const query = addressNow().params.toString();
        navigate(`/edit/${encodeURIComponent(artifactId)}/${encodeURIComponent(published)}${query && `?${query}`}`, { replace: true });
        return;
      }
      setArtifactInfo(artifact);

      // DOES HYPHA HOLD A STAGING SESSION FOR THIS MODEL? Always ask the server, never infer it
      // from the route.
      //
      // This used to short-circuit to `true` whenever the page was on the /stage route, and that
      // was correct while the only way onto that route was to open a Hypha stage: the route
      // implied a draft. Entering edit mode no longer writes anything at all, so the route now
      // means "the user is editing in the browser" and says nothing about the server.
      //
      // Trusting it made Discard destructive-looking on an ordinary edit: the handler calls
      // Hypha's `discard` only when a staged version exists, that flag read true from the route
      // alone, and the server answered "No staged changes to discard. Artifact is not in staging
      // mode." So pressing Discard on held browser edits put a RemoteError dialog in front of the
      // user, on a model where nothing was wrong.
      //
      // The read returns staging: null rather than throwing when nothing is staged, and
      // stage: true reads are safe on a model with no staging session, so this costs one read and
      // cannot fail the load.
      try {
        const staged = await artifactManager.read({
          artifact_id: artifactId,
          version: 'stage',
          silent: true,
          _rkwargs: true
        });
        if (isOvertaken()) return;
        setHasStagedVersion(!!staged?.staging);
      } catch (error) {
        // Non-fatal: fall back to the plain "Edit" label.
        console.warn('Could not determine staging state:', error);
        setHasStagedVersion(false);
      }

      // List all files using the correct version
      const fileList = await artifactManager.list_files({
        artifact_id: artifactId || '',
        version: currentVersion || 'latest',
        _rkwargs: true
      });

      if (isOvertaken()) return;

      // Hide internal platform files (e.g. comments.json) from the file list so
      // they can't be accidentally edited or deleted — by anyone, incl. admins.
      const visibleFiles = (fileList || []).filter((file: any) => !isInternalArtifactFile(file.name));

      // Track the max content-file mtime so the test-report staleness check
      // compares like-for-like file mtimes.
      setLatestModelFileModified(maxModelFileMtime(visibleFiles));
      // Opened by its address, edit mode has no moment when it was started. It is now. A list that is
      // loaded again while somebody edits does not move it.
      // The times are the ones of the PUBLISHED version. In a new one that is being prepared every file
      // has just been written.
      if (currentIsStaged) {
        const listed = published === null ? null
          : await artifactManager.list_files({ artifact_id: artifactId, version: published, _rkwargs: true }).catch(() => null);
        if (isOvertaken()) return;
        setEditBaseline((base) => (base?.artifactId === artifactId ? base : {
          artifactId, mtime: listed && maxModelFileMtime(listed), version: published,
        }));
      }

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
        fileSize: file.size,
        isDirectory: file.type === 'directory',
        children: file.type === 'directory' ? [] : undefined,
      }));

      setFiles(nodes);
      loads.done = thisLoad;
      sayOfLoading('', { message: 'Files loaded successfully', severity: 'success' });
      setIsLoadingFiles(false);

      // Preserve the current tab state
      const currentTab = addressNow().params.get('tab');
      if (currentTab) {
        // If we're in review tab or have a specific file selected, maintain that state
        if (currentTab === 'review' || currentTab.startsWith('@')) {
          handleTabChange(currentTab === 'review' ? 'review' : 'files', 
            currentTab.startsWith('@') ? currentTab.substring(1) : undefined);
        }
      }

    } catch (error) {
      if (isOvertaken()) return;
      console.error('Error loading artifact files:', error);
      setUploadStatus({
        message: 'Error loading files',
        severity: 'error',
        ofLoading: ''
      });
      setIsLoadingFiles(false);
    }
  };

  // Loading goes on beside other things. What it has to say never replaces the word about a save or an
  // upload that is running. Another failure stays too: the page loads some files by itself, and would take
  // the message away before it was read. Choosing a file ends it, see handleFileSelect. The failure of a
  // load itself ends with the next try. `what` is the path of the file, or empty for the list.
  const sayOfLoading = (what: string, status: { message: string; severity: 'info' | 'success' | 'error' }) => {
    // Made once, out here. React may work out an update again with every render, and a new object each time
    // is a new state each time: together with the height that is measured after every render that never ends.
    const said = { ...status, ofLoading: what };
    setUploadStatus((now) => {
      const running = now?.busy || (now?.severity === 'info' && typeof now.progress === 'number');
      const isOtherFailure = now?.severity === 'error' && now.ofLoading !== what;
      if (running || isOtherFailure) return now;
      // What was loaded is on the page. A word about it would only stand in the place of the line about the model.
      if (status.severity === 'success') return now?.ofLoading !== undefined ? null : now;
      return said;
    });
  };

  const loadFileContent = async (file: FileNode) => {
    if (!artifactManager || file.isDirectory) return;
    setLoadFailures(({ [file.path]: _earlier, ...others }) => others);

    try {
      sayOfLoading(file.path, { message: 'Loading file content...', severity: 'info' });

      const url = await artifactManager.get_file({
        artifact_id: artifactId || '',
        file_path: file.path,
        version: editVersion,
        silent: true,
        ...(isLargeFile(file.fileSize) ? { use_proxy: false } : {}),
        _rkwargs: true
      });
      
      // For text or image files, download the full content
      if (isTextFile(file.name) || isImageFile(file.name)) {
        const response = requireFile(await fetch(url));
        const content = isTextFile(file.name) ? 
          await response.text() : 
          await response.arrayBuffer();

        sayOfLoading(file.path, { message: 'File loaded successfully', severity: 'success' });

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

        sayOfLoading(file.path, { message: 'File info loaded successfully', severity: 'success' });
        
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
      sayOfLoading(file.path, { message: `${file.name} could not be loaded`, severity: 'error' });
    }
  };

  /**
   * The content of a file, loaded once however many ask for it at the same time.
   *
   * Choosing a file asks twice: the choice goes into the address, and the effect that follows the
   * address chooses it again. As two loads, one that failed could hide the one that worked.
   */
  const fetchFileContent = (file: FileNode): ReturnType<typeof loadFileContent> => {
    const key = `${artifactId}/${editVersion}/${file.path}/${textSaves.current}`;
    const running = loadsRunning.current.get(key);
    if (running) return running;
    const load = loadFileContent(file).finally(() => loadsRunning.current.delete(key));
    loadsRunning.current.set(key, load);
    return load;
  };

  // When the version in the address changes the file is read anew, and the editor with it.
  const yamlIsOpen = useRef(false);
  const versionRef = useRef(version);
  versionRef.current = version;

  /** How many texts were saved. What was read before the last one may be old. */
  const textSaves = useRef(0);
  /** The text of each file that the typing began from, as the server had it. */
  const textsRead = useRef<Record<string, string>>({});
  /** The text of each file that was sent last, whether an answer came or not. */
  const textsSent = useRef<Record<string, string>>({});
  /** The server has this text now, and it came from this page. What is typed from here on begins from it. */
  const textIsStored = (path: string, text: string | null) => {
    textSaves.current += 1;
    if (text === null) delete textsRead.current[path];
    else textsRead.current[path] = text;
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
  const handleFileSelect = async (file: FileNode, options?: { preserveTab?: boolean; byHand?: boolean }) => {
    // Going on to a file, somebody has read what failed before.
    if (options?.byHand) setUploadStatus((now) => (now?.severity === 'error' ? null : now));

    // First check if the file still exists in our files array
    const fileExists = listedFiles.some(f => f.path === file.path);
    if (!fileExists) {
      setUploadStatus({
        message: `File ${file.name} no longer exists`,
        severity: 'error'
      });
      return;
    }

    // Only update URL if it's different from current selection
    const currentPath = addressNow().params.get('tab')?.substring(1);
    if (!options?.preserveTab && currentPath !== file.path) {
      handleTabChange('files', file.path);
    }
    
    // Read again while it is open: its text stays until the new one is here, and the editor with it, with
    // the caret and the choice between form and yaml. Another version may have another text, see `readAt`.
    // Somebody may type on meanwhile. That is held like what was typed before, and covers the new text. If
    // the file was changed elsewhere, the publish says so and overwrites nothing. A draft that was never
    // published has no publish of that kind, there the save says so.
    // A file that was added here, or is gone from the server, is not read.
    const isOnServer = files.some(f => f.path === file.path);
    setSelectedFile((prev) => (isOnServer && file.content == null && prev?.path === file.path && prev.readAt === version && typeof prev.content === 'string'
      ? prev : file));
    // A picture that was put in place of the published one is shown by the effect above, not from here.
    const change = heldEdits.changes[file.path]?.kind;
    const isHeldFile = change === 'add' || change === 'replace';
    if (!isHeldFile || chosenFile?.path !== file.path) setImageUrl(null);
    
    if (!isOnServer) return;

    // Only fetch content if it hasn't been loaded yet. An empty file HAS been loaded, as ''.
    if (file.content == null) {
      let savesBefore: number;
      let content: Awaited<ReturnType<typeof fetchFileContent>>;
      // Read once more when a text was saved meanwhile. It would go back to the one from before.
      do {
        savesBefore = textSaves.current;
        content = await fetchFileContent(file);
      } while (content != null && savesBefore !== textSaves.current);
      if (content != null) {
        // With something typed, that was typed over the text from before.
        if (typeof content === 'string' && (latestRef.current.unsavedChanges[file.path] === undefined || textsRead.current[file.path] === undefined)) {
          textsRead.current[file.path] = content;
        }
        // Create updated file with content
        // The address may have changed since the read began, by a change of the version.
        const updatedFile = { ...file, content, readAt: versionRef.current };
        
        // Update selected file, unless another one was chosen while this was loading
        setSelectedFile(prev => prev?.path === file.path ? updatedFile : prev);
        
        // Update file in files array while preserving other files
        setFiles(prevFiles => 
          prevFiles.map(f => 
            f.path === file.path ? updatedFile : f
          )
        );

        // If the file is an image, generate URL
        if (!isHeldFile && isImageFile(file.name) && (typeof content === 'string' || content instanceof ArrayBuffer)) {
          try {
            const url = await getImageDataUrl(content, file.name);
            setImageUrl(url);
          } catch (error) {
            console.error('Error generating image URL:', error);
            setLoadFailures(prev => ({ ...prev, [file.path]: 'It is not an image this page can show.' }));
          }
        }
      }
    } else if (!isHeldFile && isImageFile(file.name) && (typeof file.content === 'string' || file.content instanceof ArrayBuffer)) {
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
    if (value === undefined || !file || isPublishingRef.current || isLocked) return;
    // Any other file may be emptied. Without its yaml there is no model.
    if (!value && endsWithRdfFileName(file.path)) return;
    lastTyped.current[file.path] = value;

    if (endsWithRdfFileName(file.path)) {
      setHasContentChanged(true);
      setIsContentValid(false);
    }

    // Held for the publish, the text is only in the held edits. The file keeps what is published, and
    // that is what an undo goes back to.
    if (editsAreHeld) {
      // While it is read again the list has no text of it. Then it is the one that is shown.
      const published = files.find(f => f.path === file.path)?.content ?? selectedFile?.content;
      setHeldEdits(prev => typeText(prev, file.path, value, typeof published === 'string' ? published : null, Date.now()));
      return;
    }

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
    setHeldEdits(prev => applyChange(prev, { kind: 'edit', path: file.path, content: value }));
  };

  // What was typed last into each file. A save takes a while, and people type on.
  const lastTyped = useRef<Record<string, string>>({});

  // How many saves are running. The line of messages cannot tell: it may be about something else.
  const [savesRunning, setSavesRunning] = useState(0);
  /** From the press of Publish to its end, with the question in between. Nothing can be changed then. */
  const isPublishing = editsAreHeld && (savesRunning > 0 || publishConfirm !== null);
  const isPublishingRef = useRef(isPublishing);
  isPublishingRef.current = isPublishing;

  /** Sends a file to a draft that was never published. Nothing else may be saved this way. */
  const handleSave = async (...what: Parameters<typeof saveFile>): Promise<boolean> => {
    if (mayBePublished) return false;
    setSavesRunning((n) => n + 1);
    // A dropped connection must not sign the person out while their text is on its way.
    const releaseSession = beginSending();
    try {
      return await saveFile(...what);
    } finally {
      releaseSession();
      setSavesRunning((n) => n - 1);
    }
  };

  /** The model's record as the server holds it, for a save that writes it back. */
  const recordToSave = async (): Promise<Record<string, any>> => {
    // Not readLatestManifest: that answers a lost connection with the page's older copy, and that
    // would then be written over what the server holds.
    const fresh = await liveManager.read({ artifact_id: artifactId, version: 'stage', silent: true, _rkwargs: true });
    return fresh?.manifest || artifactInfo?.manifest || {};
  };

  /** Send the text of one file. */
  const sendText = async (ask: AskForSave, path: string, content: string | ArrayBuffer) => {
    const url = await ask<string>(() => liveManager.put_file({ artifact_id: artifactId, file_path: path, _rkwargs: true }));
    const body = new Blob([content]);
    if (typeof content === 'string') textsSent.current[path] = content;
    await ask(async (signal) => {
      const response = await fetch(url, {
        method: 'PUT',
        body,
        headers: {
          'Content-Type': '' // important for s3
        },
        signal
      });
      if (!response.ok) throw new UploadHttpError(response.status, 'Failed to upload file');
      // A long text on a slow line takes its time: 50 kB in a second are enough.
    }, SAVE_PATIENCE.answerWithinMs + body.size / 50);
    textIsStored(path, typeof content === 'string' ? content : null);
  };

  /**
   * Whether somebody else wrote this file since the typing began. A draft has no publish that looks at the
   * server before it writes, so the save has to.
   */
  const changedElsewhere = async (ask: AskForSave, path: string, toSave: string): Promise<boolean> => {
    const before = textsRead.current[path];
    if (before === undefined) return false;
    const now = await ask<string | null>(async (signal) => {
      let url: string;
      try {
        url = await liveManager.get_file({ artifact_id: artifactId, file_path: path, version: 'stage', silent: true, _rkwargs: true });
      } catch (error) {
        // Gone from the server. Then there is nothing to overwrite.
        if (isMissingFileError(error)) return null;
        throw error;
      }
      return requireFile(await fetch(url, { signal, cache: 'no-store' })).text();
    });
    if (now === null || [before, toSave, textsSent.current[path]].includes(now)) return false;
    // Pressed again, Save replaces the text that was just told about, and no other.
    textsRead.current[path] = now;
    return true;
  };

  /** Write the record of the model anew, from what the server holds at this moment. */
  const saveRecord = (ask: AskForSave, change: (current: Record<string, any>) => Record<string, any>) =>
    ask(async (signal) => {
      const manifest = change(await recordToSave());
      // The answer came after this try was given up. Another one has written the record since, and
      // perhaps another save. What is known here is old.
      if (signal.aborted) return;
      await liveManager.edit({ artifact_id: artifactId, manifest, stage: isStaged, _rkwargs: true });
    });

  /** What to say about a save that failed. */
  const saveFailure = (error: unknown, otherwise: string) => gotNoAnswer(error)
    ? 'The server did not answer. Your text is still here. Please press Save again.'
    : otherwise;

  /**
   * Write one file. Returns TRUE only if the write actually happened, because a publish that replays
   * held edits must stop at one that was not written.
   */
  const saveFile = async (file: FileNode, contentOverride?: string, sha256Override?: { path: string, sha: string }): Promise<boolean> => {
    // Determine content to save: priority to override, then unsaved changes
    const contentToSave = contentOverride ?? unsavedChanges[file.path];
    
    if (!artifactManager || contentToSave === undefined) return false;

    // A text that comes with the call was made a moment ago, and people may have typed on since.
    if (contentOverride === undefined) delete lastTyped.current[file.path];
    /** True once something else was typed than this save is about. That text is kept, unsaved. */
    const typedOn = () => (lastTyped.current[file.path] ?? contentToSave) !== contentToSave;

    const ask = patienceOfASave(contentToSave.length / 50);

    if (isLocked) {
      setUploadStatus({
        message: whyLocked,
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
        setUploadStatus({ message: 'You must be logged in to save changes', severity: 'error' });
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
        severity: 'info',
        busy: true
      });

      // Track the final content that was uploaded (may be modified during save)
      let finalSavedContent: string = contentToSave;

      try {
        if (contentOverride === undefined && await changedElsewhere(ask, file.path, contentToSave)) {
          setUploadStatus({
            message: `${file.name} was changed elsewhere since you opened it, so it was not saved. Press Save again to replace that text with yours.`,
            severity: 'error'
          });
          return false;
        }
        // For the RDF spec file, validate content before saving
        if (endsWithRdfFileName(file.path)) {
          if (!user?.email) {
            setValidationErrors(['You must be logged in to save changes']);
            setUploadStatus({ message: 'You must be logged in to save changes', severity: 'error' });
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
              content = changeYaml(content, manifest);
              // Update unsaved changes with new content if not using override
              if (!contentOverride && !typedOn()) {
                setHeldEdits(prev => applyChange(prev, { kind: 'edit', path: file.path, content: content }));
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
            setUploadStatus({
              message: 'Validation failed. Please fix the errors before saving.',
              severity: 'error'
            });
            return false;
          }

          try {
            // Get the existing manifest to preserve fields like status.
            // Read fresh from the server (stage) so we don't overwrite concurrent
            // file_sha256 updates with a stale React snapshot.
            const existingManifest = await ask(recordToSave);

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
              // Put the updated sha256 values into the text
              content = changeYaml(content, manifest);
              // Track the final content that will be saved
              finalSavedContent = content;
              // Update unsaved changes with new content if not using override
              if (!contentOverride && !typedOn()) {
                setHeldEdits(prev => applyChange(prev, { kind: 'edit', path: file.path, content: content }));
              }
              
              // Show notifications for each updated file
              // updatedPaths.forEach(path => {
              //   // Don't show notification for the file we just manually overrode
              //   if (!sha256Override || path !== sha256Override.path) {
              //     addSha256Notification(path);
              //   }
              // });
              
              if (!typedOn()) {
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
            let mergedManifest: Record<string, any> = {};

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

            await sendText(ask, file.path, content);

            await saveRecord(ask, (current) => {
              mergedManifest = { ...current, ...manifestWithoutStatus };
              if (fileSha256) {
                mergedManifest.file_sha256 = { ...(current.file_sha256 || {}), [file.path]: fileSha256 };
              }
              return mergedManifest;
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
              message: saveFailure(error, `Error saving ${rdfFileName}`),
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
          
          await sendText(ask, file.path, content);

          // Update manifest with file_sha256
          if (fileSha256) {
            // Read fresh from the server so concurrent uploads of other
            // files don't lose their just-written file_sha256 entries.
            await saveRecord(ask, (current) => ({
              ...current,
              file_sha256: { ...(current.file_sha256 || {}), [file.path]: fileSha256 },
            }));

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
              // As it is now. It may have been opened and changed since this save began.
              const { files: filesNow, unsavedChanges: unsavedNow } = latestRef.current;
              const rdfFile = filesNow.find(f => endsWithRdfFileName(f.path));
              if (rdfFile) {
                // Get the current RDF spec file content
                let rdfContent: string | null = null;
                if (unsavedNow[rdfFileName]) {
                  rdfContent = unsavedNow[rdfFileName];
                } else if (rdfFile.content && typeof rdfFile.content === 'string') {
                  rdfContent = rdfFile.content;
                } else if (!rdfFile.content) {
                  // Not fetchFileContent: a load that hangs is shared by all who ask, so asking again does not help.
                  const fetchedContent = await ask(async (signal) => {
                    const url = await liveManager.get_file({ artifact_id: artifactId, file_path: rdfFile.path, version: editVersion, silent: true, _rkwargs: true });
                    return requireFile(await fetch(url, { signal })).text();
                  });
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
                    delete lastTyped.current[rdfFileName];
                    setHeldEdits(prev => applyChange(prev, { kind: 'edit', path: rdfFileName, content: newRdfContent }));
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
              // Without an answer the yaml keeps the old checksum. Saving once more puts that right.
              if (gotNoAnswer(error)) throw error;
              console.error(`Error updating sha256 in ${rdfFileName}:`, error);
            }
          }
        }

        if (!typedOn()) {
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
          setHeldEdits(prev => revertPath(prev, file.path));
        }

        setUploadStatus({
          message: 'Changes saved',
          severity: 'success'
        });

        // Refresh the max content-file mtime after a staged save: the file we
        // just wrote has a new mtime, so re-list and recompute. The derived
        // staleness effect picks this up and re-evaluates against the report.
        if (testsDraft && storedTestReport) {
          try {
            // Not worth a long wait: the text is saved, and Save is off until this is done.
            const freshFiles = await answerWithin<any[]>(SAVE_PATIENCE.answerWithinMs, () => liveManager.list_files({
              artifact_id: artifactId,
              version: 'stage',
              _rkwargs: true,
            }));
            setLatestModelFileModified(maxModelFileMtime(freshFiles));
          } catch {
            // Leave the current mtime/outdated flag unchanged if the re-list fails
          }
        }
        return true;

      } catch (error) {
        console.error('Error in save process:', error);
        setUploadStatus({
          message: saveFailure(error, 'Error saving changes'),
          severity: 'error'
        });
        showError('Error saving changes', error, file?.path);
        return false;
      }
    } catch (error) {
      console.error('Error in save process:', error);
      setUploadStatus({
        message: saveFailure(error, 'Error saving changes'),
        severity: 'error'
      });
      showError('Error saving changes', error, file?.path);
      return false;
    }
    return false;
  };

  /** A save there makes a draft when there was none. Without knowing it, a publish would throw that draft away. */
  const handleRecordSaved = ({ manifest, config, type }: ArtifactInfo) => {
    setArtifactInfo(prev => prev && { ...prev, manifest, config, type, staging: prev.staging ?? [{ _intent: 'edit_version' }] } as ArtifactInfo);
    setHasStagedVersion(true);
  };

  /** The question before the first publish, while something in the review tab is not posted or saved. */
  const [asksBeforePublish, setAsksBeforePublish] = useState(false);
  /** Makes a draft public for the first time, from the review tab. */
  const handlePublish = async (evenIfWritten = false) => {
    if (mayBePublished) {
      if (editsAreHeld) void handlePublishPressed();
      return;
    }
    // Before it and not after it: a comment can only be stored while the model is a draft.
    if (hasWritten && !evenIfWritten) {
      setAsksBeforePublish(true);
      return;
    }
    const endSending = beginSending();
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
          silent: true,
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

      // Count the zip download this publish makes available.
      //
      // THE KEY IS HYPHENATED. The endpoint is `/create-zip-file` and the server counts the
      // download under that exact name, which is the spelling every zip URL in this repository
      // uses. This line wrote `create_zip_file` with underscores, so each publish added a second,
      // permanently zero key beside the real counter.
      const newConfig = {
        ...artifact.config,
        download_weights:{
          ...artifact.config.download_weights,
          'create-zip-file': 1.0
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
    } finally {
      endSending();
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

  const textOf = (file: FileNode) => unsavedChanges[file.path] ?? (typeof file.content === 'string' ? file.content : '');
  const keepPlace = useKeepPlace(selectedFile ? textOf(selectedFile) : '');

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
          onRetry={() => handleFileSelect({ ...selectedFile, content: undefined }, { byHand: true })}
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
            // A publish ends with nothing held any more, so what is typed while it runs would be lost.
            readOnly={isPublishing || isLocked}
            sendsInvalid
            showModeSwitch={true}
            yamlIsOpen={yamlIsOpen}
            wantsVersionField={wantsVersionField}
            onVersionField={() => setWantsVersionField(false)}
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
            value={textOf(selectedFile)}
            onMount={keepPlace}
            onChange={(value: string | undefined) => handleEditorChange(value ?? '', selectedFile)}
            options={{
              minimap: { enabled: false },
              scrollBeyondLastLine: true,
              wordWrap: 'on',
              lineNumbers: 'on',
              renderWhitespace: 'selection',
              folding: true,
              readOnly: isPublishing || isLocked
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
          onPublish={() => { void handlePublish(); }}
          isPublished={mayBePublished}
          hasUnpublished={hasUnsavedEdits || hasStagedVersion}
          testsDraft={testsDraft}
          notTested={notTested}
          isContentValid={isContentValid}
          hasContentChanged={hasContentChanged}
          lastTestResult={lastTestResult}
          storedTestReport={storedTestReport}
          isStoredReportOutdated={isTestReportOutdated}
          rdfFileName={rdfFileName}
          checklist={reviewChecklist}
          onUnsavedRecord={setHasUnsavedRecord}
          onRecordSaved={handleRecordSaved}
        />
      );
    }
    return renderFileContent();
  };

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
            onClick={() => { void handlePublish(); }}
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
    const { path, params: newParams } = addressNow();
    // Somebody has left the page in the meantime.
    if (!path.startsWith('/edit/')) return;
    
    if (tab === 'files' && filePath) {
      newParams.set('tab', `@${filePath}`);
    } else {
      newParams.set('tab', tab);
    }
    
    // Use replace instead of push to avoid adding to browser history
    navigate(`${path}?${newParams}`, { replace: true });
  };

  // Update the effect to handle @ prefix in URL
  useEffect(() => {
    if (artifactId && files.length > 0) {
      // The address of this moment, not of this render. When somebody has just chosen a file, the two differ
      // for an instant. Following the old one would write it back, and the next render would do the same
      // with the new one, for ever.
      const tabParam = addressNow().params.get('tab');
      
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
        } else {
          // The list was loaded again. The open file has to be read again too, or the page would show an
          // older text than the one it publishes.
          const again = files.find(file => file.path === selectedFile.path);
          if (again && !again.isDirectory && again.content == null && selectedFile.content != null) {
            handleFileSelect(again, { preserveTab: true });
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
      edit: call('edit'),
      remove_file: call('remove_file'),
      commit: call('commit'),
      discard: call('discard')
    };
  }, []);

  /**
   * Commit or discard, made again when the connection drops. The first call may have been carried out
   * although its answer was lost. Then there is nothing staged any more, and that is what was asked for.
   */
  const endStaging = async (how: 'commit' | 'discard', config: Record<string, unknown>): Promise<unknown> => {
    let calls = 0;
    try {
      return await keepTrying(() => { calls += 1; return liveManager[how](config); });
    } catch (error) {
      if (calls > 1 && /staging mode|No staged changes/i.test(String((error as Error)?.message ?? error))) return null;
      throw error;
    }
  };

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
    if (isPublishingRef.current) {
      showToast('Your changes are being published. Please add files after that.', 'info');
      refuseAll('a publish is running');
      return;
    }
    // Before the model is known, a published one looks like a draft that never was, and the file would go
    // straight to the server. And without the list nobody is asked before a file is replaced.
    if (artifactId && (!knowsPublished || (isLoadingFiles && files.length === 0))) {
      showToast(isLoadingFiles || !artifactManager
        ? 'This model is still being loaded. Please add files after that.'
        : 'This model could not be loaded, so no file can be added. Please reload the page.', 'info');
      refuseAll('the model is not loaded yet');
      return;
    }
    if (acceptedFiles.length === 0) createUploadLog('(no file)').notUploaded(`a drop on ${source} held no file`);

    if (!artifactManager || !artifactId) {
      refuseAll('the page is not connected to the server');
      return;
    }

    if (isLocked) {
      setUploadStatus({
        message: whyLocked,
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
      // A file that is held until the publish may be one of the weights, that is looked at then. So it is not
      // kept waiting for the yaml: somebody who presses Publish meanwhile would publish without it.
      if (rdfFile && !(editsAreHeld && !rdfFile.content)) {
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
      const releaseSession = beginSending();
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

        // One yaml describes the model. With two of them it is not clear which one counts.
        const descriptor = files.find(f => isRdfFileName(f.path));
        if (isRdfFileName(file.name) && descriptor && descriptor.path !== file.name) {
          setUploadStatus({
            message: `This model is described by ${descriptor.path}. Give your file that name to replace it. ${file.name} was not added.`,
            severity: 'error'
          });
          log.notUploaded(`the model already has ${descriptor.path}`);
          continue;
        }

        // Check if a file with this name already exists
        const existingFile = (editsAreHeld ? listedFiles : files).find(f => f.name === file.name || f.path === file.name);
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

        // HELD MODE: record the file and write NOTHING. "Edit: everything happens in the
        // browser. No stage, no upload, no Hypha write until Save."
        //
        // The File is stored BY REFERENCE. It is a handle to bytes on the user's disk, so a
        // multi-GB weight costs nothing to hold, and the checksum and the upload both happen at
        // Save, where they already read it in bounded chunks and stream it. Reading it here to
        // put it in the session would be the one thing the design forbids.
        //
        // The overwrite prompt above has already run, so a replacement is still confirmed before
        // it is recorded. What is skipped is only the part that touches Hypha.
        if (editsAreHeld) {
          const heldPath = existingFile ? existingFile.path : file.name;
          if (isRdfFileName(heldPath)) {
            // The yaml decides what this publish is: the version, the weights, name and description. So it
            // is read, like one that was typed.
            const text = await file.text();
            setHeldEdits(prev => applyChange(prev, { kind: 'edit', path: heldPath, content: text }));
            setHasContentChanged(true);
            setIsContentValid(false);
          } else {
            setHeldEdits(prev => applyChange(prev, {
              kind: files.some(f => f.path === heldPath) ? 'replace' : 'add',
              path: heldPath,
              file,
            }));
          }
          setUploadStatus({
            message: `"${file.name}" is held in this browser until you publish your changes.`,
            severity: 'info'
          });
          continue;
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
        // What the page shows after it, null for a file it does not open as text.
        const content = await previewContent(
          file,
          isTextFile(file.name) ? 'text' : isImageFile(file.name) ? 'image' : 'other'
        );
        const text = typeof content === 'string' ? content : null;
        // Also when it fails: the file may have arrived without an answer.
        if (text !== null) textsSent.current[file.name] = text;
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
        textIsStored(file.name, text);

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
              silent: true,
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
                delete lastTyped.current[rdfFileName];
                setHeldEdits(prev => applyChange(prev, { kind: 'edit', path: rdfFileName, content: newRdfContent }));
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
                const releaseAfterSaving = beginSending();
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
                  ask('wait for the server before saving', () => liveManager.read({ artifact_id: artifactId, version: 'stage', silent: true, _rkwargs: true }))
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

    // editsAreHeld is LOAD-BEARING in this list, for the same reason it is in the keyboard
    // effect below. Without it the callback closes over the value from the render that created
    // it, so a drop handler made before edit mode began would still hold `false` and would
    // UPLOAD to Hypha instead of holding the file. That is precisely the write the design
    // forbids, and it would happen on the most ordinary path there is: open a model, press
    // Edit, drag a file in.
  }, [artifactId, artifactInfo, artifactManager, knowsPublished, isLoadingFiles, files, isReviewer, canEditArtifact, isStaged, isLocked, whyLocked, stagingIntent, editsAreHeld, unsavedChanges, fetchFileContent, handleSave]);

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

    if (isLocked) {
      setUploadStatus({
        message: whyLocked,
        severity: 'error'
      });
      return;
    }

    // HELD MODE: record the removal and call nothing. A delete is the least recoverable thing
    // this page can do, so it is the change that most needs to wait for Save: until then the
    // file is still on the published model and Discard puts the page back with no Hypha call.
    //
    // This is also why `delete` is a change KIND in the session rather than an absent key. The
    // map this replaced could not say "removed", only "unchanged", so a held delete had nowhere
    // to live and the only way to express one was to do it immediately.
    if (editsAreHeld) {
      setShowDeleteConfirm(null);
      if (isPublishingRef.current) {
        showToast('Your changes are being published. Please delete files after that.', 'info');
        return;
      }
      if (file.path === rdfFileName) {
        setUploadStatus({ message: `${rdfFileName} describes the model, so it cannot be deleted.`, severity: 'error' });
        return;
      }
      // Added here, it is on no server, and nothing is left to publish.
      if (!files.some(f => f.path === file.path)) {
        setHeldEdits(prev => revertPath(prev, file.path));
        setUploadStatus({ message: `"${file.name}" was taken out again.`, severity: 'info' });
        return;
      }
      // Also a folder, under its own name: that is what the list shows. Which files are in it is looked up
      // for the publish.
      setHeldEdits(prev => applyChange(prev, { kind: 'delete', path: file.path }));
      setUploadStatus({
        message: `"${file.name}" will be removed when you publish your changes.`,
        severity: 'info'
      });
      return;
    }

    const endSending = beginSending();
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
        silent: true,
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
        setHeldEdits(prev => revertPath(prev, file.path));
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
    } finally {
      endSending();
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
          {!isLocked && (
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
        ) : listedFiles.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-48">
            <div className="text-xl font-semibold text-gray-700">No files found</div>
            <div className="text-sm text-gray-500 mt-2">This artifact doesn't contain any files</div>
          </div>
        ) : (
          listedFiles.map((file) => {
            return (
            <div
              key={file.path}
              onClick={() => {
                handleFileSelect(file, { byHand: true });
                // On a narrow window the list lies on top of the file that was just chosen.
                setIsSidebarOpen(false);
              }}
              title={file.name}
              className={`group relative flex items-center px-4 py-2 cursor-pointer hover:bg-gray-50 ${
                selectedFile?.path === file.path ? 'bg-blue-50 hover:bg-blue-50' : ''
              }`}
            >
              {/* File icon and name. Without a mouse the buttons are always there and need their room. */}
              <div
                className="flex items-center flex-1 min-w-0 [@media(hover:none)]:pr-16"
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
                <div className="flex items-center gap-2 flex-1 [@media(hover:none)]:min-w-0">
                  <span className="truncate text-sm font-medium tracking-wide [@media(hover:none)]:whitespace-normal [@media(hover:none)]:break-all">
                    {file.name}
                  </span>
                  {isRdfFileName(file.name) && (
                    <svg className="w-4 h-4 text-yellow-400 flex-shrink-0" fill="currentColor" viewBox="0 0 20 20">
                      <path d="M9.049 2.927c.3-.921 1.603-.921 1.902 0l1.07 3.292a1 1 0 00.95.69h3.462c.969 0 1.371 1.24.588 1.81l-2.8 2.034a1 1 0 00-.364 1.118l1.07 3.292c.3.921-.755 1.688-1.54 1.118l-2.8-2.034a1 1 0 00-1.175 0l-2.8 2.034c-.784.57-1.838-.197-1.539-1.118l1.07-3.292a1 1 0 00-.364-1.118L2.98 8.72c-.783-.57-.38-1.81.588-1.81h3.461a1 1 0 00.951-.69l1.07-3.292z" />
                    </svg>
                  )}
                </div>

                {/* What this file has waiting for Save. A held change must be VISIBLE: without
                    this a user who deletes a file in edit mode sees the file still listed and a
                    status line, which reads as the button having done nothing. The badge names
                    the kind, so a pending removal is not mistaken for an edit. */}
                {heldEdits.changes[file.path]?.kind === 'add' ? (
                  <span className="text-[10px] bg-green-100 text-green-700 px-1.5 py-0.5 rounded-full uppercase tracking-wider font-medium">
                    adding
                  </span>
                ) : heldEdits.changes[file.path]?.kind === 'delete' ? (
                  <span className="text-[10px] bg-red-100 text-red-700 px-1.5 py-0.5 rounded-full uppercase tracking-wider font-medium">
                    removing
                  </span>
                ) : heldEdits.changes[file.path]?.kind === 'replace' ? (
                  <span className="text-[10px] bg-amber-100 text-amber-700 px-1.5 py-0.5 rounded-full uppercase tracking-wider font-medium">
                    replacing
                  </span>
                ) : (file.edited || unsavedChanges[file.path] !== undefined) ? (
                  <span className="text-[10px] bg-blue-100 text-blue-700 px-1.5 py-0.5 rounded-full uppercase tracking-wider font-medium">
                    edited
                  </span>
                ) : null}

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

                {/* Action buttons - shown on group hover, or always where nothing can hover */}
                <div className="absolute right-2 top-1/2 -translate-y-1/2 opacity-0 group-hover:opacity-100 [@media(hover:none)]:opacity-100 flex items-center gap-1 transition-opacity">
                  {/* Download button */}
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      const downloadUrl = `${HYPHA_SERVER_URL}/bioimage-io/artifacts/${artifactId?.split('/').pop()}/files/${file.path}${editVersion && editVersion !== 'latest' ? `?version=${editVersion}` : ''}`;
                      window.open(downloadAddress(downloadUrl, file.fileSize), '_blank');
                    }}
                    title="Download file"
                    aria-label="Download file"
                    className="p-1 hover:bg-blue-100 rounded transition-colors"
                  >
                    <svg className="w-4 h-4 text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                    </svg>
                  </button>
                  
                  {!isLocked && (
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
                  )}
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
      message: result.success ? 'Format validation passed' : 'Format validation failed',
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

  /** One line about what is on the page, above the buttons. A message takes its place for as long as it shows. */
  const renderPublishedNotices = () => {
    if (lastVersion === null) return null;

    // An in-place publish replaces the files of the version people already use and adds no version, so the
    // version and its date read as before. Without this line it looked as if nothing had been published.
    const lastUpdatedText = formatLastUpdated(artifactInfo?.last_modified);
    const publishedJustNow = lastUpdatedMoved(
      publishedBefore?.artifactId === artifactId ? publishedBefore?.lastModified : null,
      artifactInfo?.last_modified,
    );
    const link = 'font-medium text-blue-700 underline-offset-2 hover:underline focus:outline-none focus-visible:underline';
    const line = (text: React.ReactNode, testId = 'edit-notice') => (
      <p role="status" data-testid={testId} className="text-sm leading-6 text-gray-600">{text}</p>
    );

    if (isStaged && !hasUnsavedEdits && !hasStagedVersion && publishedJustNow) {
      return line(<>
        <span className="font-medium text-green-700">
          {publishedBefore?.newVersion ? `Version ${publishedBefore.newVersion} is published.` : 'Your changes are published.'}
        </span>{' '}
        {publishedBefore?.newVersion
          ? `It is a new version${publishedBefore.version ? `, and version ${publishedBefore.version} stays as it was` : ''}.`
          : `They replaced what was in version ${lastVersion}, so there is no new version.`}{' '}
        Last updated {lastUpdatedText}.
      </>, 'published-last-updated');
    }
    if (!isStaged && canStageArtifact) {
      return line(<>
        {whyLocked}{' '}
        <button type="button" className={link} onClick={() => navigate(`/edit/${encodeURIComponent(artifactId!)}`)}>
          {hasStagedVersion ? 'Back to the draft' : 'Edit this model'}
        </button>
      </>);
    }
    // A reviewer may look at a draft without the right to change it.
    const lockedDraft = isLocked && isStaged && hasStagedVersion;
    if (isLocked && !lockedDraft) return line(whyLocked);
    if (hasUnsavedEdits) return line('Your changes are only in this browser until you press Publish.');
    if (hasStagedVersion) {
      return line(<>
        {lockedDraft && `${whyLocked} `}
        {preparesNewVersion ? 'This is a new version that is not published yet.' : 'This is a draft from before that is not published yet.'}{' '}
        <button type="button" className={link} onClick={() => navigate(publishedAddress)}>See what is published</button>
      </>);
    }
    return lastUpdatedText ? line(`Version ${lastVersion}, last updated ${lastUpdatedText}.`, 'published-last-updated') : null;
  };

  const renderActionButtons = () => {
    // With what is typed into it. It is not loaded yet when the page was opened with another file.
    const rdfFile = listedFiles.find(file => endsWithRdfFileName(file.path));
    const rdfText = rdfFile && (unsavedChanges[rdfFile.path] ?? (typeof rdfFile.content === 'string' ? rdfFile.content : undefined));
    const loadRdfText = async () => {
      const content = await fetchFileContent(rdfFile!);
      if (typeof content !== 'string') throw new Error(`${rdfFile!.name} could not be loaded. Please try again.`);
      return content;
    };

    const isRdfFile = selectedFile ? endsWithRdfFileName(selectedFile.path) : false;
    const shouldDisableActions = isRdfFile && (!isContentValid || hasContentChanged);


    // "Has a committed (published) version" — true whenever the artifact has at
    // least one committed entry. Used to switch between the new-upload flow
    // (Review & Publish) and the update flow (Edit → change → Save/Discard changes).
    const hasPublishedVersion = lastVersion !== null;

    return (
      <>
      <div className="flex flex-wrap gap-2 w-full sm:w-auto">

        {/* Saves one file into a model that was never published. For a published one Publish sends everything. */}
        {selectedFile && isTextFile(selectedFile.name) && !hasPublishedVersion && (
          <span className="relative inline-flex group flex-auto sm:flex-none">
            <button
              onClick={() => handleSave(selectedFile)}
              disabled={unsavedChanges[selectedFile.path] === undefined || savesRunning > 0 || uploadStatus?.severity === 'info'}
              title={`Save (${isMac() ? '⌘' : 'Ctrl'}+S)`}
              className={`px-4 py-2 rounded-md font-medium transition-colors flex items-center justify-center gap-2 w-full sm:w-auto
                ${unsavedChanges[selectedFile.path] === undefined || savesRunning > 0 || uploadStatus?.severity === 'info'
                  ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
                  : 'bg-gray-50 text-gray-700 hover:bg-gray-100 border border-gray-300'}`}
            >
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7H5a2 2 0 00-2 2v9a2 2 0 002 2h14a2 2 0 002-2v-1M8 5a2 2 0 002 2h2a2 2 0 002-2M8 5a2 2 0 012-2h2a2 2 0 012 2m0 0h2a2 2 0 012 2v3m2 4H10m0 0l3-3m-3 3l3 3" />
              </svg>
              Save
            </button>
          </span>
        )}

        {/* Validator button */}
        {rdfFile && isStaged && (
          <div className="flex-auto sm:flex-none">
            <ModelValidator
              rdfContent={rdfText ?? loadRdfText}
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
              className="flex-auto sm:flex-none"
              connection={conn}
              // Asked for when Validate format is pressed. The list on the page holds a folder as one
              // entry, and what is in it would look missing.
              availableFiles={async () => {
                const paths = await listArtifactFiles(artifactManager, artifactId || '', editVersion);
                // As the publish would leave them: with the files that were added here, without the deleted ones.
                return editsAreHeld ? resultingPaths(paths.map((path) => ({ path })), withFoldersOpened(heldEdits, paths)) : paths;
              }}
            />
          </div>
        )}

        {/* It also shows the stored report, so that the status is there without a new run. */}
        {artifactType === 'model' && artifactId && isStaged && (
          <ModelTester
            artifactId={artifactId}
            isStaged={testsDraft}
            notTested={notTested}
            isDisabled={!server}
            onTestStart={() => setHasTestedThisSession(true)}
            onTestComplete={async (result) => {
              if (result) setLastTestResult(result);
              await loadArtifactFiles();
            }}
            storedTestReport={storedTestReport}
            isStoredReportOutdated={isTestReportOutdated}
            className="flex-auto sm:flex-none"
            connection={conn}
          />
        )}

        {/* There with the first change, and gone when none is left. The word is Publish and not Save: it
            uploads what is held and makes it public in one step, and nothing on this page undoes that. */}
        {lastVersion !== null && !isLocked && (hasUnsavedEdits || hasStagedVersion) && (
          <>
            <button
              onClick={() => setShowDiscardConfirm(true)}
              disabled={savesRunning > 0 || uploadStatus?.busy === true}
              className="h-10 px-4 rounded-md text-sm font-medium transition-[background-color,transform] duration-150 ease-out enabled:active:scale-[0.98] flex items-center justify-center flex-auto sm:flex-none bg-white text-red-600 border border-red-200 enabled:hover:bg-red-50 disabled:text-gray-400 disabled:border-gray-200 disabled:cursor-not-allowed"
            >
              Discard Changes
            </button>
            <button
              ref={publishButtonRef}
              onClick={() => handlePublishPressed()}
              // Not for every notice on the page: a click while one shows would be lost.
              disabled={savesRunning > 0 || uploadStatus?.busy === true || isLoadingFiles}
              className={`h-10 px-5 rounded-md text-sm font-medium transition-[background-color,transform] duration-150 ease-out enabled:active:scale-[0.98] flex items-center justify-center flex-auto sm:flex-none text-white ${publishStep ? 'bg-blue-500 cursor-progress' : 'bg-blue-600 enabled:hover:bg-blue-700 disabled:bg-gray-100 disabled:text-gray-400 disabled:cursor-not-allowed'}`}
            >
              {/* All labels take their room, so that the button keeps its width. */}
              <span className="grid justify-items-center">
                {([[null, 'Publish'], ['checking', 'Checking...'], ['publishing', 'Publishing...']] as const).map(([step, label]) => (
                  <span key={label} aria-hidden={step !== publishStep} className={`col-start-1 row-start-1 inline-flex items-center gap-2 ${step === publishStep ? '' : 'invisible'}`}>
                    {step && <Spinner className="h-4 w-4" />}
                    {label}
                  </span>
                ))}
              </span>
            </button>
            <span role="status" className="sr-only">
              {publishStep === 'checking' ? 'Checking what the publish changes' : publishStep === 'publishing' ? 'Publishing your changes' : ''}
            </span>
          </>
        )}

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
              : 'Press Test model at least once before submitting for review.';
          return (
            <HintTooltip hint={hint} className="flex-auto sm:flex-none">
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
            Are you sure you want to delete "{listedFiles.find(f => f.path === showDeleteConfirm)?.name}"?{' '}
            {editsAreHeld
              ? 'It stays on the published model until you publish your changes.'
              : 'This action cannot be undone.'}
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
                const file = listedFiles.find(f => f.path === showDeleteConfirm);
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

  /** The review before a publish. Nothing has been written while it is open, so Cancel has nothing to undo. */
  const renderPublishVersionDialog = () => {
    if (!publishConfirm) return null;
    const { decision, summary, files: changedNow, compared, hadUnpublished, preparesNew } = publishConfirm;
    const isRefused = decision.isBlocked;
    const close = () => {
      setPublishConfirm(null);
      // They were on the way out of the page and have changed their mind. They stay where their edits are.
      if (publishConfirm.leaveTo) setPendingLeaveTo(null);
    };
    let elsewhere: string | null = null;
    if (summary === null) {
      elsewhere = 'This model has unpublished changes that were not made in this browser, so they cannot be listed here. Publishing makes them public.';
    } else if (hadUnpublished && preparesNew) {
      elsewhere = isRefused
        ? 'The version you are preparing may also have files that were put there elsewhere.'
        : 'The version you are preparing is published with everything that is in it, also with files that were put there elsewhere.';
    } else if (hadUnpublished) {
      elsewhere = `This model already has unpublished changes that were not made in this browser, so they cannot be listed here.${isRefused ? '' : ' They are published as well.'}`;
    }
    return (
      <ReviewChanges
        files={changedNow}
        compared={compared}
        decision={decision}
        target={summary?.targetLine ?? null}
        elsewhere={elsewhere}
        loadBefore={loadPublishedText}
        onCancel={() => {
          close();
          // The button was off while the model was checked, and lost the focus with that.
          setTimeout(() => publishButtonRef.current?.focus(), 0);
        }}
        onGoToVersion={() => {
          close();
          const descriptor = files.find((file) => file.path === rdfFileName);
          if (!descriptor) return;
          setWantsVersionField(true);
          if (selectedFile?.path !== rdfFileName) void handleFileSelect(descriptor);
        }}
        onConfirm={() => { void confirmPublish(publishConfirm); }}
      />
    );
  };

  // Discard confirmation. Discard throws away every change made since Edit and cannot be undone,
  // so it asks first and names what survives: the published model, which is what the user sees
  // on the site. The wording avoids "staged" and "commit" for the same reason the buttons do.
  // What a draft from before has already changed in the published files is not for this page to promise.
  const discardWarning = [
    'Everything you have changed here will be thrown away',
    !hasStagedVersion ? '. The model stays as it is published.'
      : preparesNewVersion ? `, and so will the new version that is being prepared. Version ${lastVersion} stays as it is published.`
        : ', and so will the draft this model already had. Files that this draft has already replaced may stay replaced, so please check the model afterwards.',
    ' This cannot be undone.',
  ].join('');
  const renderDiscardConfirmDialog = () => (
    showDiscardConfirm && (
      <div className="fixed inset-0 bg-black bg-opacity-30 flex items-center justify-center z-50">
        <div className="bg-white rounded-lg p-6 max-w-md w-full mx-4">
          <h3 className="text-lg font-medium text-gray-900 mb-4">
            Discard your changes?
          </h3>
          <p className="text-gray-500 mb-6" data-testid="discard-what">
            {discardWarning}
          </p>
          <div className="flex justify-end gap-3">
            <button
              onClick={() => setShowDiscardConfirm(false)}
              className="px-4 py-2 rounded-md text-gray-700 hover:bg-gray-100 active:scale-[0.98] transition-transform"
            >
              Keep editing
            </button>
            <button
              onClick={handleDiscardChanges}
              className="px-4 py-2 rounded-md bg-red-600 text-white hover:bg-red-700 active:scale-[0.98] transition-transform"
            >
              Discard Changes
            </button>
          </div>
        </div>
      </div>
    )
  );

  const latestForKeys = useRef({ selectedFile, unsavedChanges, uploadStatus, savesRunning, handleSave, editsAreHeld, isAsking: false });
  latestForKeys.current = { selectedFile, unsavedChanges, uploadStatus, savesRunning, handleSave, editsAreHeld, isAsking: publishConfirm !== null };

  // Ctrl+S, or Cmd+S on a Mac, does what the Save button of a file does. While the edits are held for
  // the publish there is no such button, and the key writes nothing either.
  //
  // Undo and redo are the page's own, because only they know about a file that was added, replaced or
  // deleted. The text editor has a history too. Two of them would disagree, so this one takes the key
  // first, in the capture phase.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const { selectedFile: file, unsavedChanges: unsaved, uploadStatus: status, savesRunning: running, editsAreHeld: held, isAsking } = latestForKeys.current;
      const redoes = matchesShortcut({ key: 'z', mod: true, shiftKey: true }, event);
      if (redoes || matchesShortcut({ key: 'z', mod: true }, event)) {
        // Outside of the files, a comment for example, a text field keeps its own.
        const field = (event.target as Element | null)?.closest?.('input, textarea');
        if (!held || (field && !field.closest('.monaco-editor, [data-testid="rdf-editor"]'))) return;
        event.preventDefault();
        // The editor would take its own step as well, and report it as something new that was typed.
        event.stopPropagation();
        // What is being published, or asked about, stays as it was listed.
        if (running > 0 || isAsking) return;
        setHeldEdits((prev) => (redoes ? redo(prev) : undo(prev)));
        return;
      }
      if (!isSaveShortcut(event)) return;
      // Also with nothing to save. The browser would offer to save the page as a file.
      event.preventDefault();
      if (held || event.repeat || !file || !isTextFile(file.name) || unsaved[file.path] === undefined || running > 0 || status?.severity === 'info') return;
      void latestForKeys.current.handleSave(file);
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, []);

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
    const versionParam = testsDraft ? '?version=stage' : isStaged ? '' : `?version=${encodeURIComponent(version!)}`;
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
            {isLocked ? 'Nothing can be added here' : 'Drop files to add them'}
          </div>
        </div>
      )}

      {/* A connection that is away for some seconds would sign the person out, and the changes would go with it. */}
      {hasOwnWork && <KeepSession />}
      {hasOwnWork && (!isLoggedIn || connectionStatus === 'disconnected') && (
        <div
          role="alert"
          data-testid="disconnected-with-changes"
          className="fixed left-1/2 top-20 z-[60] w-max max-w-[90vw] -translate-x-1/2 rounded-lg border border-amber-300 bg-amber-50 px-4 py-2 text-sm text-amber-900 shadow-md"
        >
          {isLoggedIn
            ? 'The connection has ended. Your changes are still on this page. Press Reconnect in the account menu to go on.'
            : 'You were signed out. Your changes are still on this page. Log in again to go on.'}
        </div>
      )}

      {/* Header - make it fixed for small screens */}
      <div ref={topBarRef} className="bg-white px-4 py-2 flex justify-between items-center gap-3 sticky top-0 z-20 lg:z-auto border-b border-gray-200">
        <div className="flex items-center gap-2">
          {/* Toggle sidebar button */}
          <button
            onClick={() => setIsSidebarOpen(!isSidebarOpen)}
            className="p-2 rounded-md text-gray-500 hover:bg-gray-100 lg:hidden"
            aria-label="Toggle sidebar"
            aria-expanded={isSidebarOpen}
          >
            <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h16M4 18h16" />
            </svg>
          </button>

          {/* Back button */}
          <button
            onClick={() => leaveEditPage(getBackPath())}
            aria-label={getBackPath().includes('/review') ? 'Back to Review Artifacts' : 'Back to My Artifacts'}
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
        {/* On a phone the panel with the name and the status is closed most of the time. */}
        {artifactInfo && (
          <div className="flex sm:hidden items-center gap-2 min-w-0" data-testid="phone-title">
            <span className="truncate text-sm text-gray-900">{artifactInfo.manifest.name}</span>
            <span className="flex-shrink-0 text-xs bg-blue-100 text-blue-800 px-2 py-1 rounded-full">
              {versionShown}
            </span>
          </div>
        )}
      </div>

      <div className="flex flex-1 overflow-hidden relative lg:w-full">
        {/* Sidebar - update z-index */}
        <div className={`
          ${isSidebarOpen ? 'translate-x-0' : '-translate-x-full lg:translate-x-0'} 
          w-80 bg-gray-50 border-r border-gray-200 flex flex-col 
          fixed lg:relative 
          top-[var(--list-top)] lg:top-0 bottom-0 left-0
          transition-transform duration-300 ease-in-out 
          z-20
          overflow-hidden
        `} style={{ '--list-top': `${listTop}px` } as React.CSSProperties}>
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
                    {versionShown}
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
                <div className="flex flex-col gap-2">
                  {/* A line of its own, also when it is empty. The buttons would move when a message ends,
                      and a click meant for one of them would land on another. */}
                  <div className="min-w-0 min-h-[1.5rem]">
                    {!uploadStatus && renderPublishedNotices()}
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
                  <div className="flex flex-wrap gap-2 lg:justify-end relative z-50">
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
      {renderDiscardConfirmDialog()}
      {renderPublishVersionDialog()}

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
          className="lg:hidden fixed inset-0 top-16 bg-black bg-opacity-50 z-10"
          onClick={() => setIsSidebarOpen(false)}
        />
      )}

      {asksBeforePublish && (
        <UnsavedChangesDialog
          count={0}
          hasWritten
          beforePublish
          onCancel={() => setAsksBeforePublish(false)}
          onDiscard={() => {
            setAsksBeforePublish(false);
            void handlePublish(true);
          }}
        />
      )}
      {pendingLeaveTo !== null && (
        <UnsavedChangesDialog
          count={Object.keys(heldEdits.changes).length}
          hasWritten={hasWritten}
          onCancel={() => setPendingLeaveTo(null)}
          // They are on their way to the server, so nothing can promise that they are thrown away.
          sending={savesRunning === 0 ? undefined : editsAreHeld ? 'published' : 'saved'}
          onDiscard={() => {
            const to = pendingLeaveTo;
            // Clear the buffer BEFORE navigating, so the beforeunload guard does
            // not then fire on the way out and ask a second time for the same
            // decision the user has just made.
            setHeldEdits(discardAll());
            setPendingLeaveTo(null);
            if (to === TO_LOGOUT) void endLogin(logout).then(() => navigate('/'));
            else navigate(to);
          }}
          // PUBLISH, the third option, and it goes through THE SAME confirmation the page's own
          // Publish button opens, carrying where the user was going so a successful publish
          // continues there.
          //
          // IT NO LONGER PUBLISHES DIRECTLY, AND THAT IS A CORRECTION RATHER THAN A PREFERENCE.
          // It used to await a save and navigate on a true result. Publish now returns as soon as
          // the confirmation dialog is OPEN, so awaiting it and navigating would have left the
          // page while the user still had the dialog in front of them, taking the edits with it.
          // The navigation moved to where the publish actually finishes.
          //
          // Offered only when a publish can succeed: it refuses without a signed-in user, so
          // without one the dialog explains that instead of presenting a button that fails on the
          // first click.
          onSave={hasUnsavedEdits && user?.email && pendingLeaveTo !== TO_LOGOUT ? async () => {
            const to = pendingLeaveTo;
            // The leave dialog's question is answered. The publish dialog asks the next one, and
            // two modal dialogs at once is not a choice, it is a stack.
            setPendingLeaveTo(null);
            await handlePublishPressed(to);
          } : undefined}
          saveUnavailableReason={!hasUnsavedEdits ? undefined : !user?.email
            ? 'You are not signed in, so these changes cannot be published from here.'
            : 'To keep them, press Stay, publish them, and log out after that.'}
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
const EditOfOnePerson: React.FC = () => {
  const { artifactId } = useParams<{ artifactId: string }>();
  // The comments of the review tab hold what is under way for each model on their own.
  const commentsHeld = useCommentsHeld();
  // Not made anew for every letter of a comment, which renders this component again.
  const isCommenting = hasTextUnderway(commentsHeld);
  const page = useMemo(() => <Edit key={artifactId} isCommenting={isCommenting} />, [artifactId, isCommenting]);
  return <CommentsHeldContext.Provider value={commentsHeld}>{page}</CommentsHeldContext.Provider>;
};

/**
 * And every person. The page stays through a lost connection and a login that ran out, with the changes on it.
 * When somebody else signs in after that, also in another tab, it starts anew.
 */
const EditPage: React.FC = () => {
  useFollowLogin();
  // A login may come with an id of its own. The person is then in `parent`.
  const personNow: string | undefined = useHyphaStore((state) => state.user?.parent || state.user?.id);
  const people = useRef<{ last?: string; count: number }>({ count: 0 });
  // Nobody signed in is not another person.
  if (personNow && personNow !== people.current.last) {
    if (people.current.last) people.current.count += 1;
    people.current.last = personNow;
  }
  return <EditOfOnePerson key={people.current.count} />;
};

export default EditPage; 