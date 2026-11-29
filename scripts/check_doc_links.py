#!/usr/bin/env python3
"""Check the links in the documentation tree.

    python3 scripts/check_doc_links.py [tree-root] [--only CLASS ...] [--self-test]

Four classes of link, because each is invisible to the checks that cover the others:

  routes      `](/x)` and `](./x)`, resolved the way docsify does: the alias table in
              docs/index.html first, then x.md, then x/README.md. Also the alias table itself:
              an alias pointing into the tree is resolved like any other route, and an entry the
              table declares but no pattern here could read is REPORTED rather than dropped.
  anchors     `?id=` and `#` resolved against the headings that actually exist. A link can reach
              the right page and still drop the reader at the top of it.
  selflinks   `https://bioimage.io/docs/#/<route>`, an in-tree route written as an absolute URL.
              Fetching one returns 200 whatever the route, because nothing after the `#` reaches
              the server and the single page app answers every path, so the external class cannot
              judge it and the route class skips it for starting with `https:`.
  external    absolute http and https URLs, fetched. This includes the docsify alias targets out
              of docs/index.html, which is not a markdown file and so is read by nothing else.
              Needs network, and needs a GitHub token to be meaningful: an anonymous pass is rate
              limited, and a 429 is not an answer about whether a page exists.

WHAT THIS REPORTS WHEN IT CANNOT RUN SOMETHING. The external class is skipped without a token and
says so, loudly, as NOT CHECKED. It is never silently treated as passing: a check that could not
run is not a pass, and this file exists because three link faults survived for a long time behind
checks that reported clean for exactly that reason.

The token is read from the environment, never from a path on anyone's machine:

    GITHUB_TOKEN or GITHUB_PAT   the token itself, preferred
    BIOENGINE_ENV_FILE           path to a file holding `GITHUB_PAT=` or `GITHUB_TOKEN=`,
                                 used only when neither variable is already set

`--self-test` builds a small documentation tree in a temporary directory, breaks one thing per
offline class, and asserts the checker goes red for each independently and green when they are all
sound. Run it after changing this file: a consolidated checker that quietly stops matching one
class reports clean and nobody learns otherwise.
"""
from __future__ import annotations

import os
import re
import sys
import tempfile
from pathlib import Path

CLASSES = ("routes", "anchors", "selflinks", "external")

COMMENT = re.compile(r"<!--.*?-->", re.S)
# A fenced code block is not prose. A `# install deps` line inside one is a shell comment, and
# treating it as a heading invents an anchor that does not exist, so a broken link to it passes.
# Links inside a fence are examples rather than things a reader can click, for the same reason.
FENCE = re.compile(r"^[ \t]*(```|~~~).*?^[ \t]*\1[ \t]*$", re.M | re.S)
MD_LINK = re.compile(r"!?\[[^\]]*\]\(\s*([^)\s]+)")
# [label]: /path, the reference-style form. None in docs/ today, which is exactly when a gap is
# cheap to close.
REF_LINK = re.compile(r"^[ \t]{0,3}\[[^\]]+\]:[ \t]*<?([^\s>]+)", re.M)
HREF = re.compile(r"<a\s[^>]*href=[\"']([^\"']+)[\"']", re.I)
HEADING = re.compile(r"^#{1,6}\s+(.*?)\s*$", re.M)
EXPLICIT_ID = re.compile(r'<a\s+id="([^"]+)"', re.I)
# The site is also written www., and with the slash before the # omitted. Both reach the same
# page and both are invisible to every other class, so the pattern has to admit them.
SELF_URL = re.compile(r"^https?://(?:www\.)?bioimage\.io/docs/?#(/[^\s]*)?$", re.I)
ABS_URL = re.compile(r"^https?://", re.I)
SLUG_DROP = re.compile(r"[\.`\?\(\)\[\]\{\}/\\&#!@$%^*+=,:;'\"~|]")


def slugify(heading: str) -> str:
    """docsify's slug. The renderer HTML-encodes an apostrophe before punctuation is dropped,
    which is why `partners' repo` becomes `partners39-repo` and not `partners-repo`."""
    s = heading.strip().lower()
    s = re.sub(r"<[^>\d]+>", "", s)
    s = re.sub(r"!?\[([^\]]*)\]\([^)]*\)", r"\1", s)
    s = s.replace("'", "&#39;")
    s = SLUG_DROP.sub("", s)
    return re.sub(r"\s+", "-", s).strip("-")


