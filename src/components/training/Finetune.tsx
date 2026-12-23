import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import {
  BrokerAccessError,
  BrokerErrorCode,
  BrokerRole,
  DatasetWithRole,
  getDataset,
  getDatasetIndex,
  getTrainingUrls,
  setSplitCheckpoint,
  SplitSummary,
} from '../colab/brokerApi';
import { resolvePinnedTrainingService } from '../../utils/trainingServicePin';
import {
  RUNS_PAGE,
  TRAINING_METHOD_INFO,
  TRAINING_PAGE,
} from './trainingVocabulary';
import InfoButton from './InfoButton';
import { lengthForEpochs, TRAINING_LENGTHS } from './trainingLength';
import { activeTrainingWorker, useTrainingWorkers } from '../../hooks/useTrainingWorkers';
import {
  getTrainingServiceOverride,
  getTrainingSitePreference,
} from '../../utils/trainingServicePin';
import TrainingBreadcrumb from './TrainingBreadcrumb';
import DatasetOverview from '../colab/DatasetOverview';
import { getAnnotatedStems, pLimit } from '../colab/datasetApi';
import { useDatasetName } from './useDatasetName';
import { useTrainingCapabilities } from '../../hooks/useTrainingCapabilities';
import { isModelOffered, modelTypeText } from './trainingAllowList';
import {
  backendOfModel,
  buildTrainingModelOptions,
  defaultTrainingParams,
  trainingParamAdvisories,
  trainingParamsFor,
  validateTrainingParams,
} from '../../utils/trainingModels';
import { resolveInitCheckpointUrl } from '../../utils/finetuneCheckpoints';
import { readinessFor, RunReadiness } from '../../utils/runReadiness';
import { ForegroundProbe, probeTrainForeground } from '../../utils/trainForeground';
import { buildStartTrainingImages, unresolvableCount } from '../../utils/startTrainingCall';
import LoginButton from '../LoginButton';
import TrainingServicePicker from './TrainingServicePicker';

export interface FinetuneProps {
  artifactId: string;
  artifactAlias: string;
  server: any;
  user: any;
  artifactManager: any;
}

type TrainingStatusValue = 'PREPARING' | 'TRAINING' | 'COMPLETED' | 'FAILED' | 'STOPPED' | 'UNKNOWN';

/**
 * Read one annotation from its presigned URL.
 *
 * A non-2xx answer throws so the prober counts it as unreadable rather than as
 * empty: a URL that has expired says nothing about whether the annotation
 * marks anything. Kept at module scope because it closes over nothing.
 */
async function fetchAnnotationJson(url: string): Promise<unknown> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`annotation fetch failed with ${res.status}`);
  return res.json();
}

/**
 * Whether the split named in the query string can actually be trained on.
 * `idle` is the state before a run is armed at all, and is what keeps the
 * check from reporting on a page that is only listing past sessions.
 */

/**
 * The broker and hypha-rpc both answer a missing artifact, label or split
 * with a Python traceback, which the page used to render verbatim. Keep the
 * original on the console and show the last line, which is the only part that
 * names what went wrong, capped so a stack cannot take over the card.
 */
function readableServiceError(err: unknown, fallback: string): string {
  const message = err instanceof Error ? err.message : String(err ?? '');
  if (!message.trim()) return fallback;
  // The commonest failure by far, and the one whose own text is least use to
  // a data owner: hypha reports it as a KeyError whose payload is the
  // fully-qualified service id, workspace included. Which service it was
  // looking for is on the console; what the user needs is which control to
  // touch.
  if (/Service not found/i.test(message)) {
    return 'The training service did not answer. Check the service selected above, or try again in a few minutes.';
  }
  const lastLine = message
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .pop();
  if (!lastLine) return fallback;
  // A traceback's last line still carries the exception class, which reads as
  // noise to a data owner. Drop it when there is a message after the colon.
  const withoutClass = lastLine.replace(/^(?:\w+Error|\w+Exception):\s*/, '');
  const cleaned = (withoutClass || lastLine).trim();
  return cleaned.length > 240 ? `${cleaned.slice(0, 240)}...` : cleaned;
}

export interface TrainingSessionStatus {
  session_id: string;
  status: TrainingStatusValue;
  message?: string;
  created_at?: number;
  model_type?: string;
  label?: string;
  n_train_inputs?: number;
  checkpoint_available: boolean;
  val_reused_train?: boolean;
  elapsed_s?: number;
  start_time?: number;
  end_time?: number;
  /**
   * Epoch progress, from model-finetune 0.18.0 on. All three arrive ABSENT
   * from an older replica rather than null, which is why they are optional and
   * why `epochProgressOf` treats absence as "make no claim". The basis is not
   * decoration: it says whether the count was measured during the run or
   * merely inferred from it having finished. See utils/trainingProgress.ts.
   */
  n_epochs?: number | null;
  n_epochs_completed?: number | null;
  n_epochs_completed_basis?: string | null;
}

export const Spinner: React.FC<{ className?: string }> = ({ className = 'w-8 h-8 text-purple-600' }) => (
  <svg className={`animate-spin ${className}`} fill="none" viewBox="0 0 24 24">
    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
    <path
      className="opacity-75"
      fill="currentColor"
      d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"
    />
  </svg>
);

