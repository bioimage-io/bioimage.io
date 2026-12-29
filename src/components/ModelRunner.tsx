import React, { useState, useEffect, useRef } from 'react';
import { useHyphaContext } from '../HyphaContext';
import { useHyphaStore } from '../store/hyphaStore';
import { ImagejJsController } from '../utils/viewerControl';
import { 
  ModelRunnerEngine, 
  getRdfTensorUrl, 
  rdfHasTensor, 

} from '../utils/modelRun';
import { imjoyToTfjs, inferImgAxesViaSpec, mapAxes, parseAxes, isImg2Img, processForShow } from '../utils/imgProcess';
import { channelCountProblem } from '../utils/channelCount';
import { BIOIMAGEIO_MODEL_RUNNER_SERVICE_ID } from '../utils/bioengineService';
import { HYPHA_SERVER_URL } from '../config/hypha';
import { useModelRunnerConnection } from '../hooks/useModelRunnerConnection';
import AdvancedOptions from './AdvancedOptions';
import InferenceProgressDialog, { InferenceProgress } from './InferenceProgressDialog';
import { bannerForRunFailure } from '../utils/runnerErrors';
import { IMAGEJ_VIEWER_URL } from '../utils/imagejPrefetch';
import { AnsweredError, isServiceAway, isUnknownRun, MODEL_RUN_AWAY, ServiceAwayError } from '../utils/runAvailability';
import { offersViewerRetry, runnerStartupStatus } from '../utils/runnerStatusText';
import { openWithRetry } from '../utils/openWithRetry';
import { RunnerStages } from '../types/runStatus';
import { saveRunId, loadRunId, clearRunId } from '../utils/runPersistence';

/** Progress dict emitted by get_infer_status on the v1.15+ async API. */
interface InferProgress {
  queue_position: number;
  /** Unix seconds when the request was queued. */
  submitted_at: number | null;
  model_download: number | null;
  env_setup: null;
  running: number | null;
  /** Per-step start/end/queue_position (v1.15.23+); drives the timeline. */
  stages?: RunnerStages | null;
  /** Coarse lifecycle state (v1.15.36+): queued | model_download | env_setup |
   *  running | completed | failed | cancelled. Undefined on older runners. */
  state?: string | null;
  /** Unix seconds when the run finished; null until then. Freezes the timeline. */
  completed_at: number | null;
}

// Extend the ModelRunnerEngine type to properly type the runTiles method
interface ExtendedModelRunnerEngine extends ModelRunnerEngine {
  runTiles: (
    tensor: any,
    inputSpec: any,
    outputSpec: any,
    tileSizes: any,
    tileOverlaps: any,
    additionalParameters?: any,
    reportFunc?: (msg: string) => void,
    enableTiling?: boolean,
    progressCallback?: (status: InferProgress) => void
  ) => Promise<any>;
  init: (token?: string | null, serviceId?: string) => Promise<void>;
}

// Define interfaces for RDF structure
interface AxisSpec {
  type: 'batch' | 'channel' | 'space';
  id?: string;
  size?: {
    min: number;
    step?: number;
  };
  halo?: number;
  channel_names?: string[];
  scale?: number;
  concatenable?: boolean;
}

interface ModelInputSpec {
  axes: string | AxisSpec[];
  data_type?: string;
  shape?: {
    min: number[];
    step?: number[];
  };
  data?: {
    type: string;
  };
  test_tensor?: {
    source: string;
    sha256?: string;
  };
  sample_tensor?: {
    source: string;
    sha256?: string;
  };
  id?: string;
}

interface ModelOutputSpec {
  axes: string | AxisSpec[];
  halo?: number[];
  test_tensor?: {
    source: string;
    sha256?: string;
  };
  sample_tensor?: {
    source: string;
    sha256?: string;
  };
  id?: string;
}

interface ModelRDF {
  id: string;
  name: string;
  description?: string;
  inputs: ModelInputSpec[];
  outputs: ModelOutputSpec[];
  test_inputs?: string[];
  test_outputs?: string[];
  sample_inputs?: string[];
  sample_outputs?: string[];
  [key: string]: any; // Allow other properties
}

// Helper function to check if an object has a property
const rdfHas = (rdf: ModelRDF | null, key: string): boolean => {
  return rdfHasTensor(rdf, key);
};

/** The work, or nobody at the other end after half a minute. None of it may take for ever. */
const inTime = (work: Promise<unknown>) => Promise.race([work, new Promise((_, reject) => {
  setTimeout(() => reject(new ServiceAwayError()), 30000);
})]);

interface ModelRunnerProps {
  artifactId?: string;
  isStaged?: boolean;
  isDisabled?: boolean;
  className?: string;
  onRunStateChange?: (isRunning: boolean) => void;
  /**
   * Called once the image viewer window exists. The record page uses it to stand its prefetch
   * frame down at the right moment: at the click there is still work in flight, and dropping the
   * frame then throws away whatever it has not finished fetching.
   */
  onViewerReady?: () => void;
  createContainerCallback?: (containerId: string) => string;
  modelUrl?: string;
}

