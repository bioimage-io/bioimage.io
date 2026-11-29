#!/usr/bin/env python3
"""Check, against a live server, that a committed model counts its weight files and nothing else.

    HYPHA_TOKEN=<token> python3 scripts/verify_download_weights.py
    # or, with the token in a file:
    BIOENGINE_ENV_FILE=/path/to/.env python3 scripts/verify_download_weights.py

It needs `hypha-rpc` and `httpx`, the same two the other scripts here need.

WHY A LIVE CHECK IS NEEDED AT ALL, and why reading the config straight after `create` is not
enough. `put_file` takes a `download_weight` argument, and Hypha MERGES those per-file weights
into `config.download_weights` when the artifact is COMMITTED. So a config that is correct at
creation can still end up counting a sample input or a documentation archive, and the only place
that shows is the committed config. A review found exactly that: both uploaders handed
`download_weight=1` to any file whose name ended `.h5` or `.zip`.

WHAT IT DOES. Two throwaway models in the signed-in user's own workspace, nothing public touched,
both deleted at the end including after a failure:

  CASE 1, the rule this repository now uses. A package holding a real weight in a subdirectory, a
          sample input ending `.h5` and a documentation archive ending `.zip`. After commit the
          config must hold the weight and the zip endpoint and NOTHING else.

  CASE 2, THE CONTROL, and the script is worth nothing without it. The same package, uploaded the
          way the code used to: `download_weight=1` for every file with a weight-like extension.
          After commit the config MUST contain `sample_input.h5`. If it does not, the merge this
          whole check is about did not happen, and case 1 passing would mean nothing.

Exit 0 only when case 1 is clean AND case 2 is dirty.
"""
import asyncio
import os
import sys
from pathlib import Path

import httpx
from hypha_rpc import connect_to_server

SERVER_URL = "https://hypha.aicell.io"

# The descriptor under test. The weight is nested, because a nested weight is the second half of
# the review's finding: the config used to be keyed on a path the uploader never stored.
MANIFEST = {
    "name": "download-weights verification throwaway",
    "description": "created and deleted by scripts/verify_download_weights.py",
    "type": "model",
    "status": "draft",
    "weights": {"pytorch_state_dict": {"source": "weights/model.pt"}},
}

PACKAGE = {
    "weights/model.pt": b"not really a weight",
    "sample_input.h5": b"not a weight either",
    "docs.zip": b"nor this",
    "rdf.yaml": b"name: download-weights verification throwaway\ntype: model\n",
}

# What the code used to do: weight 1 for anything with a weight-like extension. Kept here as the
# control, and deliberately NOT imported from anywhere, so that fixing the real rule cannot
# silently fix the control too.
OLD_RULE_EXTS = (".pt", ".pth", ".onnx", ".h5", ".pb", ".zip")


def _token() -> str:
    """The token, from the environment or from the file the repository's other scripts read."""
    token = os.environ.get("HYPHA_TOKEN")
    if token:
        return token
    env_file = os.environ.get("BIOENGINE_ENV_FILE")
    if not env_file:
        raise SystemExit(
            "No credential. Set HYPHA_TOKEN to a user token, or BIOENGINE_ENV_FILE to a file "
            "holding a HYPHA_TOKEN= line."
        )
    path = Path(env_file)
    if not path.is_file():
        raise SystemExit(f"BIOENGINE_ENV_FILE points at {env_file}, which is not a file.")
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.startswith("HYPHA_TOKEN="):
            return line.split("=", 1)[1].strip().strip('"').strip("'")
    raise SystemExit(f"{env_file} holds no HYPHA_TOKEN= line.")


def _weight_file_paths(manifest: dict) -> list:
    """The rule under test, imported from the uploader rather than restated here."""
    sys.path.insert(0, str(Path(__file__).resolve().parent.parent
                          / "public" / "skills" / "bioimageio-models" / "scripts"))
    import importlib.util
    import types
    if "bioengine" not in sys.modules:          # the uploader imports it at module scope
        pkg = types.ModuleType("bioengine")
        utils = types.ModuleType("bioengine.utils")
        utils.create_file_list_from_directory = lambda directory_path: []
        pkg.utils = utils
        sys.modules["bioengine"] = pkg
        sys.modules["bioengine.utils"] = utils
    spec = importlib.util.spec_from_file_location(
        "upload_model",
        Path(__file__).resolve().parent.parent
        / "public" / "skills" / "bioimageio-models" / "scripts" / "upload_model.py",
    )
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module._weight_file_paths(manifest)


async def _upload(am, artifact_id: str, weight_of) -> None:
    async with httpx.AsyncClient(timeout=60) as client:
        for path, body in PACKAGE.items():
            url = await am.put_file(
                artifact_id=artifact_id, file_path=path, download_weight=weight_of(path)
            )
            put = await client.put(url, content=body)
            if put.status_code not in (200, 204):
                raise RuntimeError(f"PUT {path} -> {put.status_code}")


async def _run_case(am, label: str, weight_of) -> dict:
    created = await am.create(
        type="model",
        manifest=MANIFEST,
        config={"download_weights": {
            **{p: 1 for p in _weight_file_paths(MANIFEST)}, "create-zip-file": 1,
        }},
        stage=True,
    )
    artifact_id = created["id"]
    try:
        await _upload(am, artifact_id, weight_of)
        await am.commit(artifact_id=artifact_id)
        committed = await am.read(artifact_id=artifact_id)
        config = (committed.get("config") or {}).get("download_weights") or {}
        print(f"{label}: committed config.download_weights = {dict(sorted(config.items()))}")
        return config
    finally:
        try:
            await am.delete(artifact_id=artifact_id, delete_files=True, recursive=True)
            print(f"{label}: throwaway deleted")
        except Exception as err:                                  # noqa: BLE001
            print(f"{label}: DELETE FAILED, clean up {artifact_id} by hand: {err}")


async def main() -> int:
    server = await connect_to_server({"server_url": SERVER_URL, "token": _token()})
    am = await server.get_service("public/artifact-manager")

    weight_paths = _weight_file_paths(MANIFEST)
    print(f"the rule under test counts: {weight_paths}")

    new_config = await _run_case(am, "case 1 (current rule)", lambda p: 1 if p in weight_paths else 0)
    old_config = await _run_case(
        am, "case 2 (old rule, the control)", lambda p: 1 if p.endswith(OLD_RULE_EXTS) else 0
    )

    want = {"weights/model.pt": 1, "create-zip-file": 1}
    failures = []

    if dict(new_config) != want:
        failures.append(f"case 1: committed config is {dict(new_config)}, wanted {want}")
    if "sample_input.h5" not in old_config:
        failures.append(
            "case 2: the control did NOT pick up sample_input.h5, so put_file weights are not "
            "merged into the config on this server and case 1 proves nothing"
        )

    print()
    if failures:
        for line in failures:
            print(f"FAIL {line}")
        return 1
    print("PASS case 1 counts the weight and the zip and nothing else, "
          "and the control shows the merge is real")
    return 0


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
