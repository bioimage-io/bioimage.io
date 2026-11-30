#!/usr/bin/env python3
"""Every served documentation directory must resolve `_sidebar.md` to a file that exists.

    python3 scripts/check_doc_sidebars.py          # check the repository's docs tree
    python3 scripts/check_doc_sidebars.py --self-test

WHAT IT CHECKS, AND WHY A STATUS CODE CANNOT. `docs/index.html` sets `loadSidebar: true`, so
docsify asks for `_sidebar.md` NEXT TO the page being read: `/docs/#/guides/developers-guide` asks
for `/docs/guides/_sidebar.md`. The repository carries exactly one sidebar, at the top, so every
page below the top asked for a file that does not exist. Measured in a browser: 5 of 6 served
routes made such a request, and the deepest made two of them.

A reader never lost the sidebar, because docsify falls back to the top-level file after the failed
request, so the cost is a wasted round trip per page load and a console of errors that hides real
ones. That is worth keeping fixed rather than worth a redesign, which is why this check is small
and offline.

It is offline on purpose. Asking the live host is the obvious check and it cannot answer: a request
for a missing path there returns the single-page app's index, and the status code alone does not
distinguish that from a file. This reads the repository instead, and resolves a sidebar request the
way docsify actually does, which is the opposite of the obvious order: docsify rewrites the path
through the `alias` table FIRST, repeatedly, and never asks whether the original file exists. A
reviewer measured that, in the deployed `docsify.min.js` and in a browser: adding
`docs/guides/_sidebar.md` next to a matching alias changes nothing, the browser still fetches
`/docs/_sidebar.md`. So a per-directory sidebar is SHADOWED, and this check reports that as a
failure rather than as an alternative, because the next person to add one would otherwise watch it
be ignored with nothing saying why.

WHAT IT CANNOT CHECK, said plainly: whether docsify's own alias matching agrees with Python's
regular expressions in every corner. The patterns used here are anchored and simple, and the
behaviour was confirmed in a browser for all six served routes, which is the evidence that matters.
This check keeps that from silently regressing.
"""
import argparse
import re
import sys
import tempfile
from pathlib import Path

SIDEBAR = "_sidebar.md"
# `alias: { '<pattern>': '<target>', ... }` inside docs/index.html. Both quote styles, because a
# sibling checker in this repository was measured passing one and dropping the other.
ALIAS_ENTRY = re.compile(r"""['"](/[^'"]*)['"]\s*:\s*['"]([^'"]+)['"]""")


def alias_table(index_html: Path) -> list:
    """The alias patterns and their targets, in file order, which is the order docsify tries."""
    body = index_html.read_text(encoding="utf-8")
    start = body.find("alias:")
    if start == -1:
        return []
    # Up to the closing brace of the alias object. Good enough because the table is a flat object
    # of string pairs, and a malformed table shows up as a missing entry rather than as a pass.
    end = body.find("}", start)
    return ALIAS_ENTRY.findall(body[start:end if end != -1 else len(body)])


def served_dirs(docs: Path) -> list:
    """Directories holding a page a reader can route to, which is any markdown file."""
    out = set()
    for md in docs.rglob("*.md"):
        if "node_modules" in md.parts:
            continue
        out.add(md.parent)
    return sorted(out)


