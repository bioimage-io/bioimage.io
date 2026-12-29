import React, { useId, useState } from 'react';
import { ModelRunnerConnection } from '../hooks/useModelRunnerConnection';
import { HYPHA_SERVER_URL } from '../config/hypha';
import { useHyphaStore } from '../store/hyphaStore';
import RunnerSiteToggle from './RunnerSiteToggle';

const FIELD = 'mt-1 w-full rounded-md border border-gray-300 px-3 py-2 text-sm text-gray-900 placeholder:text-gray-400 focus:border-blue-500 focus:outline-none focus:ring-1 focus:ring-blue-500';

/**
 * Where a validation and a test run. The same block stands in both dialogs, and it is one setting: what is
 * changed in one of them is there in the other.
 */
const RunLocationSettings: React.FC<{ connection: ModelRunnerConnection }> = ({ connection }) => {
  const isLoggedIn = useHyphaStore((state) => state.isLoggedIn);
  const { baseRunners, serverUrl, serviceIdOverride } = connection;
  const serverId = useId();
  const serviceId = useId();
  // Open from the start with something in it. After that it is for the person to open and to close.
  const [isOwnOpen, setIsOwnOpen] = useState(Boolean(serverUrl.trim()));
  const isResetting = connection.isReconnecting || connection.isConnecting;
  return (
    <section data-testid="run-location">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h4 className="text-sm font-medium text-gray-900">Where it runs</h4>
        {isLoggedIn && (
          <RunnerSiteToggle
            selected={connection.toggleSelected}
            onSelect={connection.selectSite}
            available={{ kth: baseRunners.kth.available, denbi: baseRunners.denbi.available }}
            loading={baseRunners.loading}
          />
        )}
      </div>
      <p className="mt-1 text-xs text-gray-500">The same setting for Validate format and Test model.</p>
      <details className="group mt-3" open={isOwnOpen} onToggle={(event) => setIsOwnOpen(event.currentTarget.open)}>
        <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded text-xs font-medium text-gray-600 hover:text-gray-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 [&::-webkit-details-marker]:hidden">
          <svg className="h-3.5 w-3.5 transition-transform duration-150 ease-out group-open:rotate-90" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
          </svg>
          Use your own service
        </summary>
        <div className="mt-3 space-y-3 border-l-2 border-gray-100 pl-3">
          <div>
            <label htmlFor={serviceId} className="text-xs font-medium text-gray-700">Service ID</label>
            <input
              id={serviceId}
              type="text"
              value={serviceIdOverride}
              onChange={(event) => connection.setServiceIdOverride(event.target.value)}
              placeholder={baseRunners.activeServiceId ?? ''}
              className={FIELD}
            />
          </div>
          <div>
            <label htmlFor={serverId} className="text-xs font-medium text-gray-700">Server address</label>
            <input
              id={serverId}
              type="url"
              value={serverUrl}
              onChange={(event) => connection.setServerUrl(event.target.value)}
              placeholder={HYPHA_SERVER_URL}
              className={FIELD}
            />
          </div>
          <button
            type="button"
            onClick={() => { void connection.reset(); }}
            disabled={isResetting}
            className="rounded-md border border-gray-300 bg-white px-2.5 py-1.5 text-xs font-medium text-gray-700 transition-[background-color,transform] duration-150 ease-out enabled:hover:bg-gray-50 enabled:active:scale-[0.98] disabled:opacity-60"
          >
            {isResetting ? 'Connecting again...' : 'Reset connection'}
          </button>
        </div>
      </details>
    </section>
  );
};

export default RunLocationSettings;
