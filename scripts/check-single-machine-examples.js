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
// The first token that is not a `VAR=value` assignment must be a launcher this
// list names. English words are not launchers, which is what makes the rule
// hold for prose nobody has thought of yet -- a charset can only exclude the
// punctuation you remembered, and this rule needs no charset at all.
// THE CHARSET IS GONE, and this is the paragraph above taken at its word.
//
// There used to be a `SHELL_WORD` charset here that every prefix token had to
// match. It was a proxy for "this is code rather than prose", and it was wrong
// in the way the paragraph above predicts: `$` was not in it, so
//
//     docker run --rm -v $HOME/.bioengine:/.bioengine img \
//         python -m bioengine.worker --mode single-machine
//
// collapsed onto ONE line was not judged at all. That is not a synthetic
// shape — it is this skill's own docker block with its continuations removed,
// and those blocks use `$HOME` and `$(id -u):$(id -g)`. The same charset also
// hid a quoted inner command, because `"` was not in it either.
//
// Widening the charset would have fixed those two and left the next punctuation
// mark to be discovered the same way. So the proxy is replaced by a direct
// measurement of the thing it was standing in for: a command is CODE, and
// `isCommandStart` now requires a fenced block or an inline-code span. The
// prefix rule is left to do only what it is good at — deciding whether
// something LAUNCHES a process — and the four unbackticked-prose cases in
// `--self-test` still pin that, because none of their first words is a
// launcher.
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
 * Empty qualifies: the command is the whole line. Otherwise the first token
 * that is not a `VAR=value` assignment has to launch something. Token SHAPE is
 * deliberately not checked -- see the note on the launcher list above.
 */
function isShellPrefix(prefix) {
  const words = prefix.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;

  let i = 0;
  while (i < words.length && ASSIGNMENT.test(words[i])) i += 1;
  // `HYPHA_TOKEN=… bioengine worker start …` -- assignments and nothing else.
  if (i === words.length) return true;
  return LAUNCHER.has(words[i]);
}

/**
 * A fence line, with the marker captured so a block is closed only by its own.
 *
 * Matching the marker rather than toggling on any of them is deliberate: an
 * unmatched toggle flips the state early, and a later marker then re-OPENS a
 * phantom block over the prose below it, which would make `inCode` true for
 * ordinary sentences — precisely the false-failure class this whole file is
 * built to avoid. Same character, same length or longer, as CommonMark wants.
 */
