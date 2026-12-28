import React, { useEffect, useMemo, useRef, useState } from 'react';
import ErrorDialog from '../ErrorDialog';
import {
  LOG_TAIL_MIN,
  N_PREVIOUS_MIN,
  countInputValue,
  readCountInput,
  shouldCommitDraft,
} from './logControlBounds';
import {
  AUTOSCALING_TARGET_KEY,
  MAX_REPLICAS_MIN,
  MIN_REPLICAS_MIN,
  NUM_REPLICAS_MIN,
  TARGET_FLOOR_EXCLUSIVE,
  TARGET_STEP,
  readFloatInput,
  readIntInput,
  shouldCommitFloatDraft,
} from './scalingBounds';

interface AppDeploymentsStatusDialogProps {
  isOpen: boolean;
  onClose: () => void;
  applicationId: string;
  initialStatus?: any;
  fetchApplicationStatus: (params: {
    application_ids?: string[];
    logs_tail?: number;
    n_previous_replica?: number;
  }) => Promise<any>;
  // {node_id -> "Head Node (short_hex)" | "Worker Node N (short_hex)"} +
  // {"__role__:<node_id>" -> "Head Node" | "Worker Node N"}.
  // Numbering matches the cluster-resources view's worker numbering.
  nodeLabels?: Record<string, string>;
  // When present + bioengine_version >= 0.11.6 the dialog renders an inline
  // scaling editor that calls deploy_app({application_id, artifact_id,
  // scaling}) to roll new replica counts. Omitted when the parent doesn't
  // know how to perform the update (read-only contexts).
  updateAppScaling?: (params: {
    application_id: string;
    artifact_id: string;
    scaling: Record<string, any>;
  }) => Promise<void>;
  bioengineVersion?: string;
  // Worker undeploy / cancel-deployment handler. When present the dialog
  // renders an Undeploy button in the header (with an inline confirm step
  // to avoid accidental deletion). When omitted, undeploy is disabled —
  // e.g. for read-only viewers.
  onUndeploy?: (applicationId: string) => void;
  // True while the parent has a stop_app call in flight for this app —
  // used to show a spinner on the undeploy button and prevent re-clicks.
  isUndeploying?: boolean;
  // The currently-connected worker's Hypha client_id (from
  // worker.get_status().client_id). Used to detect the recovered-app
  // worker mismatch case surfaced by BioEngine 0.11.18+ — when it
  // differs from status.deployed_by_worker_client_id the app was
  // adopted from a previous worker and the ProxyDeployment's service
  // URL may not survive a Ray Serve restart.
  workerClientId?: string;
}

// Per-deployment form state. Two mutually-exclusive modes mirror the
// worker's scaling validator (manager.py:2086-2097): either a fixed
// num_replicas, or an autoscaling_config bag with min/max + the (optional)
// Ray Serve tuning knobs we expose. Storing both inactive sides lets the
// user toggle the switch without losing partially-entered values.
type DeploymentScalingState = {
  mode: 'fixed' | 'autoscale';
  num_replicas: number;
  min_replicas: number;
  max_replicas: number;
  target: number;
  upscale_delay_s: number | null;
  downscale_delay_s: number | null;
};

// The four numeric scaling fields a user types into, and so the four that need
// a draft string alongside the committed number. The two delay knobs are not
// here: they are nullable and already render an empty box as empty, because
// `null` is a legitimate value for them ("auto") rather than a missing one.
type ScalingDraftField = 'num_replicas' | 'min_replicas' | 'max_replicas' | 'target';
type ScalingDrafts = Record<string, Partial<Record<ScalingDraftField, string>>>;

const DEFAULT_AUTOSCALE: Pick<
  DeploymentScalingState,
  'min_replicas' | 'max_replicas' | 'target' | 'upscale_delay_s' | 'downscale_delay_s'
> = {
  min_replicas: 1,
  max_replicas: 2,
  target: 2,
  upscale_delay_s: null,
  downscale_delay_s: null,
};

// Translate a scaling-map entry into the form's state shape. Missing
// entries default to a fixed 1 replica (matches Ray Serve's default and
// the worker's "classes not in the map run at 1 fixed replica" contract).
const entryToState = (entry?: any): DeploymentScalingState => {
  if (entry && typeof entry === 'object') {
    const ascRaw = entry.autoscaling_config;
    if (ascRaw && typeof ascRaw === 'object') {
      return {
        mode: 'autoscale',
        num_replicas: 1,
        min_replicas: typeof ascRaw.min_replicas === 'number' ? ascRaw.min_replicas : DEFAULT_AUTOSCALE.min_replicas,
        max_replicas: typeof ascRaw.max_replicas === 'number' ? ascRaw.max_replicas : DEFAULT_AUTOSCALE.max_replicas,
        // Read the live key first, then the name Ray retired, so a config
        // written by an older build still shows its real target rather than
        // silently reverting to the default. Only the live key is ever WRITTEN.
        target: typeof ascRaw[AUTOSCALING_TARGET_KEY] === 'number'
          ? ascRaw[AUTOSCALING_TARGET_KEY]
          : typeof ascRaw.target_num_ongoing_requests_per_replica === 'number'
            ? ascRaw.target_num_ongoing_requests_per_replica
            : DEFAULT_AUTOSCALE.target,
        upscale_delay_s: typeof ascRaw.upscale_delay_s === 'number' ? ascRaw.upscale_delay_s : null,
        downscale_delay_s: typeof ascRaw.downscale_delay_s === 'number' ? ascRaw.downscale_delay_s : null,
      };
    }
    if (typeof entry.num_replicas === 'number') {
      return {
        mode: 'fixed',
        num_replicas: entry.num_replicas,
        ...DEFAULT_AUTOSCALE,
      };
    }
  }
  return { mode: 'fixed', num_replicas: 1, ...DEFAULT_AUTOSCALE };
};

// Translate a form state back into the wire shape the worker validates.
const stateToEntry = (state: DeploymentScalingState): Record<string, any> => {
  if (state.mode === 'fixed') {
    return { num_replicas: state.num_replicas };
  }
  const asc: Record<string, any> = {
    min_replicas: state.min_replicas,
    max_replicas: state.max_replicas,
    [AUTOSCALING_TARGET_KEY]: state.target,
  };
  if (state.upscale_delay_s !== null && state.upscale_delay_s !== undefined) {
    asc.upscale_delay_s = state.upscale_delay_s;
  }
  if (state.downscale_delay_s !== null && state.downscale_delay_s !== undefined) {
    asc.downscale_delay_s = state.downscale_delay_s;
  }
  return { autoscaling_config: asc };
};

const meetsVersion = (actual: string | undefined, required: string): boolean => {
  if (!actual) return false;
  const parse = (v: string): number[] =>
    v
      .split('.')
      .map(part => parseInt(part.replace(/[^0-9].*$/, ''), 10))
      .map(n => (Number.isFinite(n) ? n : 0));
  const a = parse(actual);
  const r = parse(required);
  const len = Math.max(a.length, r.length);
  for (let i = 0; i < len; i += 1) {
    const av = a[i] ?? 0;
    const rv = r[i] ?? 0;
    if (av > rv) return true;
    if (av < rv) return false;
  }
  return true;
};

/**
 * Whether a value in the `logs` map is a replica's stream record.
 *
 * Everything the worker means as a replica is an object with `stdout` and
 * `stderr`; the two things it sends through the same map that are NOT replicas
 * are a string (the retrieval error) and a number (a count). Arrays are
 * excluded because `typeof [] === 'object'` and a list of lines in that
 * position would be a shape nobody has produced.
 */
