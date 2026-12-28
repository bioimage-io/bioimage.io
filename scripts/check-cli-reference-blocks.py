#!/usr/bin/env python3
"""Do the command blocks in references/cli_reference.md agree with the CLI?

    python3 scripts/check-cli-reference-blocks.py [path/to/cli_reference.md]

Those blocks are condensed summaries, NOT captured `--help` output, and the page
says so in a "How to read the command blocks below" section that this script
PARSES. The conventions are therefore read from the page instead of hard-coded
here: a convention the page declares is allowed, and one it uses without
declaring is a finding. That makes this a check on the page's own promise rather
than on anyone's taste.

Per block:
  1. no block may name a flag the CLI does not declare;
  2. no block may omit a declared flag, unless the page declares it shared;
  3. no block may use an `Arguments:` section -- which click never prints --
     unless the page declares that convention.

NOT WIRED INTO CI, DELIBERATELY. It needs `bioengine` importable, and the
`skill-examples.yml` job is dependency-free on purpose: its own comments record
that `setup-node` caching was disabled because a failing setup step "kills the
job before any step runs and prints a red tick that means could not run". An
install of the CLI from the worker repo would be the first dependency in that
job and would pin this page's correctness to another repository's default
branch. The gate that belongs in CI belongs in the WORKER repo, where the CLI
is already importable, checking this page as published.

So this REFUSES rather than skips when the CLI is missing: a check that returns
success having examined nothing is the failure mode the rest of this directory
is built to avoid.

Exit codes, and the distinction is the point:
  0  every command block found was compared and agrees;
  1  a block disagrees with the CLI -- the page is wrong;
  2  NOTHING was compared, so this run says nothing about the page: the CLI
     would not import, the page could not be read or is not UTF-8, or it
     yielded no command blocks at all. Never read 2 as "the page is fine".

Flags are read from click itself, not from rendered `--help` text, because
rendered help wraps long option names across lines and a text scan truncates
them silently (measured: `--hypha-token` came out as `--hypha-`).

⚠ Run it with a plain `python3`, NOT `python3 -I`. `-I` implies `-E`, so it
ignores PYTHONPATH and will import whatever `bioengine` happens to be installed
rather than the one you meant. Measured: that reported 4 options for `apps stop`
where the same tree's `--help` printed 6, which read as the page documenting
three flags that do not exist. It prints the version it measured; check it.
"""
import json, os, re, sys

try:
    import click
    import bioengine
    from bioengine.cli.cli import main as CLI
except Exception as err:  # noqa: BLE001 - any import failure means no check ran
    sys.stderr.write(
        f"REFUSED: cannot import the bioengine CLI ({err}).\n"
        "NO command block was checked. Install it first:\n"
        '  pip install "bioengine[cli] @ git+https://github.com/aicell-lab/bioengine.git"\n'
    )
    sys.exit(2)


def declared_flags():
    """Every command's user-facing options and its argument names, from click."""
    def walk(cmd, path):
        if isinstance(cmd, click.Group):
            for name, sub in sorted(cmd.commands.items()):
                yield from walk(sub, path + [name])
        else:
            opts = set()
            args = []
            optional = set()
            for p in cmd.params:
                if isinstance(p, click.Option):
                    if getattr(p, "hidden", False):
                        continue
                    # Every command has --help; `call` declares its own, the others get click's.
                    opts |= (set(p.opts) | set(p.secondary_opts)) - {"-h", "--help"}
                elif isinstance(p, click.Argument):
                    # the metavar, because that is what the page prints
                    try:
                        mv = p.make_metavar(click.Context(cmd))
                    except TypeError:
                        mv = p.make_metavar()
                    args.append(mv)
                    # Required-ness is carried alongside, because the page's
                    # bracket convention is a claim about exactly this and the
                    # metavar does not always say it: click brackets `[METHOD]`
                    # itself, but hands back a bare `APP_ID...` for the
                    # not-required `nargs=-1` argument of `apps status`.
                    if not p.required:
                        optional.add(mv)
            yield " ".join(path), {
                "options": sorted(opts),
                "arguments": args,
                "optional": sorted(optional),
            }
    return dict(walk(CLI, []))


