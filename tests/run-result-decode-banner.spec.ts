import { test, expect } from '@playwright/test';
import { BASE_URL } from './baseUrl';
import { hyphaToken } from './hyphaToken';

/**
 * What the INFO PANEL says when a run's result cannot be collected.
 *
 * The unit tests next to `runnerErrors.ts` prove the classifier and the banner choice. They
 * cannot prove the sentence reaches the screen: the component picks a banner and calls
 * `setInfoPanel`, and nothing in a unit test renders that. This spec exists for that last step
 * only, and it is the clause that asked for it.
 *
 * HOW THE FAILURE IS CAUSED, and why this way. A result too large to inline comes back as a
 * download URL which the page then fetches, so the fetch is interceptable from the test while
 * everything before it stays real: a real model, a real worker, a real inference, and the real
 * decode path. Nothing in `src/` is modified or stubbed. The run genuinely succeeds and the
 * collection of its result genuinely fails, which is exactly the case the panel used to report
 * as "Failed to run the model. See console for details."
 *
 * LIVE: this runs real inference on a real BioEngine worker when RUN_INFERENCE=1, and it writes
 * no test report. Without that variable it reports as skipped rather than passing quietly.
 *
 * Requires: HYPHA_TOKEN (or BIOENGINE_ENV_FILE naming a file holding one), and a dev server.
 */

// Measured 2026-12-07 on this model: the worker answers with a presigned URL to a gzipped .npy
// rather than an inline array, which is the only response shape that reaches the downloader.
const URL_RESULT_MODEL = 'affable-shark';

/** The sentence this change exists to stop showing for a cause the page can actually name. */
const GENERIC = 'Failed to run the model. See console for details.';

