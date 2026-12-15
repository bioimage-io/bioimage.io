import { test, expect } from '@playwright/test';
import { BASE_URL } from './baseUrl';
import { hyphaToken } from './hyphaToken';

// Verifies that a model declaring a FIXED input extent (`size: 256` as a plain
// integer on its space axes, rather than `{min, step}`) can be run from "Test Run Model".
//
// Before the fix, getMinShape/getStepShape read that integer as a min of 1 and a step of 1,
// which made ImgPadder a no-op, so the whole image went to the model untouched.
//
// What reached the user was NOT a shape assertion. Measured on main 2026-12-07: the console read
// "Tiling disabled", an unpadded 512x512 input tile, then `Output tile shape: undefined`, then
// "Failed to run the model". An earlier draft of this comment said main asserted
// `Input height (320) doesn't match model (256)`. No shape assertion appears on EITHER side of
// this fix, so the SHAPE_ASSERTION checks below are regression guards, not the before-state this
// spec discriminates on.
//
// WHICH CODE THE DISCRIMINATION RUNS THROUGH, because a reader will reasonably guess wrong.
// It is getStepShape, not getFixedAxes. getStepShape returns 0 for a fixed axis (`size: 256` as
// a plain integer) where it used to return 1, and runTiles decides to force tiling from
// `stepShape[i] === 0 && tensor.shape[i] > minShape[i]`, computed inline. getFixedAxes is on
// neither path: it is read by getDefaultTileSizes, which only chooses the tile geometry once
// tiling has already been forced.
//
// Both of the oversize case's observable effects therefore discriminate, for that one reason:
// "Tiling forced" is not logged without it, and the run does not complete without it. Measured
// by mutation rather than by reading, since reading is what produced the wrong guess: setting
// that return back to 1, which is the pre-fix behaviour, turns 11 of the 35 cases in
// src/utils/modelRun.fixedInputSize.test.js red, among them "an OVERSIZED image is tiled rather
// than rejected" and "forced tiling keeps a flexible z axis whole and tiles only the fixed axes".
//
// Flow: detail page -> "Test Run Model" -> "Load Sample Image" -> "Run Model" ->
// (RUN_INFERENCE=1) inference completes and NO shape assertion appears.
//
// This spec is LIVE when RUN_INFERENCE=1: it runs real inference on a real BioEngine worker.
// It does NOT write a test report (the ModelRunner path has no put_file/commit call), so the
// only shared resource it consumes is GPU time for one run.
//
// Requires: HYPHA_TOKEN env var; a dev server (BASE_URL / E2E_BASE_URL).

// idealistic-eagle declares a fixed 256x256 input and ships a 512x512 sample image. It does NOT
// follow that "Load Sample Image" hands the model an oversized tensor: loadTestInput prefers
// `test_inputs` and returns as soon as one resolves, falling back to `sample_inputs` only from its
// catch. idealistic-eagle has a test tensor, so the button yields an ALREADY-FITTING 256x256
// tensor and the oversize condition is not reachable from the UI this way at all. Reaching it
// needs the serveSampleInsteadOfTestTensor override used by the oversize case below.
//
// An earlier draft of this comment claimed the button alone produced the reported failure "with
// no hand-supplied image". Review rounds 1 to 3 each refuted it, and the docstring of
// serveSampleInsteadOfTestTensor contradicted it 20 lines further down.
//
// The issue names playful-scorpion and passionate-rhino as well. Both are also fixed 256, but
// measured 2026-11-06 on the live artifacts, both have `sample_tensor: null` and
// `sample_inputs: null` and so ship NO sample image. "Load Sample Image" is therefore disabled
// for them and the UI cannot be driven this way at all, which is a separate gap from this fix:
// whatever reached the model in the original report did not come from a sample image, because
// there is none to load.
const FIXED_MODEL = 'idealistic-eagle'; // fixed 256x256, halo 16, 512x512 sample image
const FLEXIBLE_MODEL = 'affable-shark'; // min 64 step 16, the discrimination control

const injectToken = (token: string) => ({
  tok: token,
  expiry: new Date(Date.now() + 3 * 60 * 60 * 1000).toISOString(),
});

// The console lines runOneTensor and runTiles emit, which are how the tile geometry is
// observed from outside. Collected so a failure says what the model was actually handed.
const SHAPE_LOG = /Input tile shape|Padded tile shape|Output tile shape|Tiling forced|Input tensor shape|Number of tiles/;
// The failure this issue is about, in the words the worker reports it.
const SHAPE_ASSERTION = /doesn't match model|does not match model|Input height|Input width/i;

