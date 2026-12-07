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
 * Why a guard at all, for a two-line documentation change: the row this comes
 * from exists because a previous pass asserted these pages were "already
 * placeholders" after checking SKILL.md and not the reference pages. An absence
 * nobody re-checks comes back.
 */
import fs from 'fs';
import path from 'path';

const SKILL_DIR = path.join(__dirname, '../../../public/skills/bioengine/references');
const read = (name: string) => fs.readFileSync(path.join(SKILL_DIR, name), 'utf8');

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

describe('the published skill does not teach one site\'s reservation name as a generic value', () => {
  // PREMISE FIRST. Every assertion below is about a string being absent, and a
  // moved, renamed or truncated file makes all of them pass while measuring
  // nothing. A sibling guard on another row had exactly this hole: its mutant
  // renamed a heading, left the file 162 KB long, and SURVIVED.
  it.each(PAGES)('%s exists and is substantial, so an absence below means something', (page) => {
    const text = read(page);
    expect(text.length).toBeGreaterThan(5000);
    expect(text).toContain('--further-slurm-args');
  });

  it.each(PAGES)('%s does not present the bare concrete reservation name', (page) => {
    expect(read(page)).not.toContain(BARE);
  });

  it.each(PAGES)('%s still makes the tokenisation point with a flag-shaped value', (page) => {
    const line = lineContaining(read(page), TOKENISATION_LINE[page]);
    // The point this line exists to make is that a value which merely LOOKS
    // like a flag is a separate token and exits 2. That depends only on the
    // token starting with `--`, so the placeholder carries it unchanged. If
    // this assertion ever has to be relaxed, the sentence has lost its point
    // and needs rewriting, not a weaker regex.
    expect(line).toContain(PLACEHOLDER);
    expect(line).toContain(`--further-slurm-args=${PLACEHOLDER}`);
  });

  it('worker_onboarding keeps the site-attributed occurrence, which is the CORRECT form', () => {
    const text = read('worker_onboarding.md');
    // Asserting presence, not just absence: without this the suite would be
    // satisfied by deleting every mention of the site, which is the opposite
    // of what the page needs.
    expect(text).toContain('reservation=<name>` (on Berzelius, `safe`)');
    expect(text).toContain('Berzelius');
  });

  it('the absence above is not the word having been deleted everywhere', () => {
    // A negative control on the negative assertion. `safe` must still occur in
    // worker_onboarding, because the attributed form uses it. If this goes red
    // alongside a green "does not present the bare name", the fix was a
    // deletion rather than a placeholder.
    expect(read('worker_onboarding.md')).toContain('`safe`');
  });
});
