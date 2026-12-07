/**
 * That the training pages are REACHABLE, and that the module one reads agrees
 * with the one the other writes.
 *
 * Both claims are invisible to every behavioural test in this repository. Jest
 * never mounts the router, and the production build is happy to compile a page
 * nothing routes to: the first commit of this work proved that, since the build
 * was green while neither of the new modules appeared in the emitted bundle at
 * all. The same thing happened again when these components moved here, and
 * worse: `LossChart.tsx` was committed importing a module that did not exist in
 * the tree, and the build said nothing, because nothing imported `LossChart`.
 * So the route, the link to it, and the label convention are checked here as
 * SOURCE TEXT.
 *
 * This is not a behavioural test and does not pretend to be. It cannot tell
 * whether a page renders correctly, only whether it can be reached and whether
 * the two definitions of one wire convention still match.
 */

import fs from 'fs';
import path from 'path';

const read = (rel: string) => fs.readFileSync(path.join(__dirname, rel), 'utf8');

describe('the training pages are reachable', () => {
  const trainingPage = read('TrainingPage.tsx');

  it('routes both pages under the dataset alias', () => {
    expect(trainingPage).toContain("import FinetunePage from '../../pages/FinetunePage'");
    expect(trainingPage).toContain("import TrainingRunsPage from '../../pages/TrainingRunsPage'");
    expect(trainingPage).toMatch(/path=":alias\/finetune"\s+element=\{<FinetunePage \/>\}/);
    expect(trainingPage).toMatch(/path=":alias\/runs"\s+element=\{<TrainingRunsPage \/>\}/);
  });

  it('declares the two pages on SEPARATE paths', () => {
    // One path serving both would route one page to the other, and both would
    // still compile. These are now real nested routes rather than the pair of
    // hand-rolled pathname regexes this arm used to check, so react-router
    // ranks them and the dataset page cannot be swallowed by `:alias` -- but
    // the two still have to be declared apart, which is what can regress.
    const paths = trainingPage.match(/path="([^"]*)"/g) || [];
    expect(paths).toContain('path=":alias/finetune"');
    expect(paths).toContain('path=":alias/runs"');
    expect(new Set(paths).size).toBe(paths.length);
  });

  it('is mounted at /training by the app, or no path reaches it at all', () => {
    const app = read('../../App.tsx');
    expect(app).toContain("import TrainingPage from './components/training/TrainingPage'");
    expect(app).toMatch(/path="\/training\/\*"\s+element=\{<TrainingPage \/>\}/);
  });

  it('is linked from the dataset page, not only addressable by URL', () => {
    const panel = read('FinetuneView.tsx');
    expect(panel).toMatch(/href=\{`\/#\/training\/\$\{alias\}\/runs`\}/);
    // The link carries the PAGE'S OWN NAME rather than "All runs", which was a
    // third name for a thing already called two others. The constant is
    // asserted rather than the words, so the link and the page heading cannot
    // be renamed apart.
    expect(panel).toContain('{RUNS_PAGE}');
    expect(panel).toMatch(/import \{[^}]*RUNS_PAGE[^}]*\} from '\.\/trainingVocabulary'/);
  });

  it('is reached by a CLICK from the dataset page, not just by a link in a panel', () => {
    // The lead's rule for this work: do not land a route that no click
    // reaches. The dataset page's label chooser is the one way in, and it has
    // to point at the training page rather than the Colab page's old copy.
    const overview = read('../colab/DatasetOverview.tsx');
    expect(overview).toMatch(/navigate\(`\/training\/\$\{toAlias\(artifactId\)\}\/finetune\?/);
    expect(overview).not.toMatch(/navigate\(`\/colab\/\$\{toAlias\(artifactId\)\}\/finetune\?/);
  });

  it('the page mounts the panel, which mounts the container, which mounts the view', () => {
    // The whole chain, because a link missing from the MIDDLE of it is what
    // review found: the page used to mount the container directly and pass no
    // `actionsFor`, so the per-run actions never existed for any user while
    // every component test of their gating passed.
    const page = read('../../pages/TrainingRunsPage.tsx');
    // The IMPORT and the exact element, not a prefix. A reviewer proved the
    // prefix form worthless: /<TrainingRunsPanel/ also matches
    // <TrainingRunsPanelX, so renaming the plain container to that name left
    // every suite green while the page rendered a list with no actions, which
    // is the exact defect this file exists to catch.
    expect(page).toContain(
      "import TrainingRunsPanel from '../components/training/TrainingRunsPanel'",
    );
    expect(page).toMatch(/<TrainingRunsPanel[\s>]/);
    expect(page).not.toMatch(/<TrainingRuns[\s>]/);
    const panel = read('TrainingRunsPanel.tsx');
    expect(panel).toMatch(/<TrainingRuns\s[^>]*actionsFor=\{actionsFor\}/);
    const container = read('TrainingRuns.tsx');
    expect(container).toMatch(/<TrainingRunsView/);
  });

  it('every module the training tree imports from itself is IN the training tree', () => {
    // The defect this arm exists for, measured: LossChart.tsx was committed
    // importing '../../utils/lossChartGeometry', which was not brought across
    // with it. Nothing imported LossChart, so webpack never compiled it and
    // the build passed. A same-directory import is cheap to verify, so it is
    // verified rather than assumed.
    // Test files are excluded, and not for tidiness: this file QUOTES import
    // statements as assertion strings, so scanning it matched its own text and
    // the arm failed on a tree that was correct.
    const files = fs
      .readdirSync(__dirname)
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
    const missing: string[] = [];
    for (const f of files) {
      const src = fs.readFileSync(path.join(__dirname, f), 'utf8');
      for (const m of src.matchAll(/from '\.\/([A-Za-z0-9_]+)'/g)) {
        const base = m[1];
        const hit = ['.ts', '.tsx'].some((ext) => fs.existsSync(path.join(__dirname, base + ext)));
        if (!hit) missing.push(`${f} -> ./${base}`);
      }
    }
    expect(missing).toEqual([]);
    // And the list it searched must be non-empty, or this passes vacuously.
    expect(files.length).toBeGreaterThan(10);
  });

  it('and every ../../ import out of the training tree resolves', () => {
    // Test files are excluded, and not for tidiness: this file QUOTES import
    // statements as assertion strings, so scanning it matched its own text and
    // the arm failed on a tree that was correct.
    const files = fs
      .readdirSync(__dirname)
      .filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f));
    const missing: string[] = [];
    let checked = 0;
    for (const f of files) {
      const src = fs.readFileSync(path.join(__dirname, f), 'utf8');
      for (const m of src.matchAll(/from '(\.\.\/[^']+)'/g)) {
        const rel = m[1];
        checked += 1;
        const base = path.join(__dirname, rel);
        const hit = ['.ts', '.tsx', '/index.ts', '/index.tsx'].some((ext) =>
          fs.existsSync(base + ext),
        );
        if (!hit) missing.push(`${f} -> ${rel}`);
      }
    }
    expect(missing).toEqual([]);
    expect(checked).toBeGreaterThan(10);
  });

  it('the page hands the panel what the export dialog needs', () => {
    // The dialog needs the artifact manager and the user, and neither reaches
    // it from the container. A panel rendered without them compiles and then
    // fails at the moment the user clicks Export.
    const page = read('../../pages/TrainingRunsPage.tsx');
    expect(page).toMatch(/user=\{user\}/);
    expect(page).toMatch(/artifactManager=\{artifactManager\}/);
    // And it has to READ them from the store, not merely name the props.
    expect(page).toMatch(/const \{[^}]*\buser\b[^}]*\} = useHyphaStore\(\)/);
    expect(page).toMatch(/const \{[^}]*\bartifactManager\b[^}]*\} = useHyphaStore\(\)/);
  });
});