DECL = declared_flags()
VER = bioengine.__version__
DEFAULT_PAGE = os.path.join(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
    "public/skills/bioengine/references/cli_reference.md",
)
PAGE = sys.argv[1] if len(sys.argv) > 1 else DEFAULT_PAGE

try:
    with open(PAGE, encoding="utf-8") as fh:
        text = fh.read()
except OSError as err:
    # Unguarded, this raised and the traceback left exit code 1 -- the code
    # that means "the page disagrees with the CLI". A path that cannot be
    # opened, or bytes that are not the UTF-8 this page is, is the same class
    # of outcome as the import failure above: nothing was compared. Measured
    # on the landed script: a path that does not exist exited 1.
    sys.stderr.write(
        f"REFUSED: cannot read {PAGE!r} ({err}).\n"
        "NO command block was checked, so this run says NOTHING about the "
        "page.\n"
    )
    sys.exit(2)
except UnicodeDecodeError as err:
    sys.stderr.write(
        f"REFUSED: {PAGE!r} is not UTF-8 text ({err}).\n"
        "NO command block was checked, so this run says NOTHING about the "
        "page.\n"
    )
    sys.exit(2)
lines = text.split("\n")

# ── the conventions the page declares about itself
CONV_ARGUMENTS = bool(re.search(
    r'it adds an \*\*`Arguments:`\*\* section, which click does not print', text))
CONV_BRACKETS = bool(re.search(
    r'it wraps an optional positional in brackets', text))

# The shared-options sentence names WHICH commands it covers. Review caught the
# first version asserting "every apps and cluster command", which is false for
# `apps validate` (an apps command with no options at all), and the script then
# applying the exemption to every block including `call`, which the sentence
# never mentioned. Measured: deleting `--token` from the `call` block passed.
# So the scope is read from the sentence too, not just the flag list.
shared = set()
shared_scope = ()
m = re.search(
    r'\*\*Every ((?:`[a-z]+`(?: and )?)+) command[^*]*?also takes '
    r'((?:`--?[-\w]+[^`]*`[^*]*)+)\*\*', text)
if m:
    shared_scope = tuple(g + " " for g in re.findall(r'`([a-z]+)`', m.group(1)))
    shared = {f for f in re.findall(r'`(--?[-\w]+)', m.group(2))}

# ── the blocks
blocks, fence, buf, start = {}, None, [], 0
for n, L in enumerate(lines, 1):
    fm = re.match(r'^\s*(`{3,}|~{3,})', L)
    if fm:
        mk = fm.group(1)
        if fence is None: fence, buf, start = mk, [], n
        elif mk[0] == fence[0] and len(mk) >= len(fence):
            fence = None
            if buf and buf[0].startswith("Usage: bioengine "):
                blocks[buf[0][len("Usage: bioengine "):].split(" [")[0].strip()] = (start, list(buf))
        continue
    if fence is not None: buf.append(L)

# ── page-side flags: structural, because scanning a block for flag-shaped text
# cannot tell a declaration from prose. Four earlier versions of this each failed
# toward a confident wrong answer; see NOTES-1421-help-transcripts.md.
LABEL   = re.compile(r'^\s*(?:Options:|Arguments:)?\s*')
TOKEN   = re.compile(r'^(-[-\w/]*)')
ANYFLAG = re.compile(r'(--?[a-zA-Z][-\w]*)')   # no left-anchor: `-n/--tail` has `/` before `--tail`

def page_flags(buf):
    out = {}
    for L in buf[1:]:
        if re.match(r'^\s*Options:\s*\S', L):     # a one-line, comma-separated option set
            for f in ANYFLAG.findall(L): out.setdefault(f, L.strip())
            continue
        tok = TOKEN.match(LABEL.sub('', L))
        if not tok: continue
        for f in ANYFLAG.findall(tok.group(1)): out.setdefault(f, L.strip())
    return out

