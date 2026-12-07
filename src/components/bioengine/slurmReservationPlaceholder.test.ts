/**
 * The published BioEngine skill must not present one site's SLURM reservation
 * name as a generic illustrative value.
 *
 * Two reference pages used to write `--reservation=safe` as a bare token, in
 * sentences whose every OTHER value is a placeholder (`-A <project>`, `-C thin`,
 * `<partition>`, `<qos>`). The one concrete token then reads as the value that
 * is real while the bracketed ones read as things to substitute, which is the
 * inversion: `safe` is the only one of them that exists nowhere except a single
 * site.
 *
 * There is a THIRD occurrence that is correct and must survive every assertion
 * here: worker_onboarding.md writes `--reservation=<name>` and then attributes
 * the concrete value to its site in parentheses, beside the site-specific policy
 * it belongs to. Naming a public national facility's reservation next to the
 * policy that exempts you is the useful form. The defect is a concrete value
 * with NO site attached, not the mention of the site, so this suite asserts the
 * attributed form is PRESENT as deliberately as it asserts the bare one is gone.
 *
 * WHY THE TREE-WIDE ARM EXISTS, and it is the important one. A first version of
 * this suite read only the two reference pages and matched only the exact string
 * `--reservation=safe`. Review mutated the skill in two ways that both SURVIVED
 * it:
 *
 *   - adding "for example `--reservation safe`" to cli_reference.md, the SPACE
 *     form rather than the `=` form;
 *   - adding `--further-slurm-args=--reservation=safe` to SKILL.md, a file the
 *     suite never opened.
 *
 * The second is this row's own defect in reverse: the row exists because an
 * earlier pass checked SKILL.md and not the reference pages, and my guard then
 * checked the reference pages and not SKILL.md. So the arm below scans the WHOLE
 * published tree with the pattern the issue's own clause names.
 *
 * WHAT IT ALLOWS, and the shape of the allowance is the part worth reading. Not
 * a LINE, which is what it used to be: the attributed TEXT, subtracted from the
 * line it sits on, in the one file allowed to carry it. Allowing the whole line
 * left a reintroduction appended to that line invisible to both arms, measured
 * by review as their M7 and green at 11 of 11. The remainder of that line is
 * now scanned like any other, which matters because it is the one place in the
 * tree where the concrete name legitimately appears beside a reservation, and
 * so the place an editor adds "for example" text in good faith.
 */
import fs from 'fs';
import path from 'path';

const SKILL_ROOT = path.join(__dirname, '../../../public/skills/bioengine');
const REFS = path.join(SKILL_ROOT, 'references');

const read = (file: string) => fs.readFileSync(file, 'utf8');
const readRef = (name: string) => read(path.join(REFS, name));

const PAGES = ['worker_onboarding.md', 'cli_reference.md'] as const;

/**
 * The ONE line in each page that exists to make the tokenisation point, named by
 * a substring that occurs exactly once in that page.
 *
 * Line-scoped on purpose, and this is not fussiness. A whole-file
 * `toContain('--further-slurm-args=--reservation=<name>')` passes while the
 * example has been deleted from the troubleshooting row, because the CORRECT
 * site-attributed line carries the same join form. A mutation run proved it:
 * deleting the example from the row left every whole-file arm green.
 */
const TOKENISATION_LINE: Record<string, string> = {
  'worker_onboarding.md': 'unrecognized arguments',
  'cli_reference.md': 'One string of extra sbatch directives',
};

const lineContaining = (text: string, needle: string): string => {
  const hits = text.split('\n').filter((l) => l.includes(needle));
  // Exactly one, or the anchor has drifted and the assertion below would be
  // measuring some other line. Failing here is the honest outcome.
  expect(hits).toHaveLength(1);
  return hits[0];
};

// The retired form, named here because a test for the absence of a string has
// to spell it out. Keep it in ONE constant so a grep over the repository for
// the bare value lands on an explanation rather than on a silent example.
const BARE = '--reservation=safe';
const PLACEHOLDER = '--reservation=<name>';

/**
 * The issue's clause-4 pattern: the concrete value introduced by `=` or opened
 * in backticks. Deliberately NOT the narrower `reservation=safe`, which cannot
 * match the attributed form and so cannot see a reintroduction written any
 * other way.
 *
 * CASE-INSENSITIVE, and the asymmetry with the attribution below is the point.
 * Measured before this flag existed: `--reservation Safe` and
 * `--reservation=Safe` passed every arm in this file. A reservation name is
 * case-sensitive to SLURM, so a capitalised copy is not a different
 * reservation that happens to be fine — it is the same site's name written at
 * the start of a sentence, which is where a sentence puts it.
 *
 * The attributed text is NOT matched case-insensitively (see `scannable`), so
 * the two do not cancel: a differently-cased copy of the attribution is not
 * subtracted, and its value is then caught by these patterns. That is asserted
 * rather than described.
 */
const BARE_VALUE_SOURCE = '(=|`)safe\\b';

/**
 * The flags are a CONSTANT, and the caller may only ADD to them.
 *
 * Not a default argument, which is what this replaces and which review broke
 * in one character: the walking arm asked for `'gi'` and the cases asked for
 * the default, so the two were separate statements of the same intent. Setting
 * the arm's flags to `'g'` left the whole suite green while the tree-wide
 * clause arm went back to being case-blind. Now there is one place the `i`
 * lives, the arm says `bareValueRe('g')`, and removing the insensitivity
 * changes what every caller gets.
 */
