/**
 * Start a test run of a model's PUBLISHED version, right after somebody publishes it.
 *
 * WHY THIS EXISTS. The public grid lists only models whose test report carries
 * `type: "published-model"`. Accepting a model flips an EXISTING report to that type, but a model
 * accepted without a report has nothing to flip, so it stayed out of the grid until the scheduled
 * test happened to pick it up, up to a day later. And a model that did have a report was showing
 * the report of the version tested during review, not of the bytes that were published.
 *
 * WHY NOTHING HERE THROWS. The model is published by the time this runs. A rejected promise would
 * surface as "Failed to accept model" over a model that was accepted perfectly well.
 *
 * The run itself is on the server, so nobody has to keep the page open for it.
 */
import { showToast } from '../store/toastStore';
import { RUNNER_SITES } from './bioengineService';
import { resolveTestReportUrl } from './urlHelpers';

/** What this needs of the Hypha connection. */
export interface ServiceFinder {
  getService: (id: string, options?: Record<string, unknown>) => Promise<any>;
}

export interface PublishedTestSubmission {
  /** True only when the runner returned a run id, so a test really is running. */
  started: boolean;
  /** The runner's test run id, when there is one. */
  runId?: string;
  /** Why it did not start. Logged, never shown: a reviewer cannot act on it. */
  reason?: string;
}

/**
 * The line when the run really started. It does not mention the scheduled run. That is how the
 * system catches up behind the scenes and not something a reviewer should have to know about.
 */
export const PUBLISHED_TEST_STARTED_MESSAGE =
  'Published. A test run has been started, and the model will show up in the grid as soon as it has finished.';

/**
 * The line when it did not, which must stay TRUE without claiming a run exists. It is deliberately
 * not an error: the scheduled run will still test the model, and calling it a failure would invite
 * a retry of something that worked.
 */
export const PUBLISHED_TEST_NOT_STARTED_MESSAGE =
  'Published. The model will show up in the grid once it has been tested.';

/** How long to look for a runner and wait for its run id before the second line is shown. */
export const SUBMIT_TIMEOUT_MS = 20000;

/** The environment the model was last tested in during review, or undefined when nobody knows. */
async function reviewedEnvironment(modelId: string): Promise<'custom' | 'standard' | undefined> {
  try {
    const response = await fetch(`${resolveTestReportUrl(modelId, true)}&t=${Date.now()}`);
    if (!response.ok) return undefined;
    const environment = (await response.json())?.test_environment;
    return environment === 'custom' || environment === 'standard' ? environment : undefined;
  } catch {
    return undefined;
  }
}

/** The first runner to answer, so a site that is slow or down does not hold up the other one. */
function firstRunner(server: ServiceFinder, siteIds: string[]): Promise<any> {
  return new Promise((resolve, reject) => {
    const reasons: string[] = [];
    siteIds.forEach((id) => {
      server.getService(id, { mode: 'select:min:get_load' }).then(resolve, (error) => {
        reasons.push(error instanceof Error ? error.message : String(error));
        if (reasons.length === siteIds.length) reject(new Error(`no model-runner answered: ${reasons.join(' / ')}`));
      });
    });
  });
}

async function submit(server: ServiceFinder, modelId: string): Promise<PublishedTestSubmission> {
  // A model that passed review in its own environment may well fail in the standard one, and the
  // runner cannot know: it looks at earlier reports of the PUBLISHED version only. The Test button
  // carries the environment over in the same way. Only KTH can build one.
  const environment = await reviewedEnvironment(modelId);
  const sites = RUNNER_SITES.filter((site) => environment !== 'custom' || site.id === 'kth');
  const runner = await firstRunner(server, sites.map((site) => site.serviceId));

  const response = await runner.test({
    model_id: modelId,
    // A staged run writes `type: "staged-model"`, which the grid does not list.
    stage: false,
    // The bytes that were just published, not what the runner kept from the review.
    cache: 'skip',
    ...(environment ? { custom_environment: environment === 'custom' } : {}),
    _rkwargs: true,
  });
  // The v1.15+ async API returns a bare run id. An older runner's test() returns a result.
  if (typeof response !== 'string' || !response) {
    return {
      started: false,
      reason: `runner returned ${typeof response} rather than a test run id, so it is not the async API`,
    };
  }
  return { started: true, runId: response };
}

/** Ask a runner to test the published version. Resolves, never rejects, and within the time limit. */
export async function submitPublishedModelTest(
  server: ServiceFinder | null | undefined,
  modelId: string | null | undefined,
): Promise<PublishedTestSubmission> {
  if (!server) return { started: false, reason: 'not connected to the server' };
  if (!modelId) return { started: false, reason: 'no model id' };
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      submit(server, modelId),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error(`no run id within ${SUBMIT_TIMEOUT_MS / 1000} seconds`)),
          SUBMIT_TIMEOUT_MS,
        );
      }),
    ]);
  } catch (err) {
    return { started: false, reason: err instanceof Error ? err.message : String(err) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * What both ways of publishing do once the artifact is published: the reviewer's Accept, and
 * Publish on the edit page.
 *
 * Tells the person who published what happens next. An application or a dataset is left alone, since
 * the runner tests models only.
 */
export async function testAfterPublishing(
  server: ServiceFinder | null | undefined,
  artifact: { id: string; manifest?: { type?: string } | null },
): Promise<void> {
  if (artifact.manifest?.type !== 'model') return;
  const modelId = artifact.id.split('/').pop();
  const submission = await submitPublishedModelTest(server, modelId);
  if (submission.started) {
    console.log(`Test run of the published version of ${modelId} started, id: ${submission.runId}`);
  } else {
    console.warn(
      `Could not start a test run of the published version of ${modelId}: ${submission.reason}. ` +
      'The scheduled model-testing workflow will still pick it up.'
    );
  }
  // Two sentences: longer than the usual three seconds to read.
  showToast(
    submission.started ? PUBLISHED_TEST_STARTED_MESSAGE : PUBLISHED_TEST_NOT_STARTED_MESSAGE,
    'success',
    8000,
  );
}