const ModelRunner: React.FC<ModelRunnerProps> = ({
  artifactId,
  isStaged = false,
  isDisabled = false,
  className = '',
  onRunStateChange,
  onViewerReady,
  createContainerCallback,
  modelUrl
}) => {
  const { hyphaCoreAPI, isHyphaCoreReady } = useHyphaContext();
  const { isLoggedIn } = useHyphaStore();
  // One probe for both KTH and deNBI; the selected site drives the service
  // id passed to ModelRunnerEngine.init below. The advanced "Service ID"
  // text input below still overrides this when an operator types a value.
  // Shared runner connection + Advanced Options (Server URL / Service ID
  // override live in a shared store, identical to the other pages).
  const conn = useModelRunnerConnection();
  const modelRunners = conn.modelRunners;
  // Nobody answers just now. The page says so in place of any other message until somebody does.
  const isAway = isLoggedIn && !modelRunners.loading && !modelRunners.hasAny;
  const modelId = artifactId ? artifactId.split('/').pop() : undefined;
  // model-runner 2.11.2 serves Cellpose-3 from its own internal environment,
  // so every model routes to the same service. The former cellpose3-runner
  // detour and its capability probe are gone.
  const [isLoading, setIsLoading] = useState(false);
  const [isRunning, setIsRunning] = useState(false);
  const [currentWindowId, setCurrentWindowId] = useState<string | null>(null);
  const [viewerControl, setViewerControl] = useState<ImagejJsController | null>(null);
  const [runner, setRunner] = useState<ExtendedModelRunnerEngine | null>(null);
  const [infoMessage, setInfoMessage] = useState<string>("");
  const [isError, setIsError] = useState<boolean>(false);
  // Amber, non-alarming notice (e.g. "BioEngine starting shortly") — distinct
  // from the red error state so a transient not-ready condition doesn't read
  // like a hard failure.
  const [isNotice, setIsNotice] = useState<boolean>(false);
  const [isWaiting, setIsWaiting] = useState<boolean>(false);
  const [inputLoaded, setInputLoaded] = useState<boolean>(false);
  const [tilingEnabled, setTilingEnabled] = useState<boolean>(false);

  // v1.15+ async infer progress, mapped for the progress dialog (null when
  // idle). The StepTimeline inside the dialog owns its own per-second tick.
  const [inferProgress, setInferProgress] = useState<InferenceProgress | null>(null);
  // True while a run is in flight — gates the "View progress" button and the
  // dialog's in-progress title/animation.
  const [inferRunning, setInferRunning] = useState<boolean>(false);
  // True once a run finishes successfully — shows the green completion message
  // and the "View details" button that reopens the (now frozen) dialog.
  const [inferCompleted, setInferCompleted] = useState<boolean>(false);
  // Whether the Model Inference progress/complete dialog is open. Auto-opens on
  // run start and auto-closes when the result returns; the inline buttons let
  // the user reopen it.
  const [inferDialogOpen, setInferDialogOpen] = useState<boolean>(false);
  // A persisted, still-valid infer request id for THIS model found on mount — a
  // run that was in flight before a page refresh. Surfaced as a click-to-resume
  // badge (we do not auto-open the dialog).
  const [resumableInferId, setResumableInferId] = useState<string | null>(null);
  // True while a cancel request is being sent to the runner.
  const [isCancellingInfer, setIsCancellingInfer] = useState<boolean>(false);

  // Tiling is inference-specific and stays local; the Server URL / Service ID
  // override come from the shared connection (conn).
  const [tileSize, setTileSize] = useState<number>(512);

  // Effective service id for the next ModelRunnerEngine.init() call.
  // Resolution order: explicit override > toggle's active site > KTH constant
  // (legacy fallback so this component never produces an empty serviceId).
  const serviceId = conn.serviceIdOverride.trim()
    || modelRunners.activeServiceId
    || BIOIMAGEIO_MODEL_RUNNER_SERVICE_ID;
  
  // Button states
  const [buttonEnabledRun, setButtonEnabledRun] = useState<boolean>(false);
  const [buttonEnabledInput, setButtonEnabledInput] = useState<boolean>(false);
  const [buttonEnabledOutput, setButtonEnabledOutput] = useState<boolean>(false);
  const [modelInitialized, setModelInitialized] = useState<boolean>(false);
  // The model half of the setup is done while the viewer half is still going.
  // modelInitialized means BOTH are ready, which is what the action buttons
  // need; modelReady means the model alone, which is what the status line
  // needs so it can stop implying that nothing has happened yet.
  const [modelReady, setModelReady] = useState<boolean>(false);
  // When the wait for the viewer began, so the panel can show how long it has
  // been going. The row asks for progress where progress is available, and the
  // third-party viewer page reports none, so elapsed time is what there is.
  const [viewerWaitStartedAt, setViewerWaitStartedAt] = useState<number | null>(null);
  const [viewerWaitSeconds, setViewerWaitSeconds] = useState<number>(0);
  const initializingRef = useRef<boolean>(false);

  const [viewerFailed, setViewerFailed] = useState<boolean>(false);
  // Asks for another try of the viewer. Set while one is going on.
  const loadViewerAgainRef = useRef<(() => void) | null>(null);
  // Counts the viewers asked for by a setup or a reload. One that answers late, after another has
  // taken its place, must not speak for that one.
  const viewerRequestRef = useRef(0);

  const viewerWait = { modelReady, viewerWaitSeconds, viewerFailed };
  const viewerStatusText = runnerStartupStatus(viewerWait);
  // The model is there and the viewer is not. Whatever else the panel has to say then, the wait and
  // the way out of it are said as well.
  const waitingForViewer = modelReady && !modelInitialized && (viewerWaitStartedAt !== null || viewerFailed);

  // Tick once a second while the viewer is still loading, and only then.
  useEffect(() => {
    if (viewerWaitStartedAt === null) {
      setViewerWaitSeconds(0);
      return;
    }
    setViewerWaitSeconds(0);
    const id = setInterval(() => {
      setViewerWaitSeconds(Math.round((Date.now() - viewerWaitStartedAt) / 1000));
    }, 1000);
    return () => clearInterval(id);
  }, [viewerWaitStartedAt]);

  // Auto-initialize when component mounts. We also wait until the runner
  // probe has settled so the FIRST init uses the toggle's resolved
  // activeServiceId (KTH if reachable, deNBI fallback otherwise). Without
  // this gate the effect fires with the KTH constant and surfaces a
  // "Service not found" error before useModelRunners has a chance to pick
  // deNBI when KTH is unreachable (the situation an anonymous viewer hits
  // when the production KTH worker is down or restricted).
  useEffect(() => {
    if (
      artifactId && hyphaCoreAPI && isHyphaCoreReady && isLoggedIn
      && !isRunning && !isLoading && !initializingRef.current
      && !modelRunners.loading && modelRunners.hasAny
    ) {
      setupRunner();
    }
  }, [artifactId, hyphaCoreAPI, isHyphaCoreReady, isLoggedIn, modelRunners.loading, modelRunners.hasAny, modelRunners.activeServiceId]);

  // Surface a resumable in-flight inference for this model (survives page refresh).
  useEffect(() => {
    const mid = artifactId ? artifactId.split('/').pop() : undefined;
    setResumableInferId(mid ? loadRunId('infer', mid) : null);
  }, [artifactId]);

  // Add spinner animation CSS
  useEffect(() => {
    const styleId = 'model-runner-spinner-styles';
    if (!document.getElementById(styleId)) {
      const style = document.createElement('style');
      style.id = styleId;
      style.textContent = `
        @keyframes modelRunnerSpin {
          0% { transform: rotate(0deg); }
          100% { transform: rotate(360deg); }
        }
      `;
      document.head.appendChild(style);
    }
    return () => {
      const existingStyle = document.getElementById(styleId);
      if (existingStyle) {
        existingStyle.remove();
      }
    };
  }, []);

  const setInfoPanel = (
    message: string,
    waiting: boolean = false,
    error: boolean = false,
    notice: boolean = false,
  ) => {
    setInfoMessage(message);
    setIsWaiting(waiting);
    setIsError(error);
    setIsNotice(notice);
  };

  const updateButtonStates = (enabled: boolean, modelRunner = runner) => {
    if (!modelRunner?.rdf) {
      setButtonEnabledRun(false);
      setButtonEnabledInput(false);
      setButtonEnabledOutput(false);
    } else {
      setButtonEnabledRun(enabled);
      setButtonEnabledInput(enabled && (
        rdfHas(modelRunner.rdf as ModelRDF, "test_inputs") || 
        rdfHas(modelRunner.rdf as ModelRDF, "sample_inputs")
      ));
      setButtonEnabledOutput(enabled && (
        rdfHas(modelRunner.rdf as ModelRDF, "test_outputs") || 
        rdfHas(modelRunner.rdf as ModelRDF, "sample_outputs")
      ));
    }
  };

  // Initialize button states - all disabled before model initialization
  useEffect(() => {
    if (!modelInitialized) {
      setButtonEnabledRun(false);
      setButtonEnabledInput(false);
      setButtonEnabledOutput(false);
    }
  }, [modelInitialized]);

  // Somebody answers again. It may be a new process, for which the old handle is no good.
  const wasAwayRef = useRef(false);
  const cameBackRef = useRef<Promise<unknown>>(Promise.resolve());
  useEffect(() => {
    if (isAway) { wasAwayRef.current = true; return; }
    if (!wasAwayRef.current || modelRunners.loading) return;
    wasAwayRef.current = false;
    if (runner) cameBackRef.current = inTime(runner.init(null, serviceId)).catch(() => modelRunners.reportAway());
  }, [isAway, modelRunners.loading]); // eslint-disable-line react-hooks/exhaustive-deps

  const runModel = async () => {
    if (!artifactId || !hyphaCoreAPI || !isHyphaCoreReady || !runner || !viewerControl) {
      console.error('Cannot run model: Missing dependencies');
      return;
    }

    setIsLoading(true);
    setButtonEnabledRun(false);
    // Reset any leftover state from a previous run.
    clearInferPanel();
    setInfoPanel("Running the model...", true);

    // Fallback start time for the "Run started" display when the runner hasn't
    // reported submitted_at yet. Timestamps are otherwise trusted as-is.
    const submittedAtClient = Date.now() / 1000;
    const modelId = artifactId.split('/').pop();
    (runner as any).forgetRequest();

    try {
      // Get the input image from the viewer
      const img = await viewerControl.getImage();
      
      // Get the RDF specs
      const rdf = runner.rdf as ModelRDF;
      const inputSpec = rdf.inputs[0];
      const outputSpec = rdf.outputs[0];
      
      // Infer the image axes and reshape the tensor to match input spec
      const imgAxes = inferImgAxesViaSpec(img._rshape, inputSpec.axes, true);
      console.log("Input image axes:", imgAxes);
      console.log("Reshaping image to match the input spec");
      
      // Convert image to tensor and reshape
      const tensor = imjoyToTfjs(img);
      const reshapedTensor = mapAxes(tensor, imgAxes, parseAxes(inputSpec));

      const problem = channelCountProblem(inputSpec, reshapedTensor.shape);
      if (problem) {
        setInfoPanel(problem, false, false, true);
        return; // the finally below still runs
      }

      // It will be sent: from here on it is a run, with its progress dialog.
      setResumableInferId(null); // a fresh run supersedes any resumable one
      setInferRunning(true);
      setInferDialogOpen(true);
      await cameBackRef.current;
      
      // Use custom tile size if tiling is enabled, otherwise use defaults
      let tileSizes = runner.getDefaultTileSizes();
      const tileOverlaps = runner.getDefaultTileOverlaps();
      
      // Shown ahead of every progress message, so the progress updates do not replace it.
      let tileSizeNote = '';

      // Override tile sizes if tiling is enabled and custom size is set
      if (tilingEnabled && tileSize > 0) {
        // A fixed axis accepts exactly one extent, so a custom tile size on it produces a
        // tile the model rejects outright. Honour the custom size only where the model
        // actually has freedom, and say so rather than silently ignoring what was typed.
        const fixedAxes = runner.getFixedAxes();
        const ignored: string[] = [];
        for (const axis of ['y', 'x']) {
          if (!(axis in tileSizes)) continue;
          if (fixedAxes.includes(axis)) {
            ignored.push(axis);
          } else {
            (tileSizes as any)[axis] = tileSize;
          }
        }
        if (ignored.length > 0) {
          const applied = ['y', 'x'].filter(a => a in tileSizes && !ignored.includes(a));
          tileSizeNote = applied.length > 0
            ? `This model has a fixed size along ${ignored.join(' and ')}, so the custom tile size was applied only along ${applied.join(' and ')}. Tiles are ${tileSizes.y} by ${tileSizes.x} pixels.`
            : `This model only accepts a fixed input size, so the custom tile size was not applied. Tiles are ${tileSizes.y} by ${tileSizes.x} pixels.`;
        }
      }
      
      // Create parameters store object with default values
      const parametersStore = {
        tileSizes,
        tileOverlaps,
        additionalParameters: undefined as any
      };
      
      // Run the model with or without tiling
      const outTensor = await runner.runTiles(
        reshapedTensor,
        inputSpec,
        outputSpec,
        parametersStore.tileSizes,
        parametersStore.tileOverlaps,
        parametersStore.additionalParameters,
        (msg: string) => setInfoPanel(tileSizeNote ? `${tileSizeNote} ${msg}` : msg, true),
        tilingEnabled,
        (status: InferProgress) => {
          setInferProgress({
            submittedAt: status.submitted_at ?? submittedAtClient,
            stages: status.stages ?? null,
            state: (status.state ?? null) as InferenceProgress['state'],
            queuePosition: status.queue_position ?? 0,
            modelDownload: status.model_download ?? null,
            running: status.running ?? null,
            completedAt: status.completed_at ?? null,
          });
          // Persist the in-flight request id so a page refresh can resume
          // following the run (per-model, 3h TTL). The engine surfaces it once
          // infer() has returned it.
          const rid = (runner as any)?.currentRequestId;
          if (rid && modelId) saveRunId('infer', modelId, rid);
        }
      );
      if (modelId) clearRunId('infer', modelId); // completed

      // Result is back: freeze the timeline (prefer the runner's completed_at,
      // else stamp now) and auto-close the in-progress dialog so the output is
      // visible in the viewer.
      setInferProgress(prev =>
        prev ? { ...prev, completedAt: prev.completedAt ?? Date.now() / 1000 } : prev
      );
      setInferDialogOpen(false);

      // Display the results
      if (runner.isImg2Img()) {
        // Image segmentation/transformation model
        const imgsForShow = processForShow(outTensor, outputSpec.axes);
        await viewerControl.showImgs(imgsForShow, "output");
      } else {
        // Classification model
        await viewerControl.showTableFromTensor(outTensor, "output");
      }

      // Surface the green success message inline; the frozen timeline stays
      // available behind the "View details" button.
      setInferCompleted(true);
      setInfoPanel("", false, false);
    } catch (error) {
      console.error('Failed to run model:', error);
      // A run whose service left may well go on. It can be resumed when somebody answers again.
      const goesOn: string | null = isServiceAway(error) ? (runner as any).currentRequestId : null;
      if (modelId && goesOn) saveRunId('infer', modelId, goesOn);
      else if (modelId) clearRunId('infer', modelId);

      // A cancelled run surfaces as an Error('cancelled') from the poll loop
      // (result = { error: 'cancelled' }). The last poll already flipped
      // progress.state to 'cancelled' and froze the timeline, so keep the dialog
      // on that terminal state and show a neutral notice, not a red error.
      if (error instanceof Error && error.message === 'cancelled') {
        setInferProgress(prev => prev ? { ...prev, completedAt: prev.completedAt ?? Date.now() / 1000 } : prev);
        setInferCompleted(false);
        setInfoPanel('Model run cancelled.', false, false, true);
        return; // finally still clears the running/cancelling flags
      }

      setInferDialogOpen(false);
      setInferProgress(null);
      setInferCompleted(false);
      // Which banner a failure deserves is decided by bannerForRunFailure, in runnerErrors,
      // so that it can be tested without rendering this component. It covers the transient
      // runtime-still-starting case (a friendly amber notice rather than a raw traceback),
      // the run that SUCCEEDED but answered with something this page cannot decode, and the
      // generic fallback for everything else.
      if (isServiceAway(error)) {
        setResumableInferId(goesOn);
        modelRunners.reportAway();
        setInfoPanel('');
        return; // the finally below still runs
      }
      const banner = bannerForRunFailure(error);
      setInfoPanel(banner.message, banner.waiting, banner.error, banner.notice);
    } finally {
      setInferRunning(false);
      setIsCancellingInfer(false);
      setIsLoading(false);
      setButtonEnabledRun(true);
    }
  };

  // Best-effort cancel of the in-flight inference. The runner marks the request
  // terminal (state='cancelled'); the poll loop then throws Error('cancelled'),
  // which runModel's catch renders as the cancelled terminal state. No-op if the
  // runner lacks cancel_request.
  const cancelInference = async () => {
    const rid = (runner as any)?.currentRequestId;
    if (!runner || !rid || !(runner as any).canCancel) return;
    setIsCancellingInfer(true);
    try {
      await (runner as any).cancelRequest(rid);
    } catch (err) {
      console.error('Failed to cancel inference:', err);
      // Leave the run going; it may still finish on its own.
      setIsCancellingInfer(false);
    }
  };

  // Reset the inference progress/complete state and close its dialog (used
  // before a new action so a stale completed message doesn't linger).
  const clearInferPanel = () => {
    setInferProgress(null);
    setInferCompleted(false);
    setInferDialogOpen(false);
  };

  // Reconnect to an inference that was still running before a page refresh
  // (click-to-resume badge). This follows the run's per-step progress to
  // completion; it does not re-render the output tensor (a tiled run reconnects
  // to a single tile only), so the user re-runs to view the result.
  const resumeModel = async () => {
    if (!artifactId || !runner || !resumableInferId) return;
    const request_id = resumableInferId;
    const modelId = artifactId.split('/').pop();
    setResumableInferId(null);
    setInferProgress(null);
    setInferCompleted(false);
    setInferRunning(true);
    setInferDialogOpen(true);
    const submittedAtClient = Date.now() / 1000;
    try {
      await cameBackRef.current;
      await (runner as any).resumeInfer(request_id, (status: InferProgress) => setInferProgress({
        submittedAt: status.submitted_at ?? submittedAtClient,
        stages: status.stages ?? null,
        state: (status.state ?? null) as InferenceProgress['state'],
        queuePosition: status.queue_position ?? 0,
        modelDownload: status.model_download ?? null,
        running: status.running ?? null,
        completedAt: status.completed_at ?? null,
      }));
      if (modelId) clearRunId('infer', modelId);
      setInferProgress(prev => prev ? { ...prev, completedAt: prev.completedAt ?? Date.now() / 1000 } : prev);
      setInferCompleted(true);
      setInfoPanel('Reconnected run finished. Re-run to view the output.', false, false);
    } catch (error) {
      console.error('Resume inference failed:', error);
      setInferDialogOpen(false);
      setInferProgress(null);
      setInferCompleted(false);
      if (isServiceAway(error)) {
        // The run may well go on. It can be resumed when somebody answers again.
        setResumableInferId(request_id);
        modelRunners.reportAway();
        setInfoPanel('');
        return; // the finally below still runs
      }
      // Kept unless the service says that it does not have the run, or that the run has failed.
      if (modelId && (isUnknownRun(error) || error instanceof AnsweredError)) clearRunId('infer', modelId);
      else setResumableInferId(request_id);
      setInfoPanel('Could not reconnect to the previous run. Please re-run.', false, true);
    } finally {
      setInferRunning(false);
    }
  };

  /** Open the image viewer in its container. Resolves when it has arrived, however many tries it takes. */
  const openViewer = (containerId: string, modelId: string): Promise<any> => {
    viewerRequestRef.current += 1;
    const request = viewerRequestRef.current;
    // Whatever an earlier viewer left there, or two would share the container.
    const clearContainer = () => document.getElementById(containerId)?.replaceChildren();

    clearContainer();
    setViewerFailed(false);
    return openWithRetry<any>({
      open: () => hyphaCoreAPI.createWindow({
        name: `Run Model: ${modelId}`,
        src: IMAGEJ_VIEWER_URL,
        window_id: containerId
      }),
      isCurrent: () => viewerRequestRef.current === request,
      askedAgain: () => new Promise<void>((resolve) => { loadViewerAgainRef.current = resolve; }),
      onFailure: (error) => {
        console.error('The image viewer did not load:', error);
        setViewerWaitStartedAt(null);
        setViewerFailed(true);
      },
      onAgain: () => {
        clearContainer();
        setViewerFailed(false);
        setViewerWaitStartedAt(Date.now());
      },
    });
  };

  /** Model and viewer are both there: tie them together and unlock the buttons. */
  const connectViewer = (imagej: any, modelRunner: ExtendedModelRunnerEngine) => {
    loadViewerAgainRef.current = null;
    setViewerWaitStartedAt(null);
    setViewerControl(new ImagejJsController(imagej));
    setModelInitialized(true);
    updateButtonStates(true, modelRunner);
  };

  const setupRunner = async () => {
    if (!artifactId || !hyphaCoreAPI || !isHyphaCoreReady) {
      console.error('Cannot setup runner: Missing artifactId or hyphaCoreAPI is not ready');
      return;
    }

    // Prevent multiple simultaneous initializations
    if (initializingRef.current) {
      console.log('Setup already in progress, skipping...');
      return;
    }
    
    initializingRef.current = true;
    setIsLoading(true);

    try {
      // Extract model ID from the full artifactId
      const modelId = artifactId.split('/').pop() || '';
      
      // Create a unique window ID
      const windowId = `model-runner-${modelId}-${Date.now()}`;
      
      // First update the state - call the container creation callback
      let containerId = windowId;
      if (createContainerCallback) {
        containerId = createContainerCallback(windowId);
      }
      
      // Small delay to let React update the DOM with the new container element
      await new Promise(resolve => setTimeout(resolve, 100));
      
      // Store the window ID for future operations
      setCurrentWindowId(containerId);
      
      // Start both ImageJ and model initialization in parallel
      const imageJPromise = openViewer(containerId, modelId);

      // Connect the model runner AND load its RDF concurrently with the ImageJ
      // (CheerpJ) boot. loadModel only needs the model-runner service, not the
      // viewer, so overlapping it with the JVM boot means model readiness no
      // longer waits in series behind "Initializing ImageJ.JS...".
      const modelRunnerPromise = (async () => {
        const modelRunner = new ModelRunnerEngine(conn.serverUrl || HYPHA_SERVER_URL) as ExtendedModelRunnerEngine;
        await inTime(modelRunner.init(null, serviceId));
        await inTime(modelRunner.loadModel(modelId));
        return modelRunner;
      })();

      // AWAIT THE TWO HALVES SEPARATELY, so the panel can say which one it is
      // still waiting for. A single Promise.all here reported one state,
      // "Initializing ImageJ.JS...", from the first moment to the last, even
      // after the model itself was ready. Measured at 1.5 Mbit/s: the Run
      // control unlocked 93.5 s after Open on a cold cache, and the model half
      // is not what takes that long.
      //
      // The viewer's promise never rejects: a try that fails is reported in
      // the panel, and the next one starts when somebody asks for it.
      const modelRunner = await modelRunnerPromise;
      // The mark the boot measurement reads. Between loadModel resolving and
      // the viewer arriving the component used to log nothing at all, so model
      // readiness could not be timed from outside.
      console.log(`Loaded model ${modelId}; waiting for the image viewer`);
      setRunner(modelRunner);
      setModelReady(true);
      setViewerWaitStartedAt(Date.now());

      const imagej = await imageJPromise;

      // None of the action buttons may activate before the viewer is there.
      connectViewer(imagej, modelRunner);
      if (onViewerReady) onViewerReady();
      setInfoPanel("");

      console.log(`Created window ${containerId} for model ${modelId}`);
      
      setIsRunning(true);
      setIsLoading(false);
      initializingRef.current = false;
      
      // Notify parent component if callback provided
      if (onRunStateChange) {
        onRunStateChange(true);
      }

    } catch (error) {
      console.error('Failed to setup runner:', error);
      // Stop the viewer countdown: the setup is over, successfully or not, and
      // a timer still counting up under an error message says the opposite.
      setViewerWaitStartedAt(null);
      setModelReady(false);
      // The viewer of this setup may still be on its way. It no longer counts.
      viewerRequestRef.current += 1;
      loadViewerAgainRef.current = null;
      const errMsg = error instanceof Error ? error.message : String(error);
      if (isServiceAway(error)) {
        // Set up again by the effect above as soon as somebody answers.
        modelRunners.reportAway();
        setInfoPanel('');
      } else {
        const errorMessage = errMsg.includes('Container element')
          ? "Failed to create container element. Please make sure the container callback is properly implemented."
          : "This model could not be opened for running. See console for details.";
        setInfoPanel(errorMessage, false, true);
      }
      setIsLoading(false);
      initializingRef.current = false;
    }
  };

  const loadTestInput = async () => {
    if (!runner || !viewerControl) return;

    clearInferPanel();
    setInfoPanel("Loading test input...", true);
    
    try {
      const rdf = runner.rdf as ModelRDF;
      if (rdfHas(rdf, "test_inputs")) {
        const testInputUrl = getRdfTensorUrl(rdf, 'test_inputs');
        if (testInputUrl) {
          await viewerControl.viewFromUrl(
            testInputUrl,
            rdf.inputs[0],
            rdf.outputs[0]
          );
          setInputLoaded(true);
          setInfoPanel("Test input loaded successfully!");
          return;
        }
      } else if (rdfHas(rdf, "sample_inputs")) {
        const sampleInputUrl = getRdfTensorUrl(rdf, 'sample_inputs');
        if (sampleInputUrl) {
          await viewerControl.viewFromUrl(
            sampleInputUrl,
            rdf.inputs[0],
            rdf.outputs[0]
          );
          setInputLoaded(true);
          setInfoPanel("Sample input loaded successfully!");
          return;
        }
      } else {
        setInfoPanel("No test or sample input found in this model.", false, true);
        return;
      }
    } catch (err) {
      console.error("Failed to load the test input:", err);
      
      // Extract meaningful error message
      const errorMessage = err instanceof Error ? err.message : String(err);
      const detailedError = `Failed to load test input: ${errorMessage}`;
      
      try {
        const rdf = runner.rdf as ModelRDF;
        if (rdfHas(rdf, "sample_inputs")) {
          console.log("Attempting to load sample input as fallback...");
          const sampleInputUrl = getRdfTensorUrl(rdf, 'sample_inputs');
          if (sampleInputUrl) {
            await viewerControl.viewFromUrl(
              sampleInputUrl,
              rdf.inputs[0], 
              rdf.outputs[0]
            );
            setInputLoaded(true);
            setInfoPanel("Sample input loaded successfully (test input failed)!");
            return;
          }
        }
      } catch (sampleError) {
        console.error("Failed to load sample input:", sampleError);
        const sampleErrorMessage = sampleError instanceof Error ? sampleError.message : String(sampleError);
        setInfoPanel(`Failed to load any input images. Test input error: ${errorMessage}. Sample input error: ${sampleErrorMessage}`, false, true);
        return;
      }
      
      // If we get here, show the original error
      setInfoPanel(detailedError, false, true);
    }
  };

  const loadTestOutput = async () => {
    if (!runner || !viewerControl) return;

    clearInferPanel();
    setInfoPanel("Loading test output...", true);
    
    try {
      const rdf = runner.rdf as ModelRDF;
      if (rdfHas(rdf, "test_outputs")) {
        const testOutputUrl = getRdfTensorUrl(rdf, 'test_outputs');
        if (testOutputUrl) {
          await viewerControl.viewFromUrl(
            testOutputUrl,
            rdf.inputs[0],
            rdf.outputs[0],
            "output"
          );
          setInfoPanel("Test output loaded successfully!");
          return;
        }
      } else if (rdfHas(rdf, "sample_outputs")) {
        const sampleOutputUrl = getRdfTensorUrl(rdf, 'sample_outputs');
        if (sampleOutputUrl) {
          await viewerControl.viewFromUrl(
            sampleOutputUrl,
            rdf.inputs[0],
            rdf.outputs[0],
            "output"
          );
          setInfoPanel("Sample output loaded successfully!");
          return;
        }
      } else {
        setInfoPanel("No test or sample output found in this model.", false, true);
        return;
      }
    } catch (err) {
      console.error("Failed to load the test output:", err);
      
      // Extract meaningful error message
      const errorMessage = err instanceof Error ? err.message : String(err);
      const detailedError = `Failed to load test output: ${errorMessage}`;
      
      try {
        const rdf = runner.rdf as ModelRDF;
        if (rdfHas(rdf, "sample_outputs")) {
          console.log("Attempting to load sample output as fallback...");
          const sampleOutputUrl = getRdfTensorUrl(rdf, 'sample_outputs');
          if (sampleOutputUrl) {
            await viewerControl.viewFromUrl(
              sampleOutputUrl,
              rdf.inputs[0],
              rdf.outputs[0],
              "output"
            );
            setInfoPanel("Sample output loaded successfully (test output failed)!");
            return;
          }
        }
      } catch (sampleError) {
        console.error("Failed to load sample output:", sampleError);
        const sampleErrorMessage = sampleError instanceof Error ? sampleError.message : String(sampleError);
        setInfoPanel(`Failed to load any output images. Test output error: ${errorMessage}. Sample output error: ${sampleErrorMessage}`, false, true);
        return;
      }
      
      // If we get here, show the original error
      setInfoPanel(detailedError, false, true);
    }
  };

  /** After an error: start over with whatever is missing or may be broken. */
  const handleReloadApp = async () => {
    setInfoPanel('');
    // The model never came up.
    if (!runner || !modelInitialized || !currentWindowId) {
      await setupRunner();
      return;
    }
    setModelInitialized(false);
    updateButtonStates(false, runner);
    setInputLoaded(false);
    setViewerWaitStartedAt(Date.now());
    const imagej = await openViewer(currentWindowId, artifactId?.split('/').pop() || '');
    connectViewer(imagej, runner);
  };

  return (
    <div className={`relative ${className}`}>
      {/* Control buttons */}
      <div className="flex flex-wrap gap-2 mb-3">
        <button
          onClick={loadTestInput}
          disabled={!buttonEnabledInput || isWaiting || !isLoggedIn || isAway}
          className={`inline-flex items-center gap-2 px-3 py-2 rounded-md font-medium transition-colors
            ${!buttonEnabledInput || isWaiting || !isLoggedIn || isAway
              ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
              : 'bg-gray-50 text-gray-700 hover:bg-gray-100 border border-gray-300'
            }`}
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
          </svg>
          {!isLoggedIn ? 'Login to Load Sample' : 'Load Sample Image'}
        </button>
        
        <button
          onClick={runModel}
          disabled={!buttonEnabledRun || isWaiting || !isLoggedIn || isAway}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-md font-medium transition-colors
            ${!buttonEnabledRun || isWaiting || !isLoggedIn || isAway
              ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
              : 'bg-blue-600 text-white hover:bg-blue-700 border border-blue-700'
            }`}
        >
          {isWaiting ? (
            <svg className="animate-spin w-4 h-4" viewBox="0 0 24 24">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" fill="none" />
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 718-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 714 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
            </svg>
          ) : (
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} 
                d="M14.752 11.168l-3.197-2.132A1 1 0 0010 9.87v4.263a1 1 0 001.555.832l3.197-2.132a1 1 0 000-1.664z" />
            </svg>
          )}
          {!isLoggedIn ? 'Login to Run Model' : isAway ? 'Running unavailable' : 'Run Model'}
        </button>

        {/* Resume badge: an inference for this model was still running when the page was
            reloaded or the service left. Click to reconnect and follow it to completion. */}
        {resumableInferId && !inferRunning && !isWaiting && !isAway && (
          <button
            type="button"
            onClick={() => { void resumeModel(); }}
            title="An earlier run of this model may still be going. Click to reconnect."
            className="inline-flex items-center gap-1 px-3 py-2 rounded-md text-sm font-medium text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100 transition-colors"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
            Resume run
          </button>
        )}

        <button
          onClick={loadTestOutput}
          disabled={!buttonEnabledOutput || isWaiting || !isLoggedIn || isAway}
          className={`inline-flex items-center gap-2 px-3 py-2 rounded-md font-medium transition-colors
            ${!buttonEnabledOutput || isWaiting || !isLoggedIn || isAway
              ? 'bg-gray-100 text-gray-400 cursor-not-allowed'
              : 'bg-gray-50 text-gray-700 hover:bg-gray-100 border border-gray-300'
            }`}
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
          </svg>
          {!isLoggedIn ? 'Login to Show Reference' : 'Show Reference Output'}
        </button>
        
        {/* Advanced Options — shared popover (Server URL + Service ID + runner
            toggle + Reset Connection). Tiling is inference-specific and slots
            in at the top. */}
        <AdvancedOptions
          serverUrl={conn.serverUrl}
          onServerUrlChange={conn.setServerUrl}
          serviceIdOverride={conn.serviceIdOverride}
          onServiceIdOverrideChange={conn.setServiceIdOverride}
          serviceIdPlaceholder={modelRunners.activeServiceId ?? BIOIMAGEIO_MODEL_RUNNER_SERVICE_ID}
          toggleSelected={conn.toggleSelected}
          onSelectSite={conn.selectSite}
          siteAvailable={{ kth: conn.baseRunners.kth.available, denbi: conn.baseRunners.denbi.available }}
          siteLoading={conn.baseRunners.loading}
          showToggle={isLoggedIn}
          onReset={conn.reset}
          isResetting={conn.isReconnecting || conn.isConnecting}
        >
          {/* Tiling (inference only) */}
          <div className="space-y-3">
            <label className="flex items-center gap-2 text-sm font-medium text-gray-700 cursor-pointer">
              <input
                type="checkbox"
                checked={tilingEnabled}
                onChange={(e) => setTilingEnabled(e.target.checked)}
                className="w-4 h-4 text-blue-600 bg-gray-100 border-gray-300 rounded focus:ring-blue-500 focus:ring-2"
                aria-label="Enable tiling for large images"
              />
              Enable Tiling
            </label>
            {tilingEnabled && (
              <div className="ml-6 space-y-2">
                <label htmlFor="tile-size" className="block text-sm font-medium text-gray-700">
                  Tile Size (pixels)
                </label>
                <input
                  id="tile-size"
                  type="number"
                  value={tileSize}
                  onChange={(e) => setTileSize(parseInt(e.target.value) || 512)}
                  min="64"
                  max="2048"
                  step="64"
                  className="w-24 px-3 py-1 border border-gray-300 rounded-md text-sm focus:ring-blue-500 focus:border-blue-500"
                />
                <span className="text-xs text-gray-500 block">
                  Recommended: 256-1024 pixels
                </span>
              </div>
            )}
          </div>
        </AdvancedOptions>

      </div>


      {/* Enhanced Status Message - moved below buttons */}
      {(isAway || infoMessage || isLoading || isWaiting || !modelInitialized || inferCompleted) && (
        <div className={`mt-4 px-4 py-3 rounded-lg border transition-all duration-300 ${
          isAway
            ? 'bg-gray-50 border-gray-200 text-gray-600'
            : isError
            ? 'bg-red-50 border-red-200 text-red-800'
            : isNotice
              ? 'bg-amber-50 border-amber-200 text-amber-800'
              : isWaiting || isLoading || !modelInitialized
                ? 'bg-blue-50 border-blue-200 text-blue-800'
                : 'bg-green-50 border-green-200 text-green-800'
        }`}>
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              {/* Show spinner for loading states */}
              {!isAway && !viewerFailed && (isWaiting || isLoading || (!modelInitialized && artifactId && hyphaCoreAPI && isHyphaCoreReady && isLoggedIn)) && (
                <div className="flex-shrink-0">
                  <div
                    style={{
                      animation: 'modelRunnerSpin 1s linear infinite',
                      display: 'inline-block'
                    }}
                  >
                    <svg
                      className="w-5 h-5"
                      viewBox="0 0 24 24"
                      fill="none"
                    >
                      <circle
                        cx="12"
                        cy="12"
                        r="10"
                        stroke="currentColor"
                        strokeWidth="4"
                        strokeDasharray="31.416"
                        strokeDashoffset="31.416"
                        opacity="0.3"
                      />
                      <circle
                        cx="12"
                        cy="12"
                        r="10"
                        stroke="currentColor"
                        strokeWidth="4"
                        strokeDasharray="31.416"
                        strokeDashoffset="23.562"
                        strokeLinecap="round"
                      />
                    </svg>
                  </div>
                </div>
              )}

              {/* Plain status text. The step timeline (run start / queue / prep /
                  running) now lives in the Model Inference dialog, opened via the
                  buttons on the right. */}
              <div className="text-base font-medium min-w-0" data-testid="runner-status">
                {isAway ? MODEL_RUN_AWAY : inferCompleted
                  ? infoMessage || "Model execution completed successfully!"
                  : (infoMessage ||
                      (!modelInitialized && artifactId && hyphaCoreAPI && isHyphaCoreReady && isLoggedIn
                        ? viewerStatusText
                        : !isLoggedIn
                          ? "Please log in to run this model"
                          : !hyphaCoreAPI || !isHyphaCoreReady
                            ? "Connecting to Hypha..."
                            : "Ready"
                      ))}
                {!isAway && waitingForViewer && (inferCompleted || infoMessage) && (
                  <div className="mt-2 font-normal">{viewerStatusText}</div>
                )}
                {!isAway && waitingForViewer && offersViewerRetry(viewerWait) && (
                  <button
                    type="button"
                    onClick={() => loadViewerAgainRef.current?.()}
                    className="mt-2 block px-3 py-1.5 rounded-md text-sm font-medium bg-white border border-blue-300 text-blue-700 hover:bg-blue-100"
                  >
                    Load the viewer again
                  </button>
                )}
              </div>
            </div>

            {/* View-details button — reopens the frozen Model Inference Complete
                dialog after a successful run. */}
            {inferCompleted && !inferDialogOpen && (
              <button
                onClick={() => setInferDialogOpen(true)}
                title="View inference details"
                className="flex-shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium text-green-700 transition-transform duration-150 ease-out hover:bg-green-100 active:scale-95"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                </svg>
                View details
              </button>
            )}

            {/* View-progress button — reopens the Model Inference in Progress
                dialog if the user closed it mid-run. */}
            {inferRunning && !inferCompleted && !inferDialogOpen && (
              <button
                onClick={() => setInferDialogOpen(true)}
                title="View inference progress"
                className="flex-shrink-0 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm font-medium text-blue-700 transition-transform duration-150 ease-out hover:bg-blue-100 active:scale-95"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                </svg>
                View progress
              </button>
            )}

            {/* Reload button - only show when there's an error. While the viewer is missing the
                offer to load it again is the way on. */}
            {isError && !isAway && !waitingForViewer && (
              <button
                onClick={handleReloadApp}
                className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md font-medium transition-colors bg-red-100 text-red-700 hover:bg-red-200 border border-red-300"
                title="Reload the application"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                </svg>
                Reload App
              </button>
            )}
          </div>
        </div>
      )}

      {/* Model Inference progress/complete dialog — mirrors the model-test
          dialog. Auto-opens on run start, auto-closes when the result returns,
          and is reopened via the inline "View progress" / "View details"
          buttons. */}
      <InferenceProgressDialog
        open={inferDialogOpen}
        onClose={() => setInferDialogOpen(false)}
        isRunning={inferRunning}
        progress={inferProgress}
        loadingMessage={infoMessage}
        onCancel={() => { void cancelInference(); }}
        isCancelling={isCancellingInfer}
        // Require both the feature and a live request id: the dialog opens the
        // moment the run starts, but infer() has not yet returned the id we
        // cancel with. Gating on currentRequestId keeps the button hidden until
        // there is something to cancel (avoids a silent no-op click on a slow
        // runner). currentRequestId is set before the first status poll, and
        // each poll's setInferProgress re-renders this, so the button appears
        // as soon as the id exists.
        canCancel={!!(runner as any)?.canCancel && !!(runner as any)?.currentRequestId}
      />
    </div>
  );
};

export default ModelRunner; 