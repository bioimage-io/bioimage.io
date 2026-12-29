/**
 * The upload page, in a real browser, against a real socket.
 *
 * WHAT IS REAL HERE AND WHAT IS NOT. The page, its upload code, the XMLHttpRequest, the progress
 * events, the retrying and the verification are all real. Hypha is not: `window.__hyphaStore`, a
 * dev-only seam in src/store/hyphaStore.ts that production bundles drop, is handed a fake artifact
 * manager and a fake server. So nothing here creates an artifact, uploads to a collection, or
 * occupies a GPU, and the suite can be run repeatedly without leaving anything behind.
 *
 * The uploads themselves go to tests/uploadSink.ts, a local HTTP server, which is the point: a
 * stub that resolved the request inside the browser would prove nothing about streaming a large
 * file from disk or about progress arriving while bytes are in flight.
 *
 * Run against a dev server, because a production build compiles the store seam out:
 *   BROWSER=none PORT=3072 ./node_modules/.bin/react-scripts start
 *   E2E_BASE_URL=http://localhost:3072 npx playwright test tests/upload-resilience.spec.ts
 *
 * The large-file case writes a file of LARGE_FILE_BYTES into the OS temp directory and deletes it
 * afterwards. It is a gigabyte by default; set UPLOAD_SPEC_LARGE_MB to make it smaller when the
 * machine is short of disk.
 */
import { test, expect, Page } from '@playwright/test';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, openSync, writeSync, closeSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { startUploadSink, UploadSink } from './uploadSink';
import { BASE_URL } from './baseUrl';

const LARGE_FILE_MB = Number(process.env.UPLOAD_SPEC_LARGE_MB || 1024);
const LARGE_FILE_BYTES = LARGE_FILE_MB * 1024 * 1024;

let sink: UploadSink;
let workDir: string;

test.beforeAll(async () => {
  sink = await startUploadSink();
  workDir = mkdtempSync(path.join(tmpdir(), 'upload-spec-'));
});

test.afterAll(async () => {
  await sink?.close();
  if (workDir) rmSync(workDir, { recursive: true, force: true });
});

test.beforeEach(() => {
  sink.reset();
});

/** A model descriptor that passes the page's own shape checks. */
const RDF = [
  'type: model',
  'format_version: 0.5.3',
  'name: upload resilience probe',
  'description: a throwaway model used by an automated upload test',
  'authors:',
  '  - name: Upload Probe',
  'license: MIT',
  'documentation: README.md',
  'weights:',
  '  pytorch_state_dict:',
  '    source: weights.pt',
  '    sha256: 0000000000000000000000000000000000000000000000000000000000000000',
  '',
].join('\n');

/**
 * Each case gets its own directory holding a file literally called `rdf.yaml`.
 *
 * The page finds the manifest BY NAME. Writing it as rdf-control.yaml, which is what naming the
 * cases apart in one shared directory produced, left the page with a package that had no manifest
 * in it at all.
 */
function caseDir(name: string, weights: string): string {
  const dir = path.join(workDir, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'rdf.yaml'), RDF.replace('source: weights.pt', `source: ${weights}`));
  writeFileSync(path.join(dir, 'README.md'), '# upload resilience probe\n');
  return dir;
}

function writeFixture(name: string, bytes: number, dir: string = workDir): string {
  const file = path.join(dir, name);
  if (bytes <= 8 * 1024 * 1024) {
    writeFileSync(file, Buffer.alloc(bytes, 0x5a));
    return file;
  }
  // Written a chunk at a time so making a gigabyte does not need a gigabyte of heap.
  const fd = openSync(file, 'w');
  const chunk = Buffer.alloc(8 * 1024 * 1024, 0x5a);
  let left = bytes;
  while (left > 0) {
    const n = Math.min(left, chunk.length);
    writeSync(fd, chunk, 0, n);
    left -= n;
  }
  closeSync(fd);
  return file;
}

