import React, { useMemo, useState } from 'react';

/** Ray's sentinel for "this node reports no value". It arrives from
 *  `get_status` as the literal string, not as null, so a plain truthiness
 *  check would render it. */
const NOT_AVAILABLE = 'NA';

/** Whether a node actually reported a value, as opposed to omitting it (an
 *  older worker, or a field Ray never filled) or returning the `NA` sentinel
 *  (a CPU-only node with no accelerator to describe). */
const isReported = (value?: string | null): value is string =>
  typeof value === 'string' && value.length > 0 && value !== NOT_AVAILABLE;

interface ClusterData {
  head_address?: string;
  start_time?: number | "N/A";
  mode?: string;
  cluster?: {
    total_gpu?: number;
    available_gpu?: number;
    used_gpu?: number;
    total_cpu?: number;
    available_cpu?: number;
    used_cpu?: number;
    total_memory?: number;
    available_memory?: number;
    used_memory?: number;
    total_object_store_memory?: number;
    available_object_store_memory?: number;
    used_object_store_memory?: number;
    pending_resources?: {
      actors: any[];
      jobs: any[];
      tasks: any[];
      total: number;
    };
  };
  nodes?: Record<string, {
    node_ip?: string | null;
    head?: boolean;
    total_cpu?: number;
    available_cpu?: number;
    used_cpu?: number;
    total_gpu?: number;
    available_gpu?: number;
    used_gpu?: number;
    total_gpu_memory?: number | string;
    used_gpu_memory?: number | string;
    total_memory?: number;
    available_memory?: number;
    used_memory?: number;
    total_object_store_memory?: number;
    available_object_store_memory?: number;
    used_object_store_memory?: number;
    accelerator_type?: string | null;
    /** Full GPU device name as the driver reports it, e.g. "NVIDIA A40-16C".
     *  Returned by BioEngine 0.16.11 and newer; absent on older workers. */
    gpu_device_name?: string | null;
    slurm_job_id?: string | null;
  }>;
  // bioengine 0.16.134+, gaining `scope` in 0.16.135. Absent on older workers,
  // so every read is optional and the cell renders nothing at all when the
  // object is missing.
  //
  // `state` and `detail` are the worker's own words and are displayed verbatim
  // rather than re-derived here: the worker knows which nodes the cap reached
  // and the dashboard does not. `scope` is the machine-readable companion, a
  // closed set of "cluster" | "head-only" | "none" that the worker documents as
  // switchable; a fourth value is to be shown raw rather than blank, which is
  // what rendering `state` verbatim already does.
  //
  // `size_gb` is what this worker was CONFIGURED with. It is the cap in force
  // only where `scope` is "cluster", which is why the cell labels it as
  // configured rather than presenting it as the cluster's cap.
  runtime_env_pip_cache?: {
    size_gb?: number;
    requested?: number | null;
    applied?: boolean;
    scope?: string;
    state?: string;
    detail?: string | null;
  };
  slurm_jobs?: {
    queued?: Array<{
      job_id: string;
      state?: string;
      submit_time?: number;
      pending_seconds?: number;
      reason?: string;
    }>;
    running?: Array<{
      job_id: string;
      state?: string;
      node?: string;
      start_time?: number;
      time_limit_seconds?: number;
      elapsed_seconds?: number;
      remaining_seconds?: number;
    }>;
  };
}

interface BioEngineClusterResourcesProps {
  rayCluster: ClusterData;
  workerMode?: string;
  currentTime: number;
  formatTimeInfo: (timestamp: number) => { formattedTime: string, uptime: string };
  // Map of application_id -> app status. The parent component aggregates
  // `deployments[*].replicas[]` from worker.get_app_status (bioengine 0.10.12+)
  // into a flat `replicas` array on each app. Empty / missing while an app
  // is DEPLOYING or DEPLOY_FAILED, or while a worker on an older bioengine
  // version hasn't shipped the field yet — in either case the badge silently
  // skips that node.
  bioengineApps?: Record<string, {
    application_id?: string;
    status?: string;
    replicas?: Array<{
      replica_id?: string;
      node_id?: string;
      node_ip?: string;
      node_instance_id?: string;
      state?: string;
      pid?: number;
      start_time_s?: number;
      // Set by BioEngineWorker while flattening `deployments[*].replicas[]`.
      // 'ProxyDeployment' is the fixed routing replica every app runs; user
      // deployments carry their own name.
      deployment_name?: string;
    }>;
  }>;
}

