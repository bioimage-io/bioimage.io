import React, { useState, useEffect, useImperativeHandle, forwardRef } from 'react';
import { useHyphaStore } from '../store/hyphaStore';
import { BeakerIcon } from '@heroicons/react/24/outline';
import { ModelRunnerConnection } from '../hooks/useModelRunnerConnection';
import TestDetailsDialog, { ProgressInfo } from './TestDetailsDialog';
import TestOptions from './TestOptions';
import RunSplitButton from './RunSplitButton';
import RunLocationSettings from './RunLocationSettings';
import { resolveTestReportUrl } from '../utils/urlHelpers';
import { buildTestFailure, isRunnerErrorResult } from '../utils/testRunOutcome';
import { isServiceAway, isUnknownRun, MODEL_TESTING_AWAY, ServiceAwayError, TEST_RUN_GONE, TEST_RUN_OUT_OF_SIGHT } from '../utils/runAvailability';
import { saveRunId, loadRunId, clearRunId } from '../utils/runPersistence';
import { isRuntimeStartingError } from '../utils/runnerErrors';
import { logFailure } from '../utils/failureLog';

interface TestResult {
  name: string;
  status: 'passed' | 'failed';
  type?: string;
  env?: [string, string][];
  /**
   * Environment the report was produced in. `custom` means the model's own
   * conda env (bioimageio.core runtime_env="as-described"); `standard` means
   * the runner's serving venv. Used to seed the custom-environment toggle so a
   * re-test inherits the previous report's environment (see the seed effect).
   */
  test_environment?: 'custom' | 'standard';
  details: Array<{
    name: string;
    status: 'passed' | 'failed';
    errors: Array<{
      msg: string;
      loc: string[];
    }>;
    warnings: Array<{
      msg: string;
      loc: string[];
    }>;
  }>;
}

interface ModelTesterProps {
  /** What is tested, when it is not what the page shows: a test gets the files of the server. */
  notTested?: string;
  artifactId?: string;
  isStaged?: boolean;
  isDisabled?: boolean;
  className?: string;
  onTestComplete?: (result?: TestResult) => void | Promise<void>;
  /**
   * Fired when a test run is actually initiated (before any result), so a parent
   * can record that the user has run Test Model at least once this session.
   */
  onTestStart?: () => void;
  /** Where it runs. The page's one connection, shared with Validate format. */
  connection: ModelRunnerConnection;
  /**
   * Existing test report fetched from the test-report collection (model-runner
   * v1.13.2+). Shown in the result pill before the user runs a fresh test.
   */
  storedTestReport?: TestResult | null;
  /**
   * When true, the stored test report is considered outdated relative to the
   * current artifact state. The pill is rendered grey to signal this.
   */
  isStoredReportOutdated?: boolean;
}

export interface ModelTesterHandle {
  /** Fire the same test-run the built-in button would fire, honoring the current props. */
  runTest: () => Promise<void>;
}

export type { TestResult };

const sleep = (ms: number) => new Promise<void>(r => setTimeout(r, ms));