/**
 * Install the fakes.
 *
 * `mode` becomes the first segment of every presigned URL, which is how the sink is told to be
 * flaky, to refuse, or to truncate. `window.__uploadStatuses` collects every status line the page
 * set, so the assertions read what a contributor would have seen rather than catching one frame of
 * it: a progress line that is replaced 200ms later is still a line that was shown.
 */
async function installFakes(page: Page, sinkUrl: string, mode: string, targetFile: string) {
  await page.waitForFunction(() => !!(window as any).__hyphaStore, null, { timeout: 30000 });
  await page.evaluate(
    ({ sinkUrl, mode, targetFile }) => {
      const store = (window as any).__hyphaStore;
      (window as any).__uploadStatuses = [];
      (window as any).__listCalls = 0;

      const artifactManager = {
        __isFake: true,
        read: async () => ({ config: { permissions: {} }, manifest: {} }),
        create: async () => ({ id: 'ws-probe/upload-resilience-probe', version: 'stage' }),
        edit: async () => ({}),
        commit: async () => ({}),
        // ONLY the named file meets the fault. The page uploads the manifest FIRST and a failure
        // there throws before any weights file is attempted, so a mode applied to everything would
        // have tested rdf.yaml while the assertions below talked about the weights. Every other
        // file takes the healthy path.
        put_file: async (args: any) => {
          const faulty = targetFile && String(args.file_path).includes(targetFile);
          const effective = faulty ? mode : 'ok';
          const target = effective === 'flaky' ? `${sinkUrl}/flaky/1` : `${sinkUrl}/${effective}`;
          return `${target}/${encodeURIComponent(args.file_path)}`;
        },
        list_files: async () => {
          (window as any).__listCalls += 1;
          const response = await fetch(`${sinkUrl}/__record`);
          return response.json();
        },
      };

      // useModelRunners asks the server for a runner and then calls validate() on it. Answering
      // here keeps the real validation path in the page, including the state it sets, without a
      // network round trip to a model runner.
      // `config` is not decoration. LoginButton reads server.config.user, and a server object
      // without it throws during render, which unmounts the whole app: the page goes blank, every
      // selector below finds nothing, and the failure looks like a timeout rather than a bad fake.
      const user = { email: 'probe@example.invalid', id: 'probe', is_anonymous: false };
      const server = {
        config: { user, workspace: 'ws-probe', client_id: 'probe' },
        getService: async () => ({
          id: 'fake/model-runner',
          get_load: async () => 0,
          validate: async () => ({ success: true, details: 'ok' }),
        }),
      };

      store.setState({ artifactManager, server, isLoggedIn: true, user });

      // Record every status line the page shows, and every width the progress bar takes.
      //
      // THE SELECTORS MATTER AND THE FIRST ATTEMPT HERE WAS WRONG. This page does not use MUI
      // Alerts, so watching [role="alert"] collected nothing at all, and the cases that assert a
      // problem was NOT reported would have passed over an empty list. Both places the page
      // renders uploadStatus.message are watched instead: the inline span beside the buttons, and
      // the large line under the spinner that is shown while a progress value exists.
      //
      // expectThePageSaidSomething() reads __uploadStatuses so a test can refuse to interpret
      // silence as good news.
      (window as any).__progressValues = [];
      const seen = new Set<string>();

      // A MutationObserver, NOT a poll. The first version sampled every 100ms and missed the
      // retry notice entirely: the page says "retrying in 1s" and replaces it as soon as the next
      // attempt starts, so a sampler can step straight over a message a person would have read.
      // The observer fires on the DOM update itself, so nothing the page displays is missed.
      const collect = () => {
        // EVERY line the page is displaying, not two hand picked selectors. Picking selectors
        // meant guessing which of several places a given severity renders in, and the retry
        // notice turned out to render in none of the two that were guessed. Reading the whole
        // visible text cannot miss a message on the grounds that it appeared somewhere else.
        // BOTH, because each one misses what the other catches. innerText only reports text that
        // is actually rendered, so it drops a status the page is holding in an element that is not
        // on screen; the selectors read textContent, which does not care, but only from the two
        // places this page is known to put a status.
        const texts: string[] = [];
        document
          .querySelectorAll('[data-testid="upload-status"], div.text-xl.font-semibold')
          .forEach((node) => texts.push((node.textContent || '').trim()));
        (document.body.innerText || '').split('\n').forEach((line) => texts.push(line.trim()));
        texts.forEach((text) => {
          if (text && !seen.has(text)) {
            seen.add(text);
            (window as any).__uploadStatuses.push(text);
          }
        });

        // An undeduplicated timeline of the status bar alone, so a message that appears and is
        // replaced can be seen in order rather than inferred from a set.
        const statusBar = document.querySelector('[data-testid="upload-status"]');
        const current = statusBar ? (statusBar.textContent || '').trim() : '';
        const timeline = (window as any).__statusTimeline || ((window as any).__statusTimeline = []);
        if (current && timeline[timeline.length - 1] !== current) timeline.push(current);
        // The bar in the status line. MUI reports its position in aria-valuenow.
        const bars = [...document.querySelectorAll('[role="progressbar"]')] as HTMLElement[];
        const values = bars.map((b) => b.getAttribute('aria-valuenow') ?? '(none)').join('|');
        const seenValues = (window as any).__progressValues as string[];
        if (bars.length && seenValues[seenValues.length - 1] !== values) seenValues.push(values);
      };
      new MutationObserver(collect).observe(document.body, {
        subtree: true,
        childList: true,
        characterData: true,
        attributes: true,
        // aria-valuenow as well as style: the progress bar reports its position in that
        // attribute, and watching only `style` meant every move of it went unrecorded.
        attributeFilter: ['style', 'aria-valuenow'],
      });
      collect();

      // The heap still needs a clock: nothing mutates the DOM while a gigabyte is in flight.
      setInterval(() => {
        const memory = (performance as any).memory;
        if (memory && typeof memory.usedJSHeapSize === 'number') {
          const peak = (window as any).__peakHeapBytes || 0;
          (window as any).__peakHeapBytes = Math.max(peak, memory.usedJSHeapSize);
        }
      }, 250);
    },
    { sinkUrl, mode, targetFile },
  );
}