SLUG_FIXTURE = ("How to setup CI service for a community partners' repo?",
                "how-to-setup-ci-service-for-a-community-partners39-repo")


class Tree:
    def __init__(self, root: Path):
        self.root = root.resolve()
        self.docs = self.root / "docs"
        index = (self.docs / "index.html")
        text = index.read_text(encoding="utf-8") if index.is_file() else ""
        block = re.search(r"alias:\s*\{(.*?)\}", text, re.S)
        body = block.group(1) if block else ""
        # ONE pass decides what is a comment, and everything downstream reads its output. Doing
        # it for the counter alone left the patterns reading the raw body, so a commented-out
        # entry, which is how an alias is usually retired, added one to the pattern side and
        # nothing to the count, cancelling exactly one genuinely unreadable entry.
        #
        # A regex cannot do this job at all: `//` occurs inside every `https://` value, so
        # stripping to end of line eats the closing quote. A comment is only a comment where no
        # string is open, which only a stateful pass can know.
        clean, q, i, n = [], "", 0, len(body)
        while i < n:
            ch = body[i]
            if q:
                clean.append(ch)
                if ch == q:
                    q = ""
                i += 1
            elif ch in "'\"":
                q = ch
                clean.append(ch)
                i += 1
            elif ch == "/" and i + 1 < n and body[i + 1] == "/":
                while i < n and body[i] != "\n":
                    i += 1
            elif ch == "/" and i + 1 < n and body[i + 1] == "*":
                j = body.find("*/", i + 2)
                i = n if j < 0 else j + 2
            else:
                clean.append(ch)
                i += 1
        body = "".join(clean)

        # Both quote styles, on the KEY as well as the value. Widening only the value left a
        # double-quoted key invisible to every pattern at once, including to the disagreement
        # check below, because the two patterns agreed on missing it.
        pairs = re.findall(r"['\"](/[^'\"]+)['\"]\s*:\s*['\"]([^'\"]+)['\"]", body)
        self.aliases = set(re.findall(r"['\"](/[^'\"]+)['\"]\s*:", body))
        # Widening patterns can only ever catch the forms someone thought of, so count what the
        # table DECLARES independently: one colon per entry, outside quotes. Comments are gone.
        declared, q = 0, ""
        for ch in body:
            if q:
                q = "" if ch == q else q
            elif ch in "'\"":
                q = ch
            elif ch == ":":
                declared += 1
        self.alias_declared = declared
        self.alias_parse_gap = sorted(self.aliases - {r for r, _ in pairs})
        # NOT clamped to zero. A count below what the patterns read means they disagree in the
        # other direction, and clamping was what let a commented-out entry mask a real one.
        self.alias_unreadable = declared - len(pairs) - len(self.alias_parse_gap)
        # The URL each route expands to. The routes class only ever asked whether a route IS an
        # alias, never whether its destination still exists, and index.html is not a .md file so
        # no class opened it for links. That made an alias the one shape nothing fetched.
        self.alias_targets = {route: url for route, url in pairs}
        self.index_path = index

    def pages(self):
        return sorted(self.docs.rglob("*.md"))

    def raw_body(self, path: Path) -> str:
        """Comments stripped, fences KEPT. A URL inside a code block is still a URL: it is what a
        reader copies into their own code, which makes it one of the likeliest to rot. Stripping
        fences here once removed eight of them from the external class without a word, including
        every CDN script tag."""
        return COMMENT.sub("", path.read_text(encoding="utf-8"))

    def body(self, path: Path) -> str:
        """Comments and fences stripped, for prose links and headings. A `# install deps` line in
        a shell example is not a heading, and a markdown link in a code sample is not clickable."""
        return FENCE.sub("", self.raw_body(path))

    def targets(self, path: Path):
        text = self.body(path)
        return MD_LINK.findall(text) + REF_LINK.findall(text) + HREF.findall(text)

    def as_route(self, target: str) -> str:
        m = SELF_URL.match(target.strip())
        return (m.group(1) or "/") if m else target

    def resolve(self, route: str, src: Path):
        """The .md file a route names, or None if it names none."""
        r = route.split("#")[0].split("?")[0].strip()
        if not r:
            return src
        if r.rstrip("/") in self.aliases:
            return "alias"
        if r == "/":
            cand = [self.docs / "README.md"]
        elif r.startswith("/"):
            base = self.docs / r.lstrip("/")
            cand = [base, Path(str(base) + ".md"), base / "README.md"]
        else:
            base = src.parent / r
            cand = [base, Path(str(base) + ".md"), base / "README.md"]
        for c in cand:
            if c.is_file():
                return c
        return None

    def anchors_of(self, path: Path) -> set:
        raw = path.read_text(encoding="utf-8")
        out = {slugify(h) for h in HEADING.findall(self.body(path))}
        out |= set(EXPLICIT_ID.findall(raw))
        return out


