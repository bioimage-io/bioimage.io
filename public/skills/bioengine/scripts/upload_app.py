#!/usr/bin/env python3
"""Upload a BioEngine app the right way: whole-folder, version-bump enforced,
with a dev-iteration workflow: test pre-releases, publish the release once.

Why this exists
---------------
A committed artifact version is IMMUTABLE and its content is what a deploy
runs. Never let a version string point at two different bundles over time
(don't delete+recreate a version to change code, and don't deploy a *staged*
version). Iterate on pre-releases, publish the verified bundle once.

This script deletes no version, and you should not either. On Hypha a delete moves
the later versions onto other versions' files, and the next upload can contain
leftover files of a deleted version: https://github.com/amun-ai/hypha/issues/1072
After every upload it compares the stored files with the folder and exits 1 if they
differ, because versions of your artifact may have been deleted before.

Workflow
--------
  # iterate — each call uploads <version>-dev<N+1> and deploys <app>-dev
  python upload_app.py ./my-app --worker <worker_service_id> --dev
  # an app that calls Hypha itself needs a token: add --hypha-token same
  # ... test the -dev deployment, fix, repeat ...

  # publish — upload the SAME folder as the clean release <version>, then stop
  # <app>-dev. The -dev* pre-releases stay in the version list.
  python upload_app.py ./my-app --worker <worker_service_id> --release

`<version>` is read from manifest.yaml; the local manifest is never modified
(the version is rewritten only in the uploaded copy).
"""
import argparse
import asyncio
import contextlib
import io
import os
import re
import sys

# ⚠ EVERY runtime dependency is imported defensively, and for one reason:
# `--self-test` has to run on a machine with nothing installed, because that is
# the state of the CI runner which guards this file. The job sets up node and
# nothing else.
#
# A plain `import yaml` at module load defeats that completely -- the guard dies
# at the import, before its first test case, and the job goes red for a reason
# that has nothing to do with the rule being guarded. Measured:
#
#     python3 -m venv --without-pip clean
#     clean/bin/python -I upload_app.py --self-test
#     ModuleNotFoundError: No module named 'yaml'
#
# That is worse than a check which skips, because a traceback and a caught
# mutant look the same from the outside.
#
# `pip install bioengine` is still what this script needs to do real work: the
# packer runs HERE, in this interpreter's install, so which files are packed --
# and whether you are told what was left out -- depends on the version you have
# locally and not on the worker's. `main()` says so and exits if anything is
# missing; only `--self-test` gets to run without them.
_MISSING = []

try:
    import yaml
except ImportError as _exc:  # pragma: no cover - exercised by --self-test only
    yaml = None
    _MISSING.append(("PyYAML", _exc))

try:
    from hypha_rpc import connect_to_server
except ImportError as _exc:  # pragma: no cover
    connect_to_server = None
    _MISSING.append(("hypha-rpc", _exc))

try:
    from packaging.version import Version
except ImportError as _exc:  # pragma: no cover
    Version = None
    _MISSING.append(("packaging", _exc))

try:
    from bioengine.utils import create_file_list_from_directory
except ImportError as _exc:  # pragma: no cover
    create_file_list_from_directory = None
    _MISSING.append(("bioengine", _exc))


# ---------------------------------------------------------------------------
# What must never be published, decided HERE rather than delegated upstream
# ---------------------------------------------------------------------------
#
# A committed artifact version is immutable: a file published by mistake cannot
# be edited or removed, only superseded. So a credential that goes up has to be
# revoked, not deleted.
#
# The packer in `bioengine` does exclude these -- but only in versions that have
# the exclusion, and for `.env` only when the app directory sits inside a git
# work tree whose ignore rules happen to name it. Neither condition is under
# this script's control: the packer runs in whatever `bioengine` the reader
# installed, and an app directory is very often not a repository at all. This
# filter therefore repeats the rule locally instead of trusting it. Measured
# against a packer WITH the exclusion, in the three states a directory can be
# in, with `.env`, `.env.local` and `pkg/mod.pyc` planted:
#
#     directory state                 .env       pkg/mod.pyc
#     not a git repo                  PUBLISHED  PUBLISHED
#     git repo, .gitignore covers     excluded   excluded
#     git repo, no .gitignore         PUBLISHED  PUBLISHED
#
# Two of those three are ordinary. The previous version of this script filtered
# `__pycache__` and nothing else, which covered the noise and not the credential.
#
# This is a fixed list of machine-generated and credential-conventional names,
# NOT a secret scanner. A file called `secrets.txt` is still uploaded, and
# pretending otherwise would be the more dangerous claim.
_NEVER_PACKED_DIRS = ("__pycache__", ".git")