const isReplicaRecord = (value: unknown): boolean =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const AppDeploymentsStatusDialog: React.FC<AppDeploymentsStatusDialogProps> = ({
  isOpen,
  onClose,
  applicationId,
  initialStatus,
  fetchApplicationStatus,
  nodeLabels,
  updateAppScaling,
  bioengineVersion,
  onUndeploy,
  isUndeploying,
  workerClientId,
}) => {
  // Format a replica's node placement using the cluster-view-consistent
  // role label, plus the replica's own node_instance_id when available
  // (e.g. "Worker Node 2 (raycluster-kuberay-worker-workergroup-d7rwg)"),
  // falling back to the short hex prefix label from nodeLabels.
  const formatReplicaNode = (replica: any): string | null => {
    const nodeId: string | undefined = replica?.node_id;
    if (!nodeId) return null;
    const role = nodeLabels?.[`__role__:${nodeId}`];
    const instanceId: string | undefined = replica?.node_instance_id;
    if (role && instanceId && instanceId.trim()) return `${role} (${instanceId})`;
    if (nodeLabels?.[nodeId]) return nodeLabels[nodeId];
    if (instanceId && instanceId.trim()) return instanceId;
    return nodeId.slice(0, 8);
  };

  // Tailwind classes for the replica-state badge tint. Diagnostics use:
  // healthy/RUNNING reads cool (indigo), in-flight states read warm (amber),
  // terminal failure reads red, otherwise neutral gray. Unknown / empty
  // states fall through to neutral so the badge still renders.
  const stateClasses = (state?: string): string => {
    switch (state) {
      case 'RUNNING':
        return 'bg-indigo-50 text-indigo-700 border-indigo-200';
      case 'STARTING':
      case 'UPDATING':
      case 'PENDING_ALLOCATION':
      case 'RECOVERING':
        return 'bg-amber-50 text-amber-700 border-amber-200';
      case 'DEPLOY_FAILED':
      case 'FAILED':
        return 'bg-red-50 text-red-700 border-red-200';
      case 'STOPPING':
      case 'STOPPED':
        return 'bg-gray-100 text-gray-600 border-gray-300';
      default:
        return 'bg-gray-50 text-gray-600 border-gray-200';
    }
  };

  // Palette for the header info badges (token expiry, recovered-app).
  // Escalates warm → red as the token approaches expiry, and stays quiet
  // slate for the "recovered but same worker" info variant so it doesn't
  // read as an alarm.
  const badgeToneClass = (tone: 'info' | 'amber' | 'orange' | 'red'): string => {
    switch (tone) {
      case 'red':    return 'bg-red-50 text-red-700 border-red-200';
      case 'orange': return 'bg-orange-50 text-orange-700 border-orange-200';
      case 'amber':  return 'bg-amber-50 text-amber-700 border-amber-200';
      case 'info':
      default:       return 'bg-slate-50 text-slate-600 border-slate-200';
    }
  };

  // Top-level status state. The dialog seeds from `initialStatus` (the app
  // status snapshot the parent already loaded), then refreshes on demand.
  // Per-deployment log refetches mutate the `deployments` slice of this
  // object so other deployments retain their last-loaded log buffer.
  const [status, setStatus] = useState<any>(initialStatus || null);
  const [loading, setLoading] = useState(false);
  const [hasLoaded, setHasLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Header-badge ticker. The token-expiry countdown depends on wall-clock
  // time, so this ticks once a minute while the dialog is open to keep the
  // badge honest for viewers who leave it open across a threshold boundary
  // (e.g. crossing from "days" to "hours"). The 60s cadence is enough
  // resolution for a countdown that only appears in the last 7 days.
  const [nowSeconds, setNowSeconds] = useState<number>(() => Date.now() / 1000);
  useEffect(() => {
    if (!isOpen) return;
    const timer = setInterval(() => setNowSeconds(Date.now() / 1000), 60_000);
    return () => clearInterval(timer);
  }, [isOpen]);

  // Token-expiry badge. `null` when the fields are missing (legacy apps
  // deployed by workers older than BioEngine 0.11.18) or when the token
  // still has more than 7 days of headroom — we only surface a badge when
  // the user might want to redeploy soon.
  const tokenExpiryBadge = useMemo<{ tone: 'amber' | 'orange' | 'red'; label: string; tooltip: string } | null>(() => {
    const issuedAt = status?.proxy_service_token_issued_at;
    const ttl = status?.proxy_service_token_ttl_seconds;
    if (typeof issuedAt !== 'number' || typeof ttl !== 'number') return null;
    const expiresAt = issuedAt + ttl;
    const remaining = expiresAt - nowSeconds;
    if (remaining > 7 * 86400) return null;
    if (remaining <= 0) {
      return {
        tone: 'red',
        label: 'Token expired',
        tooltip: 'The ProxyDeployment cannot refresh its Hypha connection. Redeploy to mint a fresh token.',
      };
    }
    if (remaining <= 3600) {
      const minutes = Math.max(1, Math.floor(remaining / 60));
      return {
        tone: 'red',
        label: `Token expires in ${minutes} minute${minutes === 1 ? '' : 's'}`,
        tooltip: 'Once expired, the ProxyDeployment cannot refresh its Hypha connection. Redeploy now.',
      };
    }
    if (remaining <= 24 * 3600) {
      const hours = Math.max(1, Math.floor(remaining / 3600));
      return {
        tone: 'orange',
        label: `Token expires in ${hours} hour${hours === 1 ? '' : 's'}`,
        tooltip: 'The ProxyDeployment will need a fresh token soon. Redeploy at your convenience.',
      };
    }
    const days = Math.max(1, Math.floor(remaining / 86400));
    return {
      tone: 'amber',
      label: `Token expires in ${days} day${days === 1 ? '' : 's'}`,
      tooltip: 'Redeploy at your convenience to mint a fresh token.',
    };
  }, [status?.proxy_service_token_issued_at, status?.proxy_service_token_ttl_seconds, nowSeconds]);

  // Recovered-app badge. Two flavors:
  //   - match (worker adopted its own prior state after a pod restart):
  //     subtle slate info tag so it registers but doesn't read as alarm.
  //   - mismatch (a *different* worker adopted the app): amber warning
  //     because the ProxyDeployment is still registered on Hypha under
  //     the old worker's client_id, so any Ray Serve restart re-registers
  //     the service under a new URL. Consumers holding the old URL would
  //     need to refetch.
  // `null` when the app wasn't recovered or when the worker fields are
  // missing (legacy apps or worker versions older than 0.11.18).
  const recoveredAppBadge = useMemo<{ tone: 'info' | 'amber'; label: string; tooltip: string } | null>(() => {
    if (!status?.recovered_app) return null;
    const deployedBy = status?.deployed_by_worker_client_id;
    if (!deployedBy) return null;
    if (workerClientId && deployedBy !== workerClientId) {
      return {
        tone: 'amber',
        label: 'Deployed by a previous worker',
        tooltip: `Adopted from worker "${deployedBy}". The ProxyDeployment is still registered on Hypha under that client id, so the service URL may change on the next Ray Serve restart. Redeploy at your convenience to re-register under the current worker.`,
      };
    }
    return {
      tone: 'info',
      label: 'Recovered from previous session',
      tooltip: 'This app was adopted from prior Ray Serve state after the worker pod restarted. The worker retained its client id, so the service URL is stable.',
    };
  }, [status?.recovered_app, status?.deployed_by_worker_client_id, workerClientId]);

  // Per-deployment "Log Lines" / "Previous Replicas" form values + an
  // in-flight refresh marker, keyed by deployment name. The dialog seeds
  // each block with the default (30 lines, 0 previous) on open. Each
  // block has its own Refresh button so users can drill into one
  // deployment's logs without disturbing the others' last-loaded buffer.
  // There is an open feature request to the worker for a native
  // per-deployment log API, which would let us drop the interim
  // "fetch-all-then-merge-one" workaround.
  type LogControls = { logsTail: number; nPrevious: number };
  const DEFAULT_LOG_CONTROLS: LogControls = { logsTail: 30, nPrevious: 0 };

  // The floors and the input reader live in `logControlBounds`, which carries
  // the measurement that forced them: neither 0 nor -1 does what it reads
  // like, and this dialog can reach workers on either side of the fix.
  const [logControls, setLogControls] = useState<Record<string, LogControls>>({});
  // THE RAW STRING IN EACH BOX WHILE IT IS BEING EDITED, separate from the
  // committed number above. A review caught why this is needed: handing a
  // controlled numeric input back an UNCHANGED value makes React write the old
  // number straight into the box, so clearing it was impossible. Measured by
  // rendering this dialog, reading 30 out of the box and firing change(''),
  // which left box.value at "30". An empty draft is a legitimate state and
  // only the DISPLAY follows it; the number that gets sent stays the last one
  // the user actually chose.
  const [logDrafts, setLogDrafts] = useState<Record<string, Partial<Record<keyof LogControls, string>>>>({});
  const [refreshingDeployment, setRefreshingDeployment] = useState<string | null>(null);

  // Scaling form state: keyed by user @bioengine.app class name (i.e. the
  // keys of get_app_status().deployments minus ProxyDeployment). Persists
  // across status refreshes; resets when the dialog opens or the live
  // scaling map changes due to a successful Save.
  const [scalingForm, setScalingForm] = useState<Record<string, DeploymentScalingState>>({});
  const [scalingInitial, setScalingInitial] = useState<string>('{}');
  const [savingScaling, setSavingScaling] = useState<boolean>(false);
  const [scalingSubmitError, setScalingSubmitError] = useState<string | null>(null);
  const [scalingSubmitOk, setScalingSubmitOk] = useState<boolean>(false);
  const [advancedOpen, setAdvancedOpen] = useState<Record<string, boolean>>({});
  // THE RAW STRING IN EACH SCALING BOX WHILE IT IS BEING EDITED, for exactly
  // the reason `logDrafts` above exists: a controlled numeric input handed back
  // an unchanged value gets the old number written straight into it by React,
  // so without this layer clearing a scaling box is impossible. The committed
  // numbers in `scalingForm` are what gets SENT and they only move when a draft
  // parses, so an empty box keeps the last value the user actually chose rather
  // than substituting a literal.
  const [scalingDrafts, setScalingDrafts] = useState<ScalingDrafts>({});

  // Two-step undeploy confirm state. First click flips the button into
  // "Confirm undeploy" + a Cancel; second click fires the callback. The
  // confirm state auto-resets after a few seconds so the destructive
  // affordance doesn't sit armed indefinitely.
  const [undeployConfirm, setUndeployConfirm] = useState<boolean>(false);
  const undeployConfirmTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    setStatus(initialStatus || null);
  }, [initialStatus]);

  useEffect(() => () => {
    if (undeployConfirmTimer.current) clearTimeout(undeployConfirmTimer.current);
  }, []);

  const loadStatus = async () => {
    if (!applicationId) return;

    setLoading(true);
    setError(null);

    try {
      // Top-level Refresh uses the lowest-cost defaults (30 lines, 0
      // previous replicas). Per-deployment Refresh buttons handle the
      // high-volume cases independently below.
      const result = await fetchApplicationStatus({
        application_ids: [applicationId],
        logs_tail: DEFAULT_LOG_CONTROLS.logsTail,
        n_previous_replica: DEFAULT_LOG_CONTROLS.nPrevious,
      });
      setStatus(result);
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      setError(`Failed to load deployment status: ${errorMessage}`);
    } finally {
      setLoading(false);
      setHasLoaded(true);
    }
  };

  useEffect(() => {
    if (isOpen) {
      setHasLoaded(false);
      setUndeployConfirm(false);
      loadStatus();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  const deployments = useMemo(() => {
    const deploymentMap = status?.deployments;
    if (!deploymentMap || typeof deploymentMap !== 'object') {
      return [] as Array<{ name: string; data: any }>;
    }

    return Object.entries(deploymentMap).map(([name, data]) => ({
      name,
      data,
    }));
  }, [status]);

  // User-facing deployments (excludes ProxyDeployment, which always runs at
  // one fixed replica per app and is intentionally not addressable by the
  // scaling map — see bioengine/apps/manager.py:749-754 + 2068).
  const userDeployments = useMemo(
    () => deployments.filter(d => d.name !== 'ProxyDeployment'),
    [deployments],
  );

  // Seed the log-controls form with defaults the first time we see each
  // deployment name; preserve any values the user already typed.
  useEffect(() => {
    setLogControls(prev => {
      const next = { ...prev };
      let changed = false;
      for (const { name } of deployments) {
        if (!next[name]) {
          next[name] = { ...DEFAULT_LOG_CONTROLS };
          changed = true;
        }
      }
      return changed ? next : prev;
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deployments]);

  // Pending-replica detector. Either deployment status DEPLOYING (Ray
  // Serve is still reconciling) or a replica stuck in PENDING_ALLOCATION
  // (resource queue) means the user just submitted a change that exceeds
  // free cluster capacity. Surfaced as a banner so the user understands
  // why the live counts haven't moved yet.
  const hasPendingReplicas = useMemo(() => {
    for (const { data } of deployments) {
      const dStatus = String(data?.status ?? '').toUpperCase();
      if (dStatus === 'DEPLOYING' || dStatus === 'UPDATING') return true;
      const replicas = Array.isArray(data?.replicas) ? data.replicas : [];
      for (const r of replicas) {
        const rs = String(r?.state ?? '').toUpperCase();
        if (rs === 'PENDING_ALLOCATION') return true;
      }
    }
    return false;
  }, [deployments]);

  // Live scaling map from the worker. Always treated as authoritative —
  // form deltas overlay this on Save so deployments the user didn't touch
  // keep their existing values (Replacement semantics: passing
  // scaling={...} replaces the previous map, so omitting an entry would
  // accidentally reset that deployment to default).
  const liveScaling = useMemo<Record<string, any>>(() => {
    const raw = status?.scaling;
    if (!raw || typeof raw !== 'object') return {};
    const out: Record<string, any> = {};
    for (const [k, v] of Object.entries(raw)) {
      out[k] = v;
    }
    return out;
  }, [status]);

  // Re-seed the form whenever the dialog opens or the live scaling map
  // changes after a successful Save. We snapshot the JSON shape so the
  // dirty check is a plain string equality.
  useEffect(() => {
    if (!isOpen) return;
    const seeded: Record<string, DeploymentScalingState> = {};
    for (const dep of userDeployments) {
      seeded[dep.name] = entryToState(liveScaling[dep.name]);
    }
    setScalingForm(seeded);
    setScalingInitial(JSON.stringify(seeded));
    setScalingSubmitError(null);
    setScalingSubmitOk(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, JSON.stringify(liveScaling), JSON.stringify(userDeployments.map(d => d.name))]);

  const isScalingDirty = JSON.stringify(scalingForm) !== scalingInitial;
  const scalingEnabled =
    !!updateAppScaling && meetsVersion(bioengineVersion, '0.11.6') && userDeployments.length > 0;

  // Per-deployment validity check — the form's numeric inputs are unbounded,
  // so guard against the user typing nonsense before we enable Save.
  const scalingValidation = useMemo(() => {
    const errors: Record<string, string> = {};
    for (const [name, s] of Object.entries(scalingForm)) {
      if (s.mode === 'fixed') {
        if (!Number.isFinite(s.num_replicas) || s.num_replicas < NUM_REPLICAS_MIN) {
          errors[name] = 'Replicas must be 1 or more. To idle an app, turn on autoscaling and set min replicas to 0.';
        } else if (!Number.isInteger(s.num_replicas)) {
          errors[name] = 'Replicas must be a whole number.';
        }
      } else {
        if (!Number.isFinite(s.min_replicas) || s.min_replicas < MIN_REPLICAS_MIN) {
          errors[name] = 'Min replicas must be 0 or more.';
        } else if (!Number.isInteger(s.min_replicas)) {
          errors[name] = 'Min replicas must be a whole number.';
        } else if (!Number.isFinite(s.max_replicas) || s.max_replicas < MAX_REPLICAS_MIN) {
          errors[name] = 'Max replicas must be at least 1.';
        } else if (!Number.isInteger(s.max_replicas)) {
          errors[name] = 'Max replicas must be a whole number.';
        } else if (s.max_replicas < s.min_replicas) {
          errors[name] = 'Max replicas must be greater than or equal to min replicas.';
        } else if (!Number.isFinite(s.target) || s.target <= TARGET_FLOOR_EXCLUSIVE) {
          errors[name] = 'Target ongoing requests must be greater than 0. Fractions are allowed.';
        }
      }
    }
    return errors;
  }, [scalingForm]);

  const scalingHasErrors = Object.keys(scalingValidation).length > 0;

  const handleSaveScaling = async () => {
    if (!updateAppScaling) return;
    const artifactId = status?.artifact_id;
    if (!artifactId) {
      setScalingSubmitError('Cannot determine artifact_id for this app.');
      return;
    }

    // Replacement semantics: start from the full live map (covers any
    // deployments the dialog isn't editing — e.g. a future class added
    // by the artifact but not yet in our form), overlay form deltas.
    const fullScaling: Record<string, any> = { ...liveScaling };
    for (const [name, s] of Object.entries(scalingForm)) {
      fullScaling[name] = stateToEntry(s);
    }

    setScalingSubmitError(null);
    setScalingSubmitOk(false);
    setSavingScaling(true);
    try {
      await updateAppScaling({
        application_id: applicationId,
        artifact_id: artifactId,
        scaling: fullScaling,
      });
      setScalingSubmitOk(true);
      await loadStatus();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setScalingSubmitError(`Save failed: ${msg}`);
    } finally {
      setSavingScaling(false);
    }
  };

  const updateForm = (name: string, patch: Partial<DeploymentScalingState>) => {
    setScalingForm(prev => ({ ...prev, [name]: { ...prev[name], ...patch } }));
    setScalingSubmitOk(false);
  };

  /**
   * One keystroke in a scaling box.
   *
   * Same shape as `editLogControl`, and deliberately so: the draft follows what
   * was typed so the box shows exactly that, including nothing, while the
   * number that would be SENT only moves when the draft parses.
   *
   * `target` is the one field that takes fractions (the worker accepts 0.5 and
   * refuses 0), so it reads through the float pair. Routing it through the
   * integer reader would truncate 0.8 to 0 and then reject it for being 0,
   * which is how the old `parseInt` lost those values.
   */
  const editScaling = (
    name: string,
    field: ScalingDraftField,
    raw: string,
    floor: number,
  ) => {
    setScalingDrafts(prev => ({ ...prev, [name]: { ...(prev[name] ?? {}), [field]: raw } }));
    const current = scalingForm[name];
    if (!current) return;
    if (field === 'target') {
      if (shouldCommitFloatDraft(raw)) {
        updateForm(name, { target: readFloatInput(raw, TARGET_FLOOR_EXCLUSIVE, current.target) });
      }
      return;
    }
    // The same completeness test as the fractional box, not the log controls'
    // `shouldCommitDraft`, which accepts anything `parseInt` can read and so
    // committed "2.5" as if it were a whole number.
    if (shouldCommitFloatDraft(raw)) {
      updateForm(name, { [field]: readIntInput(raw, floor, current[field]) } as Partial<DeploymentScalingState>);
    }
  };

  /**
   * Leaving a scaling box. Dropping the draft hands the display back to the
   * committed number. A complete number is committed as typed, even an invalid
   * one, so a typed 0 in max replicas stays 0 after blur with its error showing
   * and Save disabled, rather than being silently coerced to Ray's default.
   * Only an empty or half-typed box falls back to the last committed number.
   */
  const commitScaling = (name: string, field: ScalingDraftField) => {
    setScalingDrafts(prev => {
      const forDep = { ...(prev[name] ?? {}) };
      delete forDep[field];
      return { ...prev, [name]: forDep };
    });
  };

  // Refresh logs for a single deployment. Until the worker accepts
  // per-deployment log params (an open feature request), we call
  // get_app_status with this block's params and merge
  // only the matching deployment's data back into state — leaving other
  // deployments' last-loaded buffers untouched. Slightly wasteful at the
  // backend (full fan-out) but right at the UI level.
  const refreshDeploymentLogs = async (depName: string) => {
    const cfg = logControls[depName] ?? DEFAULT_LOG_CONTROLS;
    setRefreshingDeployment(depName);
    setError(null);
    try {
      // Clamped AGAIN at the point of use, not only where the box is read.
      // The input is one way into this state and not a guarantee about it, and
      // this is the call that actually leaves the browser.
      const result = await fetchApplicationStatus({
        application_ids: [applicationId],
        logs_tail: Math.max(LOG_TAIL_MIN, cfg.logsTail),
        n_previous_replica: Math.max(N_PREVIOUS_MIN, cfg.nPrevious),
      });
      const newDeployment = result?.deployments?.[depName];
      if (!newDeployment) {
        setError(`Deployment "${depName}" not present in refreshed status.`);
        return;
      }
      // Merge only the refreshed deployment back into state; leave the
      // rest of the dialog's snapshot untouched (the user might be
      // mid-edit on the scaling form etc).
      setStatus((prev: any) => {
        if (!prev || typeof prev !== 'object') return result;
        return {
          ...prev,
          deployments: { ...(prev.deployments ?? {}), [depName]: newDeployment },
        };
      });
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : String(err);
      setError(`Refresh failed for ${depName}: ${errorMessage}`);
    } finally {
      setRefreshingDeployment(null);
    }
  };

  const updateLogControl = (depName: string, patch: Partial<LogControls>) => {
    setLogControls(prev => ({
      ...prev,
      [depName]: { ...(prev[depName] ?? DEFAULT_LOG_CONTROLS), ...patch },
    }));
  };

  /**
   * One keystroke in a count box.
   *
   * The draft always follows what was typed, so the box shows exactly what the
   * user put in it, including nothing. The committed number only moves when the
   * draft parses, so an empty or half-typed box leaves the value that would be
   * SENT where it was.
   */
  const editLogControl = (depName: string, field: keyof LogControls, raw: string, min: number) => {
    setLogDrafts(prev => ({ ...prev, [depName]: { ...(prev[depName] ?? {}), [field]: raw } }));
    if (shouldCommitDraft(raw)) {
      const current = (logControls[depName] ?? DEFAULT_LOG_CONTROLS)[field];
      updateLogControl(depName, { [field]: readCountInput(raw, min, current) } as Partial<LogControls>);
    }
  };

  /**
   * Leaving a count box. Dropping the draft hands the display back to the
   * committed number, which is where the clamp becomes visible: a typed 0 on
   * the log field shows as 0 while being typed and settles to the floor here.
   */
  const commitLogControl = (depName: string, field: keyof LogControls) => {
    setLogDrafts(prev => {
      const forDep = { ...(prev[depName] ?? {}) };
      delete forDep[field];
      return { ...prev, [depName]: forDep };
    });
  };

  // Undeploy button label depends on the app's lifecycle phase: while
  // the worker is still bringing the app up, "stop" means "cancel the
  // deploy"; once it's running it's a proper undeploy.
  const undeployLabel = useMemo(() => {
    const appStatus = String(status?.status ?? '').toUpperCase();
    return appStatus === 'DEPLOYING' ? 'Cancel deployment' : 'Undeploy';
  }, [status]);

  const handleUndeployClick = () => {
    if (!onUndeploy) return;
    if (!undeployConfirm) {
      // First click: arm the confirm state. Auto-disarm after 6s so the
      // destructive affordance doesn't sit hot indefinitely.
      setUndeployConfirm(true);
      if (undeployConfirmTimer.current) clearTimeout(undeployConfirmTimer.current);
      undeployConfirmTimer.current = setTimeout(() => setUndeployConfirm(false), 6000);
      return;
    }
    // Second click: fire.
    if (undeployConfirmTimer.current) clearTimeout(undeployConfirmTimer.current);
    setUndeployConfirm(false);
    onUndeploy(applicationId);
  };

  const cancelUndeployConfirm = () => {
    if (undeployConfirmTimer.current) clearTimeout(undeployConfirmTimer.current);
    setUndeployConfirm(false);
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 bg-black/50 backdrop-blur-sm flex items-center justify-center z-50 p-4">
      <style>{`
        .mm-press { transition: transform 160ms cubic-bezier(0.23, 1, 0.32, 1); }
        .mm-press:active:not(:disabled) { transform: scale(0.97); }
      `}</style>
      <div className="bg-white rounded-xl shadow-xl w-full max-w-6xl max-h-[90vh] overflow-y-auto">
        <div className="px-6 py-4 border-b border-gray-100 flex justify-between items-center gap-4 sticky top-0 bg-white z-10">
          <div className="min-w-0">
            <h3 className="text-xl font-semibold text-gray-800">Monitor & Manage app</h3>
            <p className="text-sm text-gray-500 mt-1 break-all">Application ID: {applicationId}</p>
          </div>
          <div className="flex items-center gap-2 flex-shrink-0">
            <button
              type="button"
              onClick={loadStatus}
              disabled={loading}
              className="mm-press inline-flex items-center px-3 py-1.5 text-sm font-medium rounded-lg border border-gray-200 bg-white text-gray-700 hover:bg-gray-50 disabled:opacity-60 disabled:cursor-not-allowed"
              title="Reload app status from the worker"
            >
              <svg className={`w-4 h-4 mr-1.5 ${loading ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v6h6M20 20v-6h-6M5.07 9A8 8 0 0119 9M19 15a8 8 0 01-13.93 0" />
              </svg>
              {loading ? 'Refreshing' : 'Refresh'}
            </button>
            {/* Destructive action sits at the right edge so it isn't
                adjacent to Refresh; two-step confirm guards against
                accidental clicks. */}
            {onUndeploy && (
              undeployConfirm ? (
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={cancelUndeployConfirm}
                    disabled={isUndeploying}
                    className="mm-press inline-flex items-center px-3 py-1.5 text-sm font-medium rounded-lg border border-gray-300 bg-white text-gray-700 hover:bg-gray-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={handleUndeployClick}
                    disabled={isUndeploying}
                    className="mm-press inline-flex items-center px-3 py-1.5 text-sm font-medium rounded-lg bg-red-600 text-white hover:bg-red-700 disabled:bg-red-400"
                    autoFocus
                  >
                    Confirm {undeployLabel.toLowerCase()}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={handleUndeployClick}
                  disabled={isUndeploying}
                  className="mm-press inline-flex items-center px-3 py-1.5 text-sm font-medium rounded-lg border border-red-200 bg-white text-red-700 hover:bg-red-50 disabled:opacity-60 disabled:cursor-not-allowed"
                  title={undeployLabel === 'Cancel deployment'
                    ? 'Stop the in-progress deployment'
                    : 'Stop this app and free its replicas'}
                >
                  {isUndeploying ? (
                    <>
                      <svg className="w-4 h-4 mr-1.5 animate-spin" fill="none" viewBox="0 0 24 24">
                        <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                        <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                      </svg>
                      {undeployLabel === 'Cancel deployment' ? 'Canceling' : 'Undeploying'}
                    </>
                  ) : (
                    <>
                      <svg className="w-4 h-4 mr-1.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6M1 7h22M8 7V5a2 2 0 012-2h4a2 2 0 012 2v2" />
                      </svg>
                      {undeployLabel}
                    </>
                  )}
                </button>
              )
            )}
            <button onClick={onClose} className="text-gray-400 hover:text-gray-600 transition-colors p-1" aria-label="Close dialog">
              <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
              </svg>
            </button>
          </div>
        </div>

        <div className="p-6 space-y-6">
          {error && (
            <div className="bg-red-50 border border-red-200 text-red-700 px-4 py-3 rounded-lg text-sm">
              {error}
            </div>
          )}

          {/* Pending-replica banner — Ray Serve queues replicas the cluster
              can't yet schedule (no free CPU/GPU). Without this, a Save
              that bumped max_replicas can look frozen because the new
              replicas sit in PENDING_ALLOCATION until resources free up. */}
          {hasPendingReplicas && (
            <div className="flex items-start gap-3 px-4 py-3 bg-amber-50 border border-amber-200 rounded-lg">
              <svg className="w-5 h-5 text-amber-500 mt-0.5 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01M5 19h14a2 2 0 001.84-2.75L13.74 4a2 2 0 00-3.48 0L3.16 16.25A2 2 0 005 19z" />
              </svg>
              <div className="text-sm text-amber-800">
                <p className="font-medium">Replica deployment pending</p>
                <p className="text-amber-700 mt-0.5">
                  Ray Serve queues replicas that exceed cluster capacity. Pending replicas will start as resources free up.
                </p>
              </div>
            </div>
          )}

          {(!hasLoaded || (loading && !hasLoaded)) ? (
            <div className="flex flex-col items-center justify-center py-16 text-gray-600">
              <div className="w-10 h-10 border-4 border-gray-200 border-t-blue-600 rounded-full animate-spin mb-4" />
              <p className="text-sm font-medium">Loading app status...</p>
              <p className="text-xs text-gray-500 mt-1">Fetching deployments, logs, and replica details</p>
            </div>
          ) : null}

          {hasLoaded && (
            <div className="p-4 rounded-lg border border-gray-200 bg-gray-50 space-y-3">
              {(tokenExpiryBadge || recoveredAppBadge) && (
                <div className="flex flex-wrap gap-2">
                  {tokenExpiryBadge && (
                    <span
                      className={`inline-flex items-center px-2.5 py-1 rounded-full text-xs font-medium border ${badgeToneClass(tokenExpiryBadge.tone)}`}
                      title={tokenExpiryBadge.tooltip}
                    >
                      {tokenExpiryBadge.label}
                    </span>
                  )}
                  {recoveredAppBadge && (
                    <span
                      className={`inline-flex items-center px-2.5 py-1 rounded-full text-xs font-medium border ${badgeToneClass(recoveredAppBadge.tone)}`}
                      title={recoveredAppBadge.tooltip}
                    >
                      {recoveredAppBadge.label}
                    </span>
                  )}
                </div>
              )}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
                <div><span className="font-medium text-gray-700">Status:</span> <span className="text-gray-900">{status?.status || 'UNKNOWN'}</span></div>
                <div><span className="font-medium text-gray-700">Version:</span> <span className="text-gray-900">{status?.version || 'N/A'}</span></div>
                <div><span className="font-medium text-gray-700">Message:</span> <span className="text-gray-900">{status?.message || '-'}</span></div>
                <div><span className="font-medium text-gray-700">Last Updated By:</span> <span className="text-gray-900">{status?.last_updated_by || '-'}</span></div>
              </div>
            </div>
          )}

          {loading && hasLoaded ? (
            <div className="flex items-center justify-center py-4 text-sm text-gray-600">
              <div className="w-5 h-5 border-2 border-gray-200 border-t-blue-600 rounded-full animate-spin mr-3" />
              Refreshing deployment status...
            </div>
          ) : null}

          {/* Replica scaling moves to the top of the editing surface
              (above per-deployment cards) — it's the main lever for
              operating an app at scale, and pushing it below a deck of
              log panes made it easy to miss. */}
          {scalingEnabled && hasLoaded && (
            <ScalingSection
              userDeployments={userDeployments}
              scalingForm={scalingForm}
              advancedOpen={advancedOpen}
              setAdvancedOpen={setAdvancedOpen}
              updateForm={updateForm}
              drafts={scalingDrafts}
              editScaling={editScaling}
              commitScaling={commitScaling}
              validation={scalingValidation}
              isDirty={isScalingDirty}
              hasErrors={scalingHasErrors}
              saving={savingScaling}
              submitError={scalingSubmitError}
              submitOk={scalingSubmitOk}
              onSave={handleSaveScaling}
              onReset={() => {
                try {
                  setScalingForm(JSON.parse(scalingInitial));
                  // Drop the drafts too. A draft left behind would keep showing
                  // what the user typed over a value that has just been reset,
                  // so Reset would look like it had not worked.
                  setScalingDrafts({});
                  setScalingSubmitError(null);
                  setScalingSubmitOk(false);
                } catch {
                  /* shouldn't happen — scalingInitial is set from a stringify */
                }
              }}
            />
          )}

          {hasLoaded && !loading && deployments.length === 0 ? (
            <p className="text-sm text-gray-500">No deployment entries found for this application.</p>
          ) : hasLoaded ? (
            <div className="space-y-4">
              {deployments.map(({ name, data }) => {
                // `logs` is contracted as replica id -> stream record, and the
                // worker sends two other things through the same field:
                //
                //   - when log retrieval throws, the whole map is replaced by
                //     `{"error": "..."}`, so the value is a string. Iterating it
                //     as replicas rendered a card headed "Replica: error" with
                //     two empty panes and dropped the message.
                //   - a non-record value can arrive from a worker whose manager
                //     does not lift it out (the deliberate-stop COUNT is an int).
                //     Current workers lift it, so this is a guard against being
                //     silent rather than a filter for a key we expect.
                const rawLogs = data?.logs && typeof data.logs === 'object' ? (data.logs as Record<string, any>) : null;
                const logsError = typeof rawLogs?.error === 'string' ? rawLogs.error : null;
                const logKeys = rawLogs && !logsError ? Object.keys(rawLogs) : [];
                const logs: Array<[string, any]> = logKeys
                  .filter(k => isReplicaRecord(rawLogs![k]))
                  .map(k => [k, rawLogs![k]]);
                const nonReplicaLogKeys = logKeys.filter(k => !isReplicaRecord(rawLogs![k]));
                const stoppedOnPurpose = typeof data?.deliberately_stopped_replicas === 'number'
                  ? data.deliberately_stopped_replicas
                  : null;
                const cfg = logControls[name] ?? DEFAULT_LOG_CONTROLS;
                const isRefreshing = refreshingDeployment === name;

                return (
                  <div key={name} className="border border-gray-200 rounded-xl overflow-hidden">
                    <div className="px-4 py-3 bg-white border-b border-gray-100 flex flex-wrap items-center gap-3">
                      <h4 className="text-base font-semibold text-gray-800">{name}</h4>
                      <span className="inline-flex items-center px-2 py-1 rounded text-xs font-medium border bg-blue-50 text-blue-700 border-blue-200">
                        {data?.status || 'UNKNOWN'}
                      </span>
                      {data?.message ? (
                        <span className="text-xs text-gray-600">{data.message}</span>
                      ) : null}
                    </div>

                    <div className="p-4 space-y-3 bg-gray-50">
                      {data?.replica_states && (
                        <div>
                          <p className="text-sm font-medium text-gray-700 mb-1">Replica states</p>
                          <div className="flex flex-wrap gap-2">
                            {Object.entries(data.replica_states).map(([state, count]) => (
                              <span key={state} className="inline-flex items-center px-2 py-1 rounded text-xs font-medium border bg-white text-gray-700 border-gray-200">
                                {state}: {String(count)}
                              </span>
                            ))}
                          </div>
                        </div>
                      )}

                      {/* Per-deployment node placement. One badge per
                          distinct (node_id, state) pair across all replicas
                          that have a node_id — so STARTING and DEPLOY_FAILED
                          replicas show up too, not just RUNNING. The badge
                          tint encodes the replica state for diagnostics. */}
                      {Array.isArray(data?.replicas) && data.replicas.some((r: any) => r?.node_id) && (
                        <div>
                          <p className="text-sm font-medium text-gray-700 mb-1">Replica placement</p>
                          <div className="flex flex-wrap gap-2">
                            {(() => {
                              const seen = new Set<string>();
                              const rows: Array<{ key: string; label: string; state?: string; tooltip: string }> = [];
                              for (const r of data.replicas as any[]) {
                                if (!r?.node_id) continue;
                                const key = `${r.node_id}::${r.state ?? ''}`;
                                if (seen.has(key)) continue;
                                seen.add(key);
                                const label = formatReplicaNode(r) ?? r.node_id;
                                const tooltipState = r.state ? `${r.state} on ${r.node_id}` : r.node_id;
                                rows.push({ key, label, state: r.state, tooltip: tooltipState });
                              }
                              return rows.map(row => (
                                <span
                                  key={row.key}
                                  className={`inline-flex items-center gap-1.5 px-2 py-1 rounded text-xs font-medium border font-mono break-all ${stateClasses(row.state)}`}
                                  title={row.tooltip}
                                >
                                  <svg className="w-3 h-3" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 12H3l9-9 9 9h-2M5 12v7a2 2 0 002 2h10a2 2 0 002-2v-7M5 12l7-7 7 7" />
                                  </svg>
                                  {row.label}
                                  {row.state && (
                                    <span className="opacity-80 font-normal">{row.state}</span>
                                  )}
                                </span>
                              ));
                            })()}
                          </div>
                        </div>
                      )}

                      {/* Per-deployment log controls. Replaces the dialog-
                          level "Log Lines" / "Previous Replicas" inputs
                          so an operator can drill into one deployment
                          without bumping log fetches for the others.
                          Until the worker supports per-deployment params
                          natively (see bioengine feature request) we
                          fetch the full app status and merge only this
                          deployment's slice back into state. */}
                      <div className="rounded-lg border border-gray-200 bg-white px-3 py-2.5">
                        <div className="flex flex-wrap items-end gap-3">
                          <label className="flex flex-col gap-1 min-w-0">
                            <span className="text-xs font-medium text-gray-700">Log Lines</span>
                            <input
                              type="number"
                              min={LOG_TAIL_MIN}
                              value={countInputValue(logDrafts[name]?.logsTail, cfg.logsTail)}
                              aria-describedby={`log-lines-hint-${name} log-lines-floor-${name}`}
                              onChange={(e) => editLogControl(name, 'logsTail', e.target.value, LOG_TAIL_MIN)}
                              onBlur={() => commitLogControl(name, 'logsTail')}
                              className="w-28 px-2.5 py-1.5 border border-gray-300 rounded-md text-sm tabular-nums"
                            />
                            <span id={`log-lines-floor-${name}`} className="text-[11px] text-gray-500">
                              At least {LOG_TAIL_MIN}, counting back from the newest line.
                            </span>
                          </label>
                          <label className="flex flex-col gap-1 min-w-0">
                            <span className="text-xs font-medium text-gray-700">Previous Replicas</span>
                            <input
                              type="number"
                              min={N_PREVIOUS_MIN}
                              value={countInputValue(logDrafts[name]?.nPrevious, cfg.nPrevious)}
                              aria-describedby={`prev-replicas-hint-${name}`}
                              onChange={(e) => editLogControl(name, 'nPrevious', e.target.value, N_PREVIOUS_MIN)}
                              onBlur={() => commitLogControl(name, 'nPrevious')}
                              className="w-28 px-2.5 py-1.5 border border-gray-300 rounded-md text-sm tabular-nums"
                            />
                            <span id={`prev-replicas-hint-${name}`} className="text-[11px] text-gray-500">
                              0 asks for replicas that died unexpectedly and why, without their log
                              lines, and counts the ones stopped on purpose. Use -1 for every
                              stopped replica, with logs.
                            </span>
                          </label>
                          <button
                            type="button"
                            onClick={() => refreshDeploymentLogs(name)}
                            disabled={isRefreshing || loading}
                            className="mm-press inline-flex items-center px-3 py-1.5 text-sm font-medium rounded-lg border border-gray-200 bg-white text-gray-700 hover:bg-gray-50 disabled:opacity-60 disabled:cursor-not-allowed h-[34px]"
                          >
                            {isRefreshing ? (
                              <>
                                <svg className="w-3.5 h-3.5 mr-1.5 animate-spin" fill="none" viewBox="0 0 24 24">
                                  <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                                  <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                                </svg>
                                Refreshing
                              </>
                            ) : (
                              <>
                                <svg className="w-3.5 h-3.5 mr-1.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v6h6M20 20v-6h-6M5.07 9A8 8 0 0119 9M19 15a8 8 0 01-13.93 0" />
                                </svg>
                                Refresh logs
                              </>
                            )}
                          </button>
                          {/* WAS: "Use -1 for all available logs or all
                              previous replicas." That is the one value the
                              worker's own maintainer measured as broken: on
                              `logs_tail` it read only the first chunk of the
                              file, from the start, so it returned the OLDEST
                              output and silently dropped the rest, and on a
                              large log it failed with a decode error and no
                              metadata at all. The dialog was not merely
                              allowing -1, it was recommending it. */}
                          <span id={`log-lines-hint-${name}`} className="text-xs text-gray-500 ml-1">
                            Lines per replica. Each field says below it what its lowest value does.
                          </span>
                        </div>
                      </div>

                      {/* A replica the worker could not query is not the same as
                          one that died quietly, and neither is the same as a
                          deployment that was scaled down on purpose. Each gets
                          its own line, because an absence here is read as
                          "nothing happened" otherwise. */}
                      {/* The worker could not look up why replicas died. At 0 previous
                          replicas it then leaves every dead one out; at any other
                          value it lists them without a reason. The sentence is true
                          in both cases. */}
                      {data?.death_causes_unavailable === true && (
                        <p className="text-xs text-amber-700">
                          The worker could not look up why replicas died. Replicas that died may be
                          missing from the list below, or listed without a reason. An empty list here
                          does not mean nothing died.
                        </p>
                      )}
                      {stoppedOnPurpose !== null && stoppedOnPurpose > 0 && (
                        <p className="text-xs text-gray-600">
                          {stoppedOnPurpose === 1
                            ? '1 replica was stopped deliberately, by a scale down or a redeploy, and is not a failure.'
                            : `${stoppedOnPurpose} replicas were stopped deliberately, by a scale down or a redeploy, and are not failures.`}
                        </p>
                      )}
                      {nonReplicaLogKeys.length > 0 && (
                        <p className="text-xs text-gray-600">
                          This worker also returned {nonReplicaLogKeys.length === 1 ? 'an entry' : 'entries'} that
                          {nonReplicaLogKeys.length === 1 ? ' is' : ' are'} not replica logs and
                          {nonReplicaLogKeys.length === 1 ? ' is' : ' are'} not shown:{' '}
                          <span className="font-mono">{nonReplicaLogKeys.join(', ')}</span>.
                        </p>
                      )}

                      {logsError ? (
                        <div className="rounded-lg border border-red-200 bg-red-50 px-3 py-2.5">
                          <p className="text-sm font-medium text-red-800">Logs could not be retrieved</p>
                          <p className="text-xs text-red-700 mt-1 break-words">{logsError}</p>
                        </div>
                      ) : logs.length > 0 ? (
                        <div className="space-y-3">
                          <p className="text-sm font-medium text-gray-700">Logs</p>
                          {logs.map(([replicaId, replicaData]: any) => {
                            // `death_cause` present at all means this replica is
                            // gone. Its VALUE may be null, which means the cause
                            // is no longer available rather than that it is
                            // alive, so the key's presence is what decides.
                            const isDead = !!replicaData && 'death_cause' in replicaData;
                            const cause = replicaData?.death_cause;
                            // RAY_KILL is a deliberate stop: a scale down or a
                            // redeploy. At the default previous-replica setting
                            // the worker summarises those as a count and lists
                            // only abnormal deaths, but ask for previous replicas
                            // and they are listed individually like any other
                            // dead one. Marking them as failures would turn
                            // routine autoscaling into a page of warnings.
                            const deliberate = !!cause && typeof cause === 'object' && cause.reason === 'RAY_KILL';
                            const logsOmitted = replicaData?.logs_omitted === true;
                            // No fallback. The worker adds `timezone` only when
                            // it has one, and these timestamps are in the
                            // replica's local zone, so guessing UTC mislabels
                            // them by the offset in the direction that makes old
                            // lines look recent.
                            const zone = typeof replicaData?.timezone === 'string' ? replicaData.timezone.trim() : '';
                            return (
                            <div key={replicaId} className={`border rounded-lg bg-white ${isDead && !deliberate ? 'border-amber-300' : 'border-gray-200'}`}>
                              <div className={`px-3 py-2 border-b text-xs flex flex-wrap justify-between gap-2 ${isDead && !deliberate ? 'border-amber-100 bg-amber-50 text-amber-900' : 'border-gray-100 text-gray-600'}`}>
                                <span className="flex items-center gap-2">
                                  <span>Replica: {replicaId}</span>
                                  {isDead && (
                                    <span className={`inline-flex items-center px-1.5 py-0.5 rounded border bg-white font-medium ${deliberate ? 'border-gray-300 text-gray-700' : 'border-amber-300 text-amber-800'}`}>
                                      {deliberate ? 'Stopped on purpose' : 'Dead replica'}
                                    </span>
                                  )}
                                </span>
                                {zone ? <span>{zone}</span> : null}
                              </div>

                              {isDead && (
                                <div className="px-3 py-2 border-b border-gray-100 text-xs text-gray-700">
                                  {deliberate ? (
                                    <span>Scaled down or redeployed, not a failure.</span>
                                  ) : cause && typeof cause === 'object' ? (
                                    <>
                                      <span className="font-medium">{String(cause.reason ?? 'Died')}</span>
                                      {cause.message ? <span className="break-words">: {String(cause.message)}</span> : null}
                                    </>
                                  ) : (
                                    <span>This replica died. The cause is no longer available.</span>
                                  )}
                                </div>
                              )}

                              {logsOmitted ? (
                                <div className="p-3">
                                  <p className="text-xs text-gray-600">
                                    Logs for this replica exist but were not fetched. Raise Previous Replicas above, then
                                    refresh, to include them.
                                  </p>
                                </div>
                              ) : (
                                <div className="p-3 grid grid-cols-1 xl:grid-cols-2 gap-3">
                                  <div>
                                    <p className="text-xs font-semibold text-gray-600 mb-1">stdout</p>
                                    <pre className="text-xs bg-gray-900 text-green-200 rounded p-2 overflow-auto max-h-48 whitespace-pre-wrap break-words">{Array.isArray(replicaData?.stdout) ? replicaData.stdout.join('\n') : ''}</pre>
                                  </div>
                                  <div>
                                    <p className="text-xs font-semibold text-gray-600 mb-1">stderr</p>
                                    <pre className="text-xs bg-gray-900 text-red-200 rounded p-2 overflow-auto max-h-48 whitespace-pre-wrap break-words">{Array.isArray(replicaData?.stderr) ? replicaData.stderr.join('\n') : ''}</pre>
                                  </div>
                                </div>
                              )}
                            </div>
                            );
                          })}
                        </div>
                      ) : (
                        <p className="text-xs text-gray-500">No logs returned for this deployment. Click Refresh logs to fetch.</p>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : null}
        </div>
      </div>
      {/* Scaling save errors render in a top-layer ErrorDialog (z-60) on
          top of this dialog (z-50) so deploy_app stack traces stay readable.
          The inline status row above just acknowledges that the save failed
          and points at the dialog. */}
      <ErrorDialog
        open={!!scalingSubmitError}
        title="Scaling update failed"
        subtitle={applicationId}
        message={scalingSubmitError ?? ''}
        onClose={() => setScalingSubmitError(null)}
      />
    </div>
  );
};

// --- Scaling editor ---------------------------------------------------------

interface ScalingSectionProps {
  userDeployments: Array<{ name: string; data: any }>;
  scalingForm: Record<string, DeploymentScalingState>;
  advancedOpen: Record<string, boolean>;
  setAdvancedOpen: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  updateForm: (name: string, patch: Partial<DeploymentScalingState>) => void;
  drafts: ScalingDrafts;
  editScaling: (name: string, field: ScalingDraftField, raw: string, floor: number) => void;
  commitScaling: (name: string, field: ScalingDraftField) => void;
  validation: Record<string, string>;
  isDirty: boolean;
  hasErrors: boolean;
  saving: boolean;
  submitError: string | null;
  submitOk: boolean;
  onSave: () => void;
  onReset: () => void;
}

const numericInputClass =
  'w-24 px-2.5 py-1.5 border border-gray-300 rounded-md text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-500 focus:border-blue-500';

const ScalingSection: React.FC<ScalingSectionProps> = ({
  userDeployments,
  scalingForm,
  advancedOpen,
  setAdvancedOpen,
  updateForm,
  drafts,
  editScaling,
  commitScaling,
  validation,
  isDirty,
  hasErrors,
  saving,
  submitError,
  submitOk,
  onSave,
  onReset,
}) => {
  return (
    <div className="border border-gray-200 rounded-xl bg-white">
      <style>{`
        .scale-press { transition: transform 160ms cubic-bezier(0.23, 1, 0.32, 1); }
        .scale-press:active:not(:disabled) { transform: scale(0.97); }
      `}</style>

      <div className="px-4 py-3 border-b border-gray-100 flex items-center gap-2">
        <svg className="w-4 h-4 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 7h8m0 0v8m0-8l-8 8-4-4-6 6" />
        </svg>
        <h4 className="text-base font-semibold text-gray-800">Replica scaling</h4>
        <span className="text-xs text-gray-500 ml-2">
          ProxyDeployment runs at one fixed replica and is not editable.
        </span>
      </div>

      <div className="p-4 space-y-4">
        {userDeployments.map(({ name }) => {
          const state = scalingForm[name];
          if (!state) return null;
          const isAuto = state.mode === 'autoscale';
          const adv = !!advancedOpen[name];
          const err = validation[name];
          return (
            <div key={name} className="border border-gray-200 rounded-lg p-3 bg-gray-50">
              <div className="flex items-center justify-between gap-3 mb-3">
                <div className="font-semibold text-gray-800">{name}</div>
                <label className="inline-flex items-center gap-2 text-sm text-gray-700 cursor-pointer select-none">
                  <span>Enable autoscaling</span>
                  <ScaleToggle
                    checked={isAuto}
                    onChange={(next) =>
                      updateForm(name, next ? { mode: 'autoscale' } : { mode: 'fixed' })
                    }
                  />
                </label>
              </div>

              {!isAuto ? (
                <div>
                  <label className="flex items-center gap-3 text-sm text-gray-700">
                    <span className="w-32">Replicas</span>
                    <input
                      type="number"
                      min={NUM_REPLICAS_MIN}
                      value={countInputValue(
                        drafts[name]?.num_replicas,
                        Number.isFinite(state.num_replicas) ? state.num_replicas : NUM_REPLICAS_MIN,
                      )}
                      onChange={(e) => editScaling(name, 'num_replicas', e.target.value, NUM_REPLICAS_MIN)}
                      onBlur={() => commitScaling(name, 'num_replicas')}
                      className={numericInputClass}
                    />
                  </label>
                  {state.num_replicas === NUM_REPLICAS_MIN && (
                    <p className="mt-1.5 text-xs text-gray-600 bg-gray-50 border border-gray-200 rounded px-2 py-1 inline-block">
                      To idle an app instead, turn on autoscaling and set min replicas to 0. A fixed count of 0 is refused.
                    </p>
                  )}
                </div>
              ) : (
                <div className="space-y-3">
                  <div className="flex flex-wrap gap-4 items-end">
                    <label className="flex flex-col gap-1 text-sm text-gray-700">
                      <span>Min replicas</span>
                      <input
                        type="number"
                        min={MIN_REPLICAS_MIN}
                        value={countInputValue(
                          drafts[name]?.min_replicas,
                          Number.isFinite(state.min_replicas) ? state.min_replicas : MIN_REPLICAS_MIN,
                        )}
                        onChange={(e) => editScaling(name, 'min_replicas', e.target.value, MIN_REPLICAS_MIN)}
                        onBlur={() => commitScaling(name, 'min_replicas')}
                        className={numericInputClass}
                      />
                    </label>
                    <label className="flex flex-col gap-1 text-sm text-gray-700">
                      <span>Max replicas</span>
                      <input
                        type="number"
                        min={MAX_REPLICAS_MIN}
                        value={countInputValue(
                          drafts[name]?.max_replicas,
                          Number.isFinite(state.max_replicas) ? state.max_replicas : MAX_REPLICAS_MIN,
                        )}
                        onChange={(e) => editScaling(name, 'max_replicas', e.target.value, MAX_REPLICAS_MIN)}
                        onBlur={() => commitScaling(name, 'max_replicas')}
                        className={numericInputClass}
                      />
                    </label>
                  </div>

                  <button
                    type="button"
                    onClick={() =>
                      setAdvancedOpen(prev => ({ ...prev, [name]: !prev[name] }))
                    }
                    className="inline-flex items-center text-xs font-medium text-blue-600 hover:text-blue-800"
                  >
                    <svg
                      className={`w-3.5 h-3.5 mr-1 transition-transform ${adv ? 'rotate-180' : ''}`}
                      fill="none"
                      stroke="currentColor"
                      viewBox="0 0 24 24"
                      style={{ transitionDuration: '180ms', transitionTimingFunction: 'cubic-bezier(0.23, 1, 0.32, 1)' }}
                    >
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                    </svg>
                    {adv ? 'Hide advanced' : 'Show advanced'}
                  </button>

                  {adv && (
                    <div className="flex flex-wrap gap-4 items-end pt-1 pl-1 border-l-2 border-gray-200 ml-1">
                      <label className="flex flex-col gap-1 text-sm text-gray-700">
                        <span>Target ongoing requests / replica</span>
                        <input
                          type="number"
                          step={TARGET_STEP}
                          value={countInputValue(
                            drafts[name]?.target,
                            Number.isFinite(state.target) ? state.target : DEFAULT_AUTOSCALE.target,
                          )}
                          onChange={(e) => editScaling(name, 'target', e.target.value, TARGET_FLOOR_EXCLUSIVE)}
                          onBlur={() => commitScaling(name, 'target')}
                          className={numericInputClass}
                        />
                      </label>
                      <label className="flex flex-col gap-1 text-sm text-gray-700">
                        <span>Upscale delay (s)</span>
                        <input
                          type="number"
                          min={0}
                          placeholder="auto"
                          value={state.upscale_delay_s ?? ''}
                          onChange={(e) =>
                            updateForm(name, {
                              upscale_delay_s: e.target.value === '' ? null : parseFloat(e.target.value),
                            })
                          }
                          className={numericInputClass}
                        />
                      </label>
                      <label className="flex flex-col gap-1 text-sm text-gray-700">
                        <span>Downscale delay (s)</span>
                        <input
                          type="number"
                          min={0}
                          placeholder="auto"
                          value={state.downscale_delay_s ?? ''}
                          onChange={(e) =>
                            updateForm(name, {
                              downscale_delay_s: e.target.value === '' ? null : parseFloat(e.target.value),
                            })
                          }
                          className={numericInputClass}
                        />
                      </label>
                    </div>
                  )}
                </div>
              )}

              {err && (
                <p className="mt-2 text-xs text-red-600">{err}</p>
              )}
            </div>
          );
        })}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          <div className="text-xs text-gray-500 min-h-[1.25rem]">
            {submitError ? (
              <span className="text-red-600">Save failed. See the error dialog for details.</span>
            ) : submitOk ? (
              <span className="text-green-700">Scaling updated. Ray Serve is rolling the change.</span>
            ) : isDirty ? (
              <span>Unsaved changes</span>
            ) : (
              <span className="text-gray-400">No changes yet</span>
            )}
          </div>
          <div className="flex gap-2">
            <button
              type="button"
              onClick={onReset}
              disabled={!isDirty || saving}
              className="scale-press px-3 py-1.5 text-sm font-medium rounded-lg border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Reset
            </button>
            <button
              type="button"
              onClick={onSave}
              disabled={!isDirty || saving || hasErrors}
              className="scale-press px-4 py-1.5 text-sm font-medium rounded-lg bg-blue-600 text-white hover:bg-blue-700 disabled:bg-gray-400 disabled:cursor-not-allowed inline-flex items-center"
            >
              {saving ? (
                <>
                  <svg className="w-4 h-4 mr-1.5 animate-spin" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" />
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" />
                  </svg>
                  Saving...
                </>
              ) : (
                'Save settings'
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

// Small controlled switch matching the dashboard's blue accent. Uses
// transform-only animation for the thumb so it stays smooth even when the
// dialog body is re-rendering.
const ScaleToggle: React.FC<{ checked: boolean; onChange: (next: boolean) => void }> = ({
  checked,
  onChange,
}) => (
  <button
    type="button"
    role="switch"
    aria-checked={checked}
    onClick={() => onChange(!checked)}
    className={`scale-press inline-flex items-center w-10 h-6 rounded-full p-0.5 ${
      checked ? 'bg-blue-600' : 'bg-gray-300'
    }`}
    style={{ transition: 'background-color 180ms cubic-bezier(0.23, 1, 0.32, 1), transform 160ms cubic-bezier(0.23, 1, 0.32, 1)' }}
  >
    <span
      aria-hidden
      className="w-5 h-5 bg-white rounded-full shadow"
      style={{
        transform: checked ? 'translateX(16px)' : 'translateX(0px)',
        transition: 'transform 180ms cubic-bezier(0.23, 1, 0.32, 1)',
      }}
    />
  </button>
);

export default AppDeploymentsStatusDialog;
