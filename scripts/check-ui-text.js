#!/usr/bin/env node
/**
 * Fail when a string that renders to a user in the website UI contains an em
 * dash, or an en dash outside a compact numeric range.
 *
 * This replaces three paragraphs of prose in CLAUDE.md. The rule only ever
 * applied to user-visible strings -- code comments, JSDoc and console.* logs
 * are exempt -- and that exemption is exactly what makes grep useless as a
 * gate: measured 2026-12-07, `grep -rn` finds 264 em dashes under src/ and all
 * but a handful are in comments, so the grep is 260-odd false positives and
 * gets ignored. Parsing instead of grepping collapses it to the real surface,
 * because comments are not nodes in the AST.
 *
 * That number moves with every commit, and it is written down ONCE, here. It used
 * to stand in a second place too, the test that wires this script into the suite,
 * as 257 while this header said 255: two numbers for one measurement, differing,
 * both presented as measured. Re-measuring gave the 264 above and the test now
 * states the reason with no count at all.
 *
 *   node scripts/check-ui-text.js              # or: npm run check-ui-text
 *   node scripts/check-ui-text.js --self-test  # prove it can still go RED
 *
 * Exit 0 = every user-visible string is clean, and it says how many it read.
 * Exit 1 = at least one violation, listed with file:line.
 * Exit 2 = the check could not run (no TypeScript, or it matched no files),
 * which is deliberately NOT a pass.
 *
 * Run --self-test after touching the surface lists below. A scan that reports
 * clean proves nothing on its own: the self-test writes fixtures of dash-bearing
 * lines, some on a user-visible surface and some exempt, and fails unless exactly
 * the user-visible ones are caught. That is the only thing standing between this
 * check and the silent-green failure it exists to prevent.
 *
 * The counts are NOT repeated here. They were, as 24 lines, 14 flagged and 10
 * exempt, while the self-test next to the fixture asserted 28, 17 and 11: this
 * sentence had been describing a fixture that no longer existed for long enough
 * that a reader checking the two against each other would have trusted the wrong
 * one. The self-test asserts the exact totals beside the lines it counts, which is
 * the only copy that cannot drift.
 *
 * Escape hatches, for the cases where the character is the point: put
 * `// ui-text-check: allow` on the offending line, or `ui-text-check: disable`
 * anywhere in the file.
 */
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');

const EM_DASH = '—';
const EN_DASH = '–';

// Measured in this repo on 2026-11-04 -- these are the JSX attributes that
// actually carry user-visible copy here, by occurrence count:
// title 162, aria-label 87, placeholder 69, label 63, alt 34.
const VISIBLE_ATTRS = new Set([
  'title',
  'placeholder',
  'aria-label',
  'alt',
  'label',
  'aria-description',
  'aria-placeholder',
  'aria-valuetext',
  'aria-roledescription',
]);

// Calls whose string arguments are shown to the user. `alert` and `confirm`
// render directly; the setter shapes are the state variables this codebase
// renders as status and error copy (setUploadStatus 81, setKernelStatus 25,
// setTokenError 7, setStatusMessage 4, ... all measured 2026-11-04).
// `showToast` is this repository's toast: a local helper in
// src/components/bioengine/AppDiskCache.tsx that renders its argument as a
// transient notice. Toast copy is user-visible text by the rule's own wording, so
// it belongs here.
//
// Library-style `toast.error(...)` is NOT matched, and that is deliberate rather
// than an oversight. The property-access branch below reduces a callee to its
// LAST name, so `toast.error` and `console.error` both arrive as `error`, and
// adding that would flag every logged string in the codebase. There are 0
// `toast.*` call sites here, so matching it would buy nothing and cost the false
// positives the grep approach was abandoned for. If a real `toast.*` API is ever
// adopted, match on the object name instead of adding `error` to this set.
const VISIBLE_CALL_NAMES = new Set(['alert', 'confirm', 'showToast']);
// The `[A-Z]\w*` part is OPTIONAL, and that is the whole point of the `(?:…)?`. Requiring a
// capital letter before the suffix excluded the bare setters this repository uses most:
// `setError` (110 calls), `setStatus` (15) and `setErrors` (4) all tested false, so 36 calls
// passing a string literal of rendered copy were never read. `setErr` is still outside the
// shape on purpose; `setError` never was.
const VISIBLE_SETTER = /^set(?:[A-Z]\w*)?(Error|Errors|Message|Status|Warning|Notice|Info)$/;

