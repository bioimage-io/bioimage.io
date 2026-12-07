#!/usr/bin/env node
/**
 * Fail when a `--mode single-machine` example in the published BioEngine skill
 * does not also pass `--head-num-cpus` with a value above 0.
 *
 * The worker's head CPU count defaults to 0, and `--mode single-machine`
 * refuses 0: with no worker nodes, a head that reports no CPUs can run nothing.
 * So a single-machine example without the flag is a command that authenticates
 * and then exits, and the reader has no way to tell that from a typo of their
 * own.
 *
 * These examples are copied from the CLI's own `--help` text, which is where
 * the broken ones came from in the first place, so the next copy would
 * reintroduce them silently. This is what stops that.
 *
 *   node scripts/check-single-machine-examples.js
 *   node scripts/check-single-machine-examples.js --self-test
 *
 * Exit 0 = every example carries the flag, and the examples it is meant to be
 * guarding are still there. Exit 1 = at least one does not, or they have been
 * deleted rather than fixed. Exit 2 = the check could not run, which is
 * deliberately NOT a pass.
 *
 * ## Why this anchors on the COMMAND and not on `--mode single-machine`
 *
 * Two things both break the obvious grep, in opposite directions.
 *
 * Most of these commands are shell line-continuations: `--mode single-machine \`
 * on one line and `--head-num-cpus 4 \` two lines down. A line-scoped grep
 * calls every one of those a miss. That is not a hypothetical — a line-scoped
 * version of this check reported four, all of them correct code, and "fixing"
 * one would have written a duplicate flag into a working command.
 *
 * And the page also *talks about* the mode in prose and in a flag table. Those
 * lines are not commands and can never carry a flag, so matching them produces
 * failures no edit can clear. A line-scoped version reported two of those too.
 *
 * So the unit is a command: find where one starts, follow its continuations,
 * and judge the whole thing. Prose is never a command start, and a continued
 * command is one unit.
 */
const fs = require('fs');
const path = require('path');

const SKILL_DIR = path.join(__dirname, '..', 'public', 'skills', 'bioengine');
const MODE = '--mode single-machine';
const FLAG = '--head-num-cpus';

// The examples this guard exists for. Deleting them would make every assertion
// below vacuously true, so their presence is asserted as well as their content.
// Each entry is a substring that must appear somewhere under SKILL_DIR.
const MUST_STILL_EXIST = [
  'bioengine worker start -- --mode single-machine',
  'bioengine worker start -d --no-gpus -- --mode single-machine',
  'bioengine worker start --dry-run -- --mode single-machine',
];

function fail(msg) {
  console.error(msg);
  process.exit(2);
}

function markdownFiles(dir) {
  let out = [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    fail(`could not read ${dir}: ${err.message}\nNO example was checked.`);
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out = out.concat(markdownFiles(full));
    else if (e.name.endsWith('.md')) out.push(full);
  }
  return out;
}

/**
 * Does this line START a worker command?
 *
 * Markdown decoration is stripped first: a blockquote marker, a shell prompt,
 * and inline-code backticks all appear in front of these examples in the skill.
 * Prose that merely mentions the mode never matches, which is the point.
 */
