#!/usr/bin/env python3
"""
hypha_login.py - get a Hypha token and store it so only you can read it.

    python hypha_login.py                      # writes ./.env
    python hypha_login.py --env ~/.config/bioimageio/.env
    python hypha_login.py --expires-in 30d     # ask for a longer-lived token
    python hypha_login.py --token-from-stdin   # paste a token you already have

The token IS your identity and your rights. Anyone holding it can edit and
delete anything you can, until it expires. Two rules follow, and this script
enforces both rather than trusting the caller to remember them:

  * the file is created with mode 0600 (owner read/write, nobody else) BEFORE
    the token is written into it, not chmod-ed afterwards. A file written first
    and tightened second is world-readable for the moment in between, which on
    a shared machine is all it takes.
  * the token is never printed, never logged, and never put in a shell command
    this script tells you to run. The usage hints below load it from the file.

MEASURED TOKEN LIFETIMES, against hypha.aicell.io on 2026-12-02, because this
is the question the script has to answer for the user and guessing it wrong
either expires mid-upload or leaves a long-lived credential lying about:

    generate_token() with no expires_in   ->  3600s, one hour
    expires_in = 30 days                  ->  granted exactly
    expires_in = 365 days                 ->  granted exactly
    expires_in = 3 years                  ->  granted exactly

So the default is an hour, which is too short for a large upload, and the
server imposes NO upper bound. That last point is the reason this script has a
default of 30 days rather than passing the largest number that works: nothing
on the server will stop you minting a three-year credential, so the restraint
has to be here.
"""
import argparse
import asyncio
import os
import re
import sys
from pathlib import Path

ENV_KEY = "HYPHA_TOKEN"
SERVER_URL = os.environ.get("HYPHA_SERVER_URL", "https://hypha.aicell.io")
DEFAULT_EXPIRES = 30 * 24 * 3600

_DURATION = re.compile(r"^(\d+)([smhdw]?)$")
_UNITS = {"s": 1, "m": 60, "h": 3600, "d": 86400, "w": 604800, "": 1}


def parse_duration(text: str) -> int:
    """`3600`, `90m`, `12h`, `30d`, `8w` -> seconds."""
    m = _DURATION.match(text.strip().lower())
    if not m:
        raise argparse.ArgumentTypeError(
            f"cannot read {text!r} as a duration. Use 3600, 90m, 12h, 30d or 8w."
        )
    return int(m.group(1)) * _UNITS[m.group(2)]


def write_env_secret(env_path: Path, key: str, value: str) -> None:
    """
    Put `key=value` into a .env file that only the owner can read.

    Every other line is kept as it is, comments and blank lines included, and an
    existing `key=` line is replaced in place. Rewriting the file as a dict of
    the pairs it happened to contain, which is the obvious way to do this, drops
    the comments and reorders what is left.

    The mode is applied in two places on purpose. `os.open` with 0o600 covers a
    file this script creates, where the umask would otherwise decide. `chmod`
    covers a file that already existed with looser permissions, because opening
    an existing file does not change its mode and a token appended to a
    world-readable .env is a world-readable token.
    """
    env_path = env_path.expanduser().resolve()
    env_path.parent.mkdir(parents=True, exist_ok=True)

    lines = []
    if env_path.exists():
        os.chmod(env_path, 0o600)
        lines = env_path.read_text().splitlines()

    replaced = False
    for i, line in enumerate(lines):
        if line.split("=", 1)[0].strip() == key and not line.lstrip().startswith("#"):
            lines[i] = f"{key}={value}"
            replaced = True
            break
    if not replaced:
        lines.append(f"{key}={value}")

    fd = os.open(env_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w") as fh:
        fh.write("\n".join(lines) + "\n")

    # Re-assert it: the open above sets the mode only when it creates the file.
    os.chmod(env_path, 0o600)


def describe(env_path: Path) -> None:
    mode = oct(env_path.stat().st_mode & 0o777)
    print(f"\nToken written to {env_path} (mode {mode}, owner only).")
    print("It was not printed and is not in your shell history.")
    # Deliberately NOT suggesting `python -c "from dotenv import load_dotenv; load_dotenv()"`,
    # which this used to print. It loads the token into a process that then exits, so it leaves
    # the caller's environment untouched and does nothing at all for them.
    print("\nTo use it, load it into the shell you will run the scripts from:")
    print(f"  set -a; . {env_path}; set +a")
    print("  python my_models.py            # now finds $HYPHA_TOKEN")
    print("\nOr, from inside your own Python program:")
    print("  from dotenv import load_dotenv; load_dotenv()   # then os.environ['HYPHA_TOKEN']")


async def obtain_token(expires_in: int) -> str:
    try:
        from hypha_rpc import login as hypha_login
    except ImportError:
        # Keep the floor here in step with MIN_HYPHA_RPC in upload_model.py.
        # Measured, not theorised: on 0.1.12 a 5 GB upload sent every part and then
        # failed on the call that joins them; 0.21.47 completed the same file.
        sys.exit('hypha-rpc is not installed. Run: pip install "hypha-rpc>=0.21.47"')

    print(f"Logging in to {SERVER_URL}")
    print("A browser window will open. If it does not, copy the URL printed below.\n")
    # `expires_in` is passed on its own. The server builds its login URL with
    # the workspace argument OR expires_in, never both: give it a workspace too
    # and the expiry is dropped silently and you get the one-hour default back.
    token = await hypha_login({"server_url": SERVER_URL, "expires_in": expires_in})
    if not token:
        sys.exit("Login failed, no token received.")
    return token


def read_token_from_stdin() -> str:
    if sys.stdin.isatty():
        sys.exit(
            "--token-from-stdin expects the token on standard input, so that it "
            "is never a command-line argument: other users can read those out of "
            "the process list. Use:  pbpaste | python hypha_login.py "
            "--token-from-stdin   (or xclip -o | ... on Linux)"
        )
    token = sys.stdin.read().strip()
    if not token:
        sys.exit("No token on standard input.")
    return token


def main() -> None:
    p = argparse.ArgumentParser(
        description="Log in to Hypha and store the token so only you can read it."
    )
    p.add_argument("--env", type=Path, default=Path(".env"),
                   help="where to write the token (default: ./.env)")
    p.add_argument("--expires-in", type=parse_duration, default=DEFAULT_EXPIRES,
                   metavar="DURATION",
                   help="how long the token stays valid: 12h, 30d, 8w (default: 30d). "
                        "The server enforces no maximum, so this is the only limit there is.")
    p.add_argument("--token-from-stdin", action="store_true",
                   help="read an existing token from standard input instead of logging in")
    args = p.parse_args()

    if args.token_from_stdin:
        token = read_token_from_stdin()
    else:
        token = asyncio.run(obtain_token(args.expires_in))

    write_env_secret(args.env, ENV_KEY, token)
    describe(args.env.expanduser().resolve())


if __name__ == "__main__":
    main()