// A walk that half-breaks -- a changed glob, an AST shape this TypeScript stopped
// recognising -- reads SOME files and almost no strings, and then reports clean. These
// floors turn that into exit 2 rather than a silent green. Measured 2026-12-07: 198
// files, 3,715 user-visible strings. Set well below that so ordinary churn does not
// trip them; if src/ genuinely shrinks this far, lower them deliberately.
//
// THIS FIGURE FELL BY THREE QUARTERS IN ONE DAY, AND BOTH REASONS ARE CORRECTIONS, not
// a walk that half-broke. Write them down, because that is the obvious reading. All
// four numbers below are the same tree, measured on 2026-12-07, so they are comparable;
// an earlier header said 15,298, which was a different tree (174 files, 2026-11-04) and
// is not part of this chain.
//   * 15,784 as the check first shipped. It counted a literal inside a JSX child
//     expression twice, once in the subtree read and once in the walk. Counting each
//     literal once gives 13,859.
//   * 13,859 still counted the newline and indentation BETWEEN two tags, which is a
//     JsxText node holding only whitespace. 10,240 of those 13,859, about three
//     quarters, were layout rather than copy. Not counting them gives 3,619.
//   * 3,715 is 3,619 plus 96, and the 96 are all copy that reaches the render from
//     inside a callback's body: a block-bodied `.map` whose `return` is the rendered
//     value, an IIFE, a local assigned and then returned. This check had stopped
//     reading those and now reads them again. Measured by running both versions of
//     this script against the SAME src/ tree: 3,619 then 3,715, 198 files either way,
//     so the 96 are a change in this script and not churn in src/. Nothing the earlier
//     version read is lost; the newer read set is a strict superset.
//     A `.js` file is parsed as JSX now too, which added nothing to the count, because
//     the three `.js` modules under src/ hold no JSX.
//
// RE-MEASURE THIS FIGURE WHEN YOU CHANGE WHAT THE WALK READS, and change the sentence
// above with it. This number and its explanation were both wrong once, and in the same
// direction: they described a read set the committed code did not have. A count beside
// the code it describes is exactly what the header below warns about, so it is the one
// number in this file that has to be re-derived from a run rather than reasoned about.
// The floor was re-derived from 3,715 rather than left where a number that was mostly
// whitespace had put it. It is deliberately not scaled down by the same factor: a floor
// exists to catch a walk that reads almost nothing, and 1,500 against 3,715 still lets
// src/ lose well over half its copy before a person has to look.
const MIN_FILES = 100;
const MIN_STRINGS = 1500;

let ts;
try {
  ts = require('typescript');
} catch (err) {
  console.error(`SKIP  cannot load typescript (${err.message}) -- the check did not run`);
  process.exit(2);
}

// Declared after the require above, because it reads `ts.SyntaxKind`. These are the
// operators whose RESULT is a boolean, so their operands are never rendered text.
// Concatenation (`+`) and the short-circuits (`&&`, `||`, `??`) are deliberately
// absent: each of those can yield the string that is rendered.
//
// THE TWO DIRECTIONS ARE NOT EQUALLY DANGEROUS, which is why every member has a fixture
// line and the four absent ones above have one too. Taking a member OUT only makes the
// walk read an operand it used to skip, so the worst case is a false positive somebody
// has to argue with. Putting one IN silently stops copy being read, which is a false
// negative nobody sees. The self-test covers both directions on purpose: removing any
// member fails it, and so does adding any of `+`, `&&`, `||` or `??`.
const COMPARISON_OPERATORS = new Set([
  ts.SyntaxKind.EqualsEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
  ts.SyntaxKind.InKeyword,
]);

function sourceFiles(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === '__tests__' || entry.name === '__mocks__') continue;
      sourceFiles(full, acc);
      // `.js` and `.jsx` are read too, not only TypeScript. The rule is about copy
      // that renders, not about which extension it was typed in, and src/ still holds
      // three plain-JavaScript modules (imgProcess.js, viewerControl.js, modelRun.js)
      // that a `.tsx`-only glob never parsed. Measured when this was widened: 195
      // files to 198, the user-visible string count UNCHANGED, and 0 new violations, so
      // it closes the gap without moving today's result. The count itself lives beside
      // MIN_STRINGS and is not repeated here. Re-measured after `.js` began
      // being parsed as JSX, which is when that claim could have stopped holding: those
      // three modules are utilities with no JSX and no status setters, so they really do
      // contribute no user-visible string. The point of reading them is the next `.js`
      // file somebody adds, which may well hold JSX.
      //
      // The ScriptKind test in `scan` decides how each extension is parsed, and it has
      // to. The TypeScript parser does read plain JavaScript, but a `.js` holding JSX
      // parsed as TypeScript yields nodes with no JSX in them and no error either,
      // which is a silent green. `.jsx` is covered the same way, and there are 0 of
      // those here today, which is exactly why that would have gone unnoticed.
    } else if (/\.[jt]sx?$/.test(entry.name) && !/\.(test|spec)\.[jt]sx?$/.test(entry.name)) {
      // A test may hold the banned character on purpose, to assert its absence.
      acc.push(full);
    }
  }
  return acc;
}

/**
 * The ways an em or en dash is written as an HTML entity.
 *
 * JSX decodes entities in text and in attribute strings, so `<p>a &mdash; b</p>` RENDERS an em
 * dash, but the AST node's raw `.text` holds the entity and the dash search missed it entirely.
 * That is the most natural way to type a dash on a keyboard without one, so it is the spelling a
 * future contributor is most likely to reach for.
 *
 * LEADING ZEROS ARE PART OF THE SPELLING. A numeric character reference may be zero-padded, and
 * the browser decodes `&#08212;` and `&#x02014;` to exactly the same character as the unpadded
 * form. Measured before this was allowed for: both exited 0, having been read and passed, so the
 * check said a file was clean while the page rendered an em dash. `0*` closes that without
 * widening the match to anything a browser would not decode.
 */