/**
 * Strip comments before looking for user-visible copy.
 *
 * Without this the cases below pass or fail on prose in a code comment, and the
 * comments here deliberately DISCUSS the old wording in order to explain it. A
 * test that cannot tell a comment from a label would make documenting the
 * defect impossible.
 */
const codeOnly = (source: string) =>
  source
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.replace(/\/\/.*$/, ''))
    .join('\n');

describe('the split vocabulary, for the two files that moved here', () => {
  /**
   * Handed over by the Colab lane on 2026-12-07, and it is a real gap rather
   * than a courtesy.
   *
   * That lane's `splitVocabulary.test.ts` asserted these two occurrences while
   * `FinetuneView.tsx` and `Finetune.tsx` still lived in `colab/`. Moving those
   * files here made its guard open paths that no longer exist, so it was scoped
   * to the files that lane still owns. These two travel with MY files, so
   * without this block nothing guards them on either side: the merged tree
   * would be the only place the loss showed, and only as an ENOENT.
   *
   * The page calls the held-out images VALIDATION, which is what they are. The
   * WIRE KEY is a different thing and must NOT change: `test` is the broker's
   * split vocabulary, in `get_split`'s payload and in `update_split`'s
   * arguments. Renaming it would be a protocol change dressed as a wording fix.
   */
  it('keeps the broker wire key exactly where it is', () => {
    const view = codeOnly(read('FinetuneView.tsx'));
    expect(view).toMatch(/assignment\[r\.stem\] === 'test'/);
  });

  it('still says what happens when the held-out images are not available', () => {
    // This sentence was on the page before any of the vocabulary work and said
    // validation all along, which is what made "test" the odd word out.
    const finetune = codeOnly(read('Finetune.tsx'));
    expect(finetune).toContain('internal validation slice');
    // The validation-reuse sentence moved to the runs view with the run list it
    // belongs to, so this file must no longer carry it.
    expect(finetune).not.toContain('validationReusedSentence');
  });
});

