"""Tests for the OME-TIFF writer in ``colab_service.py``.

Mostly the pure image functions: ``encode_ome_tiff`` is the part that can
silently produce a file every downstream reader misinterprets. Of the service
methods only ``upload_image`` is covered, against a stand-in for the storage.

Run: ``python3 -m pytest public/test_colab_service.py -q``
"""

import asyncio
import importlib.util
import io
import re
from pathlib import Path

import numpy as np
import pytest
import tifffile

# colab_service.py is served to the browser kernel, not packaged, so there is
# no importable module path for it. Load it by location.
_SPEC = importlib.util.spec_from_file_location(
    "colab_service", Path(__file__).with_name("colab_service.py")
)
cs = importlib.util.module_from_spec(_SPEC)
_SPEC.loader.exec_module(cs)


# ---------------------------------------------------------------------------
# normalise_axes
# ---------------------------------------------------------------------------


def test_normalise_axes_moves_leading_channel_axis_last():
    arr = np.zeros((3, 40, 50), dtype=np.uint8)
    assert cs.normalise_axes(arr).shape == (40, 50, 3)


def test_normalise_axes_squeezes_a_trailing_singleton():
    assert cs.normalise_axes(np.zeros((40, 50, 1), dtype=np.uint16)).shape == (40, 50)


def test_normalise_axes_leaves_yxc_alone():
    arr = np.zeros((40, 50, 3), dtype=np.uint8)
    assert cs.normalise_axes(arr).shape == (40, 50, 3)


def test_normalise_axes_leaves_2d_alone():
    assert cs.normalise_axes(np.zeros((40, 50), dtype=np.uint8)).shape == (40, 50)


def test_normalise_axes_does_not_transpose_a_genuinely_small_image():
    # A 3x4 RGB image is pathological but real: shape[0] == 3 must not be read
    # as a channel axis when the other axes are just as small.
    arr = np.zeros((3, 4, 3), dtype=np.uint8)
    assert cs.normalise_axes(arr).shape == (3, 4, 3)


def test_normalise_axes_preserves_values_and_dtype():
    arr = np.arange(2 * 4 * 5, dtype=np.uint16).reshape(2, 4, 5)
    out = cs.normalise_axes(arr)
    assert out.dtype == np.uint16
    assert sorted(out.ravel().tolist()) == sorted(arr.ravel().tolist())


# ---------------------------------------------------------------------------
# build_pyramid
# ---------------------------------------------------------------------------


def test_build_pyramid_halves_until_under_the_floor():
    levels = cs.build_pyramid(np.zeros((2048, 2048), dtype=np.uint8), min_long_axis=512)
    assert [l.shape for l in levels] == [(2048, 2048), (1024, 1024), (512, 512)]


def test_build_pyramid_is_single_level_when_already_small():
    levels = cs.build_pyramid(np.zeros((300, 400), dtype=np.uint8), min_long_axis=512)
    assert len(levels) == 1


def test_build_pyramid_uses_the_long_axis_not_the_area():
    levels = cs.build_pyramid(np.zeros((100, 4000), dtype=np.uint8), min_long_axis=512)
    assert [l.shape for l in levels] == [(100, 4000), (50, 2000), (25, 1000), (12, 500)]


def test_build_pyramid_preserves_dtype_at_every_level():
    for dtype in (np.uint8, np.uint16, np.float32):
        levels = cs.build_pyramid(np.ones((1200, 1200), dtype=dtype), min_long_axis=512)
        assert all(l.dtype == dtype for l in levels)


def test_build_pyramid_does_not_wrap_around_on_uint8():
    # A naive integer mean would overflow; 255 must average to 255, not 0.
    levels = cs.build_pyramid(np.full((1024, 1024), 255, dtype=np.uint8), min_long_axis=512)
    assert levels[-1].min() == 255


def test_build_pyramid_keeps_channels():
    levels = cs.build_pyramid(np.zeros((1024, 1024, 2), dtype=np.uint16), min_long_axis=512)
    assert levels[-1].shape == (512, 512, 2)


