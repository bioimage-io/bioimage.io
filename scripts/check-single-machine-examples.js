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
// `--mode single-machine` and `--mode=single-machine` are the same instruction
// to argparse, so they have to be the same instruction to this checker. Matched
// as a pattern rather than a literal substring for that reason: the `=` form
// used to be invisible here, which made an example written that way exempt.
const MODE = /--mode[=\s]+single-machine\b/;
const FLAG = '--head-num-cpus';

// The examples this guard exists for. Deleting them would make every assertion
// below vacuously true, so their presence is asserted as well as their content.
//
// ⚠ EACH ENTRY IS ANCHORED TO ITS OWN FILE, and that is the whole point.
// These used to be bare substrings tested against the whole corpus with
// `corpus.includes(s)` -- and they are PREFIXES of the real commands, so an
// entry could be satisfied by a different file from the one it was guarding.
// Measured on the landed version: delete the first example from
// `cli_reference.md` and the guard exits 0 saying "all 3 guarded examples are
// present", because `worker_onboarding.md` contains a longer command starting
// with the same text. It did not merely stay quiet; it affirmatively stated the
// thing that had just stopped being true, which is the exact failure this file
// exists to prevent, in the file itself.
const MUST_STILL_EXIST = [
  {
    file: 'references/cli_reference.md',
    text: 'bioengine worker start -- --mode single-machine',
  },
  {
    file: 'references/cli_reference.md',
    text: 'bioengine worker start -d --no-gpus -- --mode single-machine',
  },
  {
    file: 'references/cli_reference.md',
    text: 'bioengine worker start --dry-run -- --mode single-machine',
  },
];

// How many single-machine commands the skill is expected to contain.
//
// A per-file anchor catches an example being DELETED; it cannot catch one
// becoming invisible to the checker, which is how both of the other gaps
// behaved -- the broken command was simply never examined and the count stayed
// where it was. So the count is asserted too.
//
// ⚠ UPDATE THIS DELIBERATELY when an example is added or removed, and say in
// the commit message which example and why. A count that is edited to make a
// red run go green is worse than no count: it converts a real finding into a
// one-line diff. It is NOT a replacement for the anchors above -- a count alone
// would not have caught the original defect, where the example was present and
// wrong rather than missing.
const EXPECTED_COMMANDS = 9;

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

// The invocation itself, wherever on the line it begins.
const INVOCATION = /(?:bioengine\s+worker\s+|python3?\s+-m\s+bioengine\.worker\b)/;

// What may legitimately come BEFORE the invocation on the same line.
//
// ⚠ BOUNDING THIS BY A CHARACTER SET DOES NOT WORK, and the first attempt at
// this widening did exactly that: it accepted any run of tokens drawn from
// letters, digits and path punctuation. Every plain English word is such a
// token, so an ordinary sentence with no inline code became a command start:
//
//     Then bioengine worker start -- --mode single-machine fails without a …
//     Note that python -m bioengine.worker --mode single-machine refuses 0 …
//     1. Run bioengine worker start -- --mode single-machine
//
// All three were judged, found to carry no `--head-num-cpus`, and reported as
// failures -- failures no edit can clear without rewording true prose. That is
// the precise outcome the `^` anchor existed to prevent, and the reason it
// matters is that a check which cannot be satisfied gets switched off rather
// than obeyed. A near miss was already sitting in the skill: the `Usage:` line
// of the worker's own `--help` output escaped only because a `{` happens to
// stand between `--mode` and `single-machine`.
//
// So the bound is on MEANING rather than on shape: the only thing that may
// precede the worker invocation is something that actually LAUNCHES a process.
// A token must still look like a shell word, AND the first token that is not a
// `VAR=value` assignment must be a launcher this list names. English words are
// not launchers, which is what makes the rule hold for prose nobody has
// thought of yet -- a charset can only exclude the punctuation you remembered.
const SHELL_WORD = /^[-<>{}~+A-Za-z0-9_][-<>{}~+A-Za-z0-9_.:/@=]*$/;
const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
const LAUNCHER = new Set([
  'docker', 'podman', 'nerdctl',                  // containers
  'apptainer', 'singularity',                     // HPC containers
  'srun', 'sbatch', 'salloc',                     // batch submission
  'sudo', 'env', 'nohup', 'exec', 'time', 'timeout', 'stdbuf', 'xargs',
  'uv', 'uvx', 'pixi', 'poetry', 'pdm', 'hatch',  // python runners
  'conda', 'mamba', 'micromamba',
]);

/**
 * Could `prefix` be the part of a shell line that precedes the worker?
 *
 * Empty qualifies: the command is the whole line. Otherwise every token has to
 * be shell-shaped and the first real one has to launch something.
 */
