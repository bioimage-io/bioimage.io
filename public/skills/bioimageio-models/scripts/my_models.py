#!/usr/bin/env python3
"""
my_models.py - every model in the zoo that is yours.

    python my_models.py                    # everything that names you
    python my_models.py --type model       # models only
    python my_models.py --staged           # only your unpublished drafts
    python my_models.py --json             # machine readable

Needs HYPHA_TOKEN in the environment or in ./.env (see hypha_login.py).

WHAT "YOURS" MEANS, and why it is not the obvious thing.

This answers the question a contributor actually asks, which is wider than "what
did I upload". An artifact is yours if ANY of these hold:

    created_by        is your user id (or the parent id, for a token session)
    manifest.uploader.email   is your email
    your name or email appears in manifest.authors, manifest.maintainers
                              or manifest.uploader

The last one is the point. For one author on the live collection the first two
signals find 10 artifacts and the union finds 76. Author entries often carry a
github_user and a null email while a Google session carries an email and no
GitHub handle, so the two never meet: matching authors by email alone finds 0 of
that author's 74 authored artifacts. The display name is the only field that
bridges a session and a manifest.

WHAT IS DELIBERATELY NOT A SIGNAL: being able to edit it. "Everything I can
write to" looks like the right rule and is badly wrong. The collection grants
each of its reviewers write access on every model, so for a reviewer that query
returns essentially the whole zoo, 294 of 316 artifacts when it was measured.
Nothing here reads permissions, and nothing should start to.

A name is a weak key. That is acceptable here because this is a LISTING: a
same-name collision shows you one extra row for an artifact that is public
anyway, and grants nothing. Do not reuse this matching to decide permissions.

These are the same rules the My Artifacts page on bioimage.io applies, kept
deliberately in step with it so the two agree. Verified rather than asserted:
run over the same 80 real collection records, this matcher and the website's
return the identical set of ids, and a name nobody carries returns 0 of the 80.
If you change one, change both.

REQUIRES hypha-rpc 0.21.47 or newer, the same floor upload_model.py enforces, and
it is worth checking before you debug anything else. On 0.1.12 a list() with limit
40 or more never returns: the socket closes and the client reconnects in a loop
with no error raised, so it looks like a slow server or a hung script. The same
call on 0.20.72 answers in 0.2 seconds, so 0.20 is enough for THIS script; the
higher floor is named here only so one version satisfies every script in the skill.

    pip install -U "hypha-rpc>=0.21.47"

Pin it like that rather than bare, because without a pin pip resolves by what the
interpreter allows: 0.1.12 declares requires_python >=3.6 and current releases
declare >=3.9, so on Python 3.8 a bare install silently lands on the 0.1.12 this
paragraph is warning about.

An earlier version of this note said 0.20 needs Python 3.9 because of its
websockets dependency. That is wrong about where the Python floor comes from.
Read off the PyPI metadata: 0.20.0 through 0.20.72 declare requires_python >=3.6,
and >=3.9 starts at 0.20.73. So the Python requirement arrives partway through the
0.20 line, not with it, and the floor this skill enforces is above all of it
anyway.
"""
import argparse
import asyncio
import json
import os
import re
import sys
from pathlib import Path

COLLECTION = "bioimage-io/bioimage.io"
SERVER_URL = os.environ.get("HYPHA_SERVER_URL", "https://hypha.aicell.io")
PAGE = 100

# A display name shorter than this is not used as a search key: it drops
# initials and placeholders that would otherwise match half the collection.
MIN_NAME_LENGTH = 3


def normalize(value):
    """Trim, collapse whitespace runs, lowercase. Returns None for anything else."""
    if not isinstance(value, str):
        return None
    out = re.sub(r"\s+", " ", value.strip()).lower()
    return out or None


def matchable_name(user):
    name = normalize((user or {}).get("name"))
    return name if name and len(name) >= MIN_NAME_LENGTH else None


def contributor_entries(manifest):
    """Every authorship entry of a manifest: authors, maintainers, uploader."""
    entries = []
    for key in ("authors", "maintainers"):
        value = (manifest or {}).get(key)
        if isinstance(value, list):
            entries.extend(e for e in value if isinstance(e, dict))
    uploader = (manifest or {}).get("uploader")
    if isinstance(uploader, dict):
        entries.append(uploader)
    return entries