/**
 * Make the page load the model's OVERSIZED sample instead of its exactly-sized test tensor.
 *
 * WHY THIS IS NEEDED AT ALL, and it is the correction to a mistake. The first version of this
 * spec drove "Load Sample Image" and treated a pass as proof of the fix. It is not: that button
 * calls loadTestInput, which prefers `test_inputs` and returns as soon as it has one
 * (ModelRunner.tsx:637-652). idealistic-eagle's test tensor is test_input.npy at (1,3,256,256),
 * which already matches the model exactly, so nothing was ever resized and the case passes just
 * as well on code without this fix. A case that passes on both sides of a change measures
 * nothing about the change.
 *
 * The only input this page will take that is BIGGER than a fixed model's extent is the sample
 * tensor, reached by the product's own documented fallback: when the test tensor cannot be
 * loaded, loadTestInput catches and loads `sample_inputs` instead. For idealistic-eagle that is
 * sample_input.png at 512x512, against a declared 256. So this aborts exactly one request, the
 * test tensor's, and lets the page do what it already does when a file is unavailable.
 *
 * WHAT THIS IS AND IS NOT. The oversized input arrives through a real production path, not a
 * patched one: no source is modified and the fallback is the product's own. What it is not is a
 * thing a user does on purpose. A user reaches this state when the test tensor is missing or
 * unfetchable, which is why the fallback exists.
 */
const serveSampleInsteadOfTestTensor = async (page: any) => {
  await page.route('**/test_input.npy*', (route: any) => route.abort());
};

const runModelFlow = async (
  page: any,
  modelId: string,
  opts: { skipInference?: boolean } = {},
) => {
  const logs: string[] = [];
  page.on('console', (msg: any) => {
    const text = msg.text();
    if (SHAPE_LOG.test(text) || SHAPE_ASSERTION.test(text)) {
      logs.push(text);
    }
  });

  const testRun = page.getByRole('button', { name: 'Test Run Model' });
  let loaded = false;
  for (let attempt = 0; attempt < 4 && !loaded; attempt++) {
    await page.goto(`/#/resources/${modelId}`);
    try {
      await testRun.waitFor({ state: 'visible', timeout: 45000 });
      loaded = true;
    } catch {
      // Fetch likely failed on mount; reload and try again.
    }
  }
  expect(loaded, `model detail page never resolved ${modelId}`).toBe(true);

  await expect(testRun).toBeEnabled({ timeout: 60000 });
  await testRun.click();

  const loadSample = page.getByRole('button', { name: 'Load Sample Image' });
  await expect(loadSample).toBeEnabled({ timeout: 240000 });
  await loadSample.click();
  await expect(page.getByText(/input loaded successfully/i)).toBeVisible({ timeout: 120000 });

  const runModel = page.getByRole('button', { name: 'Run Model' });
  await expect(runModel).toBeEnabled({ timeout: 60000 });

  // `skipInference` is a per-case override, not a second way to turn the suite off: a case
  // that sets it has to say in its own comment why its inference half is not worth running.
  if (opts.skipInference || process.env.RUN_INFERENCE !== '1') {
    return logs;
  }

  await runModel.click();
  await expect(page.getByText('Model Inference in Progress')).toBeVisible({ timeout: 60000 });

  /**
   * Wait for EITHER terminal state, and say which one arrived.
   *
   * This used to assert only the success message. When a run really failed, the page put up
   * "Failed to run the model. See console for details." and sat there, and this assertion
   * reported a 600 second timeout on a message that was never going to appear. A reader then
   * has to guess between three very different things: the product failed, the worker was busy,
   * or the selector is wrong. Measured on the flexible control: the failure banner was on the
   * page and the only thing in the report was "element(s) not found".
   *
   * `collected` is the filtered console, and it is in the failure message because the console
   * is what tells a product failure from an environment one. The console filter above keeps
   * only shape lines, so the page's own failure text is quoted here instead.
   */
  const success = page.getByText('Model execution completed successfully!');
  const failure = page.getByText(/Failed to run the model/i);
  await expect
    .poll(
      async () => {
        if (await success.count()) return 'success';
        if (await failure.count()) return 'failure';
        return 'pending';
      },
      {
        timeout: 600000,
        intervals: [5000],
        message:
          'the run reached neither terminal state: no success message and no failure banner. ' +
          `console so far:\n${logs.join('\n') || '(no shape lines)'}`,
      },
    )
    .not.toBe('pending');

  const failed = (await failure.count()) > 0;
  expect(
    failed,
    'the page reported "Failed to run the model. See console for details." The shape log ' +
      `was:\n${logs.join('\n') || '(no shape lines)'}`,
  ).toBe(false);
  await expect(success).toBeVisible();
  return logs;
};