def test_build_pyramid_drops_the_odd_edge_rather_than_padding():
    levels = cs.build_pyramid(np.zeros((1025, 1025), dtype=np.uint8), min_long_axis=512)
    assert levels[1].shape == (512, 512)


def test_build_pyramid_downsamples_by_averaging():
    arr = np.array([[0, 100], [100, 200]], dtype=np.uint8)
    tiled = np.tile(arr, (600, 600))  # 1200x1200
    levels = cs.build_pyramid(tiled, min_long_axis=512)
    assert levels[1][0, 0] == 100  # (0+100+100+200)/4


# ---------------------------------------------------------------------------
# encode_ome_tiff -- structure
# ---------------------------------------------------------------------------


def _pages(blob):
    with tifffile.TiffFile(io.BytesIO(blob)) as tf:
        page = tf.pages[0]
        subifds = page.tags["SubIFDs"].value if "SubIFDs" in page.tags else ()
        return {
            "n_pages": len(tf.pages),
            "n_subifds": len(subifds),
            "tiled": page.is_tiled,
            "tile": (page.tilewidth, page.tilelength),
            "compression": int(page.compression),
            "levels": [l.shape for l in tf.series[0].levels],
            "is_ome": tf.is_ome,
        }


def test_encode_writes_levels_as_subifds_of_one_page():
    info = _pages(cs.encode_ome_tiff(np.zeros((2048, 2048), dtype=np.uint8)))
    # One top-level page keeps `imread` returning full resolution; the extra
    # levels hang off it.
    assert info["n_pages"] == 1
    assert info["n_subifds"] == 2
    assert info["levels"] == [(2048, 2048), (1024, 1024), (512, 512)]


def test_encode_writes_512_tiles():
    info = _pages(cs.encode_ome_tiff(np.zeros((1024, 1024), dtype=np.uint8)))
    assert info["tiled"] is True
    assert info["tile"] == (512, 512)


def test_encode_uses_deflate_never_lzw():
    info = _pages(cs.encode_ome_tiff(np.zeros((600, 600), dtype=np.uint8)))
    assert info["compression"] == 32946  # DEFLATE; LZW would be 5
    assert info["compression"] != 5


def test_encode_emits_ome_metadata():
    assert _pages(cs.encode_ome_tiff(np.zeros((600, 600), dtype=np.uint8)))["is_ome"]


def test_encode_has_no_subifds_when_the_image_is_already_small():
    assert _pages(cs.encode_ome_tiff(np.zeros((300, 400), dtype=np.uint8)))["n_subifds"] == 0


def test_encode_levels_matches_encoding_the_array():
    # `encode_ome_tiff` is now a wrapper over `encode_ome_tiff_levels`, so the
    # browser can build the pyramid once, read its length, and hand the same
    # list back to be encoded. The two entry points have to stay equivalent.
    # Compared through the reader rather than byte-for-byte: tifffile stamps a
    # fresh UUID into the OME-XML on every write.
    arr = np.random.default_rng(7).integers(0, 65535, size=(1200, 900), dtype=np.uint16)
    from_array = cs.encode_ome_tiff(arr)
    from_levels = cs.encode_ome_tiff_levels(cs.build_pyramid(arr))
    assert _pages(from_array)["levels"] == _pages(from_levels)["levels"]
    assert np.array_equal(
        tifffile.imread(io.BytesIO(from_array)),
        tifffile.imread(io.BytesIO(from_levels)),
    )


def test_encode_levels_writes_exactly_the_levels_it_is_given():
    # Truncated on purpose: the caller owns the pyramid, so passing two levels
    # of a three-level pyramid must write two, not silently rebuild.
    levels = cs.build_pyramid(np.zeros((2048, 2048), dtype=np.uint8))[:2]
    info = _pages(cs.encode_ome_tiff_levels(levels))
    assert info["n_subifds"] == 1
    assert info["levels"] == [(2048, 2048), (1024, 1024)]