/**
 * The page connects to Hypha on its own and writes the result into the same store fields. A
 * connection that fails after the fakes are installed would null them out, and the spec would then
 * be driving the real thing, or nothing at all, while still looking like it had set up correctly.
 * So the fakes are checked immediately before they are relied on, and a loss is a failure with a
 * name rather than a confusing timeout further down.
 */
async function expectFakesStillInstalled(page: Page) {
  const state = await page.evaluate(() => {
    const s = (window as any).__hyphaStore.getState();
    return {
      fakeManager: !!(s.artifactManager && s.artifactManager.__isFake),
      loggedIn: !!s.isLoggedIn,
      hasServer: !!s.server,
    };
  });
  expect(state, 'the page replaced the fake store state before the upload started').toEqual({
    fakeManager: true,
    loggedIn: true,
    hasServer: true,
  });
}

async function gotoUpload(page: Page, mode: string, targetFile: string) {
  await page.goto(`${BASE_URL}/#/upload`);
  await installFakes(page, sink.url, mode, targetFile);
}

async function statuses(page: Page): Promise<string[]> {
  return page.evaluate(() => (window as any).__uploadStatuses || []);
}

async function progressValues(page: Page): Promise<number[]> {
  const raw: string[] = await page.evaluate(() => (window as any).__progressValues || []);
  return raw
    .map((entry) => Number(entry.split('|')[0]))
    .filter((value) => Number.isFinite(value));
}

/**
 * Refuse to read silence as good news.
 *
 * Every case below asserts something about what the page said. If the collector above stopped
 * matching the page's markup, it would collect nothing, and the assertions that check a message is
 * ABSENT would all pass. This is the guard against that, and it is called before any of them.
 */
