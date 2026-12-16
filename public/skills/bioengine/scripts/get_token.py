#!/usr/bin/env python3
"""Get a Hypha token from the user without them pasting it, and save it to .env.

    python get_token.py [--permission read_write|admin|read] [--expires-in SECONDS]
                        [--workspace WS] [--env-file PATH] [--timeout SECONDS]

What happens:

1. The script opens a login session on Hypha's `public/hypha-login` service and
   prints ONE line on stdout: a bioimage.io token-page URL carrying the session key.
2. Give that URL to the user. They sign in on the page and press Generate. The
   page hands the token to the login session instead of showing it for copying.
   The link lives about 3 minutes: Hypha forgets a login key about 180 s after
   it is issued, whether or not anyone opened it. Send the URL only to a user
   who is at the screen now; a link sent by mail or chat is usually dead before
   it is read. The script waits at most that long and then says the link
   expired.
3. The script picks the token up, writes `HYPHA_TOKEN=...` into the env file
   (replacing an existing line, keeping every other line, mode 600), and adds the
   env file to the neighbouring .gitignore if there is one.

The token itself is never printed, logged, or put on a command line. What is
printed (on stderr) is the workspace, the permission and the expiry date, read
from the token's own claims rather than from what was asked for.

Requirements: Python 3.8+ and `hypha-rpc` (`pip install hypha-rpc`). Both are
checked, and the env file's folder is checked for write access, BEFORE the
URL is printed: the login key is single use, so anything that could fail
after the user has pressed Generate is ruled out first.

Note: the token that arrives is not byte-for-byte the one the page generated.
Hypha's login service re-issues it on the way through. Its workspace,
permission and expiry are unchanged; that is what this script reports.
"""

from __future__ import annotations

import argparse
import asyncio
import base64
import fnmatch
import json
import logging
import os
import re
import sys
import tempfile
import time
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlencode

DEFAULT_SERVER = "https://hypha.aicell.io"
DEFAULT_PAGE = "https://bioimage.io/#/bioengine/token"
LOGIN_SERVICE = "public/hypha-login"
PERMISSIONS = ("read", "read_write", "admin")
# What the token's `scope` claim calls each permission level.
SCOPE_SUFFIX = {"r": "read", "rw": "read_write", "a": "admin"}
MAX_EXPIRES = 365 * 24 * 3600
# Hypha's login service forgets a key about 180 s after start() (measured
# 2026-12-16: a key nobody opened failed at 181 s, three times). start() takes no
# lifetime parameter, so waiting longer than this only delays the failure.
KEY_LIFETIME = 175
EXPIRED = ("the link expired before the token was generated (a login link lives about "
           "3 minutes). Run the script again for a new URL, and send it only to a user "
           "who is at the screen now")


def is_expired_key(msg: str) -> bool:
    """What `check` raises once the server has forgotten the key: a TypeError
    from json.loads(None) on the first call after expiry, and "key does not
    exist" after that."""
    low = msg.lower()
    return "not nonetype" in low or "key does not exist" in low


def eprint(*args: object) -> None:
    print(*args, file=sys.stderr, flush=True)


def token_claims(token: str) -> dict:
    """Decode the JWT payload WITHOUT verifying it. Only used to report what
    the token grants; the server is what enforces it."""
    try:
        payload = token.split(".")[1]
        payload += "=" * (-len(payload) % 4)
        return json.loads(base64.urlsafe_b64decode(payload))
    except Exception:
        return {}


def describe(claims: dict) -> tuple[str | None, str | None, str | None]:
    """(workspace, permission, expiry) as the token itself states them.

    The `wid:` scope names the token's workspace, and `ws:<wid>#rw` its
    permission there. A token that came through the login service also carries
    an extra `ws:<other>#a` entry on a throwaway workspace of its own; that one
    is not what the user granted, so it is ignored.
    """
    parts = (claims.get("scope") or "").split()
    workspace = next((p[4:] for p in parts if p.startswith("wid:")), None)
    permission = None
    if workspace:
        for part in parts:
            if part.startswith(f"ws:{workspace}#"):
                suffix = part.rsplit("#", 1)[1]
                permission = SCOPE_SUFFIX.get(suffix, suffix)
                break
    exp = claims.get("exp")
    expiry = (
        datetime.fromtimestamp(exp, tz=timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
        if isinstance(exp, (int, float))
        else None
    )
    return workspace, permission, expiry


# `HYPHA_TOKEN=x`, `export HYPHA_TOKEN=x`, `HYPHA_TOKEN = x`, with any indent.
_TOKEN_LINE = re.compile(r"^\s*(export\s+)?HYPHA_TOKEN\s*=")


def write_env(env_file: Path, token: str) -> Path:
    """Set HYPHA_TOKEN in env_file, keeping every other line. Written to a
    temporary file created at mode 600 and renamed into place, so the token
    never sits in a world-readable file, not even for a moment. A symlinked
    env file is followed, so the link stays a link and its target is updated.
    Returns the file actually written."""
    target = env_file.resolve()
    lines = target.read_text().splitlines() if target.exists() else []
    kept = [ln for ln in lines if not _TOKEN_LINE.match(ln)]
    kept.append(f"HYPHA_TOKEN={token}")
    target.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=target.parent, prefix=".env.tmp-")
    try:
        os.fchmod(fd, 0o600)
        with os.fdopen(fd, "w") as f:
            f.write("\n".join(kept) + "\n")
        os.replace(tmp, target)
    except BaseException:
        if os.path.exists(tmp):
            os.unlink(tmp)
        raise
    os.chmod(target, 0o600)
    return target


