#!/usr/bin/env python3
"""Offline checks of get_token.py's file handling. No server, no token.

    python tests/get_token_unit.py          # any Python the script supports (3.8+)

Prints PASS/FAIL per check and a count; exits 1 on any failure.
"""

from __future__ import annotations

import importlib.util
import os
import stat
import subprocess
import sys
import tempfile
from pathlib import Path

SCRIPT = Path(__file__).resolve().parent.parent / "public/skills/bioengine/scripts/get_token.py"
spec = importlib.util.spec_from_file_location("get_token", SCRIPT)
gt = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gt)

results = []


def check(ok, what):
    results.append(bool(ok))
    print(f"{'PASS' if ok else 'FAIL'}  {what}", flush=True)


def mode(p):
    return stat.S_IMODE(os.stat(p).st_mode)


print(f"python {sys.version.split()[0]}")

with tempfile.TemporaryDirectory() as d:
    d = Path(d)

    # write_env: every spelling of an old token line is replaced, others kept
    env = d / ".env"
    env.write_text("A=1\nHYPHA_TOKEN=old1\nexport HYPHA_TOKEN=old2\n  HYPHA_TOKEN = old3\nHYPHA_TOKEN_OTHER=keep\n# HYPHA_TOKEN=comment\nB=2\n")
    gt.write_env(env, "NEW")
    lines = env.read_text().splitlines()
    check([ln for ln in lines if "HYPHA_TOKEN" in ln and not ln.startswith(("HYPHA_TOKEN_OTHER", "#"))] == ["HYPHA_TOKEN=NEW"],
          "plain, export and spaced HYPHA_TOKEN lines all replaced by one")
    check({"A=1", "B=2", "HYPHA_TOKEN_OTHER=keep", "# HYPHA_TOKEN=comment"} <= set(lines),
          "other lines kept, including a similarly named variable and a comment")
    check(mode(env) == 0o600, f"mode 600 (got {oct(mode(env))})")

    # write_env through a symlink: the link stays a link, the target is updated
    real = d / "real.env"
    real.write_text("X=1\nHYPHA_TOKEN=old\n")
    link = d / "link.env"
    link.symlink_to(real)
    written = gt.write_env(link, "VIA-LINK")
    check(link.is_symlink(), "a symlinked env file is still a symlink afterwards")
    check("HYPHA_TOKEN=VIA-LINK" in real.read_text().splitlines() and written == real.resolve(),
          "its target holds the new token")

    # ensure_gitignored: .gitignore at the repo root, env file in a subfolder
    repo = d / "repo"
    (repo / ".git").mkdir(parents=True)
    (repo / ".gitignore").write_text("node_modules/\n")
    sub = repo / "apps" / "worker"
    sub.mkdir(parents=True)
    msg = gt.ensure_gitignored(sub / ".env")
    check(msg and ".env" in (repo / ".gitignore").read_text().splitlines(),
          "a subfolder's .env is added to the repo-root .gitignore")
    check(gt.ensure_gitignored(sub / ".env") is None, "a second run adds nothing (idempotent)")
    (repo / ".gitignore").write_text(".env*\n")
    check(gt.ensure_gitignored(sub / ".env") is None, "`.env*` already covers .env")

    # outside a repository, a .gitignore higher up is never touched
    outer = d / "outer"
    (outer / "inner").mkdir(parents=True)
    (outer / ".gitignore").write_text("x\n")
    check(gt.ensure_gitignored(outer / "inner" / ".env") is None and (outer / ".gitignore").read_text() == "x\n",
          "outside a repo, an ancestor's .gitignore is left alone")

    # preflight: a folder that cannot be written is caught BEFORE a key is spent
    ro = d / "readonly"
    ro.mkdir()
    os.chmod(ro, 0o500)
    try:
        problem = gt.preflight(ro / ".env")
        if os.geteuid() == 0:
            check(True, "preflight not testable as root (root can write anywhere); skipped as a PASS is wrong, counted below")
            results.pop()
            print("NOT CHECKED  preflight on a read-only folder (running as root)")
        else:
            check(problem and "cannot create files" in problem, f"preflight refuses a read-only folder ({problem})")
    finally:
        os.chmod(ro, 0o700)
    check(gt.preflight(d / "new" / "deeper" / ".env") is None, "preflight accepts a folder that does not exist yet but can be created")

    # the script itself refuses to start on an unwritable env file, without contacting anyone
    os.chmod(ro, 0o500)
    try:
        if os.geteuid() != 0:
            r = subprocess.run([sys.executable, str(SCRIPT), "--env-file", str(ro / ".env"), "--server-url", "http://127.0.0.1:9"],
                               capture_output=True, text=True, timeout=60)
            check(r.returncode == 1 and r.stdout == "" and "No URL was issued" in r.stderr,
                  "the script exits 1 before printing a URL when the env file cannot be written")
    finally:
        os.chmod(ro, 0o700)

    # CONTROL: the committed version's write_env, run on this interpreter.
    # On 3.8 it must crash (str.removeprefix), which is what this round fixes.
    old_src = subprocess.run(["git", "-C", str(SCRIPT.parent), "show", "4134104c:public/skills/bioengine/scripts/get_token.py"],
                             capture_output=True, text=True)
    if old_src.returncode == 0:
        old_path = d / "old_get_token.py"
        old_path.write_text(old_src.stdout)
        s2 = importlib.util.spec_from_file_location("old_get_token", old_path)
        old = importlib.util.module_from_spec(s2)
        s2.loader.exec_module(old)
        (d / "control.env").write_text("A=1\n")   # an existing line, so the old filter runs
        try:
            old.write_env(d / "control.env", "T")
            crashed = False
        except AttributeError as err:
            crashed = "removeprefix" in str(err)
        expect = sys.version_info < (3, 9)
        check(crashed == expect, f"CONTROL: the previous write_env {'crashes' if crashed else 'works'} on {sys.version.split()[0]} (expected {'crash' if expect else 'works'})")
    else:
        print("NOT CHECKED  control (commit 4134104c not reachable)")

# --- an expired login key is reported as expired, not as a crash
# The two messages `check` was measured to raise once Hypha has forgotten the key
# (2026-12-16): json.loads(None) on the first call, "does not exist" after it.
check(gt.is_expired_key("TypeError: the JSON object must be str, bytes or bytearray, not NoneType"),
      "expired key: the json.loads(None) TypeError is classed as expiry")
check(gt.is_expired_key("Exception: Invalid key, key does not exist"),
      "expired key: 'key does not exist' is classed as expiry")
check(not gt.is_expired_key("TimeoutError: Method call timed out"),
      "an ordinary poll timeout is NOT classed as expiry")
check(not gt.is_expired_key("PermissionError: not allowed"),
      "an unrelated error is NOT classed as expiry")
check(not gt.is_expired_key("TypeError: 'NoneType' object is not subscriptable"),
      "an unrelated NoneType TypeError is NOT classed as expiry")
check(not gt.is_expired_key("Exception: Workspace my-lab does not exist"),
      "an unrelated 'does not exist' is NOT classed as expiry")
check(gt.KEY_LIFETIME < 180, f"the wait is capped below the measured 180 s key lifetime ({gt.KEY_LIFETIME})")
help_out = subprocess.run([sys.executable, "-I", str(SCRIPT), "--help"],
                          capture_output=True, text=True, timeout=60).stdout
check(f"maximum {gt.KEY_LIFETIME}" in help_out, "--help states the maximum wait")

print(f"\n{sum(results)} of {len(results)} checks passed")
sys.exit(0 if all(results) else 1)