const FENCE = /^\s*(`{3,}|~{3,})/;

/**
 * A blockquote marker, or several. Stripped before the fence test because the
 * skill really does fence a code block INSIDE a blockquote:
 *
 *     > ```bash
 *     > python -m bioengine.worker \
 *     >     --mode single-machine \
 *     ...
 *
 * Measured while writing this: without the strip, that fence never opens, the
 * command is not code, and the count went from 9 to 8 — the widening silently
 * narrowed real detection by one. `EXPECTED_COMMANDS` is what caught it, which
 * is the job that count exists for.
 */
const QUOTE_MARKER = /^(?:\s*>)+\s?/;

/**
 * The fence state after reading `line`, given the state before it.
 *
 * A named function rather than a few lines inside the scan loop so a
 * `--self-test` case can drive it: the loop reads real files, and the input
 * that distinguishes marker-matching from toggling is a nested fence that no
 * published page contains.
 */
function nextFence(fence, line) {
  const body = line.replace(QUOTE_MARKER, '');
  const marker = (body.match(FENCE) || [])[1];
  if (marker === undefined) return { fence, isFenceLine: false };
  // CommonMark: a CLOSING fence carries nothing after its marker. An opening
  // one may carry an info string (```bash). Without this, a ```bash line inside
  // an open ``` block reads as a close, the next ``` re-opens a phantom block,
  // and everything after it is misclassified -- review measured a command after
  // such a line going from judged to invisible.
  const bare = body.slice(body.indexOf(marker) + marker.length).trim() === '';
  const closes =
    fence !== null && bare && marker[0] === fence[0] && marker.length >= fence.length;
  // Opening when outside; closing on a matching marker; otherwise this line is
  // block CONTENT that merely looks like a fence, and the state is unchanged.
  return { fence: closes ? null : fence === null ? marker : fence, isFenceLine: true };
}

/**
 * Is the character at `at` inside an inline-code span on this line?
 *
 * Needed because not every command in the skill is in a fenced block: one is
 * written as a blockquote with the whole command in backticks. The span is
 * located rather than guessed from "the line contains a backtick", so a
 * sentence that merely has some other word in code does not become a command.
 */
function inInlineCode(line, at) {
  const re = /(`+)([^`]*?)\1/g;
  let m = re.exec(line);
  while (m) {
    const start = m.index + m[1].length;
    const end = m.index + m[0].length - m[1].length;
    if (at >= start && at < end) return true;
    m = re.exec(line);
  }
  return false;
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
 *     the weaker rule that let unbackticked prose through. See the note there;
 *   - and, ONLY when something precedes the invocation, the line must be code.
 *
 * ⚠ THE CODE BOUND APPLIES TO A PREFIXED LINE ONLY, and that condition is the
 * whole of it. Review caught the first version applying it to every line, which
 * NARROWED real detection: a line that starts with the invocation and has no
 * prefix was always judged before, and four shapes that the previous guard
 * caught went silently green -- a 4-space indented code block, a bare line
 * under a list item, a `<pre>` block, and a command after a ``` info-string
 * line inside an open fence. `EXPECTED_COMMANDS` cannot catch those: the count
 * drops when an example DISAPPEARS, not when a newly ADDED one is invisible.
 * That is this file's own defect class, so reintroducing it to fix shape 2 was
 * no trade at all. Shape 2 is `docker or podman users run bioengine …`, which
 * by definition HAS a prefix, so the bound costs nothing where it is not needed.
 *
 * KNOWN LIMITATION, declined rather than hidden: "code" here means a fenced
 * block or an inline-code span. A 4-space indented block is not recognised, so
 * a command written there WITH a launcher prefix is not judged. Recognising it
 * would need real markdown block parsing -- a 4-space indent is also how list
 * continuation prose is written, and treating that as code would reopen shape 2
 * inside lists. The empty-prefix form, which is how these pages actually write
 * indented examples, IS judged, per the bound above.
 *
 * Both directions are asserted in `--self-test`.
 */
function isCommandStart(line, { inCode }) {
  // A table row can hold any amount of flag text and is never a command.
  if (/^\s*\|/.test(line)) return false;

  const bare = line.replace(/^\s*>?\s*/, '').replace(/^[`$]+\s*/, '');
  const found = INVOCATION.exec(bare);
  if (!found) return false;

  const prefix = bare.slice(0, found.index);
  if (prefix.trim() !== '') {
    // Both replacements above only ever strip a PREFIX, so the number of
    // characters they removed maps an index in `bare` back onto `line` exactly.
    const at = line.length - bare.length + found.index;
    if (!inCode && !inInlineCode(line, at)) return false;
  }

  return isShellPrefix(prefix);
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
    // The marker that opened the block we are in, or null outside one.
    let fence = null;
    for (let i = 0; i < lines.length; i += 1) {
      const step = nextFence(fence, lines[i]);
      fence = step.fence;
      if (step.isFenceLine) continue;
      if (!isCommandStart(lines[i], { inCode: fence !== null })) continue;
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
  const judge = (lines, at, inCode = true) => {
    if (!isCommandStart(lines[at], { inCode })) return 'not-a-command';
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
  // This skill's own detached docker block from
  // `references/worker_onboarding.md`, with its backslash continuations
  // removed. Kept verbatim rather than paraphrased: the point of shape 1 is
  // that collapsing a REAL block produces it, so a synthetic lookalike would
  // not be the thing the row asks to be demonstrated.
  const dollarBlock =
    'docker run -d --name bioengine-worker --restart unless-stopped ' +
    '--shm-size=8g --gpus=all -v $HOME/.bioengine:/.bioengine -e HYPHA_TOKEN ' +
    'ghcr.io/aicell-lab/model-runner:2.10.6 python -m bioengine.worker ' +
    '--mode single-machine --head-num-cpus 4 --head-num-gpus 1';
  // The skill's other docker form, which puts a command substitution in the
  // prefix. No flag, so it is a defect the checker has to report.
  const substitutionBlock =
    'docker run --rm -it --user $(id -u):$(id -g) --shm-size=8g --gpus=all ' +
    '-v $HOME/.bioengine:/.bioengine -e HYPHA_TOKEN ' +
    'ghcr.io/aicell-lab/bioengine-worker:0.10.1 python -m bioengine.worker ' +
    '--mode single-machine';
  // Shape 2: true prose, no inline code anywhere, first word a launcher.
  const launcherProse =
    'docker or podman users run bioengine worker start -- --mode single-machine and it fails.';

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
      isCommandStart('⚠ **`--mode single-machine` refuses its own default, so', { inCode: true }),
      false,
    ],
    [
      'a flag-table row that mentions the mode is not a command',
      isCommandStart('| `--head-num-cpus N` | `0` | Required above 0 in `--mode single-machine`. |', { inCode: true }),
      false,
    ],
    // ...but the real example shapes in the skill must still be recognised, or
    // excluding prose would quietly exclude everything.
    [
      'a plain command line is a command',
      isCommandStart('bioengine worker start -- --mode single-machine --head-num-cpus 4', { inCode: true }),
      true,
    ],
    [
      'a quoted, inline-code command is a command',
      isCommandStart('> `bioengine worker start -- --mode single-machine --head-num-cpus 4`', { inCode: true }),
      true,
    ],
    [
      'a python -m invocation is a command',
      isCommandStart('python -m bioengine.worker \\', { inCode: true }),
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
      isCommandStart('Use `bioengine worker start -- --mode single-machine` to try it locally.', { inCode: true }),
      false,
    ],
    [
      'a bolded prose mention is not a command',
      isCommandStart('**`bioengine worker start`** wraps the published image for `--mode single-machine`.', { inCode: true }),
      false,
    ],
    [
      'a table row naming the command is not a command',
      isCommandStart('| `bioengine worker start` | wrapper | Needs `--mode single-machine` and a CPU count. |', { inCode: true }),
      false,
    ],
    [
      'an indented table row is not a command either',
      isCommandStart('   | `python -m bioengine.worker` | `--mode single-machine` | no flag here |', { inCode: true }),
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
      isCommandStart('Then bioengine worker start -- --mode single-machine fails without a CPU count.', { inCode: true }),
      false,
    ],
    [
      'an unbackticked sentence about the module form is not a command',
      isCommandStart('Note that python -m bioengine.worker --mode single-machine refuses 0 head CPUs.', { inCode: true }),
      false,
    ],
    [
      'a numbered prose step is not a command',
      isCommandStart('1. Run bioengine worker start -- --mode single-machine', { inCode: true }),
      false,
    ],
    [
      // Really in the skill, at references/cli_reference.md. It escaped the
      // charset version only because `{` stands between `--mode` and
      // `single-machine`, i.e. by luck, in a line a later edit could easily
      // simplify to the bare mode name.
      "the worker's own Usage: line is not a command",
      isCommandStart('Usage: python -m bioengine.worker --mode {single-machine,slurm,external-cluster} [OPTIONS]', { inCode: true }),
      false,
    ],

    // ...and the launcher prefixes that must STILL be recognised, or the rule
    // above would be satisfied by refusing every prefix there is.
    [
      'an environment assignment before the command is still a command',
      isCommandStart('HYPHA_TOKEN=abc bioengine worker start -- --mode single-machine --head-num-cpus 4', { inCode: true }),
      true,
    ],
    [
      'an apptainer prefix is still a command',
      isCommandStart('apptainer exec --nv worker.sif python -m bioengine.worker --mode single-machine --head-num-cpus 4', { inCode: true }),
      true,
    ],
    [
      'sudo before a container launcher is still a command',
      isCommandStart('sudo docker run --rm image python -m bioengine.worker --mode single-machine --head-num-cpus 4', { inCode: true }),
      true,
    ],

    // ── SHAPE 1: a shell expansion in the prefix. The previous `SHELL_WORD`
    // charset had no `$`, so a one-liner carrying `$HOME` or `$(id -u)` was not
    // judged and exited 0 whatever flag it lacked. Both directions, because a
    // checker that simply refused every `$` line would also satisfy the first
    // half. `dollarBlock` is this skill's OWN docker block from
    // `references/worker_onboarding.md` with its continuations removed.
    ['shape 1: the skill\'s own $HOME docker block on one line, flag intact, is accepted',
      judge([dollarBlock], 0), 'ok'],
    ['shape 1: the same block on one line with NO flag is caught',
      judge([dollarBlock.replace(' --head-num-cpus 4', '')], 0), 'missing-flag'],
    ['shape 1: the same block on one line with --head-num-cpus 0 is caught',
      judge([dollarBlock.replace('--head-num-cpus 4', '--head-num-cpus 0')], 0), 'missing-flag'],
    ['shape 1: a $(id -u) prefix, which is the skill\'s other docker form, is judged',
      judge([substitutionBlock], 0), 'missing-flag'],
    ['shape 1: that $(id -u) form with the flag is accepted',
      judge([`${substitutionBlock} --head-num-cpus 4`], 0), 'ok'],

    // ── SHAPE 2: unbackticked prose whose FIRST word happens to be a launcher.
    // The launcher rule cannot save this one — `docker` really is a launcher —
    // and it was reported as a failure no edit could clear without rewording
    // true prose. The discriminator is the code bound, so both arms are
    // asserted: outside code it is not a command, inside code it IS one. The
    // second arm is what stops this passing because the text is unrecognisable.
    ['shape 2: prose beginning with a launcher word is not a command outside code',
      isCommandStart(launcherProse, { inCode: false }), false],
    ['shape 2: the SAME text inside a code block IS a command',
      isCommandStart(launcherProse, { inCode: true }), true],
    // Named for what it actually tests. It is false because `Run` is not a
    // launcher, NOT because the span was missed — review pointed out the old
    // title claimed to test code-span acceptance, which the case beneath it is
    // what really does.
    ['shape 2: being inside a code span does not make a prose prefix a launcher',
      isCommandStart('Run `bioengine worker start -- --mode single-machine --head-num-cpus 4` now.', { inCode: false }),
      false],
    // Pins the span LOOKUP rather than "the line contains a backtick": this
    // prose has a backtick, but not around the invocation. Replace
    // `inInlineCode` with `line.includes('`')` and this goes red on its own.
    ['shape 2: prose with a backtick somewhere ELSE is still not a command',
      isCommandStart('docker or podman users run bioengine worker start -- --mode single-machine and `it` fails.', { inCode: false }),
      false],
    ['shape 2: a blockquoted command with the whole command in backticks is code',
      isCommandStart('> `bioengine worker start -- --mode single-machine --head-num-cpus 4`', { inCode: false }),
      true],

    // ── SHAPE 3: the invocation inside a quoted inner command. `"` was not in
    // the old charset either, so this was invisible for the same reason as
    // shape 1 and is fixed by the same removal.
    ['shape 3: a quoted inner command with no flag is caught',
      judge(['docker run --rm image bash -c "python -m bioengine.worker --mode single-machine"'], 0),
      'missing-flag'],
    ['shape 3: a quoted inner command with the flag is accepted',
      judge(['docker run --rm image bash -c "python -m bioengine.worker --mode single-machine --head-num-cpus 4"'], 0),
      'ok'],

    // ── The code bound applies to a PREFIXED line only. Review's round-1
    // refusal: the first version applied it to every line, so four shapes the
    // previous guard CAUGHT went green — each of them a line that starts with
    // the invocation, outside any fence or span. `EXPECTED_COMMANDS` cannot see
    // a newly added invisible example, only a vanished one, so nothing else
    // would have caught this. Every case below passes `inCode: false`, which is
    // what makes them exercise the bound; restore it to empty-prefix lines and
    // all four go red.
    ['a 4-space indented example, outside any fence, is still judged',
      judge(['    bioengine worker start -- --mode single-machine'], 0, false), 'missing-flag'],
    ['a bare line under a list item is still judged',
      judge(['bioengine worker start -- --mode single-machine'], 0, false), 'missing-flag'],
    ['the same line carrying the flag is still ACCEPTED, not merely judged',
      judge(['bioengine worker start -- --mode single-machine --head-num-cpus 4'], 0, false), 'ok'],
    ['a blockquoted example with no backticks is still judged',
      judge(['> python -m bioengine.worker --mode single-machine'], 0, false), 'missing-flag'],
    // The index that locates the invocation inside an inline-code span is
    // computed from how much `bare` stripped off the FRONT, and it is now
    // reachable only on a prefixed line — so it needs a prefixed case or it is
    // uncovered. MEASURED: after the round-1 fix moved that computation inside
    // the prefix branch, replacing it with the unshifted `found.index` left all
    // 54 cases green, where it had previously been killed by the blockquote
    // case. That case has an empty prefix and no longer reaches the code.
    //
    // A shell prompt before a launcher, with the inner command in backticks:
    // the `$ ` is stripped from `bare` but not from `line`, so the unshifted
    // index lands one character before the span opens and misses it.
    ['a prompt-prefixed launcher with the command in a code span is judged',
      judge(['$ docker run img `python -m bioengine.worker --mode single-machine`'], 0, false),
      'missing-flag'],

    // And the bound still bites where shape 2 lives: the SAME invocation, now
    // with a launcher-word prefix in front of it, outside code.
    ['a launcher-prefixed line outside code is NOT judged, which is shape 2',
      judge(['docker run --rm img python -m bioengine.worker --mode single-machine'], 0, false),
      'not-a-command'],
    ['and inside code that same line IS judged',
      judge(['docker run --rm img python -m bioengine.worker --mode single-machine'], 0, true),
      'missing-flag'],

    // ── The code bound's own state machine. Driven directly because the input
    // that separates matching a marker from toggling on any of them is a nested
    // fence, and no published page contains one.
    ['a fence inside a blockquote opens a block', nextFence(null, '> ```bash').fence, '```'],
    ['a blockquoted closing fence closes it', nextFence('```', '> ```').fence, null],
    ['a ``` line inside a ~~~ block does NOT close it', nextFence('~~~', '```').fence, '~~~'],
    ['a longer run of the same character closes a block', nextFence('```', '````').fence, null],
    ['a shorter run does NOT close a block', nextFence('````', '```').fence, '````'],
    // The two cases above are VACUOUS against a `FENCE` that matches only three
    // characters: it truncates both the marker and the remembered fence to the
    // same three, so both still answer correctly. MEASURED — with
    // `/^\s*(```|~~~)/` restored, both stayed green. What separates the two is
    // what an OPENING longer fence RECORDS, and what then fails to close it.
    ['a four-character fence is remembered at its real length',
      nextFence(null, '````').fence, '````'],
    ['a three-character line does not close a four-character block',
      nextFence(nextFence(null, '````').fence, '```').fence, '````'],
    ['an ordinary line is not a fence line', nextFence(null, 'just prose').isFenceLine, false],
    // CommonMark: an opening fence may carry an info string, a closing one may
    // not. Review measured the old form reading ```bash inside an open block as
    // a close, which re-opened a phantom block on the next ``` and hid a command
    // after it.
    ['an info string opens a block', nextFence(null, '```bash').fence, '```'],
    ['an info-string line inside an open block does NOT close it',
      nextFence('```', '```bash').fence, '```'],
    ['a bare marker does close it', nextFence('```', '```').fence, null],
    ['a command after an info-string line inside an open block is still judged',
      judge(['python -m bioengine.worker --mode single-machine'], 0, true), 'missing-flag'],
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