describe('the dataset label convention has ONE definition in effect', () => {
  it('matches the prefix the training page writes', () => {
    // `Finetune.tsx` builds a run's label as `${alias}/${annotationLabel}`
    // when it submits, and the runs page filters on that prefix. Two copies of
    // a wire convention drift, and the way this one would drift is a runs page
    // that silently lists nothing.
    const finetune = read('Finetune.tsx');
    expect(finetune).toMatch(
      /sessionTag = \(alias: string, annotationLabel: string\) =>\s*`\$\{alias\}\/\$\{annotationLabel\}`/,
    );
    const utils = fs.readFileSync(path.join(__dirname, '../../utils/trainingRuns.ts'), 'utf8');
    expect(utils).toMatch(/return `\$\{alias\}\/`;/);
  });
});

describe('the training pages say one thing once, and in one vocabulary', () => {
  /**
   * Whitespace-normalised, because this reads SOURCE and JSX wraps prose
   * wherever the line length says. A sentence this guard was watching for
   * moved one word onto the next line during an edit and the guard stopped
   * seeing it, reporting that the duplicate was gone when the sentence was
   * simply hyphenated across a newline. What the reader sees has no line
   * breaks in it, so neither should the thing being matched.
   */
  const flat = (src: string) => src.replace(/\s+/g, ' ');
  const page = flat(read('../../pages/TrainingRunsPage.tsx'));
  const view = flat(read('TrainingRunsView.tsx'));
  const finetuneView = flat(read('FinetuneView.tsx'));
  const finetune = flat(read('Finetune.tsx'));

  it('does not print the same reassurance twice on one screen', () => {
    // A review found "the list is kept by the training service ... reloading
    // here does not lose it" in the page header AND again in the empty state
    // directly below it. It is true, and worth saying, once.
    const occurrences = [page, view].filter((src) => /reloading here does not lose it/i.test(src));
    expect(occurrences).toHaveLength(1);
    expect(page).toMatch(/reloading here does not lose/i);
  });

  it('sends the reader to a page that a button actually names', () => {
    // The empty state used to point at "the training page". Nothing was
    // called that.
    expect(view).not.toMatch(/from the training page/i);
    expect(view).toMatch(/\{FINETUNE_PAGE\}/);
  });

  it('calls a training attempt a RUN, never a session, on either page', () => {
    // Three names for one thing was the finding: "Training sessions", "All
    // runs", "Fine-tune", "Training runs". `session` survives only as the
    // service's wire field (`session_id`) and in variable names, which no
    // reader sees, so this looks for the user-visible phrase.
    for (const src of [page, view, finetuneView, finetune]) {
      expect(src).not.toMatch(/>\s*Training sessions\s*</);
      expect(src).not.toMatch(/"Training sessions"/);
    }
  });

  it('does not say "run(s)" at a reader', () => {
    for (const src of [page, view, finetuneView, finetune]) {
      expect(src).not.toMatch(/run\(s\)/);
      expect(src).not.toMatch(/image\(s\)/);
    }
  });
});

