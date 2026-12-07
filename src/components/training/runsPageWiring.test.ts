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

/**
 * The body of `getEffectiveTrainingServiceId`, for the arms that assert the
 * ORDER of its layers rather than the expressions that implement them.
 *
 * Scoped to that function on purpose. The names it calls are also DECLARED in
 * this file, above it, and a declaration contains its own call text
 * (`getTrainingSitePreference()` is a substring of
 * `getTrainingSitePreference(): string | null`), so a whole-file `indexOf`
 * finds the declaration and compares the order of declarations instead of the
 * order of layers. That comparison happens to hold today and would keep
 * holding after the layers were reordered, which is the opposite of what the
 * arms are for.
 *
 * THROWS rather than returning empty when the function is not found. An empty
 * string satisfies every `not.toMatch` and makes every `indexOf` return -1, so
 * a rename would turn these arms green instead of red.
 */
const resolverBody = (pinSource: string): string => {
  // The TRAILING PAREN matters. Without it the marker is a PREFIX of any
  // renamed version of the function (`...ServiceIdV2`), so a rename that breaks
  // every importer would still be extracted from happily and these arms would
  // report green. Measured: a mutant renaming it was caught by 15 behavioural
  // cases and by neither arm here.
  const marker = 'export function getEffectiveTrainingServiceId(';
  const start = pinSource.indexOf(marker);
  if (start === -1) {
    throw new Error(`${marker} not found in trainingServicePin.ts`);
  }
  const end = pinSource.indexOf('\n}', start);
  const body = pinSource.slice(start, end === -1 ? undefined : end);
  if (body.length < 200) {
    throw new Error(`extracted resolver body is implausibly short (${body.length} chars)`);
  }
  return body;
};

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
    expect(view).toMatch(/\{TRAINING_PAGE\}/);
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
    // THREE HALVES, not two, after a review pointed out the gap. Declaring a
    // prop is not reading one: a component can list `finetuneLabel` in its
    // props interface, never destructure it, and React will hand it over to
    // nobody. From the call site that is indistinguishable from the original
    // defect, and the two-part version of this arm would have called it fixed.
    //
    // `codeOnly` on both sides because the identifier is named in prose in
    // each file, including in this very explanation, and a comment must not be
    // able to satisfy a guard.
    const overview = codeOnly(read('../colab/DatasetOverview.tsx'));
    const passes = /finetuneLabel=\{/.test(finetune);
    const declares = /finetuneLabel\s*\??\s*:/.test(overview);
    // The destructuring list, which is where a function component reads it.
    const destructures = /^\s*finetuneLabel,\s*$/m.test(overview);
    expect({ passes, declares, destructures }).toEqual({
      passes,
      declares: passes,
      destructures: passes,
    });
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
    //
    // The call now carries router state as well, so the destination is matched
    // without pinning the argument list. Pinning `...runs`)` closed meant this
    // arm failed on a change to the start message that did not touch the
    // destination at all, which is the arm testing its own formatting rather
    // than the wiring.
    expect(finetune).toMatch(/navigate\(`\/training\/\$\{artifactAlias\}\/runs`/);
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

  it('closes the export dialog even when the stamp does not apply', () => {
    // A review found `setExportTarget(null)` sitting AFTER the two
    // skip-the-stamp guards, so an export that succeeded but whose split
    // pointer had moved on left the dialog open with nothing left to do in it.
    // The close is about the export, which is already done. The stamp is
    // separate, optional provenance.
    const panel = codeOnly(read('TrainingRunsPanel.tsx'));
    const close = panel.indexOf('setExportTarget(null);');
    const skip = panel.indexOf('if (!target.splitName || !target.ownsSplitPointer) return;');
    expect(close).toBeGreaterThan(-1);
    expect(skip).toBeGreaterThan(-1);
    expect(close).toBeLessThan(skip);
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

/**
 * The second click-through's findings, as arms that go red if the fix is undone.
 *
 * Every case below is SOURCE TEXT read through `codeOnly`, for the same reason
 * the cases above are: jest never mounts these pages, and the two defects this
 * whole pass is about, a name said three ways and a control that does nothing,
 * are both invisible to a build and to every behavioural test here.
 *
 * Comment-stripped WITHOUT EXCEPTION, including in the census arms. The last
 * round of this file learned that the hard way: an arm counting writers of one
 * field stayed green after the write was deleted, because the comment ABOVE the
 * write still named the field.
 */
describe('the action has ONE name, and it is "Train a model"', () => {
  const vocabulary = read('trainingVocabulary.ts');
  const overview = codeOnly(read('../colab/DatasetOverview.tsx'));
  const guide = codeOnly(read('../colab/ColabGuide.tsx'));
  const finetune = codeOnly(read('Finetune.tsx'));
  const landing = codeOnly(read('TrainingLanding.tsx'));
  const runsPage = codeOnly(read('../../pages/TrainingRunsPage.tsx'));
  const login = codeOnly(read('../LoginButton.tsx'));

  it('says it once, in the module the other files read', () => {
    expect(vocabulary).toMatch(/export const TRAINING_PAGE = 'Train a model';/);
    expect(vocabulary).toMatch(/export const TRAINING_ACTION = 'Train a model';/);
    // THE CONSTANT WAS RENAMED, not just revalued. `FINETUNE_PAGE` holding
    // "Train a model" is exactly the drift this module exists to prevent, and
    // it would read as correct in every call site.
    expect(vocabulary).not.toMatch(/FINETUNE_PAGE|FINETUNE_ACTION/);
  });

  it('has no second spelling of the page name left in any of them', () => {
    for (const src of [overview, guide, finetune, landing, runsPage, login]) {
      expect(src).not.toMatch(/Fine-tune a model/);
      expect(src).not.toMatch(/>\s*Finetune\s*</);
      expect(src).not.toMatch(/`Finetune: /);
    }
  });

  it('reaches the dataset page’s button through the constant', () => {
    // The button said "Finetune", one of the three names, and it is the one a
    // reader meets first. It lives under `colab/`, which is why it goes
    // through the shared constant rather than being retyped.
    expect(overview).toMatch(/import \{[^}]*TRAINING_ACTION[^}]*\} from '\.\.\/training\/trainingVocabulary'/s);
    expect(overview).toMatch(/\{TRAINING_ACTION\}/);
  });

  it('keeps "fine-tune" for the METHOD, in exactly one sentence', () => {
    // The review allows it once, as what the page does to a model. One
    // constant, so a second occurrence has to be a deliberate edit here.
    expect(vocabulary).toMatch(/export const TRAINING_METHOD_INFO =/);
    expect(vocabulary.match(/fine-tunes/g) || []).toHaveLength(1);
  });

  it('does not rename the route, which would break every shared link', () => {
    const trainingPage = read('TrainingPage.tsx');
    expect(trainingPage).toMatch(/path=":alias\/finetune"/);
  });

  it('does not put the one name on two different actions', () => {
    // Unifying the names surfaced a duplicate rather than creating one: the
    // split-builder panel carried a link to the configuration page, behind a
    // `hideFinetuneLink` prop that NOTHING ever passed, and the panel is
    // mounted in exactly one place, the dataset page, which already has a
    // "Train a model" button. So the same words sat twice on one screen
    // meaning two things, and the link was the worse of the two because it
    // dropped the split being built.
    const view = codeOnly(read('FinetuneView.tsx'));
    expect(view).not.toMatch(/hideFinetuneLink/);
    expect(view).not.toMatch(/\/#\/training\/\$\{alias\}\/finetune/);
    // The runs link stays: different question, different name.
    expect(view).toMatch(/\/#\/training\/\$\{alias\}\/runs/);
    // And the panel still has exactly one mount site, which is what makes the
    // reasoning above true. If a second one appears this arm should be
    // revisited rather than deleted.
    const overview = codeOnly(read('../colab/DatasetOverview.tsx'));
    expect((overview.match(/<FinetuneView/g) || []).length).toBe(1);
  });
});

describe('the trainer and the site are picked by NAME', () => {
  const picker = codeOnly(read('TrainingTargetPicker.tsx'));
  const view = codeOnly(read('FinetuneView.tsx'));
  const finetune = codeOnly(read('Finetune.tsx'));

  it('offers the allow-listed trainers and the discovered sites', () => {
    expect(picker).toMatch(/trainers\.map/);
    expect(picker).toMatch(/workers\.map/);
    expect(view).toMatch(/<TrainingTargetPicker/);
    expect(view).toMatch(/useTrainingWorkers\(\)/);
  });

  it('keeps the raw service id BEHIND the Advanced fold, on both pages', () => {
    // Demoted, not deleted: it is the only route to a development deployment.
    // What must not come back is it being the control a biologist meets.
    for (const src of [picker, finetune]) {
      const servicePicker = src.indexOf('<TrainingServicePicker');
      const advanced = src.indexOf('advancedOpen');
      expect(servicePicker).toBeGreaterThan(-1);
      expect(advanced).toBeGreaterThan(-1);
      // The fold's state is declared before the control it hides.
      expect(advanced).toBeLessThan(servicePicker);
    }
    // And it is not ALSO rendered unconditionally beside the chips, which is
    // what "behind the fold" would otherwise fail to mean.
    expect(view).not.toMatch(/<TrainingServicePicker/);
  });

  it('narrows the base models to the chosen trainer', () => {
    // Showing both families at once is what made the picker read as a list of
    // unrelated architectures.
    expect(view).toMatch(/selectedTrainer\.backends\.includes\(o\.backend\)/);
  });

  it('discovers sites instead of trusting a written list', () => {
    const hook = codeOnly(read('../../hooks/useTrainingWorkers.ts'));
    expect(hook).toMatch(/discoverWorkersHttp/);
    expect(hook).toMatch(/fetchWorkerAppsHttp/);
    // EXACT app id. `model-finetune-soup` is a different API on the same
    // worker, and a prefix match would offer it as a place to send a run.
    expect(hook).toMatch(/app\.appId !== TRAINER_APP_ID/);
    // And the allow-list still decides, so discovery cannot widen it.
    expect(hook).toMatch(/if \(!site \|\| !site\.trains\) continue;/);
  });

  it('resolves the active site ONCE, for the picker and the start message', () => {
    // Two copies of "which worker will this go to" is how a start message ends
    // up naming a site the call does not reach. Both read the SAME function
    // with the same three inputs, override then site preference then the list.
    expect(picker).toMatch(/activeTrainingWorker\(workers, target\.override, target\.site\)/);
    expect(finetune).toMatch(/activeTrainingWorker\(\s*trainingWorkers,\s*trainingOverride,\s*getTrainingSitePreference\(\),\s*\)/);
  });

  it('ENFORCES the allow-list on the default path, not just displays it', () => {
    // The defect a review found: with no override the resolution fell through
    // to the unqualified `bioimage-io/model-finetune` with `mode: 'random'`,
    // which picks among EVERY replica of that app in the workspace. So the
    // page could say "Starting on Berzelius" while the run went elsewhere, and
    // the chips were right only while exactly one replica existed.
    const pin = codeOnly(read('../../utils/trainingServicePin.ts'));
    // The preferred site's CURRENT replica, ahead of the load-balanced default.
    //
    // THIS ARM USED TO REQUIRE THE DEFECT, and that is the second time this
    // suite has done it, so it is worth naming. It matched
    // `if (site && WORKER_BY_SITE[site]) return WORKER_BY_SITE[site];`, which is
    // the ONE-REPLICA-PER-SITE lookup. A later row had to replace exactly that
    // with a membership test, because the allow-list is per site while a pin is
    // per replica, so the arm would have gone red on the fix and could only
    // stay green while the bug was there. What is structural is the ORDER of
    // the layers inside the resolver; the expression that implements layer 2 is
    // not. The candidate set is asserted behaviourally, by calling the
    // function, in trainingAllowList.test.ts.
    const resolver = resolverBody(pin);
    const override = resolver.indexOf('getTrainingServiceOverride()');
    const sitePref = resolver.indexOf('getTrainingSitePreference()');
    const fallThrough = resolver.indexOf('return DEFAULT_TRAINING_SERVICE_ID;');
    // PRESENT, each of them, before any order is compared. `indexOf` returns
    // -1 for a string that is absent, and -1 is less than every real position,
    // so an order assertion on its own goes GREEN when the thing it is ordering
    // has been deleted.
    expect(override).toBeGreaterThan(-1);
    expect(sitePref).toBeGreaterThan(-1);
    expect(fallThrough).toBeGreaterThan(-1);
    expect(override).toBeLessThan(sitePref);
    expect(sitePref).toBeLessThan(fallThrough);
    // And the override still wins over it, so Advanced is not overridden.
    expect(pin).toMatch(/const override = getTrainingServiceOverride\(\);\s*if \(override\) return override;/);
    // Discovery is what fills that map, so it is never a written-down list.
    const hook = codeOnly(read('../../hooks/useTrainingWorkers.ts'));
    expect(hook).toMatch(/publishTrainingWorkers\(/);
  });

  it('enforces the allow-list for a user who has named no site', () => {
    // The HALF OF THE ABOVE THAT WAS MISSING, and the case that matters most,
    // because naming a site is optional: nobody has to click a chip. Pinning
    // the preferred site fixed only the users who had expressed a preference.
    // With none, the resolution still fell through to the unqualified app name
    // under `mode: 'random'`, which picks among every replica serving it,
    // allow-listed or not. So for the ordinary user the allow-list stayed
    // decoration, which is exactly what the review refused.
    const pin = codeOnly(read('../../utils/trainingServicePin.ts'));
    // REWRITTEN. This arm used to match `const allowed = Object.keys(...)` and
    // the exact draw expression, so it pinned a LOCAL VARIABLE NAME. Renaming
    // it while fixing R4-1 turned the arm red against a file that satisfies
    // every property the arm's own comment describes, which is the signature of
    // a pin rather than a test. What is structural here is the ORDER of the
    // layers, and that is what it asserts now. The candidate set and the
    // allow-list enforcement are asserted behaviourally, by calling the
    // function, in trainingAllowList.test.ts.
    //
    // The candidate set is the published map, not the app name: layer 3 draws
    // over WORKER_BY_SITE's own keys.
    expect(pin).toMatch(/Object\.keys\(WORKER_BY_SITE\)/);
    // The draw is over the published SITES. It used to be asserted as
    // `Math.random()` within 80 characters of `WORKER_BY_SITE[`, which was true
    // only while the site's replica was read inline on the next line. Picking
    // one of a site's several replicas is a step of its own now, so the
    // adjacency is gone while the property is not: the candidate set is the
    // published map's own keys, which is the line above.
    const resolver = resolverBody(pin);
    const siteDraw = resolver.indexOf('Math.random()');
    const fallThrough = resolver.indexOf('return DEFAULT_TRAINING_SERVICE_ID;');
    const sitePref = resolver.indexOf('getTrainingSitePreference()');
    // PRESENT FIRST. All three of these were compared with `indexOf` alone, and
    // `indexOf` answers -1 for text that is absent: -1 is less than every real
    // position, so each comparison below passed vacuously once the thing it
    // ordered was deleted or renamed. The preferred-site arm in the case above
    // was in exactly that state after this row's fix removed the expression it
    // named, and it reported GREEN.
    expect(siteDraw).toBeGreaterThan(-1);
    expect(fallThrough).toBeGreaterThan(-1);
    expect(sitePref).toBeGreaterThan(-1);
    // ORDER MATTERS: the unqualified default has to come AFTER the allow-list
    // pick, or the pick is dead code and this arm would pass on a file that
    // never reaches it.
    expect(siteDraw).toBeLessThan(fallThrough);
    // And the preferred-site lookup still comes first, so a named site is not
    // traded for a random allow-listed one.
    expect(sitePref).toBeLessThan(siteDraw);
    // R4-1: the draw must be REMEMBERED, not repeated.
    //
    // This used to assert `writeAutoSite(` and `readAutoSite()` and their order
    // against Math.random(). A review refused that, correctly: those are
    // PRIVATE helper names, so renaming them fails the arm on a file that is
    // still right, which is the same name-pinning this suite's own cleanup set
    // out to remove. The sessionStorage KEY is a different thing. It is a
    // genuine external contract, because an existing tab's value is read back
    // under it, so it cannot be renamed freely and asserting it is not
    // pinning an implementation detail.
    //
    // "Drawn once rather than per call" is owned behaviourally by
    // trainingAllowList.test.ts's 'draws layer 3 ONCE per tab' case, which runs
    // the long loop a structural check cannot replace. This line only says the
    // remembering mechanism exists at all.
    // The CLOSING quote matters. `toContain('bioimage_training_auto_site')`
    // passed a mutant that renamed the key to `bioimage_training_auto_site_v2`,
    // because the old name is a substring of the new one, and a renamed key
    // silently abandons every existing tab's remembered draw. Matching the
    // whole quoted literal is what makes the assertion about the key rather
    // than about a prefix of it.
    expect(pin).toContain("'bioimage_training_auto_site'");
  });

  it('refuses to start when nothing is known to accept a run', () => {
    // The picker said "A run started now would be refused" while Start stayed
    // enabled. The gate is on the button, not only in the wording.
    expect(finetune).toMatch(/const haveTrainingTarget =/);
    expect(finetune).toMatch(/canStart =[\s\S]{0,160}&& haveTrainingTarget;/);
    // UNREADABLE IS NOT EMPTY, the same distinction the landing page makes:
    // a failed discovery keeps the old behaviour rather than blocking.
    expect(finetune).toMatch(/!!trainingOverride \|\| !!workersError \|\| \(!workersLoading && trainingWorkers\.length > 0\)/);
  });

  it('persists the SITE a chip names, never that replica’s pod id', () => {
    // `setTrainingServiceOverride(worker.serviceId)` wrote a Kubernetes pod
    // name to localStorage with no expiry, so one ordinary click pinned one
    // pod for good: after a restart the chips claimed a custom service and the
    // start call threw on a dead id.
    expect(picker).toMatch(/setTrainingSitePreference\(worker\.site\.id\)/);
    expect(picker).not.toMatch(/setTrainingServiceOverride\(worker\.serviceId\)/);
    const pin = codeOnly(read('../../utils/trainingServicePin.ts'));
    // The replica map is derived, so it cannot be the thing that goes stale.
    // A LIST per site: the allow-list is per site and a pin is per replica, so
    // one id per site made a site's second replica indistinguishable from a
    // replica outside the allow-list.
    expect(pin).toMatch(/let WORKER_BY_SITE: Record<string, string\[\]> = \{\};/);
    expect(pin).not.toMatch(/localStorage\.setItem\(\s*WORKER_BY_SITE/);
    // The one replica id this module may remember is SESSION-scoped, so it
    // cannot outlive the tab, let alone the pod. Everything persisted to
    // localStorage here is a site id or a user's own typed override. The
    // behavioural half of this claim is in trainingAllowList.test.ts, which
    // asserts no pod id reaches localStorage at all.
    expect(pin).toMatch(/sessionStorage\.setItem\(AUTO_REPLICA_KEY/);
    expect(pin).not.toMatch(/localStorage\.setItem\(AUTO_REPLICA_KEY/);
    // And a site change drops the replica pin, or the run trains where the
    // user just said not to.
    expect(pin).toMatch(/export function setTrainingSitePreference[\s\S]{0,700}clearTrainingServicePin\(\);/);
  });

  it('keeps the derived replica map out of the change notification', () => {
    // Waking every mounted picker on each discovery poll would re-render the
    // UI on a timer. The notification belongs to the two things a person does.
    const pin = codeOnly(read('../../utils/trainingServicePin.ts'));
    const publish = pin.slice(pin.indexOf('export function publishTrainingWorkers'));
    const body = publish.slice(0, publish.indexOf('\n}'));
    expect(body).not.toMatch(/listeners\.forEach/);
  });
});

describe('/training is not a dead end', () => {
  const trainingPage = read('TrainingPage.tsx');
  const landing = codeOnly(read('TrainingLanding.tsx'));

  it('routes the empty path to a page with content of its own', () => {
    expect(trainingPage).toMatch(/path=""\s+element=\{<TrainingLanding \/>\}/);
    expect(trainingPage).toContain("import TrainingLanding from './TrainingLanding'");
  });

  /**
   * WHAT THIS ARM USED TO BE, AND WHY IT IS A NEGATIVE ONE NOW.
   *
   * It read `expect(landing).toMatch(/listMyDatasets\(server\)/)`, and that
   * call is the measured defect: the broker's export is CALLED `listMyDatasets`
   * and answers "shared WITH you", so the page showed an owner with 13 labelled
   * datasets none of them. The arm did not merely miss the defect, it required
   * it, and no tightening of a grep could have helped: a grep over a file
   * cannot tell a right source from a wrong one.
   *
   * The oracle for what this page lists is `trainingLandingSources.test.tsx`,
   * which renders it against both sources. What is left here is a cheap
   * backstop in the other direction: the single-source read must not come back,
   * and both readers must be present. It is deliberately not the only
   * protection, and it claims nothing about behaviour.
   */
  it('does not go back to reading one source for the reader\'s datasets', () => {
    expect(landing).not.toMatch(/listMyDatasets\(server\)/);
    expect(landing).toMatch(/listMyDatasetsBasic\(artifactManager, user\)/);
    expect(landing).toMatch(/listSharedDatasets\(server\)/);
    expect(landing).toMatch(/list_training_sessions/);
    expect(landing).toMatch(/recentRunsForMyDatasets/);
  });

  it('offers one action per row, to a page that exists', () => {
    expect(landing).toMatch(/to=\{`\/training\/\$\{alias\}\/finetune`\}/);
    expect(landing).toMatch(/to=\{`\/training\/\$\{alias\}\/runs`\}/);
  });

  it('tells an unreadable section from an empty one', () => {
    // "You have no runs" and "we could not ask" are different sentences, and
    // the old page could only say the first. One error state per source, since
    // either can fail while the other answers.
    expect(landing).toMatch(/ownError/);
    expect(landing).toMatch(/sharedError/);
    expect(landing).toMatch(/runsError/);
  });
});

describe('the form shows two things, and explains the rest on request', () => {
  const finetune = codeOnly(read('Finetune.tsx'));
  const view = codeOnly(read('FinetuneView.tsx'));

  it('fronts the epoch count with named lengths', () => {
    expect(finetune).toMatch(/TRAINING_LENGTHS\.map/);
    expect(finetune).toMatch(/lengthForEpochs\(/);
  });

  it('puts every other parameter behind the Advanced fold', () => {
    // The form showed seven raw hyperparameters at once. The split is what
    // makes the visible part answerable by someone with annotations.
    expect(finetune).toMatch(/const advancedSpecs = paramSpecs\.filter\(/);
    expect(finetune).toMatch(/advancedOpen && \(/);
  });

  it('does NOT print a field’s help line permanently under it', () => {
    // The defect: a line of explanation under each of seven fields, read once
    // and re-read on every visit. `spec.help` may now only reach an
    // InfoButton's children, never a bare span.
    expect(finetune).not.toMatch(/text-\[0\.65rem\] text-gray-400">\{spec\.help\}/);
    expect(finetune).toMatch(/<InfoButton[^>]*>\{spec\.help\}<\/InfoButton>/);
  });

  it('uses a disclosure that keyboard and touch can reach', () => {
    const info = codeOnly(read('InfoButton.tsx'));
    // A hover-only tooltip is unreachable without a mouse, and it never
    // leaves the DOM, so "closed" is not a state a reader or a test can see.
    expect(info).toMatch(/onClick=\{\(\) => setOpen\(/);
    expect(info).toMatch(/aria-expanded=\{open\}/);
    expect(info).toMatch(/e\.key === 'Escape'/);
    expect(info).toMatch(/\{open && \(/);
    expect(info).not.toMatch(/group-hover/);
  });

  it('keeps at most one visible sentence beside each section heading', () => {
    // Not a count of words, which would be unmaintainable: a count of the
    // sections that gained a disclosure, so removing one is visible here.
    expect((view.match(/<InfoButton/g) || []).length).toBeGreaterThanOrEqual(3);
    expect((finetune.match(/<InfoButton/g) || []).length).toBeGreaterThanOrEqual(2);
  });
});

describe('the split has ONE source of truth', () => {
  const vocabulary = read('trainingVocabulary.ts');
  const view = codeOnly(read('FinetuneView.tsx'));
  const overview = codeOnly(read('../colab/DatasetOverview.tsx'));
  const finetune = codeOnly(read('Finetune.tsx'));

  it('names the three states once, where both readers can see them', () => {
    expect(vocabulary).toMatch(/export const SPLIT_LABELS: Record<SplitValue, string> = \{/);
    expect(vocabulary).toMatch(/test: 'Validation',/);
  });

  it('makes the image list and the chips read the SAME labels', () => {
    // The list was headed TEST while the chips beside it said validation, for
    // one set of images. Both now read the constant.
    expect(view).toMatch(/SPLIT_LABELS\.test/);
    expect(overview).toMatch(/SPLIT_LABELS\.test/);
    expect(overview).toMatch(/\{SPLIT_LABELS\[value\]\}/);
    // And nothing capitalises the wire value into a user-visible word any
    // more, which is how "Test" got on screen in the first place.
    expect(overview).not.toMatch(/capitalize[^"]*"\s*>\s*\{value\}/);
  });

  it('drops "validation fraction" from the form, and sends no value for it', () => {
    // Measured in the trainer: `val_fraction` is read only inside `if not
    // val:`, so on a split that HAS validation images it did nothing. Filtered
    // out of the specs, which is also what keeps it out of the call, because
    // the call is built from the specs.
    expect(finetune).toMatch(/spec\.name !== 'val_fraction'/);
  });

  it('says what happens with no validation images, once', () => {
    expect(vocabulary).toMatch(/export const VALIDATION_FALLBACK_INFO =/);
    expect(view).toMatch(/\{VALIDATION_FALLBACK_INFO\}/);
  });

  it('explains the per-row warning triangle to someone who is not hovering', () => {
    expect(overview).toMatch(/<HintTooltip hint=\{SMALL_IMAGE_WARNING_TEXT\}/);
  });
});

describe('starting a run says what is happening', () => {
  const finetune = codeOnly(read('Finetune.tsx'));
  const runsPage = codeOnly(read('../../pages/TrainingRunsPage.tsx'));

  it('names the site before the first round-trip', () => {
    expect(finetune).toMatch(/Starting on \$\{targetWorker\.site\.name\}/);
    expect(finetune).toMatch(/setStartPhase\(/);
  });

  it('reports back what the trainer said, not a guess', () => {
    expect(finetune).toMatch(/status\?\.status === 'TRAINING'/);
    expect(finetune).toMatch(/status\?\.status === 'PREPARING'/);
  });

  it('announces the move instead of arriving silently', () => {
    expect(finetune).toMatch(/state: \{ startedSessionId:/);
    expect(runsPage).toMatch(/startedSessionId && \(/);
    expect(runsPage).toMatch(/Run started/);
  });

  it('announces it ONCE, so a reload does not repeat it', () => {
    // Router state, not the query string. A `?started=` would survive a
    // reload and keep congratulating the reader.
    expect(runsPage).toMatch(/useLocation\(\)\.state/);
    expect(finetune).not.toMatch(/startedSessionId=/);
  });

  it('clears the running commentary when the start fails', () => {
    // Otherwise the error card sits under "Starting on de.NBI...", which
    // reads as both at once.
    expect(finetune).toMatch(/setStartError\(\(err as Error\)\.message[\s\S]{0,80}setStartPhase\(null\)/);
  });
});

describe('the pages promise only what a run reports', () => {
  const runsPage = codeOnly(read('../../pages/TrainingRunsPage.tsx'));
  const finetune = codeOnly(read('Finetune.tsx'));
  const view = codeOnly(read('TrainingRunsView.tsx'));

  it('does not promise a loss curve in the page subtitle', () => {
    // The default micro-SAM family reports none, so the subtitle promised
    // something the run below it then denied.
    expect(runsPage).not.toMatch(/with its progress and loss/);
    expect(finetune).not.toMatch(/with their progress and loss/);
  });

  it('names the trainer when there is no curve', () => {
    expect(view).toMatch(/does not report loss values/);
  });

  it('shows the configuration in words, not in wire keys', () => {
    expect(view).toMatch(/runConfigLabel\(key\)/);
    expect(view).toMatch(/formatRunConfigValue\(value\)/);
    // The defect was `key.replace(/_/g, ' ')` standing in for a translation.
    expect(view).not.toMatch(/\{key\.replace\(\/_\/g, ' '\)\}/);
  });

  it('explains a clamped training patch', () => {
    expect(view).toMatch(/patchClampNote\(config\)/);
  });
});

describe('a label with nothing annotated cannot be trained on', () => {
  const dialog = codeOnly(read('../colab/LabelSelectDialog.tsx'));
  const overview = codeOnly(read('../colab/DatasetOverview.tsx'));
  const finetune = codeOnly(read('Finetune.tsx'));

  it('refuses it in the chooser, with the reason on screen', () => {
    expect(dialog).toMatch(/requireAnnotations && count === 0/);
    expect(dialog).toMatch(/disabled=\{empty\}/);
    expect(dialog).toMatch(/Nothing is annotated for this label yet/);
  });

  it('is OPT-IN, so the annotation callers still offer an empty label', () => {
    // Two of the three callers open the dialog in order to START annotating,
    // where an empty label is the normal choice. Turning this on everywhere
    // would make a new label unusable.
    expect(dialog).toMatch(/requireAnnotations = false/);
    expect((overview.match(/requireAnnotations/g) || []).length).toBe(1);
  });

  it('refuses it in the training page’s own chooser too', () => {
    // There are two ways to pick a label for a run, and fixing one of them is
    // a half-fix that looks complete from whichever side was tested.
    expect(finetune).toMatch(/const empty = count === 0;/);
    expect(finetune).toMatch(/disabled=\{empty\}/);
    expect(finetune).toMatch(/nothing annotated yet/);
  });

  it('does not refuse a label whose count could not be READ', () => {
    // `undefined` is "we could not count it", which is not "it is empty".
    // `count === 0` rather than `!count` is the whole of that distinction.
    expect(dialog).not.toMatch(/requireAnnotations && !count/);
    expect(finetune).not.toMatch(/const empty = !count;/);
  });
});