// The `label` field start_training accepts is just a free-form tag (broker/
// micro-sam has no concept of "which dataset" for a session — sessions are
// tracked per worker replica, not per artifact). Sessions started from the
// dataset's finetune view (DatasetOverview.tsx) are tagged
// `<alias>/<annotationLabel>`, so this page finds "this dataset's" sessions
// by prefix among everything else running on the same pinned worker.
const sessionTag = (alias: string, annotationLabel: string) => `${alias}/${annotationLabel}`;

export type ResolvedExportSplit = { split: SplitSummary; exact: boolean } | null;

/**
 * Pick the data split a finished run trained on, for the exported model's
 * provenance.
 *
 * A split records only its most recent run, and it records it when the run is
 * submitted rather than when it finishes. So the instant a second run starts,
 * nothing points back at the first one any more, and a run that is stopped or
 * fails leaves the split pointing at a session that has no checkpoint to
 * export. Attribution is therefore best-effort: fall back through
 * progressively weaker evidence, and treat "no idea" as a gap in provenance
 * rather than a reason to refuse the export.
 */
export const resolveExportSplit = (splits: SplitSummary[], sessionId: string): ResolvedExportSplit => {
  const current = splits.find((sp) => sp.checkpoint?.session_id === sessionId);
  if (current) return { split: current, exact: true };
  // Runs started after the history fix carry their predecessors along, so an
  // overwritten pointer is still recoverable.
  const historic = splits.find((sp) => {
    const history = sp.checkpoint?.session_history;
    return Array.isArray(history) && history.includes(sessionId);
  });
  if (historic) return { split: historic, exact: false };
  // A label almost always has exactly one split, in which case there is only
  // one thing the run can have trained on regardless of what the pointer says.
  if (splits.length === 1) return { split: splits[0], exact: false };
  return null;
};