def test_encode_levels_rejects_an_empty_pyramid():
    with pytest.raises(ValueError, match="empty pyramid"):
        cs.encode_ome_tiff_levels([])


# ---------------------------------------------------------------------------
# encode_ome_tiff -- round trip through every reader we depend on
# ---------------------------------------------------------------------------

CASES = [
    ("uint8 rgb", np.random.default_rng(1).integers(0, 256, (700, 900, 3), dtype=np.uint8)),
    ("uint8 gray", np.random.default_rng(2).integers(0, 256, (700, 900), dtype=np.uint8)),
    ("uint16 gray", np.random.default_rng(3).integers(0, 65536, (1100, 1100), dtype=np.uint16)),
    ("uint16 rgb", np.random.default_rng(4).integers(0, 65536, (700, 900, 3), dtype=np.uint16)),
    ("uint16 two channel", np.random.default_rng(5).integers(0, 65536, (700, 900, 2), dtype=np.uint16)),
    ("uint8 rgba", np.random.default_rng(6).integers(0, 256, (700, 900, 4), dtype=np.uint8)),
    ("float32 gray", np.random.default_rng(7).random((600, 800), dtype=np.float32)),
    ("small, no pyramid", np.random.default_rng(8).integers(0, 256, (64, 64), dtype=np.uint8)),
]


@pytest.mark.parametrize("name,arr", CASES, ids=[c[0] for c in CASES])
def test_tifffile_reads_back_the_full_image_bit_exact(name, arr):
    back = tifffile.imread(io.BytesIO(cs.encode_ome_tiff(arr)))
    assert back.shape == arr.shape
    assert back.dtype == arr.dtype
    assert np.array_equal(back, arr)


@pytest.mark.parametrize("name,arr", CASES, ids=[c[0] for c in CASES])
def test_imageio_reads_back_bit_exact_when_given_the_extension(name, arr):
    """``imageio.v3`` is what ``model-finetune`` calls (entry.py:312).

    The extension hint is load-bearing: without it imageio sniffs and picks
    Pillow, which silently downconverts 16-bit RGB to 8-bit. See the
    companion test below, which pins that behaviour so a future imageio
    cannot change it without us noticing.
    """
    iio = pytest.importorskip("imageio.v3")
    back = iio.imread(io.BytesIO(cs.encode_ome_tiff(arr)), extension=".tif")
    assert back.shape == arr.shape
    assert back.dtype == arr.dtype
    assert np.array_equal(back, arr)


def test_imageio_without_an_extension_hint_downgrades_uint16_rgb():
    """Pins the defect that makes ``model-finetune`` lossy for uint16 RGB.

    This asserts BROKEN behaviour on purpose. `_load_image_from_source`
    computes `ext` and then calls `iio.imread(buffer)` without passing it, so
    imageio falls through to Pillow, which cannot hold 16-bit RGB. The file
    itself is correct: the test above proves the same bytes read back exact
    with the hint. If this test starts failing, imageio's dispatch changed
    (or someone fixed the caller) and the note in the design's §9 should be
    revisited.
    """
    iio = pytest.importorskip("imageio.v3")
    arr = np.random.default_rng(9).integers(0, 65536, (600, 800, 3), dtype=np.uint16)
    back = iio.imread(io.BytesIO(cs.encode_ome_tiff(arr)))
    assert back.dtype == np.uint8  # <- the loss
    assert not np.array_equal(back, arr)


def test_coarsest_level_is_readable_and_the_right_size():
    arr = np.random.default_rng(10).integers(0, 256, (2048, 2048), dtype=np.uint8)
    with tifffile.TiffFile(io.BytesIO(cs.encode_ome_tiff(arr))) as tf:
        coarsest = tf.series[0].levels[-1].asarray()
    assert coarsest.shape == (512, 512)
    assert coarsest.dtype == np.uint8


def test_levels_are_consistent_with_the_source_not_noise():
    # A left-dark/right-bright split must survive to the coarsest level.
    arr = np.zeros((1024, 1024), dtype=np.uint8)
    arr[:, 512:] = 200
    with tifffile.TiffFile(io.BytesIO(cs.encode_ome_tiff(arr))) as tf:
        coarse = tf.series[0].levels[-1].asarray()
    assert coarse[:, :200].max() == 0
    assert coarse[:, 300:].min() == 200


