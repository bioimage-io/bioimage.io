# BioImage.IO dataset index, format 0.1.0

A dataset index is a small YAML file that lists the images of a dataset and says, for each one,
exactly where and how to read it from where it already lives. No pixels are copied.
`index_dataset.py create-dataset` turns an index into a Colab annotation dataset, whose images can
be browsed and annotated in the page straight away. Only the annotations are stored on
BioImage.IO.

Everything a reader needs is resolved when the index is written: axes, pyramid levels, the
chosen 2D plane of a volume, the region of a large image, channel names and pixel size. Opening
an index needs nothing more from the person who wrote it or from the data provider. The importer
reads each store's metadata once, to check that it still matches the index, and from then on
the page reads only pixels.

- Indexer: [`index_dataset.py`](index_dataset.py) (Python 3.8+, standard library only)
- Machine-readable schema: [`dataset-index.schema.json`](dataset-index.schema.json)
- Examples: [`examples/`](examples/)

```sh
curl -sO https://bioimage.io/datasets/index_dataset.py
python3 index_dataset.py ngff https://example.org/data/sample.ome.zarr/ \
    --id my-sample --license CC-BY-4.0 -o my-sample.yaml
python3 index_dataset.py validate my-sample.yaml --check-remote
```

## What can be indexed

| Source | Kind | Notes |
|---|---|---|
| OME-Zarr (NGFF 0.4 and 0.5, Zarr v2 and v3) over HTTP(S) or public S3 | `ngff` | 2D images of any size, whole-slide images, and chosen 2D planes of volumes and time series |
| PNG, JPEG or TIFF files over HTTP(S) or public S3 | `files` | one 2D plane per file, or one file per channel (for example a Cell Painting field of view) |

The Colab page opens `ngff` images today. `files` images can be indexed and validated, but the page
cannot open them until its per-file reader is released. Until then `create-dataset` reports them as
skipped and does not drop them silently.

Not in 0.1.0, and refused by the indexer with the reason:

- **N5.** The page reads Zarr and has no N5 reader. Use the provider's Zarr copy if there is one.
- **Zarr arrays without OME `multiscales` metadata**, because nothing would say which axis is which.
- **Zarr v3 sharding and codecs the browser cannot decode.** Supported codecs: blosc, lz4, zstd,
  gzip, zlib, transpose, bytes, crc32c. `blosc` is listed once whatever compressor it wraps
  (lz4, zstd, zlib): the browser's blosc decoder handles all of them.
- **64-bit integer and string data types.** 8, 16 and 32-bit integers and floats are supported.

### A source must be readable by a browser

The page fetches chunks and files directly from the source, so the source must answer a
cross-origin request from `https://bioimage.io` with an `Access-Control-Allow-Origin` header of
`*` or that origin. A source can answer `curl` perfectly well and still refuse a browser. The
indexer therefore fetches one real chunk (or file) per source with an `Origin` header and refuses
the source if the header is missing.

Training reads the same pixels from the compute cluster, not from the browser. A source the
browser can read is usually also readable from the cluster, but the two are separate checks:
`validate --check-remote` covers the browser side only.

## Large images and volumes are 2D planes

Every image in an index is a 2D plane: y by x, optionally with channels.

- **Whole-slide and other large 2D images** are read through their multiscale pyramid, a tile at
  a time, so their size does not matter. A `region` takes a rectangle out of a large image when
  only part of it should be annotated.
- **Volumes and time series** are offered as chosen planes. An entry pins every non-spatial axis
  that has more than one element (`z`, `t`, ...) with `planes`. A volume becomes as many entries
  as there are planes worth annotating. There is no 3D annotation in 0.1.0.

### Read cost

A chunked volume stores its data in 3D blocks. Showing one z-plane fetches every block the plane
crosses, whole. For example, one full-width z-plane of the OpenOrganelle volume `jrc_hela-2`
(12000 x 1600 pixels at level 0, 128-voxel chunks) crosses 1222 chunks, about 2.4 GiB of decoded
data, to show 19 megapixels. A 500 x 500 region of the same plane crosses 25 chunks (50 MiB).

The indexer records `read_cost` for every `ngff` entry (chunks and decoded bytes to read the
plane at full resolution) and refuses an entry above 256 MiB unless a region is given or the limit
is raised with `--max-read-mib`. Coarser pyramid levels are always cheaper, so a viewer that shows
a level matching the screen reads far less than `read_cost`. A small region is read at full
resolution anyway, so for one `read_cost` is what the annotator downloads (before compression).

Align a region to the chunk grid. A 500 x 500 region of a store with 250-pixel chunks crosses
4 chunks when its corner is a multiple of 250, and 9 when it is shifted by 100 pixels. The
refusal names the chunk size, and `level_chunks` in the written entry records it.