def find_gitignore(env_file: Path) -> Path | None:
    """The nearest .gitignore from the env file's folder up to its git root
    (the first folder holding `.git`). Outside a repository, only the folder
    itself is looked at, so a stray .gitignore higher up is never touched."""
    folder = env_file.parent
    chain = [folder, *folder.parents]
    root = next((i for i, d in enumerate(chain) if (d / ".git").exists()), None)
    for d in chain[: (root + 1) if root is not None else 1]:
        if (d / ".gitignore").exists():
            return d / ".gitignore"
    return None


def ensure_gitignored(env_file: Path) -> str | None:
    """Add the env file to the nearest .gitignore (see find_gitignore) unless a
    pattern there already covers it. Returns what was done, for the summary."""
    gitignore = find_gitignore(env_file)
    if gitignore is None:
        return None
    name = env_file.name
    rel = os.path.relpath(env_file, gitignore.parent).replace(os.sep, "/")
    text = gitignore.read_text()
    patterns = [ln.strip().lstrip("/") for ln in text.splitlines()
                if ln.strip() and not ln.lstrip().startswith(("#", "!"))]
    if any(fnmatch.fnmatch(name, pat) or fnmatch.fnmatch(rel, pat) for pat in patterns):
        return None
    # A bare name with no slash matches at any depth, which is what we want.
    with gitignore.open("a") as f:
        f.write(("" if text.endswith("\n") or not text else "\n") + name + "\n")
    return f"added {name} to {gitignore}"


def preflight(env_file: Path) -> str | None:
    """Everything that could stop the token being saved, checked before a
    login key is spent. Returns an error message, or None."""
    if sys.version_info < (3, 8):
        return f"Python 3.8 or newer is needed, this is {sys.version.split()[0]}"
    target = env_file.resolve()
    folder = target.parent
    while not folder.exists() and folder != folder.parent:
        folder = folder.parent
    if target.is_dir():
        return f"{target} is a folder; --env-file needs a file path such as {target / '.env'}"
    if target.exists() and not os.access(target, os.W_OK):
        return f"{target} is not writable"
    if not os.access(folder, os.W_OK | os.X_OK):
        return f"cannot create files in {folder}"
    try:
        write_probe = tempfile.NamedTemporaryFile(dir=folder, prefix=".env.probe-", delete=True)
        write_probe.close()
    except OSError as err:
        return f"cannot create files in {folder} ({err.strerror})"
    return None


async def fetch_token(args: argparse.Namespace) -> dict:
    from hypha_rpc import connect_to_server

    # Anonymous on purpose: the user may have no token yet, and an expired one
    # in the environment would make the connection itself fail.
    server = await connect_to_server({"server_url": args.server_url})
    try:
        login = await server.get_service(LOGIN_SERVICE)
        started = await login.start()
        # An ObjectProxy, not a dict: index it rather than isinstance-checking it.
        key = started["key"]

        params = {"key": key, "permission": args.permission, "expires-in": args.expires_in}
        if args.workspace:
            params["workspace"] = args.workspace
        print(f"{args.page_url}?{urlencode(params)}", flush=True)
        eprint(
            "Open the URL above, sign in, and press Generate. "
            f"The link works for about 3 minutes. Waiting up to {args.timeout} s for the token..."
        )

        # `check` returns None while the user has not generated yet, and
        # returns the token exactly once: the key is deleted after that.
        deadline = time.monotonic() + args.timeout
        while True:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise TimeoutError(EXPIRED if args.timeout >= KEY_LIFETIME else
                                   f"no token arrived within {args.timeout} s. Run the script again for a new URL")
            try:
                result = await login.check(key=key, timeout=int(min(20, max(1, remaining))), profile=True)
            except Exception as err:
                msg = str(err)
                if is_expired_key(msg):
                    raise TimeoutError(EXPIRED) from None
                if "timeout" in msg.lower() or "timed out" in msg.lower():
                    continue
                # Never echo a remote traceback: keep its last line only.
                last = [ln for ln in msg.splitlines() if ln.strip()][-1:] or [type(err).__name__]
                raise RuntimeError(f"login session failed ({last[0].strip()[:200]})") from None
            if result:
                return dict(result)
            await asyncio.sleep(1)
    finally:
        try:
            await server.disconnect()
        except Exception:
            pass


