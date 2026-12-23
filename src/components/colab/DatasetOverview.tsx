import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { clickLabelRow } from './shownLabels';
import { useNavigate } from 'react-router-dom';
import { useSharedKernel } from './KernelContext';
import { ImagePreview } from './ImagePreview';
import {
  AnnotationPair,
  DatasetImage,
  DatasetLabelRef,
  LabelTotals,
  LabelUserRef,
  buildAnnotateQuery,
  deleteImageEverywhere,
  discoverLabelsWithStatus,
  formatDatasetDescription,
  getAnnotatedStems,
  annotatedCountOf,
  getLabelTotals,
  getLabelUsers,
  listAnnotationPairs,
  listImages,
  pLimit,
  toAlias,
  withStageRetry,
} from './datasetApi';
import { describeNextStep, visibleImageCount } from './datasetNextStep';
import FlowStepBar from './FlowStepBar';
import { flowStepPath, flowSteps, imagesAnnotatedForAnyLabel, rememberFlowCounts } from './datasetFlow';
import {
  BrokerAccessError,
  BrokerErrorCode,
  BrokerRole,
  DatasetWithRole,
  ImageState,
  SplitDoc,
  SplitSummary,
  createSplit,
  deleteAnnotation,
  forgetRemoteImage,
  getDataset,
  getDatasetIndex,
  getImageUrl,
  LabelExample,
  MAX_LABEL_EXAMPLES,
  describeExampleError,
  markLabelExample,
  unmarkLabelExample,
  getSplit,
  imageSourceRefFor,
  listSplits,
  resetBrokerServiceCache,
  splitDocToSummary,
  syncImageManifest,
  updateSplit,
} from './brokerApi';
import { openImageSource, ImageSourceHandle } from './imageSource';
import { exampleStems, isExample } from './labelExamples';
import ImportRemoteSourceModal from './ImportRemoteSourceModal';
import { resolvePinnedTrainingService } from '../../utils/trainingServicePin';
import { useTrainingCapabilities } from '../../hooks/useTrainingCapabilities';
import { isSmallImageDims, readImageDimensions, SMALL_IMAGE_WARNING_TEXT } from '../../utils/imageSize';
import HintTooltip from '../HintTooltip';
import LabelManager from './LabelManager';
import { hasUnsavedChoices, splitAfterListing, splitContentsKnown, splitPendingText } from '../../utils/splitSelection';
import { showToast } from '../../store/toastStore';
import { heldOutStems, onlyHeldOutLeft, planAutoDistribute } from '../../utils/heldOut';
import LabelOverlayPreview from './LabelOverlayPreview';
import { LABEL_COLOUR_UNCOLOURED, inStoredOrder, labelColoursFor } from './labelColours';
import { isListedBackend, isModelOffered } from '../training/trainingAllowList';
import FinetuneView, { CheckpointSource, ResumableSession } from '../training/FinetuneView';
// ONE NAME FOR THIS ACTION, and it is not this component's to invent. A
// click-through found three ("Train a model", "Fine-tune a model", "Finetune"),
// two of them here. See training/trainingVocabulary.ts.
import {
  SPLIT_CYCLE_HINT,
  SPLIT_LABELS,
  TRAINING_ACTION,
} from '../training/trainingVocabulary';
import {
  canMountLocalFolder,
  describeFolderPickError,
  NO_LOCAL_FOLDER_SUPPORT,
} from '../../utils/localFolderSupport';
import { ExportedCheckpoint, listExportedCheckpoints } from '../../utils/finetuneCheckpoints';
import { buildTrainingModelOptions, supportsInitCheckpoint } from '../../utils/trainingModels';
import AnnotationStatsView from './AnnotationStatsView';
import CopyId from './CopyId';
import KernelStatusPill from './KernelStatusPill';
import { labelProgress } from './labelProgress';
import { stemParts } from './stemLabel';
import LabelSelectDialog from './LabelSelectDialog';
import {
  LOCAL_IMAGE_ACCEPT,
  summariseUploads,
  uploadLocalImages,
} from './uploadLocalImages';
import { useFileDrop } from './fileDrop';
import { hyphaErrorText } from './hyphaErrorText';
import ShareModal from './ShareModal';
import DeleteArtifactModal from './DeleteArtifactModal';
import LoginButton, { hasSavedToken } from '../LoginButton';

export interface DatasetOverviewProps {
  artifactId: string;
  server: any;
  user: any;
  artifactManager: any;
  // A folder handle carried over from CreateDatasetModal via router state
  // (colab-rework-plan.md §11 item 1-2): creation never mounts or uploads
  // anything, so if the user picked a folder there, we mount it lazily here
  // instead of asking them to pick it again.
  initialFolderHandle?: any;
  // Rendered inline in the header row so the Guide button and kernel-status
  // pill sit level with the back button and dataset name instead of a
  // separate header row above (colab-rework-plan.md #14 item 7).
  kernelStatus?: 'idle' | 'busy' | 'starting' | 'error';
  onOpenGuide?: () => void;
  /**
   * Render as the CONFIGURATION view for this label, rather than as the
   * dataset page: NO header and NO Back button, because the host page draws
   * its own breadcrumb and title and owns navigating away. The image list,
   * the label stats and the split builder are what remain.
   *
   * NOTHING IN THIS REPOSITORY PASSES IT YET, and that is the point rather
   * than dead code. It is the seam the TRAINING PAGE mounts this component
   * through, from `src/components/training/Finetune.tsx`, which lands after
   * this. That page passes `finetuneLabel={pendingLabel}` and a guard in its
   * own tree asserts the line, so the seam going away would turn their suite
   * red rather than quietly cost their page its configuration view.
   *
   * Why that page mounts this component instead of reimplementing it: the
   * configuration view needs this file's image list, label stats and split
   * state. Training configuration used to be a toggle in here with no URL of
   * its own, which a review called out against the clause asking for
   * configuration to be its own page; what changes is HOW it is reached, not
   * what it is.
   */
  finetuneLabel?: string | null;
}

// The preview panel is ~360 px tall and at most a few hundred wide, so a
// pyramidal source only ever needs a level around this size. Generous on
// purpose: overshooting costs one pyramid level, undershooting shows a
// visibly soft image on a high-DPI screen.
const PREVIEW_LONG_AXIS_PX = 1024;

// Shown on the remote-image icon and reused by the finetune-view note, so the
// two never say different things about what "remote" costs the user.
const REMOTE_IMAGE_HINT =
  'Remote source. It can be viewed and annotated, but it holds no pixels in this dataset, so it cannot be used for training yet.';

interface ImageRow {
  stem: string;
  name: string;
  format?: string;
  isCloud: boolean;
  // Only meaningful for a cloud row. 'remote' is an imported OME-Zarr source:
  // the dataset references it, holds no pixels for it, and cannot train on it
  // until it is materialised (colab-c-ometiff-design.md §8).
  state?: ImageState;
  // Round-31 follow-up: from the broker's dataset index (annotation-broker
  // 0.8.0+), absent when unreadable/non-PNG or not indexed yet. Never treat
  // absence as "small" -- isSmallImageDims already returns false for 0/undefined.
  width?: number;
  height?: number;
}

// Shared by the action-bar "Annotate" button and LabelManager's inline
// per-row action (colab-rework-plan.md F4a's provisional owner/manager
// entry point) so relocating where annotation starts stays a one-line
// change, per the plan's explicit note that this entry point is provisional.
const navigateToAnnotate = (
  navigate: ReturnType<typeof useNavigate>,
  artifactId: string,
  label: string,
  imageStem?: string,
) => {
  navigate(`/colab/annotate?${buildAnnotateQuery(artifactId, label, imageStem)}`);
};

const formatTimestamp = (ts: string): string => {
  const m = /^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/.exec(ts);
  if (!m) return ts;
  return `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}:${m[6]}`;
};

const Spinner: React.FC<{ className?: string }> = ({ className = 'w-8 h-8 text-purple-600' }) => (
  <svg className={`animate-spin ${className}`} fill="none" viewBox="0 0 24 24">
    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
    <path
      className="opacity-75"
      fill="currentColor"
      d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
    />
  </svg>
);