Choose planes and regions by looking first. Much of a whole-organ volume can be background, and
its outline changes from plane to plane, so a region picked blindly may be empty in some planes.
Render the coarsest pyramid level at each candidate plane (it is small) and choose a region that
lies inside the sample in every plane you index. One `--region` applies to every plane of a run,
so pick one that suits them all, or make a separate dataset for planes that need another region.

## The document

```yaml
format: bioimageio-dataset-index      # required, fixed
format_version: "0.1.0"               # required
id: openorganelle-jrc_hela-2-gt-slices   # required, ^[a-z0-9][a-z0-9._-]*$
name: "OpenOrganelle jrc_hela-2: slices through ground-truth crops"   # required
description: "..."                    # required, may be empty
license: CC-BY-4.0                    # required: SPDX id of the DATA's licence, or LicenseRef-<name>
license_url: null                     # optional: where the licence or terms are written (give it for a LicenseRef)
citation:                             # optional
  - {text: "Heinrich, L. et al. ...", doi: "10.1038/s41586-021-03977-3"}
provider: {name: "OpenOrganelle", url: "https://openorganelle.janelia.org"}   # optional
access: {mode: public}                # required, see Access
annotation:                           # optional: the task and label set to annotate
  task: instance                      # instance | semantic | classification
  labels:
    - {id: 1, name: mito, color: "#e11d48", guide: "Outline each mitochondrion."}
    - {id: 2, name: nuc, color: "#2563eb"}
created: "2026-12-06T22:57:44Z"       # optional
indexer: {name: bioimageio-index-dataset, version: "0.1.0", command: "..."}   # optional
images: [ ... ]                       # required, at least one
```

`annotation` has the same shape as an annotation dataset's task and label set. Each label's `id`
is the value to write into exported masks, so it travels with the index and two exports made from
the same index can be compared. Ids are whole numbers from 1 to 254 (0 is background and 255 is the
ignore value of an 8-bit mask), unique within the index, and never reused for a different class in
a later version of the same index. A label `name` is lower case, `^[a-z0-9._-]+$`, because the
annotation service uses it as a folder name. `color` (`#rrggbb`) and `guide` (what to annotate for
this label) are optional.

A dataset created from the index starts with its label names and guides. The annotation service
does not store a label's id or colour yet, so the index itself holds them: it is stored with the
dataset as `dataset-index.yaml`. An export that writes label ids must take them from that copy, by
name. That is why a dataset only ever holds one index: `create-dataset --dataset <id>` opens the
same index again (to retry images that failed) and refuses an index with a different id, labels,
licence or image list.

### An image

```yaml
- id: jrc_hela-2_crop1_z00623         # required, unique, ^[A-Za-z0-9._-]+$; becomes the image name
  name: "optional display name"
  width: 500                          # required, pixels of the plane as shown (the region's size if any)
  height: 500                         # required
  dtype: uint8                        # required: uint8 | uint16 | uint32 | int8 | int16 | int32 | float32 | float64 | ...
  channels: null                      # channel names in order, or null when the source names none
  pixel_size: {x: 4.0, y: 4.0, unit: nanometer}   # optional
  source: { ... }                     # required, one of the kinds below
  ground_truth: [ ... ]               # optional, see Ground truth
  metadata: {crop: crop1}             # optional, free-form; carried along, never interpreted
```

### `source`, kind `ngff`

The field names are the ones the annotation service records for a remote image, so an entry is
imported as it stands.

```yaml
source:
  kind: ngff
  store_root: "https://janelia-cosem-datasets.s3.amazonaws.com/jrc_hela-2/jrc_hela-2.zarr/recon-1/em/fibsem-uint8/"
  multiscale_path: null               # name of the multiscale when the group holds several
  region: {x: 6466, y: 225, width: 500, height: 500}   # level-0 pixels, or null for the whole plane
  planes: {z: 623}                    # level-0 index per non-spatial axis, or null for a 2D image
  axes: [z, y, x]                     # the store's axis names, in its order
  axis_roles: {y: 1, x: 2, c: null}   # which dimension is y, x and the channel axis
  level0_shape: [6368, 1600, 12000]   # shape of dataset_paths[0]
  dataset_paths: [s0, s1, s2, s3, s4, s5]
  level_shapes: [[6368, 1600, 12000], [3184, 800, 6000], ...]   # one per dataset path
  level_chunks: [[128, 128, 128], [128, 128, 128], ...]         # one per dataset path
  levels: 6
  zarr_format: 2
  codecs: [blosc, zstd]
  content_hint: "20dceb3acb8f97bf"
  read_cost: {chunks: 25, raw_bytes: 52428800}
```

- `store_root` is the group that holds `multiscales`, ends in `/`, and carries no query string
  and no credential. A Zarr reader appends chunk keys to it.
- **Level 0 is `dataset_paths[0]`**, the first dataset the store lists, and `level0_shape` is its
  shape. That is the array training reads. The order of `datasets` in a store is only a
  convention, so `level_shapes` lets a reader find the finest and coarsest levels without
  assuming it.
