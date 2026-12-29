import { useEffect, useState, useRef } from 'react';
import { useParams, Link as RouterLink, useNavigate } from 'react-router-dom';
import { useHyphaStore } from '../store/hyphaStore';
import { getArtifactRights, getIsReviewer } from '../utils/roles';
import { unpublishedChangesNotice } from '../utils/unpublishedChanges';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import ArtifactDetailsSkeleton from './ArtifactDetailsSkeleton';
import { Button, Box, Typography, Chip, Grid, Card, CardContent, Avatar, Link, Stack, Divider, IconButton, CircularProgress, Alert, Accordion, AccordionSummary, AccordionDetails, Paper, Popover, Tooltip } from '@mui/material';
import PersonIcon from '@mui/icons-material/Person';
import SchoolIcon from '@mui/icons-material/School';
import LinkIcon from '@mui/icons-material/Link';
import LocalOfferIcon from '@mui/icons-material/LocalOffer';
import DownloadIcon from '@mui/icons-material/Download';
import EditIcon from '@mui/icons-material/Edit';
import VisibilityIcon from '@mui/icons-material/Visibility';
import UpdateIcon from '@mui/icons-material/Update';
import StarIcon from '@mui/icons-material/Star';
import StarBorderIcon from '@mui/icons-material/StarBorder';
import BarChartIcon from '@mui/icons-material/BarChart';
import FormatQuoteIcon from '@mui/icons-material/FormatQuote';
import GavelIcon from '@mui/icons-material/Gavel';
import CheckCircleIcon from '@mui/icons-material/CheckCircle';
import CancelIcon from '@mui/icons-material/Cancel';
import InfoOutlinedIcon from '@mui/icons-material/InfoOutlined';
import RadioButtonUncheckedIcon from '@mui/icons-material/RadioButtonUnchecked';
import AssignmentTurnedInIcon from '@mui/icons-material/AssignmentTurnedIn';
import DevicesIcon from '@mui/icons-material/Devices';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import WarningIcon from '@mui/icons-material/Warning';
import ModelRunner from './ModelRunner';
import ImageJPrefetch from './ImageJPrefetch';
import { RUNNER_MIN_WIDTH_PX, RunnerSide, runnerHostOffset, viewerIsOutOfView } from '../utils/runnerLayout';
import HintTooltip from './HintTooltip';
import { describeLoadFailure, loadFirstOf } from '../utils/fileLoad';
import { resolveHyphaUrl, resolveTestReportUrl, extractFilePath, resolveArtifactRouteId } from '../utils/urlHelpers';
import { BIOIMAGEIO_YAML, RDF_YAML } from '../utils/rdfFile';
import NavigateNextIcon from '@mui/icons-material/NavigateNext';
import NavigateBeforeIcon from '@mui/icons-material/NavigateBefore';
import { ArtifactInfo, TestReport, DetailedTestReport } from '../types/artifact';
import CodeIcon from '@mui/icons-material/Code';
import { partnerService } from '../services/partnerService';
import Dialog from '@mui/material/Dialog';
import DialogTitle from '@mui/material/DialogTitle';
import DialogContent from '@mui/material/DialogContent';
import CloseIcon from '@mui/icons-material/Close';
import FullscreenIcon from '@mui/icons-material/Fullscreen';
import FullscreenExitIcon from '@mui/icons-material/FullscreenExit';
import Editor from './CodeEditor';
import ContentCopyIcon from '@mui/icons-material/ContentCopy';
import OpenInNewIcon from '@mui/icons-material/OpenInNew';
import FileNotice from './FileNotice';
import TestReportDialog from './TestReportDialog';
import TestDetailsDialog from './TestDetailsDialog';
import ArtifactFiles from './ArtifactFiles';
import { useBookmarks } from '../hooks/useBookmarks';
import { HYPHA_SERVER_URL } from '../config/hypha';
/**
 * The last segment of an artifact id, which is the only part two spellings of the same model
 * agree on: a route can carry `affable-shark` while the server answers for
 * `bioimage-io/affable-shark`. Comparing the full strings reads as a different model and would
 * quietly disable the rights check it is used for.
 */
function aliasOfArtifactId(value: string | null | undefined): string {
  return String(value ?? '').split('/').pop() ?? '';
}

// The BioEngine inference-check status is derived from the model's test-report
// score (see the effect in ArtifactDetails), replacing the former consolidated
// inference-report artifact.