def main() -> int:
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    p.add_argument("--permission", choices=PERMISSIONS, default="read_write",
                   help="read_write (default) to deploy and manage apps; admin only to register a new worker")
    p.add_argument("--expires-in", type=int, default=30 * 24 * 3600,
                   help="token lifetime in seconds (default 30 days, at most 1 year)")
    p.add_argument("--workspace", default=None, help="a shared workspace; default is the user's own")
    p.add_argument("--env-file", type=Path, default=Path(".env"),
                   help="where to write HYPHA_TOKEN (default ./.env, the folder the worker or app starts from)")
    p.add_argument("--timeout", type=int, default=KEY_LIFETIME,
                   help=f"how long to wait for the user, in seconds (default and maximum {KEY_LIFETIME}: the link expires then)")
    p.add_argument("--server-url", default=DEFAULT_SERVER, help=argparse.SUPPRESS)
    p.add_argument("--page-url", default=DEFAULT_PAGE, help=argparse.SUPPRESS)
    args = p.parse_args()
    args.expires_in = max(1, min(args.expires_in, MAX_EXPIRES))
    args.timeout = max(1, min(args.timeout, KEY_LIFETIME))

    # hypha-rpc sets up its own loggers when it is imported, so import it
    # first and silence them after: nothing it logs should reach the terminal,
    # and a disconnect warning would read as a failure.
    try:
        import hypha_rpc  # noqa: F401
    except ImportError:
        eprint("error: hypha-rpc is not installed (pip install hypha-rpc). Nothing was written.")
        return 1
    logging.basicConfig(level=logging.ERROR)
    # `websocket-client` is the logger old hypha-rpc on Python 3.8 uses, and it
    # does not exist until the first connect, so it is named here explicitly.
    for name in list(logging.root.manager.loggerDict) + ["RPC", "hypha_rpc", "websocket-client"]:
        if name.split(".")[0] in ("RPC", "hypha_rpc", "websocket", "websockets", "websocket-client"):
            logging.getLogger(name).setLevel(logging.CRITICAL)

    env_file = args.env_file.expanduser().absolute()
    problem = preflight(env_file)
    if problem:
        eprint(f"error: {problem}. No URL was issued and nothing was written.")
        return 1

    try:
        result = asyncio.run(fetch_token(args))
    except KeyboardInterrupt:
        eprint("Cancelled. Nothing was written.")
        return 130
    except Exception as err:
        eprint(f"error: {err}. Nothing was written.")
        return 1

    token = result.get("token")
    if not token:
        eprint("error: the login session finished without a token. Nothing was written.")
        return 1

    try:
        written = write_env(env_file, token)
    except Exception as err:
        # The key is spent by now. Say so plainly rather than with a traceback.
        eprint(
            f"error: the token was received but could not be saved to {env_file} "
            f"({type(err).__name__}: {err}). Nothing was written. Fix that, then run "
            "the script again: the user has to press Generate once more."
        )
        return 1
    try:
        ignored = ensure_gitignored(env_file)
    except Exception as err:
        ignored = f"could not update .gitignore ({type(err).__name__}), add {env_file.name} to it yourself"

    workspace, permission, expiry = describe(token_claims(token))
    workspace = workspace or result.get("workspace")
    via = f" (a link to {written})" if written != env_file else ""
    eprint(f"Saved HYPHA_TOKEN to {env_file}{via}, mode 600.")
    if ignored:
        eprint(ignored[0].upper() + ignored[1:] + ".")
    eprint(f"  workspace:  {workspace or 'unknown'}")
    eprint(f"  permission: {permission or 'unknown'}")
    eprint(f"  expires:    {expiry or 'unknown'}")
    if result.get("email"):
        eprint(f"  user:       {result['email']}")
    if permission and permission != args.permission:
        eprint(f"warning: asked for {args.permission}, the user generated {permission}.")
    if args.workspace and workspace and workspace != args.workspace:
        eprint(f"warning: asked for workspace {args.workspace}, the token is for {workspace}.")
    del token
    return 0


if __name__ == "__main__":
    sys.exit(main())