function isShellPrefix(prefix) {
  const words = prefix.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  if (!words.every((w) => SHELL_WORD.test(w))) return false;

  let i = 0;
  while (i < words.length && ASSIGNMENT.test(words[i])) i += 1;
  // `HYPHA_TOKEN=… bioengine worker start …` -- assignments and nothing else.
  if (i === words.length) return true;
  return LAUNCHER.has(words[i]);
}

/**
 * Does this line START a worker command?
 *
 * Markdown decoration is stripped first: a blockquote marker, a shell prompt,
 * and inline-code backticks all appear in front of these examples in the skill.
 *
 * ⚠ THE INVOCATION NEED NOT BE THE FIRST THING ON THE LINE, and widening that
 * is why the prefix rule above exists. The landed version anchored at `^`, so a
 * one-liner reading
 *
 *     docker run --rm ghcr.io/aicell-lab/bioengine-worker:<ver> \
 *         python -m bioengine.worker --mode single-machine
 *
 * written on ONE line was not a command at all and exited 0 with no flag.
 * That shape is not hypothetical: the skill already uses it for `--help` in
 * both reference pages, so a single-machine copy of it is a plausible next
 * edit. The multi-line form was already caught, because continuation-following
 * works through `docker run … \`; only the one-liner escaped.
 *
 * Widening the match is also the change most likely to reintroduce the failure
 * the `^` anchor was there to prevent: a line-scoped version of this checker
 * reported two failures that NO edit could clear, on prose and on a flag-table
 * row, and a check that cannot be satisfied gets switched off rather than
 * obeyed. So the widening is bounded rather than "anywhere on the line":
 *
 *   - a markdown table row is never a command, whatever it contains;
 *   - everything before the invocation must be a launcher and its arguments,
 *     per `isShellPrefix` -- NOT merely "shell-shaped characters", which is
 *     the weaker rule that let unbackticked prose through. See the note there.
 *
 * Both directions are asserted in `--self-test`.
 */
