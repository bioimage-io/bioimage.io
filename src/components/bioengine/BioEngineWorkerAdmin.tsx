import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';
import { useHyphaStore } from '../../store/hyphaStore';
import BioEnginePageHeader from './BioEnginePageHeader';
import BioEngineWorker from './BioEngineWorker';
import BioEngineWorkerList, { FEATURED_SERVICE_NAME, MY_WORKSPACES_ID } from './BioEngineWorkerList';
import AgentPromptBox from './AgentPromptBox';
import { buildAgentPrompt, joinIds } from './agentPrompt';
import { useWorkspaceToken } from './hooks/useWorkspaceToken';

/**
 * `/bioengine/worker-admin` — managing workers you have admin rights to.
 *
 * Two states on one route:
 *   - with `?service_id=…`, the existing worker dashboard (unchanged);
 *   - without it, the agent prompt plus a selectable list of workers.
 *
 * The dashboard lives here rather than at the old `/bioengine/worker` so that
 * "administer a worker" is one place; `/bioengine/worker` redirects, keeping
 * any bookmarked `?service_id=` intact.
 */

// Managing a worker is a longer session than setting one up, and every call the
// agent makes is authenticated, so the token needs to outlive the conversation.
const TOKEN_LIFETIME_SECONDS = 12 * 3600;
const TOKEN_LIFETIME_LABEL = '12 hours';

/**
 * One sentence naming the selected workers. What the agent can do with them
 * (deploy, build, update, stop, inspect) and that it should ask first is in the
 * skill, not here: see `agentPrompt.ts`.
 */
const buildPrompt = (workerIds: string[], token: string): string => {
  const task = workerIds.length === 0
    ? 'manage a BioEngine worker'
    : `manage the BioEngine worker${workerIds.length === 1 ? '' : 's'} ${joinIds(workerIds)}`;
  return buildAgentPrompt(task, token, `read-write for my workspace, valid for ${TOKEN_LIFETIME_LABEL}`);
};

