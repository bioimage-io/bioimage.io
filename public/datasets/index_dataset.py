#!/usr/bin/env python3
"""Build a BioImage.IO dataset index: a small YAML file that lists remote images
without copying them.

The format is specified in dataset-index.md next to this script
(https://bioimage.io/datasets/dataset-index.md). An index holds, for every
image, everything a browser needs to read it straight from where it already
lives: the store root or file URLs, the axes, the pyramid levels, the
2D plane of a volume and the region of a large image. Nothing is resolved
again from the provider when the index is opened.

Standard library only, Python 3.8 or newer, so it runs anywhere:

    curl -sO https://bioimage.io/datasets/index_dataset.py
    python3 index_dataset.py ngff https://host/path/image.ome.zarr/ -o my-dataset.yaml
    python3 index_dataset.py validate my-dataset.yaml

Subcommands:

    ngff           one or more OME-Zarr images (2D, or chosen planes of a volume)
    openorganelle  2D slices through the ground-truth crops of an OpenOrganelle volume
    jump           fields of view of a JUMP Cell Painting plate (one TIFF per channel)
    files          2D image files (PNG, JPEG, TIFF) listed by URL or under a bucket prefix
    validate       check an index against the format, optionally re-reading every source
    create-dataset create a Colab annotation dataset from an index (needs `pip install hypha-rpc`)

It reads metadata and, per source, one small object to prove the browser can
fetch it (HTTP 200 and a CORS header). It never decodes pixels.
"""

import argparse
import datetime as _dt
import hashlib
import json
import math
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

FORMAT = "bioimageio-dataset-index"
FORMAT_VERSION = "0.1.0"
INDEXER_VERSION = "0.1.0"

# The origin the page is served from. A source must allow it to be read
# cross-origin, because the browser fetches chunks and files directly.
DEFAULT_ORIGIN = "https://bioimage.io"

# Default ceiling on the decoded bytes needed to show ONE image at full
# resolution. A full-width slice of a z-chunked volume can cost gigabytes
# (every chunk the plane crosses is fetched whole), so an entry above this is
# refused unless a region is given or the caller allows it explicitly.
DEFAULT_MAX_READ_BYTES = 256 * 1024 * 1024

# Same rules the annotation service applies at import, so an index this script
# accepts is one the service accepts.
DECODABLE_CODECS = frozenset(
    {"blosc", "lz4", "zstd", "gzip", "zlib", "transpose", "bytes", "crc32c"}
)
NUMERIC_DTYPES = frozenset({"b1", "i1", "u1", "i2", "u2", "i4", "u4", "f2", "f4", "f8"})
V3_TO_V2_DTYPE = {
    "bool": "b1", "int8": "i1", "uint8": "u1", "int16": "i2", "uint16": "u2",
    "int32": "i4", "uint32": "u4", "int64": "i8", "uint64": "u8",
    "float16": "f2", "float32": "f4", "float64": "f8",
}
V2_TO_NAME = {
    "b1": "bool", "i1": "int8", "u1": "uint8", "i2": "int16", "u2": "uint16",
    "i4": "int32", "u4": "uint32", "i8": "int64", "u8": "uint64",
    "f2": "float16", "f4": "float32", "f8": "float64",
}
ITEMSIZE = {"b1": 1, "i1": 1, "u1": 1, "i2": 2, "u2": 2, "i4": 4, "u4": 4,
            "i8": 8, "u8": 8, "f2": 2, "f4": 4, "f8": 8}
IMPLICIT_AXES = ["t", "c", "z", "y", "x"]
ID_RE = re.compile(r"^[A-Za-z0-9._-]+$")
DATASET_ID_RE = re.compile(r"^[a-z0-9][a-z0-9._-]*$")
SOURCE_KINDS = ("ngff", "files")
FILE_FORMATS = ("tiff", "png", "jpeg")
ACCESS_MODES = ("public", "signed")
TASK_TYPES = ("instance", "semantic", "classification")
# Label ids land in exported masks; 0 is background and 255 is the uint8 ignore value.
LABEL_ID_MIN, LABEL_ID_MAX = 1, 254
# The annotation service's rule for a label name: it is also a folder name.
LABEL_NAME_RE = re.compile(r"^[a-z0-9._-]+$")
USER_AGENT = "bioimageio-index-dataset/" + INDEXER_VERSION


class IndexError_(Exception):
    """A source or an index that cannot be used, with a reason meant for the
    person who gave it."""


# --------------------------------------------------------------------------
# HTTP
# --------------------------------------------------------------------------

def s3_to_https(url):
    """`s3://bucket/key` -> the bucket's public virtual-host HTTPS URL."""
    if url.startswith("s3://"):
        bucket, _, key = url[5:].partition("/")
        return "https://%s.s3.amazonaws.com/%s" % (bucket, key)
    return url


def http_get(url, headers=None, byte_range=None, retries=3):
    """(status, headers, body) for a GET. 4xx is returned, not raised."""
    hdrs = {"User-Agent": USER_AGENT}
    hdrs.update(headers or {})
    if byte_range is not None:
        hdrs["Range"] = "bytes=%d-%d" % byte_range
    last = None
    for attempt in range(retries):
        req = urllib.request.Request(url, headers=hdrs)
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                return resp.status, {k.lower(): v for k, v in resp.headers.items()}, resp.read()
        except urllib.error.HTTPError as exc:
            if exc.code < 500:
                return exc.code, {k.lower(): v for k, v in (exc.headers or {}).items()}, b""
            last = exc
        except (urllib.error.URLError, OSError) as exc:
            last = exc
        time.sleep(1.5 * (attempt + 1))
    raise IndexError_("Could not fetch %s: %s" % (url, last))


_JSON_CACHE = {}


def get_json(url):
    if url in _JSON_CACHE:
        return _JSON_CACHE[url]
    _JSON_CACHE[url] = value = _get_json(url)
    return value


def _get_json(url):
    status, _h, body = http_get(url)
    if status == 404:
        return None
    if status >= 400:
        raise IndexError_("%s returned HTTP %d." % (url, status))
    try:
        return json.loads(body.decode("utf-8"))
    except ValueError:
        raise IndexError_("%s is not JSON." % url)


def check_cors(url, origin, byte_range=None):
    """Raise unless `url` answers 200/206 with a CORS header `origin` may read."""
    status, headers, _ = http_get(url, headers={"Origin": origin}, byte_range=byte_range)
    if status >= 400:
        raise IndexError_(
            "%s returned HTTP %d. The metadata is readable but the data is not." % (url, status))
    allow = headers.get("access-control-allow-origin", "")
    if allow not in ("*", origin):
        raise IndexError_(
            "%s does not allow cross-origin reads from %s (Access-Control-Allow-Origin: %s). "
            "The browser reads the data directly, so the source's CORS policy has to permit it."
            % (url, origin, allow or "absent"))


def s3_list(prefix_url, delimiter="/", max_keys=None):
    """List a public S3 prefix. Yields ('prefix', url) and ('key', url, size).

    `prefix_url` is https://bucket.s3.amazonaws.com/some/prefix/ or s3://bucket/prefix/.
    """
    url = s3_to_https(prefix_url)
    parsed = urllib.parse.urlparse(url)
    host = parsed.netloc
    prefix = parsed.path.lstrip("/")
    if host.endswith(".s3.amazonaws.com") or ".s3." in host:
        base = "%s://%s/" % (parsed.scheme, host)
    else:
        # Path-style endpoint (MinIO, EMBL S3, ...): first path segment is the bucket.
        bucket, _, prefix = prefix.partition("/")
        base = "%s://%s/%s/" % (parsed.scheme, host, bucket)
    token = None
    count = 0
    ns = "{http://s3.amazonaws.com/doc/2006-03-01/}"
    while True:
        q = {"list-type": "2", "prefix": prefix}
        if delimiter:
            q["delimiter"] = delimiter
        if token:
            q["continuation-token"] = token
        status, _h, body = http_get(base + "?" + urllib.parse.urlencode(q))
        if status >= 400:
            raise IndexError_("Listing %s returned HTTP %d; is the bucket public?" % (url, status))
        root = ET.fromstring(body)
        for cp in root.findall(ns + "CommonPrefixes"):
            yield ("prefix", base + cp.find(ns + "Prefix").text)
        for c in root.findall(ns + "Contents"):
            key = c.find(ns + "Key").text
            size = int(c.find(ns + "Size").text)
            if key.endswith("/"):
                continue
            yield ("key", base + key, size)
            count += 1
            if max_keys and count >= max_keys:
                return
        if root.findtext(ns + "IsTruncated") != "true":
            return
        token = root.findtext(ns + "NextContinuationToken")


# --------------------------------------------------------------------------
# OME-Zarr layout (mirrors the annotation service's rules)
# --------------------------------------------------------------------------

def normalise_store_root(url):
    url = s3_to_https(url.strip())
    if not url.lower().startswith(("http://", "https://")):
        raise IndexError_("Store root must be an http(s) or s3:// URL, got %r." % url)
    if "?" in url or "#" in url:
        raise IndexError_(
            "Store root must not contain a query string or fragment: a Zarr client appends the "
            "chunk key to the root, so anything after '?' lands in the middle of every chunk URL.")
    if re.search(r"/t/[^/]+/", url):
        raise IndexError_(
            "This store root carries a path-form credential (/t/<token>/). An index never holds "
            "a secret: index the store with access mode 'signed' and give the credential to the "
            "dataset owner's workspace instead (see dataset-index.md, Access).")
    return url.rstrip("/") + "/"


def read_zarr_node(root, path=""):
    """{'attrs', 'array' (meta doc or None), 'zarr_format'} for a group or array."""
    base = root + (path.strip("/") + "/" if path else "")
    doc = get_json(base + "zarr.json")
    if isinstance(doc, dict) and doc.get("zarr_format") == 3:
        attrs = doc.get("attributes") or {}
        return {"attrs": attrs, "array": doc if doc.get("node_type") == "array" else None,
                "zarr_format": 3}
    attrs = get_json(base + ".zattrs") or {}
    array = get_json(base + ".zarray")
    if array is None and not attrs and get_json(base + ".zgroup") is None:
        if get_json(base + "attributes.json") is not None:
            raise IndexError_(
                "%s is an N5 container. Format 0.1.0 indexes OME-Zarr only, because the page "
                "reads Zarr and has no N5 reader; use the Zarr copy of this data if the "
                "provider offers one." % base)
        raise IndexError_("Nothing Zarr-like at %s (no zarr.json, .zattrs, .zarray or .zgroup)." % base)
    return {"attrs": attrs, "array": array, "zarr_format": 2}