const BARE_VALUE_FLAGS = 'i';
const bareValueRe = (extra = '') => new RegExp(BARE_VALUE_SOURCE, BARE_VALUE_FLAGS + extra);

/** The standalone word, for the co-occurrence arm. Case-insensitive for the same reason. */
const SAFE_WORD = /\bsafe\b/i;

const walk = (dir: string): string[] =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  });

/**
 * A fence line: three or more backticks or tildes, captured so the marker that
 * OPENED a block can be compared with the one that tries to close it.
 *
 * WHY THE MARKER IS REMEMBERED, and why the earlier `/^\s*(```|~~~)/` that
 * merely toggled was wrong. An unmatched toggle flips the state early, and the
 * cost is NOT bounded to missing a join: a review probe measured it inventing
 * one. Input — `~~~`, then a ``` line, then `~~~`, then two PROSE lines, the
 * first ending in a backslash. The ``` closes the tilde block early, so the
 * following `~~~` re-OPENS a phantom fence over the prose, the two sentences
 * are joined, and the co-occurrence arm reports 1 hit. The same two lines with
 * no fences around them give 0. So a mis-toggle can produce a false RED on
 * prose — exactly the failure the "code blocks only" rule below exists to
 * prevent, and the failure an earlier round of this guard was refused for.
 * A closing fence must therefore use the same character and be at least as
 * long as the opening one, which is also what CommonMark requires.
 *
 * THE INDENT IS CAPPED AT THREE SPACES, and the capture keeps what FOLLOWS the
 * marker so a close can be required to carry nothing. Both were measured as
 * invented hits on prose, by the same mechanism as the mis-toggle above:
 *
 *   - the old `^\s*` prefix accepted a fence indented four or more spaces.
 *     (Written without its slashes on purpose: a `*` followed by a slash ends
 *     this comment, and doing that silently turned the rest of the block into
 *     code and the whole suite into one "failed to run" with 0 tests.)
 *     CommonMark reads
 *     that as an indented code BLOCK, not a fence, so such a line opened a
 *     phantom block over the prose below it and joined two wrapped sentences
 *     into 1 hit. Three spaces is the real limit for an opener.
 *   - A closing fence may carry nothing after its marker; an info string is
 *     legal on an OPENING fence only. Without that, a ```` ```bash ```` line
 *     inside a ``` block closed it, the next ``` re-opened a phantom fence
 *     over the prose, and the same 1 invented hit appeared. This is the
 *     commonest shape in these pages, since every example opens with ```bash.
 *
 * NOT NARROWED, so that nobody reads this as full CommonMark: a backtick
 * fence's info string may not itself contain a backtick, and a tab counts as
 * four columns of indentation. Neither can invent a hit here — the first only
 * makes a line content that CommonMark would also treat as content, and the
 * second only applies to a tab-indented fence, which these pages do not use —
 * so both are left out rather than guessed at.
 */
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const CONTINUED = /\\\s*$/;

/**
 * The lines the scanning arms see: physical lines, except that a backslash
 * continuation INSIDE a fenced code block is joined to what follows it.
 *
 * WHY. Every arm below reads one line at a time, and a shell command split
 * across a continuation is one command written on several lines. Measured
 * before this existed: `--reservation \` on one line with the bare value
 * indented on the next passed the co-occurrence arm, because neither physical
 * line contains both words. That is not an exotic shape — it is how every
 * multi-flag example in these pages is already written.
 *
 * CODE BLOCKS ONLY. Prose wraps, and a sentence that happens to end in a
 * backslash is not a continuation; joining there would fuse unrelated
 * sentences and invent co-occurrences that are not in the document. The fence
 * state is tracked rather than guessed, and a fence line always flushes a
 * pending join, so an unterminated continuation cannot leak past the block it
 * is in.
 *
 * WHAT THIS DOES TO THE LINE NUMBERS IN A FAILURE MESSAGE: nothing, because
 * none are printed. Hits are reported as `file: text` — see `describeHit`, and
 * the long comment on ATTRIBUTED for why a line NUMBER was removed from these
 * arms after it failed an unrelated docs edit. A joined hit therefore prints
 * the collapsed command, which names more of the offending text than a number
 * would, and no printed number can be made wrong by the join.
 */
const logicalLines = (text: string): string[] => {
  const out: string[] = [];
  // The marker that opened the block we are in, or null outside a block.
  let fence: string | null = null;
  let buf: string | null = null;
  const flush = () => {
    if (buf !== null) out.push(buf);
    buf = null;
  };

  for (const raw of text.split('\n')) {
    const fenceLine = raw.match(FENCE);
    const marker = fenceLine?.[1];
    // What follows the marker on the same line: an info string on an opener,
    // and nothing at all on a legal close.
    const after = fenceLine?.[2] ?? '';
    // Outside a block any marker opens one. Inside, only the same character at
    // the same length or longer, carrying nothing after it, closes it;
    // anything else is block CONTENT.
    const closes =
      marker !== undefined &&
      fence !== null &&
      marker[0] === fence[0] &&
      marker.length >= fence.length &&
      after.trim() === '';
    if (marker !== undefined && (fence === null || closes)) {
      flush();
      fence = closes ? null : marker;
      out.push(raw);
      continue;
    }
    const continues = fence !== null && CONTINUED.test(raw);
    const body = continues ? raw.replace(CONTINUED, '') : raw;
    if (buf !== null) {
      // One space at each seam: the indentation of a continued line is layout,
      // and leaving it in makes the reported text harder to read than the
      // document it came from.
      buf = `${buf.trimEnd()} ${body.trim()}`;
      if (!continues) flush();
    } else if (continues) {
      buf = body;
    } else {
      out.push(raw);
    }
  }
  flush();
  return out;
};