# ---------------------------------------------------------------------------
# photometric selection
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "shape,expected",
    [
        ((10, 10), "minisblack"),
        ((10, 10, 2), "minisblack"),
        ((10, 10, 3), "rgb"),
        ((10, 10, 4), "rgb"),
    ],
)
def test_photometric_selection(shape, expected):
    assert cs._photometric_for(np.zeros(shape, dtype=np.uint8)) == expected


# ---------------------------------------------------------------------------
# read_image_native
# ---------------------------------------------------------------------------


def test_read_image_native_preserves_uint16_from_tiff(tmp_path):
    arr = np.random.default_rng(11).integers(0, 65536, (64, 80), dtype=np.uint16)
    path = tmp_path / "src.tif"
    tifffile.imwrite(path, arr)
    out = cs.read_image_native(path)
    assert out.dtype == np.uint16
    assert np.array_equal(out, arr)


def test_read_image_native_rejects_an_unsupported_extension(tmp_path):
    path = tmp_path / "src.bmp"
    path.write_bytes(b"")
    with pytest.raises(ValueError, match="Unsupported extension"):
        cs.read_image_native(path)


def test_read_image_native_expands_a_palette_png(tmp_path):
    """A palette PNG must come back as colour, not as palette indices."""
    from PIL import Image

    path = tmp_path / "pal.png"
    Image.new("P", (32, 32)).save(path)
    out = cs.read_image_native(path)
    assert out.ndim == 3 and out.shape[2] in (3, 4)


def test_full_pipeline_preserves_a_16_bit_tiff_end_to_end(tmp_path):
    """The regression this whole step exists to prevent.

    The old path was read -> min/max stretch to uint8 -> force RGB -> PNG.
    A 16-bit single-channel source came back as 8-bit RGB.
    """
    arr = np.random.default_rng(12).integers(0, 65536, (800, 600), dtype=np.uint16)
    src = tmp_path / "cells.tif"
    tifffile.imwrite(src, arr)

    blob = cs.encode_ome_tiff(cs.read_image_native(src))
    back = tifffile.imread(io.BytesIO(blob))

    assert back.dtype == np.uint16
    assert back.shape == (800, 600)
    assert np.array_equal(back, arr)


# ---------------------------------------------------------------------------
# encode_ome_tiff -- the PAGE geometry, which the round-trip tests cannot see
# ---------------------------------------------------------------------------
#
# Every test above reads the file back with tifffile or imageio and compares
# shape and pixels. Those pass on a file whose pages are labelled with the
# width and height swapped for the channel count, because both readers parse
# the OME-XML series and hand back the original array from the same bytes.
# Measured on the unfixed encoder: all 49 of the tests above passed while a
# (275, 271, 2) array was being written as 275 pages of 2x271.
#
# A reader that believes the page dimensions -- which is what the browser
# viewer does -- saw a 2-pixel-wide strip. So these arms assert the geometry
# directly: page 0's ImageWidth and ImageLength, the page count, and the
# OME-XML's SizeX/SizeY/SizeC.
#
# H, W and every channel count below are mutually distinct on purpose. With
# H == W, or a channel count equal to either, a wrong axis pick can read
# correct by coincidence and the arm proves nothing.

_GEOM_H, _GEOM_W = 275, 271


def _page_geometry(arr):
    """``(width, height, n_pages, SizeX, SizeY, SizeC)`` as stored on disk."""
    buf = io.BytesIO(cs.encode_ome_tiff(arr))
    with tifffile.TiffFile(buf) as tf:
        page = tf.pages[0]
        ome = tf.ome_metadata or ""
        size = {}
        for key in ("SizeX", "SizeY", "SizeC"):
            found = re.search(key + r'="(\d+)"', ome)
            size[key] = int(found.group(1)) if found else None
        return (
            page.imagewidth,
            page.imagelength,
            len(tf.pages),
            size["SizeX"],
            size["SizeY"],
            size["SizeC"],
        )