def check_routes(t: Tree):
    bad, n = [], 0
    if t.alias_unreadable > 0:
        n += 1
        bad.append((t.index_path, f"{t.alias_unreadable} alias entr(y/ies)",
                    f"the alias table declares {t.alias_declared} entries and only "
                    f"{t.alias_declared - t.alias_unreadable} could be read, so the rest are "
                    "fetched by nothing and named by nothing"))
    elif t.alias_unreadable < 0:
        n += 1
        bad.append((t.index_path, "alias table",
                    f"the alias table declares {t.alias_declared} entries but the patterns read "
                    f"{t.alias_declared - t.alias_unreadable}, so something was read that the "
                    "table does not declare"))
    for route in t.alias_parse_gap:
        n += 1
        bad.append((t.index_path, route,
                    "is accepted as an alias but its target could not be read, so nothing fetches it"))
    for route, url in sorted(t.alias_targets.items()):
        if ABS_URL.match(url) or url.startswith("//"):
            continue          # the external class owns it
        n += 1
        if t.resolve(url, t.index_path) is None:
            bad.append((t.index_path, f"{route} -> {url}",
                        "alias points at an in-tree path that does not exist"))
    for f in t.pages():
        for target in t.targets(f):
            if ABS_URL.match(target) or target.startswith("//") or ":" in target.split("/")[0]:
                continue
            if not target.split("#")[0].split("?")[0].strip():
                continue
            n += 1
            if t.resolve(target, f) is None:
                bad.append((f, target, "names no file, no README.md and no alias"))
    return n, bad


def check_anchors(t: Tree):
    bad, n = [], 0
    for f in t.pages():
        for target in t.targets(f):
            route = t.as_route(target)
            m = re.search(r"[?#](?:id=)?([^?#]+)$", route)
            if not m:
                continue
            if ABS_URL.match(route):
                continue           # an anchor on someone else's page; not ours to resolve
            dest = t.resolve(route, f)
            if dest is None or dest == "alias":
                continue           # a missing page is the routes class, an alias is external
            n += 1
            if m.group(1) not in t.anchors_of(dest):
                bad.append((f, target, f"no heading `{m.group(1)}` in {dest.name}"))
    return n, bad


def check_selflinks(t: Tree):
    bad, n = [], 0
    for f in t.pages():
        for target in t.targets(f):
            m = SELF_URL.match(target.strip())
            if not m:
                continue
            n += 1
            if t.resolve(m.group(1) or "/", f) is None:
                bad.append((f, target, "addresses a page of this site that does not exist"))
    return n, bad


def github_token():
    """Returns (token, why_not). `why_not` names the actual reason, because "no token" is wrong
    and unhelpful when the variable IS set and points at a file that is not there."""
    for var in ("GITHUB_TOKEN", "GITHUB_PAT"):
        if os.environ.get(var):
            return os.environ[var].strip(), ""
    envfile = os.environ.get("BIOENGINE_ENV_FILE")
    if envfile:
        p = Path(envfile)
        if not p.is_file():
            return "", f"BIOENGINE_ENV_FILE is set to {envfile}, which is not a file"
        for line in p.read_text(encoding="utf-8").splitlines():
            for var in ("GITHUB_TOKEN=", "GITHUB_PAT="):
                if line.startswith(var):
                    return line.split("=", 1)[1].strip().strip('"').strip("'"), ""
        return "", f"BIOENGINE_ENV_FILE names {envfile}, which holds no GITHUB_TOKEN or GITHUB_PAT"
    return "", "no GITHUB_TOKEN, GITHUB_PAT or BIOENGINE_ENV_FILE is set"