def resolves(request: str, docs: Path, aliases: list) -> str:
    """How `request` (a path like /guides/_sidebar.md, relative to docs/) is answered.

    ALIAS FIRST, AND REPEATEDLY, which is what docsify's `getAlias` does: it tests
    `new RegExp('^' + key + '$')` against the path and, on a match, REPLACES the path and starts
    again, so a rewritten path can match another alias. Only a path no alias matches is fetched.

    Two reviews shaped this function and both found it claiming more than it did.
    - The first version tried the directory's own file first and the alias second, the intuitive
      order and the wrong one: with `docs/guides/_sidebar.md` present AND a matching alias, the
      browser fetches the alias target and never the file. That file is SHADOWED, and this
      reports it, because whoever added it is editing something nothing reads.
    - The second version put the alias first and then RETURNED on the first match while the
      docstring promised chaining. A reviewer measured the false green: with
      `'/.*/_sidebar.md': '/x.md'` and `'/x.md': '/_missing.md'`, and `docs/x.md` present, it said
      `ok ... -> /x.md` while the browser asked for `/docs/_missing.md` and got a 404. The chain
      is followed now, and the FINAL path is the one checked.
    """
    original = request
    path = request
    shadowed = False
    seen = {path}
    for _ in range(len(aliases) + 4):
        match = next(((p, t) for p, t in aliases if re.fullmatch(p, path)), None)
        if match is None:
            break
        pattern, target = match
        # A FILE AT THE PATH THAT WAS ASKED FOR, which an alias then redirects away from, is never
        # fetched: that is the case worth reporting, because somebody put a sidebar in a directory
        # and nothing reads it. Only the FIRST hop counts. A file sitting at an intermediate hop of
        # a deliberate chain is incidental, and counting it made a sound two-alias chain fail.
        if path == original and (docs / path.lstrip("/")).is_file():
            shadowed = True
        if target.startswith("http"):
            return f"REMOTE via {pattern}"
        # A lambda, not the target string: `re.sub` would read a backslash or a `\g` in the
        # replacement as a reference into the match.
        rewritten = re.sub(pattern, lambda _m, t=target: t, path)
        if rewritten == path:
            break                      # docsify's own guard: a rewrite that changes nothing stops
        if rewritten in seen:
            return f"ALIAS CYCLE: {original} returns to {rewritten}"
        seen.add(rewritten)
        path = rewritten
    else:
        return f"ALIAS CHAIN TOO LONG from {original}"

    if not (docs / path.lstrip("/")).is_file():
        if path != original:
            return f"BROKEN CHAIN {original} -> {path} (no such file)"
        return "NOTHING"
    if path != original:
        if shadowed:
            return f"SHADOWED {original} exists but the alias sends the request to {path}"
        return f"alias -> {path}"
    return f"file {path}"


def check(docs: Path) -> int:
    index_html = docs / "index.html"
    if not index_html.is_file():
        print(f"FAIL {index_html} does not exist")
        return 1
    aliases = alias_table(index_html)
    print(f"alias patterns read from {index_html.name}: {len(aliases)}")
    if not aliases:
        print("FAIL no alias table could be read, so no nested sidebar can resolve")
        return 1

    failures = 0
    dirs = served_dirs(docs)
    for d in dirs:
        rel = d.relative_to(docs).as_posix()
        request = "/" + SIDEBAR if rel == "." else f"/{rel}/{SIDEBAR}"
        answer = resolves(request, docs, aliases)
        ok = answer.startswith("file ") or answer.startswith("alias ")
        failures += 0 if ok else 1
        print(f"{'ok  ' if ok else 'FAIL'} {request:<58} {answer}")

    print(f"\n{len(dirs)} served director(y|ies), {failures} that cannot resolve {SIDEBAR}")
    return 1 if failures else 0