def parse_multiscales(attrs, multiscale_path=None):
    if isinstance(attrs.get("ome"), dict) and "multiscales" in attrs["ome"]:
        attrs = attrs["ome"]
    ms = attrs.get("multiscales")
    if not isinstance(ms, list) or not ms:
        raise IndexError_(
            "Not an OME-Zarr image: no 'multiscales' in its attributes. Point at the group "
            "that holds the pyramid, not at the array or the bucket root.")
    chosen = None
    if multiscale_path:
        chosen = next((m for m in ms if isinstance(m, dict) and str(m.get("name")) == multiscale_path), None)
        if chosen is None:
            raise IndexError_("No multiscale named %r." % multiscale_path)
    else:
        chosen = next((m for m in ms if isinstance(m, dict)), None)
    datasets = []
    for d in chosen.get("datasets") or []:
        if isinstance(d, dict) and d.get("path"):
            scale, translation = None, None
            for t in d.get("coordinateTransformations") or []:
                if t.get("type") == "scale":
                    scale = t.get("scale")
                elif t.get("type") == "translation":
                    translation = t.get("translation")
            datasets.append({"path": str(d["path"]), "scale": scale, "translation": translation})
    if not datasets:
        raise IndexError_("The multiscale has no datasets, so there are no levels to read.")
    raw_axes = chosen.get("axes")
    if isinstance(raw_axes, list) and raw_axes:
        axes = [str(a.get("name", "")).lower() if isinstance(a, dict) else str(a).lower() for a in raw_axes]
        types = [(str(a.get("type")).lower() if isinstance(a, dict) and a.get("type") else None) for a in raw_axes]
        units = [(a.get("unit") if isinstance(a, dict) else None) for a in raw_axes]
    else:
        axes, types, units = list(IMPLICIT_AXES), [None] * 5, [None] * 5
    return {"datasets": datasets, "axes": axes, "axis_types": types, "units": units}


def channel_axis(axes, types):
    typed = [i for i, t in enumerate(types[: len(axes)]) if t == "channel"]
    if len(typed) > 1:
        raise IndexError_("The store declares %d axes of type 'channel'; at most one is allowed." % len(typed))
    if typed:
        return typed[0]
    if any(t for t in types):
        return -1
    return axes.index("c") if "c" in axes else -1


def axis_roles(axes, rank, types):
    y = axes.index("y") if "y" in axes else -1
    x = axes.index("x") if "x" in axes else -1
    c = channel_axis(axes, types)
    if not (len(axes) == rank and y >= 0 and x >= 0):
        if rank < 2:
            raise IndexError_("Array has rank %d; need at least 2 dimensions." % rank)
        y, x, c = rank - 2, rank - 1, -1
    return {"y": y, "x": x, "c": c if c >= 0 else None}


def parse_array_meta(doc):
    if doc.get("zarr_format") == 3:
        grid = (doc.get("chunk_grid") or {}).get("configuration") or {}
        enc = doc.get("chunk_key_encoding") or {}
        enc_name = str(enc.get("name") or "default")
        sep = (enc.get("configuration") or {}).get("separator") or ("." if enc_name == "v2" else "/")
        codecs = [str(c.get("name")) for c in doc.get("codecs") or [] if isinstance(c, dict)]
        return {"zarr_format": 3, "shape": [int(s) for s in doc.get("shape") or []],
                "chunks": [int(s) for s in grid.get("chunk_shape") or []],
                "dtype": normalise_dtype(doc.get("data_type")), "codecs": codecs,
                "separator": sep, "key_encoding": enc_name}
    codecs = [str(f["id"]) for f in doc.get("filters") or [] if isinstance(f, dict) and f.get("id")]
    comp = doc.get("compressor")
    if isinstance(comp, dict) and comp.get("id"):
        codecs.append(str(comp["id"]))
    return {"zarr_format": 2, "shape": [int(s) for s in doc.get("shape") or []],
            "chunks": [int(s) for s in doc.get("chunks") or []],
            "dtype": normalise_dtype(doc.get("dtype")), "codecs": codecs,
            "separator": str(doc.get("dimension_separator") or "."), "key_encoding": "v2"}


def normalise_dtype(dtype):
    if not dtype or not isinstance(dtype, str):
        return ""
    return V3_TO_V2_DTYPE.get(dtype, dtype.lstrip("<>|="))


def chunk_key(meta, index):
    if meta.get("key_encoding") == "v2" or meta.get("zarr_format") == 2:
        return meta.get("separator", ".").join(str(i) for i in index)
    sep = meta.get("separator", "/")
    return "c" + sep + sep.join(str(i) for i in index)


def channel_names(attrs):
    if isinstance(attrs.get("ome"), dict):
        attrs = dict(attrs, **attrs["ome"])
    omero = attrs.get("omero")
    chans = omero.get("channels") if isinstance(omero, dict) else None
    if not isinstance(chans, list) or not chans:
        return None
    names = []
    for i, c in enumerate(chans):
        label = c.get("label") or c.get("name") if isinstance(c, dict) else None
        names.append(str(label) if label else "channel-%d" % i)
    return names if any(not n.startswith("channel-") for n in names) else None


def content_hint(attrs):
    """Same definition the annotation service records, so the two can be compared."""
    return hashlib.sha256(json.dumps(attrs, sort_keys=True).encode("utf-8")).hexdigest()[:16]


def plane_at_level(index, reference_size, level_size):
    """Where level-0 slice `index` lands on a level with `level_size` slices.

    Same rule as the page's `planeAtLevel`: floor when the level is coarser
    (the slice whose range contains the recorded one), ceiling when finer."""
    if reference_size == level_size:
        return min(max(int(index), 0), level_size - 1)
    scaled = index * level_size / float(reference_size)
    pick = math.floor(scaled) if level_size < reference_size else math.ceil(scaled)
    return min(max(int(pick), 0), level_size - 1)


def read_cost(meta, roles, planes_by_dim, region):
    """Chunks and decoded bytes needed to read one plane (and region) of a level.

    `planes_by_dim` maps dimension index -> pinned index; y/x are cut to
    `region` (in this level's pixels) or taken whole; the channel axis whole.
    Every chunk the selection crosses is fetched whole, which is what makes a
    full-width slice of a z-chunked volume expensive."""
    shape, chunks = meta["shape"], meta["chunks"] or meta["shape"]
    n = 1
    for d, size in enumerate(shape):
        cs = max(1, chunks[d])
        if d in planes_by_dim:
            continue  # a single index touches one chunk along d
        if region and d == roles["y"]:
            lo, hi = region["y"], region["y"] + region["height"]
        elif region and d == roles["x"]:
            lo, hi = region["x"], region["x"] + region["width"]
        else:
            lo, hi = 0, size
        n *= (hi - 1) // cs - lo // cs + 1
    per_chunk = ITEMSIZE.get(meta["dtype"], 1)
    for cs in chunks:
        per_chunk *= max(1, cs)
    return {"chunks": int(n), "raw_bytes": int(n * per_chunk)}


def open_ngff(store_root, multiscale_path=None):
    """Read an OME-Zarr image's layout: everything an entry needs, resolved once."""
    root = normalise_store_root(store_root)
    group = read_zarr_node(root)
    ms = parse_multiscales(group["attrs"], multiscale_path)
    metas = []
    from concurrent.futures import ThreadPoolExecutor
    with ThreadPoolExecutor(8) as pool:
        nodes = list(pool.map(lambda d: read_zarr_node(root, d["path"]), ms["datasets"]))
    for d, node in zip(ms["datasets"], nodes):
        if node["array"] is None:
            raise IndexError_("Level %r has no array metadata; the store advertises a level it "
                              "does not contain." % d["path"])
        metas.append(parse_array_meta(node["array"]))
    full = metas[0]
    roles = axis_roles(ms["axes"], len(full["shape"]), ms["axis_types"])
    if full["dtype"] not in NUMERIC_DTYPES:
        raise IndexError_("Data type %r cannot be displayed in the browser (8/16/32-bit integer "
                          "and float only)." % full["dtype"])
    bad = sorted({c for m in metas for c in m["codecs"] if c not in DECODABLE_CODECS})
    if bad:
        raise IndexError_("This store uses codec(s) the browser cannot decode: %s. Supported: %s."
                          % (", ".join(bad), ", ".join(sorted(DECODABLE_CODECS))))
    return {"root": root, "attrs": group["attrs"], "multiscale_path": multiscale_path,
            "ms": ms, "metas": metas, "roles": roles}