def check_external(t: Tree, token: str):
    import urllib.error
    import urllib.request
    UA = ("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) "
          "Chrome/120.0 Safari/537.36")
    URL_RE = re.compile(r"https?://[^\s\)\"'>\]\\`]+")
    TRIM = ".,;:!?`'\"*_>"
    ELIDED = re.compile(r"\.\.\.$|/\.\.\.")
    PLACEHOLDER = re.compile(r"https?://(www\.)?example\.(com|org|net)\b")
    TEMPLATE = re.compile(r"[${\[<]|@$|\.git@|/archive/$|=\$|\{[a-z_]+\}")

    found, elided = {}, set()
    for url in t.alias_targets.values():
        if ABS_URL.match(url):
            found.setdefault(url, set()).add(t.index_path)
    for f in t.pages():
        for raw in URL_RE.findall(t.raw_body(f)):
            u = raw.rstrip(TRIM)
            if ELIDED.search(raw):
                elided.add(u)
            found.setdefault(u, set()).add(f)

    def get(url, headers=None):
        req = urllib.request.Request(url, headers={"User-Agent": UA, **(headers or {})})
        try:
            with urllib.request.urlopen(req, timeout=25) as r:
                return r.status
        except urllib.error.HTTPError as e:
            return e.code
        except Exception:
            return 0

    # Three outcomes, not two. Folding everything that is not a 404 into "fine" is how a dead link
    # passes: a rejected token answers 401, an unreachable host answers nothing, a throttled host
    # answers 429, and none of those is evidence that a page exists.
    bad, unverified, n = [], [], 0
    api = os.environ.get("DOC_LINKS_GITHUB_API", "https://api.github.com")
    for u in sorted(found):
        if u in elided or PLACEHOLDER.match(u) or TEMPLATE.search(u) or SELF_URL.match(u):
            continue
        n += 1
        m = re.match(r"https://github\.com/([^/]+)/([^/]+)/(blob|tree)/([^/]+)/(.+)", u)
        if m and token:
            owner, repo, _k, ref, path = m.groups()
            code = get(f"{api}/repos/{owner}/{repo}/contents/{path.split('#')[0]}?ref={ref}",
                       {"Authorization": f"token {token}", "Accept": "application/vnd.github+json"})
            if code in (401, 403):
                # The credential was refused. Nothing measured after this point means anything,
                # so stop rather than report the rest of the tree as clean.
                return n, bad, unverified, f"the GitHub API answered {code} to the configured token"
        else:
            code = get(u)
        if code in (404, 410):
            bad.append((sorted(found[u])[0], u, f"HTTP {code}"))
        elif code == 0 or code == 429 or code >= 500:
            why = {0: "no response (DNS, TLS or connection failure)", 429: "rate limited"}.get(
                code, f"HTTP {code}")
            unverified.append((sorted(found[u])[0], u, why))
    return n, bad, unverified, ""


def run(root: Path, only, token: str, why_no_token: str = "", strict: bool = False) -> int:
    t = Tree(root)
    if not t.docs.is_dir():
        print(f"FAIL: {t.docs} does not exist, so this check read nothing")
        return 2
    if slugify(SLUG_FIXTURE[0]) != SLUG_FIXTURE[1]:
        print(f"FAIL: the heading slug function no longer reproduces docsify's. "
              f"Got {slugify(SLUG_FIXTURE[0])!r}, expected {SLUG_FIXTURE[1]!r}.")
        print("Refusing to run: a wrong slug reports either every anchor broken or none of them.")
        return 2

    print(f"tree: {t.root}")
    failures, ran = [], 0
    for name, fn in (("routes", check_routes), ("anchors", check_anchors), ("selflinks", check_selflinks)):
        if only and name not in only:
            continue
        n, bad = fn(t)
        ran += 1
        print(f"  {name:<10} {n:>4} checked   {len(bad):>3} BROKEN")
        failures += [(name, *b) for b in bad]
        if n == 0:
            print(f"  {name:<10} FAIL: read no links at all, so its result means nothing")
            failures.append((name, t.docs, "(none)", "nothing to check, which is itself a fault"))

    unverified = []
    if not only or "external" in only:
        if not token:
            print(f"  external     NOT CHECKED - {why_no_token}. An anonymous pass is rate limited "
                  "and a 429 is not an answer, so this class is reported as not run rather than "
                  "passed.")
        else:
            n, bad, unv, refused = check_external(t, token)
            if refused:
                print(f"  external     NOT CHECKED - {refused}. A refused credential cannot "
                      "distinguish a missing page from a rejected request, so no result is "
                      "reported for this class.")
            else:
                ran += 1
                print(f"  {'external':<10} {n:>4} checked   {len(bad):>3} BROKEN   "
                      f"{len(unv):>3} UNVERIFIED")
                failures += [("external", *b) for b in bad]
                unverified = unv
                if n == 0:
                    # The offline classes already refuse a zero denominator. This one did not, so
                    # a tree whose URLs had all slipped out of the class reported PASS.
                    print("  external     FAIL: read no URLs at all, so its result means nothing")
                    failures.append(("external", t.docs, "(none)",
                                     "nothing to check, which is itself a fault"))

    if ran == 0:
        print("FAIL: no class ran, so this says nothing about the tree")
        return 2
    for cls, src, target, why in failures:
        rel = src if isinstance(src, str) else os.path.relpath(src, t.root)
        print(f"    [{cls}] {target}")
        print(f"          in {rel}: {why}")
    for src, target, why in unverified:
        rel = src if isinstance(src, str) else os.path.relpath(src, t.root)
        print(f"    [UNVERIFIED] {target}")
        print(f"          in {rel}: {why}. NOT a pass for this link.")

    if failures:
        print(f"FAIL: {len(failures)} broken link(s)")
        return 1
    if unverified:
        print(f"INCOMPLETE: 0 broken, but {len(unverified)} link(s) could not be verified. "
              "They are listed above and are not counted as working.")
        return 1 if strict else 0
    print("PASS: every class that ran found no broken link")
    return 0