def self_test() -> int:
    """Each arm must go red for its own fault, and green when that fault is absent."""
    arms = 0
    failures = 0

    def arm(name: str, files: dict, want_rc: int):
        nonlocal arms, failures
        arms += 1
        with tempfile.TemporaryDirectory() as tmp:
            docs = Path(tmp) / "docs"
            for rel, body in files.items():
                p = docs / rel
                p.parent.mkdir(parents=True, exist_ok=True)
                p.write_text(body, encoding="utf-8")
            rc = check(docs)
        ok = rc == want_rc
        failures += 0 if ok else 1
        print(f"--- {'ok  ' if ok else 'FAIL'} {name}: rc={rc}, wanted {want_rc}\n")

    covered = """<html><script>window.$docsify = { loadSidebar: true, alias: {
      '/.*/_sidebar.md': '/_sidebar.md',
      '/.*/.*/_sidebar.md': '/_sidebar.md'
    } };</script></html>"""
    uncovered = """<html><script>window.$docsify = { loadSidebar: true, alias: {
      '/somewhere': 'https://example.org/x.md'
    } };</script></html>"""

    tree = {
        "index.html": covered,
        "_sidebar.md": "* [Home](/README.md)\n",
        "README.md": "# top\n",
        "guides/user-guide.md": "# guide\n",
        "guides/deep/README.md": "# deeper\n",
    }
    arm("a nested page resolves through the alias", tree, 0)

    arm("WITHOUT the alias, the nested pages fail",
        {**tree, "index.html": uncovered}, 1)

    # ONE PATTERN COVERS ANY DEPTH, and this arm exists because I assumed the opposite. The fix
    # was written with a second `/.*/.*/_sidebar.md` entry for the directory two levels down; this
    # arm was written to prove that entry load-bearing and instead proved it dead, because `.*`
    # crosses slashes. The second entry was removed and the arm now asserts what is true, over a
    # tree that contains `guides/deep/README.md`.
    one_pattern = """<html><script>window.$docsify = { loadSidebar: true, alias: {
      '/.*/_sidebar.md': '/_sidebar.md'
    } };</script></html>"""
    arm("one pattern resolves a directory two levels down as well",
        {**tree, "index.html": one_pattern}, 0)

    # AN ALIAS WHOSE TARGET IS NOT THERE must be reported. This arm was VACUOUS in the first
    # version: its tree omitted the root `_sidebar.md`, so the ROOT request resolved to NOTHING and
    # the arm went red for that reason whatever the target check did. A reviewer proved it by
    # replacing the target-exists test with `if True:` and watching all five arms stay green. The
    # tree below carries the root sidebar, so a missing alias TARGET is the only fault in it.
    broken_target = covered.replace("'/_sidebar.md'", "'/_sidebarx.md'")
    arm("an alias whose target does not exist is a failure",
        {**tree, "index.html": broken_target}, 1)

    # THE CHAIN THE REVIEWER MEASURED A FALSE GREEN ON. One alias sends the request to a file
    # that exists, and a second alias sends THAT path somewhere that does not. docsify follows
    # both, so the reader gets a 404; the checker used to stop at the first hop and report ok.
    chained_broken = """<html><script>window.$docsify = { loadSidebar: true, alias: {
      '/.*/_sidebar.md': '/x.md',
      '/x.md': '/_missing.md'
    } };</script></html>"""
    arm("a chain whose LAST target is missing is a failure",
        {**tree, "index.html": chained_broken, "x.md": "* [X](/README.md)\n"}, 1)

    # And the same chain ending somewhere real is fine, which is what keeps the arm above from
    # passing for the mere presence of two aliases.
    chained_ok = """<html><script>window.$docsify = { loadSidebar: true, alias: {
      '/.*/_sidebar.md': '/x.md',
      '/x.md': '/real.md'
    } };</script></html>"""
    arm("a chain that ends at a file is fine",
        {**tree, "index.html": chained_ok, "x.md": "* [X](/README.md)\n",
         "real.md": "* [Real](/README.md)\n"}, 0)

    # A CYCLE MUST BE REPORTED rather than spun on. Without the guard this is an infinite rewrite.
    cyclic = """<html><script>window.$docsify = { loadSidebar: true, alias: {
      '/.*/_sidebar.md': '/a.md',
      '/a.md': '/b.md',
      '/b.md': '/a.md'
    } };</script></html>"""
    arm("an alias cycle is reported, not followed for ever",
        {**tree, "index.html": cyclic, "a.md": "* [A](/README.md)\n",
         "b.md": "* [B](/README.md)\n"}, 1)

    # A FILE THAT AN ALIAS SHADOWS IS A FAILURE, not an alternative. docsify rewrites first, so a
    # per-directory sidebar next to a matching alias is never fetched, and whoever added it would
    # be editing a file nothing reads.
    arm("a per-directory sidebar that the alias shadows is reported",
        {**tree, "guides/_sidebar.md": "* [GUIDES-OWN](/README.md)\n"}, 1)

    # A directory with its own sidebar needs no alias at all.
    arm("a directory carrying its own sidebar passes without any alias",
        {
            "index.html": uncovered,
            "_sidebar.md": "* [Home](/README.md)\n",
            "README.md": "# top\n",
            "guides/_sidebar.md": "* [Home](/README.md)\n",
            "guides/user-guide.md": "# guide\n",
        }, 0)

    print(f"{arms} arm(s), {failures} failed")
    return 1 if failures else 0


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--self-test", action="store_true",
                    help="check that this checker can go red, each arm for its own fault")
    ap.add_argument("--docs", default=None, help="the docs directory (default: ./docs)")
    args = ap.parse_args()
    if args.self_test:
        return self_test()
    docs = Path(args.docs) if args.docs else Path(__file__).resolve().parent.parent / "docs"
    return check(docs)


if __name__ == "__main__":
    sys.exit(main())