def preflight_ngff(src, origin, planes_by_name=None, region=None):
    """Fetch one chunk of the coarsest level, inside the indexed plane and region.

    Taking the chunk from inside the selection (not chunk 0,0,0) matters on a
    sparse store, where a chunk outside the sample may simply not exist."""
    metas, ms = src["metas"], src["ms"]
    coarsest = min(range(len(metas)), key=lambda i: metas[i]["shape"][src["roles"]["x"]])
    meta = metas[coarsest]
    full = metas[0]
    index = []
    for d, size in enumerate(meta["shape"]):
        name = ms["axes"][d] if d < len(ms["axes"]) else ""
        if planes_by_name and name in planes_by_name:
            pos = plane_at_level(planes_by_name[name], full["shape"][d], size)
        elif region and d == src["roles"]["y"]:
            pos = int((region["y"] + region["height"] / 2.0) * size / full["shape"][d])
        elif region and d == src["roles"]["x"]:
            pos = int((region["x"] + region["width"] / 2.0) * size / full["shape"][d])
        else:
            pos = 0
        index.append(min(pos, size - 1) // max(1, meta["chunks"][d]))
    url = src["root"] + ms["datasets"][coarsest]["path"].strip("/") + "/" + chunk_key(meta, index)
    check_cors(url, origin)


def ngff_entry(src, image_id, planes=None, region=None, origin=DEFAULT_ORIGIN,
               max_read_bytes=DEFAULT_MAX_READ_BYTES, preflight=True, name=None,
               metadata=None, ground_truth=None):
    """One image entry for an OME-Zarr source: a 2D plane, optionally a region."""
    if not ID_RE.match(image_id or ""):
        raise IndexError_("Image id %r must match ^[A-Za-z0-9._-]+$." % image_id)
    ms, metas, roles = src["ms"], src["metas"], src["roles"]
    full = metas[0]
    axes = ms["axes"]
    W, H = full["shape"][roles["x"]], full["shape"][roles["y"]]
    # Region: validated, far edge clamped, whole-image region becomes null.
    if region is not None:
        x, y, w, h = (int(region[k]) for k in ("x", "y", "width", "height"))
        if w <= 0 or h <= 0 or x < 0 or y < 0 or x >= W or y >= H:
            raise IndexError_("Region %r does not lie inside the %dx%d image." % (region, W, H))
        w, h = min(w, W - x), min(h, H - y)
        region = None if (x == 0 and y == 0 and w >= W and h >= H) else {"x": x, "y": y, "width": w, "height": h}
    # Planes: every non-spatial, non-channel axis longer than one must be pinned.
    planes = dict(planes or {})
    role_dims = {roles["y"], roles["x"]} | ({roles["c"]} if roles["c"] is not None else set())
    for d, size in enumerate(full["shape"]):
        if d in role_dims:
            continue
        nm = axes[d] if d < len(axes) else "axis%d" % d
        if nm in planes:
            if not 0 <= int(planes[nm]) < size:
                raise IndexError_("Plane %s=%s is outside axis %r (0..%d)." % (nm, planes[nm], nm, size - 1))
            planes[nm] = int(planes[nm])
        elif size > 1:
            raise IndexError_(
                "Axis %r has %d slices and no plane was chosen. Large volumes are offered as "
                "chosen 2D planes: pass e.g. --plane %s=%d." % (nm, size, nm, size // 2))
    for nm in planes:
        if nm not in axes:
            raise IndexError_("Plane names axis %r, which this image does not have (axes %r)." % (nm, axes))
        if axes.index(nm) in role_dims:
            raise IndexError_("A plane selects a slice of a non-spatial axis such as z or t, not %r." % nm)
    planes_by_dim = {axes.index(nm): v for nm, v in planes.items()}
    cost = read_cost(full, roles, planes_by_dim, region)
    if max_read_bytes and cost["raw_bytes"] > max_read_bytes:
        chunks = full["chunks"] or full["shape"]
        cy, cx = chunks[roles["y"]], chunks[roles["x"]]
        if region:
            # Every chunk the region crosses is fetched whole, so a region
            # shifted off the chunk grid can cost twice as many in each axis.
            advice = ("Shrink the region, or align it to the %dx%d (x by y) chunk grid: x and y "
                      "multiples of %d and %d. Or raise --max-read-mib." % (cx, cy, cx, cy))
        else:
            advice = ("Index a region (--region x,y,width,height), ideally aligned to the %dx%d "
                      "(x by y) chunk grid, or raise --max-read-mib." % (cx, cy))
        raise IndexError_(
            "Showing %s at full resolution would fetch %d chunks, %.1f GiB decoded. %s" % (
                image_id, cost["chunks"], cost["raw_bytes"] / 2.0 ** 30, advice))
    if preflight:
        preflight_ngff(src, origin, planes, region)
    level0 = ms["datasets"][0]
    pixel_size = None
    if level0.get("scale"):
        pixel_size = {"x": level0["scale"][roles["x"]], "y": level0["scale"][roles["y"]]}
        unit = ms["units"][roles["x"]] if roles["x"] < len(ms["units"]) else None
        if unit:
            pixel_size["unit"] = unit
    entry = {"id": image_id}
    if name:
        entry["name"] = name
    entry.update({
        "width": region["width"] if region else W,
        "height": region["height"] if region else H,
        "dtype": V2_TO_NAME.get(full["dtype"], full["dtype"]),
        "channels": channel_names(src["attrs"]),
    })
    if pixel_size:
        entry["pixel_size"] = pixel_size
    entry["source"] = {
        "kind": "ngff",
        "store_root": src["root"],
        "multiscale_path": src["multiscale_path"],
        "region": region,
        "planes": planes or None,
        "axes": list(axes),
        "axis_roles": dict(roles),
        "level0_shape": list(full["shape"]),
        "dataset_paths": [d["path"] for d in ms["datasets"]],
        # Per level, in dataset_paths order (which is NOT guaranteed finest
        # first): the shape and chunk shape, so a reader can pick a level and
        # lay its tile grid on the chunks without opening any metadata.
        "level_shapes": [list(m["shape"]) for m in metas],
        "level_chunks": [list(m["chunks"]) for m in metas],
        "levels": len(metas),
        "zarr_format": full["zarr_format"],
        "codecs": sorted({c for m in metas for c in m["codecs"]}),
        "content_hint": content_hint(src["attrs"]),
        "read_cost": cost,
    }
    if ground_truth:
        entry["ground_truth"] = ground_truth
    if metadata:
        entry["metadata"] = metadata
    return entry


# --------------------------------------------------------------------------
# Image files (PNG, JPEG, TIFF): header only, by ranged GET
# --------------------------------------------------------------------------

TIFF_COMPRESSION = {1: "none", 5: "lzw", 7: "jpeg", 8: "deflate", 32946: "deflate",
                    32773: "packbits", 50000: "zstd", 34887: "lerc"}
# geotiff.js decodes these in the browser.
BROWSER_TIFF_COMPRESSION = {"none", "lzw", "jpeg", "deflate", "packbits", "zstd", "lerc"}


def parse_tiff_ifd(fetch):
    """First IFD of a TIFF/BigTIFF. `fetch(offset, length) -> bytes`."""
    import struct
    head = fetch(0, 16)
    if head[:2] not in (b"II", b"MM"):
        raise IndexError_("Not a TIFF file.")
    bo = "<" if head[:2] == b"II" else ">"
    magic = struct.unpack(bo + "H", head[2:4])[0]
    big = magic == 43
    if big:
        off = struct.unpack(bo + "Q", head[8:16])[0]
    elif magic == 42:
        off = struct.unpack(bo + "I", head[4:8])[0]
    else:
        raise IndexError_("Not a TIFF file (magic %d)." % magic)
    cnt_size, ent_size = (8, 20) if big else (2, 12)
    n = struct.unpack(bo + ("Q" if big else "H"), fetch(off, cnt_size))[0]
    raw = fetch(off + cnt_size, n * ent_size)
    sizes = {1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 16: 8}
    fmt = {1: "B", 3: "H", 4: "I", 16: "Q", 8: "h", 9: "i"}
    tags = {}
    for i in range(n):
        e = raw[i * ent_size:(i + 1) * ent_size]
        tag, typ = struct.unpack(bo + "HH", e[:4])
        count = struct.unpack(bo + ("Q" if big else "I"), e[4:12] if big else e[4:8])[0]
        val = e[12:20] if big else e[8:12]
        if typ in fmt and count >= 1 and sizes[typ] * count <= len(val):
            tags[tag] = struct.unpack(bo + fmt[typ], val[: sizes[typ]])[0]
        elif typ == 2:
            tags[tag] = None  # strings: skipped, but the tag is present
    return tags


def probe_file(url, origin=DEFAULT_ORIGIN, preflight=True):
    """{'format', 'width', 'height', 'dtype', 'samples', 'compression', 'tiled'} from a header."""
    url = s3_to_https(url)
    cache = {}

    def fetch(offset, length):
        status, _h, body = http_get(url, byte_range=(offset, offset + max(length, 65536) - 1))
        if status >= 400:
            raise IndexError_("%s returned HTTP %d." % (url, status))
        if status == 200:  # server ignored Range: we got the whole file
            body = body[offset:]
        cache["last"] = body
        return body[:length]

    head = fetch(0, 32)
    if head[:8] == b"\x89PNG\r\n\x1a\n":
        import struct
        w, h = struct.unpack(">II", head[16:24])
        depth, colour = head[24], head[25]
        samples = {0: 1, 2: 3, 3: 1, 4: 2, 6: 4}.get(colour, 1)
        info = {"format": "png", "width": w, "height": h,
                "dtype": "uint16" if depth == 16 else "uint8", "samples": samples}
    elif head[:2] == b"\xff\xd8":
        body = fetch(0, 65536)
        i, info = 2, None
        while i + 9 < len(body):
            if body[i] != 0xFF:
                i += 1
                continue
            marker = body[i + 1]
            seg = (body[i + 2] << 8) + body[i + 3]
            if marker in (0xC0, 0xC1, 0xC2):
                info = {"format": "jpeg", "height": (body[i + 5] << 8) + body[i + 6],
                        "width": (body[i + 7] << 8) + body[i + 8], "dtype": "uint8",
                        "samples": body[i + 9]}
                break
            i += 2 + seg
        if info is None:
            raise IndexError_("Could not find the image size in the JPEG header of %s." % url)
    elif head[:2] in (b"II", b"MM"):
        tags = parse_tiff_ifd(fetch)
        bits = tags.get(258, 1)
        fmt = tags.get(339, 1)
        kind = {1: "uint", 2: "int", 3: "float"}.get(fmt, "uint")
        comp = TIFF_COMPRESSION.get(tags.get(259, 1), "code-%s" % tags.get(259))
        if comp not in BROWSER_TIFF_COMPRESSION:
            raise IndexError_("%s uses TIFF compression %s, which the browser cannot decode." % (url, comp))
        info = {"format": "tiff", "width": tags.get(256), "height": tags.get(257),
                "dtype": "%s%d" % (kind, bits), "samples": tags.get(277, 1),
                "compression": comp, "tiled": 322 in tags}
    else:
        raise IndexError_("%s is not a PNG, JPEG or TIFF file." % url)
    if preflight:
        check_cors(url, origin, byte_range=(0, 0))
    return info


def files_entry(image_id, files, origin=DEFAULT_ORIGIN, preflight=True, name=None,
                pixel_size=None, metadata=None, ground_truth=None, known_info=None):
    """One image made of one file, or of one file per channel (same size each).

    `files` is a list of (channel_name_or_None, url)."""
    if not ID_RE.match(image_id or ""):
        raise IndexError_("Image id %r must match ^[A-Za-z0-9._-]+$." % image_id)
    if known_info is not None:
        # The caller vouches that these files share a layout it already probed
        # (one plate of one instrument), so no header is read for them.
        infos = [known_info] * len(files)
    else:
        from concurrent.futures import ThreadPoolExecutor
        with ThreadPoolExecutor(8) as pool:
            infos = list(pool.map(lambda cu: probe_file(cu[1], origin, preflight), files))
    first = infos[0]
    for (c, u), info in zip(files, infos):
        if (info["width"], info["height"], info["format"]) != (first["width"], first["height"], first["format"]):
            raise IndexError_("All files of image %s must share one size and format; %s is %dx%d %s."
                              % (image_id, u, info["width"], info["height"], info["format"]))
    multi = len(files) > 1
    channels = [c for c, _u in files] if multi or files[0][0] else None
    entry = {"id": image_id}
    if name:
        entry["name"] = name
    entry.update({"width": first["width"], "height": first["height"], "dtype": first["dtype"],
                  "channels": channels})
    if pixel_size:
        entry["pixel_size"] = pixel_size
    src = {"kind": "files", "format": first["format"],
           "files": [{"channel": c, "url": s3_to_https(u)} if c else {"url": s3_to_https(u)}
                     for c, u in files]}
    if first.get("compression"):
        src["compression"] = first["compression"]
    if first.get("tiled"):
        # A tiled TIFF (a whole-slide image) can be read a tile at a time with
        # HTTP range requests; a stripped one is read whole.
        src["tiled"] = True
    if first.get("samples", 1) != 1:
        src["samples_per_file"] = first["samples"]
    item = {"uint8": 1, "int8": 1, "uint16": 2, "int16": 2}.get(first["dtype"], 4)
    src["read_cost"] = {"files": len(files),
                        "raw_bytes": first["width"] * first["height"] * item * first.get("samples", 1) * len(files)}
    entry["source"] = src
    if ground_truth:
        entry["ground_truth"] = ground_truth
    if metadata:
        entry["metadata"] = metadata
    return entry


# --------------------------------------------------------------------------
# The index document
# --------------------------------------------------------------------------

def annotation_block(task, label_names, colors=None):
    """The dataset's task and label set, in the annotation schema's own shape:
    each label has a stable integer id, which is what lands in an exported mask."""
    if task not in TASK_TYPES:
        raise IndexError_("task must be one of %s" % (TASK_TYPES,))
    palette = colors or ["#e11d48", "#2563eb", "#16a34a", "#d97706", "#7c3aed", "#0891b2",
                         "#db2777", "#65a30d", "#ea580c", "#4f46e5", "#0d9488", "#a16207"]
    labels = []
    for i, nm in enumerate(label_names):
        if not LABEL_NAME_RE.match(nm):
            raise IndexError_("label name %r must match ^[a-z0-9._-]+$ (lower case, no spaces)" % nm)
        if i + 1 > LABEL_ID_MAX:
            raise IndexError_("at most %d labels" % LABEL_ID_MAX)
        labels.append({"id": i + 1, "name": nm, "color": palette[i % len(palette)]})
    return {"task": task, "labels": labels}


def new_index(dataset_id, name, description, license_, provider=None, citation=None,
              access=None, annotation=None, command=None, license_url=None):
    if not DATASET_ID_RE.match(dataset_id or ""):
        raise IndexError_("Dataset id %r must match ^[a-z0-9][a-z0-9._-]*$." % dataset_id)
    doc = {
        "format": FORMAT,
        "format_version": FORMAT_VERSION,
        "id": dataset_id,
        "name": name,
        "description": description,
        "license": license_,
    }
    if license_url:
        doc["license_url"] = license_url
    if citation:
        doc["citation"] = citation
    if provider:
        doc["provider"] = provider
    doc["access"] = access or {"mode": "public"}
    if annotation:
        doc["annotation"] = annotation
    doc["created"] = _dt.datetime.utcnow().replace(microsecond=0).isoformat() + "Z"
    doc["indexer"] = {"name": "bioimageio-index-dataset", "version": INDEXER_VERSION}
    if command:
        doc["indexer"]["command"] = command
    doc["images"] = []
    return doc


def validate_index(doc, check_remote=False, origin=DEFAULT_ORIGIN):
    """A list of problems; empty means the index is valid for format 0.1.x."""
    errs = []

    def need(obj, key, where, types):
        if key not in obj:
            errs.append("%s: missing '%s'" % (where, key))
            return None
        if not isinstance(obj[key], types):
            errs.append("%s.%s: wrong type %s" % (where, key, type(obj[key]).__name__))
            return None
        return obj[key]

    if not isinstance(doc, dict):
        return ["the index is not a mapping"]
    if doc.get("format") != FORMAT:
        errs.append("format must be %r" % FORMAT)
    ver = str(doc.get("format_version", ""))
    if not re.match(r"^0\.1\.\d+$", ver):
        errs.append("format_version %r is not a 0.1.x version this validator knows" % ver)
    did = need(doc, "id", "index", str)
    if did is not None and not DATASET_ID_RE.match(did):
        errs.append("index.id %r must match ^[a-z0-9][a-z0-9._-]*$" % did)
    for k in ("name", "description", "license"):
        need(doc, k, "index", str)
    access = need(doc, "access", "index", dict)
    if access is not None:
        if access.get("mode") not in ACCESS_MODES:
            errs.append("access.mode must be one of %s" % (ACCESS_MODES,))
        if access.get("mode") == "signed" and not isinstance(access.get("credential"), str):
            errs.append("access.credential (the NAME of the stored credential) is required when mode is 'signed'")
        for k, v in access.items():
            if k not in ("mode", "credential", "note"):
                errs.append("access.%s: unknown key (an index never holds a secret)" % k)
    label_ids = set()
    ann = doc.get("annotation")
    if ann is not None:
        if not isinstance(ann, dict) or ann.get("task") not in TASK_TYPES:
            errs.append("annotation.task must be one of %s" % (TASK_TYPES,))
        labels = ann.get("labels") if isinstance(ann, dict) else None
        if not isinstance(labels, list) or not labels:
            errs.append("annotation.labels must list at least one label")
        else:
            names = set()
            for j, lab in enumerate(labels):
                lw = "annotation.labels[%d]" % j
                if not isinstance(lab, dict) or not isinstance(lab.get("name"), str) or not lab["name"]:
                    errs.append("%s: needs a name" % lw)
                    continue
                lid = lab.get("id")
                if isinstance(lid, bool) or not isinstance(lid, int) or not LABEL_ID_MIN <= lid <= LABEL_ID_MAX:
                    errs.append("%s.id: a whole number from %d to %d (0 is background, 255 is ignore)"
                                % (lw, LABEL_ID_MIN, LABEL_ID_MAX))
                elif lid in label_ids:
                    errs.append("%s.id: %d is used twice" % (lw, lid))
                else:
                    label_ids.add(lid)
                if not LABEL_NAME_RE.match(lab["name"]):
                    errs.append("%s.name: %r must match ^[a-z0-9._-]+$ (lower case, no spaces), "
                                "which the annotation service requires" % (lw, lab["name"]))
                if lab["name"] in names:
                    errs.append("%s.name: %r is used twice" % (lw, lab["name"]))
                names.add(lab["name"])
                if "color" in lab and not re.match(r"^#[0-9a-fA-F]{6}$", str(lab["color"])):
                    errs.append("%s.color: a #rrggbb colour" % lw)
    images = need(doc, "images", "index", list)
    seen = set()
    for i, im in enumerate(images or []):
        where = "images[%d]" % i
        if not isinstance(im, dict):
            errs.append("%s: not a mapping" % where)
            continue
        iid = need(im, "id", where, str)
        if iid is not None:
            where = "images[%s]" % iid
            if not ID_RE.match(iid):
                errs.append("%s: id must match ^[A-Za-z0-9._-]+$" % where)
            if iid in seen:
                errs.append("%s: duplicate id" % where)
            seen.add(iid)
        w = need(im, "width", where, int)
        h = need(im, "height", where, int)
        need(im, "dtype", where, str)
        if "channels" in im and im["channels"] is not None and not isinstance(im["channels"], list):
            errs.append("%s.channels: must be a list or null" % where)
        src = need(im, "source", where, dict)
        if src is None:
            continue
        kind = src.get("kind")
        if kind not in SOURCE_KINDS:
            errs.append("%s.source.kind %r: must be one of %s" % (where, kind, SOURCE_KINDS))
            continue
        if kind == "ngff":
            errs.extend(_validate_ngff_source(src, where + ".source", w, h))
        else:
            errs.extend(_validate_files_source(src, where + ".source", im))
        for j, gt in enumerate(im.get("ground_truth") or []):
            gw = "%s.ground_truth[%d]" % (where, j)
            if not isinstance(gt, dict) or not isinstance(gt.get("name"), str):
                errs.append("%s: needs a name" % gw)
                continue
            if "label_id" in gt and gt["label_id"] not in label_ids:
                errs.append("%s.label_id: %r is not an id of annotation.labels" % (gw, gt["label_id"]))
            gsrc = gt.get("source")
            if not isinstance(gsrc, dict) or gsrc.get("kind") not in SOURCE_KINDS:
                errs.append("%s.source: needs kind ngff or files" % gw)
            elif gsrc["kind"] == "ngff":
                errs.extend(_validate_label_source(gsrc, gw + ".source", w, h))
        if check_remote and not errs:
            try:
                recheck_entry(im, origin)
            except IndexError_ as exc:
                errs.append("%s: %s" % (where, exc))
    return errs


def _validate_ngff_source(src, where, w, h):
    errs = []
    root = src.get("store_root")
    if not isinstance(root, str) or not root.startswith(("http://", "https://")) or not root.endswith("/"):
        errs.append("%s.store_root: an http(s) URL ending in '/'" % where)
    elif "?" in root or re.search(r"/t/[^/]+/", root):
        errs.append("%s.store_root: holds a query string or a credential" % where)
    for k in ("axes", "level0_shape", "dataset_paths", "level_shapes", "level_chunks"):
        if not isinstance(src.get(k), list) or not src.get(k):
            errs.append("%s.%s: a non-empty list" % (where, k))
    if not errs:
        n = len(src["dataset_paths"])
        if len(src["level_shapes"]) != n or len(src["level_chunks"]) != n:
            errs.append("%s: level_shapes and level_chunks need one entry per dataset path" % where)
        elif list(src["level_shapes"][0]) != list(src["level0_shape"]):
            errs.append("%s: level0_shape must equal level_shapes[0] (the first dataset path)" % where)
    roles = src.get("axis_roles")
    if not isinstance(roles, dict) or not isinstance(roles.get("y"), int) or not isinstance(roles.get("x"), int):
        errs.append("%s.axis_roles: {y, x, c} axis indices" % where)
    if errs:
        return errs
    axes, shape = src["axes"], src["level0_shape"]
    if len(axes) != len(shape):
        errs.append("%s: %d axes but a %d-dimensional level0_shape" % (where, len(axes), len(shape)))
        return errs
    region = src.get("region")
    if region is not None:
        if not all(isinstance(region.get(k), int) for k in ("x", "y", "width", "height")):
            errs.append("%s.region: integer x, y, width, height" % where)
            return errs
        if region["x"] < 0 or region["y"] < 0 or region["x"] + region["width"] > shape[roles["x"]] \
                or region["y"] + region["height"] > shape[roles["y"]]:
            errs.append("%s.region: outside the %dx%d image" % (where, shape[roles["x"]], shape[roles["y"]]))
        exp = (region["width"], region["height"])
    else:
        exp = (shape[roles["x"]], shape[roles["y"]])
    if (w, h) != exp:
        errs.append("%s: width/height %sx%s do not match the source (%dx%d)" % (where, w, h, exp[0], exp[1]))
    planes = src.get("planes") or {}
    role_dims = {roles["y"], roles["x"]} | ({roles["c"]} if roles.get("c") is not None else set())
    for d, size in enumerate(shape):
        if d in role_dims:
            continue
        nm = axes[d]
        if nm in planes:
            if not isinstance(planes[nm], int) or not 0 <= planes[nm] < size:
                errs.append("%s.planes.%s: outside 0..%d" % (where, nm, size - 1))
        elif size > 1:
            errs.append("%s.planes: axis %r has %d slices and none is chosen" % (where, nm, size))
    for nm in planes:
        if nm not in axes or axes.index(nm) in role_dims:
            errs.append("%s.planes.%s: not a non-spatial axis of this source" % (where, nm))
    return errs


def _validate_label_source(src, where, w, h):
    """A ground-truth plane: one named level, read whole in y/x, one index per other axis."""
    errs = []
    root = src.get("store_root")
    if not isinstance(root, str) or not root.startswith(("http://", "https://")) or not root.endswith("/"):
        errs.append("%s.store_root: an http(s) URL ending in '/'" % where)
    if not isinstance(src.get("dataset_path"), str):
        errs.append("%s.dataset_path: the level to read" % where)
    axes, shape = src.get("axes"), src.get("shape")
    if not isinstance(axes, list) or not isinstance(shape, list) or len(axes) != len(shape):
        return errs + ["%s: axes and shape must be lists of equal length" % where]
    if "y" not in axes or "x" not in axes:
        return errs + ["%s.axes: needs y and x" % where]
    off = src.get("offset") or {"x": 0, "y": 0}
    if not (isinstance(off, dict) and isinstance(off.get("x"), int) and isinstance(off.get("y"), int)):
        errs.append("%s.offset: integer x and y" % where)
        return errs
    gw_, gh_ = shape[axes.index("x")], shape[axes.index("y")]
    reg = src.get("region")
    if reg is not None:
        if not all(isinstance(reg.get(k), int) for k in ("x", "y", "width", "height")) \
                or reg["x"] < 0 or reg["y"] < 0 or reg["x"] + reg["width"] > gw_ or reg["y"] + reg["height"] > gh_:
            errs.append("%s.region: must lie inside the %dx%d label plane" % (where, gw_, gh_))
            return errs
        gw_, gh_ = reg["width"], reg["height"]
    if off["x"] < 0 or off["y"] < 0 or off["x"] + gw_ > w or off["y"] + gh_ > h:
        errs.append("%s: label plane %dx%d at offset (%d, %d) does not fit in the %sx%s image" % (
            where, gw_, gh_, off["x"], off["y"], w, h))
    planes = src.get("planes") or {}
    for d, nm in enumerate(axes):
        if nm in ("y", "x", "c"):
            continue
        if shape[d] > 1 and not (isinstance(planes.get(nm), int) and 0 <= planes[nm] < shape[d]):
            errs.append("%s.planes.%s: needs an index in 0..%d" % (where, nm, shape[d] - 1))
    return errs


def _validate_files_source(src, where, im):
    errs = []
    if src.get("format") not in FILE_FORMATS:
        errs.append("%s.format: one of %s" % (where, FILE_FORMATS))
    files = src.get("files")
    if not isinstance(files, list) or not files:
        return errs + ["%s.files: a non-empty list" % where]
    for j, f in enumerate(files):
        if not isinstance(f, dict) or not str(f.get("url", "")).startswith(("http://", "https://")):
            errs.append("%s.files[%d].url: an http(s) URL" % (where, j))
        elif "?" in f["url"]:
            errs.append("%s.files[%d].url: holds a query string (signed URLs expire; use access mode 'signed')" % (where, j))
    if len(files) > 1:
        names = [f.get("channel") for f in files if isinstance(f, dict)]
        if not all(isinstance(n, str) and n for n in names):
            errs.append("%s.files: every file needs a channel name when there is more than one" % where)
        if im.get("channels") != names:
            errs.append("%s: channels must list the files' channel names in order" % where)
    return errs


def recheck_entry(im, origin):
    """Re-read an entry's source and fail if it no longer matches the index."""
    src = im["source"]
    if src["kind"] == "ngff":
        live = open_ngff(src["store_root"], src.get("multiscale_path"))
        if list(live["metas"][0]["shape"]) != list(src["level0_shape"]):
            raise IndexError_("the store's level-0 shape is now %r, the index says %r"
                              % (live["metas"][0]["shape"], src["level0_shape"]))
        if src.get("content_hint") and content_hint(live["attrs"]) != src["content_hint"]:
            raise IndexError_("the store's metadata changed since it was indexed (content_hint)")
        preflight_ngff(live, origin, src.get("planes"), src.get("region"))
    else:
        for f in src["files"]:
            info = probe_file(f["url"], origin)
            if (info["width"], info["height"]) != (im["width"], im["height"]):
                raise IndexError_("%s is now %dx%d" % (f["url"], info["width"], info["height"]))


# --------------------------------------------------------------------------
# YAML out (a small emitter: the index has only maps, lists and scalars)
# --------------------------------------------------------------------------

_PLAIN = re.compile(r"^[A-Za-z_][A-Za-z0-9_./-]*$")
_RESERVED = {"true", "false", "null", "yes", "no", "on", "off", "y", "n", "~"}


def _scalar(v):
    if v is None:
        return "null"
    if v is True:
        return "true"
    if v is False:
        return "false"
    if isinstance(v, (int, float)):
        return repr(v) if isinstance(v, float) else str(v)
    s = str(v)
    if _PLAIN.match(s) and s.lower() not in _RESERVED:
        return s
    return json.dumps(s, ensure_ascii=False)


def _flow_ok(v):
    return isinstance(v, list) and all(not isinstance(x, (dict, list)) for x in v) and len(v) <= 12


def to_yaml(obj, indent=0):
    pad = "  " * indent
    out = []
    if isinstance(obj, dict):
        if not obj:
            return pad + "{}\n"
        for k, v in obj.items():
            key = _scalar(k)
            if isinstance(v, dict) and v and all(not isinstance(x, (dict, list)) for x in v.values()) and len(v) <= 4:
                out.append("%s%s: {%s}\n" % (pad, key, ", ".join("%s: %s" % (_scalar(a), _scalar(b)) for a, b in v.items())))
            elif isinstance(v, dict) and v:
                out.append("%s%s:\n%s" % (pad, key, to_yaml(v, indent + 1)))
            elif isinstance(v, list) and v and not _flow_ok(v):
                out.append("%s%s:\n%s" % (pad, key, to_yaml(v, indent + 1)))
            elif isinstance(v, list):
                out.append("%s%s: [%s]\n" % (pad, key, ", ".join(_scalar(x) for x in v)))
            elif isinstance(v, dict):
                out.append("%s%s: {}\n" % (pad, key))
            else:
                out.append("%s%s: %s\n" % (pad, key, _scalar(v)))
    elif isinstance(obj, list):
        for v in obj:
            if _flow_ok(v):
                out.append("%s- [%s]\n" % (pad, ", ".join(_scalar(x) for x in v)))
            elif isinstance(v, (dict, list)) and v:
                inner = to_yaml(v, indent + 1)
                out.append(pad + "- " + inner[len(pad) + 2:])
            else:
                out.append("%s- %s\n" % (pad, _scalar(v) if not isinstance(v, (dict, list)) else ("{}" if isinstance(v, dict) else "[]")))
    else:
        out.append(pad + _scalar(obj) + "\n")
    return "".join(out)


def load_index(path_or_url):
    if path_or_url.startswith(("http://", "https://", "s3://")):
        status, _h, body = http_get(s3_to_https(path_or_url))
        if status >= 400:
            raise IndexError_("%s returned HTTP %d" % (path_or_url, status))
        text = body.decode("utf-8")
    else:
        try:
            with open(path_or_url, encoding="utf-8") as fh:
                text = fh.read()
        except OSError as exc:
            raise IndexError_("cannot read %s: %s" % (path_or_url, exc.strerror or exc))
    return _parse_index_text(text)


def _parse_index_text(text):
    try:
        import yaml  # optional: only needed to read YAML that is not also JSON
        return yaml.safe_load(text)
    except ImportError:
        pass
    try:
        return json.loads(text)
    except ValueError:
        return _mini_yaml_load(text)


def _mini_yaml_load(text):
    """Reads back exactly what to_yaml writes (block maps/lists, flow scalars)."""
    lines = [l for l in text.splitlines() if l.strip() and not l.lstrip().startswith("#")]
    pos = [0]

    def scalar(s):
        s = s.strip()
        if s.startswith("{") and s.endswith("}"):
            body = s[1:-1].strip()
            res = {}
            for part in _split_flow(body):
                k, _, v = part.partition(":")
                res[scalar(k)] = scalar(v)
            return res
        if s.startswith("[") and s.endswith("]"):
            return [scalar(p) for p in _split_flow(s[1:-1])] if s[1:-1].strip() else []
        if s.startswith('"'):
            return json.loads(s)
        if s in ("null", "~", ""):
            return None
        if s == "true":
            return True
        if s == "false":
            return False
        try:
            return int(s)
        except ValueError:
            pass
        try:
            return float(s)
        except ValueError:
            return s

    def block(ind):
        if pos[0] >= len(lines):
            return None
        first = lines[pos[0]]
        if first[ind:].startswith("- "):
            res = []
            while pos[0] < len(lines) and _indent(lines[pos[0]]) == ind and lines[pos[0]][ind:].startswith("- "):
                rest = lines[pos[0]][ind + 2:]
                if re.match(r"^[^\"\[{][^:]*:( |$)", rest) or re.match(r'^"[^"]*":( |$)', rest):
                    lines[pos[0]] = " " * (ind + 2) + rest
                    res.append(block(ind + 2))
                else:
                    pos[0] += 1
                    res.append(scalar(rest))
            return res
        res = {}
        while pos[0] < len(lines) and _indent(lines[pos[0]]) == ind and not lines[pos[0]][ind:].startswith("- "):
            line = lines[pos[0]][ind:]
            m = re.match(r'^("(?:[^"\\]|\\.)*"|[^:]+):(?: (.*))?$', line)
            if not m:
                raise IndexError_("Cannot parse YAML line: %r" % line)
            key = scalar(m.group(1))
            pos[0] += 1
            if m.group(2) is None or m.group(2) == "":
                if pos[0] < len(lines) and _indent(lines[pos[0]]) > ind:
                    res[key] = block(_indent(lines[pos[0]]))
                elif pos[0] < len(lines) and _indent(lines[pos[0]]) == ind and lines[pos[0]][ind:].startswith("- "):
                    res[key] = block(ind)
                else:
                    res[key] = None
            else:
                res[key] = scalar(m.group(2))
        return res

    return block(0)


def _indent(line):
    return len(line) - len(line.lstrip(" "))


def _split_flow(s):
    parts, depth, cur, q = [], 0, "", False
    for ch in s:
        if ch == '"' and not cur.endswith("\\"):
            q = not q
        if not q and ch in "[{":
            depth += 1
        if not q and ch in "]}":
            depth -= 1
        if ch == "," and depth == 0 and not q:
            parts.append(cur)
            cur = ""
        else:
            cur += ch
    if cur.strip():
        parts.append(cur)
    return [p.strip() for p in parts]


# --------------------------------------------------------------------------
# Adapters
# --------------------------------------------------------------------------

def parse_region(s):
    if not s:
        return None
    parts = [int(p) for p in s.split(",")]
    if len(parts) != 4:
        raise IndexError_("--region takes x,y,width,height in level-0 pixels")
    return dict(zip(("x", "y", "width", "height"), parts))


def parse_planes(items):
    """{'z': [120], 't': [0, 300]} from ['z=120', 't=0,300']."""
    planes = {}
    for it in items or []:
        k, _, v = it.partition("=")
        if not v:
            raise IndexError_("--plane takes axis=index or axis=i,j,k, e.g. z=120 or t=0,300,569")
        planes[k.strip().lower()] = [int(x) for x in v.split(",") if x.strip()]
    return planes


GENERIC_STEMS = {"raw", "image", "images", "img", "data", "seg", "labels", "volume", "em", "fibsem-uint8"}


def stem_from_url(url):
    """A readable image id from a URL: the last meaningful path segment, with
    its parent folded in when the segment alone says nothing (`raw`, `image`),
    because several stores of one collection usually share that name."""
    segs = [s for s in urllib.parse.urlparse(url).path.split("/") if s]
    cleaned = []
    for seg in segs:
        cand = re.sub(r"\.(ome\.)?(zarr|tiff?|png|jpe?g)$", "", seg, flags=re.I)
        cleaned.append(re.sub(r"[^A-Za-z0-9._-]+", "-", cand).strip("-"))
    for i in range(len(cleaned) - 1, -1, -1):
        cand = cleaned[i]
        if cand and not cand.isdigit():
            if cand.lower() in GENERIC_STEMS and i > 0 and cleaned[i - 1]:
                return cleaned[i - 1] + "_" + cand
            return cand
    return "image"


def slice_picks(n, k):
    """`k` planes out of `n`: the midpoints of k equal bins, so the first and
    last planes (often empty or out of focus) are avoided. 570 and 3 give 95, 285, 475."""
    return sorted({int((i + 0.5) * n / k) for i in range(k)})


def cmd_ngff(args):
    doc = new_index(args.id, args.name or args.id, args.description or "", args.license,
                    provider=_provider(args), citation=_citation(args),
                    access=_access(args), annotation=_task(args), command=_command(),
                    license_url=args.license_url)
    plane_lists = parse_planes(args.plane)
    region = parse_region(args.region)
    for url in args.store:
        src = open_ngff(url, args.multiscale_path)
        base = args.image_id if (args.image_id and len(args.store) == 1) else stem_from_url(src["root"])
        taken = {im["id"] for im in doc["images"]}
        if any(im_id == base or im_id.startswith(base + "_") for im_id in taken):
            n = 2
            while any(im_id == "%s-%d" % (base, n) or im_id.startswith("%s-%d_" % (base, n)) for im_id in taken):
                n += 1
            base = "%s-%d" % (base, n)
        lists = dict(plane_lists)
        if args.slices:
            axis = args.slice_axis
            if axis not in src["ms"]["axes"]:
                raise IndexError_("--slices given but the image has no %r axis (its axes are %s); "
                                  "choose one with --slice-axis" % (axis, src["ms"]["axes"]))
            if axis in lists:
                raise IndexError_("--slices and --plane both choose axis %r; use one of them" % axis)
            lists[axis] = slice_picks(src["metas"][0]["shape"][src["ms"]["axes"].index(axis)], args.slices)
        gts = [_parse_gt(g) for g in args.ground_truth or []]
        gt_srcs = [(name, open_ngff(gurl)) for name, gurl in gts]
        names = list(lists)
        combos = [{}]
        for nm in names:
            combos = [dict(c, **{nm: v}) for c in combos for v in lists[nm]]
        for planes in combos:
            varying = [nm for nm in names if len(lists[nm]) > 1]
            iid = base + "".join("_%s%04d" % (nm, planes[nm]) for nm in varying)
            entry = ngff_entry(src, iid, planes, region, args.origin, args.max_read_mib * 2 ** 20,
                               not args.no_preflight)
            # Labels are cut to the image's own (validated, clamped) region.
            gt = [_same_grid_gt(name, g, src, planes, entry["source"]["region"], doc) for name, g in gt_srcs]
            if gt:
                entry["ground_truth"] = gt
            doc["images"].append(entry)
            print("indexed %s  planes %s" % (iid, planes or "-"), file=sys.stderr)
    return doc


def _parse_gt(item):
    name, sep, url = item.partition("=")
    if not sep or not url:
        raise IndexError_("--ground-truth takes name=store_url, e.g. nucleus=https://host/seg.ome.zarr/")
    return name.strip(), url.strip()


def _same_grid_gt(name, g, src, planes, region, doc):
    """A label store on the image's own grid (same level-0 shape in y and x)."""
    full, gfull = src["metas"][0], g["metas"][0]
    r, gr = src["roles"], g["roles"]
    if (gfull["shape"][gr["y"]], gfull["shape"][gr["x"]]) != (full["shape"][r["y"]], full["shape"][r["x"]]):
        raise IndexError_("ground truth %r is %dx%d, the image is %dx%d: it must share the image's grid"
                          % (name, gfull["shape"][gr["x"]], gfull["shape"][gr["y"]],
                             full["shape"][r["x"]], full["shape"][r["y"]]))
    gaxes = g["ms"]["axes"]
    gplanes = {}
    for d, nm in enumerate(gaxes):
        if d in (gr["y"], gr["x"], gr["c"]):
            continue
        if nm in planes:
            gplanes[nm] = min(planes[nm], gfull["shape"][d] - 1)
        elif gfull["shape"][d] > 1:
            raise IndexError_("ground truth %r has a %r axis the image's planes do not fix" % (name, nm))
    labels = (doc.get("annotation") or {}).get("labels") or []
    item = {"name": name}
    match = [l["id"] for l in labels if l["name"] == name]
    if match:
        item["label_id"] = match[0]
    item["source"] = {
        "kind": "ngff", "store_root": g["root"], "dataset_path": g["ms"]["datasets"][0]["path"],
        "axes": list(gaxes), "shape": list(gfull["shape"]),
        "dtype": V2_TO_NAME.get(gfull["dtype"], gfull["dtype"]), "planes": gplanes or None,
        "region": region, "codecs": sorted(set(gfull["codecs"])), "content_hint": content_hint(g["attrs"]),
    }
    return item


OPENORGANELLE_BUCKET = "https://janelia-cosem-datasets.s3.amazonaws.com/"
DEFAULT_GT_CLASSES = ["mito", "nuc", "er", "golgi", "ves", "endo", "lyso", "ld", "pm", "ecs", "cell"]


def cmd_openorganelle(args):
    """2D slices through ground-truth crops: EM plane + the matching label planes."""
    ds = args.dataset
    root = "%s%s/%s.zarr/%s/" % (OPENORGANELLE_BUCKET, ds, ds, args.recon)
    em = open_ngff(root + args.em_path.strip("/") + "/")
    em_scale = em["ms"]["datasets"][0]["scale"]
    em_axes = em["ms"]["axes"]
    gt_prefix = root + "labels/groundtruth/"
    crops = [u.rstrip("/").rsplit("/", 1)[-1] for kind, u, *_ in s3_list(gt_prefix) if kind == "prefix"]
    crops = sorted(crops, key=lambda c: int(re.sub(r"\D", "", c) or 0))
    if args.crops:
        wanted = args.crops.split(",")
        crops = [c for c in crops if c in wanted]
    if args.max_crops:
        crops = crops[: args.max_crops]
    classes = args.gt_classes.split(",") if args.gt_classes else DEFAULT_GT_CLASSES
    doc = new_index(
        args.id or ("openorganelle-%s-gt-slices" % ds), args.name or ("OpenOrganelle %s: slices through ground-truth crops" % ds),
        args.description or (
            "2D z-slices of the FIB-SEM volume %s, each cut to one of its ground-truth crops, with "
            "the matching planes of the crop's per-class instance labels. Pixels are read from the "
            "OpenOrganelle bucket; nothing is copied." % ds),
        "CC-BY-4.0",
        provider={"name": "OpenOrganelle (HHMI Janelia, COSEM / CellMap)",
                  "url": "https://openorganelle.janelia.org/datasets/%s" % ds},
        citation=[{"text": "Heinrich, L. et al. Whole-cell organelle segmentation in volume electron microscopy. Nature 599, 141-146 (2021)",
                   "doi": "10.1038/s41586-021-03977-3"}],
        annotation=annotation_block("instance", classes),
        command=_command())
    for crop in crops:
        avail = {u.rstrip("/").rsplit("/", 1)[-1] for kind, u, *_ in s3_list(gt_prefix + crop + "/") if kind == "prefix"}
        present = [c for c in classes if c in avail]
        if not present:
            print("skip %s: none of the classes %s" % (crop, classes), file=sys.stderr)
            continue
        # Find the label level whose voxel size equals the EM level 0's.
        ref = open_ngff(gt_prefix + crop + "/" + present[0] + "/")
        lvl = None
        for i, d in enumerate(ref["ms"]["datasets"]):
            if d["scale"] and all(abs(a - b) < 1e-6 * max(1.0, b) for a, b in zip(d["scale"], em_scale)):
                lvl = i
                break
        if lvl is None:
            print("skip %s: no label level at the EM voxel size %s" % (crop, em_scale), file=sys.stderr)
            continue
        tr = ref["ms"]["datasets"][lvl]["translation"] or [0.0] * len(em_scale)
        em_tr = em["ms"]["datasets"][0]["translation"] or [0.0] * len(em_scale)
        offset = [(t - e) / s for t, e, s in zip(tr, em_tr, em_scale)]
        if any(abs(o - round(o)) > 1e-3 for o in offset):
            print("skip %s: crop is not aligned to the EM voxel grid (offset %s)" % (crop, offset), file=sys.stderr)
            continue
        offset = [int(round(o)) for o in offset]
        lshape = ref["metas"][lvl]["shape"]
        ref = {"root": ref["root"], "attrs": ref["attrs"], "ms": ref["ms"], "metas": {lvl: ref["metas"][lvl]}}
        zd, yd, xd = em_axes.index("z"), em["roles"]["y"], em["roles"]["x"]
        crop_box = {"x": offset[xd], "y": offset[yd], "width": lshape[xd], "height": lshape[yd]}
        region = grow_region(crop_box, args.min_size, em["metas"][0]["shape"][xd], em["metas"][0]["shape"][yd])
        # Where the labelled crop sits inside the (possibly larger) image.
        gt_offset = {"x": crop_box["x"] - region["x"], "y": crop_box["y"] - region["y"]}
        k = max(1, args.slices_per_crop)
        zs = sorted({int((i + 0.5) * lshape[zd] / k) for i in range(k)})
        for zl in zs:
            z = offset[zd] + zl
            gts = []
            for cls in present:
                g = ref if cls == present[0] else open_label_level(gt_prefix + crop + "/" + cls + "/", lvl)
                gattrs = g["attrs"].get("cellmap", {}).get("annotation", {})
                enc = (gattrs.get("annotation_type") or {}).get("encoding")
                # A label plane is read from ONE named level (the one on the EM
                # grid), so its plane and shape are that level's, not level 0's.
                gsrc = {
                    "kind": "ngff",
                    "store_root": g["root"],
                    "dataset_path": g["ms"]["datasets"][lvl]["path"],
                    "axes": list(g["ms"]["axes"]),
                    "shape": list(g["metas"][lvl]["shape"]),
                    "dtype": V2_TO_NAME.get(g["metas"][lvl]["dtype"], g["metas"][lvl]["dtype"]),
                    "planes": {"z": zl},
                    "offset": gt_offset,
                    "codecs": sorted(set(g["metas"][lvl]["codecs"])),
                    "content_hint": content_hint(g["attrs"]),
                }
                item = {"name": cls, "label_id": classes.index(cls) + 1, "type": (gattrs.get("annotation_type") or {}).get("type", "instance_segmentation"),
                        "source": gsrc}
                if enc:
                    item["encoding"] = enc
                gts.append(item)
            doc["images"].append(ngff_entry(
                em, "%s_%s_z%05d" % (ds, crop, z), {"z": z}, region, args.origin,
                args.max_read_mib * 2 ** 20, not args.no_preflight and zl == zs[0],
                metadata={"crop": crop, "crop_plane": zl}, ground_truth=gts))
        print("indexed %s: %d slices, classes %s" % (crop, len(zs), ",".join(present)), file=sys.stderr)
    return doc


def grow_region(box, min_size, width, height):
    """`box` grown symmetrically to at least `min_size` per side, kept inside the image.

    A ground-truth crop is often smaller than a useful field of view (some are
    100 pixels); the context around it is annotatable, and the crop itself is
    where the labels are."""
    out = dict(box)
    for pos, size, limit in (("x", "width", width), ("y", "height", height)):
        want = min(max(out[size], min_size or 0), limit)
        grow = want - out[size]
        start = max(0, min(out[pos] - grow // 2, limit - want))
        out[pos], out[size] = start, want
    return out


def open_label_level(root, lvl):
    """Group attributes plus ONE level's array metadata: all a label plane needs."""
    root = normalise_store_root(root)
    group = read_zarr_node(root)
    ms = parse_multiscales(group["attrs"])
    node = read_zarr_node(root, ms["datasets"][lvl]["path"])
    if node["array"] is None:
        raise IndexError_("%s has no level %d" % (root, lvl))
    return {"root": root, "attrs": group["attrs"], "ms": ms, "metas": {lvl: parse_array_meta(node["array"])}}


JUMP_CHANNELS = ["DNA", "ER", "RNA", "AGP", "Mito"]


def cmd_jump(args):
    """Fields of view of one JUMP plate, from its load_data.csv (one TIFF per channel)."""
    import csv
    import io
    status, _h, body = http_get(s3_to_https(args.load_data))
    if status >= 400:
        raise IndexError_("%s returned HTTP %d" % (args.load_data, status))
    rows = list(csv.DictReader(io.StringIO(body.decode("utf-8"))))
    if not rows:
        raise IndexError_("load_data.csv has no rows")
    channels = args.channels.split(",") if args.channels else JUMP_CHANNELS
    if args.wells:
        wanted = set(args.wells.split(","))
        rows = [r for r in rows if r.get("Metadata_Well") in wanted]
    if args.sites:
        wanted = set(args.sites.split(","))
        rows = [r for r in rows if r.get("Metadata_Site") in wanted]
    rows = rows[: args.max_images]
    if not rows:
        raise IndexError_("no rows of load_data.csv match the wells/sites asked for")
    first = rows[0]
    plate, source, batch = first.get("Metadata_Plate"), first.get("Metadata_Source"), first.get("Metadata_Batch")
    doc = new_index(
        args.id or ("jump-%s-%s" % (source, plate)).lower().replace("_", "-"),
        args.name or ("JUMP Cell Painting %s, plate %s" % (source, plate)),
        args.description or (
            "Fields of view of JUMP Cell Painting (cpg0016) %s, batch %s, plate %s. Each image is "
            "five 16-bit TIFFs read from the Cell Painting Gallery, one per channel (%s). Nothing "
            "is copied." % (source, batch, plate, ", ".join(channels))),
        "CC0-1.0",
        provider={"name": "JUMP Cell Painting Consortium, Cell Painting Gallery (cpg0016)",
                  "url": "https://registry.opendata.aws/cellpainting-gallery/"},
        citation=[{"text": "Chandrasekaran, S. N. et al. JUMP Cell Painting dataset: morphological impact of 136,000 chemical and genetic perturbations. bioRxiv (2023)",
                   "doi": "10.1101/2023.03.23.534023"}],
        annotation=annotation_block("instance", ["cell", "nucleus"]),
        command=_command())
    for n, r in enumerate(rows):
        files = []
        for ch in channels:
            url = r.get("URL_Orig" + ch) or ""
            if not url:
                path, fname = r.get("PathName_Orig" + ch), r.get("FileName_Orig" + ch)
                if not (path and fname):
                    raise IndexError_("load_data.csv has no URL for channel %s" % ch)
                url = path.rstrip("/") + "/" + fname
            files.append((ch, url))
        px = r.get("Metadata_ImageResolutionX")
        pixel_size = {"x": round(float(px) * 1e6, 6), "y": round(float(r.get("Metadata_ImageResolutionY") or px) * 1e6, 6),
                      "unit": "micrometer"} if px else None
        iid = "%s_%s_s%s" % (plate, r.get("Metadata_Well"), r.get("Metadata_Site"))
        known = None
        if n > 0 and not args.probe_all:
            # Every field of a plate comes off one instrument run: read the
            # headers of the first field only, and check the CSV agrees.
            known = probe_info
            sx, sy = r.get("Metadata_ImageSizeX"), r.get("Metadata_ImageSizeY")
            if sx and sy and (int(float(sx)), int(float(sy))) != (known["width"], known["height"]):
                known = None
        entry = files_entry(
            iid, files, args.origin, preflight=(n == 0 or args.probe_all), pixel_size=pixel_size,
            known_info=known,
            metadata={"source": source, "batch": batch, "plate": plate,
                      "well": r.get("Metadata_Well"), "site": int(r.get("Metadata_Site") or 0)})
        if n == 0:
            probe_info = probe_file(files[0][1], args.origin, preflight=False)
        doc["images"].append(entry)
    return doc


def cmd_files(args):
    doc = new_index(args.id, args.name or args.id, args.description or "", args.license,
                    provider=_provider(args), citation=_citation(args), access=_access(args),
                    annotation=_task(args), command=_command())
    urls = []
    for u in args.url:
        if u.endswith("/"):
            urls += [k[1] for k in s3_list(u, delimiter="") if k[0] == "key"
                     and re.search(r"\.(tiff?|png|jpe?g)$", k[1], re.I)]
        else:
            urls.append(u)
    if args.max_images:
        urls = urls[: args.max_images]
    seen = set()
    for n, u in enumerate(urls):
        iid = stem_from_url(u)
        while iid in seen:
            iid += "_"
        seen.add(iid)
        doc["images"].append(files_entry(iid, [(None, u)], args.origin,
                                         preflight=(n == 0 or args.preflight_all)))
    return doc


# --------------------------------------------------------------------------
# create-dataset: make a Colab annotation dataset from an index (needs hypha-rpc)
# --------------------------------------------------------------------------

HYPHA_SERVER = "https://hypha.aicell.io"
COLAB_COLLECTION = "bioimage-io/colab-annotations"
BROKER_SERVICE = "bioimage-io/annotation-broker"


def cmd_create_dataset(args):
    """Create an annotation dataset the Colab page opens, holding the index.

    The same two steps as the page's Create button (an artifact in the Colab
    collection, then registration with the annotation service), then one
    import per OME-Zarr image. Nothing is copied: the service records where
    each image lives. Returns the outcome per image."""
    import asyncio
    import os
    try:
        from hypha_rpc import connect_to_server
    except ImportError:
        raise IndexError_(
            "create-dataset needs the Hypha client, and it is not importable here: pip install hypha-rpc. "
            "If it is installed but you ran python3 -I, that hides user site-packages: run this step without -I.")
    token = os.environ.get(args.token_env)
    if not token:
        raise IndexError_(
            "No token in $%s. Log in at https://hypha.aicell.io (or bioimage.io), copy a token, "
            "and export %s=<token>. It must be YOUR user token: the dataset is created as yours."
            % (args.token_env, args.token_env))
    doc = load_index(args.index)
    errs = validate_index(doc)
    if errs:
        raise IndexError_("the index is invalid: " + "; ".join(errs[:5]))
    if (doc.get("access") or {}).get("mode", "public") != "public":
        # Nothing serves signed access yet: importing such an index as if it
        # were public would link images that no annotator can open.
        raise IndexError_(
            "this index uses access mode %r, which is reserved and not served yet. "
            "Only public sources can be made into a dataset so far." % doc["access"].get("mode"))
    if args.index.startswith(("http://", "https://", "s3://")):
        index_text = to_yaml(doc)
    else:
        with open(args.index, encoding="utf-8") as fh:
            index_text = fh.read()

    async def run():
        server = await connect_to_server({"server_url": args.server, "token": token})
        try:
            am = await server.get_service("public/artifact-manager")
            broker = await server.get_service(BROKER_SERVICE)
            user = server.config.get("user") if hasattr(server, "config") else None
            user = dict(user or {})
            uid, email = user.get("id"), user.get("email")
            if not uid or uid == "anonymous":
                raise IndexError_("the token is anonymous; a dataset needs a logged-in owner")
            if args.dataset:
                artifact_id = args.dataset if "/" in args.dataset else "bioimage-io/" + args.dataset
                # Only the index the dataset was created from may be opened into
                # it again: the stored copy is where label ids and the licence
                # live, so a different index would leave them describing other images.
                try:
                    url = await am.get_file(artifact_id=artifact_id, file_path="dataset-index.yaml")
                    with urllib.request.urlopen(url, timeout=60) as resp:
                        stored = _parse_index_text(resp.read().decode("utf-8"))
                except Exception as exc:
                    raise IndexError_("%s has no readable dataset-index.yaml, so it was not created from an "
                                      "index and cannot take one (%s)." % (artifact_id, str(exc).strip().splitlines()[-1]
                                                                           if str(exc).strip() else repr(exc)))
                mismatch = stored_index_mismatch(doc, stored)
                if mismatch:
                    raise IndexError_(mismatch)
            else:
                import random
                import string
                alias = "annotation-%s-%s" % (
                    _base36(int(time.time() * 1000)), "".join(random.choice(string.ascii_lowercase + string.digits) for _ in range(4)))
                artifact_id = "bioimage-io/" + alias
                manifest = {"name": args.name or doc["name"], "description": doc.get("description", ""),
                            "created_by": uid, "owner": {"id": uid, "email": email},
                            "dataset_index": {"id": doc["id"], "format_version": doc["format_version"],
                                              "license": doc.get("license")}}
                await am.create(parent_id=COLAB_COLLECTION, alias=alias, manifest=manifest, type="dataset",
                                stage=True, config={"permissions": {uid: "*"}})
                # The index travels with the dataset, so the dataset says where its pixels live.
                put_url = await am.put_file(artifact_id=artifact_id, file_path="dataset-index.yaml")
                req = urllib.request.Request(put_url, data=index_text.encode("utf-8"), method="PUT")
                urllib.request.urlopen(req, timeout=60).read()
                await broker.register_dataset(artifact_id=artifact_id)
                print("created %s" % artifact_id, file=sys.stderr)
            outcomes = []
            probes = {}
            # Start a new dataset with the index's labels, so it opens ready to annotate.
            if not args.dataset:
                for lab in (doc.get("annotation") or {}).get("labels") or []:
                    try:
                        await broker.create_label(artifact_id=artifact_id, name=lab["name"],
                                                  description=lab.get("guide", ""))
                    except Exception as exc:
                        outcomes.append(("label " + lab["name"], "failed", str(exc).strip().splitlines()[-1]))
            for n, im in enumerate(doc["images"]):
                src = im["source"]
                if src["kind"] != "ngff":
                    outcomes.append((im["id"], "skipped", "per-file images cannot be linked yet"))
                    continue
                kwargs = {"artifact_id": artifact_id, "store_root": src["store_root"], "stem": im["id"],
                          "multiscale_path": src.get("multiscale_path"), "region": src.get("region"),
                          "origin": args.origin}
                if src.get("planes"):
                    kwargs["planes"] = src["planes"]
                try:
                    if not args.allow_changed:
                        # The index's layout is what the planes and region were
                        # chosen against: refuse a store that changed since.
                        # One reading per store, however many planes it gives.
                        key = (src["store_root"], src.get("multiscale_path"))
                        if key not in probes:
                            probes[key] = await broker.probe_ngff_source(
                                store_root=src["store_root"], multiscale_path=src.get("multiscale_path"),
                                origin=args.origin)
                        changed = source_changed(src, probes[key])
                        if changed:
                            raise IndexError_(changed + " Re-index it, or pass --allow-changed.")
                    await broker.import_ngff_image(**kwargs)
                    outcomes.append((im["id"], "imported", ""))
                except Exception as exc:  # report and keep going
                    msg = str(exc).strip().splitlines()[-1] if str(exc).strip() else repr(exc)
                    status = "already" if "already an image of this dataset" in msg else "failed"
                    outcomes.append((im["id"], status, msg))
                print("[%d/%d] %s %s" % (n + 1, len(doc["images"]), outcomes[-1][1], im["id"]), file=sys.stderr)
            return artifact_id, outcomes
        finally:
            await server.disconnect()

    artifact_id, outcomes = asyncio.run(run())
    alias = artifact_id.split("/", 1)[1]
    counts = {}
    for _i, st, _m in outcomes:
        counts[st] = counts.get(st, 0) + 1
    for i, st, m in outcomes:
        if st == "failed":
            print("FAILED %s: %s" % (i, m))
    print("dataset %s: %s" % (artifact_id, ", ".join("%d %s" % (v, k) for k, v in sorted(counts.items()))))
    print("open it: https://bioimage.io/#/colab/%s" % alias)
    return 1 if counts.get("failed") else 0


def stored_index_mismatch(doc, stored):
    """A sentence when `doc` is not the index the dataset was created from, else None.

    The same index (same id, labels and licence) may be opened again, to retry
    images that failed; it may not bring images the stored copy does not list."""
    if stored.get("id") != doc.get("id"):
        return ("This dataset was created from index %r, not %r. Opening a different index into it would "
                "leave its stored index describing other images: create a new dataset instead."
                % (stored.get("id"), doc.get("id")))
    def labels(d):
        return sorted((l.get("id"), l.get("name")) for l in ((d.get("annotation") or {}).get("labels") or []))
    if labels(stored) != labels(doc):
        return "The index's labels differ from the ones this dataset was created with (ids and names must match)."
    if stored.get("license") != doc.get("license"):
        return "The index's licence %r differs from the dataset's %r." % (doc.get("license"), stored.get("license"))
    extra = sorted({im.get("id") for im in doc.get("images") or []} - {im.get("id") for im in stored.get("images") or []})
    if extra:
        return ("The index lists %d image(s) the dataset's stored index does not (first: %s). Create a new "
                "dataset from it instead." % (len(extra), extra[0]))
    return None


def source_changed(src, probe):
    """A sentence when the store no longer matches the index entry, else None.

    `probe` is the annotation service's reading of the store (probe_ngff_source)."""
    if src.get("content_hint") and probe.get("content_hint") and probe["content_hint"] != src["content_hint"]:
        return "The store's metadata changed since it was indexed (content_hint %s, the index says %s)." % (
            probe["content_hint"], src["content_hint"])
    shape = probe.get("level0_shape")
    if shape and list(shape) != list(src.get("level0_shape") or []):
        return "The store's level-0 shape is now %s, the index says %s." % (list(shape), src.get("level0_shape"))
    return None


def _base36(n):
    chars = "0123456789abcdefghijklmnopqrstuvwxyz"
    out = ""
    while n:
        n, r = divmod(n, 36)
        out = chars[r] + out
    return out or "0"


def _provider(a):
    return {"name": a.provider, "url": a.provider_url} if getattr(a, "provider", None) else None


def _citation(a):
    return [{"text": a.citation, "doi": a.doi} if a.doi else {"text": a.citation}] if getattr(a, "citation", None) else None


def _access(a):
    if getattr(a, "credential", None):
        return {"mode": "signed", "credential": a.credential}
    return {"mode": "public"}


def _task(a):
    if getattr(a, "task", None):
        return annotation_block(a.task, a.labels.split(",") if a.labels else ["object"])
    return None


def _command():
    """The arguments that produced the index, minus where it was written (a
    local path says nothing about the data and may name someone's machine)."""
    out, skip = [], False
    for a in sys.argv[1:]:
        if skip:
            skip = False
            continue
        if a in ("-o", "--output"):
            skip = True
            continue
        if a.startswith("--output="):
            continue
        out.append(a)
    import shlex
    # Quoted, so the recorded command can be pasted back into a shell.
    return "index_dataset.py " + " ".join(shlex.quote(a) for a in out)


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.split("\n\n")[0],
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = p.add_subparsers(dest="cmd")

    def common(sp, own_meta=True):
        sp.add_argument("-o", "--output", help="write the index here (default: stdout)")
        sp.add_argument("--origin", default=DEFAULT_ORIGIN, help="browser origin the CORS check uses")
        sp.add_argument("--no-preflight", action="store_true", help="skip the per-source fetch check")
        sp.add_argument("--max-read-mib", type=int, default=DEFAULT_MAX_READ_BYTES // 2 ** 20,
                        help="refuse an image needing more decoded MiB than this (0 = no limit)")
        sp.add_argument("--id", required=own_meta, help="dataset id, lowercase, e.g. my-lab-hela-2025")
        sp.add_argument("--name")
        sp.add_argument("--description")
        if own_meta:
            sp.add_argument("--license", required=True,
                            help="SPDX id of the data's licence, e.g. CC-BY-4.0, or LicenseRef-<name> "
                                 "for terms that have none (then give --license-url)")
            sp.add_argument("--license-url", help="where the licence or terms of use are written")
            sp.add_argument("--provider")
            sp.add_argument("--provider-url")
            sp.add_argument("--citation")
            sp.add_argument("--doi")
            sp.add_argument("--credential", help="NAME of a credential stored with the dataset (private source)")
            sp.add_argument("--task", choices=TASK_TYPES)
            sp.add_argument("--labels", help="comma-separated label names; ids 1, 2, ... in this order")

    s = sub.add_parser("ngff", help="OME-Zarr image(s)")
    s.add_argument("store", nargs="+", help="store root(s): the group holding 'multiscales'")
    s.add_argument("--multiscale-path")
    s.add_argument("--image-id")
    s.add_argument("--plane", action="append",
                   help="axis=index at level 0, e.g. z=120, or several: t=0,300,569 (repeat per axis; "
                        "one image per combination)")
    s.add_argument("--slices", type=int,
                   help="N planes along --slice-axis, the midpoints of N equal bins (570 slices, 3 -> 95,285,475)")
    s.add_argument("--slice-axis", default="z", help="axis --slices runs along (default z)")
    s.add_argument("--ground-truth", action="append",
                   help="name=store_url of a label OME-Zarr on the same grid (repeatable)")
    s.add_argument("--region", help="x,y,width,height in level-0 pixels")
    common(s)

    s = sub.add_parser("openorganelle", help="slices through OpenOrganelle ground-truth crops")
    s.add_argument("dataset", help="e.g. jrc_hela-2")
    s.add_argument("--recon", default="recon-1")
    s.add_argument("--em-path", default="em/fibsem-uint8")
    s.add_argument("--crops", help="comma-separated crop names (default: all)")
    s.add_argument("--max-crops", type=int)
    s.add_argument("--slices-per-crop", type=int, default=3)
    s.add_argument("--min-size", type=int, default=512,
                   help="grow each image around its crop to at least this many pixels per side (0 = the crop only)")
    s.add_argument("--gt-classes", help="comma-separated label classes (default: %s)" % ",".join(DEFAULT_GT_CLASSES))
    common(s, own_meta=False)

    s = sub.add_parser("jump", help="a JUMP Cell Painting plate from its load_data.csv")
    s.add_argument("load_data", help="s3:// or https URL of the plate's load_data.csv")
    s.add_argument("--channels", help="comma-separated, default %s" % ",".join(JUMP_CHANNELS))
    s.add_argument("--wells", help="comma-separated wells, e.g. A01,B02")
    s.add_argument("--sites", help="comma-separated site numbers")
    s.add_argument("--max-images", type=int, default=48)
    s.add_argument("--probe-all", action="store_true",
                   help="read every file's header (default: the first field's, then trust the plate)")
    common(s, own_meta=False)

    s = sub.add_parser("files", help="2D image files by URL, or every image under a bucket prefix")
    s.add_argument("url", nargs="+", help="file URLs, or prefixes ending in '/'")
    s.add_argument("--max-images", type=int)
    s.add_argument("--preflight-all", action="store_true")
    common(s)

    s = sub.add_parser("validate", help="check an index file or URL")
    s.add_argument("index")
    s.add_argument("--check-remote", action="store_true", help="re-read every source")
    s.add_argument("--origin", default=DEFAULT_ORIGIN)

    s = sub.add_parser("create-dataset", help="create a Colab annotation dataset from an index (needs hypha-rpc)")
    s.add_argument("index", help="index file or URL")
    s.add_argument("--name", help="dataset name (default: the index's name)")
    s.add_argument("--dataset", help="add to this existing dataset (you must manage it) instead of creating one")
    s.add_argument("--token-env", default="HYPHA_TOKEN", help="environment variable holding your Hypha token")
    s.add_argument("--server", default=HYPHA_SERVER)
    s.add_argument("--origin", default=DEFAULT_ORIGIN)
    s.add_argument("--allow-changed", action="store_true",
                   help="link an image even if its store changed since it was indexed")

    args = p.parse_args(argv)
    if not args.cmd:
        p.print_help()
        return 2
    try:
        if args.cmd == "create-dataset":
            return cmd_create_dataset(args)
        if args.cmd == "validate":
            doc = load_index(args.index)
            errs = validate_index(doc, args.check_remote, args.origin)
            n = len((doc or {}).get("images") or [])
            if errs:
                for e in errs:
                    print("INVALID " + e)
                print("%d problem(s) in %d image(s)" % (len(errs), n))
                return 1
            print("VALID %s %s: %d image(s)%s" % (doc.get("id"), doc.get("format_version"), n,
                                                  ", every source re-read" if args.check_remote else ""))
            return 0
        doc = {"ngff": cmd_ngff, "openorganelle": cmd_openorganelle, "jump": cmd_jump,
               "files": cmd_files}[args.cmd](args)
        if not doc["images"]:
            raise IndexError_("No images were indexed.")
        errs = validate_index(doc)
        if errs:
            raise IndexError_("the index this run built is invalid (a bug in the indexer): " + "; ".join(errs))
        text = "# BioImage.IO dataset index, format %s. Spec: https://bioimage.io/datasets/dataset-index.md\n" % FORMAT_VERSION + to_yaml(doc)
        if args.output:
            with open(args.output, "w", encoding="utf-8") as fh:
                fh.write(text)
            print("wrote %s: %d image(s)" % (args.output, len(doc["images"])), file=sys.stderr)
        else:
            sys.stdout.write(text)
        return 0
    except IndexError_ as exc:
        print("ERROR: %s" % exc, file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