/**
 * Resolve the token the same way every other spec in this directory does.
 *
 * This used to read `process.env.HYPHA_TOKEN` inside beforeEach and call `test.skip()` when it
 * was empty, and that combination reports a false pass. The rest of the suite resolves the token
 * through `hyphaToken()`, which falls back to the file named by BIOENGINE_ENV_FILE, so the usual
 * way to run these specs is with HYPHA_TOKEN deliberately UNSET, to stop a stale shell value
 * shadowing the file. Run this spec that way and both cases skipped, the run exited 0, and the
 * output said `2 skipped` where a reader looking for a failure count sees none. It had not
 * passed; it had not executed. The describe-level skip below still exists for the case where no
 * token can be found at all, but it is now the ONLY way to skip, and it reports at the file
 * level rather than silently per case.
 */
const TOKEN = (() => {
  try {
    return hyphaToken();
  } catch {
    return '';
  }
})();

test.describe('fixed-input-size models can be test-run', () => {
  test.skip(
    !TOKEN,
    'needs HYPHA_TOKEN, or BIOENGINE_ENV_FILE pointing at a file that holds one',
  );
  test.beforeEach(async ({ page }) => {
    const token = TOKEN;
    await page.addInitScript(({ tok, expiry }) => {
      localStorage.setItem('token', tok);
      localStorage.setItem('tokenExpiry', expiry);
    }, injectToken(token));
  });

  test(`${FIXED_MODEL} (fixed 256) runs without a shape assertion`, async ({ page }) => {
    test.setTimeout(900000);
    console.log(`[spec] base URL: ${BASE_URL}`);

    const logs = await runModelFlow(page, FIXED_MODEL);

    console.log(`[spec] ${FIXED_MODEL} shape log:\n` + logs.join('\n'));
    // The whole point of the issue: the run must not fail on input shape.
    const assertions = logs.filter((l) => SHAPE_ASSERTION.test(l));
    expect(assertions, `shape assertion seen: ${assertions.join(' | ')}`).toEqual([]);

    if (process.env.RUN_INFERENCE === '1') {
      // Every tensor actually handed to the model must be the extent the model declared.
      const padded = logs.filter((l) => /Padded tile shape/.test(l));
      expect(padded.length, 'no padded tile shapes were logged').toBeGreaterThan(0);
      padded.forEach((l) => expect(l).toMatch(/256,256$/));

      // NOTE on what this test does and does not cover. The sample image is 512x512 on disk, yet
      // what reaches runTiles is 1,3,256,256 and "Tiling forced" is NOT logged. Nothing in src/
      // resizes it. The 256 is simply the model's own TEST tensor, which is what loadTestInput
      // fetches first. An earlier draft of this comment attributed the 256 to "the viewer resizes
      // it on the way in", which rounds 1 and 2 both measured to be false.
      //
      // This test therefore exercises the exactly-fits path end to end against a real worker. The
      // oversize path that forces tiling is covered by the explicit override case below and by
      // src/utils/modelRun.fixedInputSize.test.js. Left as a log rather than an assertion so that
      // a future change to which tensor the button loads shows up here rather than silently
      // changing what this test means.
      const forced = logs.filter((l) => /Tiling forced/.test(l));
      console.log(`[spec] tiling forced: ${forced.length > 0 ? forced.join(' | ') : 'no'}`);
    }
  });

  /**
   * THE DISCRIMINATING CASE: an input LARGER than the fixed extent must be tiled and must run.
   *
   * This is the one that can tell this fix from the code before it. Review round 1 showed the
   * other fixed-model case cannot: it loads a tensor that already fits, so it is green either
   * way. Here the model declares 256 and is handed 512x512, which is the reported failure
   * exactly. Before the fix getMinShape/getStepShape read the fixed `size: 256` as a min of 1
   * and a step of 1, so the padder was a no-op and the whole 512x512 tensor went to the model.
   * The worker did NOT answer with a shape assertion: main logs "Tiling disabled", an unpadded
   * 512x512 input tile, `Output tile shape: undefined` and "Failed to run the model". An earlier
   * draft of this docstring claimed a shape assertion here, as the file header once did.
   *
   * THREE obligations, in two places, which is worth saying because only two of them are visible
   * in the body below:
   *
   *   1. tiling must be FORCED, asserted here. It happens only when the runner reads the axes as
   *      fixed and oversized, which is the behaviour this change added.
   *   2. the run must COMPLETE, asserted inside runModelFlow, which polls for either terminal
   *      state. Nothing in the body below checks it, so do not read the body alone and conclude
   *      the run is unchecked.
   *   3. no shape assertion may appear in the console at any point, asserted here. This one is a
   *      regression guard rather than a discriminator: no shape assertion appears on either side
   *      of the fix, as the file header records.
   *
   * 1 and 2 both discriminate, and for the same reason: getStepShape returning 0 on a fixed axis.
   * See the file header for the mutation that measures it, and for why getFixedAxes is not the
   * mechanism here despite the name fitting.
   */
  test(`${FIXED_MODEL} (fixed 256) TILES an oversized input instead of asserting`, async ({ page }) => {
    // The config default is 30s and the completion assertion alone waits 600s, so without this
    // the case is killed by the per-test timeout before inference can finish and the report
    // reads "element(s) not found" as though the run had failed. The neighbouring cases each
    // set this; omitting it cost one wasted live run.
    test.setTimeout(900000);
    test.skip(process.env.RUN_INFERENCE !== '1', 'needs RUN_INFERENCE=1: it runs real inference');
    await serveSampleInsteadOfTestTensor(page);
    const logs = await runModelFlow(page, FIXED_MODEL);
    console.log(`[spec] ${FIXED_MODEL} oversized shape log:\n` + logs.join('\n'));

    const forced = logs.filter((l) => /Tiling forced/.test(l));
    expect(
      forced.length,
      `an oversized input into a fixed-extent model must force tiling. log was:\n${logs.join('\n')}`,
    ).toBeGreaterThan(0);

    const asserted = logs.filter((l) => SHAPE_ASSERTION.test(l));
    expect(
      asserted,
      'and the worker must not answer with a shape assertion',
    ).toEqual([]);
  });

  /**
   * CONTROL: a model with FLEXIBLE axes must be unaffected by all of this.
   *
   * It stops short of running inference, deliberately, and this is the one thing to read
   * before trusting it. Running inference on this model fails, and NOT because of anything
   * here: it fails identically on the code before this change. Measured on two dev servers,
   * one serving a bundle verified to contain none of this change's identifiers:
   *
   *   Tiling disabled, Input tile shape 1,1,256,256, Padded tile shape 1,1,256,256,
   *   Output tile shape: undefined, then
   *   "Failed to run model: TypeError: Cannot read properties of undefined (reading 'length')"
   *
   * Same shapes, same missing output, same TypeError in the same function on both sides, with
   * only the worker's own time differing. The model runs and returns no output tensor, and the
   * client crashes reading it instead of reporting what came back. That is a separate defect
   * with its own tracking, and it is not this change's to fix or to hide.
   *
   * What is left is a THIN control, and it is worth being exact about how thin, because an
   * earlier draft of this comment overstated it. It drives a flexible model to the point where
   * "Run Model" is enabled, so it covers page load, the artifact read and the enable gate. It
   * executes NONE of the code this change touches: getDefaultTileSizes, getFixedAxes and runTiles
   * are each reached only from the Run click handler, and getMinShape, getStepShape,
   * createInputPadder and ImgPadder only through runTiles. This case returns before clicking Run
   * (skipInference below), so a mutation that broke getStepShape for flexible axes would leave it
   * green.
   *
   * So it is a smoke check that a flexible model still loads and still offers to run, nothing
   * more. What actually covers flexible models against this change is the inference half, to be
   * re-enabled once the missing-output defect above is fixed.
   *
   * Re-enable the inference half by deleting the override below once that defect is fixed.
   */
  test(`control: ${FLEXIBLE_MODEL} (flexible) reaches a runnable state`, async ({ page }) => {
    test.setTimeout(900000);

    const inferenceWasRequested = process.env.RUN_INFERENCE === '1';
    const logs = await runModelFlow(page, FLEXIBLE_MODEL, { skipInference: true });

    console.log(`[spec] ${FLEXIBLE_MODEL} shape log:\n` + logs.join('\n'));
    if (inferenceWasRequested) {
      // Say out loud that the expensive half did not run, so a green here is never mistaken
      // for "a flexible model was executed end to end".
      console.log(
        `[spec] NOTE: RUN_INFERENCE=1 was set, but inference on ${FLEXIBLE_MODEL} is NOT run ` +
          'by this case. See the comment above it: the run fails identically without this ' +
          'change, and that defect is tracked separately.',
      );
    }
    const assertions = logs.filter((l) => SHAPE_ASSERTION.test(l));
    expect(assertions, `shape assertion seen: ${assertions.join(' | ')}`).toEqual([]);
  });
});
