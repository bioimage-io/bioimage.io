# Annotation-based model screening (few-shot ground truth)

Create a **private annotation dataset** from user-provided images, let the user annotate it in the browser at bioimage.io, then use those annotations as **screening ground truth** for the model screening workflow in [apps/model-runner/model-runner.md](../apps/model-runner/model-runner.md#model-screening--comparison-workflow).

**Scope: segmentation models only.** The annotations produced by the annotation interface are instance label masks; they are ground truth for segmentation screening and nothing else. Do not use this workflow to screen denoising, restoration, classification, or detection models.

Everything below works against the deployed production stack today (annotation interface at `https://bioimage.io/#/colab`, `annotation-broker` app on the public BioEngine cluster). The user needs a Hypha login (`HYPHA_TOKEN` in the snippets is *their* personal token — the whole flow runs with the user's own identity, no shared credentials).

## The loop at a glance

```text
- [ ] Step 1: Collect the user's images — at least 3, enough to score models on; more is fine
- [ ] Step 2: Create a private annotation dataset artifact (name it generically, e.g. "My model screening"; put the task + start datetime in the description)
- [ ] Step 3: Upload the images as PNGs into images/
- [ ] Step 4: Register the dataset with the annotation-broker and create ONE generic label
- [ ] Step 5: Hand the user the annotation URL and wait for them to annotate
- [ ] Step 6: Read the image + label-mask pairs back from the artifact
- [ ] Step 7: Run the standard screening workflow against these masks (segmentation candidates from model-runner, scored with mAP/F1 as documented there)
```

## Step 1 — collect images

**Steps 1 to 3 are the UPLOAD route, for images that exist only as local files.** If the images
are already on a CORS-enabled remote store (OME-Zarr), do not copy them: index them instead,
following [annotation.md](annotation.md).
That route stores only the annotations.

**The index route rejoins at Step 5, not Step 4, and Steps 6 to 7 need care.** `create-dataset`
has already done Step 4: it calls `register_dataset` and then `create_label` for every label the
index declares. Running Step 4 after it registers a second time, which is harmless, but it also
adds a `screening` label beside the ones the index declared, and Steps 5 and 6 would then annotate
and read back that extra label instead of the user's own. So go straight to Step 5 and use the
index's own label names.

Step 6 pairs each mask with the user's original file, and **an indexed dataset has no such file**:
`create-dataset` links images with `import_ngff_image`, which records a remote manifest entry and
writes no `images/<stem>.png`. The one thing it does write under `images/` is
`images/manifest.json`, the broker's per-stem record of the store, planes and region, and it also
writes `dataset-index.yaml` into the artifact. Between them, those two files are where an indexed
dataset's raw pixels are described. Reading a plane out of an OME-Zarr store is not covered here, so
if you need Steps 6 and 7 as written, use the upload route.

Accept whatever the user has (png/jpg/tif). Convert each to PNG before upload — the annotation viewer serves `images/<stem>.png`. The PNG is 8-bit and for drawing only: run and score models on the original image. Keep stems unique and filesystem-safe.

Size expectations: images of at least 256 px on both sides work best. The annotation UI's Cellpose backend serves a model with a 256×256 minimum input — smaller images are upsampled to that minimum before inference, which degrades segmentation quality. Don't resize on upload; just prefer source images ≥ 256 px per side and warn the user if theirs are smaller.

```python
from pathlib import Path
import io
import numpy as np
import tifffile   # pip install tifffile imagecodecs. Pillow drops the low bits of 16-bit colour images
from PIL import Image

def to_png_bytes(path: Path) -> bytes:
    tif = path.suffix.lower() in (".tif", ".tiff")
    arr = tifffile.imread(path) if tif else np.asarray(Image.open(path))
    if arr.dtype in (np.uint8, bool):
        im = Image.open(path)
        im = im if im.mode in ("L", "RGB") else im.convert("RGB")
    else:                      # 16-bit or float: scale to 8 bit, or it is almost white or black
        if arr.ndim == 3 and arr.shape[0] in (3, 4) and arr.shape[-1] not in (3, 4):
            arr = np.moveaxis(arr, 0, -1)
        if not (arr.ndim == 2 or (arr.ndim == 3 and arr.shape[-1] in (3, 4))):
            raise ValueError(f"{path.name} has shape {arr.shape}: save one plane, 1 or 3 channels, first")
        arr = arr[..., :3].astype(np.float32) if arr.ndim == 3 else arr.astype(np.float32)
        lo, hi = np.nanpercentile(arr, (0.1, 99.9), axis=(0, 1))
        arr = np.nan_to_num((arr - lo) / np.maximum(hi - lo, 1e-6))
        im = Image.fromarray((np.clip(arr, 0, 1) * 255).astype(np.uint8))
    buf = io.BytesIO()
    im.save(buf, format="PNG")
    return buf.getvalue()
```

Collect at least 3, enough to score models on: three give a much more robust ranking than one. To fine-tune on them, ask for one or two more to compare the result on ([fine-tune.md § Few annotated images](fine-tune.md#few-annotated-images)). There is no upper limit, but every image must be annotated by the user before it contributes ground truth, so do not upload fifty.

## Step 2 — create the dataset artifact

Datasets live as **permanently staged** artifacts in the `bioimage-io/colab-annotations` collection. Create with the user's token; the alias convention is `annotation-<base36 time>-<4 random>`:

```python
import time, random, string
from datetime import datetime, timezone
from hypha_rpc import connect_to_server

server = await connect_to_server({"server_url": "https://hypha.aicell.io", "token": HYPHA_TOKEN})
am = await server.get_service("public/artifact-manager")
user = server.config.user  # {'id': ..., 'email': ...}

alias = f"annotation-{format(int(time.time()*1000), 'x')}-{''.join(random.choices(string.ascii_lowercase + string.digits, k=4))}"
artifact_id = f"bioimage-io/{alias}"

started = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
manifest = {
    "name": "My model screening",  # generic title, per convention
    "description": f"Screening ground truth for: <one-line task description>. Started {started}.",
    "owner": {"id": user["id"], "email": user.get("email")},
    "created_by": user["id"],
}
await am.create(
    parent_id="bioimage-io/colab-annotations",
    alias=alias,
    manifest=manifest,
    type="dataset",
    stage=True,
    config={"permissions": {user["id"]: "*"}},
)
```

> **The start datetime in the description is not optional.** Users run multiple screenings; the description (task + datetime) is what tells "My model screening" cards apart on their bioimage.io colab page.

> **The dataset stays private.** Do not set it public and do not add annotators or managers — this workflow never calls any sharing method. If the user wants to share the annotation work with colleagues, they do that themselves from the dataset's Share dialog at `https://bioimage.io/#/colab`.

## Step 3 — upload the images

```python
import httpx

async with httpx.AsyncClient(timeout=120) as http:
    for path in image_paths:
        stem = Path(path).stem
        put_url = await am.put_file(artifact_id, file_path=f"images/{stem}.png")
        r = await http.put(put_url, content=to_png_bytes(Path(path)))
        r.raise_for_status()
```

Do **not** commit the artifact — annotation datasets are permanently staged by design; every read below passes `stage=True`.

## Step 4 — register with the broker, create one label

The `annotation-broker` is the standing authority for annotation datasets (roles, presigned URLs, label folders). Resolve it by its qualified name and register the dataset — the caller must match the artifact's `manifest.owner` (id or email), which is why Step 2 wrote it:

```python
# The short form, on purpose: `annotation-broker` had exactly ONE registration
# when measured on 2026-11-28, so this resolved then. That count is a SNAPSHOT,
# not a property: the form asks for the service on ANY client, so it breaks with
# "Multiple services found" as soon as a second appears, and resolving for you
# today says only that the second has not appeared yet. See service_ids.md, its
# sibling here, for the recipe that holds either way.
broker = await server.get_service("bioimage-io/annotation-broker")
await broker.register_dataset(artifact_id=alias)
await broker.create_label(artifact_id=alias, name="screening", description="Screening ground truth")
```

One generic label is all a screening needs. Label names must match `^[a-z0-9._-]+$`.

## Step 5 — hand over the annotation URL, wait

```text
https://bioimage.io/#/colab/annotate?session_id=<alias>&label=screening
```

Give the user that URL (with their `<alias>` substituted) and ask them to annotate every object in each image and press **Save Annotation** per image. Annotation quality directly becomes screening ground truth, so completeness matters more than speed. If the same images will train a model, a half annotated one can make it worse than no training: see [fine-tune.md § Before you start](fine-tune.md#before-you-start).

To check progress without nagging the user, list the label folder (annotations appear as timestamped files as each image is saved):

```python
entries = await am.list_files(artifact_id, dir_path="label_screening", stage=True)
user_dirs = [e["name"] for e in entries if e.get("type") == "directory"]
```

## Step 6 — read the ground-truth pairs back

Annotation saves are **never overwritten**: each save writes `label_screening/user-<sanitized id>/{stem}-{YYYYMMDD-HHMMSS}.png` plus a `.geojson` sibling (the vector form — not needed for screening). Take the **latest complete pair per stem** (lexicographic timestamp sort = chronological), across all `user-*` folders:

```python
import re
import numpy as np
from PIL import Image
import io

PAIR = re.compile(r"^(?P<stem>.+)-(?P<ts>\d{8}-\d{6})\.(?P<ext>png|geojson)$")

async def latest_masks(artifact_id: str, label: str = "screening") -> dict:
    """{stem: mask_filename_path} for the newest complete (png+geojson) save per stem."""
    root = f"label_{label}"
    best = {}  # stem -> (ts, path)
    for e in await am.list_files(artifact_id, dir_path=root, stage=True):
        if e.get("type") != "directory" or not e["name"].startswith("user-"):
            continue
        folder = f"{root}/{e['name']}"
        files = [f["name"] for f in await am.list_files(artifact_id, dir_path=folder, stage=True)]
        by_ts = {}
        for name in files:
            m = PAIR.match(name)
            if m:
                by_ts.setdefault((m["stem"], m["ts"]), set()).add(m["ext"])
        for (stem, ts), exts in by_ts.items():
            if {"png", "geojson"} <= exts and (stem not in best or ts > best[stem][0]):
                best[stem] = (ts, f"{folder}/{stem}-{ts}.png")
    return {stem: path for stem, (ts, path) in best.items()}

async def fetch_mask(artifact_id: str, file_path: str) -> np.ndarray:
    url = await am.get_file(artifact_id=artifact_id, file_path=file_path, stage=True)
    async with httpx.AsyncClient(timeout=120) as http:
        r = await http.get(url, headers={"Accept-Encoding": "identity"})   # no gzip on the shared server
        r.raise_for_status()
    rgb = np.array(Image.open(io.BytesIO(r.content)).convert("RGB"))
    # 16-bit instance labels packed into the PNG's color channels:
    # label id = (R << 8) | G   (B unused, 0 = background)
    return (rgb[..., 0].astype(np.uint16) << 8) | rgb[..., 1].astype(np.uint16)
```

> **The mask PNG is not a grayscale label image.** It is an RGB PNG with the 16-bit instance id packed as `R = high byte, G = low byte`. Reading it naively (e.g. `Image.open(...).convert("L")`) silently mangles the labels. Use the decode above; the result is a standard instance label array (`0` = background, `1..N` = objects) ready for IoU/mAP scoring.

The image that belongs to each stem is **the user's original file** that you converted in Step 1. Do not use `images/<stem>.png` from the dataset for it: that is the 8-bit copy for drawing. This holds for the UPLOAD route only. An indexed dataset has no raw image files under `images/` (only `images/manifest.json`, which names each stem's store, planes and region), and `dataset-index.yaml` in the artifact names the same thing for the index as a whole. See the note under Step 1.

## Step 7 — screen models against the annotations

You now have `(image, instance_label_mask)` pairs. Run the standard screening workflow from [apps/model-runner/model-runner.md](../apps/model-runner/model-runner.md#model-screening--comparison-workflow) with these pairs as the ground truth: candidates are Cellpose-SAM first, then the other general models when you will not fine-tune, not the whole zoo ([screen-models.md § 2](screen-models.md#2-build-the-candidate-list)), every candidate runs on the same images, and scoring is mAP/F1 over IoU thresholds against these masks exactly as documented there. Restrict the candidate pool to **segmentation models** — the ground truth is instance masks and supports nothing else.

If only some images were annotated, screen on the annotated subset and say so in the report rather than waiting indefinitely; more annotations can always be added later (re-run Step 6 to pick them up).
