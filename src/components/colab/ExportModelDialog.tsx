import React, { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { askUntilAnswered } from '../../utils/liveServer';
import { useHyphaStore } from '../../store/hyphaStore';
import { resolvePinnedTrainingService } from '../../utils/trainingServicePin';
import { exportFailureMessage, packageIsGone } from './exportFailureMessage';
import { descriptionFileOf, PackageAuthor, withAuthors } from './packageAuthors';
import { buildReviewerPermissions } from '../../utils/roles';
import { FINETUNE_RESUME_CONFIG_KEY } from '../../utils/finetuneCheckpoints';
import { Spinner } from '../training/Finetune';

export interface ExportModelDialogProps {
  open: boolean;
  onClose: () => void;
  server: any;
  artifactManager: any;
  user: any;
  datasetArtifactId: string;
  annotationLabel: string;
  session: { session_id: string; model_type?: string };
  /** Omitted when the run could not be attributed to a split, see
   * Finetune.tsx's resolveExportSplit. The export runs either way. */
  splitName?: string;
  onExported: (exportedModelId: string) => void;
}

interface AuthorRow {
  name: string;
  affiliation: string;
}

type Phase = 'form' | 'building' | 'built' | 'creating' | 'pushing' | 'done' | 'error';

type ExportStatus = {
  status: 'PENDING' | 'BUILDING' | 'READY' | 'FAILED';
  progress?: number;
  message?: string;
  download_url?: string;
  size_bytes?: number;
  files?: { name: string; size: number }[];
  /**
   * The package member holding resumable weights, so a later run can start
   * from this model. Added in model-finetune 0.15.0 and absent before it, in
   * which case the draft is created without resume metadata and simply is not
   * offered as a starting checkpoint.
   */
  resume_checkpoint_file?: string;
  error?: string;
};

/**
 * micro-sam packages carry an AIS decoder and a prompt head, Cellpose packages
 * are a plain pytorch state dict. Tagging every export as micro-sam was correct
 * while that was the only backend and is not any more.
 */
const tagsForModel = (modelType?: string): string[] =>
  modelType && modelType.startsWith('cp')
    ? ['cellpose', 'instance-segmentation']
    : ['micro-sam', 'prompt-free', 'instance-segmentation'];

const findEmoji = (config: any, type: string, name: string): string => {
  const category = type === 'model' ? 'animal' : type === 'application' ? 'object' : type === 'dataset' ? 'fruit' : null;
  if (!category || !config?.id_parts?.[category]) return '🦒';
  const names = config.id_parts[category];
  const emojis = config.id_parts[`${category}_emoji`];
  const index = names.indexOf(name);
  return index >= 0 ? emojis[index] : '🦒';
};

const extractNounFromId = (id: string): string => {
  const parts = id.split('-');
  return parts[parts.length - 1];
};

const VIT_SIZE_LABELS: Record<string, string> = { t: 'ViT-T', b: 'ViT-B', l: 'ViT-L', h: 'ViT-H' };

const CELLPOSE_NAMES: Record<string, string> = {
  cpsam: 'Cellpose-SAM',
  cpdino: 'Cellpose-DINO',
  'cpdino-vitb': 'Cellpose-DINO (ViT-B)',
};

/**
 * Human-readable default title for a model fine-tuned from `modelType`, so a
 * draft never lands in the zoo carrying an underscored `model_type`-style name.
 * Both backends are covered, keyed on the same `cp` prefix `tagsForModel` uses
 * so the title and the tags can never disagree about which one a run came from.
 * An unrecognised type degrades to the bare architecture family rather than
 * echoing the raw id back at the user.
 */
/**
 * The account's display name, or nothing. Never the e-mail address: this field
 * is published with the model, and an address filled in for the user is one
 * they did not choose to make public.
 */
export const authorNameFrom = (user: { name?: unknown } | null | undefined): string => {
  const name = typeof user?.name === 'string' ? user.name.trim() : '';
  return name.includes('@') ? '' : name;
};

const isMicroSam = (modelType?: string): boolean => (modelType || '').trim().toLowerCase().startsWith('vit_');

const defaultModelName = (modelType?: string): string => {
  const mt = (modelType || '').trim().toLowerCase();
  if (!mt) return 'Fine-tuned model';
  if (mt.startsWith('cp')) return `Fine-tuned ${CELLPOSE_NAMES[mt] || 'Cellpose'}`;
  const size = VIT_SIZE_LABELS[mt.match(/^vit_([tblh])/)?.[1] ?? ''];
  const modality = mt.includes('_em_organelles') ? 'EM Organelles' : mt.includes('_lm') ? 'LM Generalist' : '';
  return ['Fine-tuned SAM', modality, size && `(${size})`].filter(Boolean).join(' ');
};

const ExportModelDialog: React.FC<ExportModelDialogProps> = ({
  open,
  onClose,
  server,
  artifactManager,
  user,
  datasetArtifactId,
  annotationLabel,
  session,
  splitName,
  onExported,
}) => {
  const [name, setName] = useState(() => defaultModelName(session.model_type));
  const [description, setDescription] = useState('');
  const [license, setLicense] = useState('CC-BY-4.0');
  const [authors, setAuthors] = useState<AuthorRow[]>([{ name: authorNameFrom(user), affiliation: '' }]);
  // A published model is public and credits someone, so Publish needs a name.
  // Downloading a package for oneself does not.
  const hasAuthor = authors.some((a) => a.name.trim().length > 0);
  // The package on hand was built without a name in it, so the dialog asks for
  // one after the build. It stays true while the name is typed.
  const [builtWithoutAuthor, setBuiltWithoutAuthor] = useState(false);

  const [phase, setPhase] = useState<Phase>('form');
  const [statusMessage, setStatusMessage] = useState('');
  const [exportStatus, setExportStatus] = useState<ExportStatus | null>(null);
  const [errorMessage, setErrorMessage] = useState('');
  /** The service's own text, shown under a toggle rather than as the headline. */
  const [errorDetails, setErrorDetails] = useState<string | undefined>(undefined);
  const [errorIsFinal, setErrorIsFinal] = useState(false);
  const [artifactId, setArtifactId] = useState<string | null>(null);

  const abortRef = useRef<{ aborted: boolean }>({ aborted: false });
  // A build outlives a connection, so what it uses is read when it is used.
  const live = useRef({ server, artifactManager });
  live.current = { server, artifactManager };
  /** The service that has the export: only that one knows its id. */
  const exportService = (id: string | undefined) => (from: any) =>
    id && typeof from?.getService === 'function' ? from.getService(id) : resolvePinnedTrainingService(from);
  // A package that is built and not yet published: Download stops here, and
  // Publish from this state goes on without building it again.
  const builtRef = useRef<{ serviceId?: string; exportId: string; finalStatus: ExportStatus; authors: PackageAuthor[]; draftId?: string } | null>(null);
  // Set before the first await, so a second press before the re-render
  // cannot create a second draft.
  const publishingRef = useRef(false);

  useEffect(() => {
    return () => {
      abortRef.current.aborted = true;
    };
  }, []);

  if (!open) return null;

  const handleClose = () => {
    if (phase !== 'form' && phase !== 'built' && phase !== 'done' && phase !== 'error') return;
    abortRef.current.aborted = true;
    onClose();
  };

  /**
   * Build the package, then either stop with its download link (`publish`
   * false) or go on to publish it. Both are the same build, so a package
   * downloaded first can still be published from the built state.
   */
  const runExport = async (publish: boolean) => {
    abortRef.current = { aborted: false };
    const localAbort = abortRef.current;
    setErrorMessage('');
    setErrorDetails(undefined);
    // The draft belongs to THIS attempt. Left over from a previous one, it
    // made the next export announce a draft from its build phase onward,
    // about an artifact the new attempt had not created.
    setArtifactId(null);
    builtRef.current = null;

    try {
      setPhase('building');
      setStatusMessage('Requesting export...');
      const credited = authors.filter((a) => a.name.trim().length > 0);
      const svc = await resolvePinnedTrainingService(live.current.server);
      const { export_id } = await svc.export_model({
        session_id: session.session_id,
        name,
        description,
        authors: credited,
        license,
        provenance: {
          dataset_artifact_id: datasetArtifactId,
          label: annotationLabel,
          ...(splitName ? { split_name: splitName } : {}),
          session_lineage: [session.session_id],
        },
        _rkwargs: true,
      });

      // NO ESTIMATE. This said "usually about 20 seconds" and was measured at
      // fifteen times that: a cpsam export spent about five minutes building
      // and was still staging ten minutes later. A number that wrong is worse
      // than none, because a user reads it and concludes the page has hung,
      // which is what the first measured run looked like from the outside.
      //
      // It is also set ONCE, before the poll loop, so it could not have
      // followed the work even if the number were right. The service reports
      // its own sub-phases in `status.message`, and that is what the panel
      // shows underneath now.
      setStatusMessage('Building the package. This can take several minutes for a large model.');
      let finalStatus: ExportStatus | null = null;
      while (!localAbort.aborted) {
        const status = await askUntilAnswered<ExportStatus>(
          async (from) => (await exportService(svc.id)(from)).get_export_status({ export_id, _rkwargs: true }),
          {
            server: () => live.current.server,
            isDown: () => useHyphaStore.getState().connectionStatus === 'reconnecting',
            aborted: () => localAbort.aborted,
          },
        );
        if (localAbort.aborted) return;
        setExportStatus(status);
        if (status.status === 'READY') {
          finalStatus = status;
          break;
        }
        if (status.status === 'FAILED') {
          throw new Error(status.error || status.message || 'Export failed while building the package.');
        }
        await new Promise((resolve) => setTimeout(resolve, 2000));
      }
      if (localAbort.aborted || !finalStatus) return;

      // The build's last sub-phase goes with the build: polling stops at
      // READY, so leaving the MESSAGE in place shows "staging package"
      // frozen under the two phases that follow, which is the same
      // stale-sub-phase defect this dialog was just fixed for, one phase
      // along.
      //
      // The message only, NOT the whole status. Clearing the status dropped
      // the done panel's Download link with it, because that link reads
      // `exportStatus.download_url`, and the live run caught an export that
      // finished with nothing to download.
      setExportStatus({ ...finalStatus, message: undefined });
      builtRef.current = { serviceId: svc.id, exportId: export_id, finalStatus, authors: credited };
      setBuiltWithoutAuthor(credited.length === 0);
      if (!publish) {
        setPhase('built');
        return;
      }
      await publishBuilt(localAbort);
    } catch (err) {
      if (localAbort.aborted) return;
      showFailure(err);
    }
  };

  const showFailure = (err: unknown) => {
    // NOT the raw text. A failed export used to print six frames of Ray
    // internals, a process id and a container address, with the one line
    // that means anything at the bottom.
    // Once it is built, what fails is the publishing.
    const failure = exportFailureMessage(err, builtRef.current ? 'publish' : 'build');
    // Nothing is left to publish, so only a new build helps.
    if (packageIsGone(err)) builtRef.current = null;
    setErrorMessage(failure.sentence);
    setErrorDetails(failure.details);
    setErrorIsFinal(!!failure.final);
    setPhase('error');
  };

  /** Publish from the built state, without building the package again. */
  const publishFromBuilt = async () => {
    abortRef.current = { aborted: false };
    const localAbort = abortRef.current;
    setErrorMessage('');
    setErrorDetails(undefined);
    try {
      await publishBuilt(localAbort);
    } catch (err) {
      if (localAbort.aborted) return;
      showFailure(err);
    }
  };

  /** Create the draft and push the built package's files into it. */
  const publishBuilt = async (localAbort: { aborted: boolean }) => {
    const built = builtRef.current;
    if (!built || publishingRef.current) return;
    publishingRef.current = true;
    try {
      await publishBuiltOnce(built, localAbort);
    } finally {
      publishingRef.current = false;
    }
  };

  /** Write the authors into the description file that already lies in the draft. */
  const creditInDraft = async (draftId: string, file: string, credited: PackageAuthor[]) => {
    const url = await live.current.artifactManager.get_file({ artifact_id: draftId, file_path: file, stage: true, _rkwargs: true });
    const read = await fetch(url, { cache: 'no-store' });
    if (!read.ok) throw new Error(`Could not read ${file} of the draft (HTTP ${read.status}).`);
    const text = withAuthors(await read.text(), credited);
    const putUrl = await live.current.artifactManager.put_file({ artifact_id: draftId, file_path: file, _rkwargs: true });
    // Without a content type, which the signature of the address does not cover.
    const written = await fetch(putUrl, { method: 'PUT', body: text, headers: { 'Content-Type': '' } });
    if (!written.ok) throw new Error(`Could not write ${file} of the draft (HTTP ${written.status}).`);
  };

  const publishBuiltOnce = async (
    built: { serviceId?: string; exportId: string; finalStatus: ExportStatus; authors: PackageAuthor[]; draftId?: string },
    localAbort: { aborted: boolean },
  ) => {
    const { serviceId, exportId: export_id, finalStatus } = built;
    const credited = authors.filter((a) => a.name.trim().length > 0);
    setPhase('creating');
    setStatusMessage('Creating the model artifact...');
    const collection = await live.current.artifactManager.read({ artifact_id: 'bioimage-io/bioimage.io', _rkwargs: true });
    const reviewerPermissions = buildReviewerPermissions(collection?.config, undefined);

    const manifest = {
      type: 'model',
      name,
      description,
      authors: credited,
      license,
      tags: tagsForModel(session.model_type),
      uploader: { email: user?.email },
    };

    // Record where the resumable weights sit inside the package, so this
    // model can later be picked as a starting checkpoint for another run.
    // The filename comes from the backend rather than a convention here, and
    // the architecture comes with it because start_training rejects a resume
    // whose model_type does not match the checkpoint. See
    // utils/finetuneCheckpoints.ts, which is the only reader of this key.
    const config: Record<string, any> = {
      publish_to: 'sandbox_zenodo',
      permissions: reviewerPermissions,
    };
    if (finalStatus.resume_checkpoint_file && session.model_type) {
      config[FINETUNE_RESUME_CONFIG_KEY] = {
        checkpoint_file: finalStatus.resume_checkpoint_file,
        model_type: session.model_type,
        session_id: session.session_id,
      };
    }

    // A draft that a failed attempt left is filled again, not joined by another.
    const artifact = built.draftId ? { id: built.draftId } : await live.current.artifactManager.create({
      parent_id: 'bioimage-io/bioimage.io',
      alias: '{animal_adjective}-{animal}',
      type: 'model',
      manifest,
      config,
      stage: true,
      _rkwargs: true,
      overwrite: true,
    });

    built.draftId = artifact.id;
    const shortId = artifact.id.split('/').pop() || '';
    const noun = extractNounFromId(shortId);
    const emoji = findEmoji(collection.config, 'model', noun);
    const updatedManifest = { ...manifest, id: shortId, id_emoji: emoji, status: 'draft' };
    await live.current.artifactManager.edit({ artifact_id: artifact.id, manifest: updatedManifest, stage: true, _rkwargs: true });
    setArtifactId(artifact.id);

    if (localAbort.aborted) return;
    setPhase('pushing');
    // The SIZE, because it is the only thing that predicts this wait and it
    // is known by now. Measured on a cpsam export: 1.07 GB of package, of
    // which model_weights.pth is 1.22 GB uncompressed. The bytes do not
    // pass through the browser (the service PUTs them to the presigned URLs
    // minted just above), but the user is still waiting on them.
    setStatusMessage(
      finalStatus.size_bytes
        ? `Uploading model files (${(finalStatus.size_bytes / 1e9).toFixed(2)} GB)...`
        : 'Uploading model files...',
    );
    const filesMap: Record<string, string> = {};
    for (const f of finalStatus.files || []) {
      const putUrl = await live.current.artifactManager.put_file({ artifact_id: artifact.id, file_path: f.name, _rkwargs: true });
      filesMap[f.name] = putUrl;
    }
    const svc = await exportService(serviceId)(live.current.server);
    // Names given after the build go into the description, which is pushed on
    // its own first: a problem with it then shows before a gigabyte is moved.
    const described = descriptionFileOf(finalStatus.files);
    const creditedLater = JSON.stringify(credited) !== JSON.stringify(built.authors);
    if (described && creditedLater) {
      await svc.push_export({ export_id, files: { [described]: filesMap[described] }, _rkwargs: true });
      delete filesMap[described];
      await creditInDraft(artifact.id, described, credited);
    }
    await svc.push_export({ export_id, files: filesMap, _rkwargs: true });
    // The file to download was packed before the names were known.
    if (creditedLater) setExportStatus((status) => status && { ...status, download_url: undefined });

    if (localAbort.aborted) return;
    onExported(artifact.id);
    setPhase('done');
  };

  const authorFields = (
    <div className="space-y-2">
      <div className="flex items-center justify-between">
        <label className="block text-sm font-medium text-gray-700">Authors</label>
        <button
          type="button"
          onClick={() => setAuthors((prev) => [...prev, { name: '', affiliation: '' }])}
          className="px-2.5 py-1 text-xs font-medium text-purple-700 bg-purple-50 border border-purple-200 rounded-md hover:bg-purple-100 transition-colors active:scale-[0.97]"
        >
          Add author
        </button>
      </div>
      {authors.map((author, index) => (
        <div key={`author-${index}`} className="grid grid-cols-1 md:grid-cols-12 gap-2">
          <input
            type="text"
            value={author.name}
            onChange={(e) => {
              const value = e.target.value;
              setAuthors((prev) => prev.map((a, i) => (i === index ? { ...a, name: value } : a)));
            }}
            placeholder="Author name"
            className="md:col-span-5 px-3 py-1.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-purple-500"
          />
          <input
            type="text"
            value={author.affiliation}
            onChange={(e) => {
              const value = e.target.value;
              setAuthors((prev) => prev.map((a, i) => (i === index ? { ...a, affiliation: value } : a)));
            }}
            placeholder="Affiliation (optional)"
            className="md:col-span-5 px-3 py-1.5 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-purple-500"
          />
          <button
            type="button"
            onClick={() =>
              setAuthors((prev) => (prev.length === 1 ? [{ name: '', affiliation: '' }] : prev.filter((_, i) => i !== index)))
            }
            className="md:col-span-2 px-2 py-1.5 text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg hover:bg-red-100 transition-colors"
            aria-label={`Remove author ${index + 1}`}
          >
            Remove
          </button>
        </div>
      ))}
    </div>
  );

  return (
    <div className="fixed inset-0 bg-black/60 backdrop-blur-sm flex items-center justify-center z-50" onClick={handleClose}>
      {/* A dialog ROLE, like the import dialog next door. Without it this was
          a plain overlay: a screen reader announced nothing, and nothing could
          address it as a dialog. Found by writing the end-to-end export check,
          which could locate the button that opens it and then not the thing it
          opened. */}
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="export-model-dialog-title"
        className="bg-white rounded-2xl shadow-lg max-w-lg w-full mx-4 max-h-[85vh] flex flex-col animate-scaleIn"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="p-5 border-b border-gray-200 flex items-center justify-between">
          <h2 id="export-model-dialog-title" className="text-base font-semibold text-gray-900">
            Export as model
          </h2>
          {(phase === 'form' || phase === 'built' || phase === 'done' || phase === 'error') && (
            <button onClick={handleClose} className="text-gray-400 hover:text-gray-600 transition-colors">
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          )}
        </div>

        <div className="p-5 overflow-y-auto space-y-4">
          {phase === 'form' && (
            <>
              {/* True of micro-SAM packages only: a Cellpose package has neither
                  the AIS maps nor the watershed step. */}
              {isMicroSam(session.model_type) && (
              <div className="p-3 bg-purple-50 border border-purple-200 rounded-lg text-xs text-purple-800 space-y-1" data-testid="ais-note">
                <p>
                  The exported model outputs the three AIS (automatic instance segmentation) maps and runs
                  prompt-free in the Model Zoo.
                </p>
                <p>Instance labels come from micro-sam's watershed postprocessing on those maps.</p>
              </div>
              )}

              <div>
                {/* BOUND to its control. Both labels here were plain text
                    beside an input, so a screen reader announced neither
                    field. Found when a render test could not reach the name
                    field by its label, which is how this dialog's missing
                    `role` was found too. */}
                <label
                  htmlFor="export-model-name"
                  className="block text-sm font-medium text-gray-700 mb-1.5"
                >
                  Model name
                </label>
                <input
                  id="export-model-name"
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. My Cell Segmentation Model"
                  className="w-full px-3.5 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-purple-500"
                />
              </div>

              <div>
                <label
                  htmlFor="export-model-description"
                  className="block text-sm font-medium text-gray-700 mb-1.5"
                >
                  Description (optional)
                </label>
                <textarea
                  id="export-model-description"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  rows={3}
                  className="w-full px-3.5 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-purple-500"
                />
              </div>

              {authorFields}

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">License</label>
                <input
                  type="text"
                  value={license}
                  onChange={(e) => setLicense(e.target.value)}
                  className="w-full px-3.5 py-2 border border-gray-300 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-purple-500"
                />
              </div>
            </>
          )}

          {(phase === 'building' || phase === 'creating' || phase === 'pushing') && (
            <div className="flex flex-col items-center justify-center py-10 text-center">
              <Spinner className="w-8 h-8 text-purple-600 mb-4" />
              <p className="text-sm text-gray-700 font-medium">{statusMessage}</p>
              {phase === 'building' && exportStatus?.progress != null && (
                <div className="w-full max-w-xs mt-4 bg-gray-100 rounded-full h-1.5 overflow-hidden">
                  <div
                    className="h-1.5 bg-purple-600 transition-[width] duration-200 ease-out"
                    style={{ width: `${Math.min(100, Math.round(exportStatus.progress * 100))}%` }}
                  />
                </div>
              )}
              {/* In EVERY in-progress phase, not only while building. The
                  service names its own sub-phases here ("staging package"),
                  and hiding them after the build is what left the panel
                  saying one frozen sentence for ten minutes. */}
              {exportStatus?.message && (
                <p className="text-xs text-gray-400 mt-2">{exportStatus.message}</p>
              )}
              {/* Said BEFORE the loss rather than after it, because after it
                  there is nothing left to say it with.

                  THE REASON IS THIS PAGE, not the sign-in. The export id
                  lives only in this component: nothing writes it to storage
                  or to the url, so a reload unmounts the dialog and the id is
                  gone. The service carries on building, the page cannot ask
                  about it again, and the user is shown nothing at all rather
                  than a refusal.

                  An earlier version of this comment and of the sentence below
                  blamed the identity, on the reasoning that a reload arrives
                  as a different caller. MEASURED, and it is not so: only a
                  signed-in owner can reach this dialog, that token is in
                  localStorage and survives the reload, and a second
                  connection carrying it polled an export the first connection
                  had started. The export is bound to the USER, not to the
                  socket. So keeping the id across a reload WOULD be enough to
                  re-attach, which makes recovery a piece of work rather than
                  an identity problem, and it is proposed on the issue rather
                  than built here. */}
              <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-md px-3 py-2 mt-4 max-w-sm">
                Keep this tab open. This page does not keep track of an export across a reload, so
                reloading or closing it loses this one and you would have to start it again.
                {/* NOT "the export carries on". A review caught that as a
                    promise of something that never arrives: the service does
                    finish building the package, but it is this PAGE that
                    turns it into an artifact and uploads the files, so once
                    the page is gone nothing collects the result. A reader
                    told the export continues waits for a model that will
                    not appear.

                    KEYED OFF THE ARTIFACT, not the phase. `creating` begins
                    before `artifactManager.create` returns, so a phase test
                    announces a draft that does not exist yet. */}
                {artifactId && (
                  <>
                    {' '}
                    A draft model has already been created and may be incomplete. Check My
                    Artifacts, and delete it before exporting again.
                  </>
                )}
              </p>
            </div>
          )}

          {phase === 'error' && (
            <div className="space-y-3">
              <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-sm text-red-600">{errorMessage}</div>
              {errorDetails && (
                <details className="text-xs text-gray-500">
                  <summary className="cursor-pointer hover:text-gray-700">
                    What the training service reported
                  </summary>
                  <pre
                    className="mt-2 p-2 bg-gray-50 border border-gray-200 rounded-lg overflow-x-auto whitespace-pre-wrap max-h-48 text-[11px] text-gray-600"
                    data-testid="export-error-details"
                  >
                    {errorDetails}
                  </pre>
                </details>
              )}
              {/* A package that is built is not built again for a failed upload. */}
              <div className="flex gap-2">
                {builtRef.current && (
                  <button
                    type="button"
                    onClick={() => setPhase('built')}
                    className="px-4 py-2 bg-purple-600 text-white rounded-lg text-sm font-medium hover:bg-purple-700 transition-colors active:scale-[0.97]"
                  >
                    Back to the package
                  </button>
                )}
                <button
                  type="button"
                  onClick={errorIsFinal ? handleClose : () => setPhase('form')}
                  className="px-4 py-2 bg-white border border-gray-200 rounded-lg text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors active:scale-[0.97]"
                >
                  {errorIsFinal ? 'Close' : exportStatus?.status === 'READY' ? 'Build it again' : 'Try again'}
                </button>
              </div>
            </div>
          )}

          {phase === 'built' && (
            <div className="space-y-3" data-testid="export-built">
              <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-sm text-emerald-700">
                Package built. It is not published.
              </div>
              {exportStatus?.download_url ? (
                <>
                  <a
                    href={exportStatus.download_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid="export-download-link"
                    className="block px-4 py-2 bg-purple-600 text-white rounded-lg text-sm font-medium text-center hover:bg-purple-700 transition-colors active:scale-[0.97]"
                  >
                    Download package
                  </a>
                  {/* ONE hour, not six. The service keeps the package for six
                      hours, but mints its download link with the storage
                      default of 3600 s, once, when the build is READY. */}
                  <p className="text-xs text-gray-400 text-center">(download link expires in 1 hour)</p>
                </>
              ) : (
                <p className="text-sm text-gray-600" data-testid="export-no-download">
                  This training service gives no download link. Publish to get the package.
                </p>
              )}
              {builtWithoutAuthor && <div className="pt-2">{authorFields}</div>}
            </div>
          )}

          {phase === 'done' && artifactId && (
            <div className="space-y-4">
              <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-sm text-emerald-700">
                Model exported and staged for review.
              </div>
              <div className="flex flex-col gap-2">
                <Link
                  to={`/edit/${encodeURIComponent(artifactId)}/stage`}
                  className="px-4 py-2 bg-purple-600 text-white rounded-lg text-sm font-medium text-center hover:bg-purple-700 transition-colors active:scale-[0.97]"
                >
                  Open artifact page
                </Link>
                <Link
                  to="/my-artifacts"
                  className="px-4 py-2 bg-white border border-gray-200 rounded-lg text-sm font-medium text-gray-700 text-center hover:bg-gray-50 transition-colors active:scale-[0.97]"
                >
                  View in My Artifacts
                </Link>
                {exportStatus?.download_url && (
                  <a
                    href={exportStatus.download_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-4 py-2 bg-white border border-gray-200 rounded-lg text-sm font-medium text-gray-700 text-center hover:bg-gray-50 transition-colors active:scale-[0.97]"
                  >
                    Download package
                  </a>
                )}
                {exportStatus?.download_url && (
                  <p className="text-xs text-gray-400 text-center">(download link expires in 1 hour)</p>
                )}
              </div>
            </div>
          )}
        </div>

        <div className="p-5 border-t border-gray-200 flex flex-wrap items-center justify-end gap-2">
          {(phase === 'form' || phase === 'built') && !hasAuthor && (
            <p className="basis-full text-xs text-gray-500" data-testid="author-needed">
              {phase === 'form'
                ? 'You can download without an author. To publish, name one now or after the build.'
                : 'Name an author to publish. The package is not built again.'}
            </p>
          )}
          {phase === 'form' && (
            <>
              <button
                type="button"
                onClick={handleClose}
                className="px-4 py-2 text-sm font-medium text-gray-600 hover:text-gray-800 transition-colors"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void runExport(false)}
                disabled={name.trim().length === 0}
                className="px-4 py-2 bg-white border border-gray-200 rounded-lg text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed transition-colors active:scale-[0.97]"
              >
                Download package
              </button>
              <button
                type="button"
                onClick={() => void runExport(true)}
                disabled={name.trim().length === 0 || !hasAuthor}
                className="px-4 py-2 bg-purple-600 text-white rounded-lg text-sm font-medium hover:bg-purple-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors active:scale-[0.97]"
              >
                Publish
              </button>
            </>
          )}
          {phase === 'built' && (
            <>
              <button
                type="button"
                onClick={handleClose}
                className="px-4 py-2 text-sm font-medium text-gray-600 hover:text-gray-800 transition-colors"
              >
                Close
              </button>
              <button
                type="button"
                onClick={() => void publishFromBuilt()}
                disabled={!hasAuthor}
                className="px-4 py-2 bg-purple-600 text-white rounded-lg text-sm font-medium hover:bg-purple-700 transition-colors active:scale-[0.97] disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {builtWithoutAuthor ? 'Add authors and publish' : 'Publish'}
              </button>
            </>
          )}
          {phase === 'done' && (
            <button
              type="button"
              onClick={handleClose}
              className="px-4 py-2 bg-white border border-gray-200 rounded-lg text-sm font-medium text-gray-700 hover:bg-gray-50 transition-colors active:scale-[0.97]"
            >
              Close
            </button>
          )}
        </div>
      </div>
    </div>
  );
};

export default ExportModelDialog;