def get_ownership(artifact, user, extra_names=()):
    """
    (is_owner, is_contributor).

    is_owner rests on the user id or the uploader email, never on a name.
    is_contributor is the manifest naming you.
    """
    if not artifact or not user:
        return False, False

    email = normalize(user.get("email"))
    names = {n for n in extra_names if n and len(n) >= MIN_NAME_LENGTH}
    session_name = matchable_name(user)
    if session_name:
        names.add(session_name)

    created_by = artifact.get("created_by")
    is_owner = bool(
        (user.get("id") and created_by == user["id"])
        or (user.get("parent") and created_by == user["parent"])
    )

    manifest = artifact.get("manifest") or {}
    if email and normalize((manifest.get("uploader") or {}).get("email")) == email:
        is_owner = True

    is_contributor = False
    for entry in contributor_entries(manifest):
        if email and normalize(entry.get("email")) == email:
            is_contributor = True
            break
        entry_name = normalize(entry.get("name"))
        if entry_name and entry_name in names:
            is_contributor = True
            break

    return is_owner, is_contributor


def owned_display_names(artifacts, user):
    """
    The names this user signs their OWN uploads with.

    A Hypha session does not reliably carry a usable `name`, and without one
    there is nothing to match an author entry on. So take the name from
    artifacts already PROVED to be theirs: manifest.uploader.name is their own
    account of who they are, in the spelling they used in the author lists. It
    also recovers spellings one stored name would miss, since authors really do
    sign the same name two ways. Nothing is read from an artifact they do not own.
    """
    names = set()
    for artifact in artifacts or []:
        if not get_ownership(artifact, user)[0]:
            continue
        name = normalize(((artifact.get("manifest") or {}).get("uploader") or {}).get("name"))
        if name and len(name) >= MIN_NAME_LENGTH:
            names.add(name)
    return sorted(names)


def identity_keywords(user):
    out = []
    email = normalize((user or {}).get("email"))
    if email:
        out.append(email)
    name = matchable_name(user)
    if name:
        out.append(name)
    return out


async def list_all(am, **query):
    """
    Follow `offset` until a short page. A single list() call is capped.

    Arguments go as real keyword arguments. The `_rkwargs` marker you will see
    in the website's TypeScript is a JavaScript-side convention for turning an
    object into kwargs; passing a dict positionally from Python instead sends
    one positional argument, and the server rejects it with
    "Artifact ID must be a string" because parent_id never arrives.
    """
    items, offset = [], 0
    while True:
        page = await am.list(limit=PAGE, offset=offset, **query)
        page = page.get("items", page) if isinstance(page, dict) else page
        items.extend(page)
        if len(page) < PAGE:
            return items
        offset += PAGE


async def my_artifacts(am, user, staged_only=False):
    """The union, post-filtered. Returns (artifacts, extra_names, counters)."""
    # ONE KEYWORD QUERY PER SIGNAL, never a combined one: Hypha ANDs a keyword
    # list, so [email, name] returns only artifacts carrying BOTH, which for an
    # author whose entries have a null email is none of them.
    keywords = [] if staged_only else identity_keywords(user)

    # THE ID TO FILTER ON IS `parent` WHEN THERE IS ONE, and getting this wrong
    # returns an empty list rather than an error. A session authenticated with a
    # TOKEN, which is what any script is, carries an ephemeral `id` such as
    # `waiting-elderberry-19327878`, while the account that actually created
    # your artifacts is in `parent` (`github|12345678`). Measured: filtering by
    # `id` finds 0 of them. The website filters by `id` and is right to, because
    # a browser session signs in directly and its `id` IS the account. A script
    # is the other case, so it has to prefer `parent`.
    account_id = user.get("parent") or user.get("id")

    tasks = [list_all(am, parent_id=COLLECTION, stage=True)]
    if not staged_only:
        tasks.append(list_all(am, parent_id=COLLECTION, stage="all",
                              filters={"created_by": account_id}))
        tasks.extend(list_all(am, parent_id=COLLECTION, stage="all", keywords=[k])
                     for k in keywords)
    results = await asyncio.gather(*tasks)

    staged = results[0]
    first_pass = [a for group in results for a in group]

    # Second pass for names the session could not supply.
    extra = [n for n in owned_display_names(first_pass, user) if n not in keywords]
    if extra and not staged_only:
        more = await asyncio.gather(
            *(list_all(am, parent_id=COLLECTION, stage="all", keywords=[n]) for n in extra)
        )
        first_pass.extend(a for group in more for a in group)

    # A keyword query returns anything MENTIONING the string, and the staged
    # query is unfiltered (staged artifacts are not keyword indexed at all), so
    # every candidate is re-checked here against the rules above.
    mine, seen = [], set()
    for artifact in first_pass:
        aid = artifact.get("id")
        if aid in seen:
            continue
        is_owner, is_contributor = get_ownership(artifact, user, extra)
        if not (is_owner or is_contributor):
            continue
        seen.add(aid)
        artifact["_is_owner"] = is_owner
        artifact["_is_contributor"] = is_contributor
        mine.append(artifact)

    return mine, extra, {"candidates": len(first_pass), "staged_scanned": len(staged)}


