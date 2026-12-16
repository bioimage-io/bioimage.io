#!/usr/bin/env python3
"""Upload a BioEngine app the right way: whole-folder, version-bump enforced,
with a dev-iteration workflow that keeps the release namespace clean.

Why this exists
---------------
A committed artifact version is IMMUTABLE and its content is what a deploy
runs. Never let a version string point at two different bundles over time
(don't delete+recreate a version to change code, and don't deploy a *staged*
version). Iterate on throwaway pre-releases, publish the verified bundle once.

Workflow
--------
  # iterate — each call uploads <version>-dev<N+1> and deploys <app>-dev
  python upload_app.py ./my-app --worker <worker_service_id> --dev
  # ... test the -dev deployment, fix, repeat ...

  # publish — stop <app>-dev and WAIT for it to go, delete the throwaway -dev*
  # pre-releases, THEN upload the SAME folder as the clean release <version>
  # (deleting after publishing would re-point the release at a dev bundle, and
  # deleting before the -dev app is really gone is refused)
  python upload_app.py ./my-app --worker <worker_service_id> --release

`<version>` is read from manifest.yaml; the local manifest is never modified
(the version is rewritten only in the uploaded copy).
"""
import argparse
import asyncio
import os
import re
import sys
import time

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
    a first release stops with an error a human can read, instead of silently publishing
    over pre-releases it never tried to delete.
    """
    text = str(exc)
    return "KeyError" in text and "does not exist" in text


async def _existing_versions(server, artifact_id: str) -> list:
    """The artifact's released versions, or [] if the artifact does not exist yet.

    Raises VersionReadFailed if the list could not be read. Never conflate the two:
    the caller uses this to decide whether a version is already published, how to
    number the next pre-release, and which pre-releases to delete before publishing.
    An empty list switches all three of those guards off at once.
    """
    am = await server.get_service("public/artifact-manager")
    try:
        art = await am.read(artifact_id=artifact_id)
    except Exception as e:  # noqa: BLE001 - re-raised below unless it is a clean 404
        if _is_missing_artifact(e):
            return []
        raise VersionReadFailed(
            f"could not read the existing versions of {artifact_id}, so it is not known "
            f"whether pre-releases are waiting to be cleaned up. Nothing was uploaded.\n"
            f"  {e!r}"
        ) from e
    return [v["version"] for v in (art.get("versions") or [])]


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
    guess of ``bioimage-io`` there would aim the release's refusal check and its
    pre-release deletes at a different app that happens to share the id.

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


# How long to wait for a stopped application to actually leave the worker's
# tracking table. The worker's own numbers set the floor: `serve.delete` is
# commented as taking up to 60 s, and after it returns there is a confirmation
# window of 5 polls at 3 s. 180 s is three times that, so a timeout here means
# something is wrong rather than merely slow.
STOP_WAIT_SECONDS = 180
STOP_POLL_SECONDS = 3


async def _wait_until_gone(worker, application_id):
    """Seconds waited once `application_id` is no longer deployed, else None.

    `stop_app` returns as soon as it has STARTED the teardown, so this is what
    makes "stopped" mean stopped. The condition is `get_app_status` reporting
    `NOT_RUNNING`, which the worker returns exactly when the application is
    absent from its deployed-application table -- the same table
    `delete_app_version`'s guard walks, which is why this is the right question
    rather than a sleep or a Ray Serve query.

    The result is always a dict keyed by application id, including for a single
    id, so an absent key means the worker answered about something else. That
    counts as "still there": guessing the other way would resume exactly the
    sequence this wait exists to prevent.
    """
    deadline = time.monotonic() + STOP_WAIT_SECONDS
    started = time.monotonic()
    while True:
        try:
            status = await worker.get_app_status(application_ids=[application_id])
            entry = status.get(application_id) if isinstance(status, dict) else None
            if entry is not None and str(entry.get("status")) == "NOT_RUNNING":
                return time.monotonic() - started
        except Exception as e:  # noqa: BLE001 - a transient read must not end the wait
            print(f"  note: could not read {application_id} status: {e!r}")
        if time.monotonic() >= deadline:
            return None
        await asyncio.sleep(STOP_POLL_SECONDS)


def _abort_if_elsewhere(returned, derived, did_what):
    """STOP if the upload did not land where this run's id points.

    `upload_app` RETURNS the artifact id it actually wrote. The id this script
    uses is derived from the resolved worker before any upload happens, because
    it has to read the existing versions first, so the two are independent
    answers to the same question. They agree today.

    If they ever disagree, every remaining call in this run is aimed at an
    artifact nothing was written to, so this exits instead of warning. An
    earlier version printed a warning and carried on, which in --dev meant the
    very next line deployed `derived` -- an artifact this run did not upload --
    and in --release meant the pre-release cleanup had already been aimed at
    the wrong app. Continuing is the failure the check exists to prevent.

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