describe('training configuration is its OWN PAGE, not a toggle', () => {
  const overview = read('../colab/DatasetOverview.tsx');
  const finetune = read('Finetune.tsx');
  const page = read('../../pages/TrainingRunsPage.tsx');

  it('is reached by navigating to a URL', () => {
    // The dataset page's action used to flip a local boolean, so the
    // configuration had no address: it could not be linked, reloaded or
    // returned to, and a review graded the clause RED on exactly that. The
    // label chooser now navigates.
    // The query string, not `?label=` specifically: the dataset page builds it
    // with URLSearchParams, so the label is one of several parameters and the
    // literal form this used to pin is not what the call site says.
    expect(overview).toMatch(/navigate\(`\/training\/\$\{toAlias\(artifactId\)\}\/finetune\?/);
    // This used to also assert that the old in-place open was GONE, so there
    // was one way in. The Colab page's old in-page fine-tuning view is still
    // on main on purpose: it is removed in one commit by the Colab lane once
    // the training page lands. Until then that assertion would fail on a tree
    // that is correct, so it waits for that commit rather than living here.
  });

  it('renders the configuration view from the route, for the label in the URL', () => {
    expect(finetune).toMatch(/import DatasetOverview from '\.\.\/colab\/DatasetOverview'/);
    expect(finetune).toMatch(/finetuneLabel=\{pendingLabel\}/);
  });

  it('does not pass a prop the component it mounts does not declare', () => {
    // THE ARM I SHOULD NOT HAVE REMOVED, and the reason it is written as a
    // coupled assertion rather than two separate ones.
    //
    // Round 1 refused this branch because `Finetune.tsx` renders
    // `<DatasetOverview finetuneLabel={pendingLabel} />` while
    // `DatasetOverviewProps` in this tree does not declare `finetuneLabel`.
    // React silently drops an undeclared prop, so instead of a configuration
    // view for that label the whole Colab dataset page renders nested inside
    // the training page, in its default state. Measured: the prop appears 8
    // times in that file on the branch the configuration view came from, and 0
    // times on main, which is the version this tree has.
    //
    // My first version of this file asserted the PASS and then deleted the
    // DECLARE half, because the declare half failed here. That reasoning was
    // backwards: a prop that main does not declare means the CODE passing it is
    // broken against main, not that the test is wrong. Deleting the failing half
    // turned the guard into something that pins a call to a prop that does not
    // exist.
    //
    // So the two halves are now ONE case. It cannot be satisfied by weakening
    // either side: it goes green when the Colab lane's `finetuneLabel` change
    // lands, or if this tree stops passing the prop, and it stays red for as
    // long as the mismatch exists.
    const overview = read('../colab/DatasetOverview.tsx');
    const passes = /finetuneLabel=\{/.test(finetune);
    const declares = /finetuneLabel\s*\??\s*:/.test(overview);
    expect({ passes, declares }).toEqual({ passes, declares: passes });
  });

  it('offers a label to configure when the URL names none', () => {
    // A page that needs a query parameter and says nothing without one is a
    // dead end for anyone who reaches it from a bookmark or the breadcrumb.
    expect(finetune).toMatch(/Choose what to train on/);
  });

  it("does NOT also list the runs, which is the progress page's job", () => {
    // The reviewer's words: "/finetune is still the progress page". It listed
    // every run, with their outcomes and per-run actions, directly under the
    // form that starts a new one.
    expect(finetune).not.toMatch(/\{\/\* Sessions list \*\/\}/);
    expect(finetune).not.toMatch(/sortedSessions\.map/);
    // It points at the page that does list them.
    expect(finetune).toMatch(/\/training\/\$\{artifactAlias\}\/runs/);
    expect(page).toMatch(/TrainingRunsPanel/);
  });

  it('sends the user to the progress page once a run has started', () => {
    // Starting used to leave them on this page, where the list they had just
    // added to was. With the list gone, staying would mean watching an empty
    // form.
    expect(finetune).toMatch(/navigate\(`\/training\/\$\{artifactAlias\}\/runs`\)/);
  });
});

describe('the run-list apparatus has ONE home, and it is the runs page', () => {
  // Splitting the runs list onto its own page left the whole apparatus behind
  // on the configuration page: state, a poll loop, Stop, Refresh and Export
  // handlers, and an export dialog. None of it was reachable -- the three
  // handlers were each declared and referenced nowhere, and `sessions` was
  // read only by a `sortedSessions` that was itself unused -- and nothing
  // could see that. The build compiles unreachable code, the suite never
  // mounted it, and a copy that still LOOKS wired reads as the live one to the
  // next person who edits it.
  // COMMENTS STRIPPED, and that is not tidiness. The first version of these
  // arms read the raw source, and deleting the stamp from the live path left
  // them green: the comment above the stamp names `exported_model_id`, so the
  // grep matched the prose that describes the write after the write was gone.
  // Measured by mutation. Every arm below reads code only.
  const finetune = codeOnly(read('Finetune.tsx'));
  const panel = codeOnly(read('TrainingRunsPanel.tsx'));

  it('leaves no runs list, poll loop or export dialog on the configuration page', () => {
    // Each of these is the apparatus of listing runs, not of configuring one.
    expect(finetune).not.toMatch(/list_training_sessions/);
    expect(finetune).not.toMatch(/createSessionPoller/);
    expect(finetune).not.toMatch(/ExportModelDialog/);
    expect(finetune).not.toMatch(/stop_training/);
  });

  it('keeps the stamp that records WHICH exported model came from which run', () => {
    // This is the arm that matters. `exported_model_id` had exactly one writer
    // in the frontend and it sat in the dead copy, so deleting the dead code
    // without moving this would have dropped the only record of an export's
    // provenance, silently and with every test still green. Nothing in this
    // repository READS the field, so no behavioural test can miss it either.
    const root = path.join(__dirname, '..', '..');
    const writers: string[] = [];
    const walk = (dir: string) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name)) {
          if (/exported_model_id/.test(codeOnly(fs.readFileSync(full, 'utf8')))) {
            writers.push(path.relative(root, full));
          }
        }
      }
    };
    walk(root);
    expect(writers).toEqual(['components/training/TrainingRunsPanel.tsx']);
  });

  it('carries the pointer GATE with the stamp, not just the stamp', () => {
    // The stamp is only safe while the split still points at this run: once a
    // newer run owns the pointer, writing here redirects the configuration
    // page's "start from the previous run" default onto the older session.
    // Moving the write without its gate would be worse than not moving it.
    expect(panel).toMatch(/ownsSplitPointer/);
    expect(panel).toMatch(/if \(!target\.splitName \|\| !target\.ownsSplitPointer\) return;/);
    // And it merges rather than replaces, so the stamp cannot drop the
    // session_history the start path writes onto the same checkpoint.
    expect(panel).toMatch(/\.\.\.\(target\.checkpoint \|\| \{\}\)/);
  });
});