const BioEngineWorkerAdmin: React.FC = () => {
  const [searchParams] = useSearchParams();
  const serviceId = searchParams.get('service_id');
  const { isLoggedIn } = useHyphaStore();
  const location = useLocation();

  // Arriving from the account menu's BioEngine entry: bring My Workspaces into
  // view. Router state, not a URL fragment, because the app runs on a
  // HashRouter and the fragment is already the route. Keyed on the navigation,
  // so the 10 s worker refresh never scrolls the page back.
  const scrollTarget = (location.state as { scrollTo?: string } | null)?.scrollTo;
  useEffect(() => {
    if (serviceId || scrollTarget !== MY_WORKSPACES_ID) return;
    const frame = requestAnimationFrame(() => {
      const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      document.getElementById(MY_WORKSPACES_ID)?.scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
    });
    return () => cancelAnimationFrame(frame);
  }, [location.key, scrollTarget, serviceId]);

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  // Opt-in, never minted up front. A worker admits only the admin users it was
  // configured with, so the agent does need a token, but the user may already
  // have one in the agent's environment, and a prompt carrying a credential
  // they did not ask for is a secret they did not know they were pasting.
  //
  // Scoped to read_write, NOT admin. Managing apps on a worker needs to read and
  // write artifacts in the workspace; it never needs to hand out permissions or
  // delete the workspace. Worker setup is the case that genuinely needs admin,
  // because it registers a new service against the workspace.
  const [includeToken, setIncludeToken] = useState(false);
  const { token, isGenerating: isGeneratingToken, error: tokenError, generate: generateToken, clearToken } =
    useWorkspaceToken({ permission: 'read_write', expiresInSeconds: TOKEN_LIFETIME_SECONDS });

  // The default selection is applied once, the first time the featured worker
  // shows up. The list refreshes every 10 s, so re-applying it on every poll
  // would make the worker impossible to deselect.
  const defaultApplied = useRef(false);

  // Tick mints a fresh token (its lifetime counts from issue), untick drops it
  // so it never lingers in a prompt that no longer advertises one.
  const handleIncludeToken = useCallback((next: boolean) => {
    setIncludeToken(next);
    if (next) void generateToken();
    else clearToken();
  }, [generateToken, clearToken]);

  const toggleSelect = useCallback((id: string) => {
    setSelectedIds(prev => (prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]));
  }, []);

  const handleServicesChange = useCallback((services: { id: string; name: string }[]) => {
    if (services.length === 0) return;
    const live = services.map(s => s.id);
    // Match the featured worker by name: its service id embeds a ReplicaSet
    // hash that changes on every pod roll, so a hardcoded id would go stale.
    const featured = services.find(s => s.name === FEATURED_SERVICE_NAME);

    // Seed the default only once the featured worker is actually present.
    // Workers arrive per workspace, so the first non-empty batch is often some
    // other site; latching on that would burn the one chance to apply the
    // default against a list that does not contain the worker it names, and
    // nothing would ever be selected.
    //
    // The latch is also flipped OUT here rather than inside the updater below.
    // React may invoke a state updater more than once for the same update
    // (StrictMode does exactly that in development), and a ref mutated inside
    // it would read as already-true on the second pass.
    const seedDefault = !defaultApplied.current && !!featured;
    if (seedDefault) defaultApplied.current = true;

    setSelectedIds(prev => {
      // Drop anything that has since disappeared, so the prompt never names a
      // worker that is no longer registered.
      const kept = prev.filter(id => live.includes(id));
      if (seedDefault && featured && !kept.includes(featured.id)) {
        return [...kept, featured.id];
      }
      return kept.length === prev.length ? prev : kept;
    });
  }, []);

  const prompt = useMemo(
    () => buildPrompt(selectedIds, includeToken ? token : ''),
    [selectedIds, includeToken, token],
  );

  const missingWorker = selectedIds.length === 0;

  // The dashboard brings its own full-page chrome, so it is rendered bare.
  if (serviceId) {
    return <BioEngineWorker />;
  }

  return (
    <div className="max-w-[1400px] mx-auto px-4 py-8">
      <BioEnginePageHeader backTo="/bioengine" />

      <div className="max-w-6xl mx-auto space-y-6">
        <AgentPromptBox
          title="Manage a BioEngine Worker"
          intro="Select the workers you administer below, then copy this prompt into your AI agent (Claude Code, Codex, Gemini CLI, and so on). The BioEngine skill tells it the rest. You can also open any worker's dashboard directly."
          prompt={prompt}
          disabled={missingWorker}
          disabledHint={
            isLoggedIn
              ? 'Select at least one worker below to copy its prompt'
              : 'Log in to see your BioEngine workers and select one'
          }
          selectionSummary={`${selectedIds.length} worker${selectedIds.length === 1 ? '' : 's'} selected`}
        >
          <label className={`flex items-start mt-3 ${isLoggedIn ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'}`}>
            <input
              type="checkbox"
              disabled={!isLoggedIn}
              checked={includeToken && isLoggedIn}
              data-testid="include-token"
              onChange={e => handleIncludeToken(e.target.checked)}
              className="mt-0.5 w-4 h-4 text-blue-600 border-gray-300 rounded"
            />
            <span className="ml-2 text-sm text-gray-700">
              Include a Hypha token (read-write for my workspace, valid for {TOKEN_LIFETIME_LABEL})
              {!isLoggedIn && <span className="text-gray-500"> (log in to enable)</span>}
              {isLoggedIn && includeToken && isGeneratingToken && <span className="text-gray-500"> (generating...)</span>}
              <span className="block text-xs text-gray-500">
                The agent needs one to manage a worker. Leave this off if it already has one. Treat the prompt as a secret once it carries a token.
              </span>
              {includeToken && tokenError && (
                <span className="block text-xs text-red-600">{tokenError}</span>
              )}
            </span>
          </label>
        </AgentPromptBox>

        <BioEngineWorkerList
          selectable
          selectedIds={selectedIds}
          onToggleSelect={toggleSelect}
          onServicesChange={handleServicesChange}
        />
      </div>
    </div>
  );
};

export default BioEngineWorkerAdmin;
