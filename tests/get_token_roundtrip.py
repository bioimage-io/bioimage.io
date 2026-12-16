#!/usr/bin/env python3
"""Round trip of public/skills/bioengine/scripts/get_token.py with no browser.

The token page's part (generate a token, then `report` it to the login session)
is played by this script from a signed-in connection, exactly the calls the page
makes. Everything else is the real script, run as a subprocess against the real
Hypha server:

    HYPHA_TOKEN=<a signed-in user's token> python tests/get_token_roundtrip.py

SCRIPT_PYTHON=/usr/bin/python3 runs the script under another interpreter (for
example the system Python 3.8, with hypha-rpc in the user site-packages) while
this harness keeps its own.

Checks, each printed as PASS/FAIL with a count at the end:
  - the script prints exactly one stdout line, the token-page URL with the key,
    permission and expires-in it was asked for;
  - .env gets HYPHA_TOKEN, keeps its other lines, replaces an old HYPHA_TOKEN line,
    and is mode 600; .gitignore gains `.env`;
  - the saved token grants the requested permission on the user's workspace;
  - the token (and its first 12 characters) appears nowhere in stdout or stderr.
Runs twice: read_write for 30 days, and admin for 7 days.
"""

from __future__ import annotations

import asyncio
import base64
import json
import os
import stat
import subprocess
import sys
import tempfile
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from hypha_rpc import connect_to_server

SCRIPT = Path(__file__).resolve().parent.parent / "public/skills/bioengine/scripts/get_token.py"
SERVER = "https://hypha.aicell.io"
results: list[tuple[bool, str]] = []


def check(ok: bool, what: str) -> None:
    results.append((ok, what))
    print(f"{'PASS' if ok else 'FAIL'}  {what}", flush=True)


def claims(token: str) -> dict:
    p = token.split(".")[1]
    p += "=" * (-len(p) % 4)
    return json.loads(base64.urlsafe_b64decode(p))


async def one_round(user_token: str, permission: str, expires_in: int) -> None:
    print(f"\n== {permission}, {expires_in} s", flush=True)
    with tempfile.TemporaryDirectory() as d:
        env_file = Path(d) / ".env"
        env_file.write_text("OTHER=keep-me\nHYPHA_TOKEN=old-value\n")
        (Path(d) / ".gitignore").write_text("node_modules/\n")

        # The script must not see any token of ours: it gets the user's token
        # only through the login session.
        child_env = {k: v for k, v in os.environ.items() if k != "HYPHA_TOKEN"}
        proc = await asyncio.create_subprocess_exec(
            # No -I: it would hide a user-site hypha-rpc, which is how a
            # system Python usually has it.
            os.environ.get("SCRIPT_PYTHON", sys.executable), str(SCRIPT),
            "--permission", permission, "--expires-in", str(expires_in),
            "--env-file", str(env_file), "--timeout", "120",
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE, env=child_env,
        )
        url_line = (await asyncio.wait_for(proc.stdout.readline(), 60)).decode().strip()
        q = parse_qs(urlparse(url_line.replace("/#/", "/")).query)
        key = (q.get("key") or [""])[0]
        check(url_line.startswith("https://bioimage.io/#/bioengine/token?"), f"URL points at the token page: {url_line.split('?')[0]}")
        check(len(key) >= 16, f"URL carries a login key ({len(key)} chars)")
        check(q.get("permission") == [permission] and q.get("expires-in") == [str(expires_in)],
              "URL carries the requested permission and expires-in")

        # --- what the token page does when the user presses Generate ---
        user = await connect_to_server({"server_url": SERVER, "token": user_token})
        ws = user.config.workspace
        minted = await user.generate_token({"permission": permission, "expires_in": expires_in})
        login = await user.get_service("public/hypha-login")
        await login.report(key=key, token=minted, workspace=ws, expires_in=expires_in)
        await user.disconnect()
        # -----------------------------------------------------------------

        out, err = await asyncio.wait_for(proc.communicate(), 120)
        out_all = url_line + "\n" + out.decode()
        err_all = err.decode()
        print("  script stderr:\n    " + "\n    ".join(err_all.strip().splitlines()), flush=True)
        check(proc.returncode == 0, f"script exit code 0 (got {proc.returncode})")
        check(out.decode().strip() == "", "stdout holds only the URL line")
        check("Connection lost" not in err_all and "WARNING" not in err_all, "no RPC log noise on stderr")
        check("/" + Path(d).name + "/.gitignore" in err_all, "the .gitignore path is reported with its case intact")

        lines = env_file.read_text().splitlines()
        saved = [ln.split("=", 1)[1] for ln in lines if ln.startswith("HYPHA_TOKEN=")]
        check(len(saved) == 1 and saved[0] != "old-value", "exactly one HYPHA_TOKEN line, old value replaced")
        check("OTHER=keep-me" in lines, "other .env lines kept")
        mode = stat.S_IMODE(env_file.stat().st_mode)
        check(mode == 0o600, f".env mode is {oct(mode)}")
        check(".env" in (Path(d) / ".gitignore").read_text().splitlines(), ".gitignore gained .env")

        if saved:
            tok = saved[0]
            c = claims(tok)
            letter = {"read_write": "rw", "admin": "a", "read": "r"}[permission]
            check(f"ws:{ws}#{letter}" in c.get("scope", "").split(), f"saved token grants {permission} on the user's workspace")
            check(f"wid:{ws}" in c.get("scope", "").split(), "saved token's home workspace is the user's")
            check(ws in err_all and permission in err_all, "script reported the workspace and the permission")
            # Connect with it: the server, not the claims, is the authority.
            s = await connect_to_server({"server_url": SERVER, "token": tok})
            check(s.config.workspace == ws, "a connection with the saved token lands in the user's workspace")
            await s.disconnect()
            for t, label in ((tok, "saved token"), (minted, "minted token")):
                check(t[:12] not in out_all and t[:12] not in err_all, f"{label}'s first 12 chars appear 0 times in the script's output")


async def main() -> int:
    py = os.environ.get("SCRIPT_PYTHON", sys.executable)
    ver = subprocess.run([py, "-c", "import sys, hypha_rpc, importlib.metadata as m; print(sys.version.split()[0], m.version(\"hypha-rpc\"))"],
                         capture_output=True, text=True).stdout.strip()
    print(f"script runs under {py}: python, hypha-rpc = {ver or 'UNKNOWN (import failed)'}", flush=True)
    user_token = os.environ.get("HYPHA_TOKEN")
    if not user_token:
        print("NOT RUN: set HYPHA_TOKEN to a signed-in user's token", file=sys.stderr)
        return 2
    await one_round(user_token, "read_write", 30 * 24 * 3600)
    await one_round(user_token, "admin", 7 * 24 * 3600)
    failed = [w for ok, w in results if not ok]
    print(f"\n{len(results) - len(failed)} of {len(results)} checks passed", flush=True)
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