function isCommandStart(line) {
  // A table row can hold any amount of flag text and is never a command.
  if (/^\s*\|/.test(line)) return false;

  const bare = line.replace(/^\s*>?\s*/, '').replace(/^[`$]+\s*/, '');
  const found = INVOCATION.exec(bare);
  if (!found) return false;

  return isShellPrefix(bare.slice(0, found.index));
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
      if (!MODE.test(window.join('\n'))) continue;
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

  // Per FILE, not against the joined corpus. See MUST_STILL_EXIST.
  const vanished = MUST_STILL_EXIST.filter((entry) => {
    const full = path.join(dir, entry.file);
    let text;
    try {
      text = fs.readFileSync(full, 'utf8');
    } catch (err) {
      // The file the entry names is gone, so the example in it is gone too.
      // Reported as vanished rather than crashing: a deleted page is exactly
      // the case this assertion is for.
      return true;
    }
    return !text.includes(entry.text);
  });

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

  // The two shapes that used to exit 0. `judge` answers the question the
  // checker actually asks of a line: is this a single-machine command, and if
  // so does it carry a usable flag? A shape the checker cannot SEE returns
  // 'not-a-command', which is how both of these passed -- not by being judged
  // and found acceptable, but by never being judged.
  const judge = (lines, at) => {
    if (!isCommandStart(lines[at])) return 'not-a-command';
    const window = commandWindow(lines, at);
    if (!MODE.test(window.join('\n'))) return 'not-single-machine';
    return carriesUsableFlag(window).ok ? 'ok' : 'missing-flag';
  };

  const dockerOneLiner = [
    'docker run --rm ghcr.io/aicell-lab/bioengine-worker:<ver> python -m bioengine.worker --mode single-machine',
  ];
  const dockerOneLinerFixed = [
    'docker run --rm ghcr.io/aicell-lab/bioengine-worker:<ver> python -m bioengine.worker --mode single-machine --head-num-cpus 4',
  ];
  const equalsForm = ['bioengine worker start -- --mode=single-machine'];
  const equalsFormFixed = [
    'bioengine worker start -- --mode=single-machine --head-num-cpus 4',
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

    // ── The two shapes that used to escape this checker entirely. Each pair
    // asserts the gap is closed (the broken form is now CAUGHT) and that
    // closing it did not make the correct form unacceptable. Without the
    // second half of each pair, a checker that refused the shape outright
    // would also pass.
    [
      'a docker one-liner with no flag is caught',
      judge(dockerOneLiner, 0),
      'missing-flag',
    ],
    [
      'a docker one-liner with the flag is accepted',
      judge(dockerOneLinerFixed, 0),
      'ok',
    ],
    ['the --mode= form with no flag is caught', judge(equalsForm, 0), 'missing-flag'],
    ['the --mode= form with the flag is accepted', judge(equalsFormFixed, 0), 'ok'],

    // ── Widening the command match is the change most likely to start
    // treating prose as a command, so the exclusions are asserted against
    // HARDER text than before: lines that genuinely contain the invocation
    // and must still not be judged.
    [
      'prose naming the command in backticks is not a command',
      isCommandStart('Use `bioengine worker start -- --mode single-machine` to try it locally.'),
      false,
    ],
    [
      'a bolded prose mention is not a command',
      isCommandStart('**`bioengine worker start`** wraps the published image for `--mode single-machine`.'),
      false,
    ],
    [
      'a table row naming the command is not a command',
      isCommandStart('| `bioengine worker start` | wrapper | Needs `--mode single-machine` and a CPU count. |'),
      false,
    ],
    [
      'an indented table row is not a command either',
      isCommandStart('   | `python -m bioengine.worker` | `--mode single-machine` | no flag here |'),
      false,
    ],

    // ── Prose with NO inline code at all. These are the cases the first
    // version of this widening got wrong, and they are the ordinary ones: the
    // four negatives above all carry a backtick, a `**` or a leading `|`, so
    // they only ever exercised what the prefix charset EXCLUDED and never what
    // it let in. Each of these was judged, found flagless and reported as a
    // failure that no edit could clear. Revert `isShellPrefix` to a charset
    // and all four go RED.
    [
      'an unbackticked sentence is not a command',
      isCommandStart('Then bioengine worker start -- --mode single-machine fails without a CPU count.'),
      false,
    ],
    [
      'an unbackticked sentence about the module form is not a command',
      isCommandStart('Note that python -m bioengine.worker --mode single-machine refuses 0 head CPUs.'),
      false,
    ],
    [
      'a numbered prose step is not a command',
      isCommandStart('1. Run bioengine worker start -- --mode single-machine'),
      false,
    ],
    [
      // Really in the skill, at references/cli_reference.md. It escaped the
      // charset version only because `{` stands between `--mode` and
      // `single-machine`, i.e. by luck, in a line a later edit could easily
      // simplify to the bare mode name.
      "the worker's own Usage: line is not a command",
      isCommandStart('Usage: python -m bioengine.worker --mode {single-machine,slurm,external-cluster} [OPTIONS]'),
      false,
    ],

    // ...and the launcher prefixes that must STILL be recognised, or the rule
    // above would be satisfied by refusing every prefix there is.
    [
      'an environment assignment before the command is still a command',
      isCommandStart('HYPHA_TOKEN=abc bioengine worker start -- --mode single-machine --head-num-cpus 4'),
      true,
    ],
    [
      'an apptainer prefix is still a command',
      isCommandStart('apptainer exec --nv worker.sif python -m bioengine.worker --mode single-machine --head-num-cpus 4'),
      true,
    ],
    [
      'sudo before a container launcher is still a command',
      isCommandStart('sudo docker run --rm image python -m bioengine.worker --mode single-machine --head-num-cpus 4'),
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
  console.error('These guarded examples are gone from the file that held them:');
  for (const v of vanished) console.error(`  ${v.file}:  ${v.text}`);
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

// Last, because it is the weakest of the three and its message is the easiest
// to act on wrongly. A drift either way is a finding: fewer means an example
// was removed or has become invisible to the checker, more means one was added
// without anyone deciding this count should change.
if (examined !== EXPECTED_COMMANDS) {
  console.error(
    `Expected ${EXPECTED_COMMANDS} '--mode single-machine' command(s), examined ${examined}.`
  );
  console.error(
    examined < EXPECTED_COMMANDS
      ? '\nFEWER than expected. Either an example was deleted, or one is no longer\n' +
          'recognised as a command and is therefore no longer being checked at all --\n' +
          'which is the failure mode this count exists to catch. Find out which before\n' +
          'editing EXPECTED_COMMANDS.'
      : '\nMORE than expected. If you added an example, check it carries ' +
          `${FLAG}\nabove 0, then raise EXPECTED_COMMANDS in the same commit and say why.`
  );
  process.exit(1);
}

console.log(
  `OK: ${examined} '--mode single-machine' command(s) across ${files} skill file(s) ` +
    `all carry ${FLAG} above 0, the count matches the expected ${EXPECTED_COMMANDS}, ` +
    `and all ${MUST_STILL_EXIST.length} guarded examples are present in the files that hold them.`
);