print(f"CLI measured: bioengine {VER} from {os.path.dirname(bioengine.__file__)}")
print(f"page conventions declared: Arguments-section={CONV_ARGUMENTS}  brackets={CONV_BRACKETS}\n"
      f"  shared-options {sorted(shared) or 'NONE'} scoped to {list(shared_scope) or 'NOTHING'}\n")

findings = []
for cmd, (start, buf) in sorted(blocks.items()):
    d = DECL.get(cmd)
    if d is None:
        findings.append((cmd, start, "names a command the CLI does not have")); continue
    declared, seen = set(d["options"]), page_flags(buf)
    extra = sorted(set(seen) - declared)
    in_scope = shared if cmd.startswith(shared_scope) else set()
    omits = sorted(declared - set(seen) - in_scope)

    # The ARGUMENT names. Clause 3 of the issue kept the `Arguments:` sections
    # on the grounds that the page annotates arguments click does not list as a
    # section -- which makes their NAMES the one part of that annotation a cheap
    # check can verify. The first version collected click's argument metavars
    # and then never read them: renaming APP_DIR to NO_SUCH_ARG in all three
    # blocks passed, and so did rewriting a `Usage:` line's positionals.
    # THE PAGE NAMES ITS ARGUMENTS TWICE and the two are compared SEPARATELY.
    # Putting the `Usage:` positionals and the `Arguments:` section into one set
    # before comparing let a removal in either place hide behind the other.
    # Measured on the page as it stands: dropping `APP_DIR` from `apps deploy`'s
    # Usage line while its Arguments section still listed it gave rc=0, and so
    # did deleting the `METHOD` line from `call`'s Arguments section with
    # `[METHOD]` still on the Usage line. Neither is drift against the CLI --
    # that is absent from both places and the union still caught it -- but a
    # page that disagrees with itself is the state this file exists to prevent.
    #
    # OPTIONALITY IS PART OF THE NAME. Stripping `[]` from every token made
    # `[APP_ID]` and `APP_ID` the same string, so presenting a required
    # argument as optional passed, and so would a CLI change that made an
    # optional one required. The convention the page declares is narrower: it
    # wraps an OPTIONAL positional in brackets, which only adds anything where
    # click's own metavar does not already carry them -- in practice only
    # `APP_ID...` on `apps status`. So that one variant is accepted by name,
    # and every other token has to match click exactly.
    # THE TWO SOURCES MAKE DIFFERENT CLAIMS, which is why they are held to
    # different ones. The `Usage:` line reproduces click's own metavars, so it
    # carries optionality and is compared with the brackets intact. The
    # `Arguments:` section is a glossary the page adds, and it lists bare names
    # — `METHOD`, not `[METHOD]` — so it is compared on names alone. The
    # consequence is worth stating rather than leaving to be discovered:
    # optionality is pinned on the Usage line ONLY, and a required/optional
    # flip is invisible to the Arguments-section comparison by design.
    want = set(d["arguments"])
    optional = set(d.get("optional", ()))
    variants = {}
    if CONV_BRACKETS:
        for a in d["arguments"]:
            if a in optional and "[" not in a:
                # The page wraps the WHOLE metavar — `[APP_ID...]`, measured on
                # `apps status` — and wrapping the name alone, `[APP_ID]...`,
                # is the same claim written differently. Both are accepted for
                # an argument click reports as not required, and neither is
                # accepted for one it reports as required.
                variants[f"[{a}]"] = a
                variants[re.sub(r'^(\w+)', r'[\1]', a)] = a

    def canon(tok):
        """The click metavar a page token stands for, or the token unchanged.

        Unchanged is the point: a token that is neither a metavar nor a
        declared variant of one stays as written and fails the comparison,
        which is how `[APP_ID]` for a required `APP_ID` is caught.
        """
        return variants.get(tok, tok)

    usage = re.sub(r'^Usage: bioengine \S+(?: \S+)?\s*', '', buf[0])
    usage_got = {canon(t) for t in usage.split() if t != "[OPTIONS]"}
    # Only the lines INSIDE the `Arguments:` region. Scanning the whole block
    # for a leading capitalised token picked `D`, `P` and `R` out of wrapped
    # option descriptions and reported them as argument names.
    args_got = set()
    in_args = False
    for L in buf[1:]:
        if re.match(r'^\s*Arguments:', L):
            in_args = True
            continue
        if re.match(r'^\s*[A-Za-z][\w ]*:', L) or L.strip() == '':
            in_args = False          # a new label, or the section ended
            continue
        if not in_args: continue
        tok = re.match(r'^\s*(\[?[A-Z][A-Z_]{1,}(?:\.\.\.)?\]?)(?:\s|$)', L)
        if tok: args_got.add(canon(tok.group(1)))
    uses_args = any(re.match(r'^\s*Arguments:', L) for L in buf)
    if usage_got != want:
        findings.append((cmd, start,
            f"the `Usage:` line's arguments disagree with the CLI: page "
            f"{sorted(usage_got) or 'none'}, CLI {sorted(want) or 'none'}"))
    # Only when the block HAS the section. click never prints one, so a block
    # without it is the normal case and must not be read as an empty page.
    def bare(tok):
        return tok.replace("[", "").replace("]", "")
    want_names = {bare(a) for a in want}
    if uses_args and {bare(a) for a in args_got} != want_names:
        findings.append((cmd, start,
            f"the `Arguments:` section disagrees with the CLI: page "
            f"{sorted(bare(a) for a in args_got) or 'none'}, "
            f"CLI {sorted(want_names) or 'none'}"))
    for f in extra:
        findings.append((cmd, start, f"names `{f}`, which the CLI does not declare: {seen[f][:70]}"))
    if omits:
        findings.append((cmd, start, f"omits declared flag(s) {' '.join(omits)} that the page does not declare shared"))
    if uses_args and not CONV_ARGUMENTS:
        findings.append((cmd, start, "uses an `Arguments:` section, which click never prints, without the page declaring that convention"))

