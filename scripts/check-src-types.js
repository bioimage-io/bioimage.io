#!/usr/bin/env node
/**
 * Type-check `src/` and fail on any error that is not already recorded.
 *
 * WHY THIS EXISTS AT ALL. Until this script, a type error anywhere in `src/` passed every
 * check in this repository. `tsconfig.json` sets `"jsx": "react-jsx"`, which needs TypeScript
 * 4.1 or newer, while `devDependencies` pins `^3.9.10`; 3.9 stops at the tsconfig with TS6046
 * and never builds a program for `src/`, so it reports nothing there. The production build
 * uses ForkTsCheckerWebpackPlugin bound to that same 3.9, and the plugin limits what it
 * reports to `**​/src/**`, which filters out the one error it does have. The result was a green
 * build over a file with `export const x: number = "a string"` in it. A check that cannot run
 * is not a check that passed.
 *
 * WHAT IT DOES. It runs TypeScript 5.6 against the project's own tsconfig, the same way
 * `npm run typecheck:tests` already runs it against `tsconfig.tests.json`, so the pinned
 * compiler and therefore `react-scripts build` are left exactly as they were. No dependency
 * changes, no new pin to keep in step with the plugin.
 *
 * THE BASELINE, which is the whole design decision. Switching this on finds 136 pre-existing
 * errors in `src/`, 65 of them in one file. Blocking every one of them at once would stop all
 * work in the repository on a backlog nobody in this change set created. So the recorded set
 * in `src-type-baseline.json` is tolerated and anything NEW is a failure. The baseline is a
 * debt register, not a permission: it is printed with its count on every run, the script says
 * when an entry has been fixed, and `--update` rewrites it so a shrinking count is a one-line
 * commit. Raising the pinned TypeScript, and whether the remaining 136 are worked down or
 * accepted, stays a separate decision with a wider blast radius.
 *
 * KEYED WITHOUT LINE NUMBERS. An entry is file + error code + message. Inserting a line above
 * an existing error would otherwise read as a new error and a fixed one at the same time, so
 * the register would churn on edits that changed nothing.
 */

const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const BASELINE = path.join(__dirname, 'src-type-baseline.json');
const UPDATE = process.argv.includes('--update');

// Same invocation shape as the `typecheck:tests` script, so there is one way of reaching a
// modern compiler in this repository rather than two.
const TSC = ['-y', '-p', 'typescript@5.6', 'tsc', '--noEmit', '-p', 'tsconfig.json'];

const run = () => {
  const r = spawnSync('npx', TSC, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.error) {
    return { failed: `npx could not be started: ${r.error.message}` };
  }
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  return { out, status: r.status };
};

const ERROR_LINE = /^(\S+?)\((\d+),(\d+)\): error (TS\d+): (.*)$/;

/**
 * Take the machine out of the message.
 *
 * tsc quotes the FULL path of a module in several of its messages, so a baseline written from
 * raw output carries the absolute path of whoever generated it, plus the pnpm directory name
 * with the dependency's exact version in it. This repository is public and must not record
 * either: 25 of the recorded entries named a developer's home directory before this ran, which
 * the repository's own identifier gate then reported. Collapsing the path also keeps the
 * register stable across a dependency bump that changes nothing else.
 */