@pytest.mark.parametrize("channels", [2, 5, 6])
def test_a_channelled_plane_is_not_written_as_one_page_per_row(channels):
    """The defect: a 2-channel plane came back as a ``channels``-wide strip.

    Also covers 5 and 6, which fail for the same reason -- any count outside
    the 3- and 4-sample RGB cases -- and which nobody had measured.
    """
    arr = np.random.default_rng(21).integers(
        0, 65535, (_GEOM_H, _GEOM_W, channels), dtype=np.uint16
    )
    width, height, pages, size_x, size_y, size_c = _page_geometry(arr)

    assert (width, height) == (_GEOM_W, _GEOM_H)
    assert pages == 1
    assert (size_x, size_y, size_c) == (_GEOM_W, _GEOM_H, channels)


@pytest.mark.parametrize("channels", [1, 3, 4])
def test_the_shapes_that_were_already_correct_stay_correct(channels):
    """Guards the cheap fix that would break them.

    Forcing one axes string onto every write fixes 2 channels and breaks
    these. 3 and 4 are the dangerous ones: tifffile writes them as genuine
    interleaved samples under ``photometric="rgb"``, and 1 is the shape
    ``normalise_axes`` produces a 2-D array from.
    """
    arr = np.random.default_rng(22).integers(
        0, 65535, (_GEOM_H, _GEOM_W, channels), dtype=np.uint16
    )
    width, height, pages, size_x, size_y, _ = _page_geometry(arr)

    assert (width, height) == (_GEOM_W, _GEOM_H)
    assert pages == 1
    assert (size_x, size_y) == (_GEOM_W, _GEOM_H)


def test_a_2d_plane_keeps_its_geometry():
    """No samples axis to describe, and ``planarconfig`` is rejected for one."""
    arr = np.random.default_rng(23).integers(
        0, 65535, (_GEOM_H, _GEOM_W), dtype=np.uint16
    )
    width, height, pages, size_x, size_y, size_c = _page_geometry(arr)

    assert (width, height) == (_GEOM_W, _GEOM_H)
    assert pages == 1
    assert (size_x, size_y, size_c) == (_GEOM_W, _GEOM_H, 1)


@pytest.mark.parametrize("channels", [2, 3])
def test_geometry_survives_a_pyramid(channels):
    """Level 0 must be right way round when there are SubIFDs to follow.

    The arms above are single-level. A pyramidal file writes the levels as
    SubIFDs of page 0, and the layout has to be declared on every one of
    them -- a level written the other way round would be a thumbnail with its
    axes swapped.
    """
    arr = np.random.default_rng(24).integers(
        0, 65535, (1100, 901, channels), dtype=np.uint16
    )
    buf = io.BytesIO(cs.encode_ome_tiff(arr))
    with tifffile.TiffFile(buf) as tf:
        assert (tf.pages[0].imagewidth, tf.pages[0].imagelength) == (901, 1100)
        levels = tf.series[0].levels
        assert len(levels) > 1, "this case is meant to produce a pyramid"
        for depth, level in enumerate(levels):
            shape = level.shape
            assert shape[-1] == channels, f"level {depth} lost its channel axis"
            assert shape[0] == arr.shape[0] >> depth
            assert shape[1] == arr.shape[1] >> depth

    buf.seek(0)
    back = tifffile.imread(buf)
    assert back.shape == arr.shape
    assert np.array_equal(back, arr)


def test_the_channelled_pixels_are_still_bit_exact():
    """Geometry is not bought by rearranging the pixels."""
    arr = np.random.default_rng(25).integers(
        0, 65535, (_GEOM_H, _GEOM_W, 2), dtype=np.uint16
    )
    back = tifffile.imread(io.BytesIO(cs.encode_ome_tiff(arr)))
    assert back.shape == arr.shape
    assert back.dtype == arr.dtype
    assert np.array_equal(back, arr)