- `planes` are indices into `level0_shape`. On a pyramid that also downsamples z, the same
  physical slice has a different index on every level. A reader derives it: with `r` slices at
  level 0, `s` at the level being read and recorded index `i`, read `floor(i*s/r)` when `s < r`
  and `ceil(i*s/r)` when `s > r`, clamped to `0..s-1`.
- Every non-spatial axis longer than one must have a plane. The channel axis is read whole and
  never has a plane; neither do y and x, which the region cuts.
- `region` is in level-0 pixels and lies inside the plane. A reader scales it to the level it
  reads.
- At import the annotation service reads the store's metadata once and keeps the layout
  (`axes`, `axis_roles`, `level0_shape`, `dataset_paths`) with the image, so opening the image
  later does not resolve it again. `create-dataset` first compares that reading with the index
  and refuses an image whose `content_hint` or `level0_shape` has changed (`--allow-changed`
  links it anyway). `level_shapes`, `level_chunks` and `read_cost` are for readers and for the
  person choosing planes; the importer does not need them.
- `content_hint` is the first 16 hex digits of the SHA-256 of the group's attributes, serialised
  as JSON with sorted keys. If it changes, the store's metadata changed after indexing.

### `source`, kind `files`

```yaml
source:
  kind: files
  format: tiff                        # tiff | png | jpeg
  files:                              # one file, or one per channel in `channels` order
    - {channel: DNA, url: "https://cellpainting-gallery.s3.amazonaws.com/.../r01c01f01p01-ch5sk1fk1fl1.tiff"}
    - {channel: ER,  url: "https://cellpainting-gallery.s3.amazonaws.com/.../r01c01f01p01-ch4sk1fk1fl1.tiff"}
  compression: lzw                    # TIFF only
  tiled: true                         # TIFF only: present when the file is tiled (a whole-slide image)
  samples_per_file: 1                 # present when a file holds more than one sample (RGB)
  read_cost: {files: 5, raw_bytes: 11664000}
```

- Every file of an image has the same width, height and format.
- With more than one file, each has a `channel`, and the image's `channels` lists them in the
  same order.
- URLs are plain, long-lived URLs. A pre-signed URL expires, so it is refused; use `access:
  signed` instead.

### Ground truth

An image may point at existing labels for the same pixels, for evaluation and for simulated
annotation experiments. Each item names one label array:

```yaml
ground_truth:
  - name: mito
    label_id: 1                       # optional: the annotation label these labels correspond to
    type: instance_segmentation       # instance_segmentation | semantic_segmentation
    encoding: {absent: 0, unknown: 255}   # optional: label values with a special meaning
    source:
      kind: ngff
      store_root: ".../labels/groundtruth/crop1/mito/"
      dataset_path: s1                # the level to read: the one on the image's pixel grid
      axes: [z, y, x]
      shape: [100, 500, 500]          # shape of THAT level
      dtype: uint8
      planes: {z: 25}                 # index into `shape`
      offset: {x: 6, y: 6}            # where the label plane's top-left pixel sits in the image
      codecs: [zstd]
      content_hint: "c2761c538600bb1e"
```

A ground-truth plane is read whole in y and x from the named level, on the image's own pixel grid.
It may be smaller than the image: the OpenOrganelle example grows each image to at least 512 pixels
around its labelled crop, so there is context to annotate, and `offset` places the labels inside it
(absent means `{x: 0, y: 0}`). Outside the label plane nothing is known, which is what an annotation
tool should treat as an ignore region. Its `planes` index the named level, not level 0.

## Access

`access` says how the sources are reached. **An index never holds a secret.**

- `{mode: public}`: every URL in the index is readable by anyone.
- `{mode: signed, credential: <name>}`: **reserved, not served yet.** It will mean the sources
  are private and `credential` names a credential the dataset's owner stores with the dataset,
  which the annotation service uses to hand out short-lived read access, never showing the
  credential to an annotator. Nothing does that today, so `create-dataset` refuses a signed index
  rather than linking images no annotator could open.

The indexer refuses a store root that carries a credential in its path (`/t/<token>/`) and a file
URL with a query string, so a secret cannot end up in an index by accident.

## Versioning

`format_version` follows semantic versioning. A reader that knows `0.1.x` reads every `0.1.y`
index: patch versions only add optional fields. A field that changes meaning, or a new required
field, means `0.2.0`. A reader refuses a major or minor version it does not know rather than
guess.

## Validation

`python3 index_dataset.py validate <file-or-url>` checks the document against this format.
`--check-remote` re-reads every source: the store's shape and `content_hint` must still match and
one chunk or file per image must be readable cross-origin. The JSON Schema checks structure only;
the rules that relate fields to each other (a region inside its plane, a plane for every long
non-spatial axis, `width` and `height` matching the source) are checked by `validate`.