def _never_packed(name):
    """Why this relative path must not be published, or None if it may be."""
    parts = [p for p in str(name).replace("\\", "/").split("/") if p]
    for part in parts:
        if part in _NEVER_PACKED_DIRS:
            return "inside %s/" % part
        if part.startswith(".env"):
            # `.env`, `.env.local`, `.env.production`, and direnv's `.envrc`,
            # which conventionally holds `export SECRET=`.
            return "a credential file by convention"
    if parts and parts[-1].endswith(".pyc"):
        return "compiled bytecode"
    return None


def _split_packable(files):
    """(kept, withheld) -- withheld is [(name, reason), ...]."""
    kept, withheld = [], []
    for entry in files:
        name = entry.get("name", "") if isinstance(entry, dict) else str(entry)
        reason = _never_packed(name)
        if reason is None:
            kept.append(entry)
        else:
            withheld.append((name, reason))
    return kept, withheld


def _report_withheld(withheld):
    """Say what was left out. Silence is how a missing file becomes a mystery."""
    if not withheld:
        return
    secrets = [(n, r) for n, r in withheld if "credential" in r]
    for name, reason in secrets:
        # Loud, because a reader who MEANT to ship this has to see it: the
        # alternative to dropping it is publishing it permanently.
        print(
            "WITHHELD: %s is %s and is never uploaded. A published version is "
            "immutable, so a credential sent here could not be withdrawn. "
            "Rename the file if it really belongs in the application." % (name, reason),
            file=sys.stderr,
        )
    quiet = len(withheld) - len(secrets)
    if quiet:
        # One line, not one per file: a previous version of this rule in the
        # worker produced 169 warnings across 13 app directories, 162 of them
        # bytecode, which buried the 5 that mattered.
        print(
            "Left out %d generated file(s) (bytecode and git metadata)." % quiet,
            file=sys.stderr,
        )

SERVER_URL = os.environ.get("HYPHA_SERVER_URL", "https://hypha.aicell.io")


def _read_manifest(directory: str) -> dict:
    with open(os.path.join(directory, "manifest.yaml")) as f:
        return yaml.safe_load(f)


def _version_from_text(text: str) -> str:
    """The manifest's `version` exactly as written.

    `safe_load` reads an unquoted `version: 0.10` as the float 0.1, and
    `str()` of that is "0.1", a different (and usually already used) version.
    BaseLoader keeps every scalar a string, so the digits survive.
    """
    return str(yaml.load(text, Loader=yaml.BaseLoader)["version"]).strip()


def _manifest_version(directory: str) -> str:
    with open(os.path.join(directory, "manifest.yaml")) as f:
        return _version_from_text(f.read())


def _set_files_version(files: list, version: str) -> list:
    """Rewrite manifest.yaml's version in the in-memory file list only."""
    out = []
    for f in files:
        if f["name"] in ("manifest.yaml", "manifest.yml") and f.get("type") == "text":
            m = yaml.safe_load(f["content"])
            m["version"] = version
            f = {**f, "content": yaml.safe_dump(m, sort_keys=False)}
        out.append(f)
    return out


class VersionReadFailed(Exception):
    """The artifact's version list could not be read, so it is NOT known to be empty."""