const normaliseMessage = (message) => message
  .split(ROOT).join('<project>')
  .replace(/(?:[^"'\s]*\/)?node_modules\/\.pnpm\/[^/]+\/node_modules\//g, 'node_modules/')
  .replace(/<project>\//g, '');

const parse = (out) => {
  const found = [];
  for (const line of out.split('\n')) {
    const m = line.match(ERROR_LINE);
    if (!m) continue;
    const [, file, lineNo, col, code, message] = m;
    found.push({
      file: normaliseMessage(file),
      line: Number(lineNo),
      col: Number(col),
      code,
      message: normaliseMessage(message.trim()),
    });
  }
  return found;
};

const keyOf = (e) => `${e.file}|${e.code}|${e.message}`;

/** Which of `srcErrors` the baseline does not cover, and which baseline entries no longer occur. */
const compare = (srcErrors, entries) => {
  const allowed = { ...entries };
  const unexpected = [];
  for (const e of srcErrors) {
    const k = keyOf(e);
    if (allowed[k] > 0) { allowed[k] -= 1; continue; }
    unexpected.push(e);
  }
  return { unexpected, fixed: Object.entries(allowed).filter(([, n]) => n > 0) };
};

/**
 * Exercise the parsing and the comparison on fixed input, with no compiler involved.
 *
 * Here because every part of this script that can be wrong silently is in those two functions:
 * a parse that stops matching tsc's format would report zero errors and pass, which is the
 * exact failure mode the script exists to end.
 */
const selfTest = () => {
  const checks = [];
  const chk = (name, ok, detail) => { checks.push({ name, ok }); if (!ok) console.error(`  FAIL ${name}${detail ? `: ${detail}` : ''}`); };

  const sample = [
    "src/a.ts(27,14): error TS2322: Type 'string' is not assignable to type 'number'.",
    'node_modules/x/index.d.ts(3,1): error TS1005: a dependency error, outside src/',
    'src/b.tsx(9,3): error TS2304: Cannot find name NotDefined.',
    'Found 3 errors in 3 files.',
    '',
  ].join('\n');
  const parsed = parse(sample);
  chk('parses every error line and nothing else', parsed.length === 3, `got ${parsed.length}`);
  chk('keeps the file, line, column, code and message',
    parsed[0].file === 'src/a.ts' && parsed[0].line === 27 && parsed[0].col === 14
      && parsed[0].code === 'TS2322' && /not assignable/.test(parsed[0].message),
    JSON.stringify(parsed[0]));

  const src = parsed.filter(e => e.file.startsWith('src/'));
  chk('drops errors outside src/', src.length === 2, `got ${src.length}`);

  const full = { [keyOf(src[0])]: 1, [keyOf(src[1])]: 1 };
  chk('a fully recorded set is clean', compare(src, full).unexpected.length === 0);

  const partial = { [keyOf(src[0])]: 1 };
  const onePending = compare(src, partial);
  chk('an error the baseline does not cover is reported',
    onePending.unexpected.length === 1 && onePending.unexpected[0].file === 'src/b.tsx',
    JSON.stringify(onePending.unexpected));

  // The count matters, not just the key: a second occurrence of a recorded error is new.
  const twice = [...src, src[0]];
  chk('a SECOND occurrence of a recorded error is new', compare(twice, full).unexpected.length === 1);

  const stale = { ...full, 'src/gone.ts|TS2345|an error somebody fixed': 2 };
  const fixedRun = compare(src, stale);
  chk('a baseline entry that no longer occurs is reported as fixed',
    fixedRun.fixed.length === 1 && fixedRun.fixed[0][1] === 2, JSON.stringify(fixedRun.fixed));
  chk('and reporting a fixed entry is not itself a failure', fixedRun.unexpected.length === 0);

  // Line numbers are deliberately NOT part of the key.
  const moved = [{ ...src[0], line: src[0].line + 40 }];
  chk('moving an error down the file does not make it new',
    compare(moved, { [keyOf(src[0])]: 1 }).unexpected.length === 0);

  chk('a line tsc never emits is not parsed as an error',
    parse('src/a.ts: some other tool said something').length === 0);

  // The repository is public: a recorded message may not name anybody's checkout.
  const withPath = parse(
    `src/c.ts(1,1): error TS2724: '"${ROOT}/node_modules/.pnpm/@turf+turf@7.3.4/node_modules/`
    + "@turf/turf/dist/esm/index\"' has no exported member named 'Feature'.");
  chk('an absolute path in a message is collapsed', withPath.length === 1
    && !withPath[0].message.includes(ROOT)
    && withPath[0].message.includes('node_modules/@turf/turf/dist/esm/index'),
    withPath[0] && withPath[0].message);
  chk('and the pnpm version directory goes with it',
    withPath[0] && !/\.pnpm|7\.3\.4/.test(withPath[0].message), withPath[0] && withPath[0].message);

  // The empty-program case is a branch in main(), so this asserts the condition main() tests,
  // which is the part that can be got wrong. The branch itself is exercised by running the
  // script against a tsconfig that matches nothing.
  const emptyRunLooksWrong = (found, recorded) => recorded > 0 && found === 0;
  chk('no errors found against a non-empty baseline is treated as a failure',
    emptyRunLooksWrong(0, 136) === true);
  chk('and a genuinely empty baseline is not', emptyRunLooksWrong(0, 0) === false);

  const failed = checks.filter(c => !c.ok).length;
  console.log(`\nself-test: ${checks.length - failed} passed, ${failed} failed, ${checks.length} ran`);
  process.exit(failed ? 1 : 0);
};

const main = () => {
  if (process.argv.includes('--self-test')) return selfTest();
  const { out, status, failed } = run();
  if (failed) {
    console.error(`FAIL: the type check could not run. ${failed}`);
    console.error('      This is a failure, not a pass: nothing was checked.');
    process.exit(2);
  }

  const errors = parse(out);
  // A compiler that exits non-zero while printing nothing we can read is the case this guard
  // exists for: a tsconfig it cannot parse, a download that did not happen, a crash. Reporting
  // "0 new errors" there would be the exact failure this script was written to end.
  if (status !== 0 && errors.length === 0) {
    console.error(`FAIL: tsc exited ${status} without a single parsable error line.`);
    console.error('      Nothing was checked. Its output follows:');
    console.error(out.split('\n').slice(0, 40).map(l => `      ${l}`).join('\n'));
    process.exit(2);
  }

  const srcErrors = errors.filter(e => e.file.startsWith('src/'));

  if (UPDATE) {
    const counts = {};
    for (const e of srcErrors) counts[keyOf(e)] = (counts[keyOf(e)] || 0) + 1;
    const payload = {
      comment:
        'Pre-existing type errors in src/, tolerated by scripts/check-src-types.js so that a NEW '
        + 'error fails. Keyed as file|code|message, with a count. Shrink it; do not grow it. '
        + 'Refresh with: npm run typecheck:src -- --update',
      totalErrors: srcErrors.length,
      entries: Object.keys(counts).sort().reduce((acc, k) => { acc[k] = counts[k]; return acc; }, {}),
    };
    fs.writeFileSync(BASELINE, `${JSON.stringify(payload, null, 2)}\n`);
    console.log(`Baseline rewritten: ${srcErrors.length} error(s) across ${Object.keys(counts).length} distinct entries.`);
    return;
  }

  if (!fs.existsSync(BASELINE)) {
    console.error(`FAIL: no baseline at ${path.relative(ROOT, BASELINE)}.`);
    console.error('      Create it with: npm run typecheck:src -- --update');
    process.exit(2);
  }
  const baseline = JSON.parse(fs.readFileSync(BASELINE, 'utf8'));

  // EVERY recorded error disappearing at once is not a celebration, it is the signature of a
  // compiler that checked nothing: an `include` that stopped matching `src/`, a tsconfig edit,
  // a path change. tsc exits 0 and prints nothing in that case, which would read as a clean
  // tree. Whoever genuinely fixes all of them refreshes the baseline deliberately.
  if (baseline.totalErrors > 0 && srcErrors.length === 0) {
    console.error('FAIL: tsc reported no error in src/ at all, while the baseline records '
      + `${baseline.totalErrors}.`);
    console.error('      Treated as a check that examined nothing, not as a clean tree. If the');
    console.error('      errors really are gone, say so on purpose: npm run typecheck:src -- --update');
    process.exit(2);
  }

  const { unexpected, fixed } = compare(srcErrors, baseline.entries);

  console.log(`src/ type errors: ${srcErrors.length} found, ${baseline.totalErrors} recorded in the baseline.`);

  if (fixed.length) {
    console.log(`\n${fixed.length} baseline entr(ies) no longer occur. Shrink the register:`);
    for (const [k, n] of fixed.slice(0, 20)) console.log(`    -${n}  ${k.split('|')[0]}  ${k.split('|')[2].slice(0, 90)}`);
    console.log('    npm run typecheck:src -- --update');
  }

  if (unexpected.length) {
    console.error(`\nFAIL: ${unexpected.length} type error(s) in src/ that the baseline does not cover:\n`);
    for (const e of unexpected) {
      console.error(`    ${e.file}(${e.line},${e.col}): ${e.code}: ${e.message}`);
    }
    console.error('\n  Fix them, or, if they were already there and the baseline is stale,');
    console.error('  refresh it with: npm run typecheck:src -- --update');
    process.exit(1);
  }

  console.log('\nPASS: no type error in src/ beyond the recorded baseline.');
};

main();
