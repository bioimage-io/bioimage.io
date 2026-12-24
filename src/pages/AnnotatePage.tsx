import React, { useEffect, useLayoutEffect, useState, useCallback, useMemo, useRef } from 'react';
import { useLocation, Link, useNavigate } from 'react-router-dom';
import { Box, CircularProgress, Typography, Alert, Button as MuiButton, IconButton as MuiIconButton, Tooltip, useMediaQuery, useTheme, Dialog, DialogTitle, DialogContent, DialogActions, List, ListItemButton, ListItemText, ListItemIcon } from '@mui/material';
import LoginButton from '../components/LoginButton';
import AnnotationViewer from '../components/annotate/AnnotationViewer';
import ToolBar from '../components/annotate/ToolBar';
import ActionPanel from '../components/annotate/ActionPanel';
import ConfirmDialog from '../components/annotate/ConfirmDialog';
import FloatingBanners, { useBanners } from '../components/annotate/FloatingBanners';
import { useCellposeConfig, CellposeConfig } from '../components/annotate/CellposeConfigDialog';
import CLAHEDialog, { useCLAHE } from '../components/annotate/CLAHEDialog';
import { useSharedKernelIfAvailable } from '../components/colab/KernelContext';
import MaskFilterDialog from '../components/annotate/MaskFilterDialog';
import HelpTutorial from '../components/annotate/HelpTutorial';
import { LastRun, lastRun, makeUndoStep, replaceAiMasks } from '../components/annotate/aiMasks';
import { flowKey, flowsFor, KeptFlows, needsNewRun, ShownRun, shownRun } from '../components/annotate/cellposeFlows';
import SamBoxModelDialog from '../components/annotate/SamBoxModelDialog';
import { useHyphaService, AnnotationServiceConfig, AllAnnotatedResult, NoImagesResult, maskDataToPolygons } from '../components/annotate/hooks/useHyphaService';
import { DatasetIndex, BrokerRole, classifyBrokerError, getDataset, isPermissionRefusal, logBrokerFailure } from '../components/colab/brokerApi';
import { imageLoadBanner } from '../components/colab/imageLoadBanner';
import { toArtifactId, toAlias } from '../components/colab/datasetApi';
import { offersNextTrain, recallFlowCounts, rememberAnnotationSaved } from '../components/colab/datasetFlow';
import { openImageSource, ImageSourceHandle } from '../components/colab/imageSource';
import { describeExampleError, imageSourceRefFor } from '../components/colab/brokerApi';
import { markMySave } from '../components/colab/labelExamples';
import { showToast } from '../store/toastStore';
import { hyphaErrorText } from '../components/colab/hyphaErrorText';
import { materialiseImage } from '../components/colab/materialise';
import { CopyGate, NotInDatasetError, storeEmbedding, untilAborted } from '../components/colab/storedEmbedding';
import { useCellposeMaskGen } from '../components/annotate/hooks/useCellposeMaskGen';
import { useSavedMasks } from '../components/annotate/hooks/useSavedMasks';
import { useMicroSamDecoder } from '../components/annotate/hooks/useMicroSamDecoder';
import { MICRO_SAM_MODEL_TYPE } from '../utils/microSamService';
import CheckCircleOutlineIcon from '@mui/icons-material/CheckCircleOutline';
import HelpOutlineIcon from '@mui/icons-material/HelpOutline';
import ShortTextIcon from '@mui/icons-material/ShortText';
import SubjectIcon from '@mui/icons-material/Subject';
import { exportGeoJSON, renderInstanceSegmentationPNG } from '../components/annotate/exportAnnotation';
import { importAnnotationFile } from '../components/annotate/importAnnotationFile';
import { datasetColour, useAnnotationStore, Label } from '../store/annotationStore';
import { useHyphaStore } from '../store/hyphaStore';
import LabelChip from '../components/annotate/LabelChip';
import LabelBar from '../components/annotate/LabelBar';
import { useDatasetLabels } from '../components/annotate/hooks/useDatasetLabels';
import { useLabelNumberKeys } from '../components/annotate/hooks/useLabelNumberKeys';
import { imageUrlWhenHere, nextImage, NextImage, WAITING_TEXT, WaitingImageError } from '../components/annotate/waitingImage';
import AnnotateLayout from '../components/annotate/AnnotateLayout';
import ImageInfoBox from '../components/annotate/ImageInfoBox';
import SaveButton from '../components/annotate/SaveButton';
import { usePanelExpansion } from '../components/annotate/hooks/usePanelExpansion';

import { useLabelExamples } from '../components/annotate/hooks/useLabelExamples';
import { masksToClear, groupByLabel, labelSnapshot, planPerLabelSave, sourceOf } from '../components/annotate/perLabelSave';
import { strokeGate } from '../components/annotate/strokeGate';
import { snapshotMaskPolygons, excludeAgainstMaskPolygons, inLabel } from '../components/annotate/hooks/useDrawInteraction';
import VectorSource from 'ol/source/Vector';
import ImageLayer from 'ol/layer/Image';
import OlMap from 'ol/Map';
import Static from 'ol/source/ImageStatic';
import Feature from 'ol/Feature';
import { Polygon as OlPolygon } from 'ol/geom';

interface AnnotatePageProps {
  backTo?: string;
}

/**
 * Long-axis cap on the raster the viewer is handed.
 *
 * Annotations are stored in full-resolution coordinates and the viewer is told
 * the source's real `width`/`height` separately from the image URL, so capping
 * the raster costs sharpness at extreme zoom and nothing else. It buys the
 * bound that was missing: linking a remote OME-Zarr source is deliberately
 * free of any size limit, so without a cap here, opening a slide asked the
 * browser to decode level 0 of a gigapixel store.
 *
 * 4096 is a 64 MB RGBA canvas, the same order as the materialisation ceiling,
 * and above the full resolution of every image in the four existing datasets.
 */
const VIEWER_LONG_AXIS_PX = 4096;

// Round 34b: classify a failure from the Start-annotating prep step (decoder
// download + embedding compute) into an actionable message. The broker's
// role check raises `PermissionError(f"User '{who}' has role '{role}' on
// '{artifact_id}'; '{minimum}' or higher is required.")`, which hypha-rpc
// wires through as an Error whose message is `"RemoteError: " + str(exc)`.
// A silently-anonymous connection (expired/missing token) surfaces here as
// `who === 'anonymous'`, which is the exact bug Nils hit as an infinite
// spinner before this rework surfaced prep failures at all.
function describeSamBoxPrepareError(e: unknown): string {
  const message = e instanceof Error ? e.message : String(e);
  if (isPermissionRefusal(message)) {
    if (message.includes("User 'anonymous'")) {
      return 'Sign in with annotation access to prepare this image.';
    }
    return 'Your account does not have annotation access to this dataset.';
  }
  return message || 'Failed to prepare the interactive segmentation model.';
}

// A presigned PUT that comes back 4xx/5xx is a failed save, but `fetch` only
// rejects on a transport failure, so every upload has to be checked by hand.
// S3 answers with an XML body whose first `<Message>` is the readable part;
// anything else is truncated so a stray HTML error page can't flood the
// banner.
async function throwIfUploadFailed(res: Response, what: string): Promise<void> {
  if (res.ok) return;
  let detail = '';
  try {
    const body = await res.text();
    const message = body.match(/<Message>([^<]*)<\/Message>/)?.[1];
    detail = (message || body).trim().slice(0, 200);
  } catch {
    // Body already consumed or unreadable: the status alone is enough.
  }
  throw new Error(
    `Could not upload the annotation ${what} (HTTP ${res.status}).${detail ? ' ' + detail : ''}`,
  );
}

/** Who is logged in, or null. */
const idOf = (state: { user: any }): string | null => (state.user?.email ? state.user.id : null);
const signedInId = () => idOf(useHyphaStore.getState());

/** A record without a label list. One object, so it does not look like a new list on every render. */
const NO_LABELS: DatasetIndex['labels'] = [];

