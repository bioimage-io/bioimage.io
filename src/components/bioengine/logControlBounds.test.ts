import fs from 'fs';
import path from 'path';
import { LOG_TAIL_MIN, N_PREVIOUS_MIN, readCountInput } from './logControlBounds';

/**
 * The log controls cannot send a value that means two things.
 *
 * Two halves, because the defect had two halves. The arithmetic is unit
 * tested; the wiring is read out of the dialog's source, because the dialog
 * needs a live Hypha service to render and the thing that broke was which
 * expression the input's `onChange` called.
 */

const dialogSource = fs.readFileSync(
  path.join(__dirname, 'AppDeploymentsStatusDialog.tsx'),
  'utf8',
);

/**
 * The source with comments removed.
 *
 * Without this every arm below is satisfied by the comment that EXPLAINS the
 * defect: this file's own prose quotes `parseInt(e.target.value || '0', 10)`
 * and `Use -1 for all available logs`, so a grep for either would find it in
 * the explanation after the code had been reverted. Measured: deleting the
 * fix and keeping the comment left the naive arms green.
 */
const codeOnly = (src: string): string =>
  src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.replace(/\/\/.*$/, ''))
    .join('\n');

const dialog = codeOnly(dialogSource);

describe('the log-line count that is actually sent', () => {
  it('keeps the previous value for an empty box, rather than reading it as zero', () => {
    // THE DEFECT, exactly: `parseInt('' || '0', 10)` is 0, and 0 meant a
    // thousand lines on one worker and none on another.
    expect(readCountInput('', LOG_TAIL_MIN, 30)).toBe(30);
    expect(readCountInput('', N_PREVIOUS_MIN, 2)).toBe(2);
  });

  it('keeps the previous value for anything unparseable', () => {
    expect(readCountInput('abc', LOG_TAIL_MIN, 30)).toBe(30);
    expect(readCountInput('   ', LOG_TAIL_MIN, 7)).toBe(7);
  });

  it('refuses a typed zero and a typed negative, which `min` alone does not', () => {
    expect(readCountInput('0', LOG_TAIL_MIN, 30)).toBe(LOG_TAIL_MIN);
    expect(readCountInput('-1', LOG_TAIL_MIN, 30)).toBe(LOG_TAIL_MIN);
    expect(readCountInput('-9999', LOG_TAIL_MIN, 30)).toBe(LOG_TAIL_MIN);
  });

  it('passes an ordinary value through untouched', () => {
    expect(readCountInput('1', LOG_TAIL_MIN, 30)).toBe(1);
    expect(readCountInput('30', LOG_TAIL_MIN, 30)).toBe(30);
    expect(readCountInput('5000', LOG_TAIL_MIN, 30)).toBe(5000);
  });

  it('keeps -1 on previous-replicas, because -1 WORKS on that field', () => {
    // THIS ARM USED TO ASSERT THE OPPOSITE, and it was wrong. It read
    // `N_PREVIOUS_MIN === 0` and called 0 that field's "honest meaning: live
    // only". A review refuted both halves against the worker:
    //
    //  - `n_previous_replica: -1` takes `dead_replica_ids[::-1]`, i.e. every
    //    dead replica, and works. Flooring the field at 0 withdrew a working
    //    value, for a reason that belonged to `logs_tail`.
    //  - `n_previous_replica: 0` is not "live only" either: it reports the
    //    death_cause of every abnormally dead replica, without their logs.
    //
    // So the floors differ because the two FIELDS differ, which is the point
    // of their being separate constants, but the numbers are -1 and 1, not 0
    // and 1.
    expect(LOG_TAIL_MIN).toBe(1);
    expect(N_PREVIOUS_MIN).toBe(-1);
    expect(readCountInput('-1', N_PREVIOUS_MIN, 2)).toBe(-1);
    expect(readCountInput('0', N_PREVIOUS_MIN, 2)).toBe(0);
    // And -1 is still refused on the log field, where it is the broken value.
    expect(readCountInput('-1', LOG_TAIL_MIN, 30)).toBe(1);
  });

  it('refuses a value that overflows to Infinity rather than forwarding it', () => {
    // NOT `'Infinity'`, which is the one string that does NOT produce one:
    // `parseInt` reads leading digits and "Infinity" has none, so it gives
    // NaN. This arm was written with that input first, and a mutation test
    // caught it passing for the wrong reason: swapping `Number.isFinite` for
    // `Number.isNaN` left it green, because both refuse NaN.
    //
    // A long run of digits is what actually overflows. Measured:
    // `Number.parseInt('9'.repeat(400), 10)` is `Infinity`, which is
    // `isNaN: false` and `isFinite: false`, so `Number.isNaN` would forward
    // it to the worker as a log-line count. Reachable by pasting into the box.
    const overflowing = '9'.repeat(400);
    expect(Number.parseInt(overflowing, 10)).toBe(Infinity);
    expect(readCountInput(overflowing, LOG_TAIL_MIN, 30)).toBe(30);
  });
});