// Step 2 of the fine-tuning flow. The dataset's finetune view (step 1) picks
// the split, the architecture and the checkpoint to start from, then hands
// those over in the query string. Everything about HOW to train lives here:
// the parameter form for the chosen backend, the start_training call, the
// progress monitoring and the export to a bioimage.io draft.
//
// The handover travels in the URL rather than in router state so a reload
// keeps the configuration and the link can be shared.
const Finetune: React.FC<FinetuneProps> = ({ artifactId, artifactAlias, server, user, artifactManager }) => {
  const navigate = useNavigate();

  const [dataset, setDataset] = useState<DatasetWithRole | null>(null);
  // NOT `dataset.name`: the broker's get_dataset payload has no name field,
  // so that read fell back to the alias every time, for every dataset.
  const datasetName = useDatasetName(artifactManager, artifactAlias);
  const [guardError, setGuardError] = useState<string | null>(null);
  const [guardErrorCode, setGuardErrorCode] = useState<BrokerErrorCode | null>(null);

  // This page no longer owns a runs list. It kept one (state, a poll loop,
  // Stop, Refresh and Export handlers, and an export dialog) after the list
  // itself moved to the runs page, and nothing rendered any of it: the three
  // handlers were each declared and referenced nowhere, and `sessions` was
  // read only by a `sortedSessions` that was itself unused. The runs page owns
  // all of it now, in `TrainingRunsPanel`.

  // --- New run, configured from step 1's query string ---
  const [searchParams, setSearchParams] = useSearchParams();
  const pendingLabel = searchParams.get('label');
  const pendingSplit = searchParams.get('split');
  const pendingModelType = searchParams.get('model');
  const pendingResumeId = searchParams.get('resume');
  // An exported model to start from: the artifact holding it, the package
  // member with the weights, and whether that artifact is still an unpublished
  // draft. Set by the dataset's finetune view, see utils/finetuneCheckpoints.ts.
  const pendingInitArtifact = searchParams.get('initArtifact');
  const pendingInitFile = searchParams.get('initFile');
  const pendingInitStaged = searchParams.get('initStaged') === '1';
  const hasPendingRun = !!(pendingLabel && pendingSplit && pendingModelType);

  const {
    capabilities: trainingCapabilities,
    loading: capabilitiesLoading,
    error: capabilitiesError,
  } = useTrainingCapabilities(hasPendingRun ? server : null);
  // The trainer answering at all is a precondition for starting a run, so
  // unlike the model picker (which fails open on purpose) this page reads the
  // capabilities failure as "do not let them press the button". See the hook's
  // header for why that distinction exists.
  const trainerUnreachable = hasPendingRun && !capabilitiesLoading && !!capabilitiesError;

  // Whether the split named in the query string holds anything trainable.
  // `hasPendingRun` is a truthiness check on three query parameters and
  // nothing more, so without this the page renders a fully armed run card for
  // a label or split that does not exist and the first thing to notice is
  // `start_training`, minutes later. This calls `get_training_urls`, the same
  // call the start path makes, so the card cannot disagree with what pressing
  // the button would actually find.
  const [readiness, setReadiness] = useState<RunReadiness>({ state: 'idle' });

  useEffect(() => {
    if (!hasPendingRun || !server || !pendingLabel || !pendingSplit) {
      setReadiness({ state: 'idle' });
      return;
    }
    let active = true;
    setReadiness({ state: 'checking' });
    // The LABEL is checked here rather than inferred from the failure, because
    // the broker reports both kinds of absence with the same sentence: asking
    // for a missing label returns "No split named '<split>' for label
    // '<label>'", which names the split even when the split exists and the
    // label is what is missing. Passing that through told the user to fix the
    // wrong thing. `get_dataset_index` carries the label set, so the page can
    // establish this on its own instead of reading the broker's wording.
    const labelCheck = getDatasetIndex(server, artifactId)
      .then((index) => (index.labels ?? []).some((l) => l.name === pendingLabel))
      // An index that cannot be read is not evidence that the label is absent.
      // Fall through to the split message rather than accuse the label.
      .catch(() => true);

    Promise.all([labelCheck, getTrainingUrls(server, artifactId, pendingLabel, pendingSplit).then(
      (urls) => ({ ok: true as const, urls }),
      (err) => ({ ok: false as const, err }),
    )])
      .then(async ([labelExists, outcome]) => {
        if (!active) return;
        if (!outcome.ok) {
          console.error('[Finetune] get_training_urls failed', { label: pendingLabel, split: pendingSplit }, outcome.err);
        }
        // Annotations that exist but mark nothing are the largest single cause
        // of wasted runs: the run is accepted, the images are ingested, and it
        // dies with "No training pairs with foreground labels after
        // ingestion". The listing service reports URLs and nothing about their
        // contents, so the only way to know is to read them, and the URLs are
        // already minted by the time we get here.
        //
        // This stops at the first annotation that marks something, so a split
        // that is fine normally costs one request rather than one per image.
        let foreground: ForegroundProbe | null = null;
        if (outcome.ok) {
          const geojsonUrls = (outcome.urls.train ?? []).map((e) => e.geojson_url).filter(Boolean);
          if (geojsonUrls.length > 0) {
            foreground = await probeTrainForeground(geojsonUrls, fetchAnnotationJson);
          }
        }
        if (!active) return;
        // The decision itself is a pure function, so every branch is testable.
        // One of them, an existing split holding nothing annotated, had never
        // run in any test or browser while it lived inside this effect.
        setReadiness(readinessFor({
          labelExists,
          label: pendingLabel,
          split: pendingSplit,
          outcome,
          describeError: (err) => readableServiceError(err, 'The split may have been renamed or deleted.'),
          foreground,
        }));
      })
      .catch((err) => {
        // Both branch rejections are already captured above, so this only
        // catches something unexpected in the handler itself. It must still
        // leave the card refusing rather than silently armed.
        if (!active) return;
        console.error('[Finetune] readiness check failed unexpectedly', { label: pendingLabel, split: pendingSplit }, err);
        setReadiness({
          state: 'unusable',
          reason:
            'Could not check whether this run can start. ' +
            readableServiceError(err, 'The dataset service did not answer.') +
            ' Try again from the finetune view for this dataset.',
        });
      });
    return () => {
      active = false;
    };
  }, [hasPendingRun, server, artifactId, pendingLabel, pendingSplit]);

  // Which site the run goes to, for the start message. Resolved by the same
  // function the picker uses, so the message cannot name a site the call will
  // not reach. See `activeTrainingWorker`.
  const {
    workers: trainingWorkers,
    loading: workersLoading,
    error: workersError,
  } = useTrainingWorkers();
  const trainingOverride = getTrainingServiceOverride();
  const targetWorker = activeTrainingWorker(
    trainingWorkers,
    trainingOverride,
    getTrainingSitePreference(),
  );

  /**
   * Whether a run started now would reach a site that is allowed to take it.
   *
   * A review found the allow-list being SHOWN and not enforced: the picker
   * could say "No site is accepting training runs at the moment. A run started
   * now would be refused" while Start stayed enabled and the run went to a
   * replica anyway, because the resolution fell through to the load-balanced
   * unqualified name.
   *
   * The three cases are deliberately not one:
   *  - an override is set: the person typed an id under Advanced and is
   *    entitled to send a run wherever they said. Not blocked.
   *  - discovery FAILED: not knowing which sites accept runs is not the same
   *    as knowing that none do, so this keeps today's behaviour rather than
   *    refusing on an unreadable list. The picker already says it could not
   *    read the list. Same distinction the landing page makes between an
   *    unreadable section and an empty one.
   *  - discovery SUCCEEDED and found none, or has not answered yet: blocked,
   *    because there is nowhere for the run to go that the page would stand
   *    behind.
   */
  const haveTrainingTarget =
    !!trainingOverride || !!workersError || (!workersLoading && trainingWorkers.length > 0);

  // Which parameters start_training accepts depends on the backend the chosen
  // architecture belongs to: micro-sam takes n_objects_per_batch and
  // patch_size, Cellpose takes diam_mean, the rest are shared. The trainer
  // reports that mapping itself; utils/trainingModels.ts adapts it into form
  // fields and falls back to a static table on an older replica.
  const pendingBackend = pendingModelType
    ? backendOfModel(buildTrainingModelOptions(trainingCapabilities), pendingModelType)
    : undefined;
  // The address can name any model, also an old or a typed one. It is judged by
  // the service's own list, so nothing starts before that list is here.
  const trainerOffered =
    !!trainingCapabilities &&
    isModelOffered(buildTrainingModelOptions(trainingCapabilities), pendingModelType);
  const trainerRefused = !!trainingCapabilities && !trainerOffered;

  // `haveTrainingTarget` is derived just above, from the live worker list.
  // It is in this gate rather than only in the picker's wording because a
  // review found the two disagreeing: the picker said no site would take a run
  // while this button happily started one.
  const canStart =
    hasPendingRun && trainerOffered && !trainerUnreachable && readiness.state === 'ready' && haveTrainingTarget;
  // VALIDATION FRACTION IS NOT A FIELD ANY MORE, and it is dropped here rather
  // than only hidden, so it is not sent either. The trainer reads it only
  // inside `if not val:` and its own description is "Val split fraction when
  // val is omitted", so on a split that HAS validation images, which is the
  // case this page is built around, it did nothing at all. A click-through
  // found it sitting at 0.2 above an existing split, reading as a second,
  // contradicting answer to how the images are divided. What it does when a
  // split has no validation images is now said once, in
  // `VALIDATION_FALLBACK_INFO`, beside the counts it is about.
  const paramSpecs = trainingParamsFor(trainingCapabilities, pendingBackend).filter(
    (spec) => spec.name !== 'val_fraction',
  );

  // Held as strings so a field can be cleared, which is how "let the backend
  // decide" is expressed for a parameter with no default. Empty fields are
  // dropped from the call rather than sent as zero.
  const [params, setParams] = useState<Record<string, string>>(() => defaultTrainingParams(paramSpecs));
  // Non-blocking notes on values that are legal but expensive. A long run is
  // a legitimate thing to ask for, so these say what it costs and get out of
  // the way rather than refusing it.
  const advisories = trainingParamAdvisories(paramSpecs, params);
  const [starting, setStarting] = useState(false);
  // WHAT IS HAPPENING WHILE THE BUTTON SPINS. A click-through measured at least
  // eight seconds of spinner with no text, then an unannounced move to another
  // page, which reads as the page having decided something on its own. These
  // two carry the running commentary: see `handleStartTraining`.
  const [startPhase, setStartPhase] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);
  const [showEmptyTestWarning, setShowEmptyTestWarning] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);

  // The epoch field, fronted by three named lengths. The field itself stays,
  // under Advanced, so a count that is none of the three is still reachable and
  // still shown as what it is.
  const epochSpec = paramSpecs.find((spec) => spec.name === 'n_epochs') ?? null;
  const selectedLength = lengthForEpochs(epochSpec ? params[epochSpec.name] : null);
  const advancedSpecs = paramSpecs.filter((spec) => spec.name !== 'n_epochs');

  // Capabilities land after the first render, so the real field list (and its
  // defaults, which the backend owns) arrives late. Reseed when the set of
  // fields changes, keeping anything the user already typed into a field that
  // survived the change.
  const paramSpecKey = paramSpecs.map((s) => s.name).join(',');
  useEffect(() => {
    setParams((prev) => {
      const seeded = defaultTrainingParams(paramSpecs);
      Object.keys(seeded).forEach((name) => {
        if (prev[name] !== undefined) seeded[name] = prev[name];
      });
      return seeded;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paramSpecKey]);

  const handleStartTraining = async (skipEmptyTestWarning = false) => {
    if (!pendingLabel || !pendingSplit || !pendingModelType) return;
    // The button is disabled in these states, so reaching here means something
    // raced the readiness check. Refuse rather than start a run the page has
    // already established cannot work.
    if (!canStart) return;
    setStartError(null);
    const parsed = validateTrainingParams(paramSpecs, params);
    if (parsed.error) {
      setStartError(parsed.error);
      return;
    }
    setStarting(true);
    // SAY WHERE IT IS GOING, before the first round-trip. This is the message
    // the eight silent seconds used to be: resolving the images, signing a
    // checkpoint URL and the `start_training` call itself all happen in here,
    // and none of them is instant.
    setStartPhase(
      targetWorker ? `Starting on ${targetWorker.site.name}...` : 'Starting the run...',
    );
    try {
      const urls = await getTrainingUrls(server, artifactId, pendingLabel, pendingSplit);
      if (urls.train.length === 0) {
        setStartError(`Split "${pendingSplit}" has no training images yet.`);
        return;
      }
      if (!skipEmptyTestWarning && urls.test.length === 0) {
        setShowEmptyTestWarning(true);
        return;
      }
      setShowEmptyTestWarning(false);
      // A training row carries EITHER image_url (a materialised image) or
      // image_source (a remote OME-Zarr one), told apart by which key is
      // present. Reading image_url directly put `undefined` in this array for
      // a region row, which start_training either rejected deep in the backend
      // naming a missing source, or silently trained on the subset that
      // happened to be materialised. An entry with neither key is a broker
      // answer this build does not understand, so the run is refused rather
      // than started with a hole in it.
      // The image arguments are built by a tested pure function. They used to
      // be built inline, and a review showed that reverting them to
      // `e.image_url` left the entire suite green, because nothing exercised
      // the construction itself.
      const unusable = unresolvableCount(urls);
      if (unusable > 0) {
        setStartError(
          `${unusable} of the selected images could not be resolved to a source the trainer can read. `
          + 'Reload the dataset page and try again. If it keeps happening, the annotation service and '
          + 'this page disagree about how images are addressed.',
        );
        setStarting(false);
        return;
      }
      const images = buildStartTrainingImages(urls);
      const call: any = {
        ...images,
        model_type: pendingModelType,
        label: sessionTag(artifactAlias, pendingLabel),
        // Only what this backend accepts. Passing a foreign parameter is
        // rejected outright, so the filtering paramSpecs did is what keeps one
        // form usable for both backends.
        ...parsed.values,
        _rkwargs: true,
      };
      // Resuming is replica-local by construction, which is fine because every
      // call on this page goes through the same pin.
      if (pendingResumeId) call.resume_session_id = pendingResumeId;
      // Starting from an exported model instead: sign a download URL for the
      // weights here, with the user's own token, and hand the worker only the
      // URL. Mutually exclusive with resume_session_id, which step 1 enforces
      // by offering the two as separate sources.
      if (!pendingResumeId && pendingInitArtifact && pendingInitFile) {
        call.init_checkpoint = await resolveInitCheckpointUrl(artifactManager, {
          artifactId: pendingInitArtifact,
          name: pendingInitArtifact,
          modelType: pendingModelType,
          checkpointFile: pendingInitFile,
          staged: pendingInitStaged,
        });
      }

      const svc = await resolvePinnedTrainingService(server);
      const status = await svc.start_training(call);
      // WHAT THE TRAINER SAID BACK, in its own words rather than ours.
      // PREPARING means it has the run and is building its environment;
      // TRAINING means it is already going. Either way the run exists, which
      // is the thing the user is waiting to be told.
      setStartPhase(
        status?.status === 'TRAINING'
          ? 'Running.'
          : status?.status === 'PREPARING'
          ? 'Queued, preparing the run.'
          : 'Run accepted.',
      );
      // The split holds one pointer, so starting this run displaces whatever
      // ran before it. Carry the displaced session along, otherwise every
      // earlier run on this split loses the only link back to the data it was
      // trained on (see resolveExportSplit).
      const prior = urls.split?.checkpoint;
      const priorHistory: string[] = Array.isArray(prior?.session_history) ? prior!.session_history : [];
      const history =
        prior?.session_id && !priorHistory.includes(prior.session_id)
          ? [...priorHistory, prior.session_id]
          : priorHistory;
      await setSplitCheckpoint(server, artifactId, pendingLabel, pendingSplit, {
        session_id: status.session_id,
        model_type: pendingModelType,
        // Bounded so a split that is retrained many times cannot grow its
        // record without limit.
        ...(history.length > 0 ? { session_history: history.slice(-50) } : {}),
      });
      // Drop the handover parameters so a reload does not offer to start the
      // same run a second time, then GO TO THE PROGRESS PAGE. Configuring is
      // finished at this point and the run list is no longer on this page,
      // so staying here would leave the user looking at an empty
      // configuration form wondering whether anything started.
      setSearchParams({}, { replace: true });
      // The runs page starts its own poll loop when it mounts, so the run just
      // started is picked up there. This page used to refresh and restart a
      // loop of its own here, for a list it no longer shows.
      //
      // AND IT SAYS SO WHEN IT GETS THERE. The move used to be silent, which
      // left the reader on a different page with no statement that their run
      // had started, only a list they had to read. The session id travels in
      // router state rather than the URL: it is a one-time announcement, not
      // part of the address, so a reload must not repeat it.
      navigate(`/training/${artifactAlias}/runs`, {
        state: { startedSessionId: status?.session_id ?? null, startedOn: targetWorker?.site.name ?? null },
      });
    } catch (err) {
      setStartError((err as Error).message || 'Failed to start training.');
      setStartPhase(null);
    } finally {
      setStarting(false);
    }
  };

  const role: BrokerRole | undefined = dataset?.role;
  const canManage = role === 'owner' || role === 'manager';

  // HOW MANY IMAGES EACH LABEL HAS ANNOTATED, for the chooser below.
  // A label with none cannot be trained on: the run is accepted, ingests
  // nothing, and dies with "No training pairs with foreground labels after
  // ingestion". A click-through picked exactly such a label from a chooser that
  // showed the count and let it through, so this chooser now needs the count
  // too. Undefined means the read failed and the label stays selectable, since
  // "we could not count it" is not "it is empty".
  const [labelCounts, setLabelCounts] = useState<Record<string, number>>({});
  const labelNames = (dataset?.labels ?? []).map((l) => l.name).join(',');
  useEffect(() => {
    if (!artifactManager || !labelNames) return;
    let active = true;
    const names = labelNames.split(',');
    const limit = pLimit(4);
    Promise.all(
      names.map((name) =>
        limit(async () => {
          try {
            const stems = await getAnnotatedStems(artifactManager, artifactId, name);
            if (active) setLabelCounts((prev) => ({ ...prev, [name]: stems.size }));
          } catch {
            // Best effort, same as the dialog's. The label keeps no count and
            // stays selectable.
          }
        }),
      ),
    );
    return () => {
      active = false;
    };
  }, [artifactManager, artifactId, labelNames]);

  // --- Role guard (same shape as DatasetOverview's, condensed) ---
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
  }, [server, user, artifactId]);

  // --- Guard states ---
  if (!server) {
    return (
      <div className="flex items-center justify-center h-64">
        <Spinner />
      </div>
    );
  }

  if (guardError || (dataset && !canManage)) {
    const isAuthExpired = guardErrorCode === 'auth-expired';
    if (isAuthExpired) {
      return (
        <div className="max-w-lg mx-auto text-center py-16">
          <h2 className="text-lg font-semibold text-gray-900 mb-1">Your session has expired</h2>
          <p className="text-sm text-gray-500 mb-6">Please log in again to continue.</p>
          <div className="flex justify-center">
            <LoginButton />
          </div>
        </div>
      );
    }
    return (
      <div className="max-w-lg mx-auto text-center py-16">
        <h2 className="text-lg font-semibold text-gray-900 mb-1">You do not have access to training</h2>
        <p className="text-sm text-gray-500 mb-6">Only the dataset owner and its managers can train models here.</p>
        <button
          onClick={() => navigate(`/colab/${artifactAlias}`)}
          className="px-5 py-2.5 bg-white border border-gray-200 rounded-xl hover:bg-gray-50 text-gray-900 font-medium shadow-sm transition-all"
        >
          Back to dataset
        </button>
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
    <div className="max-w-4xl mx-auto">
      {/* The SAME trail as the runs page. One had a breadcrumb and this one a
          Back button, so two pages in one flow read as two products. */}
      <TrainingBreadcrumb
        alias={artifactAlias}
        datasetName={datasetName}
        here={TRAINING_PAGE}
        step="train"
      />
      <div className="mb-6">
        <div className="flex items-center gap-2">
          <h1 className="text-xl font-semibold text-gray-900">{TRAINING_PAGE}</h1>
          {/* THE ONE PLACE "fine-tune" IS SAID, as the method rather than as a
              third name for this page. See TRAINING_METHOD_INFO. */}
          <InfoButton label="training">{TRAINING_METHOD_INFO}</InfoButton>
        </div>
        <p className="text-sm text-gray-500">{datasetName || artifactAlias}</p>
      </div>

      {/* STEP ONE, ON THIS PAGE. Choosing the images and the starting model
          used to happen on the dataset page, behind a button, with no URL of
          its own: it could not be linked, reloaded or returned to. It is the
          first half of configuring a run, so it belongs on the page that
          configures runs. The view itself is unchanged and still lives in
          the dataset component, which owns the image list and the split
          state; what moved is where it is reached from. */}
      {!hasPendingRun && pendingLabel && (
        <DatasetOverview
          artifactId={artifactId}
          server={server}
          user={user}
          artifactManager={artifactManager}
          finetuneLabel={pendingLabel}
        />
      )}

      {!hasPendingRun && !pendingLabel && (
        <div className="bg-white rounded-2xl shadow-sm border border-gray-200 p-6 mb-6">
          <h2 className="text-base font-semibold text-gray-900 mb-1">Choose what to train on</h2>
          <p className="text-sm text-gray-500 mb-4">
            A run is trained on one annotation label. Pick the one you want to train a model for.
          </p>
          {(dataset.labels ?? []).length === 0 ? (
            <p className="text-sm text-gray-500">
              This dataset has no annotation labels yet, so there is nothing to train on. Add one
              on the dataset page and annotate some images first.
            </p>
          ) : (
            <div className="flex flex-wrap gap-2">
              {(dataset.labels ?? []).map((l) => {
                const count = labelCounts[l.name];
                const empty = count === 0;
                return (
                  <button
                    key={l.name}
                    type="button"
                    onClick={() => setSearchParams({ label: l.name })}
                    disabled={empty}
                    className={`px-3.5 py-2 rounded-lg border text-sm font-medium transition-colors ${
                      empty
                        ? 'border-gray-200 bg-gray-50 text-gray-400 cursor-not-allowed'
                        : 'border-gray-200 bg-white text-gray-700 hover:border-purple-300 hover:bg-purple-50'
                    }`}
                  >
                    {l.name}
                    {count !== undefined && (
                      <span className={`ml-1.5 font-normal ${empty ? 'text-amber-700' : 'text-gray-400'}`}>
                        {empty ? 'nothing annotated yet' : `${count} annotated`}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      {hasPendingRun && (
        <div className="bg-white rounded-2xl shadow-sm border border-gray-200 p-6 mb-6">
          <h2 className="text-base font-semibold text-gray-900 mb-1">New training run</h2>
          <p className="text-sm text-gray-500 mb-4">
            Split <span className="font-medium text-gray-700">{pendingSplit}</span> of label{' '}
            <span className="font-medium text-gray-700">{pendingLabel}</span>
            {/* Not for a refused model: its shown name can be that of one that is offered. */}
            {!trainerRefused && (
              <>
                , training{' '}
                <span className="font-medium text-gray-700">{modelTypeText(pendingModelType)}</span>
                {pendingResumeId ? (
                  <>
                    {' '}from the checkpoint of run{' '}
                    <span className="font-mono text-gray-700">{pendingResumeId.slice(0, 8)}</span>
                  </>
                ) : pendingInitArtifact ? (
                  <>
                    {' '}from the weights in{' '}
                    <span className="font-mono text-gray-700">{pendingInitArtifact.split('/').pop()}</span>
                  </>
                ) : (
                  ' from its base weights'
                )}
                {targetWorker ? (
                  <>
                    {' '}on <span className="font-medium text-gray-700">{targetWorker.site.name}</span>
                  </>
                ) : null}
              </>
            )}
            .
          </p>

          {trainerRefused && (
            <div className="mb-3 px-3.5 py-2.5 bg-amber-50 border border-amber-200 rounded-lg text-sm text-amber-800">
              This page cannot start runs with this model. Go back to the dataset and pick another base model.
            </div>
          )}

          {/* What the run would actually train on, resolved before the button
              is live rather than after it is pressed. */}
          {readiness.state === 'checking' && (
            <div className="mb-3 flex items-center gap-2 text-sm text-gray-500">
              <Spinner className="w-4 h-4 text-gray-400" />
              Checking what this split holds...
            </div>
          )}
          {readiness.state === 'ready' && (
            <p className="mb-3 text-sm text-gray-600">
              {readiness.train} training image{readiness.train === 1 ? '' : 's'}
              {readiness.test > 0
                ? `, ${readiness.test} validation image${readiness.test === 1 ? '' : 's'}.`
                : ', no validation images.'}
            </p>
          )}
          {readiness.state === 'unusable' && (
            <div className="mb-3 px-3.5 py-2.5 bg-amber-50 border border-amber-200 rounded-lg text-sm text-amber-800">
              {readiness.reason}
            </div>
          )}
          {/* HOW LONG, and nothing else, visible. The seven raw
              hyperparameters this replaced were all on screen at once with a
              help line under each: a form for someone who already trains
              models. Epochs is the one knob the reader has an opinion about,
              so it gets three named lengths, and the rest sit under Advanced
              at the defaults the trainer itself reports. */}
          {epochSpec && (
            <div className="mb-4">
              <div className="mb-1.5 flex items-center gap-1.5">
                <label className="block text-xs font-medium text-gray-500">Training length</label>
                <InfoButton label="training length">
                  One epoch is one pass over your training images, so this sets how long the run
                  takes and how much it can learn. Longer is not automatically better: past a point
                  the model starts fitting the images rather than the structures in them.
                  {TRAINING_LENGTHS.map((l) => (
                    <span key={l.id} className="mt-1.5 block">
                      <span className="font-medium text-gray-700">
                        {l.label}, {l.epochs} epochs.
                      </span>{' '}
                      {l.about}
                    </span>
                  ))}
                </InfoButton>
              </div>
              <div className="flex gap-2">
                {TRAINING_LENGTHS.map((option) => {
                  const active = selectedLength?.id === option.id;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      onClick={() =>
                        setParams((prev) => ({ ...prev, [epochSpec.name]: String(option.epochs) }))
                      }
                      className={`flex-1 px-3 py-2 rounded-lg text-xs font-medium border transition-[background-color,border-color,color,transform] duration-150 ease-out active:scale-[0.97] ${
                        active
                          ? 'bg-purple-50 border-purple-300 text-purple-700'
                          : 'bg-white border-gray-200 text-gray-600 hover:border-purple-200'
                      }`}
                    >
                      {option.label}
                      <span className="ml-1 font-normal text-gray-400">{option.epochs}</span>
                    </button>
                  );
                })}
              </div>
              {/* A COUNT THAT IS NONE OF THE THREE is shown as what it is,
                  rather than snapped to the nearest chip. The Advanced fold
                  still holds the field, so this state is reachable. */}
              {!selectedLength && (
                <p className="mt-1 text-[0.65rem] text-gray-400">
                  {params[epochSpec.name]
                    ? `Set to ${params[epochSpec.name]} epochs under Advanced.`
                    : 'The trainer will choose the number of epochs.'}
                </p>
              )}
            </div>
          )}

          {/* EVERYTHING ELSE, folded. Each field's help line, which used to sit
              permanently under it, is behind that field's own info button. */}
          {advancedSpecs.length > 0 && (
            <div className="mb-4">
              <button
                type="button"
                onClick={() => setAdvancedOpen((v) => !v)}
                aria-expanded={advancedOpen}
                className="flex items-center gap-1 text-xs font-medium text-gray-500 hover:text-gray-700 transition-colors duration-150"
              >
                <svg
                  className={`w-2.5 h-2.5 transition-transform duration-150 ease-out ${
                    advancedOpen ? 'rotate-90' : ''
                  }`}
                  viewBox="0 0 12 12"
                  fill="none"
                  aria-hidden="true"
                >
                  <path
                    d="M4 2.5 L8 6 L4 9.5"
                    stroke="currentColor"
                    strokeWidth="1.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
                Advanced
              </button>
              {advancedOpen && (
                <div className="mt-2 grid grid-cols-2 gap-3">
                  {advancedSpecs.map((spec) => (
                    <div key={spec.name} className="text-xs text-gray-500">
                      <div className="flex items-center gap-1.5">
                        <label htmlFor={`param-${spec.name}`}>{spec.label}</label>
                        {spec.help && (
                          <InfoButton label={spec.label.toLowerCase()}>{spec.help}</InfoButton>
                        )}
                      </div>
                      <input
                        id={`param-${spec.name}`}
                        type="number"
                        step={spec.step}
                        min={spec.min ?? undefined}
                        max={spec.max ?? undefined}
                        value={params[spec.name] ?? ''}
                        placeholder={spec.default == null ? 'auto' : undefined}
                        onChange={(e) => setParams((prev) => ({ ...prev, [spec.name]: e.target.value }))}
                        className="mt-0.5 w-full px-2 py-1 text-sm border border-gray-300 rounded-lg focus:outline-none focus:border-purple-300"
                      />
                    </div>
                  ))}
                  {/* The epoch count itself, so a value off the three chips is
                      reachable rather than only displayable. */}
                  {epochSpec && (
                    <div className="text-xs text-gray-500">
                      <label htmlFor={`param-${epochSpec.name}`}>{epochSpec.label}</label>
                      <input
                        id={`param-${epochSpec.name}`}
                        type="number"
                        step={epochSpec.step}
                        min={epochSpec.min ?? undefined}
                        max={epochSpec.max ?? undefined}
                        value={params[epochSpec.name] ?? ''}
                        onChange={(e) =>
                          setParams((prev) => ({ ...prev, [epochSpec.name]: e.target.value }))
                        }
                        className="mt-0.5 w-full px-2 py-1 text-sm border border-gray-300 rounded-lg focus:outline-none focus:border-purple-300"
                      />
                    </div>
                  )}
                  <div className="col-span-2">
                    <TrainingServicePicker />
                  </div>
                </div>
              )}
            </div>
          )}

          {advisories.length > 0 && (
            <ul className="mb-4 space-y-1">
              {advisories.map((a) => (
                <li key={a} className="text-xs text-amber-700">
                  {a}
                </li>
              ))}
            </ul>
          )}

          {trainerUnreachable && (
            <div className="mb-3 px-3.5 py-2.5 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">
              The training service did not answer, so a run cannot be started right now. Try again in
              a few minutes, or pick another site on the previous step. The full error is in the
              browser console.
            </div>
          )}

          {startError && (
            <div className="mb-3 px-3.5 py-2.5 bg-red-50 border border-red-200 rounded-lg text-sm text-red-700">
              {startError}
            </div>
          )}

          <div className="flex items-center gap-2">
            <button
              onClick={() => handleStartTraining()}
              disabled={starting || !canStart}
              title={
                trainerRefused
                  ? 'This page cannot start runs with this model.'
                  : trainerUnreachable
                  ? 'The training service did not answer.'
                  : !trainerOffered
                  ? 'Asking the training service which models it can train.'
                  : readiness.state === 'checking'
                    ? 'Checking what this split holds.'
                    : readiness.state === 'unusable'
                      ? readiness.reason
                      : // A disabled button with no reason is the thing a
                        // click-through complains about, so the new gate
                        // explains itself in both of its states.
                        !haveTrainingTarget
                        ? workersLoading
                          ? 'Looking for a site that accepts training runs.'
                          : 'No site is accepting training runs at the moment.'
                        : undefined
              }
              className="px-4 py-2 bg-gradient-to-r from-emerald-600 to-teal-600 text-white rounded-lg hover:from-emerald-700 hover:to-teal-700 text-sm font-medium shadow-sm transition-all disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-2"
            >
              {starting && <Spinner className="w-4 h-4 text-white" />}
              Start training
            </button>
            {/* WHAT IS HAPPENING, beside the spinner rather than nowhere. */}
            {startPhase && (
              <span className="text-sm text-gray-600" role="status">
                {startPhase}
              </span>
            )}
            <button
              onClick={() => setSearchParams({}, { replace: true })}
              disabled={starting}
              className="px-3.5 py-2 text-sm font-medium text-gray-500 hover:text-gray-700 transition-colors disabled:opacity-50"
            >
              Discard
            </button>
          </div>
        </div>
      )}

      {/* THE RUN LIST LIVES ON THE PROGRESS PAGE, not here. This page
          configures a run; watching one, and looking at what earlier ones
          did, is a different question asked at a different time, and a
          review found this page answering both and reading as the progress
          page because of it. */}
      <div className="bg-white rounded-2xl shadow-sm border border-gray-200 p-5 flex flex-wrap items-center justify-between gap-3">
        {/* NOT "with their progress and loss". Only some trainers report a
            loss curve, so promising one here is the same overclaim the runs
            page's own subtitle used to make. See `TrainingRunsPage`. */}
        <p className="text-sm text-gray-600">
          Runs already started on this dataset, and how far each one has got, are on the training
          runs page.
        </p>
        <Link
          to={`/training/${artifactAlias}/runs`}
          className="px-4 py-2 rounded-xl bg-purple-600 text-white text-sm font-medium shadow-sm hover:bg-purple-700 transition-colors active:scale-[0.98] shrink-0"
        >
          {RUNS_PAGE}
        </Link>
      </div>

      {showEmptyTestWarning && (
        <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50 animate-fadeIn p-4">
          <div className="bg-white rounded-2xl shadow-lg max-w-sm w-full border border-gray-100">
            <div className="p-6">
              <h3 className="text-base font-semibold text-gray-900 mb-1">No validation images</h3>
              <p className="text-sm text-gray-500">
                Training will fall back to an internal validation slice instead of your held-out images.
                Start anyway?
              </p>
            </div>
            <div className="px-6 py-4 border-t border-gray-100 flex justify-end gap-2">
              <button
                onClick={() => setShowEmptyTestWarning(false)}
                className="px-3.5 py-2 text-sm font-medium text-gray-500 hover:text-gray-700 transition-colors"
              >
                Cancel
              </button>
              <button
                onClick={() => handleStartTraining(true)}
                className="px-3.5 py-2 bg-gradient-to-r from-emerald-600 to-teal-600 text-white rounded-lg hover:from-emerald-700 hover:to-teal-700 text-sm font-medium shadow-sm transition-all"
              >
                Start anyway
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

export default Finetune;