# --------------------------------------------------------------------------------------------
# Self-test. Each offline class gets a tree where exactly one thing is wrong, and must go red for
# that class alone. The clean tree must go green, otherwise a checker that always fails would pass
# every other arm.
# --------------------------------------------------------------------------------------------
INDEX = """<html><head></head><body><script>
  window.$docsify = { alias: {
    '/aliased': 'https://example.com/x.md',
    '/unlinked': 'https://example.com/y.md'
  } };
</script></body></html>"""

GOOD = {
    "docs/index.html": INDEX,
    "docs/README.md": "# Home\n\n## Reference publication\n\n[guide](/guides/g.md)\n",
    "docs/guides/g.md": ("# Guide\n\n## How to setup CI service for a community partners' repo?\n\n"
                         "[home](/README.md)\n"
                         "[anchor](/guides/g.md?id=how-to-setup-ci-service-for-a-community-partners39-repo)\n"
                         "[self](https://bioimage.io/docs/#/README.md)\n"
                         "[alias](/aliased)\n"
                         "\n```bash\n# fenced heading\nnpm ci\n```\n"
                         "FENCEPROBE\n"),
}
# (arm name, class, file, text to replace, replacement, substring the output MUST contain)
BREAK = [
    ("routes", "routes", "docs/guides/g.md", "[home](/README.md)", "[home](/nope/missing.md)",
     "/nope/missing.md"),
    ("anchors", "anchors", "docs/guides/g.md",
     "id=how-to-setup-ci-service-for-a-community-partners39-repo", "id=no-such-heading",
     "no-such-heading"),
    ("selflinks", "selflinks", "docs/guides/g.md",
     "https://bioimage.io/docs/#/README.md", "https://bioimage.io/docs/#/nope/gone",
     "/nope/gone"),
    # A comment line inside a fence must NOT become an anchor. Without this arm, deleting the
    # fence stripping left the self-test fully green.
    ("fenced heading", "anchors", "docs/guides/g.md", "FENCEPROBE", "[x](#fenced-heading)",
     "fenced-heading"),
    ("ref-style link", "routes", "docs/guides/g.md", "FENCEPROBE", "[r]: /nope/missing.md",
     "/nope/missing.md"),
    # A route the alias table accepts but whose target the parser cannot read used to be treated
    # as legitimate and then fetched by nobody.
    ("alias parse gap", "routes", "docs/index.html",
     "'/aliased': 'https://example.com/x.md'", "'/aliased': SOME_CONSTANT",
     "target could not be read"),
    # An alias pointing into the tree rather than out of it was skipped in silence.
    ("alias to missing page", "routes", "docs/index.html",
     "'https://example.com/x.md'", "'/nope/missing.md'", "/nope/missing.md"),
    # An entry whose KEY no pattern understands. Widening patterns only ever catches the forms
    # someone thought of, so the table's declared entry count is compared against what was read.
    # Leaves an ODD number of https values. The previous attempt at comment handling threw the
    # quote scanner out by one per https entry, so an unreadable entry was dropped whenever that
    # count was odd, and the real table being even hid it.
    ("unreadable after odd https", "routes", "docs/index.html",
     "'/unlinked': 'https://example.com/y.md'", "SOME_CONST: BARE", "declares"),
    # A comment carrying an apostrophe, which is only harmless if comments are recognised by the
    # same pass that tracks strings.
    ("comment with an apostrophe", "routes", "docs/index.html",
     "'/unlinked': 'https://example.com/y.md'", "// don't touch\n    SOME_CONST: BARE",
     "declares"),
    # A commented-out entry is how an alias is retired. While the patterns read the raw body and
    # the counter read the comment-free one, such an entry added to one side only, cancelling
    # exactly one genuinely unreadable entry.
    ("unreadable beside a line comment", "routes", "docs/index.html",
     "'/unlinked': 'https://example.com/y.md'",
     "// '/old': 'https://example.com/old.md',\n    SOME_CONST: BARE", "declares"),
    # An entry whose value contains text shaped like another entry. The pattern matches both,
    # the counter counts one, so the difference goes NEGATIVE. Clamping that to zero was what
    # let a commented-out entry cancel a real one, so the clamp is gone and this guards it.
    ("patterns read more than the table declares", "routes", "docs/index.html",
     "'/unlinked': 'https://example.com/y.md'", "'/b': \"'/a': 'x'\"",
     "does not declare"),
    ("unreadable beside a block comment", "routes", "docs/index.html",
     "'/unlinked': 'https://example.com/y.md'",
     "/* '/old': 'https://example.com/old.md', */\n    SOME_CONST: BARE", "declares"),
]