def _is_missing_artifact(exc: Exception) -> bool:
    """True only when the server positively said this artifact does not exist.

    The not-found case is an ordinary first release, so it must return "no versions".
    Everything else -- a timeout, a dropped connection, an expired token -- must NOT,
    because "I could not find out" and "there is nothing there" lead to opposite actions.

    Matched on the message because the server raises a plain KeyError across RPC, so
    there is no type to catch. Measured against the live artifact manager: a missing
    artifact ends with

        KeyError: "Artifact with ID '<ws>/<alias>' does not exist. Note: ..."

    Both markers are required, and anything unrecognised is treated as a FAILURE rather
    than as absence. That is the safe direction: if the server reworded this tomorrow,
    a first release stops with an error a human can read, instead of carrying on without
    knowing which versions exist.
    """
    text = str(exc)
    return "KeyError" in text and "does not exist" in text


async def _existing_versions(server, artifact_id: str) -> list:
    """The artifact's released versions, or [] if the artifact does not exist yet.

    Raises VersionReadFailed if the list could not be read. Never conflate the two:
    the caller uses this to decide whether a version is already published and how to
    number the next pre-release. An empty list switches both off at once.
    """
    am = await server.get_service("public/artifact-manager")
    try:
        art = await am.read(artifact_id=artifact_id)
    except Exception as e:  # noqa: BLE001 - re-raised below unless it is a clean 404
        if _is_missing_artifact(e):
            return []
        raise VersionReadFailed(
            f"could not read the existing versions of {artifact_id}, so it is not known "
            f"which versions are taken. Nothing was uploaded.\n"
            f"  {e!r}"
        ) from e
    return [v["version"] for v in (art.get("versions") or [])]


async def _stored_files(am, artifact_id: str, version: str, folder: str = "") -> set:
    """Every file of a version. `list_files` answers for one folder at a time."""
    names = set()
    where = {"dir_path": folder} if folder else {}
    for entry in await am.list_files(
        artifact_id=artifact_id, version=version, limit=10000, **where
    ):
        path = f"{folder}/{entry['name']}" if folder else entry["name"]
        if entry.get("type") == "directory":
            names |= await _stored_files(am, artifact_id, version, path)
        else:
            names.add(path)
    return names


async def _exit_if_not_what_was_sent(server, artifact_id, version, files, what_next):
    """STOP unless the new version holds exactly the files this run sent.

    If a version of this artifact was ever deleted, its files may still be where a
    new version is written, and the new version then contains them. Each deleted
    version can do that to one later upload.
    """
    sent = {f["name"] for f in files}
    try:
        am = await server.get_service("public/artifact-manager")
        stored = await _stored_files(am, artifact_id, version)
    except Exception as e:  # noqa: BLE001 - reported, and the exit code says so
        sys.exit(f"ERROR: {artifact_id}@{version} is uploaded, but its files could not be "
                 f"listed, so it is not known whether it is right.\n  {e!r}")
    if stored == sent:
        return
    lines = [f"ERROR: {artifact_id}@{version} is uploaded, but it is not the folder you sent."]
    if stored - sent:
        lines.append(f"  Files that do not belong to it: {', '.join(sorted(stored - sent))}")
        lines.append("  They are left over from a version of this artifact that was deleted.")
    if sent - stored:
        lines.append(f"  Missing files: {', '.join(sorted(sent - stored))}")
    lines.append(f"  Do not use this version, and do not delete it. {what_next}")
    sys.exit("\n".join(lines))


class WorkerWorkspaceUnknown(Exception):
    """The worker's workspace could not be read, so the artifact id is unknown."""


def artifact_workspace(worker):
    """Workspace the app's artifact lives in, read off the RESOLVED worker.

    NOT the caller's. ``upload_app`` puts the bundle in the WORKER's workspace,
    so that is where the artifact id has to point. Building it from
    ``server.config.workspace`` works only when you happen to be signed in as
    that workspace: a personal token makes it ``ws-user-github|<id>`` and every
    later call fails with

        KeyError: "Artifact with ID 'ws-user-github|<id>/<app>' does not exist"

    Take it from ``worker.id`` -- the id of the service hypha actually resolved,
    which is fully qualified as ``<workspace>/<client>:<service>``. Do NOT parse
    the string you passed on the command line. An unqualified id is resolved in
    the CALLER's workspace, not in the public one, so a worker reached as
    ``bioengine-worker`` is in whatever workspace you are signed in to, and a
    guess of ``bioimage-io`` there would aim the release's refusal check at a
    different app that happens to share the id.

    There is no fallback, deliberately. The resolved id always carries the
    answer, so anything else is a bug worth stopping on rather than guessing
    past.
    """
    resolved = getattr(worker, "id", None)
    if isinstance(resolved, str) and "/" in resolved:
        return resolved.split("/", 1)[0]
    raise WorkerWorkspaceUnknown(
        f"the resolved worker service has no workspace-qualified id (got {resolved!r}), "
        f"so there is no way to say where its apps live. Nothing was uploaded."
    )


