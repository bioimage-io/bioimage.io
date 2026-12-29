# Get images annotated in the browser

What this covers: turning the user's images into an annotation dataset on bioimage.io, having the user draw instance masks in the browser, and reading those masks back as ground truth.
Read this when: the intake needs annotated images and fewer than 3 exist, or the user asks to prepare a dataset for annotation.

## What it can and cannot give you

The annotation page (`https://bioimage.io/#/colab`) produces **instance label masks**, so it is ground truth for **segmentation** only. For other tasks ask the user for the reference itself: ground-truth tracks for tracking, clean target images for denoising or restoration, reference counts for counting.

Ask for at least 3 annotated images, enough to score models on. To fine-tune on them, ask for one or two more to compare the result on ([fine-tune.md § Few annotated images](fine-tune.md#few-annotated-images)). More is fine, but the user annotates every one by hand, so do not upload fifty.

All of it runs as the user, with the user's own `HYPHA_TOKEN`. The dataset is private to them.

## Pick the route

| The images are | Route | What is stored on bioimage.io |
|---|---|---|
| local files (PNG, JPEG, TIFF) | **Upload**: Steps 1 to 6 of [annotation_screening.md](annotation_screening.md) | the images as PNGs, and the annotations |
| an OME-Zarr store that a browser can read (CORS) | **Index, no copy**: below | only the annotations |

## Upload route, in short

Follow [annotation_screening.md](annotation_screening.md) step by step; it has the code for each step. The outline:

1. Collect the images and convert each to PNG with a unique, filesystem-safe stem. Use `to_png_bytes` from [annotation_screening.md § Step 1](annotation_screening.md#step-1--collect-images): a plain conversion turns 16-bit images almost white or black. Prefer at least 256 px per side: the annotation page's Cellpose assistant upsamples smaller images, which hurts its suggestions. Do not resize.
2. Create a staged `dataset` artifact in `bioimage-io/colab-annotations` with the user's token, alias `annotation-<base36 time>-<4 random>`, `manifest.owner` set to the user, and a description holding the task and the start date and time (that is how the user tells two datasets apart). Never commit it, and never make it public: the user shares it from the page if they want to.
3. Upload each PNG to `images/<stem>.png` with `put_file`.
4. Register it with the `annotation-broker` service (`register_dataset`, then `create_label` with one lower-case label name such as `screening`).
5. Give the user `https://bioimage.io/#/colab/annotate?session_id=<alias>&label=<label>` and ask them to annotate every object in each image and press **Save Annotation** per image. For images that will train a model: a half annotated image can make the model worse than no training. If time is short, have the user finish a small region completely, then crop image and mask to it before training ([numbers](fine-tune.md#before-you-start)).
6. Read the masks back (below).

## Index route: annotate images where they live

A dataset index is a small YAML file listing each image with what a browser needs to read it: store URL, axes, pyramid level, the 2D plane of a volume and the region of a large image. Nothing is copied.

- Format: `https://bioimage.io/datasets/dataset-index.md` (read it before writing an index by hand)
- Indexer: `https://bioimage.io/datasets/index_dataset.py` (Python 3.8+, standard library only)
- Public sources, ranked: `https://bioimage.io/datasets/sources.md`
- Reading remote stores from an app rather than the browser: [data_sources.md § Reading OME-Zarr, wherever it came from](data_sources.md#reading-ome-zarr-wherever-it-came-from) (fetch that section only)

```bash
curl -sO https://bioimage.io/datasets/index_dataset.py

# One OME-Zarr image. Every non-spatial axis longer than one (z, t) needs a plane.
python3 index_dataset.py ngff https://host/path/sample.ome.zarr/ \
    --id my-sample --license CC-BY-4.0 --plane z=40 \
    --task instance --labels nucleus,cell -o my-sample.yaml

# Re-read every source the way a browser would.
python3 index_dataset.py validate my-sample.yaml --check-remote

# Create the dataset as the token's user. Run this WITHOUT python3 -I: hypha-rpc usually
# lives in user site-packages, which -I hides.
set -a; source .env; set +a          # loads HYPHA_TOKEN
python3 index_dataset.py create-dataset my-sample.yaml
# prints: open it: https://bioimage.io/#/colab/annotation-...
```

`python3 index_dataset.py --help` lists the rest: several planes with `--slices N` and `--slice-axis`, a region with `--region x,y,width,height`, existing labels as ground truth with `--ground-truth`, and adapters for OpenOrganelle and JUMP.

Open the printed link, or have the user open it, and check that the images render before anyone annotates. In a large volume, look first: render the coarsest pyramid level at each candidate plane and choose a region inside the sample, aligned to the chunk grid.

Why the indexer refuses a source:

- **The browser cannot read it.** The source must send `Access-Control-Allow-Origin: *` (or `https://bioimage.io`). The indexer fetches one real chunk with that `Origin` header. Answering `curl` is not enough.
- **It is not OME-Zarr.** N5, Zarr without multiscales and sharded Zarr v3 are refused. PNG, JPEG and TIFF can be indexed but the page cannot open them, so `create-dataset` skips them: use the upload route for those.
- **The read is too large.** A plane fetches every chunk it crosses. Above 256 MiB the indexer refuses unless you give `--region` or raise `--max-read-mib`.
- **It carries a secret.** A store root with `/t/<token>/` or a URL with a query string is refused. Only public sources can become a dataset.
- **The licence is missing.** `--license` takes an SPDX id; otherwise `LicenseRef-<name>` with `--license-url`.
- **A label name is invalid.** Names match `^[a-z0-9._-]+$`. `--labels a,b` gives ids 1, 2 in that order, and the id lands in the exported masks, so keep the order when you re-index.
- **The store changed since it was indexed.** Re-index, or pass `--allow-changed`.

`create-dataset` already registers the dataset and creates every label the index declares. So skip the broker step of the upload route, and annotate and read back with the index's own label names, not `screening`. An indexed dataset has no `images/<stem>.png`; its raw pixels are described by `images/manifest.json` and `dataset-index.yaml` in the artifact, and reading a plane from the store is up to you. If you need the raw image as a PNG next to each mask, use the upload route.

If you need the user to point you at their store, hand them this prompt to fill in:

```text
Index my images for annotation in the BioImage.IO Colab page, without copying them.

Images: <PASTE THE URL OF YOUR OME-ZARR STORE, BUCKET PREFIX OR LIST OF IMAGE URLS>
What to annotate: <FOR EXAMPLE "nuclei and cells, instance segmentation">
Licence of the images: <FOR EXAMPLE CC-BY-4.0>

Follow https://bioimage.io/skills/bioengine/references/annotation.md, section "Index route".
Use https://bioimage.io/datasets/index_dataset.py to write the index. If the images are a
volume or a time series, choose a few 2D planes and tell me which ones you chose. Run validate
with --check-remote. If a source is refused, tell me why in one sentence and stop. Then create
the dataset with create-dataset, using my Hypha token (from .env, or ask me for it), and
give me the link it prints.
```

## Read the masks back

Each save writes `label_<label>/user-<id>/<stem>-<YYYYMMDD-HHMMSS>.png` plus a `.geojson` sibling, and nothing is overwritten. Use the **newest complete pair per stem** across all `user-*` folders; every read passes `stage=True`. [annotation_screening.md § Step 6](annotation_screening.md#step-6--read-the-ground-truth-pairs-back) has the full `latest_masks()` helper.

The mask PNG is **not** a grayscale label image. It is RGB with the 16-bit instance id packed as R = high byte, G = low byte. Reading it with `convert("L")` silently mangles the labels. Decode it like this:

```python
import io
import numpy as np
from PIL import Image

def decode_mask(png_bytes: bytes) -> np.ndarray:
    rgb = np.array(Image.open(io.BytesIO(png_bytes)).convert("RGB"))
    return (rgb[..., 0].astype(np.uint16) << 8) | rgb[..., 1].astype(np.uint16)  # 0 = background
```

To check progress without asking the user, list `label_<label>` with `list_files(..., stage=True)`: a `user-*` folder and its files appear as images are saved. If only some images are annotated when you need to go on, use the annotated ones and say so in the report.

Next: score models on these masks with `scripts/score.py masks` (see [screen-models.md](screen-models.md)) or use them as training and held-out data for [fine-tune.md](fine-tune.md).