async def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("directory")
    ap.add_argument("--worker", required=True, help="worker service id (…:bioengine-worker)")
    ap.add_argument("--token", default=os.environ.get("HYPHA_TOKEN"))
    ap.add_argument("--app-id", help="application_id (defaults to the manifest id)")
    ap.add_argument("--disable-gpu", action="store_true", help="deploy the -dev instance CPU-only")
    mode = ap.add_mutually_exclusive_group(required=True)
    mode.add_argument("--dev", action="store_true", help="upload next <version>-devN + deploy <app>-dev")
    mode.add_argument("--release", action="store_true", help="delete -dev* pre-releases + upload clean <version>")
    args = ap.parse_args()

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
    # version and to find the pre-releases to delete, and --dev numbers the next
    # pre-release from it. A wrong empty switches all three off at once.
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
        await worker.deploy_app(artifact_id=artifact_id, application_id=f"{app_id}-dev",
                                version=version, disable_gpu=args.disable_gpu, hypha_token=args.token)
        print(f"uploaded + deployed {artifact_id}@{version} as application_id={app_id}-dev")
        print(f"  test it, then when good:  python {sys.argv[0]} {args.directory} --worker {args.worker} --release")
    else:  # --release
        if base in existing:
            sys.exit(f"ERROR: {base} already exists — bump manifest.yaml version for the next release.")
        # Stop the pre-release deployment FIRST, before deleting its versions.
        # `--dev` always leaves `<app_id>-dev` running at the newest pre-release,
        # and the worker refuses to delete a version that is deployed:
        #
        #     Version '0.1.2-dev1' of '<ws>/<app>' is currently deployed as
        #     application '<app>-dev'. Stop it first with stop_app().
        #
        # so a --release that deleted first aborted every single time it followed
        # a --dev run. It failed safe (nothing was published), but it also never
        # succeeded, which made the documented dev-then-release workflow a dead
        # end.
        #
        # Unconditional and tolerant. There may be no such deployment at all -- a
        # --release with no --dev before it, or one already stopped by hand -- and
        # that is an ordinary first release, not an error. The worker raises
        # "Application '<id>' is not currently deployed" for that case.
        #
        # AND THEN WAIT FOR IT, which is the part that is easy to miss. `stop_app`
        # is FIRE AND FORGET: it starts the teardown in a background task and
        # returns at once, while the application stays in the worker's tracking
        # table with its `is_deployed` flag still set. That table, and that flag,
        # are exactly what the delete guard walks. So stopping and deleting back to
        # back hits the very refusal the stop was meant to clear -- a round trip is
        # nowhere near the teardown, which covers a `serve.delete` the worker's own
        # comments measure at up to 60 s plus a 5 x 3 s confirmation window.
        #
        # `get_app_status` answers `NOT_RUNNING` precisely when the application is
        # no longer in that table, so that is the condition to poll on rather than
        # a sleep. Anything else (RUNNING, DELETING, DEPLOYING, UNHEALTHY) means it
        # is still there and the delete would still be refused.
        dev_app_id = f"{app_id}-dev"
        dev_stopped = False
        try:
            await worker.stop_app(application_id=dev_app_id)
            dev_stopped = True
            print(f"  stopping {dev_app_id} before deleting its pre-releases")
        except Exception as e:  # noqa: BLE001 - absence is the ordinary first-release case
            print(f"  note: stop_app({dev_app_id}) did not run: {e!r}")
            print(f"        Expected when there is no -dev deployment. The check below "
                  f"confirms that either way, and aborts if it is still up.")

        # Confirm it either way, INCLUDING when the stop above failed. Two reasons
        # not to make this conditional on the stop having succeeded. A stop can
        # fail for a reason that is not absence (a permissions error, a worker that
        # lost the application's record), and then the app is still up. And on a
        # worker older than 0.16.53 the delete below falls through to the
        # artifact-manager, which has NO deployed-version guard at all: there,
        # deleting a deployed version is not refused, it simply happens. So the
        # confirmation is this script's own guard, not a convenience. When there
        # genuinely is no such application the first poll answers NOT_RUNNING, so
        # the ordinary first release pays one status call and no wait.
        waited = await _wait_until_gone(worker, dev_app_id)
        if waited is None:
            sys.exit(
                f"ERROR: {dev_app_id} is still deployed {STOP_WAIT_SECONDS}s after "
                f"{'the stop was requested' if dev_stopped else 'the stop could not be requested'}.\n"
                f"  Nothing was deleted and nothing was published. Deleting a pre-release that "
                f"is still deployed is either refused (0.16.53+) or silently destructive (older "
                f"workers, where the delete falls through to the unguarded artifact-manager), "
                f"and neither is worth risking.\n"
                f"  Check `bioengine apps status` for {dev_app_id} and re-run --release once it "
                f"is gone."
            )
        if dev_stopped:
            print(f"  {dev_app_id} is gone after {waited:.0f}s")
        # Drop the throwaway pre-releases BEFORE publishing. Deleting a version
        # re-points every later version at the preceding slot's payload, so
        # deleting afterwards makes the release silently serve the dev bundle.
        # The pre-releases are the newest versions here, so nothing follows
        # them to shift — and going newest-first keeps that true for each one
        # in turn, which is also what worker.delete_app_version now enforces.
        # Prefer the worker API — it only permits versions tagged '…dev…'. Decide
        # up front whether this worker has it; workers before 0.16.53 do not.
        # Catching the call instead would also catch the guard's refusal and fall
        # through to the unguarded artifact-manager delete, performing exactly the
        # corrupting delete the guard exists to prevent, and printing success.
        dev_re = re.compile(rf"^{re.escape(base)}[-.]dev\d+$")
        delete_version = getattr(worker, "delete_app_version", None)
        am = None
        # At most one, because the loop below stops at the first failure. A list here
        # would be dead generality, and a plural message would misdescribe the state.
        failed: "tuple[str, str] | None" = None
        for v in reversed([v for v in existing if dev_re.match(v)]):
            try:
                if delete_version is not None:
                    await delete_version(artifact_id=artifact_id, version=v)
                else:
                    if am is None:
                        am = await server.get_service("public/artifact-manager")
                    await am.delete(artifact_id=artifact_id, version=v)
                print(f"  deleted pre-release {v}")
            except Exception as e:
                failed = (v, repr(e))
                # STOP. Do not go on to older pre-releases. The loop walks newest-first, so
                # once this delete has failed, `v` still exists and every remaining candidate
                # now has a successor. Deleting one of those is the corrupting delete the
                # comment below says is unsafe: it re-points `v` at the preceding slot's
                # payload. Continuing would also make the abort message a lie, because it
                # says nothing was published and implies the state is retryable, while an
                # older version had already been destroyed under a surviving successor.
                break
        if failed:
            # Abort rather than publish. This is the ONLY moment these deletes are
            # safe: the pre-releases are the newest versions, so nothing follows them
            # to shift. Publish first and each one acquires a successor, after which
            # deleting it re-points that successor at the preceding slot's payload --
            # so the guard then refuses forever and the pre-releases are stuck in the
            # version list for good. Publishing over a failed cleanup trades a
            # retryable error now for an unfixable one later.
            #
            # Printed once, here, and not also at the point of failure. A remote error
            # arrives as a traceback the transport has already truncated mid-frame, so
            # the full repr is what distinguishes a permissions problem from a missing
            # version, and printing it twice only buries it.
            stopped_at, err = failed
            print(f"\nERROR: refusing to publish the release: pre-release {stopped_at} "
                  f"could not be deleted.\n  {err}", file=sys.stderr)
            # Say what DID change. Nothing was published, but the dev deployment
            # was taken down a few lines up, so "nothing was published" on its own
            # would read as "nothing happened" and leave the reader wondering why
            # their -dev app is gone.
            if dev_stopped:
                print(f"  note: {dev_app_id} was stopped before this failure and is still down; "
                      f"re-deploy it with --dev if you want it back.", file=sys.stderr)
            sys.exit("Nothing was published. Fix the cause above and re-run --release; "
                     "the deletes are only safe while these are still the newest versions.")
        returned = await worker.upload_app(files=_set_files_version(files, base))
        # Here the world is already half-changed: the pre-release deletes above
        # ran against `artifact_id`, and the release has landed at `returned`.
        # Say both plainly and exit non-zero rather than printing a success line
        # that names the wrong artifact.
        _abort_if_elsewhere(returned, artifact_id,
                            f"the pre-release cleanup ran against {artifact_id!r}, and the "
                            f"release {base} was then uploaded to {returned!r}.")
        print(f"published release {artifact_id}@{base}")
        # No stop_app here any more: it moved above the deletes, which is the only
        # place it can run and still let them succeed. Reaching this line means
        # every pre-release delete went through, and the worker's guard would have
        # refused each one had `<app_id>-dev` still been deployed on it, so there
        # is nothing left to stop.
        print(f"deploy the release:  worker.deploy_app('{artifact_id}', application_id='{app_id}', version='{base}')")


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