# Edits after which the run must still PASS.
GREEN = [
    # The key half of the alias pattern. A page linking /aliased must still resolve when that
    # entry is written with double quotes around the KEY.
    ("double-quoted alias key", "routes", "docs/index.html", "'/aliased':", '"/aliased":'),
]


def write_tree(base: Path, files: dict):
    for rel, content in files.items():
        p = base / rel
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(content, encoding="utf-8")


class _Stub:
    """A local HTTP server standing in for the network and for the GitHub API.

    An earlier version of this file skipped self-testing the external class, reasoning that doing
    so meant either real network or a stub whose green was worthless. That reasoning was wrong: a
    server on the loopback interface is real HTTP, needs no internet, and can answer the exact
    codes that matter. The class's worst failure, a refused credential making a dead link look
    fine, is only reachable through something that can answer 401.
    """

    def __init__(self):
        import http.server
        import threading

        class H(http.server.BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass

            def do_GET(self):
                path = self.path.split("?")[0]
                auth = self.headers.get("Authorization", "")
                if path.startswith("/repos/"):
                    if auth and "good" not in auth:
                        return self.send_error(401)
                    return self.send_error(404) if "missing" in path else self._ok()
                if path == "/rate":
                    return self.send_error(429)
                if path == "/boom":
                    return self.send_error(500)
                if path == "/missing":
                    return self.send_error(404)
                return self._ok()

            def _ok(self):
                self.send_response(200)
                self.send_header("Content-Length", "2")
                self.end_headers()
                self.wfile.write(b"ok")

        self.srv = http.server.HTTPServer(("127.0.0.1", 0), H)
        self.base = f"http://127.0.0.1:{self.srv.server_port}"
        threading.Thread(target=self.srv.serve_forever, daemon=True).start()

    def stop(self):
        self.srv.shutdown()


def _external_arms() -> list:
    """Returns a list of (name, ok, detail) for the external class."""
    import contextlib
    import io

    out = []
    stub = _Stub()
    os.environ["DOC_LINKS_GITHUB_API"] = stub.base
    try:
        with tempfile.TemporaryDirectory() as td:
            def tree(name, extra, alias_url=None, dq=False, dqkey=False):
                b = Path(td) / name
                files = dict(GOOD)
                files["docs/guides/g.md"] = files["docs/guides/g.md"] + extra
                if alias_url:
                    idx = INDEX.replace("https://example.com/x.md", alias_url)
                    if dq:
                        idx = idx.replace(f"'{alias_url}'", f'"{alias_url}"')
                    if dqkey:
                        idx = idx.replace("'/aliased':", '"/aliased":')
                    files["docs/index.html"] = idx
                write_tree(b, files)
                return b

            def run_capture(base, token, strict=False):
                buf = io.StringIO()
                with contextlib.redirect_stdout(buf):
                    rc = run(base, {"external"}, token, "", strict)
                return rc, buf.getvalue()

            dead = "[dead](https://github.com/o/r/blob/main/missing-file.md)\n"
            rc, txt = run_capture(tree("dead", dead), "good-token")
            out.append(("external dead file", rc == 1 and "[external]" in txt,
                        "a GitHub file that does not exist must go red"))

            rc, txt = run_capture(tree("badtok", dead), "rejected-token")
            out.append(("external bad token", rc != 0 and "NOT CHECKED" in txt and "PASS" not in txt,
                        "a refused credential must not let the class report a pass"))

            rc, txt = run_capture(tree("rate", f"[rate]({stub.base}/rate)\n"), "good-token")
            out.append(("external rate limited", rc == 0 and "UNVERIFIED" in txt and "PASS:" not in txt,
                        "a 429 must be reported as unverified, never as checked and fine"))

            rc, _ = run_capture(tree("strict", f"[rate]({stub.base}/rate)\n"), "good-token", strict=True)
            out.append(("external strict mode", rc == 1, "--strict must fail on an unverified link"))

            rc, txt = run_capture(tree("live", f"[fine]({stub.base}/ok)\n"), "good-token")
            out.append(("external all good", rc == 0 and "PASS:" in txt,
                        "a reachable link must still pass, so the arms above can differ"))

            # A URL inside a code block is the kind a reader copies, so it is one of the likeliest
            # to rot. Stripping fences for headings once removed eight of them from this class in
            # silence. This arm is what would have caught that.
            fenced = (f"[outside]({stub.base}/ok)\n"
                      f"\n```bash\ncurl {stub.base}/missing\n```\n")
            rc, txt = run_capture(tree("fenced", fenced), "good-token")
            out.append(("external URL in a fence", rc == 1 and "[external]" in txt,
                        "a URL inside a code block must still be checked"))

            # And the class must refuse a zero denominator, as the offline classes already did.
            # The plain tree has no external URL at all: its only absolute link is a self-link.
            rc, txt = run_capture(tree("empty", ""), "good-token")
            out.append(("external empty denominator", rc != 0 and "PASS:" not in txt,
                        "reading no URLs at all must not report a pass"))

            # A docsify alias is a route that expands to an external URL. index.html is not a .md
            # file, so no class opened it for links, and the routes class read the alias table only
            # to decide a route was legitimate. That left the destination unfetched by anything.
            rc, txt = run_capture(tree("aliasdead", f"[outside]({stub.base}/ok)\n",
                                       f"{stub.base}/missing"), "good-token")
            out.append(("external dead alias target",
                        rc == 1 and f"{stub.base}/missing" in txt,
                        "an alias whose destination is gone must be named in the output"))

            # The same fixture with a sound destination must go green. This arm also proves the
            # alias is COUNTED: it is the tree's only external URL, so if aliases were skipped the
            # class would read nothing and the empty-denominator guard would fail it instead.
            rc, txt = run_capture(tree("aliasok", "", f"{stub.base}/ok"), "good-token")
            out.append(("external live alias target", rc == 0 and "PASS:" in txt,
                        "a sound alias must pass, so the arm above can differ"))

            # The alias table is hand-written JavaScript, so both quote styles occur. Two patterns
            # that disagreed about which routes HAVE a target is what let one go unfetched.
            rc, txt = run_capture(tree("aliasdq", f"[outside]({stub.base}/ok)\n",
                                       f"{stub.base}/missing", dq=True), "good-token")
            out.append(("external double-quoted value",
                        rc == 1 and f"{stub.base}/missing" in txt,
                        "a double-quoted alias VALUE must be fetched and named"))

            # The key was the half that stayed single-quoted. An entry written "/aliased": "..."
            # was absent from the route set, the target map AND the disagreement report.
            for style, label in (("line", "//"), ("block", "/*")):
                idx = INDEX.replace(
                    "'/unlinked': 'https://example.com/y.md'",
                    (f"// '/retired': '{stub.base}/missing'" if style == "line"
                     else f"/* '/retired': '{stub.base}/missing' */"))
                b = Path(td) / f"retired-{style}"
                files = dict(GOOD)
                files["docs/index.html"] = idx
                files["docs/guides/g.md"] = files["docs/guides/g.md"] + f"[live]({stub.base}/ok)\n"
                write_tree(b, files)
                buf = io.StringIO()
                with contextlib.redirect_stdout(buf):
                    rc2 = run(b, {"external"}, "good-token", "", False)
                out.append((f"retired alias in a {style} comment",
                            rc2 == 0 and f"{stub.base}/missing" not in buf.getvalue(),
                            f"an alias commented out with {label} must not be fetched"))

            rc, txt = run_capture(tree("aliasdqkey", f"[outside]({stub.base}/ok)\n",
                                       f"{stub.base}/missing", dq=True, dqkey=True), "good-token")
            out.append(("external double-quoted key",
                        rc == 1 and f"{stub.base}/missing" in txt,
                        "a double-quoted alias KEY must be fetched and named"))
    finally:
        os.environ.pop("DOC_LINKS_GITHUB_API", None)
        stub.stop()
    return out


def self_test() -> int:
    import io
    import contextlib
    ok = True
    if slugify(SLUG_FIXTURE[0]) != SLUG_FIXTURE[1]:
        print(f"  slug          FAIL: {slugify(SLUG_FIXTURE[0])!r} != {SLUG_FIXTURE[1]!r}")
        return 1
    print(f"  slug          ok ({SLUG_FIXTURE[1]})")

    with tempfile.TemporaryDirectory() as td:
        base = Path(td) / "clean"
        write_tree(base, GOOD)
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            rc = run(base, {c for _n, c, *_ in BREAK}, "", "no token in the self-test")
        if rc != 0:
            ok = False
            print(f"  clean tree    FAIL: expected 0, got {rc}. Output:\n{buf.getvalue()}")
        else:
            print("  clean tree    ok (green, so a red result below means something)")

        # Arms that must stay GREEN after an edit. A red arm cannot test this: the behaviour
        # under test is a link continuing to resolve, and every other failure is also red.
        for name, cls, rel, old, new in GREEN:
            b = Path(td) / ("green-" + name.replace(" ", "-"))
            write_tree(b, GOOD)
            q = b / rel
            text = q.read_text(encoding="utf-8")
            assert old in text, f"green fixture is stale: {old!r} not in {rel}"
            q.write_text(text.replace(old, new), encoding="utf-8")
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                rc = run(b, {cls}, "", "no token in the self-test")
            if rc != 0:
                ok = False
                print(f"  {name:<22} FAIL: must stay green. Output:\n{buf.getvalue()}")
            else:
                print(f"  {name:<22} ok (stays green, as it must)")

        for name, cls, rel, old, new, expect in BREAK:
            b = Path(td) / name.replace(" ", "-")
            write_tree(b, GOOD)
            p = b / rel
            text = p.read_text(encoding="utf-8")
            assert old in text, f"self-test fixture is stale: {old!r} not in {rel}"
            p.write_text(text.replace(old, new), encoding="utf-8")
            buf = io.StringIO()
            with contextlib.redirect_stdout(buf):
                rc = run(b, {cls}, "", "no token in the self-test")
            out = buf.getvalue()
            if rc == 0 or f"[{cls}]" not in out or expect not in out:
                ok = False
                why = "did not go red" if rc == 0 else f"did not name {expect!r}"
                print(f"  {name:<22} FAIL: {why}. Output:\n{out}")
            else:
                print(f"  {name:<22} ok (red as [{cls}], naming {expect!r})")
    for name, passed, detail in _external_arms():
        if passed:
            print(f"  {name:<22} ok")
        else:
            ok = False
            print(f"  {name:<22} FAIL: {detail}")

    print("SELF-TEST PASS" if ok else "SELF-TEST FAIL")
    return 0 if ok else 1


def main() -> int:
    args = [a for a in sys.argv[1:]]
    if "--self-test" in args:
        return self_test()
    only = set()
    while "--only" in args:
        i = args.index("--only")
        only.add(args[i + 1])
        del args[i:i + 2]
    bad = [c for c in only if c not in CLASSES]
    if bad:
        print(f"unknown class {bad}, expected any of {CLASSES}")
        return 2
    strict = "--strict" in args
    args = [a for a in args if a != "--strict"]
    root = Path(args[0]) if args else Path(__file__).resolve().parent.parent
    token, why = github_token()
    return run(root, only, token, why, strict)


if __name__ == "__main__":
    sys.exit(main())