def load_token():
    token = os.environ.get("HYPHA_TOKEN")
    if token:
        return token
    env = Path(os.environ.get("BIOENGINE_ENV_FILE", ".env"))
    if env.exists():
        for line in env.read_text().splitlines():
            line = line.strip()
            if line.startswith("HYPHA_TOKEN="):
                return line.partition("=")[2].strip()
    sys.exit("No HYPHA_TOKEN. Run hypha_login.py first, or set HYPHA_TOKEN.")


async def main(args):
    from hypha_rpc import connect_to_server

    server = await connect_to_server({"server_url": SERVER_URL, "token": load_token()})
    user = dict(server.config.user or {})
    am = await server.get_service("public/artifact-manager")

    mine, extra, counters = await my_artifacts(am, user, staged_only=args.staged)
    if args.type:
        mine = [a for a in mine if a.get("type") == args.type]
    if args.staged:
        mine = [a for a in mine if a.get("staging") is not None]
    mine.sort(key=lambda a: (a.get("type") or "", a.get("alias") or ""))

    if args.json:
        print(json.dumps([
            {"id": a.get("id"), "alias": a.get("alias"), "type": a.get("type"),
             "name": (a.get("manifest") or {}).get("name"),
             "owner": a["_is_owner"], "contributor": a["_is_contributor"],
             "staged": a.get("staging") is not None}
            for a in mine], indent=2))
    else:
        print(f"Signed in as {user.get('email')}  ({user.get('id')})")
        if extra:
            print(f"Names recovered from your own uploads: {', '.join(extra)}")
        print(f"{counters['candidates']} candidates examined, {len(mine)} are yours\n")
        by_type = {}
        for a in mine:
            by_type.setdefault(a.get("type") or "?", []).append(a)
        for kind, group in sorted(by_type.items()):
            print(f"  {kind} ({len(group)})")
            for a in group:
                how = "uploaded" if a["_is_owner"] else "named in"
                mark = " [draft]" if a.get("staging") is not None else ""
                print(f"    {a.get('alias'):28s} {how:9s} {((a.get('manifest') or {}).get('name') or '')[:44]}{mark}")
    # The client's own teardown can raise ConnectionClosedOK and print a traceback after the
    # results, which reads as a failed run when nothing failed. The answer is already printed.
    try:
        await server.disconnect()
    except Exception:
        pass


def _quiet_clean_shutdown(loop):
    """
    Swallow the one exception the client raises on a NORMAL disconnect.

    Its websocket listener runs as a background task, so the close is reported
    through asyncio's exception handler rather than raised where disconnect() is
    called, and no try/except around disconnect() can catch it. Left alone it
    prints a traceback AFTER the results, which reads as a failed run when
    nothing failed.

    ONLY `ConnectionClosedOK`, which is the clean close. This used to drop
    `ConnectionClosedError` as well, and that one means the socket closed
    ABNORMALLY: a connection lost part-way through the listing would have been
    silenced, and the partial result printed as if it were the whole answer.
    Swallowing it also made the sentence above untrue. Anything else, including
    the abnormal close, goes to the default handler and is seen.
    """
    def handler(loop_, context):
        exc = context.get("exception")
        if exc is not None and type(exc).__name__ == "ConnectionClosedOK":
            return
        loop_.default_exception_handler(context)
    loop.set_exception_handler(handler)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description="List the zoo artifacts that are yours.")
    p.add_argument("--type", help="only this type, e.g. model, dataset, application")
    p.add_argument("--staged", action="store_true", help="only unpublished drafts")
    p.add_argument("--json", action="store_true", help="JSON output")
    _args = p.parse_args()

    _loop = asyncio.new_event_loop()
    asyncio.set_event_loop(_loop)
    _quiet_clean_shutdown(_loop)
    try:
        _loop.run_until_complete(main(_args))
    finally:
        _loop.close()