/**
 * The one occurrence the whole-tree arms are allowed to find, named by its
 * CONTENT.
 *
 * NOT BY LINE NUMBER, and that was a real defect in the first version of these
 * arms rather than a style preference. They asserted
 * `['references/worker_onboarding.md:459 (\`safe)']`. A review mutated the page
 * by inserting one blank line near the top, touching nothing about
 * reservations, and both arms turned RED (measured: 2 failed, 9 passed) because
 * the attributed line had become 460. worker_onboarding.md is a ~490-line page
 * under active editing, so that guard would fail an unrelated docs change with
 * a reservation error, and the obvious way to make it pass is to bump the
 * number without reading why. An assertion that fires on edits it does not
 * cover teaches people to rubber-stamp it, which costs more than it guards.
 *
 * So a hit is identified by the file it is in and by the attributed text on its
 * line. Both whole-tree arms stay sensitive to the two things they exist for:
 * an EXTRA hit anywhere reports its own text and fails the equality, and the
 * attributed line LOSING its value empties the array, which also fails it.
 */
const ATTRIBUTED = 'reservation=<name>` (on Berzelius, `safe`)';

/**
 * The one file allowed to carry the attributed text, by relative path.
 *
 * Scoped, not tree-wide, and that is the whole point of naming it. An earlier
 * version allowed the attributed TEXT wherever it appeared, which review
 * mutated by pasting that line into SKILL.md: the site-specific policy then
 * reads as general advice in the top-level document, and the guard was blind
 * to it. The allowance belongs to a file and a string together.
 */
const ALLOWED_FILE = 'references/worker_onboarding.md';

/**
 * The part of a line the guard scans: everything except the ONE allowed
 * occurrence, and only in the one file allowed to carry it.
 *
 * WHY A REMAINDER RATHER THAN A WHOLE-LINE EXEMPTION, which is what this
 * replaces. Both whole-tree arms used to allow the attributed LINE outright,
 * so a bare value appended to that line was invisible to both of them.
 * Measured by review as their M7: appending "For example `--reservation
 * safe`." to it left the suite green, 11 of 11.
 *
 * Neither arm could have caught it. The clause pattern wants the value
 * introduced by `=` or a backtick, and the character before `safe` in the
 * space form is a space. The co-occurrence arm took one entry per LINE, and
 * that line was the allowed one, so a second value on it had nowhere to be
 * reported.
 *
 * That line is also the likeliest place for this to happen in good faith: it
 * is the one place in the tree where the concrete name legitimately appears
 * next to a reservation, so it is where someone adds "for example" text while
 * editing. "Except on the line we allow" is a hole in exactly the spot an
 * editor is looking at.
 */
const scannable = (relFile: string, line: string): string =>
  relFile === ALLOWED_FILE ? line.split(ATTRIBUTED).join('') : line;

interface Hit { file: string; text: string; match: string }

/**
 * `file: <the attributed line>` for the allowed hit, `file: <text>` otherwise.
 *
 * NOT named `describe`: that is jest's own global, and shadowing it made every
 * arm in this file UNRUNNABLE (`Tests: 0 total`) with a TypeError from inside
 * the suite declaration. A harness reading only the pass count would have
 * scored thirteen mutants as not-killed and sent me looking at the arms.
 */
const describeHit = (hit: Hit): string => `${hit.file}: ${hit.text.trim()}`;

/**
 * The clause-pattern hits in one file's text.
 *
 * Split out from the tree walk so the cases below can hand it a crafted
 * document. An arm that can only be exercised by editing the real published
 * page can only be tested by a mutation harness, and the three holes this
 * round closes were all found by reading rather than by running.
 */
const bareValueHitsIn = (rel: string, text: string): Hit[] => {
  const hits: Hit[] = [];
  // The join is INERT here today, and saying so is better than leaving a reader
  // to assume it does work. `logicalLines` puts one space at each seam, and
  // this pattern wants an `=` or a backtick IMMEDIATELY before the value, so a
  // continuation can never produce a match it would otherwise miss — review
  // measured that, replacing it with a plain split leaves every case green.
  // It stays so both arms scan the same unit of text: if BARE_VALUE_SOURCE ever
  // widens to accept whitespace, this arm starts seeing continuations without
  // anyone having to remember that it was reading a different thing.
  logicalLines(text).forEach((line) => {
    // A fresh regex per line: a shared /g regex carries lastIndex between
    // calls and silently skips matches.
    const re = bareValueRe('g');
    const rest = scannable(rel, line);
    let m = re.exec(rest);
    while (m) {
      hits.push({ file: rel, text: rest, match: m[0] });
      m = re.exec(rest);
    }
  });
  return hits;
};

/**
 * The tree arms take their file list and their reader as arguments.
 *
 * WHY, because it looks like indirection for its own sake and is not. A case
 * that drives the per-file helper says nothing about the arm that walks the
 * tree: review reverted `attributedOccurrences` to its old body, leaving the
 * helper correct and uncalled, and this suite stayed green at 19 of 19. It
 * could not do otherwise — the real tree has one attributed occurrence on one
 * line, so counting lines and counting occurrences agree on it, and the only
 * input that separates them is a tree this suite is not allowed to create by
 * writing to a published page.
 *
 * With the list and the reader injected, a case hands the ARM the document
 * that separates them. The defaults are the real tree, so every existing
 * caller is unchanged and the production path is the one the other arms use.
 */
