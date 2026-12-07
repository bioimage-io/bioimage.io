"""Offline tests for index_dataset.py: no network, run with `python3 -m pytest public/datasets`."""
import os
import struct
import sys

import pytest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import index_dataset as ix  # noqa: E402

HERE = os.path.dirname(os.path.abspath(__file__))


# --- plane mapping: must agree with the page's planeAtLevel ----------------

def test_plane_at_level_coarser_takes_the_containing_slice():
    # 9 reference slices down to 4, recorded 4: slice 1 spans 2.25..4.5.
    assert ix.plane_at_level(4, 9, 4) == 1


def test_plane_at_level_finer_takes_a_slice_inside():
    # 4 reference slices up to 9, recorded 1: slice 3 sits at 1.33.
    assert ix.plane_at_level(1, 4, 9) == 3


def test_plane_at_level_identity_and_clamp():
    assert ix.plane_at_level(5, 10, 10) == 5
    assert ix.plane_at_level(9, 10, 3) == 2


# --- read cost --------------------------------------------------------------

HELA_META = {"shape": [6368, 1600, 12000], "chunks": [128, 128, 128], "dtype": "u1"}
ROLES = {"y": 1, "x": 2, "c": None}


def test_read_cost_full_width_slice_of_a_z_chunked_volume():
    cost = ix.read_cost(HELA_META, ROLES, {0: 3184}, None)
    assert cost["chunks"] == 13 * 94
    assert cost["raw_bytes"] == 13 * 94 * 128 ** 3


def test_read_cost_region_counts_only_crossed_chunks():
    region = {"x": 6466, "y": 225, "width": 500, "height": 500}
    # x 6466..6965 crosses chunks 50..54, y 225..724 crosses 1..5
    assert ix.read_cost(HELA_META, ROLES, {0: 623}, region)["chunks"] == 25


# --- ngff entries, from a layout built in memory ----------------------------