def _abort_if_elsewhere(returned, derived, did_what):
    """STOP if the upload did not land where this run's id points.

    `upload_app` RETURNS the artifact id it actually wrote. The id this script
    uses is derived from the resolved worker before any upload happens, because
    it has to read the existing versions first, so the two are independent
    answers to the same question. They agree today.

    If they ever disagree, every remaining call in this run is aimed at an
    artifact nothing was written to, so this exits instead of warning. An
    earlier version printed a warning and carried on, which in --dev meant the
    very next line deployed `derived` -- an artifact this run did not upload.
    Continuing is the failure the check exists to prevent.

    `did_what` says what already happened, because the two call sites leave the
    world in different states and a reader has to know which one they are in.
    """
    if isinstance(returned, str) and returned and returned != derived:
        sys.exit(
            f"ERROR: upload_app wrote {returned!r}, but this run is built around "
            f"{derived!r}.\n"
            f"  Already done: {did_what}\n"
            f"  Stopping rather than continuing against an artifact nothing was written to.\n"
            f"  The workspace read off the resolved worker service does not match where the "
            f"upload landed, which is a bug worth reporting with both ids above."
        )


def _app_token(option, own_token) -> dict:
    """What --hypha-token means for the deploy call, as with `bioengine apps run`.

    Without the option nothing is sent, so the worker decides: no token for a new
    app, and the stored one for an app that is updated.
    """
    if option is None:
        print("Note: no --hypha-token was given. A new app gets no token, a running one "
              "keeps the token that the worker has stored. If the app needs one: "
              "--hypha-token same", file=sys.stderr)
        return {}
    if option == "same":
        if not own_token:
            sys.exit("ERROR: --hypha-token same needs --token or HYPHA_TOKEN.")
        return {"hypha_token": own_token}
    return {"hypha_token": option}


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("directory")
    ap.add_argument("--worker", required=True, help="worker service id (…:bioengine-worker)")
    ap.add_argument("--token", default=os.environ.get("HYPHA_TOKEN"))
    ap.add_argument("--hypha-token", metavar="TOKEN",
                    help="with --dev: the token for the app. 'same' gives it the token of this command, "
                         "'' clears a stored one. Default: none for a new app")
    ap.add_argument("--app-id", help="application_id (defaults to the manifest id)")
    ap.add_argument("--disable-gpu", action="store_true", help="deploy the -dev instance CPU-only")
    mode = ap.add_mutually_exclusive_group(required=True)
    mode.add_argument("--dev", action="store_true", help="upload next <version>-devN + deploy <app>-dev")
    mode.add_argument("--release", action="store_true", help="upload clean <version> + stop <app>-dev")
    args = ap.parse_args()
    if args.release and args.hypha_token is not None:
        ap.error("--hypha-token goes with --dev: --release deploys nothing")
    # Before the upload, so a wrong option does not leave a version behind.
    app_token = _app_token(args.hypha_token, args.token) if args.dev else {}

    if _MISSING:
        # Named one per line with the real ImportError, because "pip install
        # bioengine" is not the answer when the thing missing is PyYAML.
        sys.exit(
            "ERROR: this script needs: pip install %s\n%s"
            % (
                " ".join(name for name, _ in _MISSING),
                "\n".join("       (%s: %s)" % (n, e) for n, e in _MISSING),
            )
        )

    manifest = _read_manifest(args.directory)
    base = _manifest_version(args.directory)  # target release, e.g. 0.1.2, read as text
    app_id = args.app_id or manifest["id"]

    server = await connect_to_server({"server_url": SERVER_URL, "token": args.token})
    worker = await server.get_service(args.worker)
    # The artifact lives where upload_app put it, which is the worker's
    # workspace. server.config.workspace is the CALLER's and is wrong whenever
    # you sign in with a personal token; the string in args.worker may not carry
    # a workspace at all, and an unqualified one was resolved in the caller's
    # workspace rather than in the public one, so the resolved service's own id
    # is the only place that always has the answer.
    try:
        artifact_id = f"{artifact_workspace(worker)}/{manifest['id']}"
    except WorkerWorkspaceUnknown as e:
        sys.exit(f"ERROR: {e}")

    files, withheld = _split_packable(
        create_file_list_from_directory(directory_path=args.directory)
    )
    _report_withheld(withheld)
    print("Packing %d file(s) from %s" % (len(files), args.directory), file=sys.stderr)
    # Stop here rather than proceeding on an assumed-empty list. Both paths below
    # read `existing` as authoritative: --release checks it to refuse republishing a
    # version, and --dev numbers the next pre-release from it. A wrong empty
    # switches both off at once.
    try:
        existing = await _existing_versions(server, artifact_id)
    except VersionReadFailed as e:
        sys.exit(f"ERROR: {e}")

    if args.dev:
        dev_re = re.compile(rf"^{re.escape(base)}[-.]dev(\d+)$")
        n = max([int(dev_re.match(v).group(1)) for v in existing if dev_re.match(v)] or [0]) + 1
        version = f"{base}-dev{n}"
        returned = await worker.upload_app(files=_set_files_version(files, version))
        # BEFORE the deploy, not after: deploying `artifact_id` when the bundle
        # went somewhere else starts an app from whatever is already at that id.
        _abort_if_elsewhere(returned, artifact_id,
                            f"the pre-release {version} was uploaded to {returned!r}. "
                            f"Nothing was deployed.")
        await _exit_if_not_what_was_sent(
            server, artifact_id, version, files,
            "Nothing was deployed. Run --dev again: it uploads the next number.")
        await worker.deploy_app(artifact_id=artifact_id, application_id=f"{app_id}-dev",
                                version=version, disable_gpu=args.disable_gpu, **app_token)
        print(f"uploaded + deployed {artifact_id}@{version} as application_id={app_id}-dev")
        print(f"  test it, then when good:  python {sys.argv[0]} {args.directory} --worker {args.worker} --release")
    else:  # --release
        if base in existing:
            sys.exit(f"ERROR: {base} already exists — bump manifest.yaml version for the next release.")
        # The pre-releases stay. Deleting one, even the newest, leaves files behind
        # that the next upload then contains (amun-ai/hypha#1072), so the release
        # would not be the folder it was made from.
        returned = await worker.upload_app(files=_set_files_version(files, base))
        _abort_if_elsewhere(returned, artifact_id,
                            f"the release {base} was uploaded to {returned!r}.")
        await _exit_if_not_what_was_sent(
            server, artifact_id, base, files,
            "Raise `version` in manifest.yaml and run --release again. That can be "
            "needed more than once.")
        print(f"published release {artifact_id}@{base}")
        # After the upload, so a failed release leaves the tested -dev app running.
        dev_app_id = f"{app_id}-dev"
        try:
            await worker.stop_app(application_id=dev_app_id)
            print(f"  stopping {dev_app_id}")
        except Exception as e:  # noqa: BLE001 - the release is out, so only report it
            if "is not currently deployed" in str(e):
                print(f"  {dev_app_id} was not running")
            else:
                print(f"  WARNING: {dev_app_id} could not be stopped and may still run: {e!r}")
        print(f"deploy the release:  worker.deploy_app('{artifact_id}', application_id='{app_id}', version='{base}')"
              "   # plus hypha_token=... if the app needs a token")