function isCommandStart(line) {
  const bare = line.replace(/^\s*[>|]?\s*/, '').replace(/^[`$]+\s*/, '');
  return /^(bioengine\s+worker\s+|python3?\s+-m\s+bioengine\.worker\b)/.test(bare);
}

/**
 * The lines one command spans, starting at `start`.
 *
 * A command continues while the current line ends in a backslash. Nothing else
 * continues it: a blank line, a fence, or a plain line ends it. Capped so a
 * malformed file cannot swallow a whole document.
 */
function commandWindow(lines, start) {
  const window = [lines[start]];
  let i = start;
  while (i < lines.length && /\\\s*$/.test(lines[i]) && window.length < 25) {
    i += 1;
    if (i < lines.length) window.push(lines[i]);
  }
  return window;
}

function carriesUsableFlag(window) {
  const text = window.join('\n');
  const m = text.match(new RegExp(`${FLAG}[= ]+(\\d+)`));
  if (!m) return { ok: false, why: `no ${FLAG}` };
  if (Number(m[1]) <= 0) return { ok: false, why: `${FLAG} ${m[1]}, which is refused` };
  return { ok: true };
}

function check(dir) {
  const files = markdownFiles(dir);
  if (files.length === 0) {
    fail(`no markdown found under ${dir}.\nNO example was checked.`);
  }

  const misses = [];
  let examined = 0;

  for (const file of files) {
    const lines = fs.readFileSync(file, 'utf8').split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      if (!isCommandStart(lines[i])) continue;
      const window = commandWindow(lines, i);
      if (!window.join('\n').includes(MODE)) continue;
      examined += 1;
      const verdict = carriesUsableFlag(window);
      if (!verdict.ok) {
        misses.push({
          where: `${path.relative(dir, file)}:${i + 1}`,
          why: verdict.why,
          line: lines[i].trim(),
        });
      }
    }
  }

  const corpus = files.map((f) => fs.readFileSync(f, 'utf8')).join('\n');
  const vanished = MUST_STILL_EXIST.filter((s) => !corpus.includes(s));

  return { examined, misses, vanished, files: files.length };
}

function selfTest() {
  // The check has to FAIL on text that is wrong, or a green run says nothing.
  const broken = [
    'bioengine worker start -- --mode single-machine',
    'python -m bioengine.worker \\',
    '    --mode single-machine \\',
    '    --head-num-cpus 0',
  ];
  const good = [
    'bioengine worker start -- --mode single-machine --head-num-cpus 4',
    'python -m bioengine.worker \\',
    '    --mode single-machine \\',
    '    --head-num-cpus 4',
  ];

  const cases = [
    ['a single-line example with no flag', carriesUsableFlag(commandWindow(broken, 0)).ok, false],
    ['a continued example whose flag is 0', carriesUsableFlag(commandWindow(broken, 1)).ok, false],
    ['a single-line example with the flag', carriesUsableFlag(commandWindow(good, 0)).ok, true],
    [
      'a continued example with the flag two lines down',
      carriesUsableFlag(commandWindow(good, 1)).ok,
      true,
    ],
    // Prose and a table row mention the mode and can never carry a flag. If
    // these counted as commands the check would report failures no edit could
    // clear -- which a line-scoped version of it did.
    [
      'prose that mentions the mode is not a command',
      isCommandStart('⚠ **`--mode single-machine` refuses its own default, so'),
      false,
    ],
    [
      'a flag-table row that mentions the mode is not a command',
      isCommandStart('| `--head-num-cpus N` | `0` | Required above 0 in `--mode single-machine`. |'),
      false,
    ],
    // ...but the real example shapes in the skill must still be recognised, or
    // excluding prose would quietly exclude everything.
    [
      'a plain command line is a command',
      isCommandStart('bioengine worker start -- --mode single-machine --head-num-cpus 4'),
      true,
    ],
    [
      'a quoted, inline-code command is a command',
      isCommandStart('> `bioengine worker start -- --mode single-machine --head-num-cpus 4`'),
      true,
    ],
    [
      'a python -m invocation is a command',
      isCommandStart('python -m bioengine.worker \\'),
      true,
    ],
  ];

  let bad = 0;
  for (const [name, got, expected] of cases) {
    const verdict = got === expected ? 'ok' : 'WRONG';
    if (got !== expected) bad += 1;
    console.log(`  ${verdict}  ${name}: expected ${expected}, got ${got}`);
  }
  if (bad) {
    console.error(`\nself-test FAILED on ${bad} case(s)`);
    process.exit(1);
  }
  console.log('\nself-test passed: the check fails on bad text and passes on good text.');
  process.exit(0);
}

if (process.argv.includes('--self-test')) selfTest();

const { examined, misses, vanished, files } = check(SKILL_DIR);

if (vanished.length) {
  console.error('These examples are gone from the skill:');
  for (const v of vanished) console.error(`  ${v}`);
  console.error(
    '\nThis guard is about those commands being CORRECT, not about them being absent.\n' +
      'If one was deliberately removed, remove it from MUST_STILL_EXIST too and say why.'
  );
  process.exit(1);
}

if (misses.length) {
  console.error(`${misses.length} single-machine example(s) cannot start a worker:\n`);
  for (const m of misses) console.error(`  ${m.where}  (${m.why})\n    ${m.line}`);
  console.error(
    `\n--mode single-machine refuses a head CPU count of 0, and 0 is the default.\n` +
      `Add ${FLAG} with a value above 0, as the adjacent examples do.`
  );
  process.exit(1);
}

console.log(
  `OK: ${examined} '--mode single-machine' command(s) across ${files} skill file(s) ` +
    `all carry ${FLAG} above 0, and all ${MUST_STILL_EXIST.length} guarded examples are present.`
);