# ---------------------------------------------------------------------------
# Uploading one image of a mounted folder
# ---------------------------------------------------------------------------


class _Storage:
    """The artifact manager and the storage behind its upload address."""

    def __init__(self, stored=(), status=200):
        self.stored, self.status, self.puts = list(stored), status, []
        self.staged = True

    async def read(self, **_):
        return type("A", (), {"id": "x"})()

    async def edit(self, artifact_id, stage):
        self.staged = True

    async def list_files(self, _artifact, dir_path=None, stage=None, limit=None):
        assert (dir_path, stage) == ("images", True)
        return [{"name": n, "type": "file"} for n in self.stored]

    async def put_file(self, _artifact, file_path):
        assert self.staged, "Artifact must be in staging mode."
        return file_path

    async def fetch(self, url, method="GET", body=None):
        self.puts.append(url)
        return type("R", (), {"status": self.status})()


def _upload(tmp_path, monkeypatch, name, storage):
    monkeypatch.setattr(cs, "_pyfetch", storage.fetch)
    session = cs.ImageImportSession(
        storage, "annotation-a", "n", "", tmp_path, "https://hypha"
    )
    return asyncio.run(session.upload_image(name))


def _png(path):
    cs.Image.fromarray(np.zeros((8, 8), np.uint8)).save(path, format="PNG")


def test_upload_image_sends_the_file(tmp_path, monkeypatch):
    _png(tmp_path / "a.png")
    storage = _Storage()
    assert _upload(tmp_path, monkeypatch, "a.png", storage)["uploaded"] is True
    assert storage.puts == ["images/a.tif"]


def test_upload_image_finds_a_file_with_an_upper_case_extension(tmp_path, monkeypatch):
    # The folder is listed with the extension in lower case.
    _png(tmp_path / "IMG_01.PNG")
    storage = _Storage()
    assert _upload(tmp_path, monkeypatch, "IMG_01.png", storage)["uploaded"] is True
    assert storage.puts == ["images/IMG_01.tif"]


def test_upload_image_says_why_a_file_cannot_be_read(tmp_path, monkeypatch):
    (tmp_path / "broken.png").write_bytes(b"not an image")
    result = _upload(tmp_path, monkeypatch, "broken.png", _Storage())
    assert result["uploaded"] is False and result["error"]


def test_upload_image_says_so_when_the_file_is_gone(tmp_path, monkeypatch):
    result = _upload(tmp_path, monkeypatch, "gone.png", _Storage())
    assert result["uploaded"] is False
    assert result["error"] == "The file is not in the folder any more."


def test_upload_image_reports_a_refused_upload(tmp_path, monkeypatch):
    _png(tmp_path / "a.png")
    result = _upload(tmp_path, monkeypatch, "a.png", _Storage(status=403))
    assert result["uploaded"] is False and "403" in result["error"]


def test_upload_image_never_replaces_one_that_arrived_meanwhile(tmp_path, monkeypatch):
    # Another person's folder may hold a different picture of the same name.
    _png(tmp_path / "a.png")
    storage = _Storage(stored=["a.png", "ab.tif"])
    result = _upload(tmp_path, monkeypatch, "a.png", storage)
    assert result == {"stem": "a", "name": "a.png", "uploaded": True}
    assert storage.puts == []


def test_the_second_image_arrives_after_the_dataset_was_committed(tmp_path, monkeypatch):
    # The annotation service commits the dataset after every upload, and a
    # committed dataset takes no file until it is opened for changes again.
    for name in ("a.png", "b.png"):
        _png(tmp_path / name)
    storage = _Storage()
    monkeypatch.setattr(cs, "_pyfetch", storage.fetch)
    session = cs.ImageImportSession(
        storage, "annotation-a", "n", "", tmp_path, "https://hypha"
    )

    async def both():
        first = await session.upload_image("a.png")
        storage.staged = False
        return first, await session.upload_image("b.png")

    first, second = asyncio.run(both())
    assert first["uploaded"] is True
    assert second == {"stem": "b", "name": "b.tif", "uploaded": True}