def _self_test():
    """Prove the withholding rule still discriminates, in BOTH directions.

    Runs without `bioengine` and without a server, so CI can assert the check
    can still fail before anything reads meaning into a clean run.

    The directory states are simulated AT THIS BOUNDARY rather than by building
    real repositories, and that is the right level for this filter: the arms
    differ only in what the upstream packer hands over, and the whole point of
    filtering here is that the answer must not depend on that.

    Four inputs, each the file list a real packer actually produced -- measured
    2026-12-07 against the packer before and after it gained the exclusion:
    the three directory states under a CURRENT packer, and a fourth under an
    OLD one, which published everything whatever the directory was. All four
    must come out identical. The fourth is what stops the arm-2 case quietly
    assuming a packer version this script cannot control.
    """
    cases = []

    def check(label, got, expected):
        cases.append((label, got, expected))

    # --- the token for the app: only when asked for
    def token(option, own):
        with contextlib.redirect_stderr(io.StringIO()):
            try:
                return _app_token(option, own)
            except SystemExit:
                return "refused"
    check("no option sends no token", token(None, "mine"), {})
    check("same sends the token of the command", token("same", "mine"), {"hypha_token": "mine"})
    check("same without a token is refused", token("same", None), "refused")
    check("another token is sent as it is", token("other", "mine"), {"hypha_token": "other"})
    check("an empty one is sent, so that it clears", token("", "mine"), {"hypha_token": ""})

    # --- and that the deploy call really uses it: the whole --dev path, with stand-ins
    def deployed_with(*options):
        sent = {}

        class Worker:
            async def upload_app(self, files):
                return "ws/my-app"

            async def deploy_app(self, **kwargs):
                sent.update(kwargs)

        class Server:
            async def get_service(self, _):
                return Worker()

        async def connect(_):
            return Server()

        async def nothing(*_):
            return []

        stand_ins = dict(
            _MISSING=[], connect_to_server=connect, create_file_list_from_directory=lambda directory_path: [],
            artifact_workspace=lambda _: "ws", _read_manifest=lambda _: {"id": "my-app"},
            _manifest_version=lambda _: "1.0.0", _set_files_version=lambda files, _: files,
            _existing_versions=nothing, _exit_if_not_what_was_sent=nothing)
        kept, argv = {k: globals().get(k) for k in stand_ins}, sys.argv
        globals().update(stand_ins)
        sys.argv = ["upload_app.py", "my-app", "--worker", "w", "--token", "mine", "--dev", *options]
        try:
            with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
                asyncio.run(main())
        finally:
            globals().update(kept)
            sys.argv = argv
        return sent.get("application_id"), sent.get("hypha_token", "not sent")
    check("--dev alone deploys without a token", deployed_with(), ("my-app-dev", "not sent"))
    check("--dev --hypha-token same deploys with it", deployed_with("--hypha-token", "same"), ("my-app-dev", "mine"))

    # --- the rule, name by name
    for rel in (".env", ".env.local", ".env.production", ".envrc", "nested/.env",
                "a/b/.env.test", "__pycache__/x.pyc", "a/__pycache__/x.pyc",
                ".git/config", "a/.git/config", "mod.pyc", "deep/mod.pyc"):
        check("withheld: %s" % rel, _never_packed(rel) is not None, True)

    # The inclusions. Without these, a rule that refused everything would pass.
    # `environment.yml`/`envs.txt` are the near misses for a substring match on
    # "env", `.gitignore` for a prefix match on ".git", `pyc_notes.md` for ".pyc".
    for rel in ("entry.py", "manifest.yaml", "environment.yml", "envs.txt",
                "src/git_helper.py", "README.md", ".gitignore", "weights.pt",
                "pyc_notes.md", "a/mod.py", "secrets.txt"):
        check("packed: %s" % rel, _never_packed(rel) is None, True)

    # --- the three arms, as file lists rather than as directories
    planted = ["entry.py", "manifest.yaml", "secrets.txt"]
    leaky = planted + [".env", ".env.local", ".envrc", ".git/config",
                       "__pycache__/mod.cpython-311.pyc", "pkg/mod.pyc"]
    # The three directory states a CURRENT packer produces, plus a fourth input:
    # what an OLD packer produces, which is everything in every arm. The fourth
    # matters because "upstream already dropped them" below is true only of a
    # packer that HAS the exclusion -- measured against the real pre-fix packer,
    # all three arms published the lot, arm 2 included. Without this input the
    # arm-2 case silently assumes a version this script does not control.
    arms = {
        "not_a_git_repo": leaky,
        "git_repo_with_ignore": planted,       # a CURRENT packer already dropped them
        "git_repo_without_ignore": leaky,
        "old_packer_any_arm": leaky,           # no exclusions at all, any directory
    }
    outcomes = {}
    for arm, names in arms.items():
        kept, withheld = _split_packable([{"name": n} for n in names])
        outcomes[arm] = sorted(e["name"] for e in kept)
        check("%s: nothing secret survives" % arm,
              [n for n in outcomes[arm] if _never_packed(n)], [])
    check("all three arms agree", len({tuple(v) for v in outcomes.values()}), 1)
    check("and they agree on the APPLICATION files", outcomes["not_a_git_repo"],
          sorted(planted))

    # --- withholding is reported, and reports the name only
    _, withheld = _split_packable([{"name": ".env"}, {"name": "pkg/mod.pyc"}])
    reasons = dict(withheld)
    check("a credential is classed as one", "credential" in reasons.get(".env", ""), True)
    check("bytecode is not classed as a credential",
          "credential" in reasons.get("pkg/mod.pyc", ""), False)

    # --- the new version is compared with what was sent
    class _Store:
        """Lists one folder at a time, as the artifact manager does."""

        def __init__(self, paths):
            self.paths = paths

        async def get_service(self, _):
            return self

        async def list_files(self, artifact_id, version, limit, dir_path=""):
            prefix = f"{dir_path}/" if dir_path else ""
            inside = [p[len(prefix):] for p in self.paths if p.startswith(prefix)]
            return [{"name": p, "type": "file"} for p in inside if "/" not in p] + [
                {"name": d, "type": "directory"}
                for d in sorted({p.split("/")[0] for p in inside if "/" in p})]

    def verdict(stored, sent=("entry.py", "pkg/sub/mod.py")):
        try:
            asyncio.run(_exit_if_not_what_was_sent(
                _Store(stored), "ws/app", "1.0.0", [{"name": n} for n in sent], "NEXT"))
        except SystemExit as e:
            return str(e)
        return "accepted"

    check("the same files are accepted", verdict(["entry.py", "pkg/sub/mod.py"]), "accepted")
    check("a leftover file in a subfolder is named",
          "pkg/sub/old.py" in verdict(["entry.py", "pkg/sub/mod.py", "pkg/sub/old.py"]), True)
    check("a missing file is named", "Missing files: entry.py" in verdict(["pkg/sub/mod.py"]), True)

    # --- the version is read as written, not as a YAML float
    if yaml is not None:
        for text, expected in (("version: 0.10\n", "0.10"), ("version: 2.10\n", "2.10"),
                               ("version: 1.0.0\n", "1.0.0"), ('version: "0.10"\n', "0.10"),
                               ("id: x\nversion: 0.2.10\n", "0.2.10")):
            check("version read as written: %r" % text, _version_from_text(text), expected)
        # the control: the old reading really does lose the digit
        check("control: safe_load turns 0.10 into 0.1",
              str(yaml.safe_load("version: 0.10\n")["version"]), "0.1")
    else:
        print("  NOT CHECKED version reading: PyYAML is not installed")

    bad = 0
    for label, got, expected in cases:
        ok = got == expected
        bad += 0 if ok else 1
        print("  %-4s %s: expected %r, got %r" % ("ok" if ok else "WRONG", label,
                                                  expected, got))
    if bad:
        print("\nself-test FAILED on %d case(s)" % bad, file=sys.stderr)
        sys.exit(1)
    print("\nself-test passed: %d cases; secrets are withheld whatever the packer "
          "hands over, and ordinary files are not." % len(cases))


if __name__ == "__main__":
    if "--self-test" in sys.argv[1:]:
        _self_test()
    else:
        asyncio.run(main())