def fake_src(shape=(6368, 1600, 12000), axes=("z", "y", "x")):
    meta = {"zarr_format": 2, "shape": list(shape), "chunks": [128] * len(shape), "dtype": "u1",
            "codecs": ["zstd"], "separator": "/", "key_encoding": "v2"}
    small = dict(meta, shape=[max(1, s // 2) for s in shape])
    return {
        "root": "https://example.org/store.zarr/", "attrs": {"multiscales": []},
        "multiscale_path": None,
        "ms": {"datasets": [{"path": "s0", "scale": [5.24, 4.0, 4.0], "translation": None},
                            {"path": "s1", "scale": [10.48, 8.0, 8.0], "translation": None}],
               "axes": list(axes), "axis_types": ["space"] * len(axes), "units": ["nanometer"] * len(axes)},
        "metas": [meta, small],
        "roles": ix.axis_roles(list(axes), len(shape), ["space"] * len(axes)),
    }


def test_volume_without_a_plane_is_refused_with_the_remedy():
    with pytest.raises(ix.IndexError_, match="--plane z="):
        ix.ngff_entry(fake_src(), "a", region={"x": 0, "y": 0, "width": 10, "height": 10}, preflight=False)


def test_expensive_full_slice_is_refused_and_region_is_accepted():
    with pytest.raises(ix.IndexError_, match="GiB"):
        ix.ngff_entry(fake_src(), "a", planes={"z": 5}, preflight=False)
    e = ix.ngff_entry(fake_src(), "a", planes={"z": 5},
                      region={"x": 6466, "y": 225, "width": 500, "height": 500}, preflight=False)
    assert (e["width"], e["height"]) == (500, 500)
    assert e["source"]["planes"] == {"z": 5}
    assert e["source"]["level0_shape"] == [6368, 1600, 12000]
    assert e["source"]["level_shapes"][1] == [3184, 800, 6000]
    assert e["pixel_size"] == {"x": 4.0, "y": 4.0, "unit": "nanometer"}


def test_region_far_edge_is_clamped_and_whole_region_becomes_null():
    src = fake_src(shape=(1, 100, 200))
    e = ix.ngff_entry(src, "a", region={"x": 150, "y": 0, "width": 999, "height": 100}, preflight=False)
    assert e["source"]["region"] == {"x": 150, "y": 0, "width": 50, "height": 100}
    e = ix.ngff_entry(src, "b", region={"x": 0, "y": 0, "width": 200, "height": 100}, preflight=False)
    assert e["source"]["region"] is None


def test_plane_on_a_spatial_axis_is_refused():
    with pytest.raises(ix.IndexError_, match="non-spatial"):
        ix.ngff_entry(fake_src(shape=(1, 100, 200)), "a", planes={"y": 3}, preflight=False)


def test_store_root_with_a_credential_is_refused():
    with pytest.raises(ix.IndexError_, match="never holds"):
        ix.normalise_store_root("https://host/t/SECRET/zarr/abc/")


def test_s3_url_becomes_https():
    assert ix.s3_to_https("s3://bucket/a/b.tif") == "https://bucket.s3.amazonaws.com/a/b.tif"


# --- TIFF header ------------------------------------------------------------

def tiny_tiff(width=1080, height=1080, bits=16, compression=5, ifd_at_end=True):
    entries = [(256, 4, 1, width), (257, 4, 1, height), (258, 3, 1, bits),
               (259, 3, 1, compression), (277, 3, 1, 1), (339, 3, 1, 1)]
    body = b"\0" * 64
    ifd_off = 8 + len(body) if ifd_at_end else 8
    ifd = struct.pack("<H", len(entries))
    for tag, typ, cnt, val in entries:
        packed = struct.pack("<H", val) + b"\0\0" if typ == 3 else struct.pack("<I", val)
        ifd += struct.pack("<HHI", tag, typ, cnt) + packed
    ifd += struct.pack("<I", 0)
    head = b"II" + struct.pack("<HI", 42, ifd_off)
    return head + body + ifd if ifd_at_end else head + ifd + body


def test_tiff_ifd_at_end_of_file_is_found():
    data = tiny_tiff()
    tags = ix.parse_tiff_ifd(lambda off, n: data[off:off + n])
    assert (tags[256], tags[257], tags[258], tags[259]) == (1080, 1080, 16, 5)


# --- YAML out and back ------------------------------------------------------

def sample_doc():
    doc = ix.new_index("demo-set", "Demo: a set", "Two images; one \"quoted\".", "CC0-1.0")
    doc["images"].append(ix.ngff_entry(fake_src(shape=(1, 100, 200)), "img_1", preflight=False))
    doc["images"].append({
        "id": "f1", "width": 10, "height": 10, "dtype": "uint16", "channels": ["DNA", "ER"],
        "source": {"kind": "files", "format": "tiff",
                   "files": [{"channel": "DNA", "url": "https://h/a.tif"},
                             {"channel": "ER", "url": "https://h/b.tif"}]}})
    return doc


def test_yaml_round_trip_through_the_builtin_reader():
    doc = sample_doc()
    text = ix.to_yaml(doc)
    assert ix._mini_yaml_load(text) == doc
    assert ix.validate_index(doc) == []


def test_yaml_round_trip_through_pyyaml_when_installed():
    yaml = pytest.importorskip("yaml")
    doc = sample_doc()
    assert yaml.safe_load(ix.to_yaml(doc)) == doc


# --- validator --------------------------------------------------------------

def test_validator_catches_what_it_is_for():
    doc = sample_doc()
    doc["images"][0]["width"] = 999
    doc["images"][1]["source"]["files"][0]["url"] = "https://h/a.tif?X-Amz-Signature=abc"
    doc["images"].append(dict(doc["images"][1]))
    doc["access"] = {"mode": "public", "token": "x"}
    errs = "\n".join(ix.validate_index(doc))
    assert "do not match the source" in errs
    assert "query string" in errs
    assert "duplicate id" in errs
    assert "never holds a secret" in errs


def test_validator_requires_a_plane_for_a_long_axis():
    doc = sample_doc()
    src = doc["images"][0]["source"]
    src["level0_shape"] = [7, 100, 200]
    src["level_shapes"][0] = [7, 100, 200]
    assert any("none is chosen" in e for e in ix.validate_index(doc))


def test_command_never_records_the_output_path(monkeypatch):
    monkeypatch.setattr(sys, "argv", ["x", "ngff", "https://h/s/", "-o", "out/run-1.yaml", "--id", "a"])
    assert ix._command() == "index_dataset.py ngff https://h/s/ --id a"


@pytest.mark.parametrize("name", sorted(os.listdir(os.path.join(HERE, "examples"))) if os.path.isdir(os.path.join(HERE, "examples")) else [])
def test_shipped_examples_are_valid(name):
    doc = ix.load_index(os.path.join(HERE, "examples", name))
    assert ix.validate_index(doc) == []
    assert "-o " not in doc["indexer"].get("command", "")


def test_annotation_block_ids_are_stable_and_checked():
    doc = sample_doc()
    doc["annotation"] = ix.annotation_block("instance", ["mito", "nuc"])
    assert [l["id"] for l in doc["annotation"]["labels"]] == [1, 2]
    assert ix.validate_index(doc) == []
    doc["annotation"]["labels"].append({"id": 255, "name": "bad"})
    doc["annotation"]["labels"].append({"id": 1, "name": "dup"})
    errs = "\n".join(ix.validate_index(doc))
    assert "255 is ignore" in errs and "used twice" in errs


def test_ground_truth_label_id_must_name_a_label():
    doc = sample_doc()
    doc["annotation"] = ix.annotation_block("instance", ["mito"])
    doc["images"][0]["ground_truth"] = [{"name": "nuc", "label_id": 7, "source": {
        "kind": "ngff", "store_root": "https://h/gt/", "dataset_path": "s1",
        "axes": ["y", "x"], "shape": [100, 200], "planes": None}}]
    assert any("not an id of annotation.labels" in e for e in ix.validate_index(doc))


def test_grow_region_keeps_the_crop_inside_and_the_image_in_bounds():
    assert ix.grow_region({"x": 100, "y": 5, "width": 160, "height": 160}, 512, 12000, 1600) == \
        {"x": 0, "y": 0, "width": 512, "height": 512}
    g = ix.grow_region({"x": 6000, "y": 800, "width": 160, "height": 160}, 512, 12000, 1600)
    assert g == {"x": 5824, "y": 624, "width": 512, "height": 512}
    assert ix.grow_region({"x": 0, "y": 0, "width": 100, "height": 100}, 512, 300, 1600)["width"] == 300


def test_label_plane_must_fit_inside_the_image_at_its_offset():
    src = {"kind": "ngff", "store_root": "https://h/gt/", "dataset_path": "s1", "axes": ["z", "y", "x"],
           "shape": [10, 160, 160], "planes": {"z": 3}, "offset": {"x": 176, "y": 176}}
    assert ix._validate_label_source(src, "gt", 512, 512) == []
    src["offset"] = {"x": 400, "y": 0}
    assert any("does not fit" in e for e in ix._validate_label_source(src, "gt", 512, 512))


def test_ground_truth_on_the_same_grid_is_cut_to_the_image_region():
    img = fake_src(shape=(5, 100, 200))
    seg = fake_src(shape=(5, 100, 200))
    seg["root"] = "https://example.org/seg.zarr/"
    doc = ix.new_index("d", "d", "", "CC0-1.0", annotation=ix.annotation_block("instance", ["nucleus"]))
    region = {"x": 10, "y": 20, "width": 50, "height": 40}
    entry = ix.ngff_entry(img, "a", {"z": 2}, region, preflight=False)
    entry["ground_truth"] = [ix._same_grid_gt("nucleus", seg, img, {"z": 2}, entry["source"]["region"], doc)]
    doc["images"].append(entry)
    gt = entry["ground_truth"][0]
    assert gt["label_id"] == 1 and gt["source"]["region"] == region and gt["source"]["planes"] == {"z": 2}
    assert ix.validate_index(doc) == []


def test_ground_truth_on_another_grid_is_refused():
    with pytest.raises(ix.IndexError_, match="share the image's grid"):
        ix._same_grid_gt("n", fake_src(shape=(5, 250, 500)), fake_src(shape=(5, 100, 200)), {"z": 1}, None, {})


def test_slice_picks_are_bin_midpoints():
    assert ix.slice_picks(570, 3) == [95, 285, 475]


def test_plane_lists_parse():
    assert ix.parse_planes(["t=0,300", "z=21"]) == {"t": [0, 300], "z": [21]}


def test_generic_store_names_take_their_parent():
    assert ix.stem_from_url("https://h/a/20200323_09_small/raw.ome.zarr/") == "20200323_09_small_raw"
    assert ix.stem_from_url("https://h/a/sample-7.ome.zarr/") == "sample-7"


# --- what the annotation service accepts --------------------------------------

def test_label_names_follow_the_annotation_service_rule():
    doc = sample_doc()
    doc["annotation"] = ix.annotation_block("instance", ["mito", "nuc"])
    doc["annotation"]["labels"][0]["name"] = "Mito Chondria"
    assert "must match ^[a-z0-9._-]+$" in "\n".join(ix.validate_index(doc))
    with pytest.raises(ix.IndexError_, match="lower case"):
        ix.annotation_block("instance", ["Nucleus"])


def test_a_changed_store_is_noticed_before_linking():
    src = {"content_hint": "aaaa", "level0_shape": [9, 100, 200]}
    assert ix.source_changed(src, {"content_hint": "aaaa", "level0_shape": [9, 100, 200]}) is None
    assert "content_hint" in ix.source_changed(src, {"content_hint": "bbbb", "level0_shape": [9, 100, 200]})
    assert "level-0 shape" in ix.source_changed(src, {"content_hint": "aaaa", "level0_shape": [9, 100, 300]})


def test_create_dataset_refuses_a_signed_index_before_connecting(tmp_path, monkeypatch):
    import types
    fake = types.ModuleType("hypha_rpc")

    async def _never(*_a, **_k):
        raise AssertionError("must not connect")

    fake.connect_to_server = _never
    monkeypatch.setitem(sys.modules, "hypha_rpc", fake)
    monkeypatch.setenv("HYPHA_TOKEN", "x")
    doc = sample_doc()
    doc["access"] = {"mode": "signed", "credential": "lab-bucket"}
    path = tmp_path / "signed.yaml"
    path.write_text(ix.to_yaml(doc))
    assert ix.validate_index(doc) == []
    assert ix.main(["create-dataset", str(path)]) != 0


def test_an_expensive_region_is_told_about_the_chunk_grid():
    # 128-voxel chunks: a 128x128 region on the grid costs 1 chunk, the same
    # region shifted by 64 crosses 4, and with a tiny budget the refusal names
    # the grid rather than asking for a region the caller already gave.
    src = fake_src()
    with pytest.raises(ix.IndexError_, match="align it to the 128x128"):
        ix.ngff_entry(src, "a", planes={"z": 5}, region={"x": 64, "y": 64, "width": 128, "height": 128},
                      max_read_bytes=128 ** 3 * 2, preflight=False)
    ix.ngff_entry(src, "b", planes={"z": 5}, region={"x": 128, "y": 128, "width": 128, "height": 128},
                  max_read_bytes=128 ** 3 * 2, preflight=False)


def test_recorded_command_can_be_pasted_back(monkeypatch):
    monkeypatch.setattr(sys, "argv", ["x", "ngff", "https://h/s/", "--name", "A name, with spaces"])
    assert ix._command() == "index_dataset.py ngff https://h/s/ --name 'A name, with spaces'"


def test_only_the_index_a_dataset_was_created_from_may_be_opened_into_it():
    stored = sample_doc()
    stored["annotation"] = ix.annotation_block("instance", ["mito", "nuc"])
    same = ix._parse_index_text(ix.to_yaml(stored))
    assert ix.stored_index_mismatch(same, stored) is None
    fewer = dict(same, images=same["images"][:1])
    assert ix.stored_index_mismatch(fewer, stored) is None  # a retry of some images is fine
    assert "created from index" in ix.stored_index_mismatch(dict(same, id="other-set"), stored)
    relabelled = ix._parse_index_text(ix.to_yaml(stored))
    relabelled["annotation"]["labels"][1]["name"] = "er"
    assert "labels differ" in ix.stored_index_mismatch(relabelled, stored)
    assert "licence" in ix.stored_index_mismatch(dict(same, license="CC-BY-4.0"), stored)
    more = dict(same, images=same["images"] + [dict(same["images"][0], id="img_2")])
    assert "img_2" in ix.stored_index_mismatch(more, stored)


def test_create_dataset_into_an_existing_dataset_refuses_a_different_index(tmp_path, monkeypatch):
    """Through main(), with the service faked: the second run names other labels,
    so nothing may be imported and the run must fail."""
    import types
    stored = sample_doc()
    stored["annotation"] = ix.annotation_block("instance", ["mito"])
    stored_path = tmp_path / "stored.yaml"
    stored_path.write_text(ix.to_yaml(stored))
    calls = []

    class Svc:
        async def get_file(self, artifact_id, file_path):
            calls.append(("get_file", file_path))
            return stored_path.as_uri()

        async def import_ngff_image(self, **kw):
            calls.append(("import", kw["stem"]))

        async def probe_ngff_source(self, **kw):
            return {}

    class Server:
        config = {"user": {"id": "u1", "email": "u@example.org"}}

        async def get_service(self, _name):
            return Svc()

        async def disconnect(self):
            pass

    async def connect(_cfg):
        return Server()

    fake = types.ModuleType("hypha_rpc")
    fake.connect_to_server = connect
    monkeypatch.setitem(sys.modules, "hypha_rpc", fake)
    monkeypatch.setenv("HYPHA_TOKEN", "x")

    other = ix._parse_index_text(ix.to_yaml(stored))
    other["annotation"] = ix.annotation_block("instance", ["nuc"])
    other_path = tmp_path / "other.yaml"
    other_path.write_text(ix.to_yaml(other))
    with pytest.raises(ix.IndexError_, match="labels differ"):
        ix.cmd_create_dataset(ix_args(other_path))
    assert ("get_file", "dataset-index.yaml") in calls
    assert not [c for c in calls if c[0] == "import"]

    # The same index again is accepted and imports its images.
    calls.clear()
    ix.cmd_create_dataset(ix_args(stored_path))
    assert ("import", "img_1") in calls


def ix_args(path):
    import argparse
    return argparse.Namespace(index=str(path), dataset="annotation-x", name=None, token_env="HYPHA_TOKEN",
                              server="https://example.org", origin=ix.DEFAULT_ORIGIN, allow_changed=False)