describe('the dialog routes both inputs through it', () => {
  it('does not turn an empty LOG box into zero any more', () => {
    // SCOPED TO THE TWO LOG INPUTS ON PURPOSE. The same
    // `parseInt(e.target.value || '0', 10)` shape is still on the four
    // scaling inputs in this dialog (num_replicas, min_replicas,
    // max_replicas, target), which is the same defect with different
    // consequences: those numbers set replica counts through deploy_app, and
    // whether 0 is legitimate differs per field. That is filed separately
    // rather than changed here, so a whole-file arm would be asserting a fix
    // this change does not make.
    expect(dialog).not.toMatch(/logsTail: parseInt\(/);
    expect(dialog).not.toMatch(/nPrevious: parseInt\(/);
  });

  it('reads each input with the floor that belongs to it', () => {
    expect(dialog).toMatch(/editLogControl\(name, 'logsTail', e\.target\.value, LOG_TAIL_MIN\)/);
    expect(dialog).toMatch(/editLogControl\(name, 'nPrevious', e\.target\.value, N_PREVIOUS_MIN\)/);
    // And the commit step is the thing that clamps, so the floor cannot be
    // bypassed by the draft layer that now sits in front of it.
    expect(dialog).toMatch(/readCountInput\(raw, min, current\)/);
  });

  it('lets a box be cleared, which is what the draft layer is for', () => {
    // Measured, not assumed: handing a controlled number input an unchanged
    // value makes React write the old number back, so the box refused to
    // clear. The draft holds the raw string and only the DISPLAY follows it.
    expect(dialog).toMatch(/countInputValue\(logDrafts\[name\]\?\.logsTail, cfg\.logsTail\)/);
    expect(dialog).toMatch(/countInputValue\(logDrafts\[name\]\?\.nPrevious, cfg\.nPrevious\)/);
    // The committed number only moves when the draft parses.
    expect(dialog).toMatch(/if \(shouldCommitDraft\(raw\)\)/);
    // Both boxes hand the display back on blur, or the clamp never shows.
    expect(dialog).toMatch(/onBlur=\{\(\) => commitLogControl\(name, 'logsTail'\)\}/);
    expect(dialog).toMatch(/onBlur=\{\(\) => commitLogControl\(name, 'nPrevious'\)\}/);
  });

  it('also clamps where the call leaves the browser, not only where the box is read', () => {
    // The input is one way into this state and not a guarantee about it.
    expect(dialog).toMatch(/logs_tail: Math\.max\(LOG_TAIL_MIN, cfg\.logsTail\)/);
    expect(dialog).toMatch(/n_previous_replica: Math\.max\(N_PREVIOUS_MIN, cfg\.nPrevious\)/);
  });

  it('declares the floors on the inputs as well, so the stepper agrees', () => {
    expect(dialog).toMatch(/min=\{LOG_TAIL_MIN\}/);
    expect(dialog).toMatch(/min=\{N_PREVIOUS_MIN\}/);
  });
});

describe('the helper text no longer recommends the broken value', () => {
  it('has stopped telling the reader to pass -1', () => {
    // It said "Use -1 for all available logs or all previous replicas", which
    // is the value that returned the OLDEST output, silently truncated, and
    // failed outright on a large log.
    expect(dialog).not.toMatch(/Use -1 for all available logs/);
  });

  it('says what the number does instead', () => {
    expect(dialog).toMatch(/Lines per replica\./);
  });

  it('says on screen what each field\u2019s lowest value DOES', () => {
    // The review's second clause: a floor that exists only as a `min`
    // attribute is not labelled. Each field now carries its own sentence, and
    // the previous-replicas one has to describe 0 and -1 correctly, because
    // the old text described 0 as "live replicas only", which the worker
    // refutes.
    expect(dialog).toMatch(/At least \{LOG_TAIL_MIN\}, counting back from the newest line\./);
    expect(dialog).toMatch(/0 asks for replicas that died unexpectedly and why, without their log/);
    expect(dialog).toMatch(/counts the ones stopped on purpose\./);
    expect(dialog).toMatch(/Use -1 for every\s*\n?\s*stopped replica, with logs\./);
    // The wording a review refuted must not come back: the dialog never showed
    // a cause, so "0 gives the reason" was false ON SCREEN.
    expect(dialog).not.toMatch(/0 gives the reason each stopped replica died/);
    // And the previous-replicas hint is reachable from its own box.
    expect(dialog).toMatch(/aria-describedby=\{`prev-replicas-hint-\$\{name\}`\}/);
    expect(dialog).toMatch(/id=\{`prev-replicas-hint-\$\{name\}`\}/);
  });

  it('ties the hint to the input it describes', () => {
    // A hint a screen reader cannot reach from the box is not a label.
    //
    // This arm deliberately does NOT pin the exact attribute text. It used to,
    // and that made adding a second described-by id a test failure rather than
    // an improvement: the arm was enforcing one spelling instead of testing the
    // relationship. The rendered check lives in
    // AppDeploymentsStatusDialog.logControls.test.tsx, which resolves the ids
    // against the real DOM and is the authority; this only asserts the box
    // references the hint at all.
    expect(dialog).toMatch(/aria-describedby=\{`log-lines-hint-/);
    expect(dialog).toMatch(/id=\{`log-lines-hint-\$\{name\}`\}/);
  });
});

/**
 * Every comment in a TS/TSX source, as one string.
 *
 * Scans REGIONS, because a comment's text is not reliably at the start of a
 * line: `{/* ... *\/}` opens a JSX comment, a block comment's middle lines
 * carry no marker, and a `//` can trail real code. Deliberately simple about
 * strings containing comment markers, because over-collecting makes the arm
 * that uses it STRICTER, never weaker, and the one thing it must not do is
 * collect ordinary code (see its own test).
 */
function commentRegions(src: string): string {
  const out: string[] = [];
  let inBlock = false;
  const lines = src.split('\n');
  for (const line of lines) {
    if (inBlock) {
      const end = line.indexOf('*/');
      out.push(end === -1 ? line : line.slice(0, end));
      if (end !== -1) inBlock = false;
      continue;
    }
    const block = line.indexOf('/*');
    const slash = line.indexOf('//');
    if (block !== -1 && (slash === -1 || block < slash)) {
      const end = line.indexOf('*/', block + 2);
      if (end === -1) {
        out.push(line.slice(block + 2));
        inBlock = true;
      } else {
        out.push(line.slice(block + 2, end));
      }
    } else if (slash !== -1) {
      out.push(line.slice(slash + 2));
    }
  }
  return out.join('\n');
}

describe('the comments read for someone who has only this repository', () => {
  it('points at the feature request without pasting an identifier', () => {
    // The comments above the two log inputs explain WHY the floor exists by
    // referring to the open feature request in prose. A reader with only this
    // repository in front of them can follow that; a bare tracker id from
    // somewhere else is noise to them, so the prose form is the one to keep.
    expect(dialogSource).toMatch(/an open feature request/);
  });

  it('pastes no opaque identifier into a comment', () => {
    // The REJECT half of the arm above, and the half that can catch a
    // regression the positive one cannot: prose survives an edit that also
    // drops an id in beside it. An 8-hex-digit token is an id from some
    // tracker, log or commit, and it means nothing to a reader who has only
    // this repository. This shape appears nowhere in the file today, so the
    // arm is able to fail rather than passing by construction.
    //
    // LINE-PREFIX MATCHING WAS NOT ENOUGH, and a review found the three holes:
    // a JSX comment opens with `{/*`, a block comment's continuation lines
    // need no leading `*` at all, and this file has such a comment. An id
    // pasted on any of those lines passed. So this scans REGIONS rather than
    // testing each line's first characters, and it is checked against those
    // exact cases below.
    expect(commentRegions(dialogSource)).not.toMatch(/\b[0-9a-f]{8}\b/);
  });

  it('the comment scanner reaches the places a line prefix misses', () => {
    // The arm above is only as good as this function, so the function is
    // tested rather than trusted. Each case is one of the three holes.
    const jsx = ['const a = 1;', '{/* 96b34abe */}', 'const b = 2;'].join('\n');
    expect(commentRegions(jsx)).toContain('96b34abe');

    const continuation = ['/* first line', '   96b34abe with no leading star', '*/'].join('\n');
    expect(commentRegions(continuation)).toContain('96b34abe');

    const trailing = ['const c = 3; // 96b34abe'].join('\n');
    expect(commentRegions(trailing)).toContain('96b34abe');

    // And it must not swallow CODE, or the arm would reject an ordinary hex
    // literal in a real expression and stop being about comments at all.
    expect(commentRegions('const colour = 0xdeadbeef;')).not.toContain('deadbeef');
  });
});