// F4 (colab-rework-plan.md): the owner/manager dataset overview at
// `/colab/<id>`. Guarded by the broker's role check (annotators/public
// visitors who reach this route directly get a friendly denial card with a
// link into LabelSelectDialog instead of the overview). Images and labels
// are read directly through the artifact-manager (datasetApi.ts) since an
// owner/manager already holds `*`/`rw+` ACL; role, sharing, and label
// creation go through the broker (brokerApi.ts), which is the source of
// truth for those.
const DatasetOverview: React.FC<DatasetOverviewProps> = ({
  artifactId,
  server,
  user,
  artifactManager,
  initialFolderHandle,
  kernelStatus,
  onOpenGuide,
  finetuneLabel,
}) => {
  const navigate = useNavigate();
  const { executeCode, mountDirectory, requestKernel, kernelStatus: sharedKernelStatus } = useSharedKernel();

  const [dataset, setDataset] = useState<DatasetWithRole | null>(null);
  const [datasetMeta, setDatasetMeta] = useState<{ name: string; description: string } | null>(null);
  const [guardError, setGuardError] = useState<string | null>(null);
  const [guardErrorCode, setGuardErrorCode] = useState<BrokerErrorCode | null>(null);
  const [refreshTick, setRefreshTick] = useState(0);
  const handleRefresh = () => setRefreshTick((t) => t + 1);

  // A state-backed callback ref (not useRef) so attaching the node itself
  // triggers the measurement effect below, instead of racing the effect
  // that fires when the description text first arrives from the fetch.
  const [descriptionNode, setDescriptionNode] = useState<HTMLParagraphElement | null>(null);
  const [descExpanded, setDescExpanded] = useState(false);
  const [descTruncated, setDescTruncated] = useState(false);

  // "Try again" on the guard-error screen (colab-rework-plan.md §14b item 2):
  // must not just re-await whatever's cached, since a stale cached service
  // handle is exactly what caused the error in the first place. Drop the
  // cache first so this always resolves a fresh handle before retrying.
  const [retryingGuard, setRetryingGuard] = useState(false);
  const retryGuardLoad = async () => {
    setRetryingGuard(true);
    resetBrokerServiceCache();
    try {
      const d = await getDataset(server, artifactId);
      setDataset(d);
      setGuardError(null);
      setGuardErrorCode(null);
    } catch (err) {
      setGuardError((err as Error).message || 'Access denied.');
      setGuardErrorCode(err instanceof BrokerAccessError ? err.code : 'unknown');
    } finally {
      setRetryingGuard(false);
    }
  };

  // Awaitable variant for ShareModal's Apply flow: fetches the dataset
  // directly and resolves only once `dataset` state actually reflects the
  // change, so the caller can hold off clearing its own pending-change state
  // until the checkbox/list would render the correct value (otherwise there's
  // a window where the stale dataset is still shown alongside a cleared
  // pending value). Also bumps refreshTick so the other refreshTick-keyed
  // effects (labels, images, stats) stay in sync.
  const refreshDatasetNow = async () => {
    const d = await getDataset(server, artifactId);
    setDataset(d);
    setGuardError(null);
    setGuardErrorCode(null);
    setRefreshTick((t) => t + 1);
  };

  const [images, setImages] = useState<DatasetImage[] | null>(null);
  const [selectedStem, setSelectedStem] = useState<string | null>(null);

  // Local-only images: mounted via the kernel but not yet uploaded to the
  // artifact (colab-rework-plan.md §11 items 1-4). dataServiceRef holds the
  // Python-side data-provider service registered by the mount, reused for
  // every subsequent per-image or bulk upload call without re-mounting.
  const dataServiceRef = useRef<any>(null);
  const autoMountedRef = useRef(false);
  const [localImages, setLocalImages] = useState<{ stem: string; format: string }[]>([]);
  const [uploadingStems, setUploadingStems] = useState<Set<string>>(new Set());
  const [mounting, setMounting] = useState(false);
  const [folderMounted, setFolderMounted] = useState(false);
  // Round-31: non-blocking count of picked local images under 256px on a
  // side, from a background dims scan of the mounted folder handle.
  const [smallImageCount, setSmallImageCount] = useState(0);
  // colab-rework-plan.md §14 item 9: a folder picked before the kernel has
  // finished starting is queued here instead of erroring, and mounted
  // automatically once executeCode/mountDirectory become available.
  const pendingMountHandleRef = useRef<any>(null);
  const [waitingForKernel, setWaitingForKernel] = useState(false);
  const openArtifactRef = useRef(artifactId);
  openArtifactRef.current = artifactId;
  /** True only while a file-picker batch is actually uploading. */
  const [pickedUploading, setPickedUploading] = useState(false);
  /** A remote image was linked, and the list that will show it is not read yet. */
  const [linkedUnlisted, setLinkedUnlisted] = useState<string | null>(null);
  /**
   * Images are on their way: a folder is mounting, is queued for the kernel,
   * a picked batch is uploading, or a linked image is about to be listed.
   * While this holds, nothing on the page may say the dataset is empty,
   * because it is about to stop being empty.
   */
  const addingImages = mounting || waitingForKernel || pickedUploading || linkedUnlisted !== null;

  const [labels, setLabels] = useState<DatasetLabelRef[] | null>(null);
  // Whether `labels` came from a file listing that was really read. A refused
  // listing gives no labels, and must not count as the dataset having none.
  const [labelsListed, setLabelsListed] = useState(false);
  const [selectedLabel, setSelectedLabel] = useState(finetuneLabel ?? '');
  // Round 35: lets the images-loading effect below read the current label
  // without depending on it directly, so a label switch alone doesn't
  // re-trigger a full image-list refetch.
  const selectedLabelRef = useRef(selectedLabel);
  useEffect(() => {
    selectedLabelRef.current = selectedLabel;
  }, [selectedLabel]);
  // Labels overlaid on the preview, in the order they were shown (at most
  // MAX_SHOWN_LABELS). `selectedLabel` stays the one the per-label panels
  // follow: the label most recently shown.
  const [shownLabels, setShownLabels] = useState<string[]>([]);
  const shownInitialised = useRef(false);
  // Reads the current list through a ref so the state updates stay outside
  // any updater function (updaters must be pure).
  const shownLabelsRef = useRef(shownLabels);
  shownLabelsRef.current = shownLabels;
  const toggleShownLabel = useCallback((label: string) => {
    const before = { shown: shownLabelsRef.current, selected: selectedLabelRef.current };
    const after = clickLabelRow(before, label);
    if (after.selected !== before.selected) setSelectedLabel(after.selected);
    if (after.shown !== before.shown) {
      shownLabelsRef.current = after.shown;
      setShownLabels(after.shown);
    }
  }, []);
  // Each label's colour comes from the broker's stored label order, exactly
  // as on the annotation page (see labelColours). A label found in the files
  // but not yet in the record (created a moment ago) goes after the listed
  // ones, which is where the record will put it. Null until the record has
  // arrived: a colour guessed without it could belong to another label.
  const labelColours = useMemo(() => {
    const out: Record<string, string | null> = {};
    if (!dataset) {
      for (const l of labels ?? []) out[l.name] = null;
      return out;
    }
    // `labels` is the whole file listing once it has really been read, so a
    // label only the record lists cannot hold one of the eight colours.
    const colours = labelColoursFor(inStoredOrder(dataset.labels ?? [], labels ?? [], labelsListed));
    // A label past the first eight has no colour: grey, as on every page.
    for (const l of labels ?? []) out[l.name] = colours[l.name] ?? LABEL_COLOUR_UNCOLOURED;
    return out;
  }, [dataset, labels, labelsListed]);
  const [labelTotals, setLabelTotals] = useState<Record<string, LabelTotals>>({});
  const [annotatedStems, setAnnotatedStems] = useState<Set<string>>(new Set());
  const [labelStats, setLabelStats] = useState<Record<string, number>>({});
  const [statsLoading, setStatsLoading] = useState(false);

  const [imageUrl, setImageUrl] = useState('');
  // Round 35: whether the raw-image URL fetch for the current selection is
  // in flight. The URL itself is never cleared until the new one resolves
  // (see the effect below), so this only drives an overlay spinner on top
  // of the still-visible previous image, never a blank state.
  const [imageLoading, setImageLoading] = useState(false);
  const [pairs, setPairs] = useState<AnnotationPair[]>([]);
  // Round 35: drives the "Browse annotations" button's spinner while the
  // per-image annotation-availability check is in flight.
  const [pairsLoading, setPairsLoading] = useState(false);
  // Which image the center preview shows while browsing annotations
  // (colab-rework-plan.md §19 item 7): decoupled from browserIndex so
  // clicking the displayed image can flip it back and forth for an A/B
  // comparison without changing position.
  const [previewMode, setPreviewMode] = useState<'raw' | 'annotated'>('raw');
  const [statsViewOpen, setStatsViewOpen] = useState(false);
  // Position 0 is always the raw image; 1..pairs.length step through
  // annotation files newest-first (colab-rework-plan.md §23.3). Reset to 0
  // whenever the selected image or label changes, both handled by the
  // pairs-loading effect below.
  const [browserIndex, setBrowserIndex] = useState(0);
  const [labelUsers, setLabelUsers] = useState<Record<string, LabelUserRef>>({});
  const [annotationUrl, setAnnotationUrl] = useState('');
  // Scroll targets for the left image-file list, so a progress-view row
  // click can scroll the file list to the matching image (§19 item 6,
  // mirroring AnnotationStatsView's own highlightStem scroll-into-view).
  const imageRowRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const [showAnnotateDialog, setShowAnnotateDialog] = useState(false);
  const [showShareModal, setShowShareModal] = useState(false);
  const [showImportRemoteModal, setShowImportRemoteModal] = useState(false);
  const [showDeleteDatasetModal, setShowDeleteDatasetModal] = useState(false);
  // Bumped to ask LabelManager to open its new-label form. See that prop's
  // comment for why it is a counter and not a boolean.
  const [newLabelRequests, setNewLabelRequests] = useState(0);
  const [deleteLabelTarget, setDeleteLabelTarget] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState<{ current: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  // --- Finetune view (colab-rework-plan.md §23.2) ---
  // Reuses `selectedLabel` as the finetune view's active label, so the
  // existing annotatedStems effect (keyed on selectedLabel) doubles as the
  // "images with annotations for this label" filter with no new fetching.
  const [showFinetuneLabelDialog, setShowFinetuneLabelDialog] = useState(false);
  /** True when this component IS the configuration page rather than the dataset page. */
  const configuring = !!finetuneLabel;
  /** Set when the host asked to configure a label this dataset does not have. */
  const [labelMissing, setLabelMissing] = useState(false);

  // Open from the FIRST render, not after an effect: the split and stats
  // effects key off `finetuneViewOpen` and `selectedLabel`, so a frame
  // mounted with the view shut would start the dataset-mode reads and then
  // immediately start the other ones.
  const [finetuneViewOpen, setFinetuneViewOpen] = useState(!!finetuneLabel);

  // FOLLOW THE PROP. The host page takes the label from its URL, so a link
  // straight to another label, or the back button between two of them, has
  // to move the view rather than leaving it on whatever was first mounted.
  useEffect(() => {
    if (!finetuneLabel) return;
    setSelectedLabel(finetuneLabel);
    setFinetuneViewOpen(true);
  }, [finetuneLabel]);

  // Only offer expand/collapse when the (collapsed, single-line) description
  // actually overflows — re-measure whenever the text or view changes.
  useEffect(() => {
    if (finetuneViewOpen || descExpanded || !descriptionNode) return;
    const measure = () => setDescTruncated(descriptionNode.scrollWidth > descriptionNode.clientWidth);
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [datasetMeta?.description, finetuneViewOpen, descExpanded, descriptionNode]);

  // --- Split authoring (broker v0.7.0, colab-rework-plan.md §23.1/§23.4) ---
  // Per-label, named, add-only splits. Lifted up here (rather than local to
  // FinetuneView) because the per-row assignment badges rendered by
  // renderImageRow (left panel) and the split-builder controls (right panel,
  // FinetuneView) both need to read/write the same `assignment` state.
  const [existingSplits, setExistingSplits] = useState<SplitSummary[]>([]);
  const [splitsLoading, setSplitsLoading] = useState(false);
  const [activeSplitName, setActiveSplitName] = useState<string | null>(null);
  // Full doc (train/test membership, annotation_counts, checkpoint) for
  // whichever split is active. `list_splits` only returns compact summaries
  // (no membership arrays), so this is fetched separately via `getSplit`
  // whenever `activeSplitName` changes — reading `.train`/`.test` off a
  // summary object crashes every consumer below (§23.4-era bug, fixed by
  // never letting a compact summary flow into this variable).
  const [activeSplitLoading, setActiveSplitLoading] = useState(false);
  const [newSplitName, setNewSplitName] = useState('default');
  const [trainPercent, setTrainPercent] = useState(80);
  const [assignment, setAssignment] = useState<Record<string, 'train' | 'test' | 'unused'>>({});
  // Read when the split list arrives, so choices made while it loaded count.
  const assignmentRef = useRef(assignment);
  assignmentRef.current = assignment;
  const newSplitNamedRef = useRef(false);
  // Choices belong to the label they were made for: another label has its own
  // annotated images and its own splits.
  useEffect(() => {
    setAssignment({});
    newSplitNamedRef.current = false;
  }, [selectedLabel]);
  const [isSavingSplit, setIsSavingSplit] = useState(false);
  const [splitSaveError, setSplitSaveError] = useState<string | null>(null);
  const [ftModelType, setFtModelType] = useState<string>('vit_t_lm');
  // Which of the three starting points the run uses. See FinetuneView's
  // "Start from" control and the CheckpointSource doc comment there.
  const [ftCheckpointSource, setFtCheckpointSource] = useState<CheckpointSource>('base');
  const [ftResumeSessionId, setFtResumeSessionId] = useState<string | null>(null);
  const [ftExportedCheckpointId, setFtExportedCheckpointId] = useState<string | null>(null);
  const [finishedSessions, setFinishedSessions] = useState<ResumableSession[]>([]);
  const [resumableSessionsLoading, setResumableSessionsLoading] = useState(false);
  const [exportedCheckpoints, setExportedCheckpoints] = useState<ExportedCheckpoint[]>([]);
  const [exportedCheckpointsLoading, setExportedCheckpointsLoading] = useState(false);
  // Which base models the pinned model-finetune replica's GPU can actually
  // fit. Fetched here rather than in FinetuneView because that panel is
  // presentational and has no `server`; see utils/trainingCapabilities.ts for
  // why this must come from the same pinned replica that runs the training.
  const { capabilities: trainingCapabilities, loading: trainingCapabilitiesLoading } =
    useTrainingCapabilities(finetuneViewOpen ? server : null);
  // Only runs of a model this service still trains. Any other would be refused
  // at the start, and shown here under another trainer's name.
  const resumableSessions = useMemo(() => {
    if (!trainingCapabilities) return finishedSessions;
    const models = buildTrainingModelOptions(trainingCapabilities);
    return finishedSessions.filter((s) => !s.model_type || isModelOffered(models, s.model_type));
  }, [finishedSessions, trainingCapabilities]);
  // A cloud image that's a member of some split, blocking delete (§23.4
  // supersedes §20 item 4's "remove from split and delete": splits are
  // add-only now, so there's no clean removal path, only a block).
  const [blockedDeleteInfo, setBlockedDeleteInfo] = useState<{ stem: string; label: string; splitName: string } | null>(null);

  const [activeSplit, setActiveSplit] = useState<SplitDoc | null>(null);

  // --- Role guard ---
  useEffect(() => {
    if (!server || !user) return;
    let active = true;
    (async () => {
      try {
        const d = await getDataset(server, artifactId);
        if (active) {
          setDataset(d);
          setGuardError(null);
          setGuardErrorCode(null);
        }
      } catch (err) {
        if (active) {
          setGuardError((err as Error).message || 'Access denied.');
          setGuardErrorCode(err instanceof BrokerAccessError ? err.code : 'unknown');
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [server, user, artifactId, refreshTick]);

  // --- Manifest name/description for the header (§13 item 1) ---
  useEffect(() => {
    if (!artifactManager) return;
    let active = true;
    (async () => {
      try {
        const artifact = await withStageRetry(() =>
          artifactManager.read({ artifact_id: artifactId, stage: true, _rkwargs: true }),
        );
        if (active) {
          setDatasetMeta({
            name: artifact.manifest?.name ?? toAlias(artifactId),
            description: artifact.manifest?.description ?? '',
          });
        }
      } catch {
        // best-effort; header falls back to the bare alias
      }
    })();
    return () => {
      active = false;
    };
  }, [artifactManager, artifactId]);

  const role: BrokerRole | undefined = dataset?.role;
  const canManage = role === 'owner' || role === 'manager';

  // --- Images ---
  // Round 35: this is the sole trigger for the images-list refresh button's
  // spinner (both the button click and the 30s auto-poll below reuse this
  // same flag). It stays true through two sequential phases -- the file
  // list, then the per-label annotation-availability check -- so the
  // spinner covers the whole duration instead of dropping as soon as the
  // file list resolves while the availability check is still in flight.
  const [imagesLoading, setImagesLoading] = useState(false);
  useEffect(() => {
    if (!canManage) return;
    let active = true;
    setImagesLoading(true);
    (async () => {
      try {
        const imgs = await listImages(artifactManager, artifactId);
        if (!active) return;
        setImages(imgs);
        setLinkedUnlisted(null);
        setSelectedStem((prev) => (prev && imgs.some((i) => i.stem === prev) ? prev : imgs[0]?.stem ?? null));

        const label = selectedLabelRef.current;
        if (label) {
          setStatsLoading(true);
          try {
            const [stems, totals] = await Promise.all([
              getAnnotatedStems(artifactManager, artifactId, label),
              getLabelTotals(artifactManager, artifactId, label),
            ]);
            if (active) {
              setAnnotatedStems(stems);
              setLabelStats(totals.perStemCounts);
            }
          } finally {
            if (active) setStatsLoading(false);
          }
        }
      } catch (err) {
        if (active) setError((err as Error).message || 'Failed to load images.');
      } finally {
        if (active) {
          setImagesLoading(false);
          setLinkedUnlisted(null);
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [artifactManager, artifactId, canManage, refreshTick]);

  // Round-31 follow-up: per-image dims from the broker's dataset index,
  // keyed by stem, for the small-image list badge. Best-effort -- a missing
  // or failed fetch just means no row gets a badge, not an error banner.
  const [imageDims, setImageDims] = useState<Record<string, { width?: number; height?: number }>>({});
  // Each label's EXAMPLES (broker 0.14.0+), from the same index read. A broker
  // without them answers labels with no `examples`, which reads as none.
  const [labelExamples, setLabelExamples] = useState<Record<string, LabelExample[]>>({});
  useEffect(() => {
    if (!server || !canManage) return;
    let active = true;
    (async () => {
      try {
        const idx = await getDatasetIndex(server, artifactId);
        if (!active) return;
        const dims: Record<string, { width?: number; height?: number }> = {};
        for (const img of idx.images) {
          if (img.width !== undefined || img.height !== undefined) {
            dims[img.stem] = { width: img.width, height: img.height };
          }
        }
        setImageDims(dims);
        setLabelExamples(
          Object.fromEntries((idx.labels ?? []).map((l) => [l.name, Array.isArray(l.examples) ? l.examples : []])),
        );
      } catch {
        // Advisory only.
      }
    })();
    return () => {
      active = false;
    };
  }, [server, artifactId, canManage, refreshTick]);

  // --- Splits for the finetune view's active label (broker v0.7.0) ---
  const [splitsRefreshTick, setSplitsRefreshTick] = useState(0);
  useEffect(() => {
    if (!canManage || !finetuneViewOpen || !selectedLabel) {
      setExistingSplits([]);
      setActiveSplitName(null);
      return;
    }
    let active = true;
    setSplitsLoading(true);
    (async () => {
      try {
        const found = await listSplits(server, artifactId, selectedLabel);
        if (!active) return;
        setExistingSplits(found);
        setActiveSplitName((prev) => splitAfterListing(prev, found, assignmentRef.current, newSplitNamedRef.current));
      } catch (err) {
        if (active) setSplitSaveError(hyphaErrorText(err, 'Failed to load splits.'));
      } finally {
        if (active) setSplitsLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [server, artifactId, canManage, finetuneViewOpen, selectedLabel, splitsRefreshTick]);

  // Full doc for the active split, fetched separately from the compact
  // `existingSplits` summaries above (broker v0.7.0 `list_splits` never
  // returns `train`/`test` membership).
  useEffect(() => {
    if (!canManage || !finetuneViewOpen || !selectedLabel || !activeSplitName) {
      setActiveSplit(null);
      return;
    }
    let active = true;
    setActiveSplitLoading(true);
    (async () => {
      try {
        const doc = await getSplit(server, artifactId, selectedLabel, activeSplitName);
        if (active) setActiveSplit(doc);
      } catch (err) {
        if (active) setSplitSaveError(hyphaErrorText(err, 'Failed to load split.'));
      } finally {
        if (active) setActiveSplitLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [server, artifactId, canManage, finetuneViewOpen, selectedLabel, activeSplitName]);

  // A split that has already been trained defaults to continuing from its own
  // run, which is what "train some more on this split" means. Still only a
  // default: the picker can switch back to the base model. Skipped when that
  // run is not on the pinned replica, since resume_session_id would not find
  // it there.
  const splitRun = activeSplit?.checkpoint?.session_id ?? null;
  const splitRunOffered = !!splitRun && resumableSessions.some((s) => s.session_id === splitRun);
  useEffect(() => {
    if (splitRunOffered) {
      setFtResumeSessionId(splitRun);
      setFtCheckpointSource('session');
      return;
    }
    setFtResumeSessionId(null);
    setFtCheckpointSource((prev) => (prev === 'session' ? 'base' : prev));
  }, [activeSplit, splitRun, splitRunOffered]);

  // A run picked by hand can leave the list, when the service turns out not to
  // train its model. The picker would then show another run than the one it
  // holds, so the choice goes back to the base model.
  const pickedRunGone =
    ftResumeSessionId !== null && !resumableSessions.some((s) => s.session_id === ftResumeSessionId);
  useEffect(() => {
    if (!pickedRunGone) return;
    setFtResumeSessionId(null);
    setFtCheckpointSource((prev) => (prev === 'session' ? 'base' : prev));
  }, [pickedRunGone]);

  // Switching source picks that source's newest entry, so the select and the
  // Continue button are never left pointing at nothing.
  const handleCheckpointSourceChange = (next: CheckpointSource) => {
    setFtCheckpointSource(next);
    if (next === 'session' && !ftResumeSessionId) {
      setFtResumeSessionId(resumableSessions[0]?.session_id ?? null);
    }
    if (next === 'exported' && !ftExportedCheckpointId) {
      setFtExportedCheckpointId(exportedCheckpoints[0]?.artifactId ?? null);
    }
  };

  // --- Checkpoints the user can continue training from ---
  // Only the pinned replica's own finished sessions qualify: `resume_session_id`
  // resolves against that worker's local disk, so a run from another replica is
  // not reachable no matter what its id says. Failure is silent on purpose,
  // "Base model" stays available and is the common case.
  useEffect(() => {
    if (!canManage || !finetuneViewOpen || !server) {
      setFinishedSessions([]);
      return;
    }
    let active = true;
    setResumableSessionsLoading(true);
    (async () => {
      try {
        const svc = await resolvePinnedTrainingService(server);
        const all = await svc.list_training_sessions({ _rkwargs: true });
        if (!active) return;
        const mine = Object.values(all || {})
          .filter((s: any) => s?.checkpoint_available && s?.status === 'COMPLETED' && isListedBackend(s?.backend))
          .sort((a: any, b: any) => (b?.end_time ?? 0) - (a?.end_time ?? 0)) as ResumableSession[];
        setFinishedSessions(mine);
      } catch (err) {
        if (active) {
          console.warn('[DatasetOverview] Could not list resumable checkpoints:', err);
          setFinishedSessions([]);
        }
      } finally {
        if (active) setResumableSessionsLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [server, canManage, finetuneViewOpen]);

  // The durable counterpart to the sessions above: models the user exported to
  // bioimage.io that carry resumable weights. Only asked for once the trainer
  // is known to accept `init_checkpoint`, since the listing walks the whole
  // collection's staged children (staged artifacts are not server-side
  // indexed, so there is no cheaper query) and there is no point paying for
  // that when the answer cannot be used.
  useEffect(() => {
    if (!canManage || !finetuneViewOpen || !artifactManager || !user) {
      setExportedCheckpoints([]);
      return;
    }
    if (!supportsInitCheckpoint(trainingCapabilities)) {
      setExportedCheckpoints([]);
      return;
    }
    let active = true;
    setExportedCheckpointsLoading(true);
    (async () => {
      try {
        const found = await listExportedCheckpoints(artifactManager, user);
        // Only those whose trainer this page offers and this service has.
        const models = buildTrainingModelOptions(trainingCapabilities);
        if (active) setExportedCheckpoints(found.filter((c) => isModelOffered(models, c.modelType)));
      } catch (err) {
        if (active) {
          console.warn('[DatasetOverview] Could not list exported checkpoints:', err);
          setExportedCheckpoints([]);
        }
      } finally {
        if (active) setExportedCheckpointsLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [artifactManager, user, canManage, finetuneViewOpen, trainingCapabilities]);

  // --- Labels + per-label annotated counts ---
  const reloadLabels = useCallback(async () => {
    try {
      const { labels: found, listed } = await discoverLabelsWithStatus(artifactManager, artifactId);
      setLabels(found);
      setLabelsListed(listed);
      // IN CONFIGURATION MODE THERE IS NO FALLBACK. The dataset page may
      // sensibly drop to the first label when the selected one disappears,
      // because the user is browsing. The configuration view is addressed
      // BY label from the host's URL, so falling back silently configures a
      // different one: the breadcrumb still says `nuclei`, the split
      // builder is editing `cells`, the follow-the-prop effect does not
      // fire again because the prop never changed, and a user can save a
      // split or start a run against the wrong label. A review caught this.
      // Keep the requested label and let the view say it is not there.
      setSelectedLabel((prev) => {
        if (configuring) return finetuneLabel as string;
        return prev && found.some((l) => l.name === prev) ? prev : found[0]?.name ?? '';
      });
      setLabelMissing(configuring && !found.some((l) => l.name === finetuneLabel));
      // Drop shown labels that no longer exist, and on the first load show the
      // label the page opened on, so the preview starts with an overlay.
      // Decided OUTSIDE the updater: an updater must be pure (React may call it
      // twice), and flipping the ref inside it made the second call drop the
      // label the first one had just shown.
      const initialise = !shownInitialised.current && found.length > 0;
      if (initialise) shownInitialised.current = true;
      const first = configuring
        ? (finetuneLabel as string)
        : found.some((l) => l.name === selectedLabelRef.current)
          ? selectedLabelRef.current
          : found[0]?.name;
      setShownLabels((prev) => {
        const kept = prev.filter((l) => found.some((f) => f.name === l));
        return initialise && kept.length === 0 && first ? [first] : kept;
      });

      const limit = pLimit(4);
      await Promise.all(
        found.map((l) =>
          limit(async () => {
            try {
              const totals = await getLabelTotals(artifactManager, artifactId, l.name);
              setLabelTotals((prev) => ({ ...prev, [l.name]: totals }));
            } catch {
              // best-effort count
            }
          }),
        ),
      );
    } catch (err) {
      setError((err as Error).message || 'Failed to load labels.');
    }
    // `configuring` and `finetuneLabel` are read inside, so they belong
    // here: without them this callback keeps the values it was created
    // with, and a host that changes the label would get the no-fallback
    // decision made against the previous one.
  }, [artifactManager, artifactId, configuring, finetuneLabel]);

  // A label created or deleted here changes the broker's label order, which
  // is what every label's colour is derived from, so the record is re-read
  // with the files. A failed read keeps the order already shown.
  const reloadLabelsAndOrder = useCallback(() => {
    reloadLabels();
    if (!server) return;
    getDataset(server, artifactId)
      .then((d) => setDataset(d))
      .catch((err) => console.warn('[DatasetOverview] Could not re-read the label order:', err));
  }, [reloadLabels, server, artifactId]);

  useEffect(() => {
    if (!canManage) return;
    reloadLabels();
  }, [canManage, refreshTick, reloadLabels]);

  // Sort by percentage-of-images-annotated desc, then total annotations desc
  // (colab-rework-plan.md §13 item 5), so the labels closest to done float
  // to the top of the Labels box.
  const totalImages = images?.length ?? 0;

  /**
   * The one thing this dataset needs next, and the reason for it.
   *
   * Every input is `null` while its call is still out, NOT 0. `totalImages`
   * above cannot be reused here for exactly that reason: its `?? 0` is right
   * for a percentage and wrong for a decision, because it would say "this
   * dataset has no images" during the first paint of a dataset with 86 of
   * them, and the primary button would then change under the user's cursor.
   *
   * The rule itself is in `datasetNextStep.ts`, deliberately apart from this
   * file, so the ordering can be read and changed without touching a layout.
   */
  const nextStep = useMemo(
    () =>
      describeNextStep({
        role: role ?? 'none',
        // Both lists, via the rule module, so the question this page asks can
        // be read and tested without mounting a folder.
        imageCount: visibleImageCount(images, localImages),
        labelCount: labels === null ? null : labels.length,
        collaboratorCount: dataset
          ? (dataset.managers?.length ?? 0) + (dataset.annotators?.length ?? 0)
          : null,
        // Scoped to the selected label, like every other count on this page.
        // Absent until that label's totals have arrived, which is a different
        // state from "this label has nothing annotated".
        annotatedCount: selectedLabel ? annotatedCountOf(labelTotals[selectedLabel]) : null,
        // Without this the strip told an owner mid-mount that the dataset was empty.
        addingImages,
      }),
    [role, images, localImages, labels, dataset, selectedLabel, labelTotals, addingImages],
  );

  // The step bar. This page is Data until the dataset has images, then Labels.
  const flowStepsHere = useMemo(() => {
    const imageCount = visibleImageCount(images, localImages);
    return flowSteps({
      here: imageCount === 0 ? 'data' : 'labels',
      imageCount,
      labelCount: labels === null ? null : labels.length,
      annotatedCount: imagesAnnotatedForAnyLabel(labels, labelTotals),
      // Not known here without walking the training runs; null never locks.
      hasFinishedRun: null,
    });
  }, [images, localImages, labels, labelTotals]);
  // Kept for the training pages of this dataset, which show the same bar but
  // do not load the counts (see rememberFlowCounts). Only measured values are
  // written, never a count still loading.
  useEffect(() => {
    rememberFlowCounts(toAlias(artifactId), {
      imageCount: visibleImageCount(images, localImages),
      labelCount: labels === null ? null : labels.length,
      annotatedCount: imagesAnnotatedForAnyLabel(labels, labelTotals),
    });
  }, [artifactId, images, localImages, labels, labelTotals]);
  // The step bar's Data and Labels steps scroll to their section and flash
  // it for a moment, so a click on a step for this page visibly does
  // something.
  const imagesPanelRef = useRef<HTMLDivElement | null>(null);
  const labelsPanelRef = useRef<HTMLDivElement | null>(null);
  const [flashSection, setFlashSection] = useState<'data' | 'labels' | null>(null);
  const flashTimer = useRef<number | null>(null);
  const revealSection = useCallback((section: 'data' | 'labels') => {
    const el = section === 'data' ? imagesPanelRef.current : labelsPanelRef.current;
    if (!el) return;
    const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    setFlashSection(section);
    if (flashTimer.current) window.clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlashSection(null), 900);
  }, []);
  useEffect(() => () => {
    if (flashTimer.current) window.clearTimeout(flashTimer.current);
  }, []);
  const flowIds = useMemo(
    () => ({ artifactId, alias: toAlias(artifactId), annotateQuery: (l: string) => buildAnnotateQuery(artifactId, l) }),
    [artifactId],
  );
  const flowFirstLabel = selectedLabel || labels?.[0]?.name || null;

  // The label list is in the broker's stored order, the order the colours and
  // the annotate page's number keys follow, so a label's place in the list is
  // its key. Before the record has arrived the files' order is kept. Labels
  // the record does not list go last, by name, as their colours do.
  const sortedLabels = useMemo(() => {
    if (!labels) return [];
    if (!dataset) return labels;
    const position = new Map(
      inStoredOrder(dataset.labels ?? [], labels).map((l, i) => [l.name, i] as const),
    );
    return [...labels].sort((a, b) => (position.get(a.name) ?? 0) - (position.get(b.name) ?? 0));
  }, [labels, dataset]);

  // --- Annotated stems + stats for the selected label ---
  // Round 35: no longer keyed on refreshTick -- a manual/auto refresh's
  // annotation-availability check is handled sequentially inside the images
  // effect above (file list first, this check second). This effect now only
  // reacts to the user actually switching labels.
  useEffect(() => {
    if (!canManage || !selectedLabel) {
      setAnnotatedStems(new Set());
      setLabelStats({});
      return;
    }
    let active = true;
    setStatsLoading(true);
    (async () => {
      try {
        const [stems, totals] = await Promise.all([
          getAnnotatedStems(artifactManager, artifactId, selectedLabel),
          getLabelTotals(artifactManager, artifactId, selectedLabel),
        ]);
        if (active) {
          setAnnotatedStems(stems);
          setLabelStats(totals.perStemCounts);
        }
      } catch {
        // best-effort
      } finally {
        if (active) setStatsLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [artifactManager, artifactId, selectedLabel, canManage]);

  // On label switch, the preview reverts to the raw image rather than
  // staying on the previous label's annotation overlay (§19 item 5).
  useEffect(() => {
    setPreviewMode('raw');
  }, [selectedLabel]);

  // Bidirectional scroll sync with the annotation-progress view (§19 item
  // 6): AnnotationStatsView already scrolls to `highlightStem` on its own
  // rows; this mirrors that behavior for the file list, so a progress-row
  // click (which calls setSelectedStem) scrolls the file list too, not just
  // the other way around.
  useEffect(() => {
    if (selectedStem) {
      imageRowRefs.current[selectedStem]?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [selectedStem]);

  // --- Local folder re-enumeration on Refresh (colab-rework-plan.md §15
  // item 4): mountLocalFolder only lists local files once at mount time, so
  // the Refresh button re-scans the already-mounted folder too, matching the
  // same cloud-stem filter used there, instead of only refetching remote
  // state.
  useEffect(() => {
    if (!dataServiceRef.current) return;
    let active = true;
    (async () => {
      try {
        const localList: Array<{ stem: string; format: string }> = await dataServiceRef.current.list_local_images();
        if (!active) return;
        const cloudStems = new Set((images ?? []).map((i) => i.stem));
        setLocalImages(localList.filter((l) => !cloudStems.has(l.stem)));
      } catch {
        // best-effort; a failed local re-scan shouldn't block the remote refresh
      }
    })();
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshTick]);

  // --- 30s periodic remote sync (colab-rework-plan.md §15 item 5): re-poll
  // images/ and the selected label folder only (not a full index refetch),
  // diffing against current state so a quiet dataset produces no re-renders.
  // This is what lets a teammate's save show up here within ~30s without a
  // manual refresh.
  useEffect(() => {
    if (!canManage || !artifactManager) return;
    const id = setInterval(async () => {
      // Round 35: the refresh button should spin through an auto-poll cycle
      // exactly like a manual refresh, file list first, then the
      // annotation-availability check, same as the images effect above.
      setImagesLoading(true);
      try {
        const imgs = await listImages(artifactManager, artifactId);
        setImages((prev) => {
          // Keyed on state too, not just the stem: materialising a remote
          // image keeps its stem and only flips its state, and that has to
          // reach the row.
          const key = (list: DatasetImage[]) => list.map((i) => `${i.stem}:${i.state}`).sort().join(',');
          const prevKey = key(prev ?? []);
          const nextKey = key(imgs);
          return prevKey === nextKey ? prev : imgs;
        });

        if (selectedLabel) {
          setStatsLoading(true);
          try {
            const [stems, totals] = await Promise.all([
              getAnnotatedStems(artifactManager, artifactId, selectedLabel),
              getLabelTotals(artifactManager, artifactId, selectedLabel),
            ]);
            setAnnotatedStems((prev) => {
              const prevKey = [...prev].sort().join(',');
              const nextKey = [...stems].sort().join(',');
              return prevKey === nextKey ? prev : stems;
            });
            setLabelStats((prev) => (JSON.stringify(prev) === JSON.stringify(totals.perStemCounts) ? prev : totals.perStemCounts));
          } finally {
            setStatsLoading(false);
          }
        }
      } catch {
        // silent -- a transient poll failure just waits for the next tick
      } finally {
        setImagesLoading(false);
      }
    }, 30_000);
    return () => clearInterval(id);
  }, [canManage, artifactManager, artifactId, selectedLabel]);

  // --- Annotation pairs for the selected image + label, newest first ---
  useEffect(() => {
    if (!canManage || !selectedStem || !selectedLabel) {
      setPairs([]);
      setBrowserIndex(0);
      setPairsLoading(false);
      return;
    }
    let active = true;
    setPairsLoading(true);
    (async () => {
      try {
        const [found, users] = await Promise.all([
          listAnnotationPairs(artifactManager, artifactId, selectedLabel, selectedStem),
          getLabelUsers(artifactManager, artifactId, selectedLabel),
        ]);
        if (!active) return;
        setPairs(found);
        setBrowserIndex(0);
        setLabelUsers(users);
      } catch {
        if (active) setPairs([]);
      } finally {
        if (active) setPairsLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [artifactManager, artifactId, selectedStem, selectedLabel, canManage, refreshTick]);

  // --- Raw image URL for the selected image ---
  // `imageUrl` is left holding the previous selection's URL while a new fetch
  // is in flight (only cleared on a real miss/error) purely so a fetch that
  // resolves after the user has already switched away doesn't need extra
  // bookkeeping to ignore it. Round 35b: `ImagePreview` itself never renders
  // this stale value while `imageLoading` is true, so the display always
  // shows the loading placeholder rather than the outgoing image.
  useEffect(() => {
    if (!canManage || !selectedStem || !images) {
      setImageUrl('');
      setImageLoading(false);
      return;
    }
    const image = images.find((i) => i.stem === selectedStem);
    if (!image) {
      setImageUrl('');
      setImageLoading(false);
      return;
    }
    let active = true;
    // The handle owns the object URL that `<img src>` ends up pointing at for
    // a non-browser format, so it lives until this effect is torn down.
    let source: ImageSourceHandle | null = null;
    setImageLoading(true);
    (async () => {
      try {
        // A remote image has no file to presign, so the broker answers where
        // to read it from instead. Everything after that is the same seam.
        const ref =
          image.state === 'remote'
            ? imageSourceRefFor(await getImageUrl(server, artifactId, image.stem))
            : await withStageRetry(() =>
                artifactManager.get_file({
                  artifact_id: artifactId,
                  file_path: image.path ?? `images/${image.name}`,
                  stage: true,
                  _rkwargs: true,
                }),
              );
        // A PNG comes straight back out as `url`; only a format the <img> tag
        // can't read pays for a rasterised object URL here.
        const opened = await openImageSource(ref);
        if (!active) {
          opened.close();
          return;
        }
        source = opened;
        // This is a preview pane, so a pyramidal source renders a level sized
        // for it rather than its full-resolution base, which for a remote
        // store can be far larger than anything the panel could show.
        setImageUrl(await opened.displayUrl(PREVIEW_LONG_AXIS_PX));
      } catch {
        if (active) setImageUrl('');
      } finally {
        if (active) setImageLoading(false);
      }
    })();
    return () => {
      active = false;
      source?.close();
    };
  }, [server, artifactManager, artifactId, selectedStem, images, canManage]);

  // --- Mask URL for the currently browsed annotation pair ---
  // browserIndex 0 has no pair (it's the raw image); 1..pairs.length map to
  // pairs[0..pairs.length-1] (colab-rework-plan.md §23.3).
  const currentPair = browserIndex > 0 ? pairs[browserIndex - 1] ?? null : null;

  // The preview follows position: raw at 0, the annotation overlay
  // elsewhere. Hold-to-compare (onHoldChange below) can still flip it
  // momentarily without moving position.
  useEffect(() => {
    setPreviewMode(browserIndex === 0 ? 'raw' : 'annotated');
  }, [browserIndex]);

  useEffect(() => {
    if (!currentPair) {
      setAnnotationUrl('');
      return;
    }
    let active = true;
    (async () => {
      try {
        const url = await withStageRetry(() =>
          artifactManager.get_file({
            artifact_id: artifactId,
            file_path: currentPair.pngPath,
            stage: true,
            _rkwargs: true,
          }),
        );
        if (active) setAnnotationUrl(url);
      } catch {
        if (active) setAnnotationUrl('');
      }
    })();
    return () => {
      active = false;
    };
  }, [artifactManager, artifactId, currentPair]);

  const isOwnPair = !!(currentPair && user?.id && labelUsers[currentPair.userFolder]?.id === user.id);
  const canDeletePair = canManage || isOwnPair;

  const [isDeletingPair, setIsDeletingPair] = useState(false);
  // Asked inline, beside the button, not in a browser popup: the question
  // and any failure sit next to the annotation they are about.
  const [confirmingPairDelete, setConfirmingPairDelete] = useState(false);
  const [pairDeleteError, setPairDeleteError] = useState<string | null>(null);
  useEffect(() => {
    setConfirmingPairDelete(false);
    setPairDeleteError(null);
  }, [currentPair]);

  const handleDeletePair = useCallback(async () => {
    if (!currentPair || !selectedLabel) return;
    setPairDeleteError(null);
    setIsDeletingPair(true);
    try {
      await deleteAnnotation(
        server,
        artifactId,
        selectedLabel,
        currentPair.userFolder,
        currentPair.stem,
        currentPair.timestamp,
      );
      setConfirmingPairDelete(false);
      handleRefresh();
      showToast('Annotation deleted');
    } catch (err) {
      setPairDeleteError((err as Error).message || 'Could not delete the annotation.');
    } finally {
      setIsDeletingPair(false);
    }
  }, [server, artifactId, selectedLabel, currentPair]);

  // --- Examples: the owner marks a saved annotation as showing what the
  // label means. Annotators see it when they pick the label.
  const currentExamples = selectedLabel ? labelExamples[selectedLabel] ?? [] : [];
  const currentPairIsExample = !!currentPair && isExample(currentPair, currentExamples);
  const examplesFull = currentExamples.length >= MAX_LABEL_EXAMPLES;
  const [exampleBusy, setExampleBusy] = useState(false);
  const [exampleError, setExampleError] = useState<string | null>(null);
  useEffect(() => setExampleError(null), [currentPair, selectedLabel]);
  const handleToggleExample = useCallback(async () => {
    if (!currentPair || !selectedLabel) return;
    const target = {
      label: selectedLabel,
      userFolder: currentPair.userFolder,
      stem: currentPair.stem,
      timestamp: currentPair.timestamp,
    };
    setExampleBusy(true);
    setExampleError(null);
    try {
      const res = currentPairIsExample
        ? await unmarkLabelExample(server, artifactId, target)
        : await markLabelExample(server, artifactId, target);
      setLabelExamples((prev) => ({ ...prev, [selectedLabel]: res.examples ?? [] }));
    } catch (err) {
      setExampleError(describeExampleError(err));
    } finally {
      setExampleBusy(false);
    }
  }, [server, artifactId, selectedLabel, currentPair, currentPairIsExample]);

  // Round-31: dims are free client-side from a picked FileSystemDirectoryHandle
  // (no Python/Pyodide round trip needed), so this scans in the background
  // whenever a folder is mounted and just counts how many images are under
  // the 256px floor. Non-blocking by design, runs alongside mountLocalFolder
  // rather than gating it.
  const scanFolderForSmallImages = useCallback(async (dirHandle: any) => {
    let small = 0;
    try {
      for await (const entry of dirHandle.values()) {
        if (entry.kind !== 'file') continue;
        const ext = entry.name.slice(entry.name.lastIndexOf('.')).toLowerCase();
        if (!['.png', '.jpg', '.jpeg', '.tif', '.tiff'].includes(ext)) continue;
        const file = await entry.getFile();
        const dims = await readImageDimensions(file);
        if (dims && isSmallImageDims(dims.width, dims.height)) small += 1;
      }
    } catch {
      // Advisory scan only, ignore failures.
    }
    setSmallImageCount(small);
  }, []);

  // colab-rework-plan.md §11 item 2: mounting a folder never uploads
  // anything by itself, it only registers the Python data-provider service
  // (reused by uploadSingleImage/handleUploadAll below) and lists which
  // local images are not yet in the cloud `images/` folder.
  const mountLocalFolder = useCallback(
    async (dirHandle: any) => {
      if (!executeCode || !mountDirectory) {
        pendingMountHandleRef.current = dirHandle;
        setWaitingForKernel(true);
        requestKernel();
        return;
      }
      setMounting(true);
      setSmallImageCount(0);
      scanFolderForSmallImages(dirHandle);
      try {
        let token = localStorage.getItem('token') || '';
        if (!token && typeof server?.generateToken === 'function') {
          token = await server.generateToken();
        }
        if (!token) throw new Error('Authentication token missing. Please log in again.');

        const runCode = async (code: string) => {
          let failed = false;
          let message = '';
          await executeCode(code, {
            onOutput: (output: any) => {
              if (output.type === 'error') {
                failed = true;
                message = output.content || output.short_content || 'Unknown Python error';
              }
            },
          });
          if (failed) throw new Error(message);
        };

        await runCode(`
import micropip
await micropip.install(['numpy', 'Pillow', 'hypha-rpc', 'tifffile==2024.7.24'])
print("Packages installed", end='')
`);

        const serviceCode = await (await fetch(`${process.env.PUBLIC_URL}/colab_service.py`)).text();
        await runCode(serviceCode);

        const mounted = await mountDirectory('/mnt', dirHandle);
        if (!mounted) throw new Error('Failed to mount the local folder.');

        const alias = artifactId.split('/').slice(1).join('/');
        const clientId = `colab-client-${Date.now()}`;
        const serviceId = `data-provider-${Date.now()}`;

        await runCode(`
service_info = await register_service(
    server_url=${JSON.stringify(server.config.publicBaseUrl)},
    token=${JSON.stringify(token)},
    name=${JSON.stringify(alias)},
    description="",
    artifact_alias=${JSON.stringify(alias)},
    images_path="/mnt",
    client_id=${JSON.stringify(clientId)},
    service_id=${JSON.stringify(serviceId)},
    user_id=${JSON.stringify(user?.id || '')},
    user_email=${JSON.stringify(user?.email || '')}
)
print("Service registered successfully", end='')
`);

        const fullServiceId = `${server.config.workspace}/${clientId}:${serviceId}`;
        const dataService = await server.getService(fullServiceId);
        await dataService.create_dataset();

        const localList: Array<{ stem: string; format: string }> = await dataService.list_local_images();
        const cloudStems = new Set((images ?? []).map((i) => i.stem));
        dataServiceRef.current = dataService;
        setLocalImages(localList.filter((l) => !cloudStems.has(l.stem)));
        setFolderMounted(true);
      } catch (err) {
        setError((err as Error).message || 'Failed to mount local folder.');
      } finally {
        setMounting(false);
      }
    },
    [executeCode, mountDirectory, requestKernel, server, user, artifactId, images, scanFolderForSmallImages],
  );

  // Completes a mount that was queued in mountLocalFolder because the kernel
  // wasn't ready yet (colab-rework-plan.md §14 item 9).
  useEffect(() => {
    if (!waitingForKernel || !executeCode || !mountDirectory || !pendingMountHandleRef.current) return;
    const handle = pendingMountHandleRef.current;
    pendingMountHandleRef.current = null;
    setWaitingForKernel(false);
    mountLocalFolder(handle);
  }, [waitingForKernel, executeCode, mountDirectory, mountLocalFolder]);

  // Python did not start, so the folder will never be read. This also covers a
  // folder picked after that: the wait begins and ends here.
  useEffect(() => {
    if (!waitingForKernel || sharedKernelStatus !== 'error') return;
    pendingMountHandleRef.current = null;
    setWaitingForKernel(false);
    setError('Could not read the folder, because Python did not start. Reload the page to try again.');
  }, [waitingForKernel, sharedKernelStatus]);

  /** The hidden `<input type="file">` the mount button opens where mounting cannot work. */
  const filePickerRef = useRef<HTMLInputElement | null>(null);
  /**
   * The folder picker, which is a SECOND input rather than a flag on the
   * first: `webkitdirectory` changes what the dialog offers, so one input
   * cannot be both.
   */
  const folderPickerRef = useRef<HTMLInputElement | null>(null);
  /**
   * The last picker batch's summary, which STAYS on screen after it finishes.
   *
   * Deliberately NOT what disables the button. A review measured the first
   * version doing exactly that: the summary was set and never cleared, so
   * "Add images" stayed disabled and a user could add one batch per page
   * load. The status a reader keeps and the state a control is gated on are
   * two different things and must not be one variable.
   */
  const [pickedUpload, setPickedUpload] = useState<string | null>(null);
  // `pickedUploading`, true only while a picker batch is actually in flight,
  // is declared beside `waitingForKernel` near the top: the next-step strip
  // reads it during render, long before this point.

  /**
   * Upload the files the user picked, through the broker's presigned PUT.
   *
   * This is the whole of the non-Chromium route. It starts no kernel and
   * mounts nothing: the bytes go straight from the browser to storage, and
   * the dataset's ordinary listing reconciliation turns each object into a
   * `local` image, exactly as it does for one uploaded through a mount.
   */
  const handlePickedFiles = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files || []);
    // Cleared immediately so picking the SAME file twice still fires a change
    // event. Without this a failed upload could not be retried from the
    // picker at all.
    event.target.value = '';
    await uploadFiles(files);
  };

  /** The picker and a drop on the page upload the same way. */
  const uploadFiles = async (files: File[]) => {
    if (files.length === 0) return;
    setError(null);
    setPickedUploading(true);
    setPickedUpload(`Uploading 0 of ${files.length}...`);
    try {
      const outcomes = await uploadLocalImages({
        server,
        artifactId,
        files,
        onProgress: (done, total) => setPickedUpload(`Uploading ${done} of ${total}...`),
      });
      setPickedUpload(summariseUploads(outcomes));
      // Only the failures and the skips need naming individually; the counts
      // are in the summary.
      const bad = outcomes.filter((o) => o.status === 'failed' || o.status === 'skipped');
      if (bad.length > 0) {
        setError(bad.map((o) => `${o.filename}: ${(o as any).reason}`).join('\n'));
      }
      // Read the new list BEFORE the batch counts as finished. Otherwise
      // `pickedUploading` drops while `images` is still the old empty list,
      // and the page says the dataset has no images for the length of one
      // listing round trip, just before they appear. A failed read here is
      // not an upload failure: the refresh below lists again.
      try {
        const imgs = await listImages(artifactManager, artifactId);
        // Another dataset may be open by now.
        if (openArtifactRef.current === artifactId) {
          setImages(imgs);
          setSelectedStem((prev) => (prev && imgs.some((i) => i.stem === prev) ? prev : imgs[0]?.stem ?? null));
        }
      } catch {
        // The refresh below retries.
      }
      // The images list is keyed off `refreshTick`, so bumping it also
      // refreshes the per-label annotation state for the new images.
      setRefreshTick((t) => t + 1);
    } catch (err) {
      setPickedUpload(null);
      setError((err as Error).message || 'Could not upload those images.');
    } finally {
      // ALWAYS, so a failure cannot leave the button disabled for ever. That
      // is the shape of the defect this flag was split out to fix.
      setPickedUploading(false);
    }
  };

  // Images or a folder dropped anywhere on the page are added like "Add
  // images", by someone who may add them, once the dataset has loaded. Off
  // while the training view is open or anything is already adding images, so
  // a drop cannot start a second batch over the first. Ignored (but still
  // swallowed) while a dialog is open, so files dropped on it do not go to
  // the dataset behind it.
  const dropEnabled =
    canManage && !!dataset && !finetuneViewOpen && !pickedUploading && !mounting && !waitingForKernel;
  const dialogOpen =
    showImportRemoteModal ||
    showShareModal ||
    showDeleteDatasetModal ||
    showAnnotateDialog ||
    showFinetuneLabelDialog ||
    !!deleteLabelTarget ||
    !!blockedDeleteInfo;
  const draggingFiles = useFileDrop(dropEnabled, (files) => void uploadFiles(files), dialogOpen);

  const handleUploadClick = async () => {
    // Checked BEFORE the kernel is requested as well as before the picker is
    // called: on a browser without the API, starting a kernel for a mount that
    // cannot happen leaves the page busy for nothing.
    //
    // No longer a dead end. A browser without the API gets the file picker
    // below, which uploads through the broker's presigned PUT instead of
    // through the data-provider service a mount registers. Nothing here
    // starts a kernel, because that route needs none.
    if (!canMountLocalFolder()) {
      filePickerRef.current?.click();
      return;
    }
    requestKernel();
    let dirHandle: any;
    try {
      dirHandle = await (window as any).showDirectoryPicker();
    } catch (err) {
      const message = describeFolderPickError(err);
      if (message) setError(message);
      return;
    }
    await mountLocalFolder(dirHandle);
  };

  // Releases this session's reference to the mounted folder (data-provider
  // service handle, not-yet-uploaded local image list) so the UI flips back
  // to "Mount local folder". The kernel keeps running, files already
  // uploaded stay in the cloud dataset; a fresh mount just re-picks a folder.
  const handleUnmount = () => {
    dataServiceRef.current = null;
    setLocalImages([]);
    setUploadingStems(new Set());
    setUploadProgress(null);
    setFolderMounted(false);
    setSmallImageCount(0);
  };

  // Auto-mount the folder handed over from CreateDatasetModal, if any, so
  // the user doesn't have to pick it a second time.
  useEffect(() => {
    if (!initialFolderHandle || autoMountedRef.current || !canManage) return;
    autoMountedRef.current = true;
    requestKernel();
    mountLocalFolder(initialFolderHandle);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialFolderHandle, canManage]);

  // colab-rework-plan.md §11 item 2: per-image lazy upload, triggered either
  // by the row's own upload-outstanding icon or by selecting the row (i.e.
  // "opening" it) to preview it.
  const uploadSingleImage = useCallback(async (item: { stem: string; format: string }) => {
    if (!dataServiceRef.current) return false;
    setUploadingStems((prev) => new Set(prev).add(item.stem));
    try {
      const result = await dataServiceRef.current.upload_image(`${item.stem}.${item.format}`);
      setLocalImages((prev) => prev.filter((i) => i.stem !== item.stem));
      // Take the stored name from the service rather than reconstructing it.
      // The upload transcodes to OME-TIFF, so the uploaded extension is not
      // the local one and is no longer always `.png` either; a guess here
      // would put a row in the list pointing at a file that does not exist.
      setImages((prev) => {
        const name = result?.name || `${item.stem}.tif`;
        return [
          ...(prev ?? []),
          { stem: item.stem, name, state: 'local' as const, path: `images/${name}` },
        ];
      });
      return true;
    } catch (err) {
      setError(`Failed to upload "${item.stem}": ${(err as Error).message || 'unknown error'}`);
      return false;
    } finally {
      setUploadingStems((prev) => {
        const next = new Set(prev);
        next.delete(item.stem);
        return next;
      });
    }
  }, []);

  // Reconcile `images/manifest.json` after the set of image files changes
  // (broker v0.10.0). The broker unions the manifest with the `images/`
  // listing on every read, so this only tops up per-image metadata: a
  // failure costs those stems their manifest entry, never their visibility.
  // Log and carry on rather than surfacing an error over an upload or a
  // delete that already succeeded. Manager-min role, hence the guard.
  const reconcileImageManifest = useCallback(async () => {
    if (!canManage) return;
    try {
      await syncImageManifest(server, artifactId);
    } catch (err) {
      console.warn('[colab] image manifest sync failed:', err);
    }
  }, [server, artifactId, canManage]);

  // Single-image entry point for the row's upload button and for opening an
  // unuploaded row. `handleUploadAll` deliberately does not go through this:
  // it syncs once after its loop instead of once per image.
  const uploadImageAndSync = useCallback(
    async (item: { stem: string; format: string }) => {
      if (await uploadSingleImage(item)) await reconcileImageManifest();
    },
    [uploadSingleImage, reconcileImageManifest],
  );

  const handleUploadAll = async () => {
    if (!dataServiceRef.current || localImages.length === 0) return;
    const items = [...localImages];
    setUploadProgress({ current: 0, total: items.length });
    let uploaded = 0;
    for (let i = 0; i < items.length; i++) {
      if (await uploadSingleImage(items[i])) uploaded++;
      setUploadProgress({ current: i + 1, total: items.length });
    }
    setUploadProgress(null);
    if (uploaded > 0) await reconcileImageManifest();
  };

  const handleSelectImage = (row: ImageRow) => {
    setSelectedStem(row.stem);
    if (!row.isCloud && !uploadingStems.has(row.stem)) {
      uploadImageAndSync({ stem: row.stem, format: row.format! });
    }
  };

  /** Null on success, otherwise the sentence to show beside the image. */
  const performDeleteCloudImage = async (stem: string, state?: ImageState): Promise<string | null> => {
    try {
      // Annotations and embeddings go either way. Only the pixels differ:
      // a local image has a file to remove, a remote one has a manifest
      // entry that only the broker can drop (a sync never prunes one).
      //
      // The manifest entry goes *first* for a remote image. Neither order is
      // atomic, so the question is which half-done state is recoverable: an
      // entry with no annotations left is silent data loss, while annotations
      // whose entry is already gone are orphaned files the user can re-delete
      // by re-importing. Delete the thing that is cheap to lose last.
      if (state === 'remote') {
        await forgetRemoteImage(server, artifactId, stem);
      }
      await deleteImageEverywhere(artifactManager, artifactId, stem);
      if (selectedStem === stem) setSelectedStem(null);
      // Before the refresh, so the reloaded index no longer carries the
      // deleted stem's manifest entry.
      await reconcileImageManifest();
      handleRefresh();
      return null;
    } catch (err) {
      return (err as Error).message || 'Could not delete the image.';
    }
  };

  // §23.4 supersedes §20 item 4: splits are add-only now (broker v0.7.0), so
  // there is no clean "remove from split" path. A stem that's a member of
  // any split, for any label, simply cannot be deleted, hence a live
  // all-labels lookup instead of the old single dataset-global split state.
  const [confirmImageDelete, setConfirmImageDelete] = useState<{ stem: string; state: ImageState | undefined } | null>(null);
  const [deletingImage, setDeletingImage] = useState(false);
  const [imageDeleteError, setImageDeleteError] = useState<string | null>(null);
  const confirmAndDeleteImage = async () => {
    if (!confirmImageDelete) return;
    setDeletingImage(true);
    setImageDeleteError(null);
    const failure = await performDeleteCloudImage(confirmImageDelete.stem, confirmImageDelete.state);
    setDeletingImage(false);
    // A failure stays beside the image, with the question still open, so
    // trying again is one press.
    if (failure) setImageDeleteError(failure);
    else {
      showToast(confirmImageDelete.state === 'remote' ? 'Source removed' : 'Image deleted');
      setConfirmImageDelete(null);
    }
  };

  const handleDeleteCloudImage = async (stem: string, state: ImageState | undefined, e: React.MouseEvent) => {
    e.stopPropagation();
    try {
      // `listSplits` only returns compact summaries (no membership arrays),
      // so per-stem ownership has to be resolved with a follow-up `getSplit`
      // per split name.
      const summaries = await listSplits(server, artifactId);
      const docs = await Promise.all(summaries.map((s) => getSplit(server, artifactId, s.label, s.name)));
      const owner = docs.find((s) => s.train.includes(stem) || s.test.includes(stem));
      if (owner) {
        setBlockedDeleteInfo({ stem, label: owner.label, splitName: owner.name });
        return;
      }
    } catch (err) {
      setError((err as Error).message || 'Failed to check dataset splits.');
      return;
    }
    // Asked inline, under the row, not in a browser popup.
    setImageDeleteError(null);
    setConfirmImageDelete({ stem, state });
  };

  const imageRows: ImageRow[] = useMemo(() => {
    const cloudRows: ImageRow[] = (images ?? []).map((img) => ({
      stem: img.stem,
      name: img.name,
      isCloud: true,
      state: img.state,
      width: imageDims[img.stem]?.width,
      height: imageDims[img.stem]?.height,
    }));
    const localRows: ImageRow[] = localImages.map((li) => ({
      stem: li.stem,
      name: `${li.stem}.${li.format}`,
      format: li.format,
      isCloud: false,
    }));
    return [...cloudRows, ...localRows];
  }, [images, localImages, imageDims]);

  const cloudImageRows = useMemo(() => imageRows.filter((r) => r.isCloud), [imageRows]);

  // Finetune view (colab-rework-plan.md §23.2): the image list is filtered
  // to cloud images with >0 annotation files for the selected label,
  // reusing the annotatedStems set already fetched for the Labels box.
  //
  // Remote images drop out here too. The broker refuses them in a split
  // anyway (there is no file for training to read), so offering one would
  // only produce a rejection at save time, which is a worse way to learn it.
  const displayedImageRows = useMemo(
    () =>
      finetuneViewOpen
        ? cloudImageRows.filter((r) => r.state !== 'remote' && annotatedStems.has(r.stem))
        : imageRows,
    [finetuneViewOpen, cloudImageRows, annotatedStems, imageRows],
  );

  // Only counted for the note below: annotated work that the finetune view is
  // hiding. Zero for every dataset with no remote images, which is all of them
  // until someone imports one.
  const hiddenRemoteAnnotatedCount = useMemo(
    () => cloudImageRows.filter((r) => r.state === 'remote' && annotatedStems.has(r.stem)).length,
    [cloudImageRows, annotatedStems],
  );

  // Drop the selection if it falls outside the finetune-filtered list, e.g.
  // right after entering the view with an unannotated image selected.
  useEffect(() => {
    if (!finetuneViewOpen) return;
    if (selectedStem && !displayedImageRows.some((r) => r.stem === selectedStem)) {
      setSelectedStem(null);
    }
  }, [finetuneViewOpen, displayedImageRows, selectedStem]);

  // §23.4 item 3 (revised, message HaWNeJ1HaN): the finetune-view image list
  // groups rows into Train / Test / Unused sections with headers, mirroring
  // the old dataset-global split UI's layout, rather than a flat list with
  // only a per-row badge. Locked (already-committed) split members render
  // read-only under their split's section; everything else lives under
  // Unused until `cycleAssignment` moves it, which re-sorts it into its new
  // section on the next render.
  const splitSections = useMemo(() => {
    const train: ImageRow[] = [];
    const test: ImageRow[] = [];
    const unused: ImageRow[] = [];
    for (const row of displayedImageRows) {
      const locked = activeSplit?.train.includes(row.stem)
        ? 'train'
        : activeSplit?.test.includes(row.stem)
        ? 'test'
        : null;
      const value = locked ?? assignment[row.stem] ?? 'unused';
      (value === 'train' ? train : value === 'test' ? test : unused).push(row);
    }
    return { train, test, unused };
  }, [displayedImageRows, activeSplit, assignment]);

  // Seed/reconcile the editable assignment whenever the active split or the
  // displayed row set changes: locked (already-committed) stems are never
  // stored here, they render read-only straight from `activeSplit`; every
  // other displayed stem defaults to 'unused' unless already staged.
  useEffect(() => {
    setAssignment((prev) => {
      const lockedTrain = new Set(activeSplit?.train ?? []);
      const lockedTest = new Set(activeSplit?.test ?? []);
      const next: Record<string, 'train' | 'test' | 'unused'> = {};
      for (const row of displayedImageRows) {
        if (lockedTrain.has(row.stem) || lockedTest.has(row.stem)) continue;
        next[row.stem] = prev[row.stem] ?? 'unused';
      }
      return next;
    });
  }, [activeSplit, displayedImageRows]);

  // Click-to-cycle assignment badge (§23.4 item 3, replacing the old §20
  // drag-and-drop interaction). No-op on a stem that's already a locked
  // member of the active split — add-only splits can't un-assign a member.
  const splitKnown = splitContentsKnown(activeSplitName, selectedLabel, activeSplit);
  const cycleAssignment = useCallback((stem: string) => {
    if (!splitKnown) return;
    if (activeSplit?.train.includes(stem) || activeSplit?.test.includes(stem)) return;
    setAssignment((prev) => {
      const current = prev[stem] ?? 'unused';
      const next: 'train' | 'test' | 'unused' = current === 'unused' ? 'train' : current === 'train' ? 'test' : 'unused';
      return { ...prev, [stem]: next };
    });
  }, [activeSplit, splitKnown]);

  // Shuffle only the unused pool (unlocked, currently-displayed stems) into
  // train/test at `trainPercent`; locked split members are never touched.
  // Two annotated images stay unused, so a trained model can be scored on
  // images it never saw (see utils/heldOut).
  const { pool: distributePool, alreadyHeldOut } = useMemo(() => {
    const locked = new Set([...(activeSplit?.train ?? []), ...(activeSplit?.test ?? [])]);
    const pool = displayedImageRows.filter((r) => !locked.has(r.stem)).map((r) => r.stem);
    const poolSet = new Set(pool);
    const outside = heldOutStems(Array.from(annotatedStems), activeSplit).filter((s) => !poolSet.has(s));
    return { pool, alreadyHeldOut: outside.length };
  }, [activeSplit, displayedImageRows, annotatedStems]);
  // Not once the user has put one of them to use by hand: "the 2 images left
  // are kept out" is then no longer true.
  const heldOutOnly =
    splitKnown && !hasUnsavedChoices(assignment) ? onlyHeldOutLeft(distributePool, annotatedStems, alreadyHeldOut) : 0;
  const autoDistribute = useCallback(() => {
    if (!splitKnown) return;
    setAssignment(
      planAutoDistribute(distributePool, annotatedStems, alreadyHeldOut, trainPercent, (xs) =>
        [...xs].sort(() => Math.random() - 0.5),
      ),
    );
  }, [distributePool, alreadyHeldOut, trainPercent, annotatedStems, splitKnown]);
  const splitPending = splitPendingText(splitKnown, activeSplitLoading);

  const handleSaveSplit = async () => {
    setIsSavingSplit(true);
    setSplitSaveError(null);
    try {
      const train = Object.entries(assignment).filter(([, v]) => v === 'train').map(([stem]) => stem);
      const test = Object.entries(assignment).filter(([, v]) => v === 'test').map(([stem]) => stem);
      let result: SplitDoc;
      if (activeSplitName === null) {
        const name = newSplitName.trim();
        result = await createSplit(server, artifactId, selectedLabel, name, train, test, trainPercent / 100);
        setExistingSplits((prev) => [...prev, splitDocToSummary(result)]);
        setActiveSplitName(name);
        newSplitNamedRef.current = false;
      } else {
        result = await updateSplit(server, artifactId, selectedLabel, activeSplitName, train, test);
        setExistingSplits((prev) => prev.map((s) => (s.name === result.name ? splitDocToSummary(result) : s)));
      }
      // `create_split`/`update_split` already return the full doc, so set it
      // directly rather than waiting on the `activeSplitName` fetch effect
      // (which still fires for the create case, since the name just changed).
      setActiveSplit(result);
      setAssignment({});
    } catch (err) {
      setSplitSaveError(hyphaErrorText(err, 'Failed to save the split.'));
    } finally {
      setIsSavingSplit(false);
    }
  };

  // Step 1 ends here. The training page owns the parameters, the actual
  // start_training call and the monitoring, so this only hands over what was
  // chosen: which label, which split, which architecture, and which checkpoint
  // to start from. Everything travels in the URL so the page survives a
  // reload and the link can be shared.
  const handleContinueToTraining = () => {
    if (!activeSplitName) return;
    const resumeSession =
      ftCheckpointSource === 'session' && ftResumeSessionId
        ? resumableSessions.find((s) => s.session_id === ftResumeSessionId)
        : undefined;
    const exported =
      ftCheckpointSource === 'exported' && ftExportedCheckpointId
        ? exportedCheckpoints.find((c) => c.artifactId === ftExportedCheckpointId)
        : undefined;
    const params = new URLSearchParams({
      label: selectedLabel,
      split: activeSplitName,
      // A checkpoint dictates its own architecture, so it wins over whatever
      // the base-model picker last had selected.
      model: resumeSession?.model_type ?? exported?.modelType ?? ftModelType,
    });
    if (resumeSession) params.set('resume', resumeSession.session_id);
    if (exported) {
      params.set('initArtifact', exported.artifactId);
      params.set('initFile', exported.checkpointFile);
      if (exported.staged) params.set('initStaged', '1');
    }
    // Training is its own page now. The query string is what carries the
    // dataset's selection across, so the reader lands there configured rather
    // than having to pick the dataset again.
    navigate(`/training/${toAlias(artifactId)}/finetune?${params.toString()}`);
  };

  // colab-rework-plan.md §23.4 item 3: split-assignment badge shown per row
  // while the finetune view is open, replacing the plain emerald checkmark.
  // Locked (already-committed split member) badges are read-only static
  // labels; everything else cycles unused -> train -> test -> unused on
  // click, mirroring the FinetuneView skeleton's original badge styling.
  const splitBadgeClass = (value: 'train' | 'test' | 'unused') =>
    value === 'train'
      ? 'bg-blue-100 text-blue-700'
      : value === 'test'
      ? 'bg-amber-100 text-amber-700'
      : 'bg-gray-100 text-gray-500';

  const renderFinetuneBadge = (row: ImageRow) => {
    const isLocked = activeSplit?.train.includes(row.stem) || activeSplit?.test.includes(row.stem);
    if (isLocked) {
      const value: 'train' | 'test' = activeSplit!.train.includes(row.stem) ? 'train' : 'test';
      const priorCount = activeSplit!.annotation_counts[row.stem] ?? 0;
      const currentCount = labelStats[row.stem] ?? 0;
      const newCount = currentCount - priorCount;
      return (
        <span className="flex items-center gap-1 shrink-0">
          {/* The LABEL, not the wire value. `capitalize` on the raw value
              rendered "Test" for images the trainer validates on. */}
          <span className={`px-2.5 py-1 rounded-full text-xs font-medium ${splitBadgeClass(value)}`}>
            {SPLIT_LABELS[value]}
          </span>
          {newCount > 0 && (
            <span className="px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-emerald-100 text-emerald-700">
              +{newCount} new
            </span>
          )}
        </span>
      );
    }
    const value = assignment[row.stem] ?? 'unused';
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          cycleAssignment(row.stem);
        }}
        disabled={!splitKnown}
        className={`px-2.5 py-1 rounded-full text-xs font-medium transition-colors shrink-0 disabled:opacity-50 disabled:cursor-not-allowed ${splitBadgeClass(value)}`}
        title={SPLIT_CYCLE_HINT}
        aria-label={`${row.stem} is ${SPLIT_LABELS[value].toLowerCase()}. ${SPLIT_CYCLE_HINT}`}
      >
        {SPLIT_LABELS[value]}
      </button>
    );
  };

  const renderImageRow = (row: ImageRow) => {
    // The state icons carry their meaning in a <title>, which an `aria-hidden`
    // SVG never delivers and a non-hidden one would splice into the row's
    // accessible *name*. Neither is right: "remote source" describes the row,
    // it does not name it. So the hints go into a description instead, leaving
    // the name the bare stem.
    const hints = [
      row.state === 'remote' ? REMOTE_IMAGE_HINT : null,
      isSmallImageDims(row.width ?? 0, row.height ?? 0) ? SMALL_IMAGE_WARNING_TEXT : null,
    ].filter(Boolean);
    const hintId = hints.length ? `image-row-hint-${row.stem}` : undefined;
    return (
      <div
        key={row.stem}
        ref={(el) => { imageRowRefs.current[row.stem] = el; }}
        className="group relative"
      >
        {/* Referenced by aria-describedby, so it is read out even though it is
            display:none for sighted users, who get the icons instead. */}
        {hintId && (
          <span id={hintId} className="hidden">
            {hints.join(' ')}
          </span>
        )}
        {/* The row carries its own controls (upload, and the split pill while
            the finetune view is open), so it cannot itself be a <button> —
            a button inside a button is invalid markup that the browser
            reparses into something the code never described. Keep the
            whole-row click target with an explicit role and key handling
            instead. */}
        <div
          role="button"
          tabIndex={0}
          aria-describedby={hintId}
          onClick={() => handleSelectImage(row)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              handleSelectImage(row);
            }
          }}
          className={`w-full cursor-pointer text-left px-4 py-2.5 flex items-center justify-between gap-2 transition-colors ${
            selectedStem === row.stem
              ? 'bg-purple-50 border-l-2 border-purple-500'
              : 'hover:bg-gray-50 border-l-2 border-transparent'
          }`}
        >
          <div className="flex items-center flex-1 min-w-0 gap-2">
            {row.isCloud ? (
              row.state === 'remote' ? (
                <svg
                  className="w-4 h-4 text-indigo-500 shrink-0"
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                  aria-hidden="true"
                >
                  <title>{REMOTE_IMAGE_HINT}</title>
                  <path
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    strokeWidth={2}
                    d="M13.19 8.688a4.5 4.5 0 011.242 7.244l-4.5 4.5a4.5 4.5 0 01-6.364-6.364l1.757-1.757m13.35-.622l1.757-1.757a4.5 4.5 0 00-6.364-6.364l-4.5 4.5a4.5 4.5 0 001.242 7.244"
                  />
                </svg>
              ) : (
                <svg className="w-4 h-4 text-blue-500 shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 15a4 4 0 004 4h9a5 5 0 10-.1-9.999 5.002 5.002 0 10-9.78 2.096A4.001 4.001 0 003 15z" />
                </svg>
              )
            ) : uploadingStems.has(row.stem) ? (
              <Spinner className="w-4 h-4 text-purple-500 shrink-0" />
            ) : (
              <button
                type="button"
                className="shrink-0 cursor-pointer text-gray-400 hover:text-blue-500 active:scale-90 transition-all"
                onClick={(e) => {
                  e.stopPropagation();
                  uploadImageAndSync({ stem: row.stem, format: row.format! });
                }}
                title="Upload to the dataset"
                aria-label="Upload to the dataset"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" />
                </svg>
              </button>
            )}
            {/* The head may be truncated, the tail never is. These stems
                differ in their last characters, and truncating from the
                right hid the only thing that told one row from the next. */}
            <span className="text-sm text-gray-700 flex min-w-0" title={row.stem}>
              <span className="truncate">{stemParts(row.stem).head}</span>
              <span className="shrink-0">{stemParts(row.stem).tail}</span>
            </span>
            {isSmallImageDims(row.width ?? 0, row.height ?? 0) && (
              // A WARNING WITH SOMETHING VISIBLE BEHIND IT. A click-through
              // found this triangle on every row of the split builder with no
              // way to find out what it meant: the only explanation was an SVG
              // `<title>`, inside an `aria-hidden` element, which screen
              // readers skip and which renders as the browser's own unstyled
              // tooltip after a delay long enough that a reader scanning a
              // list never sees it. The row's `aria-describedby` hint above
              // already carries the text for assistive tech; this carries it
              // for everyone else, in the same hover card the rest of the site
              // uses. The `<title>` stays, as the fallback when the hover card
              // is clipped by the list's own scroll container.
              <HintTooltip hint={SMALL_IMAGE_WARNING_TEXT} className="shrink-0">
              <svg
                className="w-3.5 h-3.5 text-amber-500 shrink-0"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
                aria-hidden="true"
              >
                <title>{SMALL_IMAGE_WARNING_TEXT}</title>
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126ZM12 15.75h.007v.008H12v-.008Z"
                />
              </svg>
              </HintTooltip>
            )}
          </div>
          {finetuneViewOpen && row.isCloud ? (
            renderFinetuneBadge(row)
          ) : (
            // The slot is always there, whether or not the tick is. Without
            // it a row WITH a tick gives its filename less room than a row
            // without one, so the stems clip at different points and the
            // column reads as ragged rather than as a list.
            <span className="w-4 shrink-0 flex justify-end">
            {row.isCloud && annotatedStems.has(row.stem) && (
              <svg
                className={`w-4 h-4 text-emerald-500 shrink-0 transition-opacity ${
                  row.isCloud ? 'group-hover:opacity-0' : ''
                }`}
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
                role="img"
                // A bare green tick on a page that can hold several labels
                // says "done" without saying done AT WHAT. The ticks are
                // scoped to the selected label and always were, which is
                // exactly the thing that was never written down.
                aria-label={
                  selectedLabel ? `Annotated for ${selectedLabel}` : 'Annotated'
                }
              >
                <title>{selectedLabel ? `Annotated for ${selectedLabel}` : 'Annotated'}</title>
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
              </svg>
            )}
            </span>
          )}
        </div>
        {row.isCloud && (
          <button
            onClick={(e) => handleDeleteCloudImage(row.stem, row.state, e)}
            title={row.state === 'remote' ? 'Remove this source from the dataset' : 'Delete image from the dataset'}
            aria-label={row.state === 'remote' ? 'Remove this source from the dataset' : 'Delete image from the dataset'}
            className="absolute right-2 top-1/2 -translate-y-1/2 opacity-0 group-hover:opacity-100 p-1 hover:bg-red-100 rounded transition-opacity"
          >
            <svg className="w-4 h-4 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
            </svg>
          </button>
        )}
        {confirmImageDelete?.stem === row.stem && (
          <div
            className="px-4 pb-2.5 flex flex-wrap items-center gap-2"
            data-testid="confirm-delete-image"
            onClick={(e) => e.stopPropagation()}
          >
            <span className="text-xs text-gray-600">
              {row.state === 'remote'
                ? 'Remove this source and its annotations? The remote data is not touched.'
                : 'Delete this image and its annotations?'}
            </span>
            <button
              type="button"
              onClick={() => void confirmAndDeleteImage()}
              disabled={deletingImage}
              className="px-2 py-0.5 text-xs font-medium text-white bg-red-600 rounded hover:bg-red-700 active:scale-[0.97] transition-colors disabled:opacity-50"
            >
              {deletingImage ? (row.state === 'remote' ? 'Removing...' : 'Deleting...') : row.state === 'remote' ? 'Remove' : 'Delete'}
            </button>
            <button
              type="button"
              onClick={() => {
                setConfirmImageDelete(null);
                setImageDeleteError(null);
              }}
              disabled={deletingImage}
              className="px-2 py-0.5 text-xs font-medium text-gray-600 rounded hover:bg-gray-100 transition-colors disabled:opacity-50"
            >
              Cancel
            </button>
            {imageDeleteError && (
              <p className="w-full text-xs text-red-600" role="alert" data-testid="delete-image-error">
                {imageDeleteError}
              </p>
            )}
          </div>
        )}
      </div>
    );
  };

  const downloadZipUrl = server?.config?.publicBaseUrl
    ? `${server.config.publicBaseUrl}/${artifactId.split('/')[0]}/artifacts/${artifactId
        .split('/')
        .slice(1)
        .join('/')}/create-zip-file`
    : '';

  // --- Guard states ---
  if (!server || !user) {
    // No saved token means the store's auto-login effect will never fire, so
    // `server` would otherwise stay null forever and this would spin
    // indefinitely (colab-rework-plan.md §21 item 2). Show the login prompt
    // directly instead. A saved token means an auto-login attempt is
    // actually in flight, so a brief spinner here is accurate.
    if (!hasSavedToken()) {
      return (
        <div className="max-w-lg mx-auto text-center py-16">
          <div className="w-14 h-14 mx-auto mb-4 rounded-2xl bg-gray-100 flex items-center justify-center">
            <svg className="w-7 h-7 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.5}
                d="M11 16l-4-4m0 0l4-4m-4 4h14m-5 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h7a3 3 0 013 3v1"
              />
            </svg>
          </div>
          <h2 className="text-lg font-semibold text-gray-900 mb-1">Log in to view this dataset</h2>
          <p className="text-sm text-gray-500 mb-6">You need to be logged in to open a dataset overview.</p>
          <div className="flex justify-center">
            <LoginButton />
          </div>
        </div>
      );
    }
    return (
      <div className="flex items-center justify-center h-64">
        <Spinner />
      </div>
    );
  }

  if (guardError || (dataset && !canManage)) {
    const canAnnotate = dataset?.role === 'annotator' || dataset?.role === 'public';
    // A real access denial (dataset && !canManage, or the broker's
    // PermissionError) reads differently from "this dataset isn't
    // registered" or a transport hiccup — those aren't about permissions at
    // all, and telling a user "you don't have access" when the dataset just
    // failed to load is misleading (colab-rework-plan.md §11 item 6).
    const isRealDenial = !guardError || guardErrorCode === 'permission-denied';
    // A stale connection whose reconnect failed because the token itself is
    // expired/invalid reads differently again: retrying won't help, logging
    // back in will (colab-rework-plan.md §14b item 3).
    const isAuthExpired = !isRealDenial && guardErrorCode === 'auth-expired';
    if (isAuthExpired) {
      return (
        <div className="max-w-lg mx-auto text-center py-16">
          <div className="w-14 h-14 mx-auto mb-4 rounded-2xl bg-gray-100 flex items-center justify-center">
            <svg className="w-7 h-7 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={1.5}
                d="M11 16l-4-4m0 0l4-4m-4 4h14m-5 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h7a3 3 0 013 3v1"
              />
            </svg>
          </div>
          <h2 className="text-lg font-semibold text-gray-900 mb-1">Your session has expired</h2>
          <p className="text-sm text-gray-500 mb-6">Please log in again to continue.</p>
          <div className="flex justify-center">
            <LoginButton />
          </div>
        </div>
      );
    }
    const heading = isRealDenial
      ? 'You do not have access to this dataset overview'
      : guardErrorCode === 'not-registered'
        ? 'This dataset could not be found'
        : 'This dataset could not be loaded';
    const body = isRealDenial
      ? 'Only the dataset owner and its managers can open this page.'
      : guardErrorCode === 'not-registered'
        ? 'It may have been deleted, or the link is incorrect.'
        : 'There was a problem connecting to the annotation service.';
    // A transport hiccup (not a real denial, not a missing dataset) is the
    // one case retrying can actually fix.
    const canRetry = !isRealDenial && guardErrorCode !== 'not-registered';
    return (
      <div className="max-w-lg mx-auto text-center py-16">
        <div className="w-14 h-14 mx-auto mb-4 rounded-2xl bg-gray-100 flex items-center justify-center">
          <svg className="w-7 h-7 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={1.5}
              d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z"
            />
          </svg>
        </div>
        <h2 className="text-lg font-semibold text-gray-900 mb-1">{heading}</h2>
        <p className="text-sm text-gray-500 mb-6">{body}</p>
        <div className="flex items-center justify-center gap-3">
          {canRetry && (
            <button
              onClick={retryGuardLoad}
              disabled={retryingGuard}
              className="px-5 py-2.5 bg-white border border-gray-200 rounded-xl hover:bg-gray-50 text-gray-900 font-medium shadow-sm hover:shadow-md active:scale-[0.98] transition-all disabled:opacity-60 disabled:active:scale-100"
            >
              {retryingGuard ? 'Trying again...' : 'Try again'}
            </button>
          )}
          {canAnnotate && (
            <button
              onClick={() => setShowAnnotateDialog(true)}
              className="px-5 py-2.5 bg-gradient-to-r from-purple-600 to-pink-600 text-white rounded-xl hover:from-purple-700 hover:to-pink-700 font-medium shadow-sm hover:shadow-md active:scale-[0.98] transition-all"
            >
              Annotate this dataset
            </button>
          )}
        </div>
        {showAnnotateDialog && (
          <LabelSelectDialog
            artifactManager={artifactManager}
            artifactId={artifactId}
            role={dataset?.role}
            onClose={() => setShowAnnotateDialog(false)}
            onSelect={(l) => navigateToAnnotate(navigate, artifactId, l)}
          />
        )}
      </div>
    );
  }

  if (!dataset) {
    return (
      <div className="flex items-center justify-center h-64">
        <Spinner />
      </div>
    );
  }

  return (
    <div className="max-w-7xl mx-auto pb-10">
      {/* Shown while files are dragged over the window. Always mounted, so it
          fades in and out instead of popping. Never takes the pointer: the
          window listener handles the drop. */}
      <div
        aria-hidden={!draggingFiles}
        data-testid="file-drop-overlay"
        data-active={draggingFiles ? 'true' : 'false'}
        className={`fixed inset-3 z-[1200] pointer-events-none rounded-2xl border-2 border-dashed border-blue-400 bg-blue-50/70 backdrop-blur-[2px] flex items-center justify-center transition-opacity duration-150 ease-out motion-reduce:transition-none ${
          draggingFiles ? 'opacity-100' : 'opacity-0'
        }`}
      >
        <div
          className={`text-center transition-transform duration-150 ease-out motion-reduce:transition-none ${
            draggingFiles ? 'scale-100' : 'scale-95'
          }`}
        >
          <p className="text-lg font-semibold text-blue-700">Drop images to add them</p>
          <p className="text-sm text-blue-600/80 mt-1">PNG, JPEG or TIFF, or a folder of them</p>
        </div>
      </div>
      {error && (
        <div className="mb-4 p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-600 flex items-center justify-between">
          {error}
          <button onClick={() => setError(null)} className="text-red-400 hover:text-red-600 ml-3 shrink-0">
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      )}

      {/* SAID, not just recorded. The host asked to configure a label this
          dataset does not have, usually a renamed or deleted one or a typo
          in a shared link. Without this the page would quietly configure
          nothing while the host's breadcrumb named the label, which is the
          same silent wrongness as configuring the wrong one. */}
      {labelMissing && (
        <div
          data-testid="configure-label-missing"
          className="mb-4 p-3 rounded-xl bg-amber-50 border border-amber-200 text-sm text-amber-800"
        >
          This dataset has no label called "{finetuneLabel}". It may have been renamed or
          removed. Pick a label on the dataset page to set up a run.
        </div>
      )}

      {/* THE HOST PAGE OWNS THE HEADER in configuration mode: it draws
          its own breadcrumb and title, and a second Back button with a
          second heading under them reads as two pages stacked. */}
      {!configuring && (
      <>
      {/* Header */}
      <div className="flex items-center justify-between mb-5 gap-4">
        <div className="flex items-center min-w-0">
          <button
            // No `configuring` arm here, deliberately. This button lives
            // inside the header, and the header does not render in
            // configuration mode, so any such branch would be unreachable.
            // The host page's own breadcrumb owns going back. A review
            // caught a version of this file that had the branch anyway,
            // with a source guard asserting it: dead code pinned by a test
            // that could only read it.
            onClick={() => (finetuneViewOpen ? setFinetuneViewOpen(false) : navigate('/colab'))}
            className="flex items-center text-blue-600 hover:text-blue-800 transition-colors duration-200 mr-4 shrink-0"
            title={finetuneViewOpen ? 'Back to dataset overview' : 'Back to your datasets'}
          >
            <svg className="w-5 h-5 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
            </svg>
            <span className="text-sm font-medium">Back</span>
          </button>
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
              <h1 className="text-2xl font-bold text-gray-900 truncate">
                {finetuneViewOpen ? `${TRAINING_ACTION}: ${selectedLabel}` : (datasetMeta?.name ?? toAlias(artifactId))}
              </h1>
              {/* The alias used to be a third line under the title. The people
                  who need it are pasting it into an API call, so it is one
                  click here instead of permanent furniture. */}
              {!finetuneViewOpen && <CopyId value={toAlias(artifactId)} what="dataset identifier" />}
            </div>
            <p
              ref={finetuneViewOpen ? undefined : setDescriptionNode}
              onClick={!finetuneViewOpen && descTruncated ? () => setDescExpanded((v) => !v) : undefined}
              className={`text-sm text-gray-600 mt-0.5 ${
                !finetuneViewOpen && !descExpanded ? 'truncate' : ''
              } ${!finetuneViewOpen && descTruncated ? 'cursor-pointer hover:text-gray-800' : ''}`}
              title={!finetuneViewOpen && descTruncated ? (descExpanded ? 'Click to collapse' : 'Click to expand') : undefined}
            >
              {finetuneViewOpen
                ? (datasetMeta?.name ?? toAlias(artifactId))
                : formatDatasetDescription(datasetMeta?.description)}
            </p>
          </div>
        </div>
        {(onOpenGuide || kernelStatus) && (
          <div className="flex items-center gap-3 shrink-0">
            {onOpenGuide && (
              <button
                onClick={onOpenGuide}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full border border-purple-200 bg-white/80 text-purple-700 text-xs font-medium hover:bg-purple-50 transition-colors shadow-sm"
              >
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
                Guide
              </button>
            )}
            <KernelStatusPill status={kernelStatus} />
          </div>
        )}
      </div>
      </>
      )}

      {/* The five steps of the flow: where this dataset is, and what is next. */}
      {!finetuneViewOpen && (
        <div className="mb-3 px-3 py-2 bg-white border border-gray-200 rounded-xl">
          <FlowStepBar
            steps={flowStepsHere}
            onGo={(step) => {
              // Data and Labels live on THIS page, so their step shows the
              // section rather than navigating to the page already open.
              if (step === 'data' || step === 'labels') {
                revealSection(step);
                return;
              }
              const path = flowStepPath(step, flowIds, flowFirstLabel);
              if (path) navigate(path);
              else if (step === 'annotate') setNewLabelRequests((n) => n + 1);
            }}
          />
        </div>
      )}
      {/*
        The one next step, above the rest.

        The review of the live page found eight buttons in one undifferentiated
        row and nothing saying what to do, so the page read as a toolbox rather
        than a task. This is the answer to "what now", and the row below it is
        demoted to the things you may also do.

        It is absent, not disabled, while the page is still loading or when
        there is nothing to suggest. A disabled primary button is a promise the
        page cannot keep yet.
      */}
      {!finetuneViewOpen && nextStep && (
        <div
          className="flex flex-wrap items-center gap-3 mb-3 px-4 py-3 bg-white border border-gray-200 rounded-xl"
          data-testid="dataset-next-step"
        >
          <span className="text-sm text-gray-600 mr-auto">{nextStep.reason}</span>
          <button
            onClick={() => {
              if (nextStep.id === 'add-images') handleUploadClick();
              else if (nextStep.id === 'define-task') setNewLabelRequests((n) => n + 1);
              else if (nextStep.id === 'invite') setShowShareModal(true);
              else if (nextStep.id === 'annotate') navigateToAnnotate(navigate, artifactId, selectedLabel);
              else if (nextStep.id === 'train') setShowFinetuneLabelDialog(true);
            }}
            // Only the add-images branch opens a picker, so only it can start a
            // second mount over one already in flight. The row button that does
            // the same thing has carried this guard all along.
            disabled={nextStep.id === 'adding-images'}
            className="px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700 text-sm font-semibold shadow-sm transition-[transform,background-color] duration-150 active:scale-[0.97] disabled:opacity-50 disabled:cursor-not-allowed"
            data-testid={`dataset-next-step-${nextStep.id}`}
          >
            {nextStep.label}
          </button>
        </div>
      )}

      {/* Action bar: everything else you may do, at a lower weight than the
          step above. */}
      <div className="flex flex-wrap items-center gap-2 mb-4">
        {!finetuneViewOpen && (
          <>
            <button
              onClick={folderMounted ? handleUnmount : handleUploadClick}
              disabled={mounting || waitingForKernel || pickedUploading}
              className="px-3.5 py-2 bg-white border border-gray-200 rounded-lg hover:border-purple-300 hover:bg-purple-50 text-sm font-medium text-gray-700 transition-colors disabled:opacity-60"
            >
              {/* One sentence for both steps of reading a folder. Which of the
                  page's internals it is waiting on ("kernel") means nothing to
                  the person who picked the folder. */}
              {waitingForKernel || mounting
                ? 'Reading folder...'
                : folderMounted
                ? 'Unmount folder'
                : canMountLocalFolder()
                ? 'Mount local folder'
                : // No folder to mount in this browser, so the button says what
                  // it will actually do. Naming the mount here and then opening
                  // a file dialog would be the page describing itself wrongly.
                  'Add images'}
            </button>
            {/* The non-Chromium route, in two inputs: files and a folder.
                Hidden rather than absent, because the buttons above open
                them.

                `webkitdirectory` IS set on the second one, and my first
                version said it could not be, on the grounds that it is as
                Chromium-specific as the API this exists to replace. A review
                measured that and it is false: `'webkitdirectory' in input` is
                true on Firefox and on WebKit while `showDirectoryPicker` is
                false on both. Firefox has shipped it since 50 and Safari
                since 11.1. Leaving it off made a user with a folder of images
                multi-select by hand, which is the case the row names.

                It is NOT the same thing as mounting: this copies the files it
                is given, where a mount keeps a live handle on the folder. So
                it is offered beside the file pick rather than as a
                replacement for the mount button. */}
            <input
              ref={filePickerRef}
              type="file"
              multiple
              accept={LOCAL_IMAGE_ACCEPT}
              onChange={handlePickedFiles}
              className="hidden"
              data-testid="local-image-picker"
            />
            <input
              ref={folderPickerRef}
              type="file"
              multiple
              // @ts-expect-error -- not in React's HTMLInputElement types, but
              // shipped in every browser this fallback is for.
              webkitdirectory=""
              directory=""
              onChange={handlePickedFiles}
              className="hidden"
              data-testid="local-folder-picker"
            />
            {!canMountLocalFolder() && (
              <button
                onClick={() => folderPickerRef.current?.click()}
                disabled={pickedUploading}
                className="px-3.5 py-2 bg-white border border-gray-200 rounded-lg hover:border-purple-300 hover:bg-purple-50 text-sm font-medium text-gray-700 transition-colors disabled:opacity-60"
              >
                Add a folder
              </button>
            )}
            {pickedUpload && (
              <span className="text-xs text-gray-500" data-testid="picked-upload-status">
                {pickedUpload}
              </span>
            )}
          </>
        )}
        {!finetuneViewOpen && localImages.length > 0 && (
          <button
            onClick={handleUploadAll}
            disabled={!!uploadProgress}
            className={`px-3.5 py-2 rounded-lg text-sm font-medium shadow-sm transition-all flex items-center gap-1.5 ${
              uploadProgress
                ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
                : 'bg-gradient-to-r from-blue-50 to-indigo-50 text-blue-700 border border-blue-200 hover:from-blue-100 hover:to-indigo-100 hover:shadow-md active:scale-[0.98]'
            }`}
          >
            {uploadProgress ? (
              <>
                <svg className="w-3.5 h-3.5 animate-spin" fill="none" viewBox="0 0 24 24">
                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                  <path
                    className="opacity-75"
                    fill="currentColor"
                    d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
                  />
                </svg>
                Uploading {uploadProgress.current}/{uploadProgress.total}...
              </>
            ) : (
              <>
                <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M7 16a4 4 0 01-.88-7.903A5 5 0 1115.9 6L16 6a5 5 0 011 9.9M15 13l-3-3m0 0l-3 3m3-3v12" />
                </svg>
                Upload all
              </>
            )}
          </button>
        )}
        {!finetuneViewOpen && (
          <button
            onClick={() => setShowImportRemoteModal(true)}
            title="Link an image that stays where it is, without copying it here"
            className="px-3.5 py-2 bg-white border border-gray-200 rounded-lg hover:border-indigo-300 hover:bg-indigo-50 text-sm font-medium text-gray-700 transition-colors flex items-center gap-1.5"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth={2}
                d="M13.19 8.688a4.5 4.5 0 011.242 7.244l-4.5 4.5a4.5 4.5 0 01-6.364-6.364l1.757-1.757m13.35-.622l1.757-1.757a4.5 4.5 0 00-6.364-6.364l-4.5 4.5a4.5 4.5 0 001.242 7.244"
              />
            </svg>
            Link OME-Zarr
          </button>
        )}
        {selectedLabel && (
          <button
            onClick={() => setStatsViewOpen((v) => !v)}
            className="px-3.5 py-2 bg-white border border-gray-200 rounded-lg hover:border-purple-300 hover:bg-purple-50 text-sm font-medium text-gray-700 transition-colors"
          >
            {statsViewOpen ? 'Show image preview' : 'Show annotation progress'}
          </button>
        )}
        <div className="ml-auto flex items-center gap-2">
          {!finetuneViewOpen && (
            <button
              onClick={() => setShowShareModal(true)}
              // Quieted to match the rest of this row. It used to be a
              // purple-to-pink gradient, which was the brightest thing on the
              // page and competed with the one primary action above, so the
              // page still had two things shouting at a reader. The
              // access-request badge below keeps its colour, because that is
              // a notification and not a weight.
              className="relative px-3.5 py-2 bg-white border border-gray-200 rounded-lg hover:border-purple-300 hover:bg-purple-50 text-sm font-medium text-gray-700 transition-colors"
            >
              Share
              {!!dataset?.access_requests?.length && (
                <span className="absolute -top-1.5 -right-1.5 min-w-[1.15rem] h-[1.15rem] px-1 flex items-center justify-center rounded-full bg-red-500 text-white text-[10px] font-semibold shadow-sm">
                  {dataset.access_requests.length}
                </span>
              )}
            </button>
          )}
          {!finetuneViewOpen && (
            <button
              onClick={() => setShowFinetuneLabelDialog(true)}
              disabled={!labels || labels.length === 0}
              className="px-3.5 py-2 bg-white border border-gray-200 rounded-lg hover:border-purple-300 hover:bg-purple-50 text-sm font-medium text-gray-700 transition-colors disabled:opacity-50"
            >
              {TRAINING_ACTION}
            </button>
          )}
          {!finetuneViewOpen && (
            <a
              href={downloadZipUrl}
              className="px-3.5 py-2 bg-white border border-gray-200 rounded-lg hover:border-purple-300 hover:bg-purple-50 text-sm font-medium text-gray-700 transition-colors"
            >
              Download
            </a>
          )}
        </div>
      </div>

      {!finetuneViewOpen && smallImageCount > 0 && (
        <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5 mb-4">
          {smallImageCount} local image{smallImageCount === 1 ? ' is' : 's are'} below 256 px on a side. AI segmentation quality may be reduced for {smallImageCount === 1 ? 'it' : 'those'}.
        </p>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-[260px_1fr_320px] gap-4">
        {/* Left: image list */}
        <div
          ref={imagesPanelRef}
          data-testid="images-panel"
          data-flash={flashSection === 'data' ? 'true' : undefined}
          className={`bg-white rounded-2xl border border-gray-200 overflow-hidden flex flex-col max-h-[70vh] scroll-mt-24 transition-shadow duration-300 motion-reduce:transition-none ${
            flashSection === 'data' ? 'ring-2 ring-blue-400 ring-offset-2' : ''
          }`}
        >
          <div className="px-4 py-3 border-b border-gray-100 flex items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-gray-900">Images</h3>
              <p className="text-xs text-gray-400">
                {finetuneViewOpen
                  ? `${displayedImageRows.length} annotated`
                  : `${imageRows.length} total${localImages.length > 0 ? ` · ${localImages.length} pending upload` : ''}`}
              </p>
            </div>
            <button
              onClick={handleRefresh}
              disabled={imagesLoading}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-all flex items-center border shadow-sm shrink-0 ${
                imagesLoading
                  ? 'bg-gray-100 text-gray-400 border-gray-200 cursor-not-allowed'
                  : 'bg-gradient-to-r from-purple-50 to-pink-50 text-purple-700 hover:from-purple-100 hover:to-pink-100 border-purple-200 hover:shadow-md'
              }`}
              title="Refresh image list"
            >
              <svg
                className={`w-3.5 h-3.5 ${imagesLoading ? 'animate-spin' : ''}`}
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  strokeWidth={2}
                  d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15"
                />
              </svg>
            </button>
          </div>
          {finetuneViewOpen && hiddenRemoteAnnotatedCount > 0 && (
            <p className="px-4 py-2 text-xs text-indigo-700 bg-indigo-50 border-b border-indigo-100">
              {hiddenRemoteAnnotatedCount} annotated image{hiddenRemoteAnnotatedCount === 1 ? ' is' : 's are'} not
              listed here because {hiddenRemoteAnnotatedCount === 1 ? 'it is a remote source' : 'they are remote sources'}.
              Training reads the pixels from the dataset, which a remote source does not have.
              Opening one in the annotator normally copies it in. If that did not happen,
              the source is over the size the browser can copy, and linking a region of it
              instead will work.
            </p>
          )}
          <div className="overflow-y-auto flex-1">
            {images === null ? (
              <div className="flex items-center justify-center py-8">
                <Spinner className="w-6 h-6 text-purple-600" />
              </div>
            ) : finetuneViewOpen ? (
              displayedImageRows.length === 0 ? (
                <p className="text-sm text-gray-400 text-center py-8 px-4">
                  No annotated images yet for this label.
                </p>
              ) : (
                <div>
                  {(splitPending
                    ? ([['unused', splitPending, displayedImageRows, 'bg-gray-50 text-gray-500']] as const)
                    : [
                      ['train', SPLIT_LABELS.train, splitSections.train, 'bg-blue-50 text-blue-700'],
                      // VALIDATION, not "Test". This header said TEST while
                      // the chips beside it said validation, for the same
                      // images. See trainingVocabulary's split section.
                      ['test', SPLIT_LABELS.test, splitSections.test, 'bg-amber-50 text-amber-700'],
                      ['unused', SPLIT_LABELS.unused, splitSections.unused, 'bg-gray-50 text-gray-500'],
                    ] as const
                  ).map(([key, title, rows, headerClass]) => (
                    <div key={key} className="border-b border-gray-100">
                      <div className={`px-4 py-1.5 text-xs font-semibold uppercase tracking-wide ${headerClass}`}>
                        {splitPending ? title : `${title} (${rows.length})`}
                      </div>
                      {rows.length === 0 ? (
                        <p className="text-xs text-gray-400 text-center py-3 px-4">No images</p>
                      ) : (
                        <div className="divide-y divide-gray-100">{rows.map((row) => renderImageRow(row))}</div>
                      )}
                    </div>
                  ))}
                </div>
              )
            ) : imageRows.length === 0 && addingImages ? (
              <p className="text-sm text-gray-400 text-center py-8 px-4" data-testid="images-being-added">
                Your images are being added. They will appear here when they are ready.
              </p>
            ) : imageRows.length === 0 ? (
              <p className="text-sm text-gray-400 text-center py-8 px-4">No images yet. Mount a folder to get started.</p>
            ) : (
              <div className="divide-y divide-gray-100">{imageRows.map((row) => renderImageRow(row))}</div>
            )}
          </div>
        </div>

        {/* Center: preview + annotation browser */}
        <div className="bg-white rounded-2xl border border-gray-200 p-4 flex flex-col max-h-[70vh] overflow-hidden">
          <div className="flex-1 min-h-[360px] flex items-center justify-center bg-gray-50 rounded-xl overflow-hidden">
            {statsViewOpen && selectedLabel ? (
              <AnnotationStatsView
                images={images ?? []}
                stats={labelStats}
                label={selectedLabel}
                highlightStem={selectedStem}
                onSelectStem={setSelectedStem}
                loading={statsLoading}
                progress={labelProgress(
                  labelTotals[selectedLabel],
                  totalImages,
                  exampleStems(labelExamples[selectedLabel]),
                )}
              />
            ) : selectedStem ? (
              imageRows.find((r) => r.stem === selectedStem)?.isCloud ? (
                browserIndex === 0 && shownLabels.length > 0 ? (
                  <LabelOverlayPreview
                    artifactManager={artifactManager}
                    artifactId={artifactId}
                    stem={selectedStem}
                    imageUrl={imageUrl}
                    imageLoading={imageLoading}
                    labels={shownLabels.map((name) => ({ name, colour: labelColours[name] ?? LABEL_COLOUR_UNCOLOURED }))}
                    refreshTick={refreshTick}
                  />
                ) : (
                <ImagePreview
                  viewMode={previewMode}
                  imageUrl={imageUrl}
                  imageLoading={imageLoading}
                  annotationUrl={annotationUrl}
                  hasAnnotation={!!currentPair}
                  alt={selectedStem}
                  onHoldChange={
                    currentPair ? (holding) => setPreviewMode(holding ? 'raw' : 'annotated') : undefined
                  }
                />
                )
              ) : (
                <div className="text-center text-sm text-gray-400">
                  {uploadingStems.has(selectedStem) ? (
                    <>
                      <Spinner className="w-6 h-6 text-purple-600 mx-auto mb-2" />
                      Uploading...
                    </>
                  ) : (
                    linkedUnlisted === selectedStem ? 'Loading image...' : 'This image has not been uploaded yet.'
                  )}
                </div>
              )
            ) : (
              <p className="text-sm text-gray-400">Select an image to preview it.</p>
            )}
          </div>

          {/* Annotation is per IMAGE: one Annotate for the selected image. The
              label the page opens on is only a preselection; the annotate
              page switches labels with its own dropdown. */}
          {selectedStem && !statsViewOpen && imageRows.find((r) => r.stem === selectedStem)?.isCloud && (
            <div className="mt-3 flex items-center justify-between gap-3">
              <p className="text-xs text-gray-500 truncate" title={selectedStem}>{selectedStem}</p>
              <button
                onClick={() => navigateToAnnotate(navigate, artifactId, selectedLabel, selectedStem)}
                data-testid="annotate-image"
                className="shrink-0 px-3.5 py-1.5 bg-purple-600 text-white rounded-lg hover:bg-purple-700 active:scale-[0.97] text-sm font-medium transition-[background-color,transform] duration-150"
              >
                Annotate this image
              </button>
            </div>
          )}

          {/* Annotation browser strip (colab-rework-plan.md §23.3): always
              visible whenever an image+label are selected. Position 0 is
              the raw image; the right arrow steps forward through
              annotation files, the left arrow steps back toward 0. */}
          {selectedStem && selectedLabel && !statsViewOpen && (
            <div className="mt-3 border-t border-gray-100 pt-3">
              <div className="flex items-center justify-between gap-3">
                <button
                  onClick={() => setBrowserIndex((i) => Math.max(0, i - 1))}
                  disabled={browserIndex === 0}
                  className="p-1.5 rounded-lg hover:bg-gray-100 disabled:opacity-30 transition-colors"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
                  </svg>
                </button>
                <div className="text-center">
                  {browserIndex > 0 && (
                    <>
                      <div className="flex items-center justify-center gap-1.5">
                        <p className="text-sm font-medium text-gray-800">
                          {currentPair
                            ? labelUsers[currentPair.userFolder]?.email || currentPair.userFolder
                            : ' '}
                        </p>
                        {currentPair && canDeletePair && (
                          <button
                            onClick={() => setConfirmingPairDelete(true)}
                            disabled={isDeletingPair || confirmingPairDelete}
                            data-testid="delete-annotation"
                            title="Delete this annotation"
                            aria-label="Delete this annotation"
                            className="p-0.5 rounded text-gray-300 hover:text-red-500 hover:bg-red-50 active:scale-90 transition-all disabled:opacity-40"
                          >
                            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path
                                strokeLinecap="round"
                                strokeLinejoin="round"
                                strokeWidth={2}
                                d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6M9 7V4a1 1 0 011-1h4a1 1 0 011 1v3M4 7h16"
                              />
                            </svg>
                          </button>
                        )}
                      </div>
                      {currentPair && confirmingPairDelete && (
                        <div className="mt-1 flex items-center justify-center gap-2" data-testid="confirm-delete-annotation">
                          <span className="text-xs text-gray-600">Delete this annotation?</span>
                          <button
                            type="button"
                            onClick={() => void handleDeletePair()}
                            disabled={isDeletingPair}
                            className="px-2 py-0.5 text-xs font-medium text-white bg-red-600 rounded hover:bg-red-700 active:scale-[0.97] transition-colors disabled:opacity-50"
                          >
                            {isDeletingPair ? 'Deleting...' : 'Delete'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmingPairDelete(false)}
                            disabled={isDeletingPair}
                            className="px-2 py-0.5 text-xs font-medium text-gray-600 rounded hover:bg-gray-100 transition-colors disabled:opacity-50"
                          >
                            Cancel
                          </button>
                        </div>
                      )}
                      {pairDeleteError && (
                        <p className="mt-1 text-xs text-red-600" role="alert" data-testid="delete-annotation-error">
                          {pairDeleteError}
                        </p>
                      )}
                      <p className="text-xs text-gray-400">
                        {currentPair
                          ? `${formatTimestamp(currentPair.timestamp)} · ${browserIndex} of ${pairs.length}`
                          : ' '}
                      </p>
                      {currentPair && canManage && (
                        <button
                          onClick={handleToggleExample}
                          disabled={exampleBusy || (!currentPairIsExample && examplesFull)}
                          data-testid="toggle-label-example"
                          aria-pressed={currentPairIsExample}
                          aria-busy={exampleBusy}
                          title={
                            currentPairIsExample
                              ? 'Annotators see this annotation as an example of the label. Click to stop.'
                              : examplesFull
                                ? `This label already has ${MAX_LABEL_EXAMPLES} examples. Remove one to add another.`
                                : 'Show this annotation to annotators as an example of the label. Examples do not count as progress.'
                          }
                          className={`mt-1.5 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium border transition-colors disabled:opacity-40 ${
                            currentPairIsExample
                              ? 'bg-amber-50 border-amber-300 text-amber-800 hover:bg-amber-100'
                              : 'bg-white border-gray-200 text-gray-600 hover:bg-gray-50'
                          }`}
                        >
                          <svg
                            className="w-3 h-3"
                            viewBox="0 0 24 24"
                            fill={currentPairIsExample ? 'currentColor' : 'none'}
                            stroke="currentColor"
                            strokeWidth={2}
                            aria-hidden
                          >
                            <path strokeLinejoin="round" d="M12 3l2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3 6.4 20.2l1.1-6.2L3 9.6l6.2-.9L12 3z" />
                          </svg>
                          {/* It takes seconds: the service records it before the
                              button may say so. */}
                          {exampleBusy
                            ? 'Saving...'
                            : currentPairIsExample
                            ? 'Example'
                            : `Use as example (${currentExamples.length} of ${MAX_LABEL_EXAMPLES})`}
                        </button>
                      )}
                      {exampleError && (
                        <p className="mt-1 text-xs text-red-600" role="alert" data-testid="label-example-error">
                          {exampleError}
                        </p>
                      )}
                    </>
                  )}
                </div>
                <button
                  onClick={() => setBrowserIndex((i) => Math.min(pairs.length, i + 1))}
                  disabled={pairsLoading || browserIndex >= pairs.length}
                  className="flex items-center gap-1.5 p-1.5 rounded-lg hover:bg-gray-100 disabled:opacity-30 transition-colors"
                >
                  {browserIndex === 0 && !pairsLoading && (
                    <span className="text-sm font-medium text-gray-700">Browse annotations</span>
                  )}
                  {pairsLoading ? (
                    <svg className="w-4 h-4 animate-spin text-gray-400" fill="none" viewBox="0 0 24 24">
                      <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth={4} />
                      <path
                        className="opacity-75"
                        fill="currentColor"
                        d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z"
                      />
                    </svg>
                  ) : (
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                    </svg>
                  )}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Right: labels, stats */}
        <div
          ref={labelsPanelRef}
          data-testid="labels-panel"
          data-flash={flashSection === 'labels' ? 'true' : undefined}
          className={`flex flex-col gap-4 max-h-[70vh] scroll-mt-24 rounded-2xl transition-shadow duration-300 motion-reduce:transition-none ${
            flashSection === 'labels' ? 'ring-2 ring-blue-400 ring-offset-2' : ''
          }`}
        >
          <div className="flex-1 min-h-0">
            {finetuneViewOpen ? (
              <FinetuneView
                label={selectedLabel}
                alias={toAlias(artifactId)}
                existingSplits={existingSplits}
                splitsLoading={splitsLoading}
                activeSplitName={activeSplitName}
                activeSplit={activeSplit}
                activeSplitLoading={activeSplitLoading}
                splitKnown={splitKnown}
                splitPending={splitPending}
                heldOutOnly={heldOutOnly}
                onSelectSplit={setActiveSplitName}
                newSplitName={newSplitName}
                onNewSplitNameChange={(name) => {
                  newSplitNamedRef.current = name.trim().length > 0;
                  setNewSplitName(name);
                }}
                trainPercent={trainPercent}
                onTrainPercentChange={setTrainPercent}
                onAutoDistribute={autoDistribute}
                rows={displayedImageRows.map((r) => ({ stem: r.stem, annotationCount: labelStats[r.stem] ?? 0 }))}
                assignment={assignment}
                isSaving={isSavingSplit}
                saveError={splitSaveError}
                onSaveSplit={handleSaveSplit}
                modelType={ftModelType}
                onModelTypeChange={setFtModelType}
                trainingCapabilities={trainingCapabilities}
                trainingCapabilitiesLoading={trainingCapabilitiesLoading}
                checkpointSource={ftCheckpointSource}
                onCheckpointSourceChange={handleCheckpointSourceChange}
                resumableSessions={resumableSessions}
                resumableSessionsLoading={resumableSessionsLoading}
                resumeSessionId={ftResumeSessionId}
                onResumeSessionIdChange={setFtResumeSessionId}
                exportedCheckpoints={exportedCheckpoints}
                exportedCheckpointsLoading={exportedCheckpointsLoading}
                exportedCheckpointId={ftExportedCheckpointId}
                onExportedCheckpointIdChange={setFtExportedCheckpointId}
                initCheckpointSupported={supportsInitCheckpoint(trainingCapabilities)}
                onContinueToTraining={handleContinueToTraining}
              />
            ) : (
              <LabelManager
                server={server}
                artifactId={artifactId}
                role={role as 'owner' | 'manager'}
                labels={sortedLabels}
                labelTotals={labelTotals}
                totalImages={totalImages}
                examples={labelExamples}
                onDescriptionChanged={reloadLabels}
                selectedLabel={selectedLabel}
                shownLabels={shownLabels}
                onToggleShown={toggleShownLabel}
                colours={labelColours}
                onLabelsChanged={reloadLabelsAndOrder}
                openNewLabelForm={newLabelRequests}
                onDeleteLabel={(l) => setDeleteLabelTarget(l)}
              />
            )}
          </div>
        </div>
      </div>

      {/*
        Deleting the dataset, at the foot of the page rather than in the row
        of actions.

        The review of the live page found Delete sitting at the same weight as
        Download in a flat row of eight buttons, which is a destructive action
        offered as casually as a download. It keeps the same handler and the
        same confirmation dialog; what changes is that a person has to go
        looking for it, and that the page now says what goes with it.
      */}
      {!finetuneViewOpen && role === 'owner' && (
        <div
          className="mt-6 px-4 py-3.5 border border-red-100 bg-red-50/40 rounded-xl flex flex-wrap items-center justify-between gap-4"
          data-testid="dataset-danger-zone"
        >
          <div>
            <div className="text-sm font-semibold text-gray-900">Delete this dataset</div>
            <p className="text-xs text-gray-500 mt-0.5">
              The images, every annotation and every trained model go with it. This cannot be undone.
            </p>
          </div>
          <button
            onClick={() => setShowDeleteDatasetModal(true)}
            className="px-3.5 py-2 bg-white border border-red-200 rounded-lg hover:border-red-400 text-sm font-medium text-red-700 transition-[transform,border-color] duration-150 active:scale-[0.97]"
          >
            Delete
          </button>
        </div>
      )}

      {showAnnotateDialog && (
        <LabelSelectDialog
          artifactManager={artifactManager}
          artifactId={artifactId}
          role={role}
          onClose={() => setShowAnnotateDialog(false)}
          onSelect={(l) => navigateToAnnotate(navigate, artifactId, l)}
        />
      )}

      {showFinetuneLabelDialog && (
        <LabelSelectDialog
          artifactManager={artifactManager}
          artifactId={artifactId}
          role={role}
          onClose={() => setShowFinetuneLabelDialog(false)}
          // The ONE caller that cannot use an empty label. The other two open
          // this dialog in order to start annotating, where an empty label is
          // the normal choice. See the prop's own comment.
          requireAnnotations
          onSelect={(l) => {
            setSelectedLabel(l);
            setShowFinetuneLabelDialog(false);
            setFinetuneViewOpen(true);
          }}
        />
      )}

      {showImportRemoteModal && (
        <ImportRemoteSourceModal
          server={server}
          artifactId={artifactId}
          onClose={() => setShowImportRemoteModal(false)}
          onImported={(result) => {
            // The broker has already written and committed the manifest
            // entry, so a plain refresh is enough to pick it up. Selecting it
            // means the preview opens the source right away, which is also
            // the first real proof that the link works.
            setSelectedStem(result.stem);
            setLinkedUnlisted(result.stem);
            handleRefresh();
          }}
        />
      )}

      {showShareModal && (
        <ShareModal
          server={server}
          artifactId={artifactId}
          role={role as BrokerRole}
          dataset={dataset}
          datasetName={datasetMeta?.name ?? toAlias(artifactId)}
          selectedLabel={selectedLabel}
          onSelectLabel={setSelectedLabel}
          onChanged={refreshDatasetNow}
          setShowShareModal={setShowShareModal}
        />
      )}

      {showDeleteDatasetModal && (
        <DeleteArtifactModal
          setShowDeleteModal={setShowDeleteDatasetModal}
          dataArtifactId={artifactId}
          currentLabel={selectedLabel}
          artifactManager={artifactManager}
          server={server}
          initialMode="artifact"
          onDeleteSuccess={() => navigate('/colab')}
        />
      )}

      {deleteLabelTarget && (
        <DeleteArtifactModal
          setShowDeleteModal={() => setDeleteLabelTarget(null)}
          dataArtifactId={artifactId}
          currentLabel={deleteLabelTarget}
          artifactManager={artifactManager}
          server={server}
          initialMode="label"
          onDeleteSuccess={() => setDeleteLabelTarget(null)}
          onLabelDeleteSuccess={() => {
            setDeleteLabelTarget(null);
            reloadLabelsAndOrder();
          }}
        />
      )}

      {blockedDeleteInfo && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 animate-fadeIn p-4">
          <div className="bg-white rounded-2xl shadow-lg max-w-sm w-full border border-gray-100">
            <div className="p-6">
              <h3 className="text-base font-semibold text-gray-900 mb-1">Image is part of a split</h3>
              <p className="text-sm text-gray-500">
                "{blockedDeleteInfo.stem}" is part of the "{blockedDeleteInfo.splitName}" split for label "
                {blockedDeleteInfo.label}". Splits are add-only, so it cannot be deleted while it's a split member.
              </p>
            </div>
            <div className="px-6 py-4 border-t border-gray-100 flex justify-end">
              <button
                onClick={() => setBlockedDeleteInfo(null)}
                className="px-3.5 py-2 bg-white border border-gray-200 rounded-lg hover:border-purple-300 hover:bg-purple-50 text-sm font-medium text-gray-700 transition-colors"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default DatasetOverview;