const AnnotatePage: React.FC<AnnotatePageProps> = ({ backTo }) => {
  const location = useLocation();
  const navigate = useNavigate();

  // Read session ID from URL for "View Session" link
  const sessionId = useMemo(() => {
    const searchParams = new URLSearchParams(location.search);
    return searchParams.get('session_id') || undefined;
  }, [location.search]);

  const serviceConfig = useMemo<AnnotationServiceConfig | null>(() => {
    const searchParams = new URLSearchParams(location.search);
    const label = searchParams.get('label');
    if (!sessionId || !label) return null;
    // Fine-tuned micro-sam session override (colab-rework-plan.md §20 item
    // 2), set by the Finetune page's "Use for annotation" action. Both
    // params must be present, a session id without its base model_type is
    // unusable server-side.
    const usmSessionId = searchParams.get('usm_session');
    const usmModelType = searchParams.get('usm_model');
    const microSamSession = usmSessionId && usmModelType
      ? { sessionId: usmSessionId, modelType: usmModelType }
      : undefined;
    return { artifactId: sessionId, label, microSamSession };
  }, [sessionId, location.search]);

  // Deep link from the overview's Labels box (colab-rework-plan.md §14 item
  // 10): open exactly this image instead of the next-unannotated pick.
  const initialImageStem = useMemo(() => {
    const searchParams = new URLSearchParams(location.search);
    return searchParams.get('image') || undefined;
  }, [location.search]);
  /** The dataset's owner came to draw an example of the label (see LabelExamples). */
  const drawsExample = useMemo(() => new URLSearchParams(location.search).get('example') === '1', [location.search]);

  const sessionUrl = useMemo(() => {
    if (!sessionId) return null;
    const labelParam = serviceConfig?.label ? `?label=${encodeURIComponent(serviceConfig.label)}` : '';
    return `${window.location.origin}${window.location.pathname}#/colab/${sessionId}${labelParam}`;
  }, [sessionId, serviceConfig?.label]);

  // Role-aware back navigation (colab-rework-plan.md §14 item 4): only an
  // owner or manager can see the dataset overview, so the back button leads
  // there for them and to the colab landing page for everyone else
  // (annotator, public, or logged-out visitors).
  const { server, user, artifactManager } = useHyphaStore();
  const [callerRole, setCallerRole] = useState<BrokerRole | null>(null);
  /** The dataset is public, so everybody may see it. Null while that is not known. */
  const [openToAll, setOpenToAll] = useState<boolean | null>(null);

  useEffect(() => {
    if (!sessionId || !user?.email || !server) {
      setCallerRole(null);
      return;
    }
    let cancelled = false;
    getDataset(server, toArtifactId(sessionId))
      .then((dataset) => {
        if (cancelled) return;
        setCallerRole(dataset.role);
        setOpenToAll(dataset.public === true);
      })
      .catch(() => {
        if (!cancelled) setCallerRole(null);
      });
    return () => { cancelled = true; };
  }, [sessionId, user?.email, server]);

  const backTarget = useMemo(() => {
    if (sessionId && (callerRole === 'owner' || callerRole === 'manager')) {
      const labelParam = serviceConfig?.label ? `?label=${encodeURIComponent(serviceConfig.label)}` : '';
      return `/colab/${sessionId}${labelParam}`;
    }
    return backTo || '/colab';
  }, [sessionId, callerRole, serviceConfig?.label, backTo]);

  // The page's one way forward to training (the step bar is not shown here).
  const [savedHere, setSavedHere] = useState(false);
  const trainPath = sessionId ? `/training/${toAlias(sessionId)}/finetune` : null;
  const showNextTrain = useMemo(
    () => !!trainPath && offersNextTrain(callerRole, recallFlowCounts(toAlias(sessionId as string)).annotatedCount, savedHere),
    [trainPath, callerRole, sessionId, savedHere],
  );

  const theme = useTheme();
  const isMobile = useMediaQuery(theme.breakpoints.down('sm')); // < 600px

  const { service, loading: serviceLoading, error: serviceError, cellposeAvailable, microSamAvailable, retry: retryService, probeAvailability } = useHyphaService(serviceConfig);
  const { banners, addBanner, removeBanner } = useBanners();
  const runCellposeRef = React.useRef<(config: CellposeConfig) => void>(() => {});
  const showPreviewRef = React.useRef<(config: CellposeConfig) => Promise<void>>(async () => {});
  const needsRerunRef = React.useRef<(config: CellposeConfig) => boolean>(() => false);
  // Forward-referenced (see the runCellposeRef/showPreviewRef comment above):
  // handleRecomputeEmbedding depends on `service`/`ensureStoredEmbedding`/
  // `resetSamDecoder`, all declared after useCellposeConfig's call site below.
  const handleRecomputeEmbeddingRef = React.useRef<(modelType: string) => Promise<void>>(async () => {});
  const [isRunningCellpose, setIsRunningCellpose] = useState(false);
  const [livePreviewReady, setLivePreviewReady] = useState(false);
  // True after ANY successful Cellpose run, local Pyodide flows path or full
  // server fallback alike — unlike livePreviewReady (which only means
  // "instant slider recompute is available"), this just drives the config
  // dialog's Compute Flow Field -> Refine Results auto-collapse.
  const [hasCellposeResult, setHasCellposeResult] = useState(false);
  // Bumped once per completed Cellpose run (success, even with zero masks) —
  // drives the dialog's Compute Flow Field -> Refine Results auto-collapse
  // on every run, not just the first, so a re-run after the user manually
  // reopens the section still collapses it back.
  const [cellposeCompletedRunId, setCellposeCompletedRunId] = useState(0);
  // Declared ahead of its usual position (alongside the other CLAHE state
  // below) so it can be passed into useCellposeConfig's opts here.
  const [isCLAHEActive, setIsCLAHEActive] = useState(false);

  // Also declared ahead of their usual position, for the same reason: the
  // Recompute-embedding button's visibility (round 34b) needs to know which
  // model types have a stored embedding for the current image, which needs
  // both of these.
  const [currentImageStem, setCurrentImageStem] = useState<string | null>(null);
  const [datasetIndex, setDatasetIndex] = useState<DatasetIndex | null>(null);
  // The last read of it failed for another reason than a refusal.
  const [indexFailed, setIndexFailed] = useState(false);
  // Model types with a stored embedding for the current image (round 34's
  // SamBoxModelDialog badge, round 34b's CellposeConfigDialog Recompute
  // button). `model_types` is annotation-broker 0.9.0+; a missing field
  // (0.8.0 back-compat) means only `model_type` is known.
  const currentImageEmbeddingEntry = currentImageStem ? datasetIndex?.embeddings?.[currentImageStem] : undefined;
  const embeddedModelTypes = currentImageEmbeddingEntry
    ? currentImageEmbeddingEntry.model_types ?? [currentImageEmbeddingEntry.model_type]
    : [];

  // Aborts the in-flight model-runner request (flows path or plain
  // server fallback) when the user cancels out of the dialog mid-run. Null
  // whenever no Cellpose run is in flight, so calling .abort() unconditionally
  // from the dialog's Cancel button is always safe.
  const cellposeAbortRef = useRef<AbortController | null>(null);

  const { config: cellposeConfig, setConfig: setCellposeConfig, openDialog: openCellposeConfig, closeDialog: closeCellposeConfig, dialogOpen: cellposeConfigOpen, dialogElement: cellposeDialogElement } = useCellposeConfig({
    onRun: (config) => runCellposeRef.current(config),
    isRunning: isRunningCellpose,
    // The flows + Pyodide path keeps the dialog open so the instant sliders
    // can keep tweaking the preview without forcing the user to re-open it.
    keepOpenAfterApply: true,
    livePreviewReady,
    resultReady: hasCellposeResult,
    completedRunId: cellposeCompletedRunId,
    microSamAvailable,
    cellposeAvailable,
    onDialogOpen: probeAvailability,
    claheActive: isCLAHEActive,
    // Counted fresh at click time (not cached in state) so a mask drawn or
    // AI-generated while the dialog is open (it stays open across runs) is
    // reflected immediately. Preview features aren't committed masks yet, so
    // they don't count toward "existing masks" for the warning gate.
    getExistingMaskCount: () =>
      (getVectorSource?.()?.getFeatures().filter((f) => !f.get('_cellpose_preview')).length) ?? 0,
    onShowPreview: (config) => showPreviewRef.current(config),
    needsRerun: (config) => needsRerunRef.current(config),
    onCancelRun: () => cellposeAbortRef.current?.abort(),
    onRecomputeEmbedding: (modelType: string) => handleRecomputeEmbeddingRef.current(modelType),
    embeddedModelTypes,
    embeddedModelTypesLoading: !datasetIndex,
    onMeasureDiameter: (currentConfig, onMeasured) => {
      setCellposeConfig(currentConfig);
      measureCallbackRef.current = (px: number) => {
        setCellposeConfig((prev: CellposeConfig) => ({ ...prev, diameter: Math.round(px) }));
        openCellposeConfig();
        onMeasured(px);
      };
      setMeasurePhase('first');
      setMeasurePt1(null);
      setMeasureScreenPt1(null);
      setMeasureScreenMouse(null);
    },
  });

  const { claheConfig, setClaheConfig, dialogOpen: claheDialogOpen, openDialog: openCLAHEDialog, closeDialog: closeCLAHEDialog } = useCLAHE();
  
  // AnnotatePage is only ever rendered inside ColabPage's <KernelProvider>
  // (see ColabPage.tsx), so the shared kernel is always available here. A
  // second, uninitialized local kernel used to be kept as a fallback, but it
  // was dead code that booted its own full Pyodide instance in parallel with
  // the shared one as soon as anything requested a kernel, which starved the
  // main thread badly enough to stall canvas mounting.
  const sharedKernel = useSharedKernelIfAvailable();
  const kernel = sharedKernel!;
  const kernelReady = kernel.isReady;
  const executeCode = kernel.executeCode;

  // The shared kernel (from ColabPage's KernelProvider) stays idle until
  // something calls requestKernel(). That used to only happen from the CLAHE
  // toggle handler below, but this page's core Cellpose-SAM live-preview
  // flow (runCellposeFlowsPipeline / maskGen) also needs kernelReady, and a
  // user landing on the annotate page has already committed to interacting
  // with images, so request it as soon as this page mounts rather than
  // waiting for CLAHE specifically. Deliberately mount-once (empty deps): the
  // KernelProvider's context value is a fresh object on every render (its
  // kernelStatus ticks through many states during boot), so depending on
  // `sharedKernel` here re-fires this effect dozens of times a second for the
  // whole boot window and starves the page's own rendering. requestKernel()
  // itself is a stable, idempotent useCallback, so reading it once on mount
  // is sufficient.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => {
    sharedKernel?.requestKernel?.();
  }, []);

  // Pyodide-side mask gen — only used when the server returns flows-only.
  // The hook lazily installs scipy + execs public/cellpose_mask_gen.py on the
  // first compute. While the kernel boots silently, the AI tool stays on the
  // existing server path (runCellpose) automatically — see handleRunCellpose.
  const maskGen = useCellposeMaskGen(executeCode, kernelReady);

  // Declared ahead of its usual position (alongside the other
  // useAnnotationStore selectors below) since several effects further down
  // (CLAHE, embedding invalidation, kernel sync) key off it.
  const imageUrl = useAnnotationStore((s) => s.imageUrl);
  // Which of the 6 uSAM generalists the Interactive Segmentation (sambox) tool
  // decodes with. Chosen via the model-selection dialog, persisted in the store.
  const samBoxModelType = useAnnotationStore((s) => s.samBoxModelType);
  const setSamBoxModelType = useAnnotationStore((s) => s.setSamBoxModelType);
  const setActiveTool = useAnnotationStore((s) => s.setActiveTool);
  const [samBoxConfigOpen, setSamBoxConfigOpen] = useState(false);

  // In-browser μSAM box decoder: fetches the ONNX decoder, embeds each image
  // once, decodes each drawn box locally. See handleSamBox below. Round 34b:
  // nothing downloads or encodes on its own; `ensureSession` is called
  // imperatively from handleStartAnnotating below, only once the user clicks
  // "Start annotating" in the model dialog.
  const {
    decodeBox: decodeSamBox,
    reset: resetSamDecoder,
    setEmbeddingLoader,
    decoderReady,
    loadedModelType,
    ensureSession,
  } = useMicroSamDecoder(service);
  // Guards against overlapping box decodes (dev-rule #10).
  const samDecodeInFlightRef = useRef(false);
  // Mirror of currentImageStem for use inside stable callbacks/effects.
  const currentImageStemRef = useRef<string | null>(null);
  // The decode handle for the image currently on screen. It has to outlive
  // `loadImageByStem` because a non-browser format's `displayUrl()` is an
  // object URL that the handle owns and revokes on `close()` — closing it at
  // the end of the load would blank the viewer. So the previous handle is
  // closed only once the next one has replaced it.
  const imageSourceRef = useRef<ImageSourceHandle | null>(null);
  // The stem/handle pair currently painted, published only once the swap into
  // `imageSourceRef` is done. The materialisation effect below keys off this
  // rather than off `currentImageStem`, which is set *before* the source
  // opens and would hand the effect the outgoing image's handle.
  const [loadedSource, setLoadedSource] = useState<{
    stem: string;
    handle: ImageSourceHandle;
  } | null>(null);
  // Stems this tab has already tried to materialise. Attempt-scoped, not
  // success-scoped: a failed copy must not re-run on every kernel restart or
  // every time the user pages back to the image, or a dataset of oversized
  // stores would grind the page down re-reading them.
  const materialiseTriedRef = useRef<Set<string>>(new Set());
  // Holds μSAM back until a linked image has its copy in the dataset.
  const copyGate = useRef(new CopyGate()).current;
  // Full-resolution size per stem. The store holds the size on screen, which
  // lags behind the stem while another image opens.
  const imageSizes = useRef(new Map<string, { width: number; height: number }>()).current;
  // Per-image memoization of the compute+upload step (the expensive part) so
  // eager-load, AIS, and the box loader all dedupe to a single encode. Presigned
  // GET urls expire, so only the "is it stored" promise is cached here; a fresh
  // download url is fetched on each use.
  const ensuredEmbeddingRef = useRef<Map<string, Promise<void>>>(new Map());
  // Set to `${stem}:${modelType}` once that pair's embedding is confirmed
  // stored (12A: drives the AI Box tool's "ready" state, distinct from the
  // service being reachable). Keyed on the model too, not just the image,
  // so switching models on the same image doesn't read stale-true from the
  // previous model's completed embedding (round 34 rework).
  const [embeddingReadyKey, setEmbeddingReadyKey] = useState<string | null>(null);

  // Ensure the μSAM embedding for `imageStem`+`modelType` is computed and
  // stored in the session artifact, then return a fresh presigned GET url for
  // the stored `.npz`. The expensive encode+upload is memoized (keyed on
  // stem+model); the GET url is re-fetched each call because presigned urls
  // expire. Both the box decoder and AIS pre-seg read the same `.npz` this
  // produces.
  //
  // Stale-embedding guard (round 34, see project memory on the embedding
  // cache-poisoning incident): the encode source and target dimensions are
  // never taken from a closure-captured value (an earlier `sourceUrl` param
  // did exactly that, reading `originalImageUrl || imageUrl`, which can be
  // stale relative to `imageStem` during a fast image switch since
  // `currentImageStem` updates before those store fields catch up). Instead
  // the encode always reads `urls.image_read_url`, minted by the SAME
  // `get_embedding_urls` call as the upload target, and the target
  // dimensions are read fresh from the store right before the compute call.
  // In-flight requests are tagged with their stem and their result is
  // discarded (never uploaded) if the active image changes mid-flight.
  const ensureStoredEmbedding = useCallback(
    async (imageStem: string, modelType: string): Promise<string> => {
      if (!service) throw new Error('The micro-sam segmentation service is unavailable');
      const cache = ensuredEmbeddingRef.current;
      const cacheKey = `${imageStem}:${modelType}`;
      let stored = cache.get(cacheKey);
      if (!stored) {
        const size = imageSizes.get(imageStem);
        if (!size) throw new Error('The image is still loading');
        stored = storeEmbedding({
          service,
          gate: copyGate,
          stem: imageStem,
          modelType,
          activeStem: () => currentImageStemRef.current,
          size,
        }).catch((e) => {
          // Drop the entry so a later box/AIS request retries the encode+upload.
          cache.delete(cacheKey);
          throw e;
        });
        cache.set(cacheKey, stored);
      }
      await stored;
      const urls = await service.getEmbeddingUrls(imageStem, modelType);
      if (!urls.exists) throw new Error('μSAM embedding is unavailable after upload');
      return urls.read_url;
    },
    [service, copyGate, imageSizes],
  );

  // Clear the stored μSAM embedding for `modelType` on the current image
  // (round 34's per-model "Recompute embedding" action, surfaced from both
  // SamBoxModelDialog and CellposeConfigDialog). If `modelType` is the model
  // currently in use for the sambox tool, also evict the in-memory decoder
  // embedding and re-encode immediately so the next box draw isn't left
  // waiting on a cold cache.
  const handleRecomputeEmbedding = useCallback(
    async (modelType: string) => {
      const stem = currentImageStemRef.current;
      if (!service || !stem) return;
      try {
        await service.removeMicroSamEmbedding(stem, modelType);
        ensuredEmbeddingRef.current.delete(`${stem}:${modelType}`);
        if (modelType === samBoxModelType) {
          resetSamDecoder();
          ensureStoredEmbedding(stem, modelType)
            .then(() => setEmbeddingReadyKey(`${stem}:${modelType}`))
            .catch((e) => {
              console.warn('[AnnotatePage] μSAM re-embedding after recompute failed:', e?.message || e);
            });
        }
        try {
          setDatasetIndex(await service.getDatasetIndex());
        } catch {
          // Non-fatal: the dialogs' badges just won't refresh until the next poll.
        }
      } catch (e: any) {
        addBanner('Failed to recompute embedding', 'error', 6000, e?.message || String(e));
        throw e;
      }
    },
    [service, samBoxModelType, resetSamDecoder, ensureStoredEmbedding, addBanner],
  );

  useEffect(() => {
    handleRecomputeEmbeddingRef.current = handleRecomputeEmbedding;
  }, [handleRecomputeEmbedding]);

  // Round 34b: preparation only starts here, when the user clicks "Start
  // annotating" in the model dialog. Downloads the decoder and computes (or
  // reuses) this image's embedding for `modelType`, then activates the box
  // tool. Throws with a `describeSamBoxPrepareError`-friendly message on
  // failure; the dialog is responsible for catching it and staying open.
  const handleStartAnnotating = useCallback(
    async () => {
      const stem = currentImageStemRef.current;
      if (!stem) throw new Error('No image is loaded yet');
      const modelType = samBoxModelType;
      try {
        await Promise.all([
          ensureSession(modelType),
          ensureStoredEmbedding(stem, modelType).then(() =>
            setEmbeddingReadyKey(`${stem}:${modelType}`),
          ),
        ]);
      } catch (e) {
        throw new Error(describeSamBoxPrepareError(e));
      }
      if (service) {
        try {
          setDatasetIndex(await service.getDatasetIndex());
        } catch {
          // Non-fatal: the dialog's Recompute badge just won't refresh until the next poll.
        }
      }
      setSamBoxConfigOpen(false);
      setActiveTool('sambox');
    },
    [samBoxModelType, ensureSession, ensureStoredEmbedding, setActiveTool, service],
  );

  // Cache for the network's raw (dP, cellprob). One entry per unique
  // (image, model, diameter, clahe) combination — any change there needs a
  // fresh GPU round-trip. The instant sliders read this cache and never hit
  // the network.
  const flowsCacheRef = useRef<KeptFlows | null>(null);
  // The settings behind the Cellpose masks on screen, also when no flows are kept.
  const shownRunRef = useRef<ShownRun | null>(null);
  // The masks on screen now come from elsewhere, so there is nothing to refine.
  const forgetFlows = useCallback(() => {
    flowsCacheRef.current = null;
    shownRunRef.current = null;
    setLivePreviewReady(false);
  }, []);
  // Monotonic counter guarding runCellposeFlowsPipeline against overlapping
  // invocations: the initial Run and a debounced instant-slider recompute
  // (or two rapid slider drags) can both be in flight at once, with no
  // ordering guarantee on which resolves first. Each call snapshots the
  // counter on entry and re-checks it (plus the image stem) right before
  // applying results, so a call that's no longer the latest — or whose
  // image has since changed — discards its output instead of painting
  // stale/mismatched polygons onto the current preview.
  const flowsRunSeqRef = useRef(0);
  // Same idea for image loads. Opening an image now fetches the caller's
  // saved annotation for it, so a fast switch between two images must not let
  // the slower restore paint the wrong image's masks onto the canvas.
  const imageLoadSeqRef = useRef(0);
  // An image that arrives after the page was left belongs to nobody. The store
  // it would go into is the one the next page shows its image from. NaN equals
  // no number, so every load is out of date from then on.
  useEffect(() => {
    imageLoadSeqRef.current = 0;
    return () => { imageLoadSeqRef.current = NaN; };
  }, []);
  /**
   * The banner explaining why the current image could not be opened.
   *
   * Held so the next load can take it down. It has no timeout, because the
   * empty viewer it explains has none either.
   */
  const imageErrorBannerRef = useRef<number | null>(null);
  // True once the canvas has been mutated since the last point at which it
  // matched what is stored (image open, restore, or a successful save).
  // Annotation lives only in the OpenLayers vector source until Save, so this
  // is the only thing standing between a stray tab close and lost work.
  const hasUnsavedRef = useRef(false);
  const lastRunRef = useRef<LastRun | null>(null);

  const [kernelPackagesInstalled, setKernelPackagesInstalled] = useState(false);

  // Install scikit-image in the kernel once it's ready
  useEffect(() => {
    if (!kernelReady || !executeCode || kernelPackagesInstalled) return;
    const install = async () => {
      console.log('[AnnotatePage] Installing CLAHE packages in kernel...');
      await executeCode(`
import micropip
await micropip.install(['scikit-image', 'numpy', 'Pillow'])
print('CLAHE packages ready')
`, {
        onOutput: (o) => console.log('[Kernel]', o.content),
      });
      setKernelPackagesInstalled(true);
      console.log('[AnnotatePage] CLAHE kernel packages installed');
    };
    install();
  }, [kernelReady, executeCode, kernelPackagesInstalled]);

  const imageWidth = useAnnotationStore((s) => s.imageWidth);
  const imageHeight = useAnnotationStore((s) => s.imageHeight);
  const setImageInfo = useAnnotationStore((s) => s.setImageInfo);
  const setIsLoading = useAnnotationStore((s) => s.setIsLoading);
  const error = useAnnotationStore((s) => s.error);
  // The store outlives this page. What is still running when the page is left
  // must not write into the next one, which may be another person's.
  const onPageRef = useRef(true);
  useEffect(() => { onPageRef.current = true; return () => { onPageRef.current = false; }; }, []);
  const setError = useCallback((message: string | null) => {
    if (onPageRef.current) useAnnotationStore.getState().setError(message);
  }, []);
  const pushUndo = useAnnotationStore((s) => s.pushUndo);
  const activeLabel = useAnnotationStore((s) => s.activeLabel);
  // The owner's examples of the label being annotated, refetched on a switch.
  const labelExamples = useLabelExamples(service, activeLabel?.id, activeLabel?.color ?? '#e69f00');
  const labels = useAnnotationStore((s) => s.labels);
  const setActiveLabel = useAnnotationStore((s) => s.setActiveLabel);
  const [markedEmpty, setMarkedEmpty] = useState<Set<string>>(new Set());
  const markedEmptyRef = useRef(markedEmpty);
  markedEmptyRef.current = markedEmpty;
  // Whether the active label has masks on the canvas (re-read on edits).
  const [activeHasMasks, setActiveHasMasks] = useState(false);

  const [isSaving, setIsSaving] = useState(false);
  const [isLoadingImage, setIsLoadingImage] = useState(false);
  const [hasLoadedOnce, setHasLoadedOnce] = useState(false);
  const [clearConfirmOpen, setClearConfirmOpen] = useState(false);
  const [maskFilterOpen, setMaskFilterOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);

  const [isLowContrast, setIsLowContrast] = useState(false);
  const [originalImageUrl, setOriginalImageUrl] = useState<string | null>(null);
  // Data URL of the CLAHE-enhanced pixels (set alongside isCLAHEActive).
  // Segmentation defaults to the raw image; this is only sent to either
  // backend when the "Use contrast enhanced image" checkbox in the Full
  // Image Segmentation dialog is checked (see handleRunCellpose).
  const [claheEnhancedUrl, setClaheEnhancedUrl] = useState<string | null>(null);
  const [resetView, setResetView] = useState<(() => void) | undefined>(undefined);
  const [getVectorSource, setGetVectorSource] = useState<(() => VectorSource | null) | undefined>(undefined);
  // Mirror of the accessor above that is readable from a callback created
  // before `AnnotationViewer` mounted and registered it. The deep-link load
  // path starts as soon as the service resolves, which can be earlier, and a
  // closure that captured `undefined` would silently have no canvas to work
  // on. See `waitForVectorSource`.
  const getVectorSourceRef = useRef<(() => VectorSource | null) | undefined>(undefined);
  useEffect(() => {
    getVectorSourceRef.current = getVectorSource;
  }, [getVectorSource]);
  const [getImageLayer, setGetImageLayer] = useState<(() => ImageLayer<Static> | null) | undefined>(undefined);
  const [getOlMap, setGetOlMap] = useState<(() => OlMap | null) | undefined>(undefined);

  // Diameter measurement state
  type MeasurePhase = 'idle' | 'first' | 'second';
  const [measurePhase, setMeasurePhase] = useState<MeasurePhase>('idle');
  const [measurePt1, setMeasurePt1] = useState<[number, number] | null>(null);
  const [measureScreenPt1, setMeasureScreenPt1] = useState<[number, number] | null>(null);
  const [measureScreenMouse, setMeasureScreenMouse] = useState<[number, number] | null>(null);
  const measureCallbackRef = useRef<((px: number) => void) | null>(null);

  const handleResetViewReady = useCallback((fn: () => void) => {
    setResetView(() => fn);
  }, []);

  const handleVectorSourceReady = useCallback((fn: () => VectorSource | null) => {
    setGetVectorSource(() => fn);
  }, []);

  const handleImageLayerReady = useCallback((fn: () => ImageLayer<Static> | null) => {
    setGetImageLayer(() => fn);
  }, []);

  const handleMapReady = useCallback((fn: () => OlMap | null) => {
    setGetOlMap(() => fn);
  }, []);

  // Selection-aware Expand-Mask/merge handler exposed by AnnotationViewer, so
  // the toolbar button can trigger the same logic as the "A" shortcut.
  const attemptExpanderOrMergeRef = useRef<(() => void) | null>(null);
  const handleExpanderActionReady = useCallback((fn: () => void) => {
    attemptExpanderOrMergeRef.current = fn;
  }, []);
  const handleExpanderClick = useCallback(() => {
    attemptExpanderOrMergeRef.current?.();
  }, []);
  const handleMergeToast = useCallback(
    (message: string) => {
      addBanner(message, 'warning', 4000);
    },
    [addBanner],
  );

  const handleZoomIn = useCallback(() => {
    const view = getOlMap?.()?.getView();
    if (view) view.animate({ zoom: (view.getZoom() ?? 0) + 1, duration: 200 });
  }, [getOlMap]);

  const handleZoomOut = useCallback(() => {
    const view = getOlMap?.()?.getView();
    if (view) view.animate({ zoom: (view.getZoom() ?? 0) - 1, duration: 200 });
  }, [getOlMap]);

  const [allAnnotatedInfo, setAllAnnotatedInfo] = useState<AllAnnotatedResult | null>(null);
  const [noImagesInfo, setNoImagesInfo] = useState<NoImagesResult | null>(null);

  // Timestamp of the last successful index fetch, used to decide whether a
  // tab refocus should silently refetch (colab-rework-plan.md §14b item 4).
  const lastIndexFetchAtRef = useRef<number>(0);

  // Image picker: lets a user jump to any image in the dataset (already
  // annotated or not). Every image opens with a clean slate; no prior
  // annotation is auto-loaded.
  const [refinePickerOpen, setRefinePickerOpen] = useState(false);

  // Set when the broker rejects get_dataset_index with a role-too-low
  // PermissionError (colab-rework-plan.md F5: private datasets require
  // login; anonymous/under-privileged callers get a login prompt instead
  // of the generic error banner).
  const [permissionDenied, setPermissionDenied] = useState(false);

  // The dataset's labels, in an order that does not change under the user.
  // `loading` until a number and a click can be trusted (see the hook).
  const { loading: labelsLoading, orderUnknown: labelOrderUnknown, waitForLabels } = useDatasetLabels({
    connected: !!service && !permissionDenied,
    order: datasetIndex ? datasetIndex.labels ?? NO_LABELS : null,
    orderFailed: indexFailed,
    artifactManager,
    artifactId: serviceConfig?.artifactId,
    sessionLabel: serviceConfig?.label,
  });

  // Whether it was the DATASET INDEX READ that was refused, as opposed to some
  // later action.
  //
  // `permissionDenied` is set from three places: this page's initial index
  // read, a refused image load, and a refused SAVE. Those are not the same
  // situation, and the difference only started to matter once the tool panels
  // began being withheld rather than dimmed. Saving on a PUBLIC dataset
  // always requires a login, by design, so an anonymous visitor who annotates
  // a public image and presses Save sets `permissionDenied` on a dataset they
  // can read perfectly well. Gating the panels on that flag would take the
  // whole toolbar away from them, mid-task, until the recheck poll cleared it.
  //
  // So the panels are gated on THIS flag, which only the index read sets, and
  // which means what the finding was about: the visitor cannot read the
  // dataset at all, so there is nothing for a tool to act on. Everything else
  // about `permissionDenied`, including the access card and its poll, is
  // unchanged.
  const [indexRefused, setIndexRefused] = useState(false);
  /** The card came up because of a save, on a dataset that can be read. */
  const [saveRefused, setSaveRefused] = useState(false);

  // Somebody logged out on this page. It may take a while until a connection
  // without the login is refused, and with the network down it never is, so
  // this does not wait for that: only a dataset known to be public stays.
  const [wasSignedIn, setWasSignedIn] = useState(false);
  /** Whose page this is: the last one who was logged in on it. */
  const personRef = useRef<string | null>(null);
  useEffect(() => {
    if (!user?.email) return;
    setWasSignedIn(true);
    personRef.current = user.id;
  }, [user?.email, user?.id]);
  const loggedOut = wasSignedIn && !user?.email;
  /** Nothing of the dataset may be seen. The drawing is hidden, not lost: it is there after a login. */
  const withheld = indexRefused || (loggedOut && !openToAll);

  // Auto-open the tutorial on a first visit, but ONLY once ACCESS IS KNOWN.
  //
  // It used to open on mount, before access was known. Measured on the live
  // page, logged out, against a dataset the visitor may not read: the
  // thirteen-step guide opened ON TOP of the "This dataset is private" card,
  // so the first thing a visitor met was a tour of tools they cannot use,
  // covering the sentence that explains why. And because it writes the
  // once-ever flag as it opens, that visit BURNED the guide: the visitor never
  // saw it again, including on the first dataset they could read.
  //
  // `hasLoadedOnce` is not the condition, and a review measured why. The
  // `&image=<stem>` deep link sets it as soon as the service resolves (see the
  // fast path below), which happens BEFORE `get_dataset_index` has answered,
  // and `permissionDenied` comes from that answer. So on such a link the gate
  // saw `hasLoadedOnce` true and `permissionDenied` still false, opened the
  // guide and burned the flag; the effect under this one then hid it again
  // when the denial arrived. Measured logged out against a private dataset:
  // with `&image=`, guide shown and flag '1'; without it, neither.
  //
  // `datasetIndex` is the honest condition, because it is set only when
  // `get_dataset_index` SUCCEEDED. Both are kept: the index proves access, and
  // `hasLoadedOnce` keeps the guide from opening over a still-loading page.
  useEffect(() => {
    if (permissionDenied || !datasetIndex || !hasLoadedOnce) return;
    try {
      const seen = localStorage.getItem('bioimage-annotation-tutorial-seen');
      if (!seen) {
        setHelpOpen(true);
        localStorage.setItem('bioimage-annotation-tutorial-seen', '1');
      }
    } catch { /* ignore */ }
  }, [permissionDenied, datasetIndex, hasLoadedOnce]);

  // And close it if a denial arrives while it is open, for the same reason.
  useEffect(() => {
    if (permissionDenied) setHelpOpen(false);
  }, [permissionDenied]);

  // Request-access flow (colab-rework-plan.md §13 item 4): a logged-in,
  // permission-denied visitor can ask the broker for a role instead of
  // just staring at a dead end. `already_has_access` means a role was
  // granted moments ago and the page's stale permission check just needs
  // to re-run, so it reuses the same reconnect path as a manual retry.
  const [requestAccessState, setRequestAccessState] = useState<'idle' | 'requesting' | 'requested' | 'error'>('idle');
  const [requestAccessError, setRequestAccessError] = useState<string | null>(null);

  // Fetch the dataset index once the broker connection is up.
  useEffect(() => {
    if (!service) return;
    let cancelled = false;
    setPermissionDenied(false);
    setSaveRefused(false);
    setIndexRefused(false);
    setIndexFailed(false);
    setRequestAccessState('idle');
    setRequestAccessError(null);
    service.getDatasetIndex()
      .then((index) => {
        if (!cancelled) {
          setDatasetIndex(index);
          // Read without a login, so nobody needs one to see it.
          if (index.role === 'public') setOpenToAll(true);
          lastIndexFetchAtRef.current = Date.now();
        }
      })
      .catch((err: any) => {
        if (cancelled) return;
        const message = err.message || 'Failed to load dataset index';
        // Classify BEFORE logging. Being signed out of, or under-privileged
        // on, a private dataset is the normal answer to this request, not a
        // fault, and the broker answers it with a `RemoteError` whose message
        // carries a full server-side traceback. Logging the rejection object
        // first meant anyone who opened devtools on a link they cannot read
        // met a stack trace, which reads as a crash on what is in fact a
        // working refusal.
        const refused = isPermissionRefusal(message);
        if (refused) {
          setPermissionDenied(true);
          setIndexRefused(true);
          // Short, and deliberately not the error object: enough to find this
          // path in a console log, with no traceback. The refusal is still
          // handled, which is the part that matters; silencing the log while
          // leaving it unhandled would only move the problem.
          console.info('[AnnotatePage] dataset index refused: this visitor may not read this dataset');
        } else {
          console.error('[AnnotatePage] Failed to load dataset index:', err);
          setError(message);
          setIndexFailed(true);
        }
      });
    return () => { cancelled = true; };
  }, [service, setError]);

  // Presigned read URLs (image, embedding, geojson) expire after about an
  // hour; a long-idle tab can sit well past that. On tab refocus, silently
  // refetch the index if it is more than ~20 minutes old so the URLs are
  // fresh again (colab-rework-plan.md §14b item 4). No user-facing error on
  // failure: this is a best-effort background refresh, not a load path.
  useEffect(() => {
    const STALE_MS = 20 * 60 * 1000;
    const handleVisibility = () => {
      if (document.visibilityState !== 'visible') return;
      if (!service) return;
      if (Date.now() - lastIndexFetchAtRef.current < STALE_MS) return;
      service.getDatasetIndex()
        .then((index) => {
          setDatasetIndex(index);
          lastIndexFetchAtRef.current = Date.now();
        })
        .catch((err: any) => {
          logBrokerFailure('[AnnotatePage] Silent index refetch on visibilitychange failed', err, 'warn');
        });
    };
    document.addEventListener('visibilitychange', handleVisibility);
    return () => document.removeEventListener('visibilitychange', handleVisibility);
  }, [service]);

  // Retry after a connect or dataset-index failure: clear the stale error
  // and tear the Hypha connection down so useHyphaService reconnects from
  // scratch, which in turn re-triggers the dataset-index fetch above once
  // the new `service` lands.
  const handleRetryConnection = useCallback(() => {
    setError(null);
    setPermissionDenied(false);
    setSaveRefused(false);
    setIndexRefused(false);
    retryService();
  }, [setError, retryService]);

  // Auto-recheck access while the "Access needed" dialog is shown (§22 item
  // 6): an owner approving a pending request should make the dialog vanish
  // and unblock the page on its own, without a manual reload. Reuses the
  // same getDatasetIndex() call as the initial load, since success both
  // confirms the new role and supplies the index needed to proceed.
  useEffect(() => {
    if (!permissionDenied || !service) return;
    const poll = async () => {
      try {
        const index = await service.getDatasetIndex();
        setDatasetIndex(index);
        lastIndexFetchAtRef.current = Date.now();
        setPermissionDenied(false);
        setSaveRefused(false);
        // The read just SUCCEEDED, so whatever refused it no longer does and
        // the panels come back as the card goes away.
        setIndexRefused(false);
      } catch {
        // still denied, wait for the next tick
      }
    };
    const id = setInterval(poll, 12_000);
    return () => clearInterval(id);
  }, [permissionDenied, service]);

  const handleRequestAccess = useCallback(async () => {
    if (!service) return;
    setRequestAccessState('requesting');
    setRequestAccessError(null);
    try {
      const result = await service.requestAccess('annotator');
      if (result.status === 'already_has_access') {
        handleRetryConnection();
      } else {
        setRequestAccessState('requested');
      }
    } catch (err: any) {
      setRequestAccessState('error');
      setRequestAccessError(err.message || 'Failed to request access.');
    }
  }, [service, handleRetryConnection]);

  // Detect low contrast by sampling luminance values from the loaded image.
  // Returns true when the 5th–95th percentile luminance range is below 60/255.
  const detectLowContrast = useCallback(async (source: ImageSourceHandle): Promise<boolean> => {
    try {
      const SAMPLE = 256; // downscale to at most 256×256 for speed
      const scale = Math.min(1, SAMPLE / Math.max(source.width, source.height));
      const w = Math.max(1, Math.round(source.width * scale));
      const h = Math.max(1, Math.round(source.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d')!;
      // The coarsest level that still covers 256 px is plenty for a
      // percentile read, and on a pyramid it is a fraction of the bytes.
      ctx.drawImage(await source.getDrawable(source.levelForLongAxis(SAMPLE)), 0, 0, w, h);
      const data = ctx.getImageData(0, 0, w, h).data;
      const lumas: number[] = [];
      for (let i = 0; i < data.length; i += 4) {
        lumas.push(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
      }
      lumas.sort((a, b) => a - b);
      const p5 = lumas[Math.floor(lumas.length * 0.05)];
      const p95 = lumas[Math.floor(lumas.length * 0.95)];
      return (p95 - p5) < 60;
    } catch {
      return false;
    }
  }, []);

  // Watch the vector source for edits.
  //
  // Every feature in the source counts, Cellpose preview polygons included.
  // `_cellpose_preview` marks a polygon that the NEXT run may replace, which
  // is why `getExistingMaskCount` skips them for the overwrite warning, but
  // it does not mean "not the user's work": `exportGeoJSON` and
  // `renderInstanceSegmentationPNG` both take `getFeatures()` unfiltered, so
  // a preview polygon is saved exactly like a hand-drawn one. Exempting them
  // here would let a whole AI-assisted run be discarded without a prompt.
  useEffect(() => {
    const vs = getVectorSource?.();
    if (!vs) return;
    const mark = () => {
      hasUnsavedRef.current = true;
    };
    vs.on('addfeature', mark);
    vs.on('removefeature', mark);
    vs.on('changefeature', mark);
    return () => {
      vs.un('addfeature', mark);
      vs.un('removefeature', mark);
      vs.un('changefeature', mark);
    };
    // The viewer makes a new source for every image, before this runs.
  }, [getVectorSource, imageUrl]);

  // Says what the drawing is for, for as long as it is being made.
  useEffect(() => {
    if (!drawsExample || !currentImageStem || !serviceConfig?.label) return undefined;
    const id = addBanner(`Draw an example of ${serviceConfig.label}, then save. Annotators will see it.`, 'info', 0);
    return () => removeBanner(id);
  }, [drawsExample, currentImageStem, serviceConfig?.label, addBanner, removeBanner]);

  const helpTexts = usePanelExpansion((st) => st.helpTexts);
  const toggleHelpTexts = usePanelExpansion((st) => st.toggleHelpTexts);
  const setOwnColour = useAnnotationStore((st) => st.setOwnColour);
  const hiddenLabels = useAnnotationStore((st) => st.hiddenLabels);
  const toggleLabelHidden = useAnnotationStore((st) => st.toggleLabelHidden);
  const maskOpacity = useAnnotationStore((st) => st.maskOpacity);
  const setMaskOpacity = useAnnotationStore((st) => st.setMaskOpacity);

  /** Make a label the one being drawn: from its row, its chip, or its number key. */
  const selectLabelById = useCallback((id: string) => {
    if (labelsLoading) return;
    const { labels: current } = useAnnotationStore.getState();
    const next = current.find((l) => l.id === id);
    if (!next) return;
    setActiveLabel(next);
  }, [setActiveLabel, labelsLoading]);

  // Number keys 1 to 8 select the dataset's labels in order (see the hook for
  // when a press is ignored).
  useLabelNumberKeys(selectLabelById);

  // Hidden labels belong to one dataset (see the store).
  const scopeHiddenLabels = useAnnotationStore((s) => s.scopeHiddenLabels);
  useEffect(() => {
    scopeHiddenLabels(sessionId ?? '');
  }, [sessionId, scopeHiddenLabels]);

  // Whether the ACTIVE label has masks here, for the "none in this image"
  // control. Drawing a mask of a label clears its "none" mark.
  useEffect(() => {
    const vs = getVectorSource?.();
    if (!vs || !activeLabel) return;
    const recheck = () => {
      const has = vs.getFeatures().some((f) => (f.get('label') ?? activeLabel.id) === activeLabel.id);
      setActiveHasMasks(has);
      if (has && markedEmptyRef.current.has(activeLabel.id)) {
        setMarkedEmpty((prev) => {
          const next = new Set(prev);
          next.delete(activeLabel.id);
          return next;
        });
      }
    };
    recheck();
    vs.on('addfeature', recheck);
    vs.on('removefeature', recheck);
    return () => {
      vs.un('addfeature', recheck);
      vs.un('removefeature', recheck);
    };
  }, [getVectorSource, activeLabel, imageUrl]);

  // "None in this image" marks belong to one image.
  useEffect(() => {
    setMarkedEmpty(new Set());
  }, [currentImageStem]);

  // Tab close, reload, and navigation away from the SPA. The browser shows
  // its own generic wording here, so there is no message to write.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!hasUnsavedRef.current) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, []);

  // In-app navigation. `HashRouter` is not a data router, so `useBlocker` is
  // unavailable and each in-app exit has to ask for itself.
  const confirmLeaveWithUnsavedWork = useCallback(() => {
    if (!hasUnsavedRef.current) return true;
    return window.confirm(
      'You have annotation changes that have not been saved. Leaving this page discards them. Leave anyway?',
    );
  }, []);

  // Resolve the OL vector source, waiting for `AnnotationViewer` to mount and
  // register it if it has not yet. Reads the ref, never the captured state,
  // so a callback created before the viewer existed still sees it.
  //
  // This is load-bearing rather than defensive. On a fresh page load the
  // `&image=<stem>` fast path fires the moment the service resolves, which
  // beats the viewer's registration, so the restore below genuinely did find
  // no canvas and returned without drawing anything or saying so: exactly the
  // empty-canvas-over-an-annotated-image symptom it exists to fix.
  const waitForVectorSource = useCallback(async (timeoutMs = 15000): Promise<VectorSource | null> => {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const vs = getVectorSourceRef.current?.();
      if (vs) return vs;
      if (Date.now() >= deadline) return null;
      await new Promise((r) => setTimeout(r, 100));
    }
  }, []);

  // Fetch the caller's own latest annotation for (label, stem) and put it
  // back on the canvas, through a hook so the identity rule that the image
  // loader relies on lives beside the reason for it, and is testable. See
  // `useRestoreSavedAnnotation`.
  const savedMasksPageRef = useRef({ reopen: () => {}, save: (_agreed: string[]) => {} });
  const {
    readRef, restore: restoreSavedAnnotation, forget: forgetSavedMasks, saved: savedMasksSaved,
    hideFailure: hideRestoreFailure, mayWrite, dialog: replaceSavedDialog,
  } = useSavedMasks({
    service,
    waitForVectorSource,
    addBanner,
    activeLabel,
    labels,
    waitForLabels,
    imageLoadSeqRef,
    hasUnsavedRef,
    removeBanner,
    image: loadedSource && loadedSource.stem === currentImageStem
      ? { stem: loadedSource.stem, height: loadedSource.handle.height }
      : null,
    setLoading: setIsLoadingImage,
    pageRef: savedMasksPageRef,
  });

  /**
   * Say that there is no next image, and why. One card at a time, and it stays
   * until an image has opened. The viewer goes away behind it, and with it the
   * canvas, so what was read for that canvas is forgotten. Kept, an empty new
   * canvas looked as if the user had removed every mask.
   */
  const showNoNextImage = useCallback((next: Exclude<NextImage, { stem: string }>, label: string) => {
    const done = next.none === 'done';
    setAllAnnotatedInfo(done
      ? { status: 'all_annotated', total: next.total, annotated: next.annotated, label, message: next.message }
      : null);
    setNoImagesInfo(done ? null : { status: next.none === 'waiting' ? 'waiting' : 'no_images', message: next.message });
    forgetSavedMasks();
    // The next image waits for the canvas of a new viewer, not for this one.
    getVectorSourceRef.current = undefined;
  }, [forgetSavedMasks]);

  // Load one image by stem: fetches a fresh presigned read url for just this
  // image (broker v0.5.0's `get_image_url`, public-min role) instead of
  // looking it up in a full index fetch. This call doesn't depend on
  // `datasetIndex`, which is what lets an `&image=<stem>` deep link render
  // before the index or the μSAM probe resolve.
  //
  // Two things happen around the image itself. The masks of the last image go
  // in the same step as its picture and its name, so none of the three can be
  // saved for another image. Then the caller's own saved annotation for this (label, stem) pair is fetched
  // and imported, so reopening an image shows the work already done on it.
  // Without that fetch the round trip is one-way: you can save, but you can
  // never come back and correct.
  const loadImageRef = useRef<(stem: string) => void>(() => {});
  const waitingRef = useRef<AbortController | null>(null);
  const datasetRoleRef = useRef<string | null>(null);
  datasetRoleRef.current = datasetIndex?.role ?? null;
  useEffect(() => () => waitingRef.current?.abort(), []);
  const loadImageByStem = useCallback(async (stem: string, showBanner = true) => {
    if (!service || !serviceConfig) return;
    const mySeq = ++imageLoadSeqRef.current;
    setIsLoadingImage(true);
    setError(null);
    // A previous image's failure is not this one's. Cleared here rather than
    // in the catch, so a banner that is still on screen from the last attempt
    // cannot be read as describing the image now loading.
    if (imageErrorBannerRef.current !== null) {
      removeBanner(imageErrorBannerRef.current);
      imageErrorBannerRef.current = null;
    }
    hideRestoreFailure();
    let bannerId = showBanner ? addBanner('Loading image...', 'loading', 0) : 0;
    waitingRef.current?.abort();
    const waiting = new AbortController();
    let cameLate = false;
    waitingRef.current = waiting;
    try {
      // Either a presigned file URL or a remote OME-Zarr store root; the
      // broker says which, and `imageSourceRefFor` is the one translation.
      //
      // An image that is not uploaded yet may take a while, or never come.
      const url = await imageUrlWhenHere(service, stem, {
        isManager: () => ['manager', 'owner'].includes(datasetRoleRef.current ?? ''),
        signal: waiting.signal,
        onWaiting: () => {
          if (bannerId) removeBanner(bannerId);
          bannerId = addBanner(WAITING_TEXT, 'loading', 0, undefined, { label: 'Stop waiting', onClick: () => waiting.abort() });
          cameLate = true;
        },
      });
      if (mySeq !== imageLoadSeqRef.current) return;
      if (cameLate) {
        removeBanner(bannerId);
        bannerId = addBanner('Loading image...', 'loading', 0);
      }
      const ref = imageSourceRefFor(url);

      const source = await openImageSource(ref);

      // EVERY await happens here, BEFORE the sequence guard, so that the guard
      // covers all of them and the page is then painted synchronously.
      //
      // The order matters and it is not stylistic. On main nothing was awaited
      // between the guard and setImageInfo, because a browser-native image was
      // already decoded by then. This branch adds sources where both of these
      // are network reads of a pyramid level plus a canvas.toBlob, so a guard
      // placed before them leaves a window of real duration. In that window:
      // open remote A, page to B, B passes its own guard and paints, then A's
      // displayUrl resolves and A's setImageInfo runs anyway. The viewer would
      // show A's pixels while currentImageStem is B, so the user annotates A
      // and the save goes to B. Nothing raises, and restoreSavedAnnotation's
      // own guards do not help, because it is the painted raster that is wrong.
      //
      // Computing before the guard also closes a leak: a stale handle is now
      // closed AFTER displayUrl has created its object URL, so close() revokes
      // it (imageSource.ts:349). Guarding first left that URL owned by an
      // already-closed handle and never revoked.
      let lowContrast: boolean;
      let displayUrl: string;
      try {
        lowContrast = await detectLowContrast(source);
        // For a browser-native format this resolves to the presigned url
        // itself, so OpenLayers still gets that url and nothing about the PNG
        // path changes.
        displayUrl = await source.displayUrl(VIEWER_LONG_AXIS_PX);
      } catch (err) {
        // The handle is ours until it reaches imageSourceRef, so a failure here
        // has to release it rather than leave it open for the catch below.
        source.close();
        throw err;
      }

      // A load the user has already switched away from must not replace the
      // current image, and must not strand the handle it just opened.
      if (mySeq !== imageLoadSeqRef.current) {
        source.close();
        return;
      }
      // From here on nothing can fail, so the last image goes and this one comes
      // in one step. Taking its masks and its name away any earlier left the last
      // picture on screen under the name of an image that did not open, and a
      // save stored what was drawn on it for the wrong image.
      setAllAnnotatedInfo(null);
      setNoImagesInfo(null);
      setIsCLAHEActive(false);
      setIsLowContrast(false);
      setOriginalImageUrl(null);
      setClaheEnhancedUrl(null);
      // Read through the ref, not the captured state: on the deep-link fast
      // path this callback can predate the viewer's registration. Nothing to
      // clear in that case, but when switching images it is what stops the
      // previous image's masks from being exported against this one's stem.
      const vs = getVectorSourceRef.current?.();
      if (vs) vs.clear();
      useAnnotationStore.setState({ undoStack: [], canUndo: false });
      hasUnsavedRef.current = false;
      // The masks read for the previous image say nothing about this one. Kept,
      // they made a save on an image that did not open store it as empty.
      forgetSavedMasks();
      setCurrentImageStem(stem);
      // The list of images, their sizes and the progress count it from now on.
      if (cameLate) service.getDatasetIndex().then(setDatasetIndex).catch(() => {});
      // Swap first, close after: the outgoing handle may own the object URL
      // that is still painted on screen.
      const previous = imageSourceRef.current;
      imageSourceRef.current = source;
      previous?.close();

      console.log('[AnnotatePage] Image loaded:', source.width, 'x', source.height);
      setIsLowContrast(lowContrast);
      setImageInfo(displayUrl, source.width, source.height);
      if (Math.max(source.width, source.height) > VIEWER_LONG_AXIS_PX) {
        // Said once, when it is true, because the alternative is a user
        // wondering why a slide they linked looks soft and concluding the
        // source is bad.
        addBanner(
          `Shown at reduced resolution (${VIEWER_LONG_AXIS_PX} px). Annotations `
            + 'are still saved at full resolution. For sharper pixels, link a '
            + 'region of the source instead of the whole image.',
          'info',
          8000,
        );
      }
      // Before the image is usable, so no press can get in ahead of the wait.
      if (source.readLevelNative) copyGate.expect(stem);
      imageSizes.set(stem, { width: source.width, height: source.height });
      setLoadedSource({ stem, handle: source });
      setHasLoadedOnce(true);
      // main passed `img.naturalHeight`; the equivalent on a source handle is
      // `source.height`, which is the full-resolution height either way. The
      // display may be downscaled to VIEWER_LONG_AXIS_PX, but annotations are
      // stored against the full resolution, so this must NOT be the displayed
      // height.
      await restoreSavedAnnotation(stem, source.height, mySeq);
    } catch (err: any) {
      logBrokerFailure('[AnnotatePage] loadImageByStem failed', err);
      // Same sequence guard as the success path: a load the user has already
      // switched away from must not replace the current image with its error.
      if (mySeq === imageLoadSeqRef.current) {
        if (err instanceof WaitingImageError) {
          setHasLoadedOnce(true);
          if (!imageSourceRef.current) {
            // Nothing is on screen to go on with, so the message is the page.
            setNoImagesInfo({ status: 'waiting', message: err.message, stem });
          } else if (err.reason !== 'stopped') {
            imageErrorBannerRef.current = addBanner(err.message, 'warning', 0, undefined, {
              label: 'Try again',
              // The last image is still there and may have been worked on.
              onClick: () => { if (confirmLeaveWithUnsavedWork()) loadImageRef.current(stem); },
            });
          }
          return;
        }
        const reason = err?.message || 'Failed to load image';
        setError(reason);
        const banner = imageLoadBanner(err);
        // SHOWN, which `setError` alone does not do once the session has
        // loaded. Measured on the live page: a remote OME-Zarr store the
        // viewer refuses (its z axis is resampled and no slice was recorded)
        // left the annotation toolbar over an empty canvas with no message at
        // all, for as long as the page was left open. The refusal reached only
        // console.error. The reason is the status overlay's condition, which
        // includes `!hasLoadedOnce`: once the SESSION has loaded, a failure to
        // load one IMAGE had nowhere to appear. That is true of every
        // per-image failure, not only this one.
        //
        // Timeout 0, so it stays until the user dismisses it or opens another
        // image. An explanation that disappears after a few seconds is not
        // much better than none, because the state it explains does not
        // disappear with it.
        //
        // NOT `reason` verbatim any more, and not always shown. The first
        // version of this put `err.message` straight on screen, and on a
        // dataset the visitor may not read that message is the broker's
        // refusal as Hypha delivers it: a raw Ray traceback, measured at
        // 6,115 characters with an internal cluster IP in it, beside the
        // refusal card that already says the one useful thing. See
        // `imageLoadBanner` for the three cases and why each is what it is.
        if (banner.deniesAccess) {
          // The card, and its own recheck poll, come up because of this line.
          // Silence is only honest while something else says it, and until a
          // review found the hole nothing did: `permissionDenied` is set at
          // mount time and in the save path, never here, so a role revoked
          // mid-session left the user looking at the previous image with no
          // card, no banner and no sentence at all. The save path at the
          // bottom of this file does the same thing on the same error shape.
          setPermissionDenied(true);
        }
        if (banner.show) {
          imageErrorBannerRef.current = addBanner(
            banner.message,
            'error',
            0,
            banner.details,
          );
        }
      }
    } finally {
      if (mySeq === imageLoadSeqRef.current) setIsLoadingImage(false);
      if (bannerId) removeBanner(bannerId);
    }
  }, [
    service, serviceConfig, setImageInfo, setError, addBanner, removeBanner,
    detectLowContrast, restoreSavedAnnotation, forgetSavedMasks, hideRestoreFailure,
  ]);
  loadImageRef.current = loadImageByStem;

  // First-open materialisation (colab-c-ometiff-design.md §8).
  //
  // A remote OME-Zarr image is readable the moment it is linked, but there is
  // nothing in the artifact for `get_training_urls` to hand out. The first
  // person to open one for annotation writes the dataset's own OME-TIFF copy.
  //
  // Deliberately *after* the image is on screen and outside the load path: it
  // reads full-resolution pixels, boots a Python kernel and uploads tens of
  // megabytes, and none of that may delay the first paint. If any of it
  // fails, the image is still displayed and still annotatable. Only training
  // on this image has to wait, which is what the warning says.
  useEffect(() => {
    if (!loadedSource || !service || !kernelReady || !executeCode) return;
    const { stem, handle } = loadedSource;
    // No native read means the image already lives in the artifact.
    if (!handle.readLevelNative) return;
    if (materialiseTriedRef.current.has(stem)) return;
    materialiseTriedRef.current.add(stem);
    copyGate.begin(stem);

    let cancelled = false;
    const bannerId = addBanner('Adding this image to the dataset...', 'loading', 0);
    (async () => {
      try {
        const outcome = await materialiseImage({
          service,
          handle,
          stem,
          executeCode,
          publicUrl: process.env.PUBLIC_URL || '',
        });
        copyGate.settle(stem, outcome.status === 'skipped' ? outcome.reason : null);
        if (cancelled) return;
        if (outcome.status === 'done') {
          addBanner('This image is now part of the dataset.', 'success', 4000);
        } else if (outcome.status === 'skipped') {
          addBanner(outcome.reason, 'info', 10000);
        }
        // 'already' is the common case on the second visit and says nothing
        // the user needs to hear.
      } catch (err: any) {
        console.error('[AnnotatePage] materialise failed:', err);
        copyGate.settle(stem, hyphaErrorText(err, 'Reload the page to try again.'));
        if (cancelled) return;
        addBanner(
          'Could not add this image to the dataset, so it cannot be used for '
            + 'training yet. Annotating it still works.',
          'warning',
          10000,
          err?.message,
        );
      } finally {
        if (!cancelled) removeBanner(bannerId);
      }
    })();

    return () => {
      // Only stops the banners and the reporting. The kernel work is not
      // interruptible, and abandoning it half-way would be worse than letting
      // it finish: the broker's second phase is what decides whether the
      // manifest ever changes, and it verifies the object itself.
      cancelled = true;
      removeBanner(bannerId);
    };
  }, [loadedSource, service, kernelReady, executeCode, addBanner, removeBanner, copyGate]);

  // Without a kernel there is never a copy, so do not leave a press waiting.
  const kernelFailed = kernel.kernelStatus === 'error';
  useEffect(() => {
    copyGate.setKernelFailed(kernelFailed);
  }, [kernelFailed, copyGate]);

  // Release the last decode handle (and any object URL it owns) on unmount.
  useEffect(() => () => {
    imageSourceRef.current?.close();
    imageSourceRef.current = null;
  }, []);

  // Deep-link fast path: as soon as the service is ready, render the
  // `&image=<stem>` image immediately, independent of the dataset index or
  // the μSAM probe (both now run in parallel with this instead of gating
  // it — broker v0.5.0 / colab-rework-plan.md §15 item 1).
  useEffect(() => {
    if (hasLoadedOnce || !serviceConfig || !service || !initialImageStem) return;
    setIsLoading(true);
    setHasLoadedOnce(true);
    loadImageByStem(initialImageStem, false).finally(() => setIsLoading(false));
  }, [service, hasLoadedOnce, serviceConfig, initialImageStem, loadImageByStem, setIsLoading]);

  // No-deep-link path: once the dataset index is in, pick an unannotated
  // image (or show a terminal state) and load it. Guarded off whenever
  // `initialImageStem` is set so this doesn't race the fast path above.
  useEffect(() => {
    if (!datasetIndex || hasLoadedOnce || !serviceConfig || initialImageStem) return;
    const next = nextImage(datasetIndex, serviceConfig.label);
    if (!('stem' in next)) {
      showNoNextImage(next, serviceConfig.label);
      setHasLoadedOnce(true);
      return;
    }
    setIsLoading(true);
    loadImageByStem(next.stem, false).finally(() => setIsLoading(false));
  }, [datasetIndex, hasLoadedOnce, serviceConfig, initialImageStem, showNoNextImage, loadImageByStem, setIsLoading]);

  // Refetch the dataset index and load the next unannotated image (or show
  // a terminal state). Called after a save and from the "Retry"/"Check for
  // new images" actions, so newly added images or teammates' progress are
  // picked up without a full page reload.
  const advanceToNextImage = useCallback(async () => {
    if (!service || !serviceConfig) return;
    try {
      const index = await service.getDatasetIndex();
      setDatasetIndex(index);
      const next = nextImage(index, serviceConfig.label);
      if (!('stem' in next)) {
        showNoNextImage(next, serviceConfig.label);
        return;
      }
      await loadImageByStem(next.stem);
    } catch (err: any) {
      console.error('[AnnotatePage] Failed to advance to next image:', err);
      setError(err.message || 'Failed to load next image');
    }
  }, [service, serviceConfig, showNoNextImage, loadImageByStem, setError]);

  // Open the image picker. The dataset index is already loaded, so this is
  // just a visibility toggle.
  const handleOpenRefinePicker = useCallback(() => {
    setRefinePickerOpen(true);
  }, []);

  // Switching images empties the vector source, so unsaved masks on the
  // current image are gone. Ask first, and leave the picker open on a cancel
  // so the click does not read as a no-op.
  const handlePickRefineImage = useCallback((stem: string) => {
    if (!confirmLeaveWithUnsavedWork()) return;
    setRefinePickerOpen(false);
    loadImageByStem(stem);
  }, [loadImageByStem, confirmLeaveWithUnsavedWork]);

  // Puts a run's masks on the canvas in place of the last run's (see aiMasks.ts)
  // and remembers the result, so that later changes by the user are noticed.
  const applyPolygonsAsPreview = useCallback(
    (vs: VectorSource | null, polygons: { label: number; coordinates: number[][][] }[]): number => {
      if (!vs) return 0;
      const added = replaceAiMasks(vs, polygons, useAnnotationStore.getState().activeLabel);
      lastRunRef.current = lastRun(vs);
      return added;
    },
    [],
  );

  // Drop the cached μSAM embedding whenever the source image changes so a new
  // image never decodes against a stale embedding.
  useEffect(() => {
    resetSamDecoder();
  }, [imageUrl, originalImageUrl, resetSamDecoder]);

  // Keep the ref in sync so the stable box embedding loader can read the current
  // image stem without being torn down and re-registered on every image switch.
  useEffect(() => {
    currentImageStemRef.current = currentImageStem;
  }, [currentImageStem]);

  // Feed the in-browser box decoder from the shared stored embedding instead of
  // letting it encode inline, so the box tool and AIS pre-seg reuse one encode.
  useEffect(() => {
    if (!service) return;
    setEmbeddingLoader(async (url, width, height, modelType) => {
      const stem = currentImageStemRef.current;
      if (!stem) throw new Error('no active image for μSAM');
      const npzUrl = await ensureStoredEmbedding(stem, modelType);
      return service.loadMicroSamEmbedding(npzUrl);
    });
    return () => setEmbeddingLoader(null);
  }, [service, setEmbeddingLoader, ensureStoredEmbedding]);

  // AI-box tool: decode the drawn box into one mask locally and commit it as a
  // feature styled with the active label. Undo-snapshotted before mutation.
  const handleSamBox = useCallback(
    async (extent: number[]) => {
      if (!service || !imageUrl || imageWidth <= 0 || imageHeight <= 0) return;
      // One decode at a time (dev-rule #10); ignore boxes drawn mid-decode.
      if (samDecodeInFlightRef.current) return;
      samDecodeInFlightRef.current = true;
      const sourceUrl = originalImageUrl || imageUrl;
      const bannerId = addBanner('Decoding box with μSAM...', 'loading', 0);
      try {
        const polygons = await decodeSamBox(extent, imageWidth, imageHeight, sourceUrl, samBoxModelType);
        removeBanner(bannerId);
        if (!polygons || polygons.length === 0) {
          addBanner('No mask found in that box', 'warning', 4000);
          return;
        }
        const vs = getVectorSource?.();
        if (!vs) return;
        // dev-rule #7: snapshot before mutating the vector source.
        const GeoJSON = (await import('ol/format/GeoJSON')).default;
        const fmt = new GeoJSON();
        pushUndo({ geojson: fmt.writeFeatures(vs.getFeatures()) });
        // Exclude the AI-decoded mask against already-existing annotations
        // so it never overwrites area a saved mask already claims.
        const existingPolys = snapshotMaskPolygons(vs.getFeatures().filter((f) => inLabel(f, useAnnotationStore.getState().activeLabel?.id)));
        const label = useAnnotationStore.getState().activeLabel;
        let added = 0;
        for (const m of polygons) {
          const rawPolygon = new OlPolygon(m.coordinates);
          const pieces = excludeAgainstMaskPolygons(rawPolygon, existingPolys);
          for (const polygon of pieces) {
            const feature = new Feature({ geometry: polygon });
            feature.setProperties({
              label: label.id,
              edge_color: datasetColour(label),
              face_color: datasetColour(label),
              edge_width: 2,
            });
            vs.addFeature(feature);
            added++;
          }
        }
        if (added === 0) {
          addBanner('That box only covered existing annotations, no new mask added', 'warning', 4000);
        } else {
          console.log('[AnnotatePage] micro-sam box added', added, 'masks');
          addBanner(`Added ${added} mask${added !== 1 ? 's' : ''} from μSAM`, 'success', 4000);
        }
      } catch (err: any) {
        removeBanner(bannerId);
        const msg = err?.message || 'Unknown error';
        console.error('[AnnotatePage] micro-sam box decode failed:', msg);
        addBanner('micro-sam box decode failed', 'error', 8000, msg);
      } finally {
        samDecodeInFlightRef.current = false;
      }
    },
    [
      service, imageUrl, originalImageUrl, imageWidth, imageHeight, samBoxModelType,
      decodeSamBox, getVectorSource, pushUndo, addBanner, removeBanner,
    ],
  );

  // Drop any cached flows: every server-affecting param change must trigger a
  // fresh GPU round-trip. Cache eviction also resets livePreviewReady so the
  // dialog goes back to "click Run to fetch".
  const invalidateFlowsCache = useCallback(() => {
    if (flowsCacheRef.current) {
      console.log('[AnnotatePage] Flows cache invalidated');
    }
    flowsCacheRef.current = null;
    shownRunRef.current = null;
    setLivePreviewReady(false);
    setHasCellposeResult(false);
  }, []);

  // Single source of truth for which pixels a Cellpose run sees: the raw
  // image by default, or the CLAHE-enhanced pixels when the "Use contrast
  // enhanced image" checkbox is on. Both handleRunCellpose and the instant-
  // config live recompute derive their source URL from this one function, so
  // they can never disagree on what a cached flows result was computed
  // against.
  const deriveCellposeSource = useCallback(
    (cfg: CellposeConfig): { url: string | null; useEnhanced: boolean } => {
      const useEnhanced = !!(cfg.useEnhancedImage && isCLAHEActive && claheEnhancedUrl);
      const url = useEnhanced ? (claheEnhancedUrl as string) : (originalImageUrl || imageUrl);
      return { url, useEnhanced };
    },
    [isCLAHEActive, claheEnhancedUrl, originalImageUrl, imageUrl],
  );

  // Cellpose can return a fresh (dP, cellprob) over the wire when the
  // image/CLAHE flag changed, OR we can recompute locally from the cached
  // flows when only the instant-group sliders moved. Both paths converge in
  // the same polygon-replacement logic below.
  const runCellposeFlowsPipeline = useCallback(
    async (cfg: CellposeConfig, { signal, keptOnly = false }: { signal?: AbortSignal; keptOnly?: boolean } = {}) => {
      if (!service || !imageWidth || !imageHeight) return;

      const stemAtStart = currentImageStemRef.current;
      const mySeq = ++flowsRunSeqRef.current;

      const { url: sourceUrl, useEnhanced } = deriveCellposeSource(cfg);
      if (!sourceUrl) return;

      // No banner of its own: the caller's "Running Cellpose segmentation..."
      // banner already covers the server round-trip.
      const flows = await flowsFor({
        kept: flowsCacheRef.current,
        key: flowKey(cfg, currentImageStem, useEnhanced),
        stem: currentImageStem,
        keptOnly,
        fetchFlows: () => service.runCellposeFlows(sourceUrl, imageWidth, imageHeight, {
          diameter: cfg.diameter,
          two_pass: cfg.two_pass,
        }, signal),
      });
      if (!flows) return;
      if (signal?.aborted) return;

      // Local mask gen via Pyodide.
      const mask = await maskGen.compute(
        flows.dP,
        flows.cellprob,
        flows.scaledH,
        flows.scaledW,
        {
          niter: cfg.niter && cfg.niter > 0 ? cfg.niter : 200,
          cellprob_threshold: cfg.cellprob_threshold,
          flow_threshold: cfg.flow_threshold,
          // Cellpose's min_size is in (downsampled) network-space pixels.
          // The colab UI's min_mask_area is in display-space pixels²; the
          // polygonisation pass below also filters by display area, so the
          // network-space drop here is intentionally permissive.
          min_size: 1,
          max_size_fraction: 0.4,
        },
      );
      if (signal?.aborted) return;

      const polygons = maskDataToPolygons(
        mask.data,
        flows.scaledW,
        flows.scaledH,
        flows.displayW,
        flows.displayH,
        cfg.min_mask_area ?? 0,
      );

      // Discard this result if a newer run has since started, or the user
      // has switched images while this one was in flight. Without this, an
      // older/slower call can win the race against a newer/faster one and
      // paint polygons scaled for a different image's dimensions onto the
      // current preview — masks that look totally decoupled from the
      // visible cells.
      if (mySeq !== flowsRunSeqRef.current || currentImageStemRef.current !== stemAtStart) {
        console.warn('[AnnotatePage] Discarding stale Cellpose flows result (image changed or a newer run started)');
        return;
      }

      const vs = getVectorSource?.();
      if (vs) makeUndoStep(vs, lastRunRef.current, livePreviewReady);
      const n = applyPolygonsAsPreview(vs ?? null, polygons);
      flowsCacheRef.current = flows;
      shownRunRef.current = shownRun(flows.cacheKey, cfg, false);
      return n;
    },
    [
      service, imageWidth, imageHeight, currentImageStem, deriveCellposeSource,
      addBanner, removeBanner, maskGen, getVectorSource,
      applyPolygonsAsPreview, livePreviewReady,
    ],
  );

  const handleRunCellpose = useCallback(async (cfgOverride?: CellposeConfig) => {
    const cfg = cfgOverride || cellposeConfig;
    if (!service || !imageUrl) return;
    // Segmentation uses the raw image by default. The "Use contrast enhanced
    // image" checkbox (only shown while CLAHE is active) opts a run into
    // sending the enhanced pixels instead. `deriveCellposeSource` is the one
    // place this decision is made, so the instant-config live recompute
    // always agrees on which pixels (and cache key) a run corresponds to.
    const { url: sourceUrl, useEnhanced } = deriveCellposeSource(cfg);
    if (!sourceUrl) return;
    console.log('[AnnotatePage] Running Cellpose on image:', sourceUrl, `(${imageWidth}x${imageHeight})`);

    // A fresh controller per run. The Cancel button on the config dialog
    // calls .abort() unconditionally (it's a no-op once cellposeAbortRef is
    // cleared below), so cancelling mid-run stops polling and discards any
    // late model-runner result instead of applying it.
    const abortController = new AbortController();
    cellposeAbortRef.current = abortController;
    const { signal } = abortController;

    setIsRunningCellpose(true);
    const bannerId = addBanner(
      cfg.backend === 'microsam'
        ? copyGate.isPending(currentImageStem ?? '')
          ? 'Adding this image to the dataset first, then running μSAM...'
          : 'Running μSAM segmentation...'
        : cfg.backend === 'dino'
        ? 'Running CellposeDINO segmentation...'
        : 'Running Cellpose segmentation...',
      'loading',
      0,
    );
    try {
      // μSAM automatic segmentation is a server-side infer drop-in: no flows,
      // no Pyodide mask-gen, no tuning knobs. Handle it in its own branch and
      // route the masks through the same preview + undo machinery Cellpose uses.
      if (cfg.backend === 'microsam') {
        try {
          let masks;
          // The stored `.npz` embedding is only valid for the default model
          // (MICRO_SAM_MODEL_TYPE): the backend enforces embedding/model_type
          // consistency, so any other selection must bypass reuse and encode
          // fresh. An explicit modelType override also skips the fine-tuned
          // session_id pass-through (see runMicroSam's doc), since a
          // fine-tuned session's weights belong to its own base model_type.
          const isDefaultModel = cfg.microSamModelType === MICRO_SAM_MODEL_TYPE;
          if (useEnhanced) {
            // Bypass the stored (raw) embedding entirely: infer directly on
            // the enhanced pixels so the shared raw embedding is never
            // overwritten with enhanced data.
            masks = await untilAborted(service.runMicroSam(
              claheEnhancedUrl as string, imageWidth, imageHeight,
              { min_mask_area: cfg.min_mask_area },
              isDefaultModel ? undefined : cfg.microSamModelType,
            ), signal);
          } else if (isDefaultModel) {
            // Reuse the precomputed embedding: AIS runs fully server-side from
            // the stored `.npz` link (the browser never pulls the ~4 MB
            // features). Always anchored to the raw imageUrl, never enhanced
            // pixels, since this embedding is memoized for the whole session.
            const npzUrl = await untilAborted(ensureStoredEmbedding(
              currentImageStem ?? imageUrl,
              cfg.microSamModelType,
            ), signal);
            masks = await untilAborted(service.runMicroSamFromEmbedding(npzUrl, imageWidth, imageHeight, {
              min_mask_area: cfg.min_mask_area,
            }), signal);
          } else {
            // Non-default generalist: fresh encode against the raw image,
            // no stored-embedding reuse.
            masks = await untilAborted(service.runMicroSam(
              imageUrl, imageWidth, imageHeight,
              { min_mask_area: cfg.min_mask_area },
              cfg.microSamModelType,
            ), signal);
          }
          // Another image is open: these masks belong nowhere.
          if (currentImageStemRef.current !== currentImageStem) {
            removeBanner(bannerId);
            return;
          }
          let n = 0;
          if (masks && masks.length > 0) {
            const vs = getVectorSource?.();
            if (vs) {
              const GeoJSON = (await import('ol/format/GeoJSON')).default;
              const fmt = new GeoJSON();
              pushUndo({ geojson: fmt.writeFeatures(vs.getFeatures()) });
              n = applyPolygonsAsPreview(vs, masks);
              forgetFlows();
            }
          }
          removeBanner(bannerId);
          if (n === 0) {
            addBanner('No masks detected by μSAM', 'warning', 5000);
          } else {
            console.log('[AnnotatePage] micro-sam added', n, 'masks');
            addBanner(`Added ${n} mask${n !== 1 ? 's' : ''} from μSAM`, 'success', 5000);
          }
          // μSAM has no tunable sliders, so there's nothing left to do in the
          // dialog once a run completes: masks are already applied above, so
          // close it the same way the Done button would (apply, then close).
          closeCellposeConfig();
        } catch (msErr: any) {
          removeBanner(bannerId);
          if (signal.aborted) return;
          const msg = msErr?.message || 'Unknown error';
          console.error('[AnnotatePage] micro-sam failed:', msg);
          if (msErr instanceof NotInDatasetError) addBanner(msg, 'error', 12000);
          else addBanner('μSAM segmentation failed', 'error', 8000, msg);
        }
        return;
      }

      if (cfg.backend === 'dino') {
        try {
          const masks = await service.runDinoModel(
            sourceUrl,
            imageWidth,
            imageHeight,
            cfg.dinoModelId,
            { min_mask_area: cfg.min_mask_area },
            signal,
          );
          let n = 0;
          if (masks && masks.length > 0) {
            const vs = getVectorSource?.();
            if (vs) {
              const GeoJSON = (await import('ol/format/GeoJSON')).default;
              const fmt = new GeoJSON();
              pushUndo({ geojson: fmt.writeFeatures(vs.getFeatures()) });
              n = applyPolygonsAsPreview(vs, masks);
              forgetFlows();
            }
          }
          removeBanner(bannerId);
          if (n === 0) {
            addBanner('No masks detected by CellposeDINO', 'warning', 5000);
          } else {
            console.log('[AnnotatePage] CellposeDINO added', n, 'masks');
            addBanner(`Added ${n} mask${n !== 1 ? 's' : ''} from CellposeDINO`, 'success', 5000);
          }
          // CellposeDINO has no tunable sliders, so there's nothing left to do
          // in the dialog once a run completes: masks are already applied
          // above, so close it the same way the Done button would.
          closeCellposeConfig();
        } catch (dinoErr: any) {
          if (dinoErr?.name === 'AbortError') {
            removeBanner(bannerId);
            return;
          }
          removeBanner(bannerId);
          const msg = dinoErr?.message || 'Unknown error';
          console.error('[AnnotatePage] CellposeDINO failed:', msg);
          addBanner('CellposeDINO segmentation failed', 'error', 8000, msg);
        }
        return;
      }

      // Prefer the flows + Pyodide path when the kernel is healthy. If
      // anything throws, fall back to the all-server path so the user
      // always gets a result.
      let n: number | undefined;
      let usedLocalPath = false;
      if (kernelReady) {
        try {
          n = await runCellposeFlowsPipeline(cfg, { signal });
          usedLocalPath = true;
        } catch (flowsErr: any) {
          if (flowsErr?.name === 'AbortError') throw flowsErr;
          console.warn(
            '[AnnotatePage] Flows-path failed, falling back to server mask-gen:',
            flowsErr,
          );
        }
      }

      if (!usedLocalPath) {
        const masks = await service.runCellpose(sourceUrl, imageWidth, imageHeight, {
          flow_threshold: cfg.flow_threshold,
          cellprob_threshold: cfg.cellprob_threshold,
          niter: cfg.niter,
          min_mask_area: cfg.min_mask_area,
          diameter: cfg.diameter,
          two_pass: cfg.two_pass,
        }, signal);
        if (masks && masks.length > 0) {
          const vs = getVectorSource?.();
          if (vs) {
            const GeoJSON = (await import('ol/format/GeoJSON')).default;
            const fmt = new GeoJSON();
            pushUndo({ geojson: fmt.writeFeatures(vs.getFeatures()) });
            n = applyPolygonsAsPreview(vs, masks);
            forgetFlows();
            shownRunRef.current = shownRun(flowKey(cfg, currentImageStem, useEnhanced), cfg, true);
          }
        } else {
          n = 0;
        }
      }

      if (signal.aborted) {
        removeBanner(bannerId);
        return;
      }

      removeBanner(bannerId);
      // The flow field has arrived (even a zero-mask run is a completed run) —
      // bump the counter that drives the dialog's Compute Flow Field -> Refine
      // Results auto-collapse and its Cancel -> Done button flip.
      setCellposeCompletedRunId((v) => v + 1);
      // Also with no masks: a lower threshold can still find some in this result.
      if (usedLocalPath && n !== undefined) {
        setLivePreviewReady(true);
        setHasCellposeResult(true);
      }

      if (n === undefined || n === 0) {
        addBanner('No masks detected by Cellpose', 'warning', 5000);
        return;
      }
      console.log('[AnnotatePage] Cellpose added', n, 'masks (local=' + usedLocalPath + ')');
      setHasCellposeResult(true);
      addBanner(`Added ${n} mask${n !== 1 ? 's' : ''} from Cellpose`, 'success', 5000);
    } catch (err: any) {
      if (err?.name === 'AbortError') {
        removeBanner(bannerId);
        return;
      }
      const fullError = err.message || 'Unknown error';
      console.error('[AnnotatePage] Cellpose failed:', fullError);
      removeBanner(bannerId);
      addBanner('Cellpose segmentation failed', 'error', 8000, fullError);
    } finally {
      setIsRunningCellpose(false);
      if (cellposeAbortRef.current === abortController) cellposeAbortRef.current = null;
    }
  }, [
    service, imageUrl, originalImageUrl, imageWidth, imageHeight,
    cellposeConfig, isCLAHEActive, claheEnhancedUrl, kernelReady, currentImageStem,
    ensureStoredEmbedding, runCellposeFlowsPipeline, applyPolygonsAsPreview, copyGate,
    getVectorSource, pushUndo, addBanner, removeBanner, deriveCellposeSource,
    closeCellposeConfig, forgetFlows,
  ]);

  // Re-run mask gen against the cached flows. Called by the dialog's
  // "Show preview" hold button and "Done" button only, not on every slider
  // change. It never asks the server: settings that need it wait for a run.
  const handleShowPreview = useCallback(async (cfg: CellposeConfig) => {
    if (!flowsCacheRef.current) return;
    try {
      const n = await runCellposeFlowsPipeline(cfg, { keptOnly: true });
      if (n !== undefined) {
        console.log('[AnnotatePage] Preview: %d masks', n);
      }
    } catch (err: any) {
      const fullError = err?.message || String(err);
      console.warn('[AnnotatePage] Preview failed:', fullError);
      addBanner('Preview failed', 'error', 8000, fullError);
      throw err;
    }
  }, [runCellposeFlowsPipeline, addBanner]);

  // Keep refs in sync so the config dialog's Run button + show-preview
  // callback can trigger the latest closures without a re-render of the dialog.
  React.useEffect(() => {
    runCellposeRef.current = handleRunCellpose;
  }, [handleRunCellpose]);
  React.useEffect(() => {
    showPreviewRef.current = handleShowPreview;
  }, [handleShowPreview]);
  needsRerunRef.current = (cfg) => needsNewRun(
    shownRunRef.current,
    flowKey(cfg, currentImageStem, deriveCellposeSource(cfg).useEnhanced),
    cfg,
  );

  // Invalidate the flows cache whenever the source image changes — different
  // image, the cached network outputs no longer apply.
  React.useEffect(() => {
    invalidateFlowsCache();
  }, [imageUrl, invalidateFlowsCache]);

  // CLAHE toggling changes what the server sees, so the cached flows go
  // stale too.
  React.useEffect(() => {
    invalidateFlowsCache();
  }, [isCLAHEActive, invalidateFlowsCache]);

  // A result belongs to the label it was made for. Refining it under another
  // label would copy the masks there. The flow field stays, so a run for the
  // new label with the same settings needs no server.
  const activeLabelId = activeLabel?.id;
  React.useEffect(() => {
    shownRunRef.current = null;
    setLivePreviewReady(false);
    setHasCellposeResult(false);
  }, [activeLabelId]);

  const unmarkedRef = useRef<{ stem: string; timestamp: string } | null>(null);
  const handleSave = useCallback(async (agreed: string[] = []) => {
    const vs = getVectorSource?.();
    if (!vs) return;

    // Annotation is per image: write one pair per label that changed since
    // the image opened (see planPerLabelSave), each under its own label.
    const fallbackLabel = activeLabel?.id ?? serviceConfig?.label ?? '';
    const plan = planPerLabelSave({
      current: groupByLabel(vs.getFeatures(), fallbackLabel),
      restored: readRef.current,
      markedEmpty: markedEmptyRef.current,
    });
    // Drawn and stored, but not an example yet, because that failed.
    const unmarked = unmarkedRef.current?.stem === currentImageStem ? unmarkedRef.current : null;
    const askForDrawing = () => addBanner(`Draw the example of ${serviceConfig?.label} first, then save.`, 'info', 5000);
    if (drawsExample && plan.size === 0 && !unmarked) {
      askForDrawing();
      return;
    }
    if (plan.size === 0 && !drawsExample) {
      console.log('[AnnotatePage] Nothing changed, skipping save');
      addBanner(
        vs.getFeatures().length === 0 ? 'No annotations to save, skipping' : 'No changes to save, skipping',
        'warning',
        5000,
      );
      await advanceToNextImage();
      return;
    }

    if (!service || !currentImageStem) return;

    console.log('[AnnotatePage] Saving', Array.from(plan.entries()).map(([l, f]) => `${l}:${f.length}`).join(', '));
    setIsSaving(true);
    const saveBannerId = addBanner('Saving annotation...', 'loading', 0);
    // A save belongs to the person of the page, also when they had logged out
    // before they pressed it. The service files it under whoever is logged in
    // when an address is asked for, and that may be somebody else by then. A
    // call can also be repeated over a new connection, so the answer is no proof
    // either: this is asked before AND after.
    const person = personRef.current;
    const isAnotherPerson = () => person !== null && signedInId() !== null && signedInId() !== person;
    try {
      if (!(await mayWrite(currentImageStem, Array.from(plan.keys()), agreed))) {
        removeBanner(saveBannerId);
        return;
      }
      for (const [label, features] of Array.from(plan)) {
        if (isAnotherPerson()) return;
        const saveUrls = await service.getSaveUrls(currentImageStem, label);
        if (isAnotherPerson()) return;
        console.log('[AnnotatePage] Got save URLs for', label, 'timestamp:', saveUrls.timestamp);
        const record = labels.find((l) => l.id === label);
        const labelSource = sourceOf(features, record && datasetColour(record));

        const geojson = exportGeoJSON(labelSource, imageWidth > 0 ? imageHeight : undefined);
        const geojsonBlob = new Blob([JSON.stringify(geojson, null, 2)], { type: 'application/json' });
        const geojsonRes = await fetch(saveUrls.geojson_put_url, { method: 'PUT', body: geojsonBlob });
        // `fetch` resolves on any HTTP status and rejects only on a transport
        // failure, so without these checks a 403/404/429/500 would fall through
        // to the success banner and `vs.clear()` below, losing the work.
        await throwIfUploadFailed(geojsonRes, 'outline');

        const pngBlob = renderInstanceSegmentationPNG(labelSource, imageWidth, imageHeight);
        const pngRes = await fetch(saveUrls.png_put_url, { method: 'PUT', body: pngBlob });
        await throwIfUploadFailed(pngRes, 'mask image');
        console.log('[AnnotatePage] Saved', features.length, 'masks for', label);
        // In case a later label fails: this one is stored as it is now.
        readRef.current.set(label, labelSnapshot(features));
        if (drawsExample && label === serviceConfig?.label) {
          // Stored without masks, the drawing was taken back.
          unmarkedRef.current = features.length > 0 ? { stem: currentImageStem, timestamp: saveUrls.timestamp } : null;
        }
      }

      removeBanner(saveBannerId);
      const savedNames = Array.from(plan.keys()).map((id) => labels.find((l) => l.id === id)?.name ?? id).join(', ');
      if (savedNames) addBanner(`Annotation saved (${savedNames})`, 'success', 5000);
      setSavedHere(true);
      // So the training pages' step bar shows Annotate done after this save.
      if (sessionId) rememberAnnotationSaved(toAlias(sessionId));
      console.log('[AnnotatePage] Save complete');

      // The masks stay until the next image has opened. If none does, they are
      // still what is on this image, and they are saved.
      if (onPageRef.current) {
        savedMasksSaved();
        hasUnsavedRef.current = false;
        useAnnotationStore.setState({ undoStack: [], canUndo: false });
      }
      if (isAnotherPerson()) return;
      if (drawsExample && serviceConfig) {
        const example = unmarkedRef.current;
        if (example?.stem !== currentImageStem) { askForDrawing(); return; }
        try {
          await markMySave(server, artifactManager, toArtifactId(serviceConfig.artifactId), serviceConfig.label, currentImageStem, example.timestamp);
          unmarkedRef.current = null;
          // Somebody who has left the page meanwhile is not brought back.
          if (!onPageRef.current) return;
          showToast(`Added as an example of ${serviceConfig.label}`);
          navigate(`/colab/${toAlias(serviceConfig.artifactId)}?label=${encodeURIComponent(serviceConfig.label)}`);
        } catch (err) {
          addBanner(`The annotation is saved, but it is not an example yet. ${describeExampleError(err)}`, 'warning', 0);
        }
        return;
      }
      await advanceToNextImage();
    } catch (err: any) {
      const fullError = err.message || 'Unknown error';
      console.error('[AnnotatePage] Save failed:', fullError);
      removeBanner(saveBannerId);
      if (isPermissionRefusal(fullError)) {
        // Public datasets allow anonymous viewing but saving always
        // requires a Hypha login (colab-rework-plan.md F5, revised).
        addBanner('Log in to save annotations', 'warning', 8000);
        setPermissionDenied(true);
        setSaveRefused(true);
      } else {
        addBanner('Failed to save annotation', 'error', 8000, fullError);
        setError(fullError);
      }
    } finally {
      setIsSaving(false);
    }
  }, [service, currentImageStem, imageWidth, imageHeight, setError, getVectorSource, advanceToNextImage, addBanner, removeBanner, mayWrite, readRef, savedMasksSaved, activeLabel, labels, serviceConfig, sessionId, drawsExample, server, artifactManager, navigate]);
  savedMasksPageRef.current = {
    reopen: () => { if (currentImageStem) loadImageByStem(currentImageStem); },
    save: handleSave,
  };

  const handleUndo = useCallback(() => {
    console.log('[AnnotatePage] Undo triggered');
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true }));
  }, []);

  const handleClearAll = useCallback(() => {
    const vs = getVectorSource?.();
    // Clear removes only the ACTIVE label's masks, so only those count here.
    // Counting every label opened the dialog over other labels' masks, and
    // confirming removed nothing and still pushed an undo step.
    const active = useAnnotationStore.getState().activeLabel?.id ?? '';
    if (!vs || masksToClear(vs.getFeatures(), active).length === 0) {
      addBanner('No annotations to clear', 'info', 3000);
      return;
    }
    setClearConfirmOpen(true);
  }, [getVectorSource, addBanner]);

  const handleConfirmClear = useCallback(() => {
    const vs = getVectorSource?.();
    if (vs) {
      const label = activeLabel?.id ?? '';
      const doomed = masksToClear(vs.getFeatures(), label);
      const GeoJSON = require('ol/format/GeoJSON').default;
      const fmt = new GeoJSON();
      pushUndo({ geojson: fmt.writeFeatures(vs.getFeatures()) });
      doomed.forEach((f) => vs.removeFeature(f));
      console.log('[AnnotatePage] Cleared', doomed.length, 'annotations of', label);
      addBanner(`All ${activeLabel?.name ?? 'label'} masks cleared from this image`, 'info', 3000);
    }
    setClearConfirmOpen(false);
  }, [getVectorSource, pushUndo, addBanner, activeLabel]);

  // CLAHE toggle handler
  const handleToggleCLAHE = useCallback(() => {
    if (isCLAHEActive) {
      // Restore original image
      const layer = getImageLayer?.();
      if (layer && originalImageUrl) {
        const source = layer.getSource() as Static;
        if (source) {
          layer.setSource(new Static({
            url: originalImageUrl,
            projection: source.getProjection()!,
            imageExtent: source.getImageExtent(),
            crossOrigin: 'anonymous',
          }));
        }
      }
      setIsCLAHEActive(false);
      setOriginalImageUrl(null);
      setClaheEnhancedUrl(null);
      console.log('[AnnotatePage] Restored original image');
      addBanner('Original image restored', 'info', 3000);
    } else {
      // The shared kernel (from ColabPage's KernelProvider) stays idle until
      // something asks for it. CLAHE is the only feature on this page that
      // needs Python, so request it here instead of on every page load.
      sharedKernel?.requestKernel?.();
      openCLAHEDialog();
    }
  }, [isCLAHEActive, getImageLayer, originalImageUrl, openCLAHEDialog, addBanner, sharedKernel]);

  const [isApplyingCLAHE, setIsApplyingCLAHE] = useState(false);

  const handleCLAHEApply = useCallback(async () => {
    if (!imageUrl || !executeCode || !kernelPackagesInstalled) return;
    const sourceUrl = originalImageUrl || imageUrl;

    setIsApplyingCLAHE(true);
    closeCLAHEDialog();
    const bannerId = addBanner('Applying CLAHE contrast enhancement...', 'loading', 0);

    try {
      // Fetch image as blob, convert to base64
      const res = await fetch(sourceUrl);
      const blob = await res.blob();
      const arrayBuffer = await blob.arrayBuffer();
      const bytes = new Uint8Array(arrayBuffer);
      let binary = '';
      for (let i = 0; i < bytes.length; i++) {
        binary += String.fromCharCode(bytes[i]);
      }
      const base64 = btoa(binary);

      // Send to Python kernel for CLAHE processing
      const { clipLimit, tileGridSize } = claheConfig;
      let resultBase64 = '';
      let hasError = false;

      await executeCode(`
import base64
import io
import numpy as np
from PIL import Image
from skimage import exposure

# Decode input image
img_bytes = base64.b64decode("""${base64}""")
img = Image.open(io.BytesIO(img_bytes))
img_array = np.array(img)

# Apply CLAHE
clip_limit = ${clipLimit / 100}
grid_size = ${tileGridSize}

if img_array.ndim == 2:
    enhanced = exposure.equalize_adapthist(img_array, kernel_size=grid_size, clip_limit=clip_limit)
    enhanced = (enhanced * 255).astype(np.uint8)
elif img_array.ndim == 3:
    # Apply to each channel or convert to LAB
    from skimage import color
    if img_array.shape[2] >= 3:
        lab = color.rgb2lab(img_array[:, :, :3])
        lab[:, :, 0] = exposure.equalize_adapthist(lab[:, :, 0] / 100, kernel_size=grid_size, clip_limit=clip_limit) * 100
        rgb_enhanced = color.lab2rgb(lab)
        enhanced = (rgb_enhanced * 255).astype(np.uint8)
        if img_array.shape[2] == 4:
            enhanced = np.dstack([enhanced, img_array[:, :, 3]])
    else:
        enhanced = img_array.copy()
        for c in range(img_array.shape[2]):
            enhanced[:, :, c] = (exposure.equalize_adapthist(img_array[:, :, c], kernel_size=grid_size, clip_limit=clip_limit) * 255).astype(np.uint8)
else:
    enhanced = img_array

# Encode result
result_img = Image.fromarray(enhanced)
buf = io.BytesIO()
result_img.save(buf, format='PNG')
result_b64 = base64.b64encode(buf.getvalue()).decode('ascii')
print("CLAHE_RESULT:" + result_b64)
`, {
        onOutput: (output) => {
          if (output.type === 'error') {
            hasError = true;
            console.error('[CLAHE Python]', output.content);
          } else if (output.content.startsWith('CLAHE_RESULT:')) {
            resultBase64 = output.content.substring('CLAHE_RESULT:'.length).trim();
          }
        },
      });

      if (hasError || !resultBase64) {
        removeBanner(bannerId);
        addBanner('CLAHE processing failed', 'error', 5000);
        setIsApplyingCLAHE(false);
        return;
      }

      // Apply result to OpenLayers layer
      const dataUrl = `data:image/png;base64,${resultBase64}`;
      const layer = getImageLayer?.();
      if (layer) {
        const source = layer.getSource() as Static;
        if (source) {
          if (!originalImageUrl) setOriginalImageUrl(imageUrl);
          layer.setSource(new Static({
            url: dataUrl,
            projection: source.getProjection()!,
            imageExtent: source.getImageExtent(),
          }));
        }
      }
      setIsCLAHEActive(true);
      setClaheEnhancedUrl(dataUrl);
      removeBanner(bannerId);
      addBanner('CLAHE contrast enhancement applied', 'success', 3000);
    } catch (err: any) {
      console.error('[AnnotatePage] CLAHE failed:', err);
      removeBanner(bannerId);
      addBanner('CLAHE failed: ' + (err.message || 'Unknown error'), 'error', 5000);
    } finally {
      setIsApplyingCLAHE(false);
    }
  }, [imageUrl, originalImageUrl, getImageLayer, executeCode, kernelPackagesInstalled, claheConfig, closeCLAHEDialog, addBanner, removeBanner]);

  const handleSaveUndo = useCallback(() => {
    const vs = getVectorSource?.();
    if (vs) {
      const GeoJSON = require('ol/format/GeoJSON').default;
      const fmt = new GeoJSON();
      pushUndo({ geojson: fmt.writeFeatures(vs.getFeatures()) });
    }
  }, [getVectorSource, pushUndo]);

  // Escape to cancel diameter measurement and reopen dialog
  useEffect(() => {
    if (measurePhase === 'idle') return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMeasurePhase('idle');
        setMeasurePt1(null);
        setMeasureScreenPt1(null);
        setMeasureScreenMouse(null);
        measureCallbackRef.current = null;
        openCellposeConfig();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [measurePhase, openCellposeConfig]);

  const handleMeasureMouseMove = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    if (measurePhase === 'idle') return;
    const rect = e.currentTarget.getBoundingClientRect();
    setMeasureScreenMouse([e.clientX - rect.left, e.clientY - rect.top]);
  }, [measurePhase]);

  const handleMeasureClick = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
    const map = getOlMap?.();
    if (!map) return;
    const coord = map.getEventCoordinate(e.nativeEvent);
    const rect = e.currentTarget.getBoundingClientRect();
    const screenPos: [number, number] = [e.clientX - rect.left, e.clientY - rect.top];

    if (measurePhase === 'first') {
      setMeasurePt1([coord[0], coord[1]]);
      setMeasureScreenPt1(screenPos);
      setMeasurePhase('second');
    } else if (measurePhase === 'second' && measurePt1) {
      const dx = coord[0] - measurePt1[0];
      const dy = coord[1] - measurePt1[1];
      const dist = Math.sqrt(dx * dx + dy * dy);
      measureCallbackRef.current?.(dist);
      measureCallbackRef.current = null;
      setMeasurePhase('idle');
      setMeasurePt1(null);
      setMeasureScreenPt1(null);
      setMeasureScreenMouse(null);
    }
  }, [measurePhase, measurePt1, getOlMap]);

  // Touch equivalents for the measurement overlay (mobile/tablet support)
  const handleMeasureTouchMove = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    if (measurePhase === 'idle') return;
    const touch = e.touches[0];
    if (!touch) return;
    const rect = e.currentTarget.getBoundingClientRect();
    setMeasureScreenMouse([touch.clientX - rect.left, touch.clientY - rect.top]);
  }, [measurePhase]);

  const handleMeasureTouchEnd = useCallback((e: React.TouchEvent<HTMLDivElement>) => {
    const map = getOlMap?.();
    if (!map) return;
    // Use changedTouches (the finger that was lifted)
    const touch = e.changedTouches[0];
    if (!touch) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const pixel: [number, number] = [touch.clientX - rect.left, touch.clientY - rect.top];
    const coord = map.getCoordinateFromPixel(pixel);
    const screenPos: [number, number] = pixel;

    if (measurePhase === 'first') {
      setMeasurePt1([coord[0], coord[1]]);
      setMeasureScreenPt1(screenPos);
      setMeasurePhase('second');
    } else if (measurePhase === 'second' && measurePt1) {
      const dx = coord[0] - measurePt1[0];
      const dy = coord[1] - measurePt1[1];
      const dist = Math.sqrt(dx * dx + dy * dy);
      measureCallbackRef.current?.(dist);
      measureCallbackRef.current = null;
      setMeasurePhase('idle');
      setMeasurePt1(null);
      setMeasureScreenPt1(null);
      setMeasureScreenMouse(null);
    }
  }, [measurePhase, measurePt1, getOlMap]);

  const handleUploadAnnotation = useCallback(async (file: File) => {
    const source = getVectorSource?.();
    if (!source) return;
    try {
      const said = await importAnnotationFile(file, {
        source,
        width: imageWidth,
        height: imageHeight,
        label: activeLabel,
        beforeChange: handleSaveUndo,
      });
      addBanner(said, 'success');
    } catch (err: any) {
      console.error('Failed to import annotation:', err);
      addBanner(`Could not load ${file.name}. ${err?.message ?? ''}`.trim(), 'error');
    }
  }, [getVectorSource, imageWidth, imageHeight, activeLabel, addBanner, handleSaveUndo]);

  if (!serviceConfig) {
    return (
      <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh', p: 4 }}>
        <Alert severity="warning">
          Missing service configuration. URL must include <code>session_id</code> and <code>label</code> parameters.
        </Alert>
      </Box>
    );
  }

  // AI Box readiness (12A, keyed per-model since round 34): the service being
  // reachable (microSamAvailable) is not enough to draw a useful box — the
  // ONNX decoder and this image's stored embedding both need to finish
  // warming up first, for the specific model currently selected. Comparing
  // the full `${stem}:${modelType}` key (not just the stem) means switching
  // models on the same image correctly falls back to not-ready instead of
  // reading stale-true from the previous model's completed embedding.
  const embeddingReady = !!currentImageStem
    && embeddingReadyKey === `${currentImageStem}:${samBoxModelType}`;
  const aiBoxReady = microSamAvailable && embeddingReady && decoderReady;

  // Determine the status message for the overlay
  const showStatusOverlay = !permissionDenied && !withheld && (
    serviceLoading || serviceError || (!hasLoadedOnce && !error) || (error && !hasLoadedOnce)
  );
  let statusMessage = '';
  let statusSeverity: 'info' | 'error' = 'info';
  let statusHeading = '';
  let statusBody = '';
  if (serviceLoading) {
    statusMessage = 'Connecting to annotation service...';
  } else if (serviceError || (error && !hasLoadedOnce)) {
    // The raw message can be a full Ray traceback (broker/service errors
    // cross the wire as plain str(exception), not a typed error) — log it
    // for debugging but show a short, classified message to the user.
    statusSeverity = 'error';
    const rawMessage = serviceError || error || '';
    console.error('[AnnotatePage] Connection error:', rawMessage);
    const errorCode = classifyBrokerError(rawMessage);
    statusHeading = errorCode === 'not-registered'
      ? 'This dataset could not be found'
      : errorCode === 'unavailable'
        ? 'Annotation service is unavailable'
        : 'Something went wrong';
    statusBody = errorCode === 'not-registered'
      ? 'It may have been deleted, or the link is incorrect.'
      : errorCode === 'unavailable'
        ? 'The annotation service is temporarily down. Try again in a moment.'
        : 'There was a problem connecting to the annotation service.';
  } else if (!hasLoadedOnce && !error) {
    statusMessage = 'Loading image...';
  }

  return (
    <Box
      sx={{ position: 'relative', height: '100vh', overflow: 'hidden' }}
      style={{ '--annotate-header-h': isMobile ? '48px' : '40px' } as React.CSSProperties}
    >
      {/* Floating header bar (Google-Maps-like: spans full width, overlays the
          fullscreen viewer rather than pushing it down) */}
      <div
        className="flex items-center justify-between px-3 bg-gradient-to-r from-blue-100 via-purple-100 to-cyan-100 border-b border-blue-200/40 shadow-sm"
        style={{ position: 'absolute', top: 0, left: 0, right: 0, zIndex: 1200, height: isMobile ? 48 : 40 }}
      >
        <div className="flex items-center gap-2 z-10 flex-shrink-0">
          {sessionUrl && (
            <Tooltip title="Go back to the Colab session: view all images, annotation progress, and training">
              <MuiButton
                size="small"
                variant="outlined"
                startIcon={<span style={{ fontSize: 14, lineHeight: 1 }}>←</span>}
                onClick={() => { if (confirmLeaveWithUnsavedWork()) navigate(backTarget); }}
                sx={{
                  minWidth: 'auto',
                  padding: isMobile ? '5px 8px' : '3px 10px',
                  color: '#1976d2',
                  borderColor: 'rgba(25,118,210,0.45)',
                  bgcolor: '#ffffff',
                  fontSize: '0.75rem',
                  fontWeight: 600,
                  textTransform: 'none',
                  borderRadius: 2,
                  '&:hover': {
                    bgcolor: 'rgba(25,118,210,0.08)',
                    borderColor: '#1976d2',
                  }
                }}
              >
                {/* Hide text on phones to save space */}
                <Box component="span" sx={{ display: { xs: 'none', sm: 'inline' } }}>
                  Session overview
                </Box>
              </MuiButton>
            </Tooltip>
          )}
        </div>

        {/* Centred on the page where there is room. On a phone it takes what the
            two sides leave, without the logo, so nothing lies on the label. */}
        <div
          className={isMobile
            ? 'flex flex-1 min-w-0 items-center justify-center gap-2 px-2'
            : 'absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 flex items-center gap-2'}
          data-testid="annotate-header-middle"
        >
          {/* An in-app hash navigation, so `beforeunload` never fires for it:
              this exit has to ask for itself like the back button does. */}
          <Link
            to="/"
            className={isMobile ? 'hidden' : 'flex items-center group flex-shrink-0'}
            onClick={(e) => { if (!confirmLeaveWithUnsavedWork()) e.preventDefault(); }}
          >
            <img
              src={`${process.env.PUBLIC_URL}/static/img/bioimage-io-logo.svg`}
              alt="BioImage.IO"
              className="h-7 group-hover:scale-105 transition-transform duration-300"
            />
          </Link>
          {serviceConfig?.label && !withheld && (
            <LabelChip
              labels={labels}
              loading={labelsLoading}
              activeLabel={activeLabel}
              onSelectLabel={selectLabelById}
              markedEmpty={markedEmpty}
              activeHasMasks={activeHasMasks}
              examples={labelExamples}
              onToggleNone={() =>
                setMarkedEmpty((prev) => {
                  const next = new Set(prev);
                  if (next.has(activeLabel.id)) next.delete(activeLabel.id);
                  else next.add(activeLabel.id);
                  return next;
                })
              }
            />
          )}
          {serviceConfig?.microSamSession && (
            <Tooltip title={`Using the fine-tuned model from session ${serviceConfig.microSamSession.sessionId}`}>
              <span className="min-w-0 truncate px-2 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-800 border border-emerald-300 tracking-wide">
                Fine-tuned model
              </span>
            </Tooltip>
          )}
        </div>

        <div className="z-10 flex-shrink-0 flex items-center gap-1.5">
          {showNextTrain && trainPath && (
            <button
              type="button"
              onClick={() => { if (confirmLeaveWithUnsavedWork()) navigate(trainPath); }}
              data-testid="annotate-next-train"
              className="flex items-center gap-1 rounded-full bg-purple-600 px-3 py-1 text-xs font-semibold text-white shadow-sm transition-[background-color,transform] duration-150 hover:bg-purple-700 active:scale-[0.97] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-purple-500"
            >
              Next: Train
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
                <path d="M9 5l7 7-7 7" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          )}
          <Tooltip title={helpTexts ? 'Hide help texts' : 'Show help texts'}>
            <MuiIconButton
              size="small"
              onClick={toggleHelpTexts}
              aria-label="Help texts"
              aria-pressed={helpTexts}
              sx={{
                color: helpTexts ? '#1976d2' : 'rgba(15,23,42,0.55)',
                transition: 'transform 160ms ease-out',
                '&:active': { transform: 'scale(0.93)' },
              }}
            >
              {helpTexts ? <SubjectIcon fontSize="small" /> : <ShortTextIcon fontSize="small" />}
            </MuiIconButton>
          </Tooltip>
          <Tooltip title="Guide">
            <span>
              <MuiIconButton
                size="small"
                onClick={() => setHelpOpen(true)}
                aria-label="Open the Guide"
                sx={{
                  color: '#1976d2',
                  transition: 'transform 160ms ease-out',
                  '&:active': { transform: 'scale(0.93)' },
                }}
              >
                <HelpOutlineIcon fontSize="small" />
              </MuiIconButton>
            </span>
          </Tooltip>
          <LoginButton />
        </div>
      </div>

      {/* Fullscreen annotation area — the viewer fills the entire route;
          the boxes float on top of it (see AnnotateLayout). */}
      <Box sx={{ position: 'absolute', inset: 0, overflow: 'hidden' }}>
      {/* `withheld`: this visitor cannot read the dataset at all, so there
          is nothing for a tool to act on and the panels are WITHHELD. Dimming
          them would still put every tool and its help text behind the login
          prompt.

          `permissionDenied` also covers a refused save and a refused image
          load, where the visitor CAN read the dataset. There the panels stay,
          disabled under the access card, so assistive tech is not told that
          they are live. */}
      {!withheld && (
        <AnnotateLayout
          tools={(
            <ToolBar
              disabled={!!permissionDenied}
              onOpenCellposeConfig={openCellposeConfig}
              cellposeConfigOpen={cellposeConfigOpen}
              cellposeAvailable={cellposeAvailable}
              microSamAvailable={microSamAvailable}
              aiBoxReady={aiBoxReady}
              isRunningCellpose={isRunningCellpose}
              onOpenSamBoxConfig={() => setSamBoxConfigOpen(true)}
              onExpanderClick={handleExpanderClick}
            />
          )}
          labels={serviceConfig?.label && labels.length > 0 && (
            <LabelBar
              disabled={!!permissionDenied}
              labels={labels}
              loading={labelsLoading}
              orderUnknown={labelOrderUnknown}
              activeLabel={activeLabel}
              onSelectLabel={selectLabelById}
              hiddenLabels={hiddenLabels}
              onToggleHidden={toggleLabelHidden}
              opacity={maskOpacity}
              onOpacityChange={setMaskOpacity}
              examples={labelExamples}
              onColourChange={setOwnColour}
            />
          )}
          actions={(
            <ActionPanel
              disabled={!!permissionDenied}
              onUndo={handleUndo}
              onResetView={() => resetView?.()}
              onZoomIn={handleZoomIn}
              onZoomOut={handleZoomOut}
              onClearAll={handleClearAll}
              onToggleCLAHE={handleToggleCLAHE}
              onOpenMaskFilter={() => setMaskFilterOpen(true)}
              onUploadAnnotation={handleUploadAnnotation}
              isCLAHEActive={isCLAHEActive}
              isLowContrast={isLowContrast}
            />
          )}
          info={<ImageInfoBox disabled={!!permissionDenied} imageName={currentImageStem || undefined} />}
          save={<SaveButton disabled={!!permissionDenied} onSave={() => handleSave()} isSaving={isSaving} />}
        />
      )}
      {/* Bounded to the area below the floating header bar (not the full page
          height), so the map's own fit-to-image centering matches what is
          actually visible instead of centering behind the header. */}
      <Box sx={{ position: 'absolute', top: 'var(--annotate-header-h)', left: 0, right: 0, bottom: 0 }}>
        {imageUrl && !allAnnotatedInfo && !noImagesInfo && (
          <Box sx={{ position: 'absolute', inset: 0 }} style={{ visibility: withheld ? 'hidden' : 'visible' }}>
          <AnnotationViewer
            imageUrl={imageUrl}
            imageWidth={imageWidth}
            imageHeight={imageHeight}
            onResetViewReady={handleResetViewReady}
            onVectorSourceReady={handleVectorSourceReady}
            onImageLayerReady={handleImageLayerReady}
            onMapReady={handleMapReady}
            onSamBox={handleSamBox}
            microSamAvailable={microSamAvailable}
            aiBoxReady={aiBoxReady}
            onOpenSamBoxConfig={() => setSamBoxConfigOpen(true)}
            onToast={handleMergeToast}
            onExpanderActionReady={handleExpanderActionReady}
          />
          </Box>
        )}

        {/* Diameter measurement overlay */}
        {measurePhase !== 'idle' && (
          <Box
            sx={{ position: 'absolute', inset: 0, zIndex: 500, cursor: 'crosshair', touchAction: 'none' }}
            onClick={handleMeasureClick}
            onMouseMove={handleMeasureMouseMove}
            onTouchMove={handleMeasureTouchMove}
            onTouchEnd={handleMeasureTouchEnd}
          >
            {/* Instruction banner */}
            <Box sx={{
              position: 'absolute', top: 16, left: '50%', transform: 'translateX(-50%)',
              bgcolor: 'rgba(0,0,0,0.78)', color: '#fff',
              px: { xs: 2, sm: 3 }, py: 1.25, borderRadius: 2,
              fontSize: { xs: '0.8rem', sm: '0.875rem' }, pointerEvents: 'none', zIndex: 10,
              display: 'flex', alignItems: 'center', gap: { xs: 1, sm: 2 },
              whiteSpace: 'normal', textAlign: 'center',
              maxWidth: { xs: 'calc(100% - 32px)', sm: 'none' },
            }}>
              {measurePhase === 'first'
                ? 'Tap one edge of a representative object'
                : 'Tap the opposite edge to complete measurement'}
              <Box component="span" sx={{ fontSize: '0.75rem', opacity: 0.65, display: { xs: 'none', sm: 'inline' } }}>Esc to cancel</Box>
            </Box>

            {/* SVG ruler line */}
            {measureScreenPt1 && measureScreenMouse && (
              <svg style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}>
                <line
                  x1={measureScreenPt1[0]} y1={measureScreenPt1[1]}
                  x2={measureScreenMouse[0]} y2={measureScreenMouse[1]}
                  stroke="rgba(255,220,0,0.9)" strokeWidth={2} strokeDasharray="6,3"
                />
                <circle cx={measureScreenPt1[0]} cy={measureScreenPt1[1]} r={5} fill="rgba(255,220,0,0.9)" />
                <circle cx={measureScreenMouse[0]} cy={measureScreenMouse[1]} r={4} fill="rgba(255,220,0,0.75)" />
              </svg>
            )}
            {measureScreenPt1 && !measureScreenMouse && (
              <svg style={{ position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none' }}>
                <circle cx={measureScreenPt1[0]} cy={measureScreenPt1[1]} r={5} fill="rgba(255,220,0,0.9)" />
              </svg>
            )}
          </Box>
        )}

        {!withheld && allAnnotatedInfo && (
          <Box
            sx={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              bgcolor: 'rgba(0,0,0,0.03)',
              zIndex: 1100,
            }}
          >
            <Box
              sx={{
                textAlign: 'center',
                p: 5,
                maxWidth: 480,
                bgcolor: 'white',
                borderRadius: 3,
                boxShadow: '0 8px 32px rgba(0,0,0,0.12)',
              }}
            >
              <CheckCircleOutlineIcon sx={{ fontSize: 64, color: 'success.main', mb: 2 }} />
              <Typography variant="h5" fontWeight={600} gutterBottom>
                All Images Annotated
              </Typography>
              <Typography variant="body1" color="text.secondary" sx={{ mb: 3 }}>
                {allAnnotatedInfo.message}
              </Typography>
              <Box sx={{ display: 'flex', gap: 1.5, justifyContent: 'center', flexWrap: 'wrap' }}>
                <MuiButton
                  variant="contained"
                  color="primary"
                  onClick={() => advanceToNextImage()}
                  sx={{ textTransform: 'none' }}
                >
                  Check for new images
                </MuiButton>
                <MuiButton
                  variant="outlined"
                  color="primary"
                  onClick={handleOpenRefinePicker}
                  sx={{ textTransform: 'none' }}
                >
                  Browse images
                </MuiButton>
              </Box>
            </Box>
          </Box>
        )}

        {!withheld && noImagesInfo && (
          <Box
            sx={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              bgcolor: 'rgba(0,0,0,0.03)',
              zIndex: 1100,
            }}
          >
            <Box
              sx={{
                textAlign: 'center',
                p: 5,
                maxWidth: 480,
                bgcolor: 'white',
                borderRadius: 3,
                boxShadow: '0 8px 32px rgba(0,0,0,0.12)',
              }}
            >
              <Typography variant="h5" fontWeight={600} gutterBottom>
                {noImagesInfo.status === 'waiting' ? 'No Image to Open Now' : 'No Images Available'}
              </Typography>
              <Typography variant="body1" color="text.secondary" sx={{ mb: 3 }}>
                {noImagesInfo.message}
              </Typography>
              <Box sx={{ display: 'flex', gap: 1.5, justifyContent: 'center', flexWrap: 'wrap' }}>
                <MuiButton
                  variant="outlined"
                  onClick={() => {
                    if (!noImagesInfo.stem) { advanceToNextImage(); return; }
                    // For the list of images, which may have changed meanwhile.
                    service?.getDatasetIndex().then(setDatasetIndex).catch(() => {});
                    loadImageByStem(noImagesInfo.stem);
                  }}
                  sx={{ textTransform: 'none' }}
                >
                  Try again
                </MuiButton>
                {noImagesInfo.status === 'waiting' && datasetIndex?.pending_images && (
                  <MuiButton variant="outlined" onClick={handleOpenRefinePicker} sx={{ textTransform: 'none' }}>
                    Browse images
                  </MuiButton>
                )}
              </Box>
            </Box>
          </Box>
        )}

        {(permissionDenied || withheld) && (
          <Box
            sx={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              // Over the image unless it may not be seen.
              bgcolor: withheld ? '#1a1a2e' : 'rgba(0,0,0,0.03)',
              zIndex: 1100,
            }}
          >
            <Box
              sx={{
                textAlign: 'center',
                p: 5,
                maxWidth: 480,
                bgcolor: 'white',
                borderRadius: 3,
                boxShadow: '0 8px 32px rgba(0,0,0,0.12)',
              }}
            >
              {user?.email ? (
                <>
                  <Typography variant="h5" fontWeight={600} gutterBottom>
                    Access needed
                  </Typography>
                  <Typography variant="body1" color="text.secondary" sx={{ mb: 3 }}>
                    This dataset is private and {user.email} does not have access to it yet. Request access
                    and an owner or manager can grant it.
                  </Typography>
                  {requestAccessState === 'requested' ? (
                    <Typography variant="body2" color="success.main" sx={{ fontWeight: 500 }}>
                      Access requested. An owner or manager will need to approve it.
                    </Typography>
                  ) : (
                    <Box sx={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 1 }}>
                      <MuiButton
                        variant="contained"
                        onClick={handleRequestAccess}
                        disabled={requestAccessState === 'requesting'}
                      >
                        {requestAccessState === 'requesting' ? 'Requesting...' : 'Request access'}
                      </MuiButton>
                      {requestAccessState === 'error' && (
                        <Typography variant="body2" color="error.main">
                          {requestAccessError}
                        </Typography>
                      )}
                    </Box>
                  )}
                </>
              ) : (
                <>
                  <Typography variant="h5" fontWeight={600} gutterBottom>
                    Log in to continue
                  </Typography>
                  <Typography variant="body1" color="text.secondary" sx={{ mb: 3 }}>
                    {saveRefused && !withheld
                      ? 'Saving needs a login. Your drawing stays here.'
                      : indexRefused || openToAll === false
                      ? 'This dataset is private. Log in with an account that has access to view and annotate it.'
                      : 'Log in to go on with this dataset.'}
                  </Typography>
                  <Box sx={{ display: 'flex', justifyContent: 'center' }}>
                    <LoginButton />
                  </Box>
                </>
              )}
            </Box>
          </Box>
        )}

        {!withheld && (showStatusOverlay || isLoadingImage || isSaving || isRunningCellpose) && (
          <Box
            sx={{
              position: 'absolute',
              inset: 0,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
              flexDirection: 'column',
              gap: 2,
              bgcolor: 'rgba(0,0,0,0.35)',
              zIndex: 1100,
              pointerEvents: showStatusOverlay ? 'all' : 'all',
            }}
          >
            {statusSeverity === 'error' ? (
              <Box
                sx={{
                  bgcolor: '#fff',
                  borderRadius: 3,
                  p: 3,
                  maxWidth: 360,
                  textAlign: 'center',
                  boxShadow: '0 8px 32px rgba(0,0,0,0.25)',
                }}
              >
                <Typography variant="subtitle1" fontWeight={600} gutterBottom>
                  {statusHeading}
                </Typography>
                <Typography variant="body2" color="text.secondary" sx={{ mb: 2.5 }}>
                  {statusBody}
                </Typography>
                <MuiButton variant="contained" onClick={handleRetryConnection}>
                  Try again
                </MuiButton>
              </Box>
            ) : (
              <>
                <CircularProgress size={48} sx={{ color: '#fff' }} />
                {statusMessage && (
                  <Typography variant="body2" sx={{ color: '#fff' }}>{statusMessage}</Typography>
                )}
              </>
            )}
          </Box>
        )}

        {/* They can name an image. */}
        {!withheld && <FloatingBanners banners={banners} />}
      </Box>

      <ConfirmDialog
        open={clearConfirmOpen}
        title={`Clear all ${activeLabel?.name ?? ''} masks`}
        message={`Remove every ${activeLabel?.name ?? ''} mask from this image? Masks of other labels stay. You can undo this with Ctrl+Z.`}
        confirmLabel="Clear All"
        cancelLabel="Cancel"
        onConfirm={handleConfirmClear}
        onCancel={() => setClearConfirmOpen(false)}
      />

      {replaceSavedDialog}

      {cellposeDialogElement}

      <SamBoxModelDialog
        open={samBoxConfigOpen}
        onClose={() => setSamBoxConfigOpen(false)}
        modelType={samBoxModelType}
        onSelectModelType={setSamBoxModelType}
        loadedModelType={loadedModelType}
        microSamAvailable={microSamAvailable}
        embeddedModelTypes={embeddedModelTypes}
        embeddedModelTypesLoading={!datasetIndex}
        onRecomputeEmbedding={handleRecomputeEmbedding}
        onStartAnnotating={handleStartAnnotating}
      />

      <CLAHEDialog
        open={claheDialogOpen}
        config={claheConfig}
        onConfigChange={setClaheConfig}
        onApply={handleCLAHEApply}
        onClose={closeCLAHEDialog}
        kernelReady={kernelPackagesInstalled}
        isApplying={isApplyingCLAHE}
      />

      <MaskFilterDialog
        open={maskFilterOpen}
        onClose={() => setMaskFilterOpen(false)}
        getVectorSource={getVectorSource}
        onSaveUndo={handleSaveUndo}
        onBanner={addBanner}
      />

      {/* Never show the first-visit tutorial on top of the connecting/error
          overlay (reported bug) — it stays queued in `helpOpen`
          and appears once the overlay clears. */}
      <HelpTutorial open={helpOpen && !showStatusOverlay} onClose={() => setHelpOpen(false)} />

      <Dialog
        open={refinePickerOpen && !withheld}
        onClose={() => setRefinePickerOpen(false)}
        maxWidth="sm"
        fullWidth
      >
        <DialogTitle>
          Browse images
        </DialogTitle>
        <DialogContent dividers sx={{ p: 0 }}>
          {!datasetIndex ? (
            <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', py: 4 }}>
              <CircularProgress size={28} />
            </Box>
          ) : datasetIndex.images.length + (datasetIndex.pending_images?.length ?? 0) === 0 ? (
            <Box sx={{ p: 3, textAlign: 'center' }}>
              <Typography variant="body2" color="text.secondary">
                No images in this dataset.
              </Typography>
            </Box>
          ) : (
            <List dense sx={{ maxHeight: 360, overflowY: 'auto' }}>
              {[...datasetIndex.images, ...(datasetIndex.pending_images ?? [])].map((img) => {
                const waits = 'online' in img;
                const isAnnotated = Boolean(
                  serviceConfig && datasetIndex.my_annotations[serviceConfig.label]?.[img.stem],
                );
                return (
                  <ListItemButton
                    key={img.stem}
                    onClick={() => handlePickRefineImage(img.stem)}
                  >
                    <ListItemIcon sx={{ minWidth: 36 }}>
                      {isAnnotated ? (
                        <CheckCircleOutlineIcon sx={{ color: 'success.main', fontSize: 20 }} />
                      ) : (
                        <Box sx={{ width: 20, height: 20 }} />
                      )}
                    </ListItemIcon>
                    <ListItemText
                      primary={img.stem}
                      secondary={waits
                        ? (img.online ? 'Not uploaded yet' : "Not uploaded, the provider's computer is not connected")
                        : isAnnotated ? 'Annotated' : 'Not annotated'}
                    />
                  </ListItemButton>
                );
              })}
            </List>
          )}
        </DialogContent>
        <DialogActions>
          <MuiButton onClick={() => setRefinePickerOpen(false)} sx={{ textTransform: 'none' }}>
            Cancel
          </MuiButton>
        </DialogActions>
      </Dialog>
      </Box>
    </Box>
  );
};

/**
 * The page of one person.
 *
 * A drawing that is not saved lives on the open page and outlasts a logout, so
 * that the same person finds it again after a login. For a DIFFERENT person the
 * page starts anew: nothing of the first one is shown, and nothing can be saved
 * in the name of the second. A visitor who logs in for the first time keeps
 * what they drew before.
 */
const AnnotatePageOfOnePerson: React.FC<AnnotatePageProps> = (props) => {
  const personId = useHyphaStore(idOf);
  const lastPersonRef = useRef<string | null>(null);
  const [pageNumber, setPageNumber] = useState(0);
  // Before the browser paints: the next person does not see the old page at all.
  useLayoutEffect(() => {
    if (!personId) return;
    const another = lastPersonRef.current !== null && lastPersonRef.current !== personId;
    lastPersonRef.current = personId;
    if (!another) return;
    // The image and the undo steps are kept outside the page.
    useAnnotationStore.setState({
      imageUrl: null, imageWidth: 0, imageHeight: 0, undoStack: [], canUndo: false, error: null, segmentationPending: false,
    });
    strokeGate.end();
    setPageNumber((n) => n + 1);
  }, [personId]);
  return <AnnotatePage key={pageNumber} {...props} />;
};

export default AnnotatePageOfOnePerson;