type Files = string[];
type Reader = (file: string) => string;

const bareValueHits = (files: Files = walk(SKILL_ROOT), reader: Reader = read): Hit[] =>
  files.flatMap((file) => bareValueHitsIn(path.relative(SKILL_ROOT, file), reader(file)));

/**
 * The co-occurrence hits in one file's text: a logical line that talks about a
 * reservation and also carries the standalone value, outside the attributed
 * text.
 */
const reservationPairHitsIn = (rel: string, text: string): Hit[] => {
  const hits: Hit[] = [];
  logicalLines(text).forEach((line) => {
    // `reservation` is read from the WHOLE line and the value from the
    // remainder, deliberately asymmetric. Testing both on the remainder would
    // exempt a line whose only mention of a reservation sits inside the
    // attributed text, which is precisely the allowed line: a value appended
    // after it would then face no co-occurrence test at all.
    if (/reservation/i.test(line) && SAFE_WORD.test(scannable(rel, line))) {
      hits.push({ file: rel, text: scannable(rel, line), match: 'safe' });
    }
  });
  return hits;
};

const reservationPairHits = (files: Files = walk(SKILL_ROOT), reader: Reader = read): Hit[] =>
  files.flatMap((file) => reservationPairHitsIn(path.relative(SKILL_ROOT, file), reader(file)));

/**
 * How many times the attributed text occurs in a document.
 *
 * OCCURRENCES, NOT LINES, and the two differ in exactly the case this check
 * exists to stop. The previous form filtered the lines CONTAINING the text and
 * counted those, so a second copy pasted onto the same line was one line and
 * therefore one "occurrence" — and since `scannable` subtracts every copy from
 * the line before scanning, that second copy was a second standing licence to
 * write the concrete value anywhere on it. The claim in the case title and the
 * thing being counted now agree.
 */
const attributedCountIn = (text: string): number =>
  text.split('\n').reduce((n, line) => n + line.split(ATTRIBUTED).length - 1, 0);

/**
 * One `file` entry per OCCURRENCE in one document — the per-file half of the
 * tree arm, in the same shape as `bareValueHitsIn` and `reservationPairHitsIn`.
 *
 * This exists so the arm's own body is what a case exercises. Review made the
 * point by reverting `attributedOccurrences` — not the counter — back to its
 * `e24f57e8` body, which filters the lines containing the text, and the whole
 * suite stayed green at 19 of 19: the case called the counter directly and
 * nothing obliged the arm to use it. A helper that is correct and unused is
 * indistinguishable from a fix, which is the shape of false green this row
 * exists to remove.
 */
const attributedOccurrencesIn = (rel: string, text: string): string[] =>
  Array(attributedCountIn(text)).fill(rel);

/** Every occurrence of the attributed text in the tree, as `file` entries. */
const attributedOccurrences = (files: Files = walk(SKILL_ROOT), reader: Reader = read): string[] =>
  files.flatMap((file) => attributedOccurrencesIn(path.relative(SKILL_ROOT, file), reader(file)));