const ModelTester = forwardRef<ModelTesterHandle, ModelTesterProps>(({
  artifactId,
  isStaged,
  isDisabled,
  onTestComplete,
  onTestStart,
  className = '',
  connection,
  notTested,
  storedTestReport,
  isStoredReportOutdated = false,
}, ref) => {
  const { server, isLoggedIn } = useHyphaStore();
  const { activeRunner, hasAny, loading: runnersLoading, selected, activeServiceId, reportAway } = connection.modelRunners;
  // deNBI's conda env builds currently fail on an unfixable clock skew, so the
  // custom-environment test option is disabled while that site is selected.
  const customEnvDisabled = selected === 'denbi';
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [loadingStep, setLoadingStep] = useState<string>('');
  const [progressInfo, setProgressInfo] = useState<ProgressInfo | null>(null);
  // After a run finishes we keep showing the step timeline; the user opens the
  // report explicitly. `showReport` flips to true on that click (and is true by
  // default so opening a stored report via the pill goes straight to it).
  const [showReport, setShowReport] = useState(true);
  // Why a run has ended without a result, while its dialog is open.
  const [endedWithout, setEndedWithout] = useState<string | null>(null);
  const [customEnvironment, setCustomEnvironment] = useState(false);
  // Whether the user has flipped the custom-environment toggle themselves. Once
  // true, the report-derived default (below) stops seeding it so an explicit
  // choice is never clobbered when a stored report loads or the site changes.
  const [customEnvUserSet, setCustomEnvUserSet] = useState(false);
  const [skipCache, setSkipCache] = useState(false);
  // A persisted, still-valid test_run_id for THIS model found on mount — a run
  // that was in flight before a page refresh. Surfaced as a click-to-resume
  // badge (we do not auto-open the dialog).
  const [resumableRunId, setResumableRunId] = useState<string | null>(null);
  // The test_run_id of the run currently being driven (for the Cancel button).
  // Null when no run is in flight.
  const [activeTestRunId, setActiveTestRunId] = useState<string | null>(null);
  // True while a cancel request is being sent to the runner.
  const [isCancelling, setIsCancelling] = useState(false);

  const modelId = artifactId ? artifactId.split('/').pop() : undefined;

  // Surface a resumable in-flight run for this model (survives page refresh).
  useEffect(() => {
    setResumableRunId(modelId ? loadRunId('test', modelId) : null);
  }, [modelId]);

  // deNBI cannot build custom conda environments right now (clock skew), so if
  // the user had the option enabled and switches to deNBI, clear it so the test
  // request never asks deNBI for a custom environment.
  useEffect(() => {
    if (customEnvDisabled) setCustomEnvironment(false);
  }, [customEnvDisabled]);

  // The model-runner defaults custom_environment to the previous report's
  // environment (staged report for staged tests, published for published) when
  // the caller does not specify one. Mirror that in the UI: seed the toggle from
  // the stored report's `test_environment` so its default reflects (and re-sends)
  // the inherited setting. The parent already loads `storedTestReport` from the
  // slot matching `isStaged`, so no slot logic is needed here. Skipped once the
  // user sets the toggle, or while deNBI (which cannot build custom envs) is the
  // active site (handled by the effect above).
  const reportPrefersCustomEnv = storedTestReport?.test_environment === 'custom';
  useEffect(() => {
    if (customEnvUserSet || customEnvDisabled) return;
    setCustomEnvironment(reportPrefersCustomEnv);
  }, [reportPrefersCustomEnv, customEnvUserSet, customEnvDisabled]);

  // Freeze the timeline if a run ended without a completion timestamp (e.g. an
  // error before any result arrived), so the last step stops ticking.
  const freezeTimeline = () =>
    setProgressInfo(prev =>
      prev?.version === 'v2' && prev.completedAt == null && prev.resultTime == null
        ? { ...prev, completedAt: Date.now() / 1000 }
        : prev
    );

  // Nobody answers. That is no result: the run may well go on, and it can be picked up again. Only when the
  // service says that it does not have the run is there nothing to come back to.
  const stopWithoutResult = (error?: unknown) => {
    if (error === undefined || isServiceAway(error)) {
      reportAway();
      setEndedWithout(MODEL_TESTING_AWAY);
    } else if (isUnknownRun(error)) {
      if (modelId) clearRunId('test', modelId);
      setEndedWithout(TEST_RUN_GONE);
    } else {
      setEndedWithout(TEST_RUN_OUT_OF_SIGHT);
    }
    setLoadingStep('');
    setIsLoading(false);
    setResumableRunId(modelId ? loadRunId('test', modelId) : null);
  };

  // Poll an existing test_run_id to completion, updating the timeline each tick,
  // then finalize the result. Shared by a fresh run (runTest) and a resumed run
  // (resumeTest). `runner` is the active model-runner service. Timestamps are
  // taken straight from the runner status (trusted as-is, no clock correction).
  const driveTestRun = async (runner: any, test_run_id: string) => {
    // Load the authoritative report from the test-report collection rather than
    // the inline `result`. The runner commits it before exposing `result`; we
    // poll briefly (cache-busted) until the stored copy matches THIS run.
    const loadStoredReport = async (expectedTestedAt?: number): Promise<TestResult | null> => {
      const base = resolveTestReportUrl(artifactId!, !!isStaged);
      for (let attempt = 0; attempt < 5; attempt++) {
        try {
          const res = await fetch(`${base}&t=${Date.now()}`);
          if (res.ok) {
            const report = await res.json();
            if (expectedTestedAt == null || Number(report?.tested_at) === Number(expectedTestedAt)) {
              return report as TestResult;
            }
          }
        } catch { /* transient — retry */ }
        await sleep(1500);
      }
      return null;
    };

    let finalResult: TestResult | null = null;
    const MAX_POLLS = 120; // 6 minutes at 3s inter-poll delay

    // Expose the run id so the Cancel button can target it.
    setActiveTestRunId(test_run_id);

    // A status poll that throws says nothing about the model — the run is
    // already submitted and keeps going on the runner regardless. Treating one
    // failed poll as a failed test reported "Test Failed" for models that went
    // on to pass, so tolerate a short burst of RPC trouble (websocket blip,
    // service re-resolution) and only give up after several in a row.
    const MAX_CONSECUTIVE_POLL_ERRORS = 4;
    let consecutivePollErrors = 0;

    try {
      for (let i = 0; i < MAX_POLLS; i++) {
        let status: any;
        try {
          status = await runner.get_test_status({ test_run_id, _rkwargs: true });
          consecutivePollErrors = 0;
        } catch (pollErr) {
          consecutivePollErrors++;
          console.warn(
            `get_test_status failed (${consecutivePollErrors}/${MAX_CONSECUTIVE_POLL_ERRORS}):`,
            pollErr,
          );
          if (consecutivePollErrors >= MAX_CONSECUTIVE_POLL_ERRORS) {
            // Out of contact. The run id stays persisted, so a reload resumes.
            // Worth recording where an individual retry is not: this one ends
            // the run, and the service id says WHICH replica stopped answering.
            logFailure(pollErr, {
              operation: 'bioengine',
              step: `get_test_status (gave up after ${consecutivePollErrors})`,
              artifactId,
              version: isStaged ? 'stage' : undefined,
              serviceId: activeServiceId ?? undefined,
            });
            stopWithoutResult(pollErr);
            return; // the finally below still runs
          }
          await sleep(3000);
          continue;
        }

        // v1.15.23 status: per-step `stages` (model_download/env_setup/run with
        // start/end/queue_position) + submitted_at/completed_at + result. Legacy
        // flat fields kept as a fallback. v1.15.36 adds the coarse `state`.
        const { stages, state, submitted_at, queue_position, model_download, env_setup, running, result, completed_at } = status;

        setProgressInfo({
          version: 'v2',
          submittedAt: submitted_at ?? null,
          stages: stages ?? null,
          state: state ?? null,
          queuePosition: queue_position ?? 0,
          modelDownload: model_download ?? null,
          envSetup: env_setup ?? null,
          running: running ?? null,
          completedAt: completed_at ?? null,
        });

        // Text label for aria / fallback — prefer the per-step stages.
        const runQ = stages?.run?.queue_position;
        const envQ = stages?.env_setup?.queue_position;
        if ((runQ ?? 0) > 0) {
          setLoadingStep(`Waiting for a GPU slot (${runQ} ahead)...`);
        } else if (stages?.run?.start != null || running != null) {
          setLoadingStep('Running tests...');
        } else if ((envQ ?? 0) > 0) {
          setLoadingStep(`Waiting to build the environment (${envQ} ahead)...`);
        } else if (stages?.env_setup?.start != null || env_setup != null) {
          setLoadingStep('Setting up environment...');
        } else if (stages?.model_download?.start != null || model_download != null) {
          setLoadingStep('Downloading model...');
        } else if ((queue_position ?? 0) > 0) {
          setLoadingStep(`In queue (position ${queue_position})...`);
        } else {
          setLoadingStep('Starting...');
        }

        if (result != null) {
          console.log('Test completed. Result:', result);
          // A completion (success or error result) — stop persisting the run id.
          if (modelId) clearRunId('test', modelId);

          // A cancelled run is terminal but has no report: mark the timeline
          // cancelled and stop, without a red failure or marking as tested.
          const cancelled =
            state === 'cancelled' ||
            (typeof result === 'object' && (result as any).error === 'cancelled');
          if (cancelled) {
            setProgressInfo(prev => prev?.version === 'v2'
              ? { ...prev, state: 'cancelled', resultTime: Date.now() / 1000, completedAt: prev.completedAt ?? completed_at ?? Date.now() / 1000 }
              : prev);
            setLoadingStep('');
            setIsLoading(false);
            return; // finally still runs (clears run id + cancelling flag)
          }

          // Value check, not key presence: `'error' in result` is true for
          // `{error: null}` too, which would render a passing run as failed.
          if (isRunnerErrorResult(result)) {
            if (isRuntimeStartingError(result.error)) {
              stopWithoutResult();
              return;
            }
            finalResult = buildTestFailure(result.error as string);
          } else {
            setProgressInfo(prev => prev?.version === 'v2'
              ? { ...prev, resultTime: Date.now() / 1000, completedAt: prev.completedAt ?? completed_at ?? Date.now() / 1000 }
              : prev);
            const expectedTestedAt = (result as any)?.tested_at;
            finalResult = (await loadStoredReport(expectedTestedAt)) ?? (result as TestResult);
          }
          break;
        }

        await sleep(3000);
      }

      if (!finalResult) {
        // Timed out: leave the persisted run id in place so a refresh can resume.
        finalResult = {
          name: 'Test Timed Out',
          status: 'failed',
          details: [{
            name: 'Timeout',
            status: 'failed',
            errors: [{ msg: 'Test did not complete within the expected time. It may still be running. Reload the page later to see the result.', loc: ['test'] }],
            warnings: [],
          }],
        };
      }

      setTestResult(finalResult);
      if (onTestComplete) {
        try {
          await onTestComplete(finalResult);
        } catch (refreshErr) {
          logFailure(refreshErr, { operation: 'bioengine', step: 'post-test-refresh', artifactId, version: isStaged ? 'stage' : undefined, serviceId: activeServiceId ?? undefined });
        }
      }
    } catch (err) {
      logFailure(err, { operation: 'bioengine', step: 'test', artifactId, version: isStaged ? 'stage' : undefined, serviceId: activeServiceId ?? undefined });
      if (isServiceAway(err)) {
        stopWithoutResult();
        freezeTimeline();
        return;
      }
      const failureResult = buildTestFailure(err, `Failed to run model test: ${err}`);
      setTestResult(failureResult);
      if (onTestComplete) {
        try {
          await onTestComplete(failureResult);
        } catch (refreshErr) {
          logFailure(refreshErr, { operation: 'bioengine', step: 'post-test-refresh', artifactId, version: isStaged ? 'stage' : undefined, serviceId: activeServiceId ?? undefined });
        }
      }
    } finally {
      setLoadingStep('');
      setIsLoading(false);
      setActiveTestRunId(null);
      setIsCancelling(false);
      freezeTimeline();
    }
  };

  // Best-effort cancel of the in-flight test run. The runner marks the request
  // terminal (state='cancelled'); the next poll renders that state and the
  // driver loop stops. No-op if the runner lacks cancel_request.
  const cancelTest = async () => {
    const runner: any = activeRunner;
    if (!runner || !activeTestRunId || typeof runner.cancel_request !== 'function') return;
    setIsCancelling(true);
    try {
      await runner.cancel_request({ request_id: activeTestRunId, _rkwargs: true });
    } catch (err) {
      logFailure(err, { operation: 'bioengine', step: 'cancel', artifactId, version: isStaged ? 'stage' : undefined, serviceId: activeServiceId ?? undefined });
      // Leave the poll loop running; the run may still finish on its own.
      setIsCancelling(false);
    }
  };

  const runTest = async () => {
    if (!artifactId || !server) return;

    // Signal that the user has run Test Model at least once this session — the
    // Review & Publish gate needs this even if the run ultimately fails.
    onTestStart?.();

    setIsLoading(true);
    setTestResult(null);
    setShowReport(false);
    setEndedWithout(null);
    setLoadingStep('Connecting...');
    setProgressInfo(null);
    setIsDialogOpen(true);
    setResumableRunId(null); // a fresh run supersedes any resumable one

    try {
      const runner = activeRunner;
      if (!runner) {
        throw new ServiceAwayError();
      }

      // deNBI cannot build custom conda environments right now (clock skew);
      // never ask it for one, regardless of the toggle's last value.
      const effectiveCustomEnv = customEnvDisabled ? false : customEnvironment;

      // "Skip cache" in the UI maps to the runner's "skip" cache mode (force
      // reload); unchecked maps to "check" (the default: reload only if stale).
      const cacheMode = skipCache ? 'skip' : 'check';

      setLoadingStep('Starting test run...');
      console.log(`Testing model ${modelId}, stage: ${isStaged}, cache: ${cacheMode}, custom_environment: ${effectiveCustomEnv}`);

      const testResponse = await runner.test({
        model_id: modelId,
        stage: isStaged,
        cache: cacheMode,
        custom_environment: effectiveCustomEnv,
        _rkwargs: true,
      });

      // Only the v1.15+ async API is supported: runner.test() returns a bare
      // string test_run_id. A result dict is an older API and is rejected.
      if (typeof testResponse !== 'string') {
        throw new Error(
          'This service is too old for this page. Choose another one under "Where it runs", ' +
          'in the options of Test model.'
        );
      }

      const test_run_id = testResponse;
      console.log(`Async test run started, id: ${test_run_id}`);
      // Persist the id so a page refresh mid-run can resume (per-model, 3h TTL).
      if (modelId) saveRunId('test', modelId, test_run_id);

      await driveTestRun(runner, test_run_id);
    } catch (err) {
      // Failure before we obtained a run id (runner unavailable / unsupported API).
      logFailure(err, { operation: 'bioengine', step: 'test', artifactId, version: isStaged ? 'stage' : undefined, serviceId: activeServiceId ?? undefined });
      if (isServiceAway(err)) {
        stopWithoutResult();
        freezeTimeline();
        return;
      }
      const failureResult = buildTestFailure(err, `Failed to run model test: ${err}`);
      setTestResult(failureResult);
      if (onTestComplete) {
        try {
          await onTestComplete(failureResult);
        } catch (refreshErr) {
          logFailure(refreshErr, { operation: 'bioengine', step: 'post-test-refresh', artifactId, version: isStaged ? 'stage' : undefined, serviceId: activeServiceId ?? undefined });
        }
      }
      setLoadingStep('');
      setIsLoading(false);
      freezeTimeline();
    }
  };

  // Resume a run that was in flight before a page refresh (click-to-resume badge).
  const resumeTest = async () => {
    if (!artifactId || !server || !resumableRunId) return;
    const test_run_id = resumableRunId;
    setResumableRunId(null);
    setIsLoading(true);
    setTestResult(null);
    setShowReport(false);
    setEndedWithout(null);
    setLoadingStep('Reconnecting to the running test...');
    setProgressInfo(null);
    setIsDialogOpen(true);

    try {
      const runner = activeRunner;
      if (!runner) {
        throw new ServiceAwayError();
      }
      await driveTestRun(runner, test_run_id);
    } catch (err) {
      logFailure(err, { operation: 'bioengine', step: 'resume', artifactId, version: isStaged ? 'stage' : undefined, serviceId: activeServiceId ?? undefined });
      if (isServiceAway(err)) {
        stopWithoutResult();
        freezeTimeline();
        return;
      }
      setTestResult(buildTestFailure(err, `Failed to resume model test: ${err}`));
      setLoadingStep('');
      setIsLoading(false);
      freezeTimeline();
    }
  };

  useImperativeHandle(ref, () => ({ runTest }), [runTest]);

  const isAway = isLoggedIn && !runnersLoading && !hasAny;
  const buttonDisabled = isDisabled || isLoading || !isLoggedIn || runnersLoading || isAway;
  // Feature-detect: only offer Cancel when the active runner exposes
  // cancel_request (model-runner v1.15.36+). Older prod workers omit it.
  // Also require a live run id: the progress dialog opens (isLoading) the moment
  // "Run Test" is clicked, but test() has not yet returned the id we cancel with.
  // Gating on activeTestRunId keeps the button hidden until there is something to
  // cancel, so an early click on a slow runner can't be a silent no-op.
  const canCancelTest =
    !!activeTestRunId && typeof (activeRunner as any)?.cancel_request === 'function';

  // The "display result" is either a fresh test result or the stored one.
  // A fresh result (just run) always takes precedence.
  const displayResult = testResult ?? storedTestReport ?? null;
  const showingStoredResult = testResult === null && !isLoading && storedTestReport != null;
  const isOutdated = showingStoredResult && isStoredReportOutdated;

  const openResult = () => {
    // Straight to the report. The steps are for the run that was just started.
    setShowReport(true);
    setEndedWithout(null);
    setIsDialogOpen(true);
  };
  const outcome = displayResult?.status === 'passed' ? 'passed' : 'failed';

  return (
    <div className={`relative ${className}`}>
      <div className="flex flex-wrap items-center gap-2 sm:flex-nowrap">
        <RunSplitButton
          icon={<BeakerIcon />}
          label={!isLoggedIn ? 'Log in to test' : isAway ? 'Model testing unavailable' : 'Test model'}
          onRun={() => { void runTest(); }}
          disabled={buttonDisabled}
          hint={isAway ? MODEL_TESTING_AWAY : `Runs the whole model on its test data and compares the results.${notTested ? ` ${notTested}` : ''}`}
          state={isLoading
            ? { kind: 'running', text: 'Running', label: 'Model test running. Open its steps.', onOpen: () => setIsDialogOpen(true) }
            : displayResult && {
              kind: isOutdated ? 'old' : outcome,
              text: isOutdated ? 'Out of date' : outcome === 'passed' ? 'Passed' : 'Failed',
              label: `Model test ${outcome}${isOutdated ? ', and the model has changed since' : ''}. Open the test report.`,
              hint: isOutdated ? 'Test report is outdated. The model has changed since this report was generated.' : undefined,
              onOpen: openResult,
            }}
          dialogTitle="Model testing"
          runLabel="Test model"
        >
          <TestOptions
            customEnvironment={customEnvironment}
            onCustomEnvironmentChange={(v) => { setCustomEnvUserSet(true); setCustomEnvironment(v); }}
            customEnvDisabled={customEnvDisabled}
            skipCache={skipCache}
            onSkipCacheChange={setSkipCache}
          />
          <hr className="border-gray-100" />
          <RunLocationSettings connection={connection} />
        </RunSplitButton>

        {/* Resume badge: a test for this model was still running before the page
            reloaded. Click to reconnect to it (we don't auto-open the dialog). */}
        {resumableRunId && !isLoading && !isAway && (
          <button
            type="button"
            onClick={() => { void resumeTest(); }}
            title="A test for this model was still running before the page reloaded. Click to reconnect."
            className="inline-flex items-center gap-1 px-2.5 h-[40px] rounded-md text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 hover:bg-blue-100 transition-colors"
          >
            <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
            Resume test
          </button>
        )}
      </div>

      <TestDetailsDialog
        open={isDialogOpen}
        onClose={() => setIsDialogOpen(false)}
        data={displayResult}
        isLoading={isLoading}
        loadingMessage={loadingStep}
        progressInfo={progressInfo ?? undefined}
        type="test-report"
        showReport={showReport}
        onViewReport={() => setShowReport(true)}
        onCancel={() => { void cancelTest(); }}
        isCancelling={isCancelling}
        canCancel={canCancelTest}
        note={notTested}
        awayText={endedWithout ?? undefined}
      />
    </div>
  );
});

ModelTester.displayName = 'ModelTester';

export default ModelTester;