const DASH_ENTITIES = [
  [/&mdash;/gi, EM_DASH],
  [/&#0*8212;/g, EM_DASH],
  [/&#x0*2014;/gi, EM_DASH],
  [/&ndash;/gi, EN_DASH],
  [/&#0*8211;/g, EN_DASH],
  [/&#x0*2013;/gi, EN_DASH],
];

/** Replace entity spellings with the character they render as, so one search covers both. */
function decodeDashEntities(text) {
  let out = text;
  for (const [re, ch] of DASH_ENTITIES) out = out.replace(re, ch);
  return out;
}

/** The violations in one string of user-visible copy, or [] if it is clean. */
function offences(raw) {
  const text = decodeDashEntities(raw);
  const found = [];
  if (text.includes(EM_DASH)) found.push('em dash');
  if (text.includes(EN_DASH)) {
    // A bare en dash between numeric bounds in a compact label is allowed
    // (e.g. `5-95%`); in prose it is not. Strip the allowed shape, then look.
    const prose = text.replace(new RegExp(`(?<=\\d)${EN_DASH}(?=\\d)`, 'g'), '');
    if (prose.includes(EN_DASH)) found.push('en dash in prose');
  }
  return found;
}

/** The literal text of a string or template node, ignoring interpolations. */
function literalText(node) {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isTemplateExpression(node)) {
    return node.head.text + node.templateSpans.map(s => s.literal.text).join(' ');
  }
  return null;
}

function attrName(attr) {
  return attr.name ? attr.name.getText() : '';
}

/** Scan a directory tree. Returns every violation plus how much was READ. */
function scan(root, relativeTo) {
  const violations = [];
  let filesRead = 0;
  let stringsRead = 0;

  for (const file of sourceFiles(root)) {
    const text = fs.readFileSync(file, 'utf8');
    if (text.includes('ui-text-check: disable')) continue;
    filesRead += 1;

    const sf = ts.createSourceFile(
      file,
      text,
      ts.ScriptTarget.Latest,
      /* setParentNodes */ true,
      // `.js` MUST be parsed as JSX here. Under react-scripts, JSX in a `.js` file is
      // ordinary, and `.js` is the extension this repository actually has. Parsing it
      // as plain TS does not error: the parser produces nodes that hold no JSX, so a
      // `.js` file full of rendered copy reads as 0 user-visible strings and the file
      // is counted as read. Measured: a probe `.js` holding a dash in JSX text and in
      // a `title` gave 0 violations and "0 strings across 2 files", which is the
      // silent-green shape this check exists to prevent.
      /\.tsx$/.test(file)
        ? ts.ScriptKind.TSX
        : /\.jsx?$/.test(file)
          ? ts.ScriptKind.JSX
          : ts.ScriptKind.TS,
    );
    const lines = text.split('\n');
    const rel = path.relative(relativeTo, file);

    const report = (node, where, value) => {
      const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
      // The hatch is documented as going "on the line", but a JSX text node or a
      // template literal can SPAN lines, and the dash is then one or two lines
      // below where the node starts. Checking only the start line silently
      // ignored a correctly-placed hatch, leaving the file-wide `disable` as the
      // only escape that worked. Honour it anywhere in the node's own span.
      const { line: endLine } = sf.getLineAndCharacterOfPosition(node.getEnd());
      for (let i = line; i <= endLine; i += 1) {
        if ((lines[i] || '').includes('ui-text-check: allow')) return;
      }
      const kinds = offences(value);
      if (!kinds.length) return;
      violations.push({
        at: `${rel}:${line + 1}`,
        line: line + 1,
        where,
        kinds,
        sample: value.replace(/\s+/g, ' ').trim().slice(0, 90),
      });
    };

    /**
     * The name a call is matched on: the LAST identifier in its callee, so
     * `toast.error` and `console.error` both arrive as `error`, which is why
     * VISIBLE_CALL_NAMES must not contain `error`. Named rather than inlined because
     * the reduction is the subtle part and it reads once, here.
     */
    const calleeName = node => {
      const callee = node.expression;
      if (ts.isPropertyAccessExpression(callee)) return callee.name.getText(sf);
      if (ts.isIdentifier(callee)) return callee.getText(sf);
      return '';
    };
    const isVisibleCall = name => VISIBLE_CALL_NAMES.has(name) || VISIBLE_SETTER.test(name);

    /**
     * `console.anything(...)`, matched on the object. The leftmost name is used, so
     * `window.console.log` counts and a `toast.error` does not: the distinction the
     * `calleeName` reduction above cannot make.
     */
    const isConsoleCall = node => {
      const callee = node.expression;
      if (!ts.isPropertyAccessExpression(callee)) return false;
      // ANY segment of the object chain named `console`, not just the leftmost one.
      //
      // Walking to the leftmost identifier was the first cut and it got this wrong in
      // the one case the loop existed for: the leftmost segment of
      // `window.console.warn(...)` is `window`, so the answer was false and a console
      // log was reported as rendered copy. It also left the loop untestable, because
      // the only shape it changed the answer for was `console.foo.log(...)`, which
      // nothing writes. Measured: removing the loop entirely left the self-test green.
      //
      // The chain is walked from the object OUTWARDS, and the method name is
      // deliberately not considered. That is the same decision the call rule records:
      // matching the method cannot work, because `console.error` and a library's
      // `toast.error` are indistinguishable by that name. So `foo.console('a')`, where
      // `console` is the METHOD, is not a console call and stays flagged.
      let obj = callee.expression;
      for (;;) {
        if (ts.isIdentifier(obj)) return obj.getText(sf) === 'console';
        if (!ts.isPropertyAccessExpression(obj)) return false;
        if (obj.name.getText(sf) === 'console') return true;
        obj = obj.expression;
      }
    };

    /**
     * Read every literal inside a subtree already known to be user-visible.
     *
     * "Already known" is the whole load. Entered from a JSX child expression this
     * subtree is arbitrary code, not a string: it can hold a nested element, a
     * function body, a comparison. Reading EVERY literal in it reported literals
     * the rule exempts, and reported ones `walk` reports anyway a second time. The
     * stops below are what keeps "user-visible" meaning the surface list at the top
     * of this file rather than "lexically inside some JSX".
     *
     * `walk` recurses over every node in the file unconditionally, so anything
     * stopped here is still visited; it is just classified by `walk`'s rules
     * instead of inheriting visibility from an enclosing expression.
     */
    const readVisibleSubtree = (node, where) => {
      // A nested element: `walk` reads its JSX text and its allow-listed
      // attributes itself. Descending here read an allow-listed attribute a
      // SECOND time (measured: one nested `title` reported twice, once as
      // `title=` and once as `JSX child expression`) and left its non-visible
      // props, a `key` or a `data-*`, exposed to the same subtree read.
      //
      // A `JsxExpression` is NOT in this list, and must not be: `title={...}` hands
      // its initializer to this function AS a JsxExpression, so stopping at one
      // stopped every templated allow-listed attribute from being read at all.
      // Measured while writing this: the fixture's template-literal `placeholder`
      // went from caught to missed. The only other JsxExpression reachable from here
      // sits inside an element, which the stop below already covers.
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) {
        return;
      }
      // A CALL. Read its arguments and its callee like anything else, with exactly two
      // carve-outs. An earlier version read only function-valued arguments, and that was
      // wrong: it treated every helper as a sink, when most helpers pass their argument
      // straight through to what renders. Measured against real src/, 83 literals stopped
      // being read, among them the About page's feature cards (`{[...].map(...)}`), and a
      // copy of src/ with two em dashes planted in real copy reported "no banned dashes"
      // and exited 0. A false positive on `parseInt('12-34')` is harmless. Losing a page
      // of rendered copy is the failure this check exists to prevent. So: no general
      // call stop.
      if (ts.isCallExpression(node)) {
        // 1. A `console.*` call, matched on the OBJECT and not on the method. This is
        // the rule's own exemption written where the rule puts it ("code comments,
        // JSDoc and console.* logs are exempt"), rather than inferred from the
        // statement a literal happens to sit in. Matching the method name cannot work
        // here: the walk reduces a callee to its last name, so `console.error` and a
        // library `toast.error` are indistinguishable by that name.
        if (isConsoleCall(node)) return;
        // 2. A call the WALK reports itself. `{setError('a - b')}` as a JSX child was
        // read twice over: once here, as part of the enclosing expression, and once by
        // the walk's own call branch. The walk reads the arguments of every visible
        // call at any depth, so this subtree read must not.
        if (isVisibleCall(calleeName(node))) return;
      }
      // A comparison evaluates to a boolean. Its operands are never the rendered
      // text, so a dash in one of them renders to nobody.
      if (ts.isBinaryExpression(node) && COMPARISON_OPERATORS.has(node.operatorToken.kind)) {
        return;
      }
      // NOT STOPPED HERE, and the history is worth keeping because each of these was
      // tried, shipped and had to be taken back out:
      //
      // A GENERAL CALL STOP, in any form. Three were written and all three were wrong.
      // Stopping at every call hides ``{items.map(i => `${i} of ${n}`)}``. Stopping at a
      // block hides what a block-bodied callback RETURNS. Reading only function-valued
      // arguments hides every helper a literal is passed through, which measured as 83
      // literals of real copy, among them a whole page of feature cards, and left a
      // planted em dash in real copy reported as "no banned dashes". What survived is the
      // two carve-outs above: a `console.*` callee, which is the exemption the rule
      // itself states, and a call the walk reports, which is dedup.
      //
      // A CONDITIONAL, descending into the two branches only. `cond ? a : b` renders one
      // branch and the condition is not copy, so it looks right, but the only
      // dash-bearing conditions in practice are comparisons, which the stop above already
      // covers. Adding it made that stop untestable: with the condition skipped, removing
      // the comparison stop changed nothing the fixture could see. Two rules that cover
      // each other mean neither can be shown to work.
      const value = literalText(node);
      if (value !== null) {
        stringsRead += 1;
        report(node, where, value);
      }
      ts.forEachChild(node, child => readVisibleSubtree(child, where));
    };

    const walk = node => {
      if (node.kind === ts.SyntaxKind.JsxText) {
        // The newline and indentation between two tags is a JsxText node too, and it
        // was being counted as a user-visible string: adding two single-line elements
        // to the self-test fixture raised the count by four, two of them pure layout.
        // It inflates the number this check advertises and the floor derived from it,
        // and whitespace cannot carry a dash, so nothing is given up by not counting
        // it. Entity-only text (`&mdash;`) is NOT whitespace: `.text` holds the
        // entity, so it still counts and is still reported.
        if (!node.text.trim()) return;
        stringsRead += 1;
        report(node, 'JSX text', node.text);
      } else if (ts.isJsxAttribute(node) && VISIBLE_ATTRS.has(attrName(node)) && node.initializer) {
        readVisibleSubtree(node.initializer, `${attrName(node)}=`);
      } else if (
        ts.isJsxExpression(node) &&
        node.expression &&
        node.parent &&
        !ts.isJsxAttribute(node.parent)
      ) {
        // `{...}` as an element child: rendered copy.
        readVisibleSubtree(node.expression, 'JSX child expression');
      } else if (ts.isCallExpression(node)) {
        const name = calleeName(node);
        if (isVisibleCall(name)) {
          node.arguments.forEach(arg => readVisibleSubtree(arg, `${name}()`));
        }
      }
      ts.forEachChild(node, walk);
    };
    walk(sf);
  }

  return { violations, filesRead, stringsRead };
}

// ---------------------------------------------------------------------------
// --self-test: the fixture, and the discrimination it asserts.
//
// Every line below carries a banned dash. The ones ending `FLAGGED` sit on a
// user-visible surface and MUST be caught; the ones ending `exempt` do not and
// MUST NOT be. Keep the markers in the text: the assertion reads them.
// ---------------------------------------------------------------------------
const FIXTURE = `// A comment with an em dash ${EM_DASH} exempt
/** JSDoc with an em dash ${EM_DASH} exempt */
import React from 'react';

export function Control() {
  const [err, setErr] = React.useState('');
  const [uploadStatus, setUploadStatus] = React.useState('');
  console.log('console log with an em dash ${EM_DASH} exempt');
  const internal = 'plain variable with an em dash ${EM_DASH} exempt';
  setUploadStatus('status copy with an em dash ${EM_DASH} FLAGGED');
  setErr('setter name off the allowlist, em dash ${EM_DASH} exempt');
  setError('bare setter, no capital before the suffix, em dash ${EM_DASH} FLAGGED');
  setStatus('bare setter, em dash ${EM_DASH} FLAGGED');
  alert('alert copy with an em dash ${EM_DASH} FLAGGED');
  showToast('toast copy with an em dash ${EM_DASH} FLAGGED');
  setError(formatError('visible setter, argument wrapped in a helper, em dash ${EM_DASH} FLAGGED', err));
  alert(String('visible call, argument wrapped in a helper, em dash ${EM_DASH} FLAGGED'));
  console.error('console.error, not just console.log, em dash ${EM_DASH} exempt');
  return (
    <div data-x="attr off the allowlist, em dash ${EM_DASH} exempt">
      <p>JSX text with an em dash ${EM_DASH} FLAGGED</p>
      <p>entity-encoded em dash &mdash; renders as one, FLAGGED</p>
      <p>numeric entity em dash &#8212; renders as one, FLAGGED</p>
      <span title="entity in an attribute &#x2014; renders as one, FLAGGED" />
      <p>entity-encoded en dash &ndash; in prose, FLAGGED</p>
      <p>zero-padded numeric em dash &#08212; renders as one, FLAGGED</p>
      <p>zero-padded hex em dash &#x02014; renders as one, FLAGGED</p>
      <p>JSX text with an en dash ${EN_DASH} in prose, FLAGGED</p>
      <p>Compact numeric range 5${EN_DASH}95% is allowed, exempt</p>
      <p>An unrelated entity &nbsp; is not a dash, exempt</p>
      <span title="title attr with an em dash ${EM_DASH} FLAGGED" />
      <span aria-label="aria-label en dash ${EN_DASH} in prose, FLAGGED" />
      <span placeholder={\`template placeholder em dash ${EM_DASH} FLAGGED \${internal}\`} />
      <div>{'JSX child literal with an em dash ${EM_DASH} FLAGGED'}</div>
      <div>{'escape hatch, em dash ${EM_DASH} exempt'}</div> {/* ui-text-check: allow */}
      <ul>{[1].map(i => <li key="nested-prop-em-dash${EM_DASH}exempt">{i}</li>)}</ul>
      <span title="allow-listed line, em dash ${EM_DASH} exempt" /> {/* ui-text-check: allow */}
      <ul>{[1].map(i => { console.log('log in a block inside rendered copy, em dash ${EM_DASH} exempt'); return i; })}</ul>
      <ul>{[1].map(i => { return \`returned from a block-bodied arrow, em dash ${EM_DASH} FLAGGED \${i}\`; })}</ul>
      <ul>{[1].map(function (i) { return 'returned from a block-bodied function, em dash ${EM_DASH} FLAGGED'; })}</ul>
      <ul>{[1].map(i => { if (i) { return 'returned from a nested block, em dash ${EM_DASH} FLAGGED'; } return i; })}</ul>
      <ul>{[1].map(i => { const copy = 'reaches the render through a local, em dash ${EM_DASH} FLAGGED'; return copy; })}</ul>
      <ul>{[1].map(i => parseInt('12${EM_DASH}34', 10))}</ul>{/* a parse input, not copy: FLAGGED anyway, see the call rule */}
      <div>{internal && <>{'inside a fragment, em dash ${EM_DASH} FLAGGED'}</>}</div>
      <div>{'in-operator operand, em dash ${EM_DASH} exempt' in window ? 'a' : 'b'}</div>
      <div>{internal === 'comparison operand, em dash ${EM_DASH} exempt' ? 'a' : 'b'}</div>
      <ul>{[1].map(i => \`template returned from map, en dash ${EN_DASH} in prose, FLAGGED \${i}\`)}</ul>
      <ul>{[1].map(i => (
        <li key={i} title="nested allow-listed attr in rendered copy, em dash ${EM_DASH} FLAGGED">{i}</li>
      ))}</ul>
      <ul>{[1].map(i => <li key={i}>nested JSX text in rendered copy, em dash ${EM_DASH} FLAGGED</li>)}</ul>
      <div>{internal && <span title="short-circuit nested attr, em dash ${EM_DASH} FLAGGED" />}</div>
      <div>{internal && <p>{setError('setter inside a nested element, em dash ${EM_DASH} FLAGGED')}</p>}</div>
      <div>{'a receiver literal, em dash ${EM_DASH} FLAGGED'.toUpperCase()}</div>
      <div>{['an array callee, em dash ${EM_DASH} FLAGGED', 'b'].join(', ')}</div>
      <div>{t('a helper argument, em dash ${EM_DASH} FLAGGED')}</div>
      <div>{String(internal || 'wrapped in a call nobody renders, em dash ${EM_DASH} FLAGGED')}</div>
      <div>{\`a template receiver, em dash ${EM_DASH} FLAGGED \${internal}\`.trim()}</div>
      <ul>{['an array callee into map, em dash ${EM_DASH} FLAGGED'].map(sx => <li key={sx}>{sx}</li>)}</ul>
      <ul>{[1].map(i => console.error('a log in a concise arrow body, em dash ${EM_DASH} exempt') || i)}</ul>
      <ul>{[1].map(i => window.console.warn('a console log reached through window, em dash ${EM_DASH} exempt') || i)}</ul>
      <ul>{[1].map(i => logger.console('console as the METHOD name, em dash ${EM_DASH} FLAGGED') || i)}</ul>
      <ul>{[1].map(i => window.toast.error('a property chain that is NOT console, em dash ${EM_DASH} FLAGGED') || i)}</ul>
      <div>{internal && 'a logical-and operand, em dash ${EM_DASH} FLAGGED'}</div>
      <div>{'a concatenated operand, em dash ${EM_DASH} FLAGGED' + internal}</div>
      <div>{internal ?? 'a nullish-coalescing operand, em dash ${EM_DASH} FLAGGED'}</div>
      <div>{internal || 'a logical-or operand, em dash ${EM_DASH} FLAGGED'}</div>
      <div>{internal !== 'a strict-inequality operand, em dash ${EM_DASH} exempt' ? 'a' : 'b'}</div>
      <div>{internal == 'a loose-equality operand, em dash ${EM_DASH} exempt' ? 'a' : 'b'}</div>
      <div>{internal != 'a loose-inequality operand, em dash ${EM_DASH} exempt' ? 'a' : 'b'}</div>
      <div>{internal < 'a less-than operand, em dash ${EM_DASH} exempt' ? 'a' : 'b'}</div>
      <div>{internal <= 'a less-or-equal operand, em dash ${EM_DASH} exempt' ? 'a' : 'b'}</div>
      <div>{internal > 'a greater-than operand, em dash ${EM_DASH} exempt' ? 'a' : 'b'}</div>
      <div>{internal >= 'a greater-or-equal operand, em dash ${EM_DASH} exempt' ? 'a' : 'b'}</div>
      <p>{err}</p><p>{uploadStatus}</p>
    </div>
  );
}
`;

// A test file may hold the character on purpose, to assert its absence.
const FIXTURE_TEST = `it('a test file may hold an em dash ${EM_DASH} exempt', () => {
  expect('${EM_DASH}').toBe('${EM_DASH}');
});
`;

// `sourceFiles` skips a `__tests__` or `__mocks__` DIRECTORY whole, which is a
// separate exclusion from the `.test.tsx` / `.spec.tsx` filename filter above: a
// helper or a mock component inside one is not named `*.test.tsx`, so only the
// directory check keeps it out. That check had no fixture behind it. Measured
// 2026-12-07: replacing its condition with `false` left every assertion green and
// the suite reported 32 of 32 passed, so the exclusion could be deleted outright
// without the self-test noticing.
//
// This file is planted in BOTH directories, under a name the filename filter does
// not match, and carries a violation that would be FLAGGED on sight. Reading
// either directory therefore shows up twice over: as an extra violation nothing
// expects, and as a file count above 1.
const FIXTURE_EXCLUDED_DIR = `export const Helper = () => (
  <span title="a helper in an excluded directory, em dash ${EM_DASH} would be caught if read" />
);
`;
const EXCLUDED_DIRS = ['__tests__', '__mocks__'];

// Plain JavaScript, and a plain-JavaScript test beside it. Without these two the
// extension glob could be narrowed back to `.tsx?` and nothing would go red: the
// fixture above is a single `.tsx` file, so the whole `.js` surface was asserted by
// no check at all. The `.jsx` variant is covered by the same glob and the same
// `.(test|spec)` exclusion; it is not planted here because this repository has no
// `.jsx` file to be wrong about.
const FIXTURE_JS = `// A .js comment with an em dash ${EM_DASH}, exempt
import React from 'react';
export function LegacyStatus({ setStatusMessage }) {
  console.log('a .js console log with an em dash ${EM_DASH}, exempt');
  setStatusMessage('status copy from a .js module, em dash ${EM_DASH} FLAGGED');
  return (
    <div>
      <p>JSX text in a .js file, em dash ${EM_DASH} FLAGGED</p>
      <span title="title attr in a .js file, em dash ${EM_DASH} FLAGGED" />
    </div>
  );
}
`;
const FIXTURE_JS_TEST = `it('a .test.js file may hold an em dash ${EM_DASH}', () => {
  expect('${EM_DASH}').toBe('${EM_DASH}');
});
`;
// The number of user-visible literals the fixture above holds, counted once each.
// Asserted exactly, because a counter that reads the same literal twice is the one
// failure a floor cannot see, and MIN_STRINGS below is derived from this counter.
// Verified with the counter instrumented to key on node position: 69 increments,
// 69 distinct nodes, so this is one-per-literal and not a coincidence of totals.
const EXPECTED_FIXTURE_STRINGS = 69;

function selfTest() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ui-text-selftest-'));
  const src = path.join(dir, 'src');
  fs.mkdirSync(src);
  fs.writeFileSync(path.join(src, 'Control.tsx'), FIXTURE);
  fs.writeFileSync(path.join(src, 'Control.test.tsx'), FIXTURE_TEST);
  fs.writeFileSync(path.join(src, 'legacy.js'), FIXTURE_JS);
  fs.writeFileSync(path.join(src, 'legacy.test.js'), FIXTURE_JS_TEST);
  for (const name of EXCLUDED_DIRS) {
    fs.mkdirSync(path.join(src, name));
    fs.writeFileSync(path.join(src, name, 'Helper.tsx'), FIXTURE_EXCLUDED_DIR);
  }

  let pass = 0;
  let fail = 0;
  const say = (ok, what) => {
    if (ok) pass += 1;
    else fail += 1;
    console.log(`${ok ? 'ok  ' : 'FAIL'}  ${what}`);
  };

  const { violations, filesRead, stringsRead } = scan(src, src);

  /**
   * Assert every marked line of ONE fixture file, and report its two counts.
   *
   * Scoped per file, which is load-bearing twice over: line numbers are only
   * meaningful against the file they were written in, and a violation in another
   * fixture that happened to land on the same line number would otherwise satisfy an
   * assertion about this one.
   */
  const assertFixture = (text, rel) => {
    const reported = violations.filter(v => v.at.startsWith(`${rel}:`));
    const flaggedLines = new Set(reported.map(v => v.line));
    let expectFlagged = 0;
    let expectExempt = 0;
    text.split('\n').forEach((line, i) => {
      const n = i + 1;
      // ENUMERATE BY THE MARKER, NOT BY WHETHER WE CAN SEE A DASH.
      //
      // This filter used to be `if (!/[—–]/.test(decodeDashEntities(line))) return;`, which
      // took its list of cases from `decodeDashEntities`, the function under test.
      // Measured: removing zero-padding support from DASH_ENTITIES then made the fixture's
      // own scanner blind to the two zero-padded lines as well, so they dropped out of the
      // enumeration, `expectFlagged` fell back to its previous value, every assertion
      // passed and the suite reported 28 of 28. A self-test whose denominator comes from
      // the code it is checking cannot fail for the one reason it exists.
      //
      // The markers are written by hand in the fixture and no production code reads them, so
      // keying on them makes the count independent. A line with neither marker is structure
      // (`return (`, a closing tag) and is skipped.
      if (!/FLAGGED|exempt/.test(line)) return;
      if (/FLAGGED/.test(line)) {
        expectFlagged += 1;
        say(flaggedLines.has(n), `${rel}:${n} is caught: ${line.trim().slice(0, 58)}`);
      } else {
        expectExempt += 1;
        say(!flaggedLines.has(n), `${rel}:${n} is exempt: ${line.trim().slice(0, 58)}`);
      }
    });
    say(
      reported.length === expectFlagged,
      `${rel}: no violation beyond the expected ${expectFlagged} (saw ${reported.length})`,
    );
    return { expectFlagged, expectExempt };
  };

  // Both fixtures go through the same enumeration. The `.js` one used to be asserted
  // by hand, as one violation at one computed line, which is how a `.js` file holding
  // JSX could read as 0 user-visible strings without anything going red.
  const tsx = assertFixture(FIXTURE, 'Control.tsx');
  const js = assertFixture(FIXTURE_JS, 'legacy.js');

  say(
    tsx.expectFlagged === 42,
    `the .tsx fixture still carries 42 must-be-flagged lines (saw ${tsx.expectFlagged})`,
  );
  say(
    tsx.expectExempt === 24,
    `the .tsx fixture still carries 24 exempt lines (saw ${tsx.expectExempt})`,
  );
  say(
    js.expectFlagged === 3,
    `the .js fixture still carries 3 must-be-flagged lines (saw ${js.expectFlagged})`,
  );
  say(
    js.expectExempt === 2,
    `the .js fixture still carries 2 exempt lines (saw ${js.expectExempt})`,
  );
  say(
    !violations.some(v => v.at.startsWith('legacy.test.js:')),
    'legacy.test.js is excluded by extension, as Control.test.tsx is',
  );

  // The total as well as the per-file counts, so a violation reported from a file
  // neither of them looks at still fails something.
  const expectTotal = tsx.expectFlagged + js.expectFlagged;
  say(
    violations.length === expectTotal,
    `${expectTotal} violations in total across both fixtures (saw ${violations.length})`,
  );
  // One literal, one report. A literal inside a JSX child expression used to be read
  // by the subtree reader AND by `walk`, so a nested allow-listed attribute arrived
  // twice. `violations.length === expectFlagged` above notices that only as a count;
  // this names it, and fails even if a fixture line were ever added that happens to
  // absorb the extra.
  const timesReported = new Map();
  violations.forEach(v => {
    const key = `${v.at}|${v.sample}`;
    timesReported.set(key, (timesReported.get(key) || 0) + 1);
  });
  const repeated = [...timesReported.entries()].filter(([, n]) => n > 1);
  say(
    repeated.length === 0,
    `no literal is reported more than once (saw ${repeated.length} reported twice or more` +
      `${repeated.length ? `: ${repeated[0][0].slice(0, 70)}` : ''})`,
  );

  // An EXACT count, not a floor, and the only assertion that can see the counter
  // double-counting a literal it still reports once. Measured by hand against the
  // fixture; re-measure it when the fixture changes, and do not settle a mismatch by
  // copying in whatever the run printed without reading WHY it moved.
  say(
    stringsRead === EXPECTED_FIXTURE_STRINGS,
    `every user-visible literal in the fixture is counted once: expected ` +
      `${EXPECTED_FIXTURE_STRINGS} (saw ${stringsRead})`,
  );

  for (const name of EXCLUDED_DIRS) {
    const found = violations.filter(v => v.at.startsWith(`${name}${path.sep}`));
    say(
      found.length === 0,
      `src/${name}/ was skipped whole, so the violation planted in it is not reported ` +
        `(saw ${found.length})`,
    );
  }
  say(
    filesRead === 2,
    `the two test files and both excluded directories were skipped, so 2 files were read ` +
      `(saw ${filesRead})`,
  );

  fs.rmSync(dir, { recursive: true, force: true });

  console.log(`\n${pass} passed, ${fail} failed, ${pass + fail} checks ran`);
  process.exit(fail ? 1 : 0);
}

if (process.argv.includes('--self-test')) selfTest();

const { violations, filesRead, stringsRead } = scan(path.join(ROOT, 'src'), ROOT);

// Floors, not just "greater than zero": a walk that half-breaks -- a changed glob, an AST
// shape this TypeScript stopped recognising -- reads SOME files and almost no strings, and
// then reports clean. MIN_FILES / MIN_STRINGS are declared at the top of this file.
if (filesRead < MIN_FILES || stringsRead < MIN_STRINGS) {
  console.error(
    `SKIP  read ${filesRead} file(s) and ${stringsRead} user-visible string(s) under src/, ` +
      `expected at least ${MIN_FILES} and ${MIN_STRINGS} -- the scan did not cover the ` +
      'tree it reports on, so it proves nothing. This is not a pass.',
  );
  process.exit(2);
}

if (violations.length) {
  for (const v of violations) {
    console.error(`FAIL  ${v.at}  [${v.where}] ${v.kinds.join(', ')}: ${v.sample}`);
  }
  console.error(
    `\n${violations.length} violation(s) in ${stringsRead} user-visible string(s) across ` +
      `${filesRead} file(s). Rewrite with a period, comma, colon or parentheses; use "to" for ` +
      'a range in a sentence. If the character is the point, add `// ui-text-check: allow`.',
  );
  process.exit(1);
}

console.log(
  `ok    ${stringsRead} user-visible string(s) across ${filesRead} file(s), no banned dashes`,
);
process.exit(0);