print(f"blocks compared: {len(blocks)}")
if not blocks:
    # "all 0 command blocks agree" is a true statement about an empty set and a
    # false statement about the page, and it exited 0. Measured on this script as
    # landed: a three-line markdown file with no fenced blocks printed
    # "blocks compared: 0" and "OK", rc=0. Every other way this guard can be
    # wrong is loud; this one was silent, and silent in exactly the cases where
    # it is most needed -- the page renamed or moved while the path still
    # resolves to something, the block format changed under the parser (a
    # different fence, an indented block, a `Usage:` line that no longer starts
    # with `Usage: bioengine `), or a half-written file from a generator.
    #
    # So this joins the import failure above: exit 2, "nothing was checked",
    # which is the one honest answer when the subject could not be read.
    #
    # Known and deliberately NOT fixed here: a PARTIAL parse still passes. If
    # the page yields some blocks but not all, the ones it yields are compared
    # and the rest are silently absent. That needs the page's own headings or
    # the CLI's command list as the statement of scope, which is a bigger change
    # and belongs with the parser this script shares with the worker repo.
    sys.stderr.write(
        f"REFUSED: no command blocks were found in {PAGE!r}.\n"
        "NO command block was checked, so this run does NOT say the page is "
        "correct. Either the path is not the reference page, or its block "
        "format changed and this parser no longer sees it.\n"
    )
    sys.exit(2)
if not findings:
    print(f"OK: all {len(blocks)} command blocks agree with CLI {VER}, under the conventions the page declares.")
    sys.exit(0)
print(f"FAIL: {len(findings)} finding(s)\n")
for cmd, start, why in findings:
    print(f"  {cmd}  (line {start})\n      {why}")
sys.exit(1)