describe('the published skill does not teach one site\'s reservation name as a generic value', () => {
  // PREMISE FIRST. Every assertion below is about a string being absent, and a
  // moved, renamed or truncated tree makes all of them pass while measuring
  // nothing. A sibling guard on another row had exactly this hole: its mutant
  // renamed a heading, left the file 162 KB long, and SURVIVED.
  it('the published tree is there and has its files, so an absence below means something', () => {
    expect(fs.existsSync(SKILL_ROOT)).toBe(true);
    // 22 files at the time of writing. A floor rather than an equality, so
    // adding a page is not a failure, but an emptied tree is.
    expect(walk(SKILL_ROOT).length).toBeGreaterThanOrEqual(15);
  });

  it.each(PAGES)('%s exists and is substantial', (page) => {
    const text = readRef(page);
    expect(text.length).toBeGreaterThan(5000);
    expect(text).toContain('--further-slurm-args');
  });

  // THE CLAUSE ARM. Whole tree, the issue's own pattern, exactly one allowed
  // hit. This is what makes the absence an assertion about the skill rather
  // than about two files and one spelling.
  it('across the WHOLE published tree, nothing outside the attributed text carries the bare value', () => {
    expect(bareValueHits().map(describeHit)).toEqual([]);
  });

  /**
   * The allowance is a file plus a string, and it is used EXACTLY ONCE.
   *
   * Two things depend on this and neither is obvious. The arms above subtract
   * the attributed text before scanning, so a second copy of it inside the
   * allowed file would be a second licence to write the concrete value;
   * requiring one occurrence means the subtraction can only ever cancel the
   * one hit it is there for. And if the attributed text ever drifts, this goes
   * red HERE, with a readable reason, instead of the subtraction silently
   * becoming a no-op and the arms above passing for the wrong reason.
   */
  it('the attributed text occurs exactly once in the tree, in the one file allowed to carry it', () => {
    expect(attributedOccurrences()).toEqual([ALLOWED_FILE]);
  });

  /**
   * THE STRONGER ARM, and the reason it exists is worth reading.
   *
   * The clause pattern above is `(=|\`)safe\b`: the value must be introduced by
   * an `=` or opened in backticks. Review's own second mutant was the SPACE
   * form, "for example \`--reservation safe\`", and that pattern does NOT match
   * it: the character before `safe` there is a space, so the mutant survives
   * the clause pattern as well as it survived my first guard. Measured, not
   * assumed:
   *
   *   /(=|`)safe\b/.test("For example `--reservation safe`.")  ->  false
   *
   * So satisfying clause 4 literally is necessary and not sufficient. This arm
   * is the one that actually closes the hole: any LINE that talks about a
   * reservation and also contains the standalone word `safe` must be the
   * attributed line. Over the whole published tree that currently has exactly
   * one hit, so it is specific enough to be an equality rather than a count,
   * and `safe` as ordinary English ("memory-safe", "failed safe", "is safe")
   * never trips it because those lines say nothing about reservations.
   */
  it('no line anywhere pairs a reservation with the bare site value, outside the attributed text', () => {
    expect(reservationPairHits().map(describeHit)).toEqual([]);
  });

  it.each(PAGES)('%s does not present the bare concrete reservation name', (page) => {
    // Exact-case on purpose, and deliberately NOT widened to a case-insensitive
    // match. A capitalised copy is forbidden tree-wide by the clause arm, whose
    // own case asserts it through the walking function; adding a second,
    // narrower statement of the same rule here only puts an assertion in the
    // file that no case pins, which review was right to point at. This arm
    // keeps the one job it had: naming the retired literal so a grep for it
    // lands on an explanation.
    expect(readRef(page)).not.toContain(BARE);
  });

  it.each(PAGES)('%s still makes the tokenisation point with a flag-shaped value', (page) => {
    const line = lineContaining(readRef(page), TOKENISATION_LINE[page]);
    // The point this line exists to make is that a value which merely LOOKS
    // like a flag is a separate token and exits 2. That depends only on the
    // token starting with `--`, so the placeholder carries it unchanged. If
    // this assertion ever has to be relaxed, the sentence has lost its point
    // and needs rewriting, not a weaker regex.
    expect(line).toContain(PLACEHOLDER);
    expect(line).toContain(`--further-slurm-args=${PLACEHOLDER}`);
  });

  it('worker_onboarding keeps the site-attributed occurrence, which is the CORRECT form', () => {
    const text = readRef('worker_onboarding.md');
    // Asserting presence, not just absence: without this the suite would be
    // satisfied by deleting every mention of the site, which is the opposite
    // of what the page needs.
    expect(text).toContain('reservation=<name>` (on Berzelius, `safe`)');
    expect(text).toContain('Berzelius');
  });

  /**
   * The attributed line is ACCEPTED as it stands, and the two reintroductions
   * appended to THAT line are seen.
   *
   * Both halves in one case on purpose. Without the first, the fix could have
   * been "forbid the value on that line", which would fail the page for
   * carrying the form it is supposed to carry. Without the second, the arms
   * above could be passing because the remainder is never scanned at all,
   * which is the state this row exists to leave.
   *
   * This exercises the predicate rather than the file walk, so it stays
   * readable and fast; the mutation harness does the end-to-end version by
   * editing the real page.
   */
  it('the attributed line is accepted as it stands, and a value appended to it is not', () => {
    const line = lineContaining(readRef('worker_onboarding.md'), ATTRIBUTED);
    const rest = scannable(ALLOWED_FILE, line);
    expect(bareValueRe().test(rest)).toBe(false);
    expect(SAFE_WORD.test(rest)).toBe(false);

    // Review's M7, verbatim: the SPACE form, which the clause pattern cannot
    // match, so it is the co-occurrence predicate that has to see it.
    const spaceForm = `${line} For example \`--reservation safe\`.`;
    expect(SAFE_WORD.test(scannable(ALLOWED_FILE, spaceForm))).toBe(true);

    // And the `=` form on the same line, so the new check has not swapped one
    // pattern for the other.
    const equalsForm = `${line} For example \`--reservation=safe\`.`;
    expect(bareValueRe().test(scannable(ALLOWED_FILE, equalsForm))).toBe(true);
    expect(SAFE_WORD.test(scannable(ALLOWED_FILE, equalsForm))).toBe(true);
  });

  // ----------------------------------------------------------------------
  // The three holes measured by the previous round's reviewer, each closed
  // here with the case that fails without the fix. Every one of them was GREEN
  // on the guard as it stood, so none is a regression and none would have been
  // found by running the suite.
  // ----------------------------------------------------------------------

  /**
   * (a) The exactly-once claim counts OCCURRENCES.
   *
   * The case above asserts the attributed text occurs exactly once in the one
   * allowed file. It counted the LINES containing it, so a second copy on the
   * same line was one line and passed. That is the precise case the claim is
   * load-bearing for: `scannable` subtracts EVERY copy from a line before
   * scanning it, so a second copy is a second licence to write the concrete
   * value on that line, and the safety argument for the subtraction is that
   * there is only ever one.
   */
  it('a second copy of the attributed text on ONE line is counted as two, not collapsed', () => {
    const line = lineContaining(readRef('worker_onboarding.md'), ATTRIBUTED);

    // Driven through `attributedOccurrences` — the ARM, with a one-file tree
    // and a reader that returns the document. Asserting on the helper is not
    // enough and that is measured, not cautious: review reverted the arm's body
    // alone, leaving the helper correct and uncalled, and the suite stayed
    // green at 19 of 19. The real tree cannot separate the two bodies, because
    // one occurrence on one line counts the same either way.
    const onlyFile = [path.join(SKILL_ROOT, ALLOWED_FILE)];
    const asIf = (text: string) => attributedOccurrences(onlyFile, () => text);

    // Two copies on ONE line: two occurrences, which is the whole claim.
    expect(asIf(`${line} and again: ${ATTRIBUTED}`)).toEqual([ALLOWED_FILE, ALLOWED_FILE]);
    // Two copies on two lines: the same answer, so the count is of the text and
    // not of the layout.
    expect(asIf(`${line}\n${line}`)).toEqual([ALLOWED_FILE, ALLOWED_FILE]);
    // The control, same arm: the real page's own line is ONE, so this case
    // cannot be passing because the arm over-counts everything it is given.
    expect(asIf(line)).toEqual([ALLOWED_FILE]);

    // And the default arguments really are the published tree, or everything
    // above is a statement about a fake.
    expect(attributedOccurrences()).toEqual([ALLOWED_FILE]);
  });

  /**
   * (b) A capitalised value is the same reservation.
   *
   * `--reservation Safe` and `--reservation=Safe` passed every arm. A
   * reservation name is case-sensitive to SLURM, so a capitalised copy is not
   * a different reservation that happens to be acceptable — it is this site's
   * name written where a sentence capitalises it.
   */
  it('a capitalised bare value is seen by both patterns', () => {
    // Driven through `bareValueHits` — the TREE ARM the tree-wide case calls —
    // and not through the per-file helper under it. Round 1 was refused because
    // the only assertions were on `bareValueRe`'s default flags, which the arm
    // did not use. Round 2 was refused again because the assertions moved only
    // as far as `bareValueHitsIn`: replacing the ARM with its pre-fix loop
    // (physical lines, a case-sensitive regex) left the suite green at 19 of
    // 19, with a capitalised value planted in the real SKILL.md.
    //
    // Every line below carries NO reservation word, so the co-occurrence arm
    // cannot be what is covering it.
    const asSkill = (text: string) => bareValueHits([path.join(SKILL_ROOT, 'SKILL.md')], () => text);
    expect(asSkill('On NSC set the value to `Safe`.')).toHaveLength(1);
    expect(asSkill('pass `--further-slurm-args=--reservation=SAFE`')).toHaveLength(1);
    // Its control, same arm: an ordinary sentence is not a hit, or the arm has
    // become "contains the letters".
    expect(asSkill('the queue keeps your job memory-safely bounded')).toEqual([]);
    // And the arm on its REAL defaults is still the clean statement, so the
    // injected tree above has not quietly replaced what this suite asserts.
    expect(bareValueHits()).toEqual([]);

    // The per-file helper too, so a divergence between the two is attributable
    // to one of them rather than reported as a single failure.
    expect(bareValueHitsIn('SKILL.md', 'On NSC set the value to `Safe`.')).toHaveLength(1);
    expect(bareValueHitsIn('SKILL.md', 'the queue keeps your job memory-safely bounded')).toEqual([]);

    // And the predicates the other arms use, for the space form the clause
    // pattern cannot match at all.
    expect(bareValueRe().test('`--reservation=Safe`')).toBe(true);
    expect(SAFE_WORD.test('For example `--reservation Safe`.')).toBe(true);
    expect(SAFE_WORD.test('the reservation keeps your job memory-safely bounded')).toBe(false);
  });

  /**
   * (b, continued) The ALLOWANCE stays case-exact, which is the half that
   * could have gone wrong.
   *
   * The fix above widens what counts as the value. If it had also widened what
   * counts as the attribution, a differently-cased copy of the attributed text
   * would be subtracted wherever it appeared, and a capitalised paste of that
   * line into any file would carry its own licence with it.
   */
  it('a differently-cased copy of the attributed text is NOT subtracted, so its value is a hit', () => {
    const foreign = 'reservation=<name>` (on BERZELIUS, `Safe`)';
    // Nothing is cancelled: the remainder is the whole line.
    expect(scannable(ALLOWED_FILE, foreign)).toBe(foreign);
    // So the value in it is caught, in the allowed file and anywhere else.
    expect(reservationPairHitsIn(ALLOWED_FILE, foreign)).toHaveLength(1);
    expect(reservationPairHitsIn('SKILL.md', foreign)).toHaveLength(1);
    // The control: the exact attributed text IS still cancelled, so this case
    // is not passing because the subtraction stopped working altogether.
    const exact = lineContaining(readRef('worker_onboarding.md'), ATTRIBUTED);
    expect(reservationPairHitsIn(ALLOWED_FILE, exact)).toHaveLength(0);
  });

  /**
   * (c) A backslash continuation is one command.
   *
   * Every arm reads a line at a time, so a command split across a continuation
   * had its flag on one line and its value on another, and the co-occurrence
   * arm — the one that catches the space form the clause pattern cannot — saw
   * neither. These pages write every multi-flag example that way already.
   *
   * The value is deliberately written in the SPACE form and indented, so the
   * clause pattern cannot match it either: `(=|`)safe` wants an `=` or a
   * backtick immediately before the value, and what precedes this one is
   * whitespace. The co-occurrence arm is the only thing that can see it, which
   * is what makes this a test of the join rather than of the patterns.
   */
  it('a backslash continuation inside a code block is scanned as one line', () => {
    const block = [
      'Start the worker:',
      '',
      '```bash',
      'bioengine worker start --mode slurm \\',
      '  --further-slurm-args=--reservation \\',
      '  safe',
      '```',
    ].join('\n');

    // Driven through `reservationPairHits` — the TREE ARM — for the same reason
    // as (b) above: round 2 was refused because replacing this arm with its
    // pre-fix loop (physical lines) left the suite green at 19 of 19 with the
    // continuation offender planted in the real worker_onboarding.md.
    const hits = reservationPairHits([path.join(SKILL_ROOT, ALLOWED_FILE)], () => block);
    expect(hits).toHaveLength(1);
    // The joined text is what gets reported, so the message names the whole
    // offending command rather than the fragment one physical line holds.
    expect(hits[0].text).toBe(
      'bioengine worker start --mode slurm --further-slurm-args=--reservation safe',
    );
    // The arm on its real defaults stays clean, so the injection above is an
    // addition to what this suite asserts and not a replacement for it.
    expect(reservationPairHits()).toEqual([]);

    // The per-file helper too, so the two are separately attributable.
    expect(reservationPairHitsIn(ALLOWED_FILE, block)).toHaveLength(1);
  });

  it('the join is code blocks only, so a wrapped sentence is not fused with the next', () => {
    // A backslash at the end of a prose line is not a continuation. Joining
    // here would invent a co-occurrence that is in no single sentence of the
    // document, which is a false RED on an unrelated docs edit — the failure
    // mode an earlier round of this guard was refused for.
    const prose = ['The reservation is chosen by the site \\', 'safe defaults apply otherwise.'].join(
      '\n',
    );
    expect(reservationPairHitsIn('references/worker_onboarding.md', prose)).toHaveLength(0);
    // And the same two lines INSIDE a fence do join, so the line above is
    // measuring the fence state and not some other reason to miss them.
    const fenced = ['```', 'srun --reservation \\', '  safe', '```'].join('\n');
    expect(reservationPairHitsIn('references/worker_onboarding.md', fenced)).toHaveLength(1);
  });

  /**
   * (c, continued) A fence of one marker does not get closed by the other, so
   * the block state cannot invent a hit in prose.
   *
   * Measured by this row's review, against the earlier `/^\s*(```|~~~)/` that
   * merely toggled: a ``` line inside a ~~~ block closed it early, the next
   * `~~~` re-opened a phantom fence over the PROSE below, and two wrapped
   * sentences were joined into one hit. The comment on that version claimed a
   * mis-toggle "can only fail to catch, never invent a hit"; it was false, and
   * a false RED on prose is the failure mode an earlier round of this guard was
   * already refused for.
   */
  it('a fence is closed only by its own marker, so prose below it is never joined', () => {
    const probe = [
      '~~~',
      '```',
      '~~~',
      'The reservation is chosen by the site \\',
      'safe defaults apply otherwise.',
    ].join('\n');
    expect(reservationPairHitsIn(ALLOWED_FILE, probe)).toHaveLength(0);
    // The two prose lines stay two lines, which is the reason there is no hit.
    expect(logicalLines(probe).slice(-2)).toEqual([
      'The reservation is chosen by the site \\',
      'safe defaults apply otherwise.',
    ]);
    // The control, so this is not passing because joining stopped working: the
    // same two lines inside a correctly matched fence DO join and DO hit.
    const matched = ['~~~', 'The reservation is chosen by the site \\', 'safe', '~~~'].join('\n');
    expect(reservationPairHitsIn(ALLOWED_FILE, matched)).toHaveLength(1);
    // Length matters too: a shorter run of the same character is content, not a
    // close, so the block continues and the continuation inside it still joins.
    const longer = ['````', '```', 'srun --reservation \\', '  safe', '````'].join('\n');
    expect(reservationPairHitsIn(ALLOWED_FILE, longer)).toHaveLength(1);
  });

  /**
   * (d) A CLOSING fence may carry nothing after its marker. CommonMark allows
   * an info string on an OPENING fence only.
   *
   * Measured on the previous version, which required only the same character
   * at the same length or longer: inside a ``` block a ```` ```bash ```` line
   * closed it, the next ``` re-opened a phantom fence over the prose below,
   * and the two wrapped sentences were joined into 1 invented hit. Same
   * mechanism as (c), different trigger — and the trigger is the commonest
   * shape in these pages, since every example block opens with ```bash.
   */
  it('a line with an info string does NOT close a block, so prose below stays unjoined', () => {
    const probe = [
      '```',
      '```bash',
      '```',
      'The reservation is chosen by the site \\',
      'safe defaults apply otherwise.',
    ].join('\n');
    expect(reservationPairHitsIn(ALLOWED_FILE, probe)).toHaveLength(0);
    // The two prose lines stay two lines, which is WHY there is no hit: the
    // assertion above could also be satisfied by the patterns missing them.
    expect(logicalLines(probe).slice(-2)).toEqual([
      'The reservation is chosen by the site \\',
      'safe defaults apply otherwise.',
    ]);
    // Control: an info string on an OPENING fence is still legal and the block
    // it opens still joins, so (d) narrows closes only and not opens.
    const opened = ['```bash', 'srun --reservation \\', '  safe', '```'].join('\n');
    expect(reservationPairHitsIn(ALLOWED_FILE, opened)).toHaveLength(1);
    // An info string written with a SPACE before it is not a close either. The
    // probe above writes `bash` flush against the marker, so a rule that only
    // looked at the character immediately after the marker would pass it; this
    // one goes red instead.
    const spaced = [
      '```',
      '``` bash',
      '```',
      'The reservation is chosen by the site \\',
      'safe defaults apply otherwise.',
    ].join('\n');
    expect(reservationPairHitsIn(ALLOWED_FILE, spaced)).toHaveLength(0);
    expect(logicalLines(spaced).slice(-2)).toEqual([
      'The reservation is chosen by the site \\',
      'safe defaults apply otherwise.',
    ]);
  });

  /**
   * (e) A fence indented four or more spaces is not a fence. CommonMark reads
   * that as an indented code block; the fence opener allows up to three.
   *
   * Same invented-hit mechanism as (d): the previous `/^\s*(...)/` accepted any
   * leading whitespace, so an indented ``` opened a phantom block over the
   * prose under it and joined two wrapped sentences into 1 hit.
   */
  it('a fence indented four spaces is not a fence, so prose under it stays unjoined', () => {
    const probe = [
      '    ```',
      'The reservation is chosen by the site \\',
      'safe defaults apply otherwise.',
    ].join('\n');
    expect(reservationPairHitsIn(ALLOWED_FILE, probe)).toHaveLength(0);
    expect(logicalLines(probe).slice(-2)).toEqual([
      'The reservation is chosen by the site \\',
      'safe defaults apply otherwise.',
    ]);
    // Control at the boundary: THREE spaces is still a fence, so this is a cap
    // at three and not a ban on indentation. Without this the same green would
    // be produced by rejecting every indented fence.
    const three = ['   ```', 'srun --reservation \\', '  safe', '   ```'].join('\n');
    expect(reservationPairHitsIn(ALLOWED_FILE, three)).toHaveLength(1);
  });

  /**
   * (f) What `marker.length >= fence.length` BUYS, which no case pinned.
   *
   * The arm above pins the other direction — a SHORTER run is content, so the
   * block continues. Nothing asserted that a LONGER run closes, and changing
   * `>=` to `===` left the suite green. This case is the one that goes red.
   */
  it('a block opened with three backticks is closed by four, not left open', () => {
    const probe = [
      '```',
      'inside the block',
      '````',
      'The reservation is chosen by the site \\',
      'safe defaults apply otherwise.',
    ].join('\n');
    // With `>=` the four-backtick line closes the block, the prose is outside
    // it, and nothing joins. With `===` the block stays open, the prose is
    // block content, the continuation joins, and this is 1.
    expect(reservationPairHitsIn(ALLOWED_FILE, probe)).toHaveLength(0);
    expect(logicalLines(probe).slice(-2)).toEqual([
      'The reservation is chosen by the site \\',
      'safe defaults apply otherwise.',
    ]);
  });

  /**
   * (g) What the `.trim()` in the close rule BUYS, which no case pinned.
   *
   * CommonMark allows a closing fence to be followed by spaces or tabs, so the
   * rule trims before requiring emptiness. Dropping the trim — `after === ''`
   * — reads as a tidy-up and leaves the suite green: measured, 23 of 23 still
   * passed. It also brings back exactly the invented hit this pair exists to
   * prevent, because an ordinary trailing space left by an editor would stop
   * the line closing the block, and the prose below would become block content
   * and join.
   *
   * (d) pins the opposite direction — a close carrying actual TEXT does not
   * close — so between them the rule is pinned from both sides: trimmable
   * whitespace closes, text does not.
   */
  it('a close followed by trailing whitespace still closes the block', () => {
    const probe = [
      '```',
      'inside the block',
      '``` ',
      'The reservation is chosen by the site \\',
      'safe defaults apply otherwise.',
    ].join('\n');
    // As written the trailing space is trimmed, the line closes the block, the
    // prose is outside it and nothing joins. Without the trim the block stays
    // open, the prose is block content, the continuation joins, and this is 1.
    expect(reservationPairHitsIn(ALLOWED_FILE, probe)).toHaveLength(0);
    expect(logicalLines(probe).slice(-2)).toEqual([
      'The reservation is chosen by the site \\',
      'safe defaults apply otherwise.',
    ]);
    // A tab is trimmable too, and is the form an editor is most likely to
    // leave behind without showing it.
    const tabbed = probe.replace('``` ', '```\t');
    expect(reservationPairHitsIn(ALLOWED_FILE, tabbed)).toHaveLength(0);
    expect(logicalLines(tabbed).slice(-2)).toEqual([
      'The reservation is chosen by the site \\',
      'safe defaults apply otherwise.',
    ]);
  });

  it('an unterminated continuation does not swallow the rest of the file', () => {
    // A fence line flushes a pending join. Without that, one stray trailing
    // backslash would glue every following line into a single logical line,
    // and the arms would report one enormous hit or none at all.
    const text = ['```', 'srun --reservation \\', '```', 'safe harbour'].join('\n');
    expect(reservationPairHitsIn('references/worker_onboarding.md', text)).toHaveLength(0);
    expect(logicalLines(text)).toHaveLength(4);
  });

  it('the absence above is not the word having been deleted everywhere', () => {
    // A negative control on the negative assertion. `safe` must still occur in
    // worker_onboarding, because the attributed form uses it. If this goes red
    // alongside a green "does not present the bare name", the fix was a
    // deletion rather than a placeholder.
    expect(readRef('worker_onboarding.md')).toContain('`safe`');
  });
});