const BioEngineClusterResources: React.FC<BioEngineClusterResourcesProps> = ({ rayCluster, workerMode, currentTime, formatTimeInfo, bioengineApps }) => {
  const [nodesExpanded, setNodesExpanded] = useState(false);
  const [pendingExpanded, setPendingExpanded] = useState(false);
  const [slurmJobsExpanded, setSlurmJobsExpanded] = useState(false);

  // Present only from bioengine 0.16.134. An object with no usable field in it
  // is treated as absent, so a worker that ships the key as {} does not cost a
  // grid column to say nothing.
  const pipCache = rayCluster.runtime_env_pip_cache;
  const hasPipCache = !!pipCache && (typeof pipCache.size_gb === 'number' || !!pipCache.state);

  // Build a {node_id -> [{appId, state}, ...]} index by inverting the per-app
  // replica placements. All replica states contribute so STARTING /
  // DEPLOY_FAILED apps still surface on the node where they're placed,
  // which is what an operator needs when debugging a stuck deployment.
  // When an app has replicas in multiple states on the same node, the
  // worst non-healthy state wins so the tint is honest about trouble:
  // failure beats in-flight beats running.
  const STATE_RANK: Record<string, number> = {
    DEPLOY_FAILED: 3,
    FAILED: 3,
    STARTING: 2,
    UPDATING: 2,
    PENDING_ALLOCATION: 2,
    RECOVERING: 2,
    RUNNING: 1,
    STOPPING: 0,
    STOPPED: 0,
  };
  const nodeApps = useMemo(() => {
    const out: Record<string, Array<{ appId: string; state?: string; deployments: string[]; proxyOnly: boolean }>> = {};
    for (const [appId, app] of Object.entries(bioengineApps ?? {})) {
      const perNode: Record<string, string | undefined> = {};
      const perNodeDeployments: Record<string, Set<string>> = {};
      for (const r of app?.replicas ?? []) {
        if (!r?.node_id) continue;
        const prev = perNode[r.node_id];
        if (prev === undefined || (STATE_RANK[r.state ?? ''] ?? -1) > (STATE_RANK[prev ?? ''] ?? -1)) {
          perNode[r.node_id] = r.state;
        }
        if (r.deployment_name) {
          if (!perNodeDeployments[r.node_id]) perNodeDeployments[r.node_id] = new Set();
          perNodeDeployments[r.node_id].add(r.deployment_name);
        }
      }
      Object.entries(perNode).forEach(([nodeId, state]) => {
        const deployments = Array.from(perNodeDeployments[nodeId] ?? []).sort((a, b) => a.localeCompare(b));
        // When the only thing placed here is the routing proxy, the app isn't
        // really doing work on this node — tint it grey rather than purple.
        const proxyOnly = deployments.length > 0 && deployments.every(d => d === 'ProxyDeployment');
        if (!out[nodeId]) out[nodeId] = [];
        if (!out[nodeId].some(x => x.appId === appId)) {
          out[nodeId].push({ appId, state, deployments, proxyOnly });
        }
      });
    }
    Object.keys(out).forEach(n => out[n].sort((a, b) => a.appId.localeCompare(b.appId)));
    return out;
  }, [bioengineApps]);

  // Match the dialog's tint scheme so the two views read the same.
  const nodeAppStateClasses = (state?: string): string => {
    switch (state) {
      case 'RUNNING':
        return 'bg-purple-50 text-purple-700 border-purple-200';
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

  if (!rayCluster?.cluster && !rayCluster?.nodes) return null;

  const formatBytes = (bytes: number) => {
    return (bytes / 1024 / 1024 / 1024).toFixed(1);
  };

  // Format numbers with reasonable precision (for CPU/GPU counts)
  const formatNumber = (value: number): string => {
    if (Number.isInteger(value)) {
      return value.toString();
    }
    // Show up to 2 decimal places, but remove trailing zeros
    return parseFloat(value.toFixed(2)).toString();
  };

  const ResourceBar: React.FC<{ available?: number; total: number; used?: number; usedLabel?: string; color: string; unit?: string }> = ({ available, total, used, usedLabel, color, unit = "" }) => {
    // Support both old API (available) and new API (used)
    const usedValue = used !== undefined ? used : (available !== undefined ? total - available : 0);
    // usedLabel overrides the displayed text (e.g. "NA" when no GPU actor is
    // running to report usage) while usedValue still drives the bar width.
    const displayUsed = usedLabel !== undefined ? usedLabel : (unit === "GB" ? formatBytes(usedValue) : formatNumber(usedValue));
    const displayTotal = unit === "GB" ? formatBytes(total) : formatNumber(total);

    if (total === 0) {
      return (
        <div className="flex items-center space-x-2">
          <span className="text-sm font-medium text-gray-700 w-20">0{unit} / 0{unit}</span>
          <div className="flex-1 bg-gray-200 rounded-full h-2">
            <div className="bg-gray-300 h-2 rounded-full w-full"></div>
          </div>
        </div>
      );
    }

    return (
      <div className="flex items-center space-x-2">
        <span className="text-sm font-medium text-gray-700 w-20">{displayUsed}{usedLabel === undefined ? unit : ''} / {displayTotal}{unit}</span>
        <div className="flex-1 bg-gray-200 rounded-full h-2">
          <div
            className={`h-2 rounded-full transition-all duration-300 ${color}`}
            style={{ width: `${(usedValue / total) * 100}%` }}
          ></div>
        </div>
      </div>
    );
  };

  // Helper function to format cluster mode
  const formatClusterMode = (mode: string): string => {
    switch (mode) {
      case 'slurm':
        return 'SLURM';
      case 'single-machine':
        return 'Single Machine';
      case 'external-cluster':
        return 'External Cluster';
      default:
        return mode;
    }
  };

  const ResourceCard: React.FC<{
    title: string;
    available?: number;
    used?: number;
    total: number;
    color: string;
    bgColor: string;
    unit?: string;
  }> = ({ title, available, used, total, color, bgColor, unit = "" }) => {
    // Support both old API (available) and new API (used)
    const usedValue = used !== undefined ? used : (available !== undefined ? total - available : 0);
    const percentage = total > 0 ? Math.round((usedValue / total) * 100) : 0;
    const displayUsed = unit === "GB" ? formatBytes(usedValue) : formatNumber(usedValue);
    const displayTotal = unit === "GB" ? formatBytes(total) : formatNumber(total);

    return (
      <div className={`${bgColor} rounded-xl p-4`}>
        <div className="flex items-center justify-between mb-2">
          <span className={`text-sm font-medium ${color.replace('bg-', 'text-')}`}>{title}</span>
          <span className={`text-xs ${color.replace('bg-', 'text-').replace('600', '500')}`}>
            {percentage}% used
          </span>
        </div>
        <div className={`text-lg font-bold ${color.replace('bg-', 'text-').replace('600', '800')} mb-2`}>
          {displayUsed}{unit} / {displayTotal}{unit}
        </div>
        <div className={`w-full ${color.replace('bg-', 'bg-').replace('600', '200')} rounded-full h-2`}>
          <div
            className={`${color} h-2 rounded-full transition-all duration-300`}
            style={{ width: total > 0 ? `${percentage}%` : '0%' }}
          ></div>
        </div>
      </div>
    );
  };

  return (
    <div className="bg-white/80 backdrop-blur-sm rounded-2xl shadow-sm border border-white/20 mb-8 hover:shadow-md transition-all duration-200">
      <div className="p-6">
        <div className="flex justify-between items-center mb-6">
          <div className="flex items-center">
            <div className="w-10 h-10 bg-gradient-to-r from-green-500 to-green-600 rounded-xl flex items-center justify-center mr-3">
              <svg className="w-5 h-5 text-white" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2v-8a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
              </svg>
            </div>
            <h3 className="text-lg font-semibold text-gray-800">Cluster Status</h3>
          </div>
        </div>

        {/* Cluster Information */}
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4 mb-6 p-4 bg-gray-50 rounded-xl">
          {/* Mode */}
          {(workerMode || rayCluster.mode) && (
            <div>
              <span className="text-xs font-medium text-gray-500 block">Mode</span>
              <span className="text-sm font-semibold text-gray-900">{formatClusterMode(workerMode || rayCluster.mode || '')}</span>
            </div>
          )}
          {/* Head Address */}
          {rayCluster.head_address && (
            <div className={hasPipCache ? 'md:col-span-2' : 'md:col-span-3'}>
              <span className="text-xs font-medium text-gray-500 block">Head Address</span>
              <span className="text-sm font-mono text-gray-900 truncate block" title={rayCluster.head_address}>
                {rayCluster.head_address}
              </span>
            </div>
          )}
          {/* Pip cache cap. Only rendered when the worker reports it, so an
              older worker loses the cell rather than showing a blank one.

              The size is labelled CONFIGURED rather than presented as the cap
              in force. Those are the same thing only where `scope` is
              "cluster". On a SLURM worker the cap reaches the head node and the
              compute-node raylets keep Ray's default, which the worker reports
              as scope "head-only". Saying "configured" is true in every mode
              and on every worker version, including the 0.16.134 workers whose
              `applied` could not distinguish SLURM at all, and it costs the
              reader nothing. */}
          {hasPipCache && pipCache && (
            <div>
              <span className="text-xs font-medium text-gray-500 block">Pip Cache</span>
              <span className="text-sm font-semibold text-gray-900">
                {typeof pipCache.size_gb === 'number'
                  ? `${pipCache.size_gb} GB configured`
                  : 'size not reported'}
              </span>
              {/* The state is shown in EVERY case, not only when something is
                  wrong, so "applied" is stated rather than inferred from the
                  absence of a chip. It is muted when the cap is in force across
                  the cluster and highlighted otherwise, and the text is always
                  the worker's own, including a value this build has never seen. */}
              {pipCache.state && (
                <span
                  className={
                    pipCache.applied === true
                      ? 'mt-1 inline-block rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-600'
                      : 'mt-1 inline-block rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800'
                  }
                >
                  {pipCache.state}
                </span>
              )}
              {/* The reason is the most useful text this field carries, so it is
                  visible rather than a title attribute. A title is unreachable
                  by keyboard and by touch, and nothing on the page hints that it
                  is there. */}
              {pipCache.detail && (
                <span className="mt-1 block text-xs leading-snug text-gray-600">{pipCache.detail}</span>
              )}
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-6 mb-6">
          {/* CPU Usage */}
          <ResourceCard
            title="CPU Cores"
            available={rayCluster.cluster?.available_cpu}
            used={rayCluster.cluster?.used_cpu}
            total={rayCluster.cluster?.total_cpu || 0}
            color="bg-blue-600"
            bgColor="bg-gradient-to-br from-blue-50 to-blue-100"
          />

          {/* GPU Usage */}
          <ResourceCard
            title="GPU Cards"
            available={rayCluster.cluster?.available_gpu}
            used={rayCluster.cluster?.used_gpu}
            total={rayCluster.cluster?.total_gpu || 0}
            color="bg-purple-600"
            bgColor="bg-gradient-to-br from-purple-50 to-purple-100"
          />

          {/* Memory Usage */}
          <ResourceCard
            title="Memory"
            available={rayCluster.cluster?.available_memory}
            used={rayCluster.cluster?.used_memory}
            total={rayCluster.cluster?.total_memory || 0}
            color="bg-orange-600"
            bgColor="bg-gradient-to-br from-orange-50 to-orange-100"
            unit="GB"
          />

          {/* Object Store Memory Usage */}
          <ResourceCard
            title="Object Store"
            available={rayCluster.cluster?.available_object_store_memory}
            used={rayCluster.cluster?.used_object_store_memory}
            total={rayCluster.cluster?.total_object_store_memory || 0}
            color="bg-teal-600"
            bgColor="bg-gradient-to-br from-teal-50 to-teal-100"
            unit="GB"
          />
        </div>

        {/* Expandable Nodes Section */}
        {rayCluster.nodes && Object.keys(rayCluster.nodes).length > 0 && (
          <div className="border-t border-gray-200 pt-6">
            <button
              onClick={() => setNodesExpanded(!nodesExpanded)}
              className="flex items-center justify-between w-full text-left p-3 bg-gray-50 rounded-xl hover:bg-gray-100 transition-colors duration-200"
            >
              <div className="flex items-center">
                <svg className="w-5 h-5 text-gray-600 mr-2" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 12h14M5 12a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v4a2 2 0 01-2 2M5 12a2 2 0 00-2 2v4a2 2 0 002 2h14a2 2 0 002-2v-4a2 2 0 00-2-2m-2-4h.01M17 16h.01" />
                </svg>
                <span className="font-medium text-gray-700">
                  Nodes ({Object.keys(rayCluster.nodes).length})
                </span>
              </div>
              <svg
                className={`w-5 h-5 text-gray-500 transition-transform duration-200 ${nodesExpanded ? 'rotate-180' : ''}`}
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
              >
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
              </svg>
            </button>

            {nodesExpanded && (() => {
              let workerNodeNumber = 0;
              const sortedNodes = Object.entries(rayCluster.nodes).sort(([, a], [, b]) => {
                if (a.head === b.head) {
                  return 0;
                }
                return a.head ? -1 : 1;
              });

              return (
              <div className="mt-4 space-y-3 animate-slideUp">
                {sortedNodes.map(([nodeId, node]) => {
                  const nodeLabel = node.head ? 'Head Node' : `Worker Node ${++workerNodeNumber}`;

                  return (
                  <div key={nodeId} className="bg-white border border-gray-200 rounded-xl p-4">
                    <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                      <div className="lg:col-span-1">
                        <div className="flex items-center mb-3">
                          <div className="w-2 h-2 bg-green-500 rounded-full mr-2"></div>
                          <span className="font-medium text-gray-800">
                            {nodeLabel}
                          </span>
                        </div>
                        <div className="space-y-2 text-sm">
                          <div className="flex flex-col">
                            <span className="text-gray-600">Node ID:</span>
                            <span className="text-gray-900 font-mono text-xs break-all" title={nodeId}>
                              {nodeId}
                            </span>
                          </div>
                          {node.node_ip && (
                            <div className="flex justify-between">
                              <span className="text-gray-600">IP Address:</span>
                              <span className="text-gray-900 font-mono">{node.node_ip}</span>
                            </div>
                          )}
                          {/* The real device name first, because that is what
                              tells a reader which card they actually get.
                              `accelerator_type` is Ray's schedulable label and
                              is truncated to a single letter on consumer cards
                              ("G" for a GeForce), so it cannot stand in for
                              the device name. Both are shown, matching
                              `_format_gpu_label` in the BioEngine CLI. A worker
                              older than 0.16.11 omits the device name and
                              degrades to the label alone. */}
                          {isReported(node.gpu_device_name) && (
                            <div className="flex justify-between">
                              <span className="text-gray-600">GPU:</span>
                              <span className="text-gray-900 font-semibold text-right">{node.gpu_device_name}</span>
                            </div>
                          )}
                          {isReported(node.accelerator_type) && (
                            <div className="flex justify-between">
                              <span
                                className="text-gray-600"
                                title="The label Ray schedules on, which you pass as accelerator_type when requesting a GPU. Ray shortens it for consumer cards."
                              >
                                Accelerator Type:
                              </span>
                              <span className="text-gray-900 font-semibold">{node.accelerator_type}</span>
                            </div>
                          )}
                          {nodeApps[nodeId] && nodeApps[nodeId].length > 0 && (
                            <div className="flex flex-col">
                              <span className="text-gray-600">Apps placed here:</span>
                              <div className="mt-1 flex flex-wrap gap-1">
                                {nodeApps[nodeId].map(({ appId, state, deployments, proxyOnly }) => {
                                  // A proxy-only placement is shown grey; the
                                  // real state tint stays otherwise so trouble
                                  // (STARTING / FAILED) is never hidden.
                                  const tint = proxyOnly && state === 'RUNNING'
                                    ? 'bg-gray-100 text-gray-600 border-gray-300'
                                    : nodeAppStateClasses(state);
                                  return (
                                    <span key={appId} className="relative inline-block group">
                                      <span
                                        className={`inline-block px-2 py-0.5 text-xs font-medium rounded font-mono break-all border ${tint}`}
                                      >
                                        {appId}{state && state !== 'RUNNING' ? ` (${state})` : ''}
                                      </span>
                                      {deployments.length > 0 && (
                                        <span
                                          role="tooltip"
                                          className="pointer-events-none absolute bottom-full left-1/2 z-20 mb-1.5 -translate-x-1/2 origin-bottom scale-95 rounded-md bg-gray-900 px-2 py-1 text-left opacity-0 shadow-lg transition duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] group-hover:scale-100 group-hover:opacity-100"
                                        >
                                          <span className="block whitespace-nowrap text-[10px] font-medium uppercase tracking-wide text-gray-400">
                                            Deployments on this node
                                          </span>
                                          {deployments.map(d => (
                                            <span key={d} className="block whitespace-nowrap font-mono text-xs text-white">
                                              {d}
                                            </span>
                                          ))}
                                        </span>
                                      )}
                                    </span>
                                  );
                                })}
                              </div>
                            </div>
                          )}
                          {node.slurm_job_id && (
                            <div className="flex justify-between">
                              <span className="text-gray-600">SLURM Job ID:</span>
                              <span className="text-gray-900 font-mono">{node.slurm_job_id}</span>
                            </div>
                          )}
                        </div>
                      </div>
                      <div className="lg:col-span-2">
                        <h4 className="font-medium text-gray-700 mb-3">Resource Usage</h4>
                        <div className="space-y-3 text-sm">
                          <div>
                            <span className="text-gray-600 text-xs">CPU Cores</span>
                            <ResourceBar
                              available={node.available_cpu}
                              used={node.used_cpu}
                              total={node.total_cpu || 0}
                              color="bg-blue-600"
                            />
                          </div>
                          <div>
                            <span className="text-gray-600 text-xs">GPU Cards</span>
                            <ResourceBar
                              available={node.available_gpu}
                              used={node.used_gpu}
                              total={node.total_gpu || 0}
                              color="bg-purple-600"
                            />
                          </div>
                          {(node.total_gpu !== undefined && node.total_gpu > 0 && node.total_gpu_memory !== undefined && node.total_gpu_memory !== null) && (
                            <div>
                              <span className="text-gray-600 text-xs">GPU Memory</span>
                              {typeof node.total_gpu_memory === 'number' ? (
                                <ResourceBar
                                  used={typeof node.used_gpu_memory === 'number' ? node.used_gpu_memory : 0}
                                  usedLabel={typeof node.used_gpu_memory === 'number' ? undefined : 'NA'}
                                  total={node.total_gpu_memory}
                                  color="bg-indigo-600"
                                  unit="GB"
                                />
                              ) : (
                                <div className="text-xs text-gray-600 mt-1">
                                  {node.used_gpu_memory || 'NA'} / {node.total_gpu_memory || 'NA'}
                                </div>
                              )}
                            </div>
                          )}
                          <div>
                            <span className="text-gray-600 text-xs">Memory</span>
                            <ResourceBar
                              available={node.available_memory}
                              used={node.used_memory}
                              total={node.total_memory || 0}
                              color="bg-orange-600"
                              unit="GB"
                            />
                          </div>
                          <div>
                            <span className="text-gray-600 text-xs">Object Store</span>
                            <ResourceBar
                              available={node.available_object_store_memory}
                              used={node.used_object_store_memory}
                              total={node.total_object_store_memory || 0}
                              color="bg-teal-600"
                              unit="GB"
                            />
                          </div>
                        </div>
                      </div>
                    </div>
                  </div>
                  );
                })}
              </div>
              );
            })()}
          </div>
        )}

        {/* Expandable Pending Resources Section — yellow when total > 0, grey when empty */}
        {rayCluster.cluster?.pending_resources && (() => {
          const pending = rayCluster.cluster.pending_resources;
          const total = pending.total || 0;
          const isActive = total > 0;
          const btnBg = isActive ? 'bg-yellow-50 hover:bg-yellow-100' : 'bg-gray-50 hover:bg-gray-100';
          const iconColor = isActive ? 'text-yellow-600' : 'text-gray-500';
          const textColor = isActive ? 'text-yellow-800' : 'text-gray-700';
          const chevronColor = isActive ? 'text-yellow-600' : 'text-gray-500';
          const innerBorder = isActive ? 'border-yellow-200' : 'border-gray-200';
          const innerDot = isActive ? 'bg-yellow-500' : 'bg-gray-400';
          const countColor = isActive ? 'text-yellow-700' : 'text-gray-600';
          return (
            <div className="border-t border-gray-200 pt-6 mt-6">
              <button
                onClick={() => setPendingExpanded(!pendingExpanded)}
                className={`flex items-center justify-between w-full text-left p-3 rounded-xl transition-colors duration-200 ${btnBg}`}
              >
                <div className="flex items-center">
                  <svg className={`w-5 h-5 mr-2 ${iconColor}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
                  </svg>
                  <span className={`font-medium ${textColor}`}>
                    Pending Resources (Total: {total})
                  </span>
                </div>
                <svg
                  className={`w-5 h-5 transition-transform duration-200 ${chevronColor} ${pendingExpanded ? 'rotate-180' : ''}`}
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                </svg>
              </button>

              {pendingExpanded && (
                <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-4 animate-slideUp">
                  {[
                    { name: 'Actors', count: pending.actors.length },
                    { name: 'Jobs', count: pending.jobs.length },
                    { name: 'Tasks', count: pending.tasks.length },
                  ].map(({ name, count }) => (
                    <div key={name} className={`bg-white border rounded-xl p-4 ${innerBorder}`}>
                      <div className="flex items-center mb-2">
                        <div className={`w-3 h-3 rounded-full mr-2 ${innerDot}`}></div>
                        <span className="font-medium text-gray-800">{name}</span>
                      </div>
                      <div className={`text-lg font-bold ${countColor}`}>{count}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })()}

        {/* Expandable SLURM Jobs Section — only when there are queued/running jobs */}
        {(() => {
          const queuedRaw = rayCluster.slurm_jobs?.queued || [];
          const runningRaw = rayCluster.slurm_jobs?.running || [];
          if (queuedRaw.length + runningRaw.length === 0) return null;

          // Most recently submitted on top within each group
          const queued = [...queuedRaw].sort((a, b) => (b.submit_time || 0) - (a.submit_time || 0));
          const running = [...runningRaw].sort((a, b) => (b.start_time || 0) - (a.start_time || 0));

          const formatMinutes = (seconds?: number): string => {
            const m = Math.max(0, Math.round((seconds || 0) / 60));
            return `${m}m`;
          };

          // Yellow when there are pending resources, grey otherwise
          const pendingTotal = rayCluster.cluster?.pending_resources?.total || 0;
          const isActive = pendingTotal > 0;
          const btnBg = isActive ? 'bg-yellow-50 hover:bg-yellow-100' : 'bg-gray-50 hover:bg-gray-100';
          const iconColor = isActive ? 'text-yellow-600' : 'text-gray-600';
          const textColor = isActive ? 'text-yellow-800' : 'text-gray-700';
          const chevronColor = isActive ? 'text-yellow-600' : 'text-gray-500';

          return (
            <div className="border-t border-gray-200 pt-6 mt-6">
              <button
                onClick={() => setSlurmJobsExpanded(!slurmJobsExpanded)}
                className={`flex items-center justify-between w-full text-left p-3 rounded-xl transition-colors duration-200 ${btnBg}`}
              >
                <div className="flex items-center">
                  <svg className={`w-5 h-5 mr-2 ${iconColor}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11H5m14 0a2 2 0 012 2v6a2 2 0 01-2 2H5a2 2 0 01-2-2v-6a2 2 0 012-2m14 0V9a2 2 0 00-2-2M5 11V9a2 2 0 012-2m0 0V5a2 2 0 012-2h6a2 2 0 012 2v2M7 7h10" />
                  </svg>
                  <span className={`font-medium ${textColor}`}>
                    SLURM Jobs ({queued.length} queued, {running.length} running)
                  </span>
                </div>
                <svg
                  className={`w-5 h-5 transition-transform duration-200 ${chevronColor} ${slurmJobsExpanded ? 'rotate-180' : ''}`}
                  fill="none"
                  stroke="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                </svg>
              </button>

              {slurmJobsExpanded && (
                <div className="mt-4 space-y-3 animate-slideUp">
                  {queued.map((job) => (
                    <div key={`q-${job.job_id}`} className="bg-white border border-gray-200 rounded-xl p-4">
                      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                        <div className="lg:col-span-1">
                          <div className="flex items-center mb-3">
                            <div className="w-2 h-2 bg-yellow-500 rounded-full mr-2"></div>
                            <span className="font-medium text-gray-800">Job #{job.job_id}</span>
                          </div>
                          <div className="space-y-2 text-sm">
                            {job.state && (
                              <div className="flex justify-between">
                                <span className="text-gray-600">State:</span>
                                <span className="text-gray-900 font-semibold">{job.state}</span>
                              </div>
                            )}
                          </div>
                        </div>
                        <div className="lg:col-span-2">
                          <h4 className="font-medium text-gray-700 mb-3">Timing</h4>
                          <div className="space-y-2 text-sm">
                            <div className="flex justify-between">
                              <span className="text-gray-600">Waiting:</span>
                              <span className="text-gray-900">{formatMinutes(job.pending_seconds)}</span>
                            </div>
                            {job.reason && (
                              <div className="flex justify-between">
                                <span className="text-gray-600">Reason:</span>
                                <span className="text-gray-900 font-mono">{job.reason}</span>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                  {running.map((job) => (
                    <div key={`r-${job.job_id}`} className="bg-white border border-gray-200 rounded-xl p-4">
                      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                        <div className="lg:col-span-1">
                          <div className="flex items-center mb-3">
                            <div className="w-2 h-2 bg-green-500 rounded-full mr-2"></div>
                            <span className="font-medium text-gray-800">Job #{job.job_id}</span>
                          </div>
                          <div className="space-y-2 text-sm">
                            {job.state && (
                              <div className="flex justify-between">
                                <span className="text-gray-600">State:</span>
                                <span className="text-gray-900 font-semibold">{job.state}</span>
                              </div>
                            )}
                            {job.node && (
                              <div className="flex justify-between">
                                <span className="text-gray-600">Node:</span>
                                <span className="text-gray-900 font-mono">{job.node}</span>
                              </div>
                            )}
                          </div>
                        </div>
                        <div className="lg:col-span-2">
                          <h4 className="font-medium text-gray-700 mb-3">Timing</h4>
                          <div className="space-y-2 text-sm">
                            <div className="flex justify-between">
                              <span className="text-gray-600">Started:</span>
                              <span className="text-gray-900">{formatMinutes(job.elapsed_seconds)} ago</span>
                            </div>
                            <div className="flex justify-between">
                              <span className="text-gray-600">Remaining:</span>
                              <span className="text-gray-900">{formatMinutes(job.remaining_seconds)}</span>
                            </div>
                            {job.time_limit_seconds !== undefined && (
                              <div className="flex justify-between">
                                <span className="text-gray-600">Time limit:</span>
                                <span className="text-gray-900">{formatMinutes(job.time_limit_seconds)}</span>
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })()}
      </div>
    </div>
  );
};

export default BioEngineClusterResources;
