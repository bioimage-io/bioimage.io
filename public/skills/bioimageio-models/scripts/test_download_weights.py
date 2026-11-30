#!/usr/bin/env python3
"""`_download_weights_config` in upload_model.py: no token, no network, no package directory.

    python3 test_download_weights.py

A separate file from test_upload_model.py, which covers the large-file upload path and is 459
lines of its own stub machinery; this needed none of it.

WHY IT MATTERS. Hypha attributes a download to the entry in `config.download_weights` whose KEY
matches what was fetched, so a model created without one has its weight downloads go uncounted for
good, and nothing later in the flow adds it. Measured 2026-11-27: 22 of 185 models in the
collection were in that state.

These are the SAME cases the website's `src/utils/downloadWeights.ts` is tested against, on
purpose: a model uploaded through the page and one uploaded through this script must end up with
the same config, and two test files that do not share their cases are how they drift.
"""
import importlib.util
import sys
import types
from pathlib import Path

HERE = Path(__file__).resolve().parent


def _load():
    if "bioengine" not in sys.modules:
        pkg = types.ModuleType("bioengine")
        utils = types.ModuleType("bioengine.utils")
        utils.create_file_list_from_directory = lambda directory_path: []
        pkg.utils = utils
        sys.modules["bioengine"] = pkg
        sys.modules["bioengine.utils"] = utils
    spec = importlib.util.spec_from_file_location("upload_model", HERE / "upload_model.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


CASES = [
    ("two weight formats both counted",
     {"type": "model", "weights": {"pytorch_state_dict": {"source": "weights.pt"},
                                   "onnx": {"source": "model.onnx"}}},
     {"download_weights": {"weights.pt": 1, "model.onnx": 1, "create-zip-file": 1}}),

    # A NESTED SOURCE, which this uploader stores under its relative path, directories and all.
    # It is here because the invariant below could not fail without it: every other case has a
    # top-level source, so a rule that dropped the directory would have looked identical.
    ("a nested source keeps its directory, because that is where it is stored",
     {"type": "model", "weights": {"a": {"source": "weights/model.pt"}}},
     {"download_weights": {"weights/model.pt": 1, "create-zip-file": 1}}),

    # `./weights.pt` and `weights.pt` are the same stored file, and the counter compares against
    # the stored path, so a `./` key would match nothing.
    ("a ./ prefix is stripped",
     {"type": "model", "weights": {"a": {"source": "./weights.pt"}}},
     {"download_weights": {"weights.pt": 1, "create-zip-file": 1}}),

    # The spec allows a remote source. It is not a file in this artifact, so an entry for it could
    # never be matched and would only be noise.
    ("a remote source is dropped",
     {"type": "model", "weights": {"r": {"source": "https://example.com/w.pt"},
                                   "l": {"source": "w.pt"}}},
     {"download_weights": {"w.pt": 1, "create-zip-file": 1}}),

    ("a path two formats share appears once",
     {"type": "model", "weights": {"a": {"source": "w.pt"}, "b": {"source": "./w.pt"}}},
     {"download_weights": {"w.pt": 1, "create-zip-file": 1}}),

    # Only weight files count, which is the instruction. A dataset has none, and a zip entry on
    # its own would count a download that instruction excludes.
    ("a non-model counts nothing", {"type": "dataset", "weights": {"a": {"source": "w.pt"}}}, {}),
    ("a model with no weights section counts nothing", {"type": "model"}, {}),
    ("an empty weights section counts nothing", {"type": "model", "weights": {}}, {}),
    ("entries with no source count nothing",
     {"type": "model", "weights": {"a": {}, "b": None}}, {}),
]


def main() -> int:
    derive = _load()._download_weights_config
    failures = 0
    for label, manifest, want in CASES:
        got = derive(manifest)
        ok = got == want
        failures += 0 if ok else 1
        print("%-4s %-44s %s" % ("ok" if ok else "FAIL", label, got))

    # THE SPELLING IS THE POINT, asserted as a literal: the zip endpoint is
    # /artifacts/<id>/create-zip-file, so an underscored key matches no request and counts nothing.
    keys = derive({"type": "model", "weights": {"a": {"source": "w.pt"}}})["download_weights"]
    ok = "create-zip-file" in keys and "create_zip_file" not in keys
    failures += 0 if ok else 1
    print("%-4s %-44s %s" % ("ok" if ok else "FAIL",
                             "the zip key is hyphenated, not underscored", sorted(keys)))

    # THE PER-FILE WEIGHT, which a review found to be a SECOND rule that disagreed with the one
    # above. Hypha merges the download_weight passed to put_file into config.download_weights when
    # the artifact is committed, so a loose rule there puts a non-weight file into the counted set
    # whatever the config said at creation. This script used to give weight 1 to any file ending
    # .pt .pth .onnx .h5 .pb or .zip.
    weight_paths = _load()._weight_file_paths
    PER_FILE = [
        # label, manifest, package path, the weight it must get
        ("a declared weight file is counted",
         {"type": "model", "weights": {"a": {"source": "weights.pt"}}}, "weights.pt", 1),
        ("a sample input with a weight extension is NOT counted",
         {"type": "model", "weights": {"a": {"source": "weights.pt"}}}, "sample_input.h5", 0),
        ("a documentation archive is NOT counted",
         {"type": "model", "weights": {"a": {"source": "weights.pt"}}}, "docs.zip", 0),
        ("a weight in a subdirectory is counted under its stored path",
         {"type": "model", "weights": {"a": {"source": "weights/model.pt"}}},
         "weights/model.pt", 1),
        ("and not under its bare file name, which is not what is stored",
         {"type": "model", "weights": {"a": {"source": "weights/model.pt"}}}, "model.pt", 0),
        ("a remote weight gives no local file a weight",
         {"type": "model", "weights": {"a": {"source": "https://example.org/w.pt"}}}, "w.pt", 0),
        ("a dataset's files are never weights",
         {"type": "dataset", "weights": {"a": {"source": "weights.pt"}}}, "weights.pt", 0),
    ]
    for label, manifest, rel_path, want in PER_FILE:
        got = 1 if rel_path in weight_paths(manifest) else 0
        ok = got == want
        failures += 0 if ok else 1
        print("%-4s %-44s %s -> %d" % ("ok" if ok else "FAIL", label, rel_path, got))

    # AND THE TWO RULES AGREE. The previous version of this compared the config keys with
    # `_weight_file_paths`, and the config is BUILT from that function, so it could not fail: a
    # reviewer called it tautological and was right. It is stated over an INDEPENDENT set of
    # package paths now, including files that are not weights, and asks the same question of each:
    # does it get a per-file weight of 1, and does the config hold a key for it? The two answers
    # must agree for every path.
    CANDIDATES = [
        "weights.pt", "model.onnx", "w.pt", "weights/model.pt", "model.pt",
        "sample_input.h5", "docs.zip", "rdf.yaml", "cover.png",
    ]
    for label, manifest, _want in CASES:
        config = derive(manifest).get("download_weights", {})
        counted = set(weight_paths(manifest))
        mismatches = [p for p in CANDIDATES if (p in config) != (p in counted)]
        ok = not mismatches
        failures += 0 if ok else 1
        print("%-4s %-44s %s" % ("ok" if ok else "FAIL",
                                 "config keys match the counted files",
                                 mismatches or "agree on all %d paths" % len(CANDIDATES)))

    total = len(CASES) + 1 + len(PER_FILE) + len(CASES)
    print("\n%d case(s), %d failed" % (total, failures))
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