const ArtifactDetails = () => {
  const { id, version } = useParams<{ id: string; version?: string }>();
  const { selectedResource, fetchResource, isLoading, error, user, isLoggedIn, artifactManager } = useHyphaStore();
  const [documentation, setDocumentation] = useState<string | null>(null);
  const [documentationFailure, setDocumentationFailure] = useState<string | null>(null);
  const [documentationTry, setDocumentationTry] = useState(0);
  const [currentImageIndex, setCurrentImageIndex] = useState(0);
  const [latestVersion, setLatestVersion] = useState<{
    version: string;
    comment: string;
    created_at: number;
  } | null>(null);
  const [rdfContent, setRdfContent] = useState<string | null>(null);
  const [sourceFailure, setSourceFailure] = useState<string | null>(null);
  // This component stays when another model is opened, so an answer can come back too late.
  const routeId = useRef(id);
  routeId.current = id;
  const [isRdfDialogOpen, setIsRdfDialogOpen] = useState(false);
  const [showCopied, setShowCopied] = useState(false);
  const [showModelRunner, setShowModelRunner] = useState(false);
  // On a phone the image viewer is wider than its box. File is at the left.
  const [runnerSide, setRunnerSide] = useState<RunnerSide>('left');
  const runnerPanelRef = useRef<HTMLDivElement>(null);
  const runnerCardRef = useRef<HTMLDivElement>(null);
  // Once the runner is first opened it stays mounted for the rest of this
  // model's page, even while hidden. This is what keeps the ImageJ.JS/CheerpJ
  // window warm across close/reopen. `showModelRunner` only toggles visibility.
  const [runnerMounted, setRunnerMounted] = useState(false);
  // The image viewer window exists, which is later than the panel opening. The prefetch frame
  // stands down on THIS and not on the click: measured at 1.5 Mbit/s, the window arrives about
  // 90 s after the click on a cold cache, and a frame dropped at the click loses whatever it had
  // not finished fetching by then.
  const [viewerWindowReady, setViewerWindowReady] = useState(false);
  const [currentContainerId, setCurrentContainerId] = useState<string | null>(null);
  const [containerHeight, setContainerHeight] = useState('400px');
  const [showDownloadInfo, setShowDownloadInfo] = useState(false);
  const [isTestReportDialogOpen, setIsTestReportDialogOpen] = useState(false);
  const [detailedTestReport, setDetailedTestReport] = useState<DetailedTestReport | null>(null);
  const [isLoadingTestReport, setIsLoadingTestReport] = useState(false);
  const [rawErrorContent, setRawErrorContent] = useState<string | null>(null);
  const [isInvalidJson, setIsInvalidJson] = useState(false);
  const [testReportPopoverAnchorEl, setTestReportPopoverAnchorEl] = useState<HTMLElement | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const modelContainerRef = useRef<HTMLDivElement>(null);
  const fullscreenContainerRef = useRef<HTMLDivElement>(null);
  const [isStaged, setIsStaged] = useState(false);
  // Core version of the model's PUBLISHED report, fetched only while viewing a
  // staged one. A reviewer sees which bioimageio.core produced a staged verdict
  // (it is already rendered) but has no way to tell that version is behind.
  const [publishedCoreVersion, setPublishedCoreVersion] = useState<string | null>(null);
  // EDIT RIGHTS, PER MODEL, and `canEdit` derived from it rather than stored.
  //
  // A single `canEdit` boolean plus a "which model was it for" flag was measured to fail 3 runs
  // in 3: `fetchResource` sets `selectedResource` to null before it fetches, the permission
  // effect then runs with no artifact to answer about, and the flag it wrote was null. The marker
  // vanished and a staged read already authorised was replaced by a published one, so the editor
  // saw the published page labelled as unpublished.
  //
  // Keyed by model, nothing a check writes about one model can unauthorise another, and the
  // null window between two fetches carries no answer at all rather than a wrong one.
  const [editRights, setEditRights] = useState<Record<string, boolean>>({});
  // Always the answer for the model on screen. Never a leftover from the one looked at before it.
  const canEdit = editRights[aliasOfArtifactId(selectedResource?.id)] === true;
  // Does this model have an open staged edit? Read ONLY for a viewer who may edit it, so the
  // page makes no request at all on behalf of somebody who must not learn the answer.
  const [hasStagedEdit, setHasStagedEdit] = useState(false);

  const navigate = useNavigate();
  const { isBookmarked, toggleBookmark } = useBookmarks(artifactManager);
  const [compatibilityData, setCompatibilityData] = useState<any>(null);
  const [isLoadingCompatibility, setIsLoadingCompatibility] = useState(false);
  const [compatibilityError, setCompatibilityError] = useState<string | null>(null);
  const [isCompatibilityDialogOpen, setIsCompatibilityDialogOpen] = useState(false);
  const [selectedCompatibilityTest, setSelectedCompatibilityTest] = useState<{ name: string; data: any } | null>(null);
  const [partnerIcons, setPartnerIcons] = useState<Map<string, string>>(new Map());
  const [testReportData, setTestReportData] = useState<DetailedTestReport | null>(null);
  const [bioengineStatus, setBioengineStatus] = useState<{
    status: 'passed' | 'failed' | 'timeout';
    message: string;
    tested_at: number;
    /**
     * The model declares its own conda environment, so Run Model cannot serve
     * it: infer() spawns its child with the replica's own venv and never builds
     * a conda env (that happens only on the test path).
     *
     * The button stays clickable but never reaches handleRunModel, because
     * canTestRun is false: clicking opens the explanation dialog instead. So the
     * guard is already correct. What this flag changes is only the PRESENTATION,
     * because a limit of the service is not a verdict on the model and must not
     * be painted as a failure.
     */
    needsOwnEnvironment: boolean;
  } | null>(null);
  const [isBioengineErrorDialogOpen, setIsBioengineErrorDialogOpen] = useState(false);
  const [isTestButtonHovered, setIsTestButtonHovered] = useState(false);
  // model-runner 2.11.2 serves Cellpose-3 from its own internal environment, so
  // these models are listed, checked and run like any other. The former escape
  // hatch (a cellpose3-runner capability probe that granted a Run Model button
  // without passing the inference check) is gone: a model that fails the check
  // should not offer a run, Cellpose-3 included.
  const modelId = selectedResource?.id ? selectedResource.id.split('/').pop() : undefined;
  const canTestRun = bioengineStatus?.status === 'passed';

  // Resolve a documentation URL for a given software name.
  // bioengine and bioimageio.core are not in the partner API so they
  // have hardcoded URLs; everything else comes from the partner service
  // docs field (managed in each partner's collection YAML).
  const getSoftwareDocsUrl = (name: string): string | undefined => {
    const lower = name.toLowerCase();
    if (lower.includes('bioimageio.core') || lower.includes('bioimage.io')) {
      return 'https://github.com/bioimage-io/core-bioimage-io-python';
    }
    if (lower === 'bioengine') {
      return 'https://bioimage.io/#/bioengine';
    }
    return partnerService.getPartnerByName(name)?.link;
  };

  // Check if user has edit permissions (reviewer/admin) similar to ArtifactCard.
  // Uploaders/per-artifact editors are recognised via `created_by`, the
  // uploader-email match, and the artifact's `_permissions` map (the same
  // shortcut ArtifactCard.tsx got in commit def24b3, plus the per-artifact
  // permissions check that uploaders rely on when `created_by` is the
  // bioimage-io bot and the manifest uploader email doesn't match).
  useEffect(() => {
    const checkEditPermissions = async () => {
      // The id this answer is about, captured before any await: `selectedResource` can change
      // under an in-flight permission check, and an answer about nothing must not be written.
      const subject: string | null = (selectedResource as any)?.id ?? null;
      const grant = (value: boolean) => {
        if (!subject) return;
        const key = aliasOfArtifactId(subject);
        setEditRights(prev => (prev[key] === value ? prev : { ...prev, [key]: value }));
      };
      if (!isLoggedIn || !user || !artifactManager) {
        grant(false);
        return;
      }
      // NOTHING TO ANSWER ABOUT. Writing a `false` here is what broke the previous version: the
      // store nulls `selectedResource` at the start of every fetch, so this ran between two
      // reads and withdrew a right the page was in the middle of using.
      if (!subject) return;

      try {
        const artifact: any = selectedResource;
        if (artifact) {
          // Uploader or per-artifact edit right is enough to enter the editor.
          const { isUploader, hasArtifactEdit } = getArtifactRights(user, artifact);
          if (isUploader || hasArtifactEdit) {
            grant(true);
            return;
          }
        }

        // Otherwise fall back to the collection-wide reviewer/admin role.
        const collection = await artifactManager.read({
          artifact_id: 'bioimage-io/bioimage.io',
          _rkwargs: true
        });
        grant(getIsReviewer(user, collection.config));
      } catch (error) {
        console.error('Error checking edit permissions:', error);
        grant(false);
      }
    };

    checkEditPermissions();
  }, [isLoggedIn, user, artifactManager, selectedResource]);

  // Is there saved, unpublished work on this model?
  //
  // THE GUARD IS THE POINT. The read happens only when `canEdit` is already true, so an anonymous
  // visitor and a signed-in non-editor never ask the server the question, never get an answer to
  // leak, and cannot tell from the network tab that the question exists. `staging` is a non-null
  // array exactly while an edit is open, and the backend surfaces it only on a stage read, which
  // is why the published read above cannot be used for this.
  useEffect(() => {
    // `canEdit` here is the answer for THIS model, derived above, so a right held over another
    // model cannot authorise this probe. That matters: the server answers a stage read for a
    // draft child of the collection without a credential, so a probe on stale rights would put
    // the marker in front of a non-editor.
    if (!canEdit || !artifactManager || !selectedResource?.id) {
      setHasStagedEdit(false);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const staged = await artifactManager.read({
          artifact_id: selectedResource.id,
          stage: true,
          _rkwargs: true,
        });
        if (!cancelled) setHasStagedEdit(Array.isArray(staged?.staging));
      } catch (error) {
        // A model with nothing staged, or a right this viewer turns out not to have. Either way
        // there is nothing to announce, and a failed probe must not paint a marker.
        if (!cancelled) setHasStagedEdit(false);
      }
    })();
    return () => { cancelled = true; };
  }, [canEdit, artifactManager, selectedResource?.id]);

  // WHICH VERSION IS READ, decided in ONE place, because two places raced.
  //
  // The leak this exists for: `/artifacts/<id>/stage` is six characters from the published URL,
  // the server answers a staged read for a draft child of the collection with no credential at
  // all, and the page rendered whatever came back. An anonymous visitor who typed that URL read
  // the model's unpublished metadata.
  //
  // The first fix had TWO effects, a published read and a staged one, and the consequence is
  // measurable: clicking the marker's own link changes `version` while `canEdit` is ALREADY
  // true, so both fired and whichever response landed last was rendered. It failed 2 runs in 4,
  // showing the editor the PUBLISHED content under a banner saying it was unpublished. There is
  // exactly one read per state now, so there is nothing to race.
  //
  // The ordering that makes it safe is a property of `canEdit` rather than of this effect:
  // `canEdit` is computed FROM the artifact, so it can only become true for a model after that
  // model's published read has landed. A cold load of a staged URL therefore reads published
  // first and staged second, and a staged URL reached in-app by an editor reads staged only.
  //
  // `editRights` is what stops the second half of the leak: rights computed for the PREVIOUS
  // model must not authorise a staged read of this one, and rights for THIS model must survive
  // the null window the store opens at the start of every fetch.
  const lastFetched = useRef<string>('');
  useEffect(() => {
    if (!id) return;
    // The id can arrive bare or workspace-qualified, see resolveArtifactRouteId.
    const resolved = resolveArtifactRouteId(id, version);
    const wantsStaged = resolved.version === 'stage';
    const editorHere = editRights[aliasOfArtifactId(resolved.artifactId)] === true;
    const target = wantsStaged ? (editorHere ? 'stage' : undefined) : resolved.version;
    // Asking twice for what we already have is how the staged read turned into a loop in an
    // earlier attempt: the effect's own result satisfies its condition.
    const key = `${resolved.artifactId}@${target ?? 'published'}`;
    if (lastFetched.current === key) return;
    lastFetched.current = key;
    fetchResource(resolved.artifactId, target);
  }, [id, version, editRights, fetchResource]);

  // Tear down the warm model-runner when navigating to a different model. The
  // route is not keyed by id, so this component re-renders (not remounts) on
  // navigation. Without this reset the persisted ImageJ window would stay bound
  // to the previous model's container and runner state.
  useEffect(() => {
    setShowModelRunner(false);
    setRunnerMounted(false);
    setCurrentContainerId(null);
    setContainerHeight('400px');
    // The previous record's viewer window is gone with the runner above, so the prefetch must
    // stop believing one is open. Left set, the next record would never prefetch at all.
    setViewerWindowReady(false);
    setRunnerSide('left');
  }, [id]);

  // Bring the viewer into the window when the runner is opened for the first time. It only starts
  // while it can be seen, see runnerLayout.ts. The controls go to the top and not the viewer, so
  // that the line about the loading and the buttons to press next are in view as well.
  useEffect(() => {
    const card = runnerCardRef.current;
    if (!showModelRunner || viewerWindowReady || !card) return;
    if (viewerIsOutOfView(card.getBoundingClientRect().top, window.innerHeight)) {
      runnerPanelRef.current?.scrollIntoView?.({ block: 'start' });
    }
    // Only on opening: later the page is the visitor's to scroll.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [showModelRunner]);

  // The source of the model before is not the source of this one.
  useEffect(() => { setIsRdfDialogOpen(false); }, [id]);

  // Staged only for somebody who may see a draft. The fetch above gives everybody else the published
  // model on a staged address, and that must not be labelled as unpublished.
  const showsDraft = version === 'stage' && canEdit;
  useEffect(() => { setIsStaged(showsDraft); }, [showsDraft]);

  useEffect(() => {
    setDocumentation(null);
    setDocumentationFailure(null);
    if (!selectedResource?.manifest.documentation) return;

    // The page stays when another model is opened. An answer for the one before is not for this one.
    let left = false;
    loadFirstOf([resolveHyphaUrl(selectedResource.manifest.documentation, selectedResource.id, true)])
      .then((text) => { if (!left) setDocumentation(text); })
      .catch((error) => {
        console.error('Failed to fetch documentation:', error);
        if (!left) setDocumentationFailure(describeLoadFailure(error, navigator.onLine, !showsDraft));
      });
    return () => { left = true; };
  }, [selectedResource?.id, selectedResource?.manifest.documentation, documentationTry, showsDraft]);

  useEffect(() => {
    if (selectedResource?.versions?.length) {
      setLatestVersion(selectedResource.versions[selectedResource.versions.length - 1]);
    }
  }, [selectedResource?.versions]);

  // Fetch partner icons
  useEffect(() => {
    const loadPartners = async () => {
      try {
        await partnerService.fetchPartners();
      } catch (error) {
        console.error('Failed to fetch partners:', error);
      }
    };
    loadPartners();
  }, []);

  // Fetch compatibility data and test report for model artifacts
  useEffect(() => {
    const fetchCompatibilityData = async () => {
      if (selectedResource?.manifest?.type !== 'model') {
        return;
      }

      const artifactAlias = selectedResource.id.split('/').pop();
      const versionString = version === 'stage' ? 'stage' : (version || latestVersion?.version || 'v0');

      if (!artifactAlias) {
        return;
      }

      try {
        setIsLoadingCompatibility(true);
        setCompatibilityError(null);

        const compatibilityUrl = `https://bioimage-io.github.io/collection/reports/bioimage-io/${artifactAlias}/${versionString}/summary.json`;
        const response = await fetch(compatibilityUrl);

        if (!response.ok) {
          throw new Error(`Failed to fetch compatibility data: ${response.status}`);
        }

        const data = await response.json();
        setCompatibilityData(data);

        // Build partner icon map from compatibility data
        if (data.tests) {
          const iconMap = new Map<string, string>();
          for (const softwareName of Object.keys(data.tests)) {
            // Special case for bioimageio.core
            if (softwareName.toLowerCase().includes('bioimageio.core') || softwareName.toLowerCase().includes('bioimage.io')) {
              iconMap.set(softwareName, 'https://cdn.jsdelivr.net/gh/devicons/devicon/icons/python/python-original.svg');
            } else {
              const icon = partnerService.getPartnerIcon(softwareName);
              if (icon) {
                iconMap.set(softwareName, icon);
              }
            }
          }
          // Add bioengine icon
          iconMap.set('bioengine', '/static/img/bioengine-icon.svg');
          setPartnerIcons(iconMap);
        }
      } catch (error) {
        console.error('Failed to fetch compatibility data:', error);
        setCompatibilityError(error instanceof Error ? error.message : 'Failed to load compatibility data');
      } finally {
        setIsLoadingCompatibility(false);
      }
    };

    const fetchTestReport = async () => {
      if (selectedResource?.manifest?.type !== 'model') {
        return;
      }

      try {
        // Read the test report straight from the dedicated bioimage-io/test-reports
        // collection (per-model test-report-<id> artifact). This is the sole,
        // authoritative source — independent of the deprecated manifest
        // `test_summary` field and of the collection-CI compatibility summary.
        // A 404 simply means no BioEngine report yet.
        // Cache-bust: the report is overwritten in place on re-test.
        const response = await fetch(`${resolveTestReportUrl(selectedResource.id, isStaged)}&t=${Date.now()}`);
        if (!response.ok) {
          setTestReportData(null);
          return;
        }
        const testReportJson = await response.json();

        if (isValidTestReport(testReportJson)) {
          setTestReportData(testReportJson);
        } else {
          setTestReportData(null);
        }
      } catch (error) {
        console.error('Failed to fetch test report:', error);
        setTestReportData(null);
      }
    };

    fetchCompatibilityData();
    fetchTestReport();
  }, [selectedResource?.id, selectedResource?.manifest?.type, version, latestVersion]);

  // Derive the BioEngine inference-check status from the model's test-report
  // SCORE — no separate inference-report artifact needed. The score encodes:
  //   score = 1·(valid format) + 2·(inference passes in the standard env)
  //           + 4·(all tests pass) + metadataCompleteness (a 0..1 fraction).
  // A bit-mask (floor(score) & 2) is NOT safe: metadata completeness can be
  // exactly 1.0, which carries into the integer part and flips the mask (e.g.
  // valid+inference+meta=1 → 4.0 → floor&2 == 0). Valid format is a prerequisite
  // for the inference/tests tiers, so the only reachable integer sums are
  // {0,1,3,5,7}; adding the 0..1 metadata offset, the inference tier occupies
  // score ∈ [3,4] (1+2+meta) or [7,8] (1+2+4+meta). Decode by range, which is
  // robust to metadataCompleteness == 1.0. The detailed pass/fail + error is
  // shown separately in the test-report dialog's "Inference check" box.
  useEffect(() => {
    const fetchBioengineStatus = async () => {
      if (!selectedResource?.id || selectedResource.manifest?.type !== 'model') return;
      try {
        const modelId = selectedResource.id.split('/').pop();
        // Status comes from the score (test-report artifact manifest); the human
        // error text comes from the report file's inference_check.error — fetch
        // both so the "BioEngine Test Run Failed" dialog can show the real
        // message instead of "No error message available".
        const [artResp, repResp] = await Promise.all([
          fetch(`${HYPHA_SERVER_URL}/bioimage-io/artifacts/test-report-${modelId}?t=${Date.now()}`),
          fetch(`${resolveTestReportUrl(selectedResource.id, isStaged)}&t=${Date.now()}`).catch(() => null),
        ]);
        if (!artResp.ok) { setBioengineStatus(null); return; }
        const art = await artResp.json();
        const score = art?.manifest?.score;
        if (typeof score !== 'number') { setBioengineStatus(null); return; }
        const inferencePassed = (score >= 3 && score <= 4) || (score >= 7 && score <= 8);
        let message = '';
        // model-runner 2.10.4+ marks the default-env inference check `skipped`
        // (rather than failing it on a missing import) when the model declares
        // its own conda environment.
        let needsOwnEnvironment = false;
        // When the verdict was produced. This used to be hardcoded to 0, which
        // silently disabled both "Tested at" tooltips on the Test Run button,
        // since they are written as `tested_at ? ... : ''`.
        //
        // It matters more than it looks. A verdict is reproducible for a given
        // model, runner version and SOLVED conda environment, but a model with
        // an unpinned environment.yaml gets a fresh solve whenever the runner's
        // weekly sweep evicts the cached env, and can then change verdict with
        // nothing in the model or the runner having changed. So the age of a
        // verdict is part of reading it, and we were throwing it away.
        let testedAt = 0;
        try {
          if (repResp && repResp.ok) {
            const rep = await repResp.json();
            message = rep?.inference_check?.error ?? '';
            needsOwnEnvironment = rep?.inference_check?.status === 'skipped';
            testedAt = Number(rep?.tested_at) || 0;
          }
        } catch { /* report unreachable — leave the message empty */ }
        setBioengineStatus({
          status: inferencePassed ? 'passed' : 'failed',
          message,
          tested_at: testedAt,
          needsOwnEnvironment,
        });
      } catch (error) {
        console.error('Failed to derive bioengine status from score:', error);
        setBioengineStatus(null);
      }
    };

    fetchBioengineStatus();
  }, [selectedResource?.id, selectedResource?.manifest?.type, isStaged]);

  // The comparand for the staleness badge. Deliberately the model's own published
  // report rather than a hardcoded "current" version (which rots silently on the
  // next core bump, the exact failure this badge exists to catch) or a collection
  // -wide modal version (a heuristic, and wrong mid re-test run). This is an exact
  // measurement of two real reports, at the cost of only flagging staleness the
  // model's own history can prove.
  useEffect(() => {
    if (!isStaged || selectedResource?.manifest?.type !== 'model' || !selectedResource?.id) {
      setPublishedCoreVersion(null);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`${resolveTestReportUrl(selectedResource.id, false)}&t=${Date.now()}`);
        if (!res.ok) return;
        const published = await res.json();
        const ver = published?.env?.find((pkg: any[]) => pkg[0] === 'bioimageio.core')?.[1];
        if (!cancelled && typeof ver === 'string') setPublishedCoreVersion(ver);
      } catch {
        /* advisory only: no published report, or unreachable. No badge, no error. */
      }
    })();
    return () => { cancelled = true; };
  }, [selectedResource?.id, selectedResource?.manifest?.type, isStaged]);

  // Validation function to check if parsed JSON is a valid test report
  const isValidTestReport = (data: any): data is DetailedTestReport => {
    return (
      data &&
      typeof data === 'object' &&
      typeof data.name === 'string' &&
      typeof data.status === 'string' &&
      typeof data.source_name === 'string' &&
      typeof data.type === 'string' &&
      typeof data.format_version === 'string' &&
      typeof data.id === 'string' &&
      Array.isArray(data.details)
    );
  };

  const fetchDetailedTestReport = async () => {
    if (selectedResource?.id) {
      try {
        setIsLoadingTestReport(true);
        setIsInvalidJson(false);
        setRawErrorContent(null);
        setDetailedTestReport(null);

        // Read the test report from the dedicated bioimage-io/test-reports
        // collection (per-model test-report-<id> artifact).
        // Cache-bust: the report is overwritten in place on re-test.
        const response = await fetch(`${resolveTestReportUrl(selectedResource.id, isStaged)}&t=${Date.now()}`);
        const responseText = await response.text();
        
        try {
          const testReportData = JSON.parse(responseText);
          console.log('Parsed test report data:', testReportData);
          
          // Validate that the parsed data has the expected structure
          if (isValidTestReport(testReportData)) {
            console.log('Valid test report structure detected');
            setDetailedTestReport(testReportData);
            setIsInvalidJson(false);
          } else {
            console.log('Invalid test report structure detected, showing raw content');
            console.error('Invalid test report structure:', testReportData);
            setRawErrorContent(responseText);
            setIsInvalidJson(true);
          }
        } catch (jsonError) {
          console.error('Invalid JSON response:', jsonError);
          setRawErrorContent(responseText);
          setIsInvalidJson(true);
        }
        
        setIsTestReportDialogOpen(true);
      } catch (error) {
        console.error('Failed to fetch detailed test report:', error);
        setRawErrorContent('Failed to fetch test report data.');
        setIsInvalidJson(true);
        setIsTestReportDialogOpen(true);
      } finally {
        setIsLoadingTestReport(false);
      }
    }
  };

  // Summarize the BioEngine test for the popover list. Sourced from the
  // test-reports collection (testReportData), NOT the deprecated manifest
  // `test_summary`. The collection stores one DetailedTestReport per model, so
  // this yields a single summary row.
  /** Numeric-segment compare, so 0.10.4 sorts after 0.9.6 rather than before it. */
  const isOlderVersion = (a: string, b: string): boolean => {
    const seg = (v: string) => v.split(/[.+-]/).map(n => (/^\d+$/.test(n) ? Number(n) : NaN));
    const x = seg(a), y = seg(b);
    for (let i = 0; i < Math.max(x.length, y.length); i++) {
      const p = x[i] ?? 0, q = y[i] ?? 0;
      if (Number.isNaN(p) || Number.isNaN(q)) return false;  // unparseable: never claim stale
      if (p !== q) return p < q;
    }
    return false;
  };

  const getTestReports = (): TestReport[] | null => {
    if (!testReportData) return null;
    const coreVer = testReportData.env?.find(
      (pkg: any[]) => pkg[0] === 'bioimageio.core'
    )?.[1];
    // Only ever set while viewing a staged report that has a published one to
    // compare against. Absent comparand means no claim, not "fresh".
    const staleCore = Boolean(
      coreVer && publishedCoreVersion && isOlderVersion(coreVer, publishedCoreVersion)
    );
    return [{
      name: testReportData.name || 'BioEngine test',
      status: testReportData.status === 'passed' ? 'passed' : testReportData.status,
      runtime: coreVer ? `bioimageio.core ${coreVer}` : (testReportData.status || ''),
      staleCore,
      staleAgainst: staleCore ? publishedCoreVersion ?? undefined : undefined,
    }];
  };

  const handleDownload = () => {
    const artifactId = selectedResource?.id.split('/').pop();
    if (artifactId) {
      let downloadUrl = `${HYPHA_SERVER_URL}/bioimage-io/artifacts/${artifactId}/create-zip-file`;
      if (version && version !== 'latest') {
        downloadUrl += `?version=${version}`;
      }
      window.open(downloadUrl, '_blank');
    }
  };

  const nextImage = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (selectedResource?.manifest.covers?.length) {
      setCurrentImageIndex((prev) => (prev + 1) % selectedResource.manifest.covers!.length);
    }
  };

  const previousImage = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (selectedResource?.manifest.covers?.length) {
      setCurrentImageIndex((prev) => 
        (prev - 1 + selectedResource.manifest.covers!.length) % selectedResource.manifest.covers!.length
      );
    }
  };

  /** Loads the source for the dialog. False when the page has moved on to another model meanwhile. */
  const loadSource = async (): Promise<boolean> => {
    if (!selectedResource?.id) return false;
    setSourceFailure(null);
    setRdfContent(null);
    let text: string | null = null;
    let failure: string | null = null;
    try {
      // Try bioimageio.yaml first, fall back to rdf.yaml for legacy models
      text = await loadFirstOf(
        [BIOIMAGEIO_YAML, RDF_YAML].map((fileName) => resolveHyphaUrl(fileName, selectedResource.id))
      );
    } catch (error) {
      console.error('Failed to fetch manifest source:', error);
      failure = describeLoadFailure(error, navigator.onLine, !showsDraft);
    }
    if (routeId.current !== id) return false;
    setRdfContent(text);
    setSourceFailure(failure);
    return true;
  };

  const handleViewSource = async () => {
    if (await loadSource()) setIsRdfDialogOpen(true);
  };

  const handleEdit = () => {
    if (!selectedResource?.id) return;
    navigate(`/edit/${encodeURIComponent(selectedResource.id)}`);
  };

  // Add this function to format timestamps
  const formatTimestamp = (timestamp: number) => {
    return new Date(timestamp * 1000).toLocaleDateString('en-US', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    });
  };

  const handleCopyId = () => {
    const id = selectedResource?.id.split('/').pop() || '';
    navigator.clipboard.writeText(id);
    setShowCopied(true);
    setTimeout(() => setShowCopied(false), 2000);
  };

  const handleBookmark = async () => {
    if (!isLoggedIn || !selectedResource) {
      alert('Please login to bookmark artifacts');
      return;
    }
    if (!artifactManager) {
      alert('Please wait for the system to initialize');
      return;
    }
    try {
      await toggleBookmark({
        id: selectedResource.id,
        name: selectedResource.manifest.name,
        description: selectedResource.manifest.description,
        covers: selectedResource.manifest.covers,
        icon: selectedResource.manifest.icon
      });
    } catch (error) {
      console.error('Error toggling bookmark:', error);
      alert('Failed to toggle bookmark. Please try again.');
    }
  };

  const handleToggleModelRunner = () => {
    setShowModelRunner(!showModelRunner);
    // Reset container height when toggling off
    if (showModelRunner) {
      setContainerHeight('400px');
    }
  };

  // Callback function to create and prepare a container for the model runner
  const createModelRunnerContainer = (containerId: string): string => {
    // Set the current container ID
    setCurrentContainerId(containerId);

    // Mount + show the model runner
    setRunnerMounted(true);
    setShowModelRunner(true);

    // Increase the container height for better model visualization
    setContainerHeight('600px');

    // Return the container ID (this will be used by ModelRunner)
    return containerId;
  };

  // New function to handle model runner initialization
  const handleRunModel = () => {
    // Mount once (keeps the ImageJ window warm) and show it.
    setRunnerMounted(true);
    setShowModelRunner(true);
    setContainerHeight('600px');
    // The ModelRunner will automatically call setupRunner when it mounts
  };

  // New function to handle closing the model runner. Only hides it: the
  // ModelRunner and its container div stay mounted so the ImageJ.JS window
  // stays booted for the next open. currentContainerId is preserved so the
  // persisted window keeps its DOM binding.
  const handleCloseModelRunner = () => {
    setShowModelRunner(false);
    setContainerHeight('400px');
  };

  // Fullscreen functionality
  const handleFullscreen = async () => {
    const element = fullscreenContainerRef.current;
    if (!element) return;

    try {
      if (!isFullscreen) {
        // Enter fullscreen
        if (element.requestFullscreen) {
          await element.requestFullscreen();
        } else if ((element as any).webkitRequestFullscreen) {
          await (element as any).webkitRequestFullscreen();
        } else if ((element as any).msRequestFullscreen) {
          await (element as any).msRequestFullscreen();
        }
      } else {
        // Exit fullscreen
        if (document.exitFullscreen) {
          await document.exitFullscreen();
        } else if ((document as any).webkitExitFullscreen) {
          await (document as any).webkitExitFullscreen();
        } else if ((document as any).msExitFullscreen) {
          await (document as any).msExitFullscreen();
        }
      }
    } catch (error) {
      console.error('Error toggling fullscreen:', error);
    }
  };

  // Listen for fullscreen changes
  useEffect(() => {
    const handleFullscreenChange = () => {
      const isCurrentlyFullscreen = !!(
        document.fullscreenElement || 
        (document as any).webkitFullscreenElement || 
        (document as any).msFullscreenElement
      );
      setIsFullscreen(isCurrentlyFullscreen);
    };

    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('webkitfullscreenchange', handleFullscreenChange);
    document.addEventListener('msfullscreenchange', handleFullscreenChange);

    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', handleFullscreenChange);
      document.removeEventListener('msfullscreenchange', handleFullscreenChange);
    };
  }, []);

  if (isLoading) {
    return <ArtifactDetailsSkeleton />;
  }

  if (error) {
    return <div className="error">Error: {error}</div>;
  }

  if (!selectedResource) {
    return <div>Artifact not found</div>;
  }
  
  const { manifest } = selectedResource as ArtifactInfo;

  const unpublishedNotice = unpublishedChangesNotice({
    canEdit,
    hasStagedEdit,
    viewingStaged: isStaged,
  });

    return (
    <div className="container-safe">
      <div className="max-w-[1400px] mx-auto px-2 sm:px-4 md:px-4 lg:px-4">
        <Box sx={{ p: { xs: 1, sm: 1, md: 2 }, maxWidth: '100%', width: '100%' }}>
      {/* UNPUBLISHED CHANGES, for an editor of this model and for nobody else. The decision of
          who is told is in unpublishedChangesNotice, which returns null for every non-editor,
          including one who typed the staged URL. */}
      {unpublishedNotice && (
        <Box
          data-testid="unpublished-changes-notice"
          sx={{
            mb: { xs: 1, sm: 2 },
            p: { xs: 1.5, sm: 2 },
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 1.5,
            backgroundColor: 'rgba(251, 191, 36, 0.12)',
            border: '1px solid rgba(217, 119, 6, 0.4)',
            borderRadius: { xs: '8px', sm: '12px' },
          }}
        >
          <Typography component="span" sx={{ fontWeight: 600, color: '#92400e' }}>
            {unpublishedNotice.heading}
          </Typography>
          <Typography component="span" sx={{ color: '#78350f', flex: '1 1 320px' }}>
            {unpublishedNotice.body}
          </Typography>
          <Button
            size="small"
            variant="outlined"
            data-testid="unpublished-changes-action"
            onClick={() => navigate(
              unpublishedNotice.actionTarget === 'staged'
                ? `/artifacts/${encodeURIComponent(id!)}/stage`
                : `/artifacts/${encodeURIComponent(id!)}`,
            )}
            sx={{ borderColor: '#b45309', color: '#92400e', whiteSpace: 'nowrap' }}
          >
            {unpublishedNotice.actionLabel}
          </Button>
        </Box>
      )}
      {/* Header Section */}
      <Box 
        sx={{ 
          mb: { xs: 1, sm: 2, md: 4 }, 
          p: { xs: 1, sm: 2, md: 4 },
          backgroundColor: 'rgba(255, 255, 255, 0.8)',
          backdropFilter: 'blur(8px)',
          border: '1px solid rgba(255, 255, 255, 0.5)',
          borderRadius: { xs: '8px', sm: '12px', md: '16px' },
          boxShadow: '0 4px 6px rgba(0, 0, 0, 0.05)',
        }}
      >
        <Typography variant="h4" gutterBottom sx={{ fontWeight: 300, color: '#1f2937' }}>
        {manifest.id_emoji} {manifest.name} 
        </Typography>
        <Typography variant="subtitle1" color="text.secondary" gutterBottom className="flex items-center gap-2">
          <span>ID: </span>
          <code className="bg-white/70 backdrop-blur-sm px-3 py-1.5 rounded-lg border border-white/50 select-all font-mono text-sm">
            {selectedResource.id.split('/').pop()}
          </code>
          <div className="flex items-center gap-2">
            <IconButton
              onClick={handleCopyId}
              size="small"
              title="Copy ID"
              sx={{
                padding: '8px',
                backgroundColor: 'rgba(255, 255, 255, 0.7)',
                backdropFilter: 'blur(4px)',
                border: '1px solid rgba(255, 255, 255, 0.5)',
                borderRadius: '12px',
                transition: 'all 0.3s ease',
                '&:hover': {
                  backgroundColor: 'rgba(255, 255, 255, 0.9)',
                  borderColor: 'rgba(59, 130, 246, 0.3)',
                  transform: 'scale(1.05)',
                }
              }}
            >
              <ContentCopyIcon sx={{ fontSize: 16 }} />
            </IconButton>
            {showCopied && (
              <span className="text-green-600 text-sm font-medium animate-fade-in">
                Copied!
              </span>
            )}
            {isLoggedIn && (
              <IconButton
                onClick={handleBookmark}
                size="small"
                title={isBookmarked(selectedResource.id) ? "Remove bookmark" : "Bookmark"}
                sx={{
                  padding: '8px',
                  backgroundColor: 'rgba(255, 255, 255, 0.7)',
                  backdropFilter: 'blur(4px)',
                  border: '1px solid rgba(255, 255, 255, 0.5)',
                  borderRadius: '12px',
                  transition: 'all 0.3s ease',
                  '&:hover': {
                    backgroundColor: 'rgba(255, 255, 255, 0.9)',
                    borderColor: 'rgba(251, 191, 36, 0.3)',
                    transform: 'scale(1.05)',
                    boxShadow: '0 8px 25px rgba(251, 191, 36, 0.2)',
                  }
                }}
              >
                {isBookmarked(selectedResource.id) ? (
                  <StarIcon sx={{ fontSize: 16, color: 'rgba(251, 191, 36, 1)' }} />
                ) : (
                  <StarBorderIcon sx={{ fontSize: 16, color: 'rgba(107, 114, 128, 1)' }} />
                )}
              </IconButton>
            )}
          </div>
        </Typography>
        <Typography variant="body1" sx={{ mb: { xs: 1, sm: 2, md: 3 }, color: '#4b5563', lineHeight: 1.6 }}>{manifest.description}</Typography>
        
        {/* Main Action Buttons Row */}
        <Box sx={{ display: 'flex', gap: { xs: 1, sm: 2 }, alignItems: 'center', flexWrap: 'wrap', justifyContent: 'space-between' }}>
          <Box sx={{ display: 'flex', gap: { xs: 1, sm: 2 }, alignItems: 'center', flexWrap: 'wrap' }}>
            <Button
              onClick={handleDownload}
              startIcon={<DownloadIcon />}
              variant="contained"
              size="medium"
              sx={{
                background: 'linear-gradient(135deg, #3b82f6, #6366f1)',
                borderRadius: '12px',
                backdropFilter: 'blur(8px)',
                border: '1px solid rgba(59, 130, 246, 0.2)',
                color: 'white',
                fontWeight: 500,
                px: 3,
                py: 1.5,
                transition: 'all 0.3s ease',
                '&:hover': {
                  background: 'linear-gradient(135deg, #2563eb, #4f46e5)',
                  borderColor: 'rgba(59, 130, 246, 0.4)',
                  transform: 'translateY(-2px) scale(1.02)',
                  boxShadow: '0 8px 25px rgba(59, 130, 246, 0.25)',
                },
              }}
            >
              Download
            </Button>
            {canEdit && (
              <Button
                onClick={handleEdit}
                startIcon={<EditIcon />}
                variant="outlined"
                size="medium"
                sx={{
                  borderRadius: '12px',
                  backgroundColor: 'rgba(34, 197, 94, 0.05)',
                  backdropFilter: 'blur(8px)',
                  border: '2px solid #22c55e',
                  color: '#16a34a',
                  fontWeight: 500,
                  px: 3,
                  py: 1.5,
                  transition: 'all 0.3s ease',
                  '&:hover': {
                    backgroundColor: 'rgba(34, 197, 94, 0.1)',
                    borderColor: '#16a34a',
                    color: '#15803d',
                    transform: 'translateY(-2px) scale(1.02)',
                    boxShadow: '0 8px 25px rgba(34, 197, 94, 0.2)',
                  },
                }}
              >
                Edit
              </Button>
            )}
            
            {selectedResource?.manifest?.type === 'model' && (
              <>
                {!showModelRunner && (() => {
                  // Hint shown on hover while the button is disabled: prompt to
                  // log in, or explain that the model has no BioEngine inference
                  // report yet (the grey state). Mirrors the Review & Publish
                  // button's HintTooltip.
                  const needsOwnEnv = !!bioengineStatus?.needsOwnEnvironment;
                  const testRunHint = !isLoggedIn
                    ? 'Please log in to test run models'
                    : (!bioengineStatus)
                      ? 'This model has not been validated on the BioEngine yet.'
                      : needsOwnEnv
                        ? 'This model needs its own software environment, which the Run Model service does not provide.'
                        : undefined;
                  return (
                  <HintTooltip hint={testRunHint}>
                    <div
                      onMouseEnter={() => setIsTestButtonHovered(true)}
                      onMouseLeave={() => setIsTestButtonHovered(false)}
                      data-highlight-login={!isLoggedIn && isTestButtonHovered ? 'true' : 'false'}
                    >
                      <Button
                        // No report yet means nothing is known about the model,
                        // so there is nothing to run and nothing to explain.
                        disabled={!bioengineStatus || !isLoggedIn}
                        onClick={() => {
                          if (canTestRun) {
                            handleRunModel();
                          } else if (bioengineStatus) {
                            setIsBioengineErrorDialogOpen(true);
                          }
                        }}
                        variant="outlined"
                        size="medium"
                        startIcon={canTestRun ? (
                          <Tooltip
                            title={bioengineStatus?.tested_at ? `Tested at: ${new Date(bioengineStatus.tested_at * 1000).toUTCString()}` : ''}
                            arrow
                          >
                            <Box component="span" sx={{ display: 'flex' }}>
                              <CheckCircleIcon sx={{ fontSize: 20 }} />
                            </Box>
                          </Tooltip>
                        ) : (bioengineStatus && !needsOwnEnv) ? (
                          <Tooltip
                            title={bioengineStatus.tested_at ? `Tested at: ${new Date(bioengineStatus.tested_at * 1000).toUTCString()}` : ''}
                            arrow
                          >
                            <Box component="span" sx={{ display: 'flex' }}>
                              <CancelIcon sx={{ fontSize: 20 }} />
                            </Box>
                          </Tooltip>
                        ) : undefined}
                        sx={{
                          borderRadius: '12px',
                          backgroundColor: canTestRun ? 'rgba(34, 197, 94, 0.05)' : ((bioengineStatus && !needsOwnEnv) ? 'rgba(239, 68, 68, 0.05)' : 'rgba(59, 130, 246, 0.05)'),
                          backdropFilter: 'blur(8px)',
                          border: `2px solid ${canTestRun ? '#22c55e' : ((bioengineStatus && !needsOwnEnv) ? '#ef4444' : '#3b82f6')}`,
                          color: canTestRun ? '#16a34a' : ((bioengineStatus && !needsOwnEnv) ? '#dc2626' : '#3b82f6'),
                          fontWeight: 500,
                          px: 4,
                          py: 1.5,
                          fontSize: '0.95rem',
                          transition: 'all 0.3s ease',
                          '&:hover': {
                            backgroundColor: canTestRun ? 'rgba(34, 197, 94, 0.1)' : ((bioengineStatus && !needsOwnEnv) ? 'rgba(239, 68, 68, 0.1)' : 'rgba(59, 130, 246, 0.1)'),
                            borderColor: canTestRun ? '#16a34a' : ((bioengineStatus && !needsOwnEnv) ? '#dc2626' : '#2563eb'),
                            color: canTestRun ? '#15803d' : (bioengineStatus ? '#b91c1c' : '#2563eb'),
                            transform: 'translateY(-2px) scale(1.02)',
                            boxShadow: `0 8px 25px ${canTestRun ? 'rgba(34, 197, 94, 0.2)' : ((bioengineStatus && !needsOwnEnv) ? 'rgba(239, 68, 68, 0.2)' : 'rgba(59, 130, 246, 0.2)')}`,
                          },
                          '&.Mui-disabled': {
                            borderColor: 'rgba(0, 0, 0, 0.12)',
                            color: 'rgba(0, 0, 0, 0.26)'
                          }
                        }}
                      >
                        Test Run Model
                      </Button>
                    </div>
                  </HintTooltip>
                  );
                })()}
                {/* Test Report Popover */}
                <Popover
                  open={Boolean(testReportPopoverAnchorEl)}
                  anchorEl={testReportPopoverAnchorEl}
                  onClose={() => setTestReportPopoverAnchorEl(null)}
                  anchorOrigin={{ vertical: 'bottom', horizontal: 'left' }}
                  transformOrigin={{ vertical: 'top', horizontal: 'left' }}
                  sx={{
                    '& .MuiPopover-paper': {
                      backgroundColor: 'rgba(255, 255, 255, 0.95)',
                      backdropFilter: 'blur(8px)',
                      border: '1px solid rgba(255, 255, 255, 0.5)',
                      borderRadius: '12px',
                      boxShadow: '0 8px 25px rgba(0, 0, 0, 0.15)',
                      maxWidth: 400,
                      minWidth: 300,
                    }
                  }}
                >
                  <Box sx={{ p: 3 }}>
                    <Typography variant="h6" gutterBottom sx={{ fontWeight: 500, color: '#1f2937', display: 'flex', alignItems: 'center', gap: 1 }}>
                      <AssignmentTurnedInIcon sx={{ fontSize: 20 }} />
                      BioEngine Validation
                    </Typography>
                    {(() => {
                      const reports = getTestReports();
                      return reports && reports.length > 0 && (
                        <>
                          <Stack spacing={1.5}>
                            {reports.map((testReport: TestReport, index: number) => (
                              <Box
                                key={index}
                                sx={{
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: 1.5,
                                  p: 2,
                                  backgroundColor: 'rgba(249, 250, 251, 0.8)',
                                  backdropFilter: 'blur(4px)',
                                  border: '1px solid rgba(255, 255, 255, 0.7)',
                                  borderRadius: '8px',
                                }}
                              >
                                {testReport.status === 'passed' ? (
                                  <CheckCircleIcon sx={{ color: '#22c55e', fontSize: 18, flexShrink: 0 }} />
                                ) : (
                                  <CancelIcon sx={{ color: '#6b7280', fontSize: 18, flexShrink: 0 }} />
                                )}
                                <Box sx={{ flex: 1, minWidth: 0 }}>
                                  <Typography variant="body2" sx={{ fontWeight: 500, color: '#1f2937', lineHeight: 1.2, wordBreak: 'break-word', fontSize: '0.875rem' }}>
                                    {testReport.name}
                                  </Typography>
                                  <Typography variant="caption" sx={{ color: '#6b7280', fontSize: '0.75rem', display: 'block', mt: 0.5 }}>
                                    {testReport.runtime}
                                  </Typography>
                                  {/* The stale-core warning used to live here. This whole Popover
                                      is unreachable: its `open` gate reads an anchor
                                      that nothing has assigned since 302ea59, so the warning never
                                      rendered. It now sits in the report dialog, which reviewers
                                      actually open. Do not add UI here without restoring a trigger. */}
                                </Box>
                                <Chip
                                  label={testReport.status}
                                  size="small"
                                  sx={{
                                    backgroundColor: testReport.status === 'passed' ? 'rgba(34, 197, 94, 0.1)' : 'rgba(107, 114, 128, 0.1)',
                                    color: testReport.status === 'passed' ? '#22c55e' : '#6b7280',
                                    borderRadius: '6px',
                                    fontWeight: 500,
                                    fontSize: '0.7rem',
                                    height: 20,
                                    border: `1px solid ${testReport.status === 'passed' ? 'rgba(34, 197, 94, 0.2)' : 'rgba(107, 114, 128, 0.2)'}`,
                                    textTransform: 'capitalize',
                                    flexShrink: 0
                                  }}
                                />
                              </Box>
                            ))}
                          </Stack>
                          <Box
                            onClick={() => {
                              setTestReportPopoverAnchorEl(null);
                              fetchDetailedTestReport();
                            }}
                            sx={{
                              display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 1,
                              mt: 2, p: 1.5,
                              backgroundColor: 'rgba(59, 130, 246, 0.1)',
                              border: '1px solid rgba(59, 130, 246, 0.3)',
                              borderRadius: '8px',
                              cursor: 'pointer',
                              transition: 'all 0.3s ease',
                              '&:hover': {
                                backgroundColor: 'rgba(59, 130, 246, 0.2)',
                                borderColor: 'rgba(59, 130, 246, 0.5)',
                                transform: 'translateY(-1px)',
                                boxShadow: '0 4px 12px rgba(59, 130, 246, 0.2)',
                              }
                            }}
                          >
                            <Typography variant="body2" sx={{ fontWeight: 500, color: '#3b82f6', fontSize: '0.875rem' }}>
                              View detailed test report
                            </Typography>
                          </Box>
                        </>
                      );
                    })()}
                  </Box>
                </Popover>
              </>
            )}

<Button
              onClick={handleViewSource}
              startIcon={<CodeIcon />}
              variant="outlined"
              size="medium"
              sx={{
                borderRadius: '12px',
                backgroundColor: 'rgba(255, 255, 255, 0.7)',
                backdropFilter: 'blur(8px)',
                border: '1px solid rgba(255, 255, 255, 0.5)',
                color: '#4b5563',
                fontWeight: 500,
                px: 3,
                py: 1.5,
                transition: 'all 0.3s ease',
                '&:hover': {
                  backgroundColor: 'rgba(255, 255, 255, 0.9)',
                  borderColor: 'rgba(59, 130, 246, 0.3)',
                  color: '#3b82f6',
                  transform: 'translateY(-2px)',
                  boxShadow: '0 4px 12px rgba(0, 0, 0, 0.1)',
                },
              }}
            >
              View Source
            </Button>
            {latestVersion && (
              <Chip 
                icon={<UpdateIcon />} 
                label={`Version: ${latestVersion.version}`}
                sx={{ 
                  ml: 2,
                  backgroundColor: 'rgba(255, 255, 255, 0.8)',
                  backdropFilter: 'blur(4px)',
                  border: '1px solid rgba(255, 255, 255, 0.5)',
                  borderRadius: '12px',
                  fontWeight: 500,
                }} 
              />
            )}
          </Box>

          {/* Fullscreen and Close Buttons - only show when model runner is active */}
          {showModelRunner && (
            <Stack direction="row" spacing={1}>
              <IconButton
                onClick={handleFullscreen}
                size="medium"
                sx={{
                  backgroundColor: 'rgba(59, 130, 246, 0.1)',
                  backdropFilter: 'blur(8px)',
                  border: '1px solid rgba(59, 130, 246, 0.2)',
                  borderRadius: '12px',
                  color: '#3b82f6',
                  transition: 'all 0.3s ease',
                  '&:hover': {
                    backgroundColor: 'rgba(59, 130, 246, 0.2)',
                    borderColor: 'rgba(59, 130, 246, 0.4)',
                    transform: 'scale(1.05)',
                    boxShadow: '0 4px 12px rgba(59, 130, 246, 0.2)',
                  },
                }}
                title={isFullscreen ? "Exit Fullscreen" : "Enter Fullscreen"}
              >
                {isFullscreen ? <FullscreenExitIcon /> : <FullscreenIcon />}
              </IconButton>
              <IconButton
                onClick={handleCloseModelRunner}
                size="medium"
                sx={{
                  backgroundColor: 'rgba(239, 68, 68, 0.1)',
                  backdropFilter: 'blur(8px)',
                  border: '1px solid rgba(239, 68, 68, 0.2)',
                  borderRadius: '12px',
                  color: '#dc2626',
                  transition: 'all 0.3s ease',
                  '&:hover': {
                    backgroundColor: 'rgba(239, 68, 68, 0.2)',
                    borderColor: 'rgba(239, 68, 68, 0.4)',
                    transform: 'scale(1.05)',
                    boxShadow: '0 4px 12px rgba(239, 68, 68, 0.2)',
                  },
                }}
                title="Close Model Runner"
              >
                <CloseIcon />
              </IconButton>
            </Stack>
          )}
        </Box>

        {/* Model Runner Section - wrap both controls and visualization */}
        <Box 
          ref={fullscreenContainerRef}
          sx={{ 
            // Fullscreen styles
            ...(isFullscreen && {
              position: 'fixed',
              top: 0,
              left: 0,
              width: '100vw',
              height: '100vh',
              zIndex: 9999,
              backgroundColor: '#ffffff',
              padding: 2,
              overflow: 'auto',
              display: 'flex',
              flexDirection: 'column',
            })
          }}
        >
          {/* Fullscreen Header - only show in fullscreen mode */}
          {isFullscreen && selectedResource?.manifest?.type === 'model' && showModelRunner && (
            <Box 
              sx={{ 
                display: 'flex',
                alignItems: 'center',
                gap: 2,
                mb: 3,
                pb: 2,
                borderBottom: '1px solid rgba(229, 231, 235, 0.8)',
                backgroundColor: 'rgba(249, 250, 251, 0.5)',
                borderRadius: '12px',
                padding: '16px 24px',
                backdropFilter: 'blur(8px)',
              }}
            >
              <img 
                src="/static/img/bioimage-io-icon-small.svg" 
                alt="BioImage.IO"
                style={{
                  height: '40px',
                  width: '40px',
                }}
              />
              <Box>
                <Typography 
                  variant="h5" 
                  sx={{ 
                    fontWeight: 600,
                    color: '#1f2937',
                    lineHeight: 1.2,
                  }}
                >
                  Model Test Run
                </Typography>
                <Typography 
                  variant="body1" 
                  sx={{ 
                    color: '#6b7280',
                    fontFamily: 'monospace',
                    fontSize: '0.9rem',
                  }}
                >
                  {selectedResource.id.split('/').pop()}
                </Typography>
              </Box>
            </Box>
          )}

          {/* Start fetching the runner's image viewer while the record is being read, so the
              first Open does not pay the whole cold boot. Measured at 1.5 Mbit/s: Run unlocks
              93.5 s after Open on a cold cache and 13.7 s on a warm one. Unmounts itself once
              the real runner window exists. */}
          <ImageJPrefetch
            isModel={selectedResource?.manifest?.type === 'model'}
            canRun={canTestRun}
            isLoggedIn={isLoggedIn}
            runnerAlreadyOpen={viewerWindowReady}
          />

          {/* Model Runner Controls Row (only show when active) */}
          {/* Mounted once opened (runnerMounted) and hidden via display when
              closed, so the ImageJ window stays warm. Only its visibility
              tracks showModelRunner. */}
          {selectedResource?.manifest?.type === 'model' && runnerMounted && (
            <Box
              ref={runnerPanelRef}
              sx={{
                mt: isFullscreen ? 0 : { xs: 1, sm: 2, md: 3 },
                display: showModelRunner ? undefined : 'none',
                scrollMarginTop: '76px', // the site header, and a little air
              }}
            >
              <ModelRunner
                artifactId={selectedResource.id}
                isStaged={isStaged}
                isDisabled={false}
                onRunStateChange={setShowModelRunner}
                onViewerReady={() => setViewerWindowReady(true)}
                createContainerCallback={createModelRunnerContainer}
                className="w-full"
                modelUrl={`${HYPHA_SERVER_URL}/bioimage-io/artifacts/${selectedResource.id.split("/").pop()}/create-zip-file${version && version !== 'latest' ? `?version=${version}` : ''}`}
              />
            </Box>
          )}

          {/* Cover Image Section or Model Runner Container */}
        {selectedResource.manifest.covers && selectedResource.manifest.covers.length > 0 && (
          <Box 
            ref={runnerCardRef}
            sx={{ 
              position: 'relative',
              width: '100%',
              mt: "2px",
              mb: { xs: 1, sm: 2, md: 3 },
              borderRadius: { xs: '8px', sm: '12px', md: '16px' },
              overflow: 'hidden',
              backgroundColor: 'rgba(249, 250, 251, 0.8)',
              backdropFilter: 'blur(4px)',
              border: showModelRunner ? '2px solid #3b82f6' : '1px solid rgba(255, 255, 255, 0.5)',
              transition: 'all 0.3s ease-in-out',
            }}
            data-cover-container="true"
            className="runner-card"
          >
            {/* Outside the frame, because a touch on the frame never reaches this page. */}
            {showModelRunner && (
              <div className="runner-sides" role="group" aria-label="Side of the image viewer that is shown">
                {(['left', 'right'] as const).map((side) => (
                  <button
                    key={side}
                    type="button"
                    aria-pressed={runnerSide === side}
                    onClick={() => setRunnerSide(side)}
                    className={`flex-1 py-2 text-sm font-medium ${
                      runnerSide === side ? 'bg-blue-600 text-white' : 'bg-white text-gray-700'
                    }`}
                  >
                    {side === 'left' ? 'Left side' : 'Right side'}
                  </button>
                ))}
              </div>
            )}
            {/* Image/Model Runner Section */}
            <Box
              sx={{
                position: 'relative',
                width: '100%',
                height: isFullscreen ? 'calc(100vh - 300px)' : containerHeight,
                // The runner's menu bar lives in a cross-origin frame and cannot be reflowed from
                // here, so on a narrow phone the host is given a minimum width (below) and the
                // buttons above choose which side of it is shown. Clipped and not scrolled: the
                // frame scrolled this box by itself. See runnerLayout.ts for the measurements.
                overflow: 'clip',
              }}
            >
              {/* Keep the runner container mounted once opened (runnerMounted)
                  and only toggle its visibility, so the warm ImageJ window is
                  never reparented or removed (which would reboot CheerpJ). It is
                  created while visible on first open, so the iframe never inits
                  into a zero-size hidden host. */}
              {runnerMounted && (
                <div
                  ref={modelContainerRef}
                  id={currentContainerId || "model-container"}
                  style={{
                    width: '100%',
                    // A floor, not a width: above it the host still fills the card, so a desktop
                    // is unchanged. Below it the buttons above move it.
                    minWidth: `${RUNNER_MIN_WIDTH_PX}px`,
                    position: 'relative',
                    left: runnerHostOffset(runnerSide),
                    height: '100%',
                    display: showModelRunner ? 'block' : 'none'
                  }}
                />
              )}
              {!showModelRunner && (
                <>
                  <img
                    src={resolveHyphaUrl(selectedResource.manifest.covers[currentImageIndex], selectedResource.id)}
                    alt={`Cover ${currentImageIndex + 1}`}
                    style={{
                      width: '100%',
                      height: '100%',
                      objectFit: 'contain',
                      borderRadius: '12px'
                    }}
                  />
                  {selectedResource.manifest.covers.length > 1 && (
                    <>
                      <IconButton
                        onClick={previousImage}
                        sx={{
                          position: 'absolute',
                          left: 12,
                          top: '50%',
                          transform: 'translateY(-50%)',
                          backgroundColor: 'rgba(255, 255, 255, 0.9)',
                          backdropFilter: 'blur(8px)',
                          border: '1px solid rgba(255, 255, 255, 0.5)',
                          borderRadius: '12px',
                          transition: 'all 0.3s ease',
                          '&:hover': {
                            backgroundColor: 'rgba(255, 255, 255, 0.95)',
                            borderColor: 'rgba(59, 130, 246, 0.3)',
                            transform: 'translateY(-50%) scale(1.05)',
                          }
                        }}
                      >
                        <NavigateBeforeIcon />
                      </IconButton>
                      <IconButton
                        onClick={nextImage}
                        sx={{
                          position: 'absolute',
                          right: 12,
                          top: '50%',
                          transform: 'translateY(-50%)',
                          backgroundColor: 'rgba(255, 255, 255, 0.9)',
                          backdropFilter: 'blur(8px)',
                          border: '1px solid rgba(255, 255, 255, 0.5)',
                          borderRadius: '12px',
                          transition: 'all 0.3s ease',
                          '&:hover': {
                            backgroundColor: 'rgba(255, 255, 255, 0.95)',
                            borderColor: 'rgba(59, 130, 246, 0.3)',
                            transform: 'translateY(-50%) scale(1.05)',
                          }
                        }}
                      >
                        <NavigateNextIcon />
                      </IconButton>
                      <Box
                        sx={{
                          position: 'absolute',
                          bottom: 12,
                          left: '50%',
                          transform: 'translateX(-50%)',
                          backgroundColor: 'rgba(0, 0, 0, 0.7)',
                          backdropFilter: 'blur(8px)',
                          color: 'white',
                          padding: '6px 12px',
                          borderRadius: '12px',
                          fontSize: '0.875rem',
                          fontWeight: 500,
                        }}
                      >
                        {currentImageIndex + 1} / {selectedResource.manifest.covers.length}
                      </Box>
                    </>
                  )}
                </>
              )}
            </Box>
          </Box>
        )}
      </Box>


      </Box>

      

      <Grid container spacing={{ xs: 1, sm: 2, md: 3 }}>
        {/* Left Column - Documentation */}
        <Grid item xs={12} md={8}>
          {documentationFailure && (
            <Card
              sx={{
                mb: { xs: 1, sm: 2, md: 3 },
                backgroundColor: 'rgba(255, 255, 255, 0.8)',
                border: '1px solid rgba(255, 255, 255, 0.5)',
                borderRadius: { xs: '8px', sm: '12px', md: '16px' },
                boxShadow: '0 4px 6px rgba(0, 0, 0, 0.05)',
              }}
            >
              <FileNotice
                title="The documentation could not be loaded"
                text={documentationFailure}
                onRetry={() => setDocumentationTry((n) => n + 1)}
                keepScroll
              />
            </Card>
          )}
          {/* Documentation Card */}
          {documentation && (
            <Card 
              sx={{ 
                mb: { xs: 1, sm: 2, md: 3 }, 
                height: '100%',
                backgroundColor: 'rgba(255, 255, 255, 0.8)',
                backdropFilter: 'blur(8px)',
                border: '1px solid rgba(255, 255, 255, 0.5)',
                borderRadius: { xs: '8px', sm: '12px', md: '16px' },
                boxShadow: '0 4px 6px rgba(0, 0, 0, 0.05)',
              }}
            >
              <CardContent sx={{ p: 0 }}>
                <Box 
                  sx={{ 
                    padding: { xs: '12px', sm: '16px', md: '32px' },
                    '& pre': {
                      maxWidth: '100%',
                      overflow: 'auto',
                      backgroundColor: 'rgba(249, 250, 251, 0.8)',
                      borderRadius: '12px',
                      border: '1px solid rgba(255, 255, 255, 0.5)',
                    },
                    '& img': {
                      maxWidth: '100%',
                      height: 'auto',
                      borderRadius: '12px',
                    },
                    '& code': {
                      backgroundColor: 'rgba(249, 250, 251, 0.8)',
                      padding: '2px 6px',
                      borderRadius: '6px',
                      border: '1px solid rgba(255, 255, 255, 0.5)',
                    }
                  }}
                >
                  <ReactMarkdown 
                    className="markdown-body"
                    remarkPlugins={[remarkGfm]}
                  >
                    {documentation}
                  </ReactMarkdown>
                </Box>
              </CardContent>
            </Card>
          )}
        </Grid>

        {/* Right Column */}
        <Grid item xs={12} md={4}>

          {/* Authors Card - Moved from left column */}
          <Card 
            sx={{ 
              mb: { xs: 1, sm: 2, md: 3 },
              backgroundColor: 'rgba(255, 255, 255, 0.8)',
              backdropFilter: 'blur(8px)',
              border: '1px solid rgba(255, 255, 255, 0.5)',
              borderRadius: { xs: '8px', sm: '12px', md: '16px' },
              boxShadow: '0 4px 6px rgba(0, 0, 0, 0.05)',
            }}
          >
            <CardContent sx={{ p: { xs: 1, sm: 1.5, md: 2 } }}>
              <Typography variant="h6" gutterBottom sx={{ fontWeight: 300, color: '#1f2937' }}>
                <PersonIcon sx={{ mr: 1, verticalAlign: 'middle' }} />
                Authors
              </Typography>
              {manifest.authors?.map((author, index) => (
                <Box key={index} sx={{ mb: 2 }}>
                  <Typography variant="subtitle1" sx={{ fontWeight: 500, color: '#1f2937' }}>
                    {author.name}
                  </Typography>
                  {author.orcid && (
                    <Link 
                      href={`https://orcid.org/${author.orcid}`}
                      target="_blank"
                      sx={{ 
                        display: 'inline-block',
                        fontSize: '0.875rem',
                        mb: 0.5,
                        color: '#3b82f6',
                        textDecoration: 'none',
                        '&:hover': {
                          textDecoration: 'underline',
                        }
                      }}
                    >
                      ORCID: {author.orcid}
                    </Link>
                  )}
                  {author.affiliation && (
                    <Typography variant="body2" color="text.secondary" sx={{ color: '#6b7280' }}>
                      <SchoolIcon sx={{ fontSize: 'small', mr: 0.5, verticalAlign: 'middle' }} />
                      {author.affiliation}
                    </Typography>
                  )}
                  {index < (manifest.authors?.length || 0) - 1 && <Divider sx={{ my: 2, borderColor: 'rgba(255, 255, 255, 0.5)' }} />}
                </Box>
              ))}
            </CardContent>
          </Card>

          {/* Files Card - Always show for all artifact types */}
          <ArtifactFiles artifactId={selectedResource.id} artifactInfo={selectedResource} version={version} />

          {/* Compatibilities Card - Only show for models */}
          {selectedResource?.manifest?.type === 'model' && (
            <Card
              sx={{
                mb: { xs: 1, sm: 2, md: 3 },
                backgroundColor: 'rgba(255, 255, 255, 0.8)',
                backdropFilter: 'blur(8px)',
                border: '1px solid rgba(255, 255, 255, 0.5)',
                borderRadius: { xs: '8px', sm: '12px', md: '16px' },
                boxShadow: '0 4px 6px rgba(0, 0, 0, 0.05)',
              }}
            >
              <CardContent sx={{ p: { xs: 1, sm: 1.5, md: 2 } }}>
                <Box sx={{ display: 'flex', alignItems: 'center', gap: 2, mb: 2 }}>
                  <Typography variant="h6" sx={{ fontWeight: 300, color: '#1f2937' }}>
                    <DevicesIcon sx={{ mr: 1, verticalAlign: 'middle' }} />
                    Compatibilities
                  </Typography>
                </Box>

                {isLoadingCompatibility && (
                  <Box sx={{ display: 'flex', justifyContent: 'center', alignItems: 'center', p: 3 }}>
                    <CircularProgress size={24} />
                    <Typography variant="body2" sx={{ ml: 2, color: '#6b7280' }}>
                      Loading compatibility data...
                    </Typography>
                  </Box>
                )}

                {!isLoadingCompatibility && (
                  <Stack spacing={0.75}>
                    {/* BioEngine is sourced independently from the test-reports
                        collection, so it renders here regardless of whether the
                        collection-CI compatibility summary exists yet. Partner-tool
                        rows come from that summary and may lag for new models. */}
                    {(() => {
                      // Sort software entries: bioimageio.core first, then bioengine (if exists), then rest alphabetically
                      const softwareEntries = Object.entries(compatibilityData?.tests || {});
                      const sortedEntries = softwareEntries.sort(([nameA], [nameB]) => {
                        const isBioImageCoreA = nameA.toLowerCase().includes('bioimageio.core') || nameA.toLowerCase().includes('bioimage.io');
                        const isBioImageCoreB = nameB.toLowerCase().includes('bioimageio.core') || nameB.toLowerCase().includes('bioimage.io');
                        
                        // bioimageio.core always first
                        if (isBioImageCoreA && !isBioImageCoreB) return -1;
                        if (!isBioImageCoreA && isBioImageCoreB) return 1;
                        
                        // Then alphabetically for the rest
                        return nameA.localeCompare(nameB);
                      });
                      
                      // Create array to hold all entries including bioengine
                      const allEntries: Array<{ type: 'software' | 'bioengine', name: string, data: any }> = [];
                      
                      // Add entries in order: bioimageio.core first, then bioengine, then rest
                      const bioimageCoreEntry = sortedEntries.find(([name]) => 
                        name.toLowerCase().includes('bioimageio.core') || name.toLowerCase().includes('bioimage.io')
                      );
                      const otherEntries = sortedEntries.filter(([name]) => 
                        !(name.toLowerCase().includes('bioimageio.core') || name.toLowerCase().includes('bioimage.io'))
                      );
                      
                      if (bioimageCoreEntry) {
                        allEntries.push({ type: 'software', name: bioimageCoreEntry[0], data: bioimageCoreEntry[1] });
                      }
                      
                      // Always list bioengine after bioimageio.core. The result
                      // chip is only rendered when a test report exists in the
                      // test-reports collection (data may be null otherwise).
                      allEntries.push({ type: 'bioengine', name: 'bioengine', data: testReportData });
                      
                      // Add remaining entries
                      otherEntries.forEach(([name, data]) => {
                        allEntries.push({ type: 'software', name, data });
                      });
                      
                      return (
                        <>
                          {allEntries.map((entry, index) => {
                            if (entry.type === 'bioengine') {
                              // The bioengine row is always listed; the result
                              // chip + pass/fail icon only appear when a test
                              // report exists in the test-reports collection.
                              const hasReport = !!entry.data;
                              const bioimageioCoreVersion = entry.data?.env?.find(
                                (pkg: any[]) => pkg[0] === 'bioimageio.core'
                              )?.[1] || 'unknown';

                              const isPassed = entry.data?.status === 'passed';
                              // A pass earned only inside the model's own declared conda
                              // environment is a QUALIFIED pass: the model is not compatible
                              // with the standard model-runner environment. Mark it here so the
                              // distinction is visible without opening the detailed report.
                              // Colour token matches TestDetailsDialog's custom-environment chip.
                              const isCustomEnvPass =
                                isPassed && entry.data?.test_environment === 'custom';
                              
                              return (
                                <>
                                  <Box
                                    key="bioengine"
                                    sx={{
                                      display: 'flex',
                                      alignItems: 'center',
                                      gap: 0.75,
                                      p: 1,
                                      backgroundColor: 'rgba(255, 255, 255, 0.6)',
                                      backdropFilter: 'blur(4px)',
                                      border: '1px solid rgba(255, 255, 255, 0.7)',
                                      borderRadius: '10px',
                                      transition: 'all 0.3s ease',
                                      '&:hover': {
                                        backgroundColor: 'rgba(255, 255, 255, 0.8)',
                                      }
                                    }}
                                  >
                                    {!hasReport ? (
                                      <RadioButtonUncheckedIcon
                                        sx={{
                                          color: '#9ca3af',
                                          fontSize: 20,
                                          flexShrink: 0
                                        }}
                                      />
                                    ) : isPassed ? (
                                      <CheckCircleIcon
                                        sx={{
                                          color: '#22c55e',
                                          fontSize: 20,
                                          flexShrink: 0
                                        }}
                                      />
                                    ) : (
                                      <CancelIcon
                                        sx={{
                                          color: '#ef4444',
                                          fontSize: 20,
                                          flexShrink: 0
                                        }}
                                      />
                                    )}
                                    {/* Always show the BioEngine logo. partnerIcons is only
                                        populated when the collection-CI compatibility summary
                                        loads, so fall back to the static asset when it's absent
                                        (e.g. a newly published model with no summary yet). */}
                                    <Box
                                      component="img"
                                      src={partnerIcons.get('bioengine') || '/static/img/bioengine-icon.svg'}
                                      alt="bioengine"
                                      sx={{
                                        width: 20,
                                        height: 20,
                                        objectFit: 'contain',
                                        flexShrink: 0,
                                      }}
                                      onError={(e) => {
                                        const img = e.target as HTMLImageElement;
                                        img.style.display = 'none';
                                      }}
                                    />
                                    <Link
                                      href={getSoftwareDocsUrl('bioengine')}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      onClick={(e) => e.stopPropagation()}
                                      underline="hover"
                                      sx={{
                                        minWidth: '100px',
                                        fontWeight: 500,
                                        color: '#1f2937',
                                        fontFamily: 'monospace',
                                        fontSize: '0.875rem',
                                        display: 'inline-flex',
                                        alignItems: 'center',
                                        gap: 0.5,
                                        '&:hover': { color: '#3b82f6' },
                                      }}
                                    >
                                      bioengine
                                      <OpenInNewIcon sx={{ fontSize: 12, opacity: 0.5 }} />
                                    </Link>
                                    {hasReport ? (
                                      <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, flex: 1 }}>
                                        <Tooltip
                                          title={
                                            isCustomEnvPass
                                              ? 'Passed only inside this model\'s own declared environment, so it is not compatible with the standard model-runner environment. Click for the full report.'
                                              : 'Click for the full test report.'
                                          }
                                        >
                                          <Chip
                                            label={bioimageioCoreVersion}
                                            size="small"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              fetchDetailedTestReport();
                                            }}
                                            sx={{
                                              height: '20px',
                                              backgroundColor: isPassed ? 'rgba(34, 197, 94, 0.15)' : 'rgba(239, 68, 68, 0.15)',
                                              color: isPassed ? '#16a34a' : '#dc2626',
                                              borderRadius: '4px',
                                              fontWeight: 600,
                                              fontSize: '0.65rem',
                                              border: isCustomEnvPass
                                                ? '1.5px solid #f97316'
                                                : isPassed
                                                ? '1.5px solid #22c55e'
                                                : '1.5px solid #ef4444',
                                              cursor: 'pointer',
                                              transition: 'all 0.2s ease',
                                              '& .MuiChip-label': {
                                                px: 0.75,
                                                py: 0
                                              },
                                              '&:hover': {
                                                backgroundColor: isPassed ? 'rgba(34, 197, 94, 0.25)' : 'rgba(239, 68, 68, 0.25)',
                                                transform: 'scale(1.05)',
                                              }
                                            }}
                                          />
                                        </Tooltip>
                                      </Box>
                                    ) : (
                                      <Box sx={{ flex: 1 }}>
                                        <Typography
                                          variant="caption"
                                          sx={{ color: '#9ca3af', fontStyle: 'italic', fontSize: '0.7rem' }}
                                        >
                                          not tested
                                        </Typography>
                                      </Box>
                                    )}
                                  </Box>
                                  <Divider sx={{ my: 1, opacity: 0.3 }} />
                                </>
                              );
                            }
                            
                            // Render regular software entry
                            const softwareName = entry.name;
                            const versions = entry.data;
                          
                          // Check status across all versions
                          const versionEntries = Object.entries(versions);

                          // Green if the model passed on ANY tested version of this software.
                          const anyPassed = versionEntries.some(([_, versionData]: [string, any]) => versionData.status === 'passed');
                          const allNotApplicable = versionEntries.every(([_, versionData]: [string, any]) => versionData.status === 'not-applicable');

                          return (
                            <Box
                              key={softwareName}
                              sx={{
                                display: 'flex',
                                alignItems: 'center',
                                gap: 0.75,
                                p: 1,
                                backgroundColor: 'rgba(255, 255, 255, 0.6)',
                                backdropFilter: 'blur(4px)',
                                border: '1px solid rgba(255, 255, 255, 0.7)',
                                borderRadius: '10px',
                                transition: 'all 0.3s ease',
                                '&:hover': {
                                  backgroundColor: 'rgba(255, 255, 255, 0.8)',
                                }
                              }}
                            >
                              {/* Green whenever the model passes on ANY tested version
                                  of this software (previously this was orange unless the
                                  latest version also passed). Grey = not-applicable, red =
                                  no version passed. */}
                              {anyPassed ? (
                                <CheckCircleIcon
                                  sx={{
                                    color: '#22c55e',
                                    fontSize: 20,
                                    flexShrink: 0
                                  }}
                                />
                              ) : allNotApplicable ? (
                                <CancelIcon
                                  sx={{
                                    color: '#9ca3af',
                                    fontSize: 20,
                                    flexShrink: 0
                                  }}
                                />
                              ) : (
                                <CancelIcon
                                  sx={{
                                    color: '#ef4444',
                                    fontSize: 20,
                                    flexShrink: 0
                                  }}
                                />
                              )}
                              {partnerIcons.get(softwareName) && (
                                <Box
                                  component="img"
                                  src={partnerIcons.get(softwareName)}
                                  alt={softwareName}
                                  sx={{
                                    width: 20,
                                    height: 20,
                                    objectFit: 'contain',
                                    flexShrink: 0,
                                  }}
                                  onError={(e) => {
                                    const img = e.target as HTMLImageElement;
                                    img.style.display = 'none';
                                  }}
                                />
                              )}
                              {(() => {
                                const docsUrl = getSoftwareDocsUrl(softwareName);
                                return docsUrl ? (
                                  <Link
                                    href={docsUrl}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    onClick={(e) => e.stopPropagation()}
                                    underline="hover"
                                    sx={{
                                      minWidth: '100px',
                                      fontWeight: 500,
                                      color: '#1f2937',
                                      fontFamily: 'monospace',
                                      fontSize: '0.875rem',
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      gap: 0.5,
                                      '&:hover': { color: '#3b82f6' },
                                    }}
                                  >
                                    {softwareName}
                                    <OpenInNewIcon sx={{ fontSize: 12, opacity: 0.5 }} />
                                  </Link>
                                ) : (
                                  <Typography
                                    variant="body2"
                                    sx={{
                                      minWidth: '100px',
                                      fontWeight: 500,
                                      color: '#1f2937',
                                      fontFamily: 'monospace',
                                      fontSize: '0.875rem'
                                    }}
                                  >
                                    {softwareName}
                                  </Typography>
                                );
                              })()}
                              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 0.5, flex: 1 }}>
                                {[...Object.entries(versions)].sort((a, b) => {
                                  // Show newest version first (descending semantic version):
                                  // 0.10.4, 0.10.3, …, 0.9.6, 0.9.5.
                                  const parse = (v: string) => v.replace(/^v/, '').split('.').map(p => parseInt(p, 10) || 0);
                                  const av = parse(a[0]), bv = parse(b[0]);
                                  for (let i = 0; i < Math.max(av.length, bv.length); i++) {
                                    const d = (bv[i] || 0) - (av[i] || 0);
                                    if (d !== 0) return d;
                                  }
                                  return 0;
                                }).map(([version, versionData]: [string, any]) => {
                                  const isPassed = versionData.status === 'passed';
                                  const isNotApplicable = versionData.status === 'not-applicable';
                                  
                                  // Determine colors based on status
                                  const getChipColors = () => {
                                    if (isPassed) {
                                      return {
                                        bg: 'rgba(34, 197, 94, 0.15)',
                                        color: '#16a34a',
                                        border: '#22c55e',
                                        hoverBg: 'rgba(34, 197, 94, 0.25)'
                                      };
                                    } else if (isNotApplicable) {
                                      return {
                                        bg: 'rgba(156, 163, 175, 0.15)',
                                        color: '#6b7280',
                                        border: '#9ca3af',
                                        hoverBg: 'rgba(156, 163, 175, 0.25)'
                                      };
                                    } else {
                                      return {
                                        bg: 'rgba(239, 68, 68, 0.15)',
                                        color: '#dc2626',
                                        border: '#ef4444',
                                        hoverBg: 'rgba(239, 68, 68, 0.25)'
                                      };
                                    }
                                  };
                                  const chipColors = getChipColors();
                                  
                                  return (
                                    <Chip
                                      key={version}
                                      label={version}
                                      size="small"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        setSelectedCompatibilityTest({
                                          name: `${softwareName} ${version}`,
                                          data: versionData
                                        });
                                        setIsCompatibilityDialogOpen(true);
                                      }}
                                      sx={{
                                        height: '20px',
                                        backgroundColor: chipColors.bg,
                                        color: chipColors.color,
                                        borderRadius: '4px',
                                        fontWeight: 600,
                                        fontSize: '0.65rem',
                                        border: `1.5px solid ${chipColors.border}`,
                                        cursor: 'pointer',
                                        transition: 'all 0.2s ease',
                                        '& .MuiChip-label': {
                                          px: 0.75,
                                          py: 0
                                        },
                                        '&:hover': {
                                          backgroundColor: chipColors.hoverBg,
                                          transform: 'scale(1.05)',
                                        }
                                      }}
                                    />
                                  );
                                })}
                              </Box>
                            </Box>
                          );
                        })}
                      </>
                    )})()}
                    {(!compatibilityData?.tests || Object.keys(compatibilityData.tests).length === 0) && (
                      <Alert severity="info" sx={{ borderRadius: '12px', mt: 0.5 }}>
                        Partner-tool compatibility is still being generated for this version.
                      </Alert>
                    )}
                  </Stack>
                )}
              </CardContent>
            </Card>
          )}

          {/* Statistics Card - New */}
          <Card 
            sx={{ 
              mb: { xs: 1, sm: 2, md: 3 },
              backgroundColor: 'rgba(255, 255, 255, 0.8)',
              backdropFilter: 'blur(8px)',
              border: '1px solid rgba(255, 255, 255, 0.5)',
              borderRadius: { xs: '8px', sm: '12px', md: '16px' },
              boxShadow: '0 4px 6px rgba(0, 0, 0, 0.05)',
            }}
          >
            <CardContent sx={{ p: { xs: 1, sm: 1.5, md: 2 } }}>
              <Typography variant="h6" gutterBottom sx={{ fontWeight: 300, color: '#1f2937' }}>
                <BarChartIcon sx={{ mr: 1, verticalAlign: 'middle' }} />
                Statistics
              </Typography>
              <Stack spacing={1}>
                <Chip 
                  icon={<DownloadIcon />} 
                  label={`Downloads: ${selectedResource.download_count}`}
                  onClick={() => setShowDownloadInfo(!showDownloadInfo)}
                  sx={{ 
                    justifyContent: 'flex-start',
                    cursor: 'pointer',
                    backgroundColor: 'rgba(255, 255, 255, 0.7)',
                    backdropFilter: 'blur(4px)',
                    border: '1px solid rgba(255, 255, 255, 0.5)',
                    borderRadius: '12px',
                    fontWeight: 500,
                    transition: 'all 0.3s ease',
                    '&:hover': {
                      backgroundColor: 'rgba(59, 130, 246, 0.1)',
                      borderColor: 'rgba(59, 130, 246, 0.3)',
                      color: '#3b82f6',
                    }
                  }}
                />
                <Chip 
                  icon={<VisibilityIcon />} 
                  label={`Views: ${selectedResource.view_count}`}
                  sx={{ 
                    justifyContent: 'flex-start',
                    backgroundColor: 'rgba(255, 255, 255, 0.7)',
                    backdropFilter: 'blur(4px)',
                    border: '1px solid rgba(255, 255, 255, 0.5)',
                    borderRadius: '12px',
                    fontWeight: 500,
                  }}
                />
              </Stack>
              
              {showDownloadInfo && (
                <Box 
                  sx={{ 
                    mt: { xs: 1, sm: 2 }, 
                    p: { xs: 1, sm: 2, md: 3 }, 
                    backgroundColor: 'rgba(59, 130, 246, 0.05)', 
                    backdropFilter: 'blur(4px)',
                    border: '1px solid rgba(59, 130, 246, 0.1)',
                    borderRadius: { xs: '6px', sm: '8px', md: '12px' },
                  }}
                >
                  <Typography variant="body2" sx={{ mb: 1, fontWeight: 500, color: '#1f2937' }}>
                    How Download Count is Calculated:
                  </Typography>
                  <Typography variant="body2" sx={{ mb: 1, color: '#4b5563', lineHeight: 1.5 }}>
                    Each file has a download weight: manifest files have weight 0, model weight files have weight 1.0. 
                    When individual weight files are downloaded, the count increases by 1 per weight file. 
                    When the complete model package is downloaded as a zip file, the count increases by 1 only when the entire zip is successfully downloaded.
                  </Typography>
                  <Typography variant="body2" color="text.secondary" sx={{ color: '#6b7280' }}>
                    <strong>Note:</strong> Downloads with URL query parameter <code style={{ 
                      backgroundColor: 'rgba(255, 255, 255, 0.8)', 
                      padding: '2px 4px', 
                      borderRadius: '4px',
                      border: '1px solid rgba(255, 255, 255, 0.5)',
                    }}>silent=true</code> (e.g., CI scripts) do not increase the download count.
                  </Typography>
                </Box>
              )}
            </CardContent>
          </Card>

          {/* Citations Card */}
          {manifest.cite && manifest.cite.length > 0 && (
            <Card 
              sx={{ 
                mb: { xs: 1, sm: 2, md: 3 },
                backgroundColor: 'rgba(255, 255, 255, 0.8)',
                backdropFilter: 'blur(8px)',
                border: '1px solid rgba(255, 255, 255, 0.5)',
                borderRadius: { xs: '8px', sm: '12px', md: '16px' },
                boxShadow: '0 4px 6px rgba(0, 0, 0, 0.05)',
              }}
            >
              <CardContent sx={{ p: { xs: 1, sm: 1.5, md: 2 } }}>
                <Typography variant="h6" gutterBottom sx={{ fontWeight: 300, color: '#1f2937' }}>
                  <FormatQuoteIcon sx={{ mr: 1, verticalAlign: 'middle' }} />
                  Citations
                </Typography>
                <Stack spacing={2}>
                  {manifest.cite.map((citation, index) => (
                    <Box key={index}>
                      <Typography variant="body2" sx={{ mb: 1, color: '#4b5563', lineHeight: 1.5 }}>
                        {citation.text}
                      </Typography>
                      {citation.doi && (
                        <Link 
                          href={`https://doi.org/${citation.doi}`}
                          target="_blank"
                          sx={{ 
                            display: 'inline-block',
                            fontSize: '0.875rem',
                            color: '#3b82f6',
                            textDecoration: 'none',
                            '&:hover': {
                              textDecoration: 'underline',
                            }
                          }}
                        >
                          DOI: {citation.doi}
                        </Link>
                      )}
                    </Box>
                  ))}
                </Stack>
              </CardContent>
            </Card>
          )}

          {/* Add Versions Card here */}
          {selectedResource.versions && selectedResource.versions.length > 0 && (
            <Card 
              sx={{ 
                mb: { xs: 1, sm: 2, md: 3 },
                backgroundColor: 'rgba(255, 255, 255, 0.8)',
                backdropFilter: 'blur(8px)',
                border: '1px solid rgba(255, 255, 255, 0.5)',
                borderRadius: { xs: '8px', sm: '12px', md: '16px' },
                boxShadow: '0 4px 6px rgba(0, 0, 0, 0.05)',
              }}
            >
              <CardContent sx={{ p: { xs: 1, sm: 1.5, md: 2 } }}>
                <Typography variant="h6" gutterBottom sx={{ fontWeight: 300, color: '#1f2937' }}>
                  <UpdateIcon sx={{ mr: 1, verticalAlign: 'middle' }} />
                  Versions
                </Typography>
                <Stack spacing={2}>
                  {[...selectedResource.versions].reverse().map((version, index) => (
                    <Box key={version.version}>
                      <Box sx={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                        <RouterLink 
                          to={`/artifacts/${selectedResource.id.split('/').pop()}/${version.version}`}
                          style={{ textDecoration: 'none', color: 'inherit' }}
                        >
                          <Typography 
                            variant="subtitle2" 
                            sx={{ 
                              fontWeight: 500,
                              cursor: 'pointer',
                              color: '#3b82f6',
                              '&:hover': {
                                textDecoration: 'underline'
                              }
                            }}
                          >
                            {version.version}
                          </Typography>
                        </RouterLink>
                        {version.version === latestVersion?.version && (
                          <Chip 
                            label="Latest" 
                            color="primary" 
                            size="small" 
                            sx={{
                              backgroundColor: 'rgba(59, 130, 246, 0.1)',
                              color: '#3b82f6',
                              borderRadius: '8px',
                              fontWeight: 500,
                            }}
                          />
                        )}
                      </Box>
                      <Typography variant="caption" color="text.secondary">
                        {formatTimestamp(version.created_at)}
                      </Typography>
                      {version.comment && (
                        <Typography variant="body2" sx={{ mt: 0.5, color: '#4b5563' }}>
                          {version.comment}
                        </Typography>
                      )}
                      {index < selectedResource.versions.length - 1 && (
                        <Divider sx={{ my: 1.5, borderColor: 'rgba(255, 255, 255, 0.5)' }} />
                      )}
                    </Box>
                  ))}
                </Stack>
              </CardContent>
            </Card>
          )}

          {/* Tags Card */}
          <Card 
            sx={{ 
              mb: { xs: 1, sm: 2, md: 3 },
              backgroundColor: 'rgba(255, 255, 255, 0.8)',
              backdropFilter: 'blur(8px)',
              border: '1px solid rgba(255, 255, 255, 0.5)',
              borderRadius: { xs: '8px', sm: '12px', md: '16px' },
              boxShadow: '0 4px 6px rgba(0, 0, 0, 0.05)',
            }}
          >
            <CardContent sx={{ p: { xs: 1, sm: 1.5, md: 2 } }}>
              <Typography variant="h6" gutterBottom sx={{ fontWeight: 300, color: '#1f2937' }}>
                <LocalOfferIcon sx={{ mr: 1, verticalAlign: 'middle' }} />
                Tags
              </Typography>
              <Box sx={{ display: 'flex', flexWrap: 'wrap', gap: 1 }}>
                {manifest.tags?.map((tag, index) => (
                  <Chip 
                    key={index} 
                    label={tag} 
                    size="small"
                    sx={{
                      backgroundColor: 'rgba(249, 250, 251, 0.8)',
                      backdropFilter: 'blur(4px)',
                      border: '1px solid rgba(255, 255, 255, 0.5)',
                      borderRadius: '12px',
                      color: '#6b7280',
                      fontWeight: 500,
                      fontSize: '0.75rem',
                      '&:hover': {
                        backgroundColor: 'rgba(255, 255, 255, 0.9)',
                        borderColor: 'rgba(59, 130, 246, 0.3)',
                        color: '#3b82f6',
                      }
                    }}
                  />
                ))}
              </Box>
            </CardContent>
          </Card>

          {/* Links Card */}
          <Card 
            sx={{ 
              mb: { xs: 1, sm: 2, md: 3 },
              backgroundColor: 'rgba(255, 255, 255, 0.8)',
              backdropFilter: 'blur(8px)',
              border: '1px solid rgba(255, 255, 255, 0.5)',
              borderRadius: { xs: '8px', sm: '12px', md: '16px' },
              boxShadow: '0 4px 6px rgba(0, 0, 0, 0.05)',
            }}
          >
            <CardContent sx={{ p: { xs: 1, sm: 1.5, md: 2 } }}>
              <Typography variant="h6" gutterBottom sx={{ fontWeight: 300, color: '#1f2937' }}>
                <LinkIcon sx={{ mr: 1, verticalAlign: 'middle' }} />
                Links
              </Typography>
              <Stack spacing={1}>
                {manifest.git_repo && (
                  <Link 
                    href={manifest.git_repo} 
                    target="_blank"
                    sx={{
                      color: '#3b82f6',
                      textDecoration: 'none',
                      fontWeight: 500,
                      '&:hover': {
                        textDecoration: 'underline',
                      }
                    }}
                  >
                    GitHub Repository
                  </Link>
                )}
              </Stack>
            </CardContent>
          </Card>

          {/* License Card */}
          <Card
            sx={{
              backgroundColor: 'rgba(255, 255, 255, 0.8)',
              backdropFilter: 'blur(8px)',
              border: '1px solid rgba(255, 255, 255, 0.5)',
              borderRadius: { xs: '8px', sm: '12px', md: '16px' },
              boxShadow: '0 4px 6px rgba(0, 0, 0, 0.05)',
            }}
          >
            <CardContent sx={{ p: { xs: 1, sm: 1.5, md: 2 } }}>
              <Typography variant="h6" gutterBottom sx={{ fontWeight: 300, color: '#1f2937' }}>
                <GavelIcon sx={{ mr: 1, verticalAlign: 'middle' }} />
                License
              </Typography>
              {/* `license` is either an SPDX identifier or, since spec 0.5.11, a
                  FileDescr pointing at a custom license file. Render the
                  identifier as text and the file as a link to it, never the
                  raw descriptor: a bare object here throws and blanks the page. */}
              {manifest.license && typeof manifest.license !== 'string' ? (
                <Link
                  href={resolveHyphaUrl(manifest.license, selectedResource.id)}
                  target="_blank"
                  rel="noopener noreferrer"
                  sx={{ color: '#2563eb', fontWeight: 500, display: 'inline-flex', alignItems: 'center', gap: 0.5 }}
                >
                  {extractFilePath(manifest.license)}
                  <OpenInNewIcon sx={{ fontSize: 16 }} />
                </Link>
              ) : (
                <Typography variant="body1" sx={{ color: '#4b5563', fontWeight: 500 }}>
                  {manifest.license || 'Not specified'}
                </Typography>
              )}
            </CardContent>
          </Card>
        </Grid>
      </Grid>

      <Dialog
        open={isRdfDialogOpen}
        onClose={() => setIsRdfDialogOpen(false)}
        maxWidth="lg"
        fullWidth
      >
        <DialogTitle sx={{ m: 0, p: 2, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <Typography variant="h6">RDF Source</Typography>
          <IconButton
            onClick={() => setIsRdfDialogOpen(false)}
            aria-label="close"
            sx={{
              position: 'absolute',
              right: 8,
              top: 8,
            }}
          >
            <CloseIcon />
          </IconButton>
        </DialogTitle>
        <DialogContent dividers>
          <Box sx={{ height: '60vh' }}>
            {sourceFailure ? (
              <FileNotice title="The source could not be loaded" text={sourceFailure} onRetry={loadSource} />
            ) : (
              <Editor
                height="100%"
                defaultLanguage="yaml"
                value={rdfContent || ''}
                options={{
                  readOnly: true,
                  minimap: { enabled: true },
                  scrollBeyondLastLine: false,
                  fontSize: 14,
                }}
              />
            )}
          </Box>
        </DialogContent>
      </Dialog>

      <TestReportDialog
        open={isTestReportDialogOpen}
        onClose={() => setIsTestReportDialogOpen(false)}
        testReport={detailedTestReport}
        isLoading={isLoadingTestReport}
        rawErrorContent={rawErrorContent}
        isInvalidJson={isInvalidJson}
        /* publishedCoreVersion is only ever populated while
           viewing a staged report, so the staged-only gating is already in the
           state itself. Null comparand means no claim, not "current". */
        staleAgainstCoreVersion={(() => {
          const coreVer = (detailedTestReport as any)?.env?.find(
            (pkg: any[]) => pkg[0] === 'bioimageio.core'
          )?.[1];
          return coreVer && publishedCoreVersion && isOlderVersion(coreVer, publishedCoreVersion)
            ? publishedCoreVersion
            : null;
        })()}
      />

      {/* BioEngine Error Dialog */}
      <Dialog
        open={isBioengineErrorDialogOpen}
        onClose={() => setIsBioengineErrorDialogOpen(false)}
        maxWidth="md"
        fullWidth
      >
        <DialogTitle sx={{ m: 0, p: 2, display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <Typography variant="h6" sx={{ display: 'flex', alignItems: 'center', gap: 1 }}>
            {bioengineStatus?.needsOwnEnvironment ? (
              <InfoOutlinedIcon sx={{ color: '#3b82f6' }} />
            ) : (
              <CancelIcon sx={{ color: '#ef4444' }} />
            )}
            {bioengineStatus?.needsOwnEnvironment
              ? 'This model needs its own software environment'
              : 'BioEngine Test Run Failed'}
          </Typography>
          <IconButton
            onClick={() => setIsBioengineErrorDialogOpen(false)}
            aria-label="close"
          >
            <CloseIcon />
          </IconButton>
        </DialogTitle>
        <DialogContent dividers>
          {bioengineStatus?.needsOwnEnvironment && (
            <Typography variant="body2" sx={{ mb: 2, color: '#374151' }}>
              This model declares its own conda environment. The Run Model service runs every
              model in one shared environment, so it cannot serve this one. That is a limit of
              the service, not a problem with the model: the model was validated in its own
              environment and its test report shows the result.
            </Typography>
          )}
          <Box sx={{ p: 2, backgroundColor: '#f9fafb', borderRadius: 2 }}>
            <pre style={{ 
              whiteSpace: 'pre-wrap', 
              wordWrap: 'break-word',
              fontFamily: 'monospace',
              fontSize: '0.875rem',
              color: '#374151',
              margin: 0,
              maxHeight: '60vh',
              overflow: 'auto'
            }}>
              {bioengineStatus?.message || 'No error message available.'}
            </pre>
          </Box>
        </DialogContent>
      </Dialog>

      {/* Compatibility Details Dialog */}
      <TestDetailsDialog
        open={isCompatibilityDialogOpen}
        onClose={() => setIsCompatibilityDialogOpen(false)}
        data={selectedCompatibilityTest?.data || null}
        isLoading={false}
        type="compatibility"
        partnerName={selectedCompatibilityTest?.name.split(' ')[0] || ''}
        partnerVersion={selectedCompatibilityTest?.name.split(' ').slice(1).join(' ') || ''}
      />

      </Box>
      </div>
    </div>
  );
};

export default ArtifactDetails;