test.describe('a result the page cannot collect is named in the info panel', () => {
  // The RUN_INFERENCE gate is opt-in and labelled, which is a real skip rather than a disguised
  // pass: without it this would run GPU work on every suite invocation. There is no token gate,
  // because hyphaToken() in the hook below fails every case here when none is reachable.
  test.skip(
    process.env.RUN_INFERENCE !== '1',
    'needs RUN_INFERENCE=1: the only way to reach the downloader is a real run',
  );

  test.beforeEach(async ({ page }) => {
    // NOT wrapped in a try/catch, deliberately, and this is the second time this branch has had
    // to say so. `hyphaToken()` THROWS and names the remedy when no token is reachable, which
    // FAILS the case. The first version of this file caught that and returned '', then skipped
    // on it, so a run with no token reported "1 skipped" and exited 0: a case that tested
    // nothing looked exactly like a case that passed.
    //
    // And it is called HERE, in the hook, rather than at module scope, which is where the fix
    // for that first version put it. A throw while the file is being LOADED is not a failing
    // case: it aborts Playwright's collection for the WHOLE run. Measured with no token
    // reachable, `playwright test --list` reported "Total: 0 tests in 0 files" and exit 1 with
    // this file present, against 114 tests in 56 files without it, so one file with no token
    // took away every stubbed spec that needs no token. Every other spec here resolves the
    // token inside the case for the same reason.
    const token = hyphaToken();
    await page.addInitScript(
      ({ tok, expiry }) => {
        localStorage.setItem('token', tok);
        localStorage.setItem('tokenExpiry', expiry);
      },
      {
        tok: token,
        expiry: new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString(),
      },
    );
  });

  /**
   * TWO WAYS A DOWNLOAD FAILS, and the second is the one that matters most.
   *
   * `fulfill({status: 503})` is a response the page can read. `abort()` is no response at all,
   * which is what a dropped connection, a reset, a DNS failure and a CORS-less error response
   * look like, and the browser raises those as TypeError. Round 1 of this review measured that
   * the TypeError matched nothing and reached the visitor as the generic sentence, so the
   * commonest transient failure, the one the retry advice exists for, was still unreported.
   * This spec covered only the readable case and so stayed green through it.
   */
  const FAILURES = [
    {
      how: 'answers with a status the page can read',
      says: /Could not download the model result \(HTTP 503\)/i,
      refuse: (route: any) => route.fulfill({ status: 503, body: 'service unavailable' }),
    },
    {
      how: 'never answers at all',
      says: /connection to the server failed/i,
      refuse: (route: any) => route.abort(),
    },
  ];

  FAILURES.forEach(({ how, says, refuse }) => {
  test(`a result download that ${how} is named, with the retry advice`, async ({ page }) => {
    test.setTimeout(900000);
    console.log(`[spec] base URL: ${BASE_URL}`);

    const logs: string[] = [];
    page.on('console', msg => {
      const t = msg.text();
      if (/Model result|Output tile shape|Input tile shape|Could not download/.test(t)) {
        logs.push(t);
      }
    });

    // Refuse ONLY the RESULT download, and only once the run is under way.
    //
    // The model's own input tensor is also a .npy, so a route that matches the extension alone
    // refuses that too and the page quietly falls back to the .png sample. The run still fails
    // in the right place and the assertions below still hold, but the count then mixes input
    // attempts in with output ones and claims more than it measured. Measured on the first run
    // of this spec: three refusals for one result. So nothing is intercepted until Run has been
    // pressed, and every refused URL is recorded and printed.
    //
    // The inference request itself travels over the Hypha websocket, which page.route does not
    // see, so this cannot interfere with the run.
    let runStarted = false;
    const refused: string[] = [];
    await page.route(/\.npy(\?|$)/, async route => {
      if (!runStarted) {
        await route.continue();
        return;
      }
      refused.push(route.request().url().slice(0, 120));
      await refuse(route);
    });

    const testRun = page.getByRole('button', { name: 'Test Run Model' });
    let loaded = false;
    for (let attempt = 0; attempt < 4 && !loaded; attempt++) {
      await page.goto(`/#/resources/${URL_RESULT_MODEL}`);
      try {
        await testRun.waitFor({ state: 'visible', timeout: 45000 });
        loaded = true;
      } catch {
        // The artifact fetch sometimes fails on mount; reload and try again.
      }
    }
    expect(loaded, `model detail page never resolved ${URL_RESULT_MODEL}`).toBe(true);

    await expect(testRun).toBeEnabled({ timeout: 60000 });
    await testRun.click();

    const loadSample = page.getByRole('button', { name: 'Load Sample Image' });
    await expect(loadSample).toBeEnabled({ timeout: 240000 });
    await loadSample.click();
    await expect(page.getByText(/input loaded successfully/i)).toBeVisible({ timeout: 120000 });

    const runModel = page.getByRole('button', { name: 'Run Model' });
    await expect(runModel).toBeEnabled({ timeout: 60000 });
    // From here on the result download is refused. Before here it is not, so the input tensor
    // the page loads is the model's real one.
    runStarted = true;
    await runModel.click();

    // Wait for the panel to reach a terminal state, and say which one, so a timeout here is
    // never reported as "the selector was wrong".
    const named = page.getByText(says);
    const generic = page.getByText(GENERIC);
    // The console is quoted by CATCHING the poll rather than through its `message` option. That
    // option is a plain string, evaluated when the options object is built, so it would quote
    // whatever had been logged before Run was even clicked: on a timeout it would print an empty
    // console and read as though nothing had happened at all.
    try {
      await expect
        .poll(
          async () => {
            if (await named.count()) return 'named';
            if (await generic.count()) return 'generic';
            return 'pending';
          },
          { timeout: 600000, intervals: [5000] },
        )
        .not.toBe('pending');
    } catch (err) {
      throw new Error(
        'the panel showed neither the named failure nor the generic one. console at timeout:\n' +
          (logs.join('\n') || '(nothing matched)') +
          `\nrefused: ${refused.length}\n${(err as Error).message}`,
      );
    }

    // THE ASSERTION. Before this change the panel said the generic sentence for this exact
    // situation, so asserting the named one is what tells the change from its absence.
    await expect(named).toBeVisible();
    await expect(generic).toHaveCount(0);

    // And the advice, which is the part that distinguishes this from a model that is broken.
    await expect(page.getByText(/Try running it again/i)).toBeVisible();

    // The interception really is what caused it: a green assertion with zero refused downloads
    // would mean the panel said this for some other reason entirely.
    expect(refused, 'no result download was intercepted').not.toEqual([]);
    console.log(`[spec] result downloads refused (${refused.length}):\n  ${refused.join('\n  ')}`);
    console.log(`[spec] console:\n${logs.join('\n')}`);
  });
  });
});