async function expectThePageSaidSomething(page: Page) {
  const lines = await statuses(page);
  expect(
    lines.length,
    'the status collector saw no text at all, so nothing below is evidence of anything',
  ).toBeGreaterThan(0);
}

// The suite default is 30 seconds, which is shorter than any upload worth testing. Set per file
// rather than per case so a new case cannot inherit the default by accident.
test.describe.configure({ timeout: 10 * 60 * 1000 });

test.describe('uploads survive a bad link', () => {
  test('a large file uploads with progress that moves, without being read into the tab', async ({
    page,
  }) => {
    test.setTimeout(20 * 60 * 1000);

    const dir = caseDir('large', 'weights.pt');
    const weights = writeFixture('weights.pt', LARGE_FILE_BYTES, dir);
    const rdf = path.join(dir, 'rdf.yaml');

    await gotoUpload(page, 'ok', 'weights.pt');
    await chooseFiles(page, [rdf, path.join(dir, 'README.md'), weights]);

    await startUpload(page);
    await waitForSettled(page, 15 * 60 * 1000);

    await expectThePageSaidSomething(page);

    const received = sink.record().find((entry) => entry.name === 'weights.pt');
    expect(received, 'the sink received weights.pt').toBeTruthy();
    expect(received!.size).toBe(LARGE_FILE_BYTES);

    // PROGRESS MOVED, which is the clause. Read two ways, because either one alone could be
    // measuring the harness rather than the page: the percentage in the status text, and the
    // width the page actually gave the progress bar.
    // Taken from the observer's record of EVERY status the page displayed, not from a sampler.
    // A sampler reading the latest line every 500ms caught exactly one percentage on a fast link
    // and reported that progress had not moved, which was a fact about the sampler.
    const samples = (await statuses(page))
      .map((line) => line.match(/\((\d+)%\)/))
      .filter((m): m is RegExpMatchArray => m !== null)
      .map((m) => Number(m[1]));
    const distinct = [...new Set(samples)].sort((a, b) => a - b);
    console.log(`progress percentages seen in the status line: ${distinct.join(', ')}`);
    expect(distinct.length).toBeGreaterThan(1);
    expect(distinct.some((value) => value > 0 && value < 100)).toBe(true);

    // THE BAR ITSELF, now that the harness is reading the one a contributor sees. This used to
    // be recorded and not asserted on, because the element it read never moved and the honest
    // thing was to say so rather than assert either way. The element was the wrong one: it sat
    // in a block that is not mounted during an upload. The bar in the status bar is fed the same
    // package progress as the text, and its position is in aria-valuenow.
    const barValues = await progressValues(page);
    const distinctBar = [...new Set(barValues)].sort((a, b) => a - b);
    console.log(`progress bar aria-valuenow values: ${distinctBar.join(', ') || 'none'}`);
    expect(distinctBar.length, 'the progress bar took more than one position').toBeGreaterThan(1);
    expect(
      distinctBar.some((value) => value > 0 && value < 100),
      'the progress bar passed through a position between empty and full',
    ).toBe(true);

    // NOT READ INTO THE TAB. The old upload helper's replacement hands the `File` itself to
    // xhr.send, which streams it from disk. Reading it instead, with file.arrayBuffer(), would put
    // the whole gigabyte in the tab at once. The heap is sampled throughout for that reason.
    //
    // Chromium only: performance.memory is non standard. If it is missing this prints SKIPPED and
    // asserts nothing, rather than passing quietly on a measurement that never happened.
    const heap = await page.evaluate(() => (window as any).__peakHeapBytes ?? null);
    if (heap === null) {
      console.log('heap ceiling: SKIPPED, performance.memory is not available in this browser');
    } else {
      const heapMb = Math.round(heap / (1024 * 1024));
      console.log(`peak JS heap during a ${LARGE_FILE_MB} MB upload: ${heapMb} MB`);
      expect(heap).toBeLessThan(LARGE_FILE_BYTES / 2);
    }

    // And nothing was reported as wrong.
    const lines = await statuses(page);
    expect(lines.join(' ')).not.toMatch(/did not upload completely|failed/i);
  });

  test('a transient server failure is retried without the contributor doing anything', async ({ page }) => {
    const dir = caseDir('flaky', 'weights-flaky.pt');
    const weights = writeFixture('weights-flaky.pt', 6 * 1024 * 1024, dir);
    const rdf = path.join(dir, 'rdf.yaml');

    await gotoUpload(page, 'flaky', 'weights-flaky.pt');
    await chooseFiles(page, [rdf, path.join(dir, 'README.md'), weights]);
    await startUpload(page);
    await waitForSettled(page, 4 * 60 * 1000);

    await expectThePageSaidSomething(page);

    // The sink saw the upload twice: once dropped, once accepted. Nobody clicked anything between.
    const weightAttempts = sink.attempts.filter((a) => a.path === 'weights-flaky.pt');
    console.log('attempts:', JSON.stringify(weightAttempts, null, 2));
    expect(weightAttempts.length).toBeGreaterThanOrEqual(2);
    expect(weightAttempts[0].outcome).toBe('503');
    expect(weightAttempts[weightAttempts.length - 1].outcome).toBe('200');

    const stored = sink.record().find((entry) => entry.name === 'weights-flaky.pt');
    expect(stored!.size).toBe(6 * 1024 * 1024);

    // The contributor was told a retry was coming, by name, and never asked to act.
    const lines = await statuses(page);
    console.log('status bar timeline:', JSON.stringify(
      await page.evaluate(() => (window as any).__statusTimeline || []), null, 2));
    console.log('statuses:', JSON.stringify(lines.filter((l) => /upload|retry|checking|calculat/i.test(l)), null, 2));
    expect(lines.some((line) => /weights-flaky\.pt is paused/.test(line) && /Trying again in/.test(line))).toBe(true);
  });

  test('an upload that keeps failing says which file, and stops promising a retry', async ({
    page,
  }) => {
    const dir = caseDir('fail', 'weights-doomed.pt');
    const weights = writeFixture('weights-doomed.pt', 2 * 1024 * 1024, dir);
    const rdf = path.join(dir, 'rdf.yaml');

    await gotoUpload(page, 'fail', 'weights-doomed.pt');
    await chooseFiles(page, [rdf, path.join(dir, 'README.md'), weights]);
    await startUpload(page);
    await waitForSettled(page, 4 * 60 * 1000);

    await expectThePageSaidSomething(page);
    const lines = await statuses(page);
    console.log('statuses:', JSON.stringify(lines, null, 2));

    // NAMED. This is the half of the clause that is easy to leave out: a failure that exhausts the
    // retries has to say which file it was, not just that something went wrong.
    const named = lines.filter((line) => line.includes('weights-doomed.pt'));
    expect(named.length).toBeGreaterThan(0);

    // And the last word about it does not promise another attempt that is not coming.
    const final = named[named.length - 1];
    expect(final).toMatch(/failed/i);
    expect(final).not.toMatch(/trying again/i);

    // WHAT SURVIVES THE THREE SECOND TIMER. The status line clears, and what is left is the
    // error dialog the page raises alongside it. That is what the contributor is actually
    // looking at by the time they read it, so it is what has to name the file.
    await page.waitForTimeout(4500);
    const body = await page.evaluate(() => document.body.innerText || '');
    expect(body, 'the report still on screen names the file that failed').toContain('weights-doomed.pt');
  });

  test('a truncated upload is caught by the size check and reported by name', async ({ page }) => {
    const consoleLines: string[] = [];
    page.on('console', (m) => consoleLines.push(`[${m.type()}] ${m.text()}`));

    const dir = caseDir('truncate', 'weights-short.pt');
    const weights = writeFixture('weights-short.pt', 4 * 1024 * 1024, dir);
    const rdf = path.join(dir, 'rdf.yaml');

    await gotoUpload(page, 'truncate', 'weights-short.pt');
    await chooseFiles(page, [rdf, path.join(dir, 'README.md'), weights]);
    await startUpload(page);
    await waitForSettled(page, 4 * 60 * 1000);

    await expectThePageSaidSomething(page);
    console.log('sink record:', JSON.stringify(sink.record(), null, 2));
    console.log('console:', JSON.stringify(consoleLines.filter((l) => /verif|upload|short/i.test(l)), null, 2));
    console.log('url now:', page.url());

    // The server took every byte and kept half, which is exactly what a cut-off upload looks like
    // from the page: a 200 and a short object.
    const stored = sink.record().find((entry) => entry.name === 'weights-short.pt');
    expect(stored!.size).toBe(2 * 1024 * 1024);

    const lines = await statuses(page);
    console.log('statuses:', JSON.stringify(lines, null, 2));
    const complaint = lines.find((line) => line.includes('weights-short.pt') && /did not upload completely/.test(line));
    expect(complaint, 'the page named the short file').toBeTruthy();
    expect(complaint).toContain('2.0 MB');
    expect(complaint).toContain('4.0 MB');

    // The run is over, so nothing on the page may still say it is going. A disabled button
    // reading "Uploading..." over a report that the upload went wrong is two answers at once.
    const stuck = await page.locator('button:disabled', { hasText: /uploading\.\.\./i }).count();
    expect(stuck, 'no control is left claiming the upload is still running').toBe(0);

    // The page really did look, rather than reporting from what it hoped it sent.
    expect(await page.evaluate(() => (window as any).__listCalls)).toBeGreaterThan(0);

    // IT IS STILL THERE FOUR SECONDS LATER, and this is the assertion the first version of this
    // case was missing. The observer records a message that lived for three seconds exactly as
    // it records one that stays, so every check above passed over a page that had already gone
    // blank. A timer clears any status that is not in-flight progress after 3000 ms, so the wait
    // below is longer than that on purpose.
    await page.waitForTimeout(4500);
    const panel = page.getByTestId('upload-verification-problem');
    await expect(panel, 'the report is still on screen after the status line has been cleared')
      .toBeVisible();
    await expect(panel).toContainText('weights-short.pt');
    await expect(panel).toContainText('did not upload completely');

    // AND IT LEADS SOMEWHERE. A contributor who is told their upload is incomplete needs a way
    // to the thing that was uploaded. The button used to read a field the upload page never
    // sets, so it was inert exactly here.
    const onward = page.getByRole('button', { name: 'Continue to the edit page' });
    await expect(onward).toBeEnabled();
    await onward.click();
    await page.waitForURL(/\/edit\//, { timeout: 30 * 1000 });
    expect(page.url()).toContain('/edit/');
  });

  test('CONTROL: the same spec against a healthy sink reports nothing wrong', async ({ page }) => {
    // Without this, every assertion above could be passing because the page always complains.
    const dir = caseDir('control', 'weights-control.pt');
    const weights = writeFixture('weights-control.pt', 4 * 1024 * 1024, dir);
    const rdf = path.join(dir, 'rdf.yaml');

    await gotoUpload(page, 'ok', 'weights-control.pt');
    await chooseFiles(page, [rdf, path.join(dir, 'README.md'), weights]);
    await startUpload(page);
    await waitForSettled(page, 4 * 60 * 1000);

    await expectThePageSaidSomething(page);

    console.log('sink attempts:', JSON.stringify(sink.attempts, null, 2));
    console.log('sink record:', JSON.stringify(sink.record(), null, 2));
    console.log('statuses:', JSON.stringify(await statuses(page), null, 2));

    const stored = sink.record().find((entry) => entry.name === 'weights-control.pt');
    expect(stored, 'the sink stored weights-control.pt').toBeTruthy();
    expect(stored!.size).toBe(4 * 1024 * 1024);

    const lines = await statuses(page);
    expect(lines.join(' ')).not.toMatch(/did not upload completely/);
    expect(lines.join(' ')).not.toMatch(/failed/i);
    expect(sink.attempts.filter((a) => a.path === 'weights-control.pt')).toHaveLength(1);
  });
});

/**
 * Hand the files to the page's own file input.
 *
 * There is more than one file input in this tree: the dropzone renders one, and the page renders a
 * separate pair for "choose files" and "choose a folder". The folder one carries webkitdirectory,
 * and handing a plain file list to it does not do what this test means. So the directory inputs are
 * excluded by attribute and the count is asserted rather than assumed, because a selector that
 * silently matched nothing would make setInputFiles throw somewhere less obvious.
 */
async function chooseFiles(page: Page, files: string[]) {
  // `attached`, not visible: react-dropzone keeps its input hidden, and waiting for visibility
  // times out on an input that is working perfectly. The wait is needed at all because the store
  // seam exists on the window several seconds before React has rendered the page that uses it.
  await page.waitForSelector('input[type=file]', { state: 'attached', timeout: 60000 });
  const input = page.locator('input[type=file]:not([webkitdirectory])');
  const count = await input.count();
  expect(count, 'at least one non-directory file input').toBeGreaterThan(0);
  await input.first().setInputFiles(files);
  await expect(page.getByText(/successfully loaded \d+ files?/i)).toBeVisible({ timeout: 60000 });
}

/** Validate, then upload. Both are the page's own buttons. */
async function startUpload(page: Page) {
  await expectFakesStillInstalled(page);
  const validate = page.getByRole('button', { name: /validate/i }).first();
  await validate.click();
  await expect(page.getByText('Format validation passed')).toBeVisible({ timeout: 60000 });

  const upload = page.getByRole('button', { name: /^upload$/i }).first();
  await expect(upload).toBeEnabled({ timeout: 30000 });
  await upload.click();

  // Clicking Upload does not start an upload. It shows the terms of service and waits, which is
  // the real flow a contributor goes through, and a spec that stopped at the first click sat there
  // measuring nothing while the page politely asked a question.
  const agree = page.getByRole('button', { name: /i agree and continue upload/i });
  await expect(agree).toBeVisible({ timeout: 30000 });
  await agree.click();

  // AND THE RUN CAN STOP AGAIN, ON A SECOND QUESTION. When the checksums the page computed do not
  // match what the descriptor declares, it offers to update the descriptor and waits. A file over
  // 10 MB takes the code path that notices, which is why this only appeared on the large case: the
  // page sat on this dialog for fifteen minutes looking exactly like a hang, with nothing uploaded
  // and no error anywhere. Answering it is part of the flow a contributor goes through.
  // The manifest declares a checksum of zeros, so it is asked every time.
  await page.getByRole('button', { name: /update & continue/i }).click({ timeout: 120000 });
}

/**
 * Wait until the page stops changing its status line.
 *
 * Deliberately not "wait for success": three of these cases are supposed to end badly, and a
 * helper that waited for a happy ending would time out on exactly the runs that matter.
 */
async function waitForSettled(page: Page, timeout: number) {
  // A STEP IN PROGRESS IS NOT A SETTLED ONE. Hashing a gigabyte holds the status line at
  // "Calculating file checksums..." for a long time without changing it, and a plain stability
  // check read that as finished and went on to assert that nothing had been uploaded. So a status
  // that names work in progress never counts as settled, however still it is.
  const inProgress = /processing|calculating|uploading|checking the size|is paused/i;
  const started = Date.now();
  let last = '';
  let stableFor = 0;
  while (Date.now() - started < timeout) {
    const timeline: string[] = await page.evaluate(() => (window as any).__statusTimeline || []);
    const current = timeline[timeline.length - 1] || '';
    const settledEnough = current !== '' && !inProgress.test(current);
    if (current === last) {
      stableFor += 1;
      if (stableFor >= 10 && settledEnough) return;
      // The page leaves the upload page when a run ends cleanly, which is terminal whatever the
      // last status said.
      if (page.url().includes('/#/edit/')) return;
    } else {
      stableFor = 0;
      last = current;
    }
    await page.waitForTimeout(500);
  }
  throw new Error(`the upload never settled; last status was ${JSON.stringify(last)}`);
}
