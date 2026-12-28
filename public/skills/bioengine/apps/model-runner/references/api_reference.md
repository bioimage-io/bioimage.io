# BioImage.IO Model Runner — API Reference

## Contents

- Service Endpoints
- `search_models`
- `get_model_rdf`
- `get_upload_url`
- `infer`
- `get_infer_status`
- `test`
- `get_test_status`
- `cancel_request`
- `validate`
- `get_upload_url` — Supported File Formats

## Service Endpoints

- **HTTP Base**: `https://hypha.aicell.io/bioimage-io/services/model-runner` (no trailing slash: with one, Hypha routes the request to its file handler and answers `404 {"detail": "File not found: services/model-runner/"}`, which looks like a missing service and is not. Measured 2026-11-30: without the slash the same URL returns the service descriptor, 200. Append a method name to call one, as every example below does.)
- **MCP Server**: `https://hypha.aicell.io/bioimage-io/mcp/model-runner`
- **Hypha RPC Service ID**: `bioimage-io/model-runner`
- **Hypha Server**: `https://hypha.aicell.io`

---

## `search_models`

Search for runnable deep learning models in the BioImage.IO collection.

### Parameters

| Name | Type | Required | Default | Description |
|------|------|----------|---------|-------------|
| `keywords` | `list[str] \| null` | No | `null` | Keywords to filter by (AND-matched against model tags, case-insensitive). Examples: `["nuclei", "segmentation"]`, `["restoration", "2D"]`. Note: `"denoising"` may return fewer results than expected — try `"restoration"` as an alternative for denoising tasks. |
| `limit` | `int` | No | `10` | Max number of results (1–100) |
| `ignore_checks` | `bool` | No | `false` | If `true`, include models that haven't passed BioEngine inference tests |

### Response

From model-runner 2.11.25 each hit carries five fields — the two it always had, plus a GPU-memory measurement and whether the model fits on the GPUs of the worker you are talking to:

```json
[
    {
        "model_id": "faithful-chicken",
        "description": "Finetuned Segment Anything Model for Microscopy",
        "gpu_memory": {
            "mode": "cuda",
            "peak_mb": 756.6,
            "device_name": "NVIDIA A40-16C",
            "device_total_mb": 16180.2,
            "measured_at": "2026-12-02T13:58:23Z",
            "framework": "pytorch_state_dict",
            "method": "device-delta",
            "sample_interval_ms": 250,
            "exclusive": null,
            "upper_bound": true
        },
        "fits_here": true,
        "fits_here_reason": "needs about 757 MB and the largest single GPU here has about 15866 MB free"
    },
    {
        "model_id": "affable-shark",
        "description": "Nucleus segmentation for fluorescence microscopy",
        "gpu_memory": null,
        "fits_here": null,
        "fits_here_reason": "no GPU memory has been measured for this model yet"
    }
]
```

⚠️ **Expect `null`, not a number — the fields are present on every hit, but the measurement exists only for models that have been measured.** It comes from the model's BioEngine test report, so it appears as those reports are produced rather than for the whole collection at once. Re-measured on the live service on 2026-12-04, app 2.11.26: of **169 hits, 167 had `gpu_memory: null`**; the two carrying a measurement were `faithful-chicken` (756.6 MB) and `greedy-whale` (716.6 MB), both `NVIDIA A40-16C`, `pytorch_state_dict`, `method: device-delta`. Write code for the `null` case first — it is the overwhelming majority, not the exception.

So treat the three new fields as a tri-state, and never as a filter you can rely on:

| `fits_here` | meaning |
|---|---|
| `true` | measured, and it fits on a single GPU of the worker you asked |
| `false` | measured, and it does not — `fits_here_reason` says by how much |
| `null` | **undecided.** Says nothing about whether it fits. Do not read it as "no" — and do not read it as "not measured either", see below |

⚠️ **`null` is NOT a synonym for "no measurement yet".** There are five ways to get it, and only the first is "no measurement" — in the other **four** the model *has* been tested, so "re-run the test and it will resolve" is wrong for four of the five **kinds**. It is not wrong for most of the `null`s you will actually meet: on the live service on 2026-12-04 all **167** of them were the not-yet-measured kind. The other four are rare, not hypothetical, and nothing but `fits_here_reason` tells them apart — read it rather than branching on `fits_here` alone:

| `fits_here_reason` | what it means | will re-testing help? |
|---|---|---|
| `no GPU memory has been measured for this model yet` | no report yet | yes |
| `this model's last test ran on CPU, so it records no GPU requirement` | measured, on a replica with no GPU assigned (`mode: "cpu"`, `peak_mb: null` — never `0`) | only on a GPU worker |
| `this model's GPU measurement is incomplete` | a report exists but `peak_mb` is not a number | maybe |
| `needs about N MB; some GPUs here report an unknown size or occupancy, so this cannot be decided` | the MODEL is measured; this WORKER could not be | no — it is the worker |
| `needs about N MB; this worker's free GPU memory could not be read` | likewise | no — it is the worker |

The last two carry a real `peak_mb`, so you can compare it against a GPU you know about yourself.

`fits_here` is answered by the worker you are talking to, so the same model can be `true` on one deployment and `false` on another.

**Which way `peak_mb` is wrong depends on the axis, and the two go in opposite directions.** It is an **upper bound in space**: the reader is device-wide, so anything else on the card during the run is inside the figure, and because the replica always holds a CUDA context an idle card cannot be established from inside — hence `exclusive: null`, always. That direction is deliberate, because it is the safe one for "does it fit?": it can hide a model that would have fitted, but it will not recommend one that will not. It is simultaneously a **lower bound in time**: a spike shorter than `sample_interval_ms` is never sampled, which is why that interval travels with the number. So `peak_mb` is not a precise requirement in either direction — treat it as a sizing hint, not a specification.

A `mode: "cpu"` record means no GPU was assigned to the replica that ran the test. It is not the same as "measured as needing nothing": a model that ran on a GPU never used zero bytes, so a missed measurement is written as an absent field, never as `0`.

**For a key that is not in the record at all**, how you ask still decides what you get. Each result is an `ObjectProxy`, the same type `get_model_rdf` returns:

| how you ask | what happens |
|---|---|
| `hit.name` | raises `AttributeError: name` |
| `hit["name"]` | raises `KeyError: 'name'` |
| `hit.get("name")` | returns `None` |

So a screening loop built on `.get()` prints a tidy column of `None` for every hit and reads like an empty result set rather than a missing field, which is how this is usually met; one built on attributes or subscripts crashes instead. Neither means "this model has no name": `name`, `tags` and `nickname` are simply not in a search hit. Fetch them with [`get_model_rdf`](#get_model_rdf).

⚠️ **From 2.11.25 a `None` out of `.get()` is ambiguous, so do not treat the two cases alike.** `hit.get("gpu_memory")` returns `None` because the field IS there and holds `null` — not measured yet. `hit.get("tags")` returns `None` because there is no such key at all. Only the subscript form tells them apart: `hit["gpu_memory"]` yields `None`, while `hit["tags"]` raises `KeyError`. If you need the distinction, test membership (`"gpu_memory" in dict(hit)`) rather than truthiness.

### HTTP Usage

> ⛔ **A GET query string handles `keywords` differently before and from model-runner 2.11.23, and
> one form is wrong on both.** The call always answers `200` with a well-formed list, so nothing in
> the response tells you the filter was dropped or silently narrowed.
>
> **Find your version first**, because the two columns below disagree: read the app's
> `running_version` from the worker's `get_app_status()["model-runner"]["running_version"]`. The
> public service was on 2.11.20 earlier on 2026-12-01 and is on 2.11.23 now, so both columns are
> live behaviour somebody has met, not history.
>
> | how you send it | before 2.11.23 | from 2.11.23 |
> |---|---|---|
> | `?keywords=nuclei,segmentation` (comma form) | **ignored entirely** — you get the unfiltered head of the collection | **works, and the comma means AND** |
> | `?keywords=nuclei&keywords=segmentation` (repeated) | ignored entirely | **only the LAST value is kept**, so you silently get `segmentation` alone |
> | a JSON body via `POST` | works | works |
> | RPC | works | works |
>
> **The comma is an intersection, not a union.** Measured 2026-12-01 on 2.11.23 with `limit=500`:
> `nuclei` 36 models, `segmentation` 130, `nuclei,segmentation` **31**, unfiltered 168. The comma
> result is not merely smaller, it is exactly the set intersection of the two single-keyword results,
> compared as sets rather than counted. So adding a keyword narrows the pool. A reader expecting OR
> sees 31 where they wanted **135**, the union of the two sets, and concludes the filter is broken,
> which it is not.
>
> **Avoid the repeated form whichever version you are on.** Before 2.11.23 it hands you everything;
> from 2.11.23 it keeps only the last value, measured as 130 models for
> `?keywords=nuclei&keywords=segmentation`, identical to `segmentation` alone. A silently narrower
> pool is harder to notice than an unfiltered one, because it looks plausibly filtered.
>
> **The `before` column is measured too**, 2026-12-01 against the service while it ran 2.11.20, all
> four GET forms with `limit=5`: the unfiltered call, `keywords=nuclei,segmentation`,
> `keywords=zzzznotatag` and the repeated form all returned the same five models
> (`affable-shark`, `impartial-shrimp`, `hiding-blowfish`, `humorous-owl`, `hiding-tiger`), so the
> filter was not running at all. The nonsense keyword is what settles it: a filter that runs returns
> nothing for a tag matching nothing, which is what a `POST` body does (`[]`) and what RPC does.
>
> ⚠️ **A `POST` needs `Content-Type: application/json`.** Measured the same day: with the header you
> get `200` and a filtered list; **without it the service answers HTTP 500**, with no hint that a
> header is the problem.
>
> `limit` is unaffected and works on every route: every call above honoured it.

```bash
# No keyword filter: a GET query string is fine when you want the unfiltered head.
curl "https://hypha.aicell.io/bioimage-io/services/model-runner/search_models?limit=50"

# WITH a keyword filter, on EVERY version: POST a JSON body. The Content-Type
# header is required; without it the service answers HTTP 500.
curl -X POST "https://hypha.aicell.io/bioimage-io/services/model-runner/search_models" \
     -H 'Content-Type: application/json' \
     -d '{"keywords": ["nuclei", "segmentation"], "limit": 5}'

# From 2.11.23 the comma form works as a GET too, and the comma means AND.
curl "https://hypha.aicell.io/bioimage-io/services/model-runner/search_models?keywords=nuclei,segmentation&limit=5"
```

Do **not** fall back to fetching a large `limit` and matching on `description` yourself. That costs a
bigger response, it only ever sees the head of the collection rather than every match, and a search
hit carries only `model_id` and `description` to match against.

### Hypha RPC Usage

```python
# Over RPC the filter works. Measured the same day, limit=5:
results = await mr.search_models(keywords=["nuclei", "segmentation"], limit=5)
# -> affable-shark, chatty-frog, organized-badger, fearless-crab, conscientious-seashell
await mr.search_models(keywords=["mitochondria"], limit=5)
# -> hiding-blowfish, kind-seashell, shivering-raccoon, independent-shrimp, polite-pig
await mr.search_models(keywords=["zzzznotatag"], limit=5)
# -> []   the control: a keyword matching nothing returns nothing
```

---

## `get_model_rdf`

Retrieve model metadata (Resource Description Framework).

### Parameters

| Name | Type | Required | Default | Description |
|------|------|----------|---------|-------------|
| `model_id` | `str` | **Yes** | — | Model identifier, e.g., `"affable-shark"` |
| `stage` | `bool` | No | `false` | Get the staged (draft) version. **Only for a model the user owns.** A draft is unpublished work by its author; reading someone else's means describing a model by content nobody published, and the difference can be the `weights` themselves. `?version=stage` on the file route reaches the same draft, so the rule is about the draft rather than about this one keyword. |

### Response

Full model RDF as an `ObjectProxy` object (not a plain Python dict). Access fields like a dict: `rdf["inputs"][0]["axes"]`. Nested objects are also `ObjectProxy`. To JSON-serialize: `json.dumps(rdf, default=str)`.

> **This is not a property of `get_model_rdf`.** Every dict this service returns over Hypha RPC arrives as an `ObjectProxy`, nested ones included. Measured: a `search_models` hit, `get_model_rdf` and its `inputs[0]`, and `get_infer_status` and its `stages` are all `ObjectProxy`. For an absent key the three ways of asking disagree, which is the part worth remembering: attribute access raises `AttributeError`, subscripting raises `KeyError`, and `.get()` returns `None`. So `.get()` is the one that turns a missing field into a silent `None`. Use `dict(proxy)` to see what is really there before you decide which to use.

Key fields:

```json
{
    "name": "NucleiSegmentationBoundaryModel",
    "description": "Nucleus segmentation for fluorescence microscopy",
    "format_version": "0.5.7",
    "tags": ["fluorescence-light-microscopy", "nuclei", "instance-segmentation"],
    "inputs": [
        {
            "id": "input0",
            "axes": [
                {"type": "batch"},
                {"id": "channel", "type": "channel", "channel_names": ["channel0"]},
                {"id": "y", "type": "space", "size": {"min": 64, "step": 16}},
                {"id": "x", "type": "space", "size": {"min": 64, "step": 16}}
            ],
            "test_tensor": {"source": "test_input_0.npy"},
            "data": {"type": "float32"}
        }
    ],
    "outputs": [
        {
            "id": "output0",
            "axes": [
                {"type": "batch"},
                {"id": "channel", "type": "channel", "channel_names": ["channel0", "channel1"]},
                {"id": "y", "type": "space"},
                {"id": "x", "type": "space"}
            ],
            "test_tensor": {"source": "test_output_0.npy"},
            "data": {"type": "float32"}
        }
    ],
    "weights": {
        "pytorch_state_dict": {"source": "weights.pt"}
    }
}
```

### Reading `axes` before you call `infer`

This block is not decoration: it is the contract your array has to satisfy, and `infer` has **no
axes parameter**, so there is nowhere to declare what your dimensions mean. The array must already
be shaped the way the model declares.

For the input above that is four dimensions in this order: batch, channel, y, x. So a plain 2-D
image of shape `(H, W)` is refused, and the fix is to add the two leading axes rather than to pass
an axis hint:

```python
arr = image.astype("float32")          # (H, W)
arr = arr[None, None, ...]             # (1, 1, H, W) -> batch, channel, y, x
```

A `channel` axis must have exactly `len(channel_names)` entries, and a `batch` axis with no size is
free.

**`size: {"min": 64, "step": 16}` is a grid, not a minimum.** The sizes this input declares are
`min + k*step` for a whole number `k`, so 64, 80, 96, 112 and so on. 100 is not one of them.

**From app 2.11.17 the service checks the grid before queueing — but not on every path, so still
crop or pad onto the grid yourself.** When the check runs, an off-grid size raises out of `infer`
with a message naming the nearest valid sizes, and no job is created (see
[`infer`](#infer)). The check is **skipped**, and the array queued anyway, in three cases:

| when | what happens to an off-grid array |
|---|---|
| you passed `default_blocksize_parameter` | queued and **tiled** — off-grid is fine here, and refusing it would be the bug |
| the model is Cellpose 4 (Cellpose-SAM, Cellpose-DINO) | same: these route through blocked prediction, which builds its own on-grid blocks |
| the pre-check's RDF read failed (both attempts) | queued **unchecked** — this is the `checks_skipped` case, and the off-grid size then fails *inside the runtime* as a `failed` job you see only by polling |

So "it raised" and "it was accepted" are both possible for the same array, and which you get
depends on the call and the model rather than on the size alone. Padding onto the grid before
calling is still the only thing that behaves the same way everywhere.

A too-small input against a **FIXED** declared extent gets a different message — a too-small
input cannot be tiled up, so the required size is named explicitly — but it is **not** a separate
check: it is the same pre-check, with the same three skip conditions.

There is an older refusal for this case down in the runtime, and it backs the pre-check up in
**one** of those three cases only: the RDF read failed, the model is not Cellpose 4, and you passed
no `default_blocksize_parameter`. On the other two paths nothing checks the size — with
`default_blocksize_parameter`, or on a Cellpose 4 model, a too-small fixed input goes straight to
blocked prediction and fails inside the prediction library with no message about the size. Do not
count on being told.

> **On a worker older than app 2.11.17 there is no grid check at all.** Workers are pinned and roll
> independently, so check the deployed version before relying on the refusal. Measured on the live
> service before that version shipped (`affable-shark`, 2026-11-30, whose `y` and `x` really are
> `{"min": 64, "step": 16}`): on-grid `(1, 1, 80, 80)` and `(1, 1, 528, 704)` **completed** and
> returned `output0`, while off-grid `(1, 1, 74, 74)` and `(1, 1, 520, 696)` were **accepted and
> then failed inside the runtime**, with
> `Runtime call failed for request 'ij-...': ray::ServeReplica:model-runner:RuntimeDeployment...`
> and no message about the size. That is still exactly what the `checks_skipped` row above gets you
> on a current worker — the grid is a real constraint at a tiled scale as well as a tiny one.

**And the crop below is the right crop, which is a separate fact worth measuring.** Running the
snippet as written on a real `(1, 1, 520, 696)` image: the pad gave `(1, 1, 528, 704)`, and the
model's output came back `(1, 2, 528, 704)`. The output's spatial extent is the PADDED extent, which
is what makes `out[..., :h, :w]` correct rather than merely plausible, and the crop then returns
`(520, 696)`. Two output channels, so crop with an ellipsis and do not assume the array is 2-D.

**Pad up, predict, crop back.** This is the whole remedy, and it is worth writing once rather than
deriving it per model.

**Divisibility is the right test only when the minimum is itself a multiple of the step**, so do not
reach for it by habit. On this model's `min 64, step 16` grid it happens to hold, because 64 is a
multiple of 16: `n % 16 == 0` and "on the grid" agree for every size from 64 to 1999, with zero
disagreements. What catches people is the *other* habitual check, a multiple of 8: `520` and `696`
are both divisible by 8, and `520 % 16 == 8`, so neither is on this grid, which is the same thing
`(520 - 64) / 16 = 28.5` says. And on a grid whose minimum is not a multiple of its step, say
`min 65, step 16`, divisibility stops agreeing at all: 41 sizes between 65 and 399 are on one side
of that test and the other side of the grid. The helper implements the test that always holds.

```python
import numpy as np

def on_grid(n: int, minimum: int, step: int) -> int:
    """The smallest declared size that is >= n. Sizes are minimum + k*step.

    `step == 0` is a 0.4.x axis pinned to its minimum (see the format note
    below), so the only legal size is `minimum` itself. An image LARGER than a
    pinned axis cannot be padded onto it: crop, or tile, instead.
    """
    if step == 0:
        return minimum
    if n <= minimum:
        return minimum
    k = -(-(n - minimum) // step)          # ceil division, integers only
    return minimum + k * step

# img is already shaped the way the model declares, e.g. (batch, channel, y, x).
h, w = img.shape[-2:]
H, W = on_grid(h, 64, 16), on_grid(w, 64, 16)        # 520 x 696 -> 528 x 704
padded = np.pad(img, ((0, 0), (0, 0), (0, H - h), (0, W - w)), mode="reflect")

# ... submit `padded`, poll, read the output array ...

out = out_array[..., :h, :w]           # crop BEFORE you measure anything
```

Two things that matter more than they look. Use `reflect` rather than zeros: a zero border is a
hard edge the model will happily segment, and those phantom objects survive into whatever you
count. And crop before any measurement, not after: a mean, a count or a mask area taken on the
padded output includes the padding you invented.

A size that is NOT a grid is written differently, and the difference is per format version:

- 0.5.x writes a fixed size as a plain integer (`"size": 256`). It does **not** express a fixed
  size as a grid with `step: 0`, and rejects that: `step` has to be greater than zero. A size may
  also be a reference to another tensor's axis, in which case there is nothing for you to choose.
- 0.4.x is shaped differently throughout, and this is the commoner case in the zoo. Its `axes` is a
  STRING such as `"bcyx"`, not the list of axis objects the rest of this section teaches you to
  read, and the extents live in a separate `shape` field on the input. A fixed-size 0.4.x input
  writes that as a plain list, `shape: [1, 1, 256, 256]`. A variable one writes
  `shape: {"min": [...], "step": [...]}`, one entry per axis, where a `step` of `0` pins that axis
  to its `min`. The batch dimension is the exception: its `step` is required to be `0`, and there
  it means the batch may be any size. So on a 0.4.x RDF, read `shape`, and do not iterate `axes`
  expecting objects.

This is all unrelated to `default_blocksize_parameter` on [`infer`](#infer), which
overrides the tiling block size used internally and does not change what shape you may submit.

### Known Issue

The HTTP endpoint fails for some models with `"ValueError: Out of range float values are not JSON compliant"`. Workaround — fetch RDF as YAML:

```bash
curl "https://hypha.aicell.io/bioimage-io/artifacts/ambitious-ant/files/rdf.yaml"
```

Or use the Hypha RPC SDK (no issue):

```python
rdf = await mr.get_model_rdf(model_id="ambitious-ant")
```

### Test tensor URL pattern

Model test inputs are hosted alongside the RDF. Given `inputs[0]["test_tensor"]["source"]` from the RDF (e.g., `"test_input_0.npy"` or `"inputs.npy"`), download with:

```
https://hypha.aicell.io/bioimage-io/artifacts/{model_id}/files/{source_filename}
```

Example:
```bash
curl -o test_input.npy "https://hypha.aicell.io/bioimage-io/artifacts/affable-shark/files/test_input_0.npy"
```

Always read the filename dynamically from the RDF — it is not always `test_input_0.npy`.

---

## `get_upload_url`

Get a presigned URL for uploading a file to temporary S3 storage.

### Parameters

| Name | Type | Required | Default | Description |
|------|------|----------|---------|-------------|
| `file_type` | `str` | **Yes** | — | File extension: `.npy`, `.png`, `.tiff`, `.tif`, `.jpeg`, `.jpg` |

### Response

```json
{
    "upload_url": "https://hypha.aicell.io/s3/hypha-workspaces/bioimage-io/temp/uuid.npy?X-Amz-...",
    "file_path": "temp/c8058bf8-a43a-47c0-9b56-b315005c9503.npy"
}
```

### Usage Pattern

```python
# 1. Get upload URL
upload_info = await mr.get_upload_url(file_type=".npy")

# 2. Serialize and upload
import numpy as np, httpx
from io import BytesIO

buffer = BytesIO()
np.save(buffer, image.astype(np.float32))
async with httpx.AsyncClient() as client:
    await client.put(upload_info["upload_url"], content=buffer.getvalue())

# 3. Use file_path in infer call (async: returns a request_id — poll get_infer_status)
request_id = await mr.infer(model_id="model-id", inputs=upload_info["file_path"])
```

### Curl Usage

```bash
# Get upload URL
UPLOAD_INFO=$(curl -s "https://hypha.aicell.io/bioimage-io/services/model-runner/get_upload_url?file_type=.npy")
UPLOAD_URL=$(echo "$UPLOAD_INFO" | python3 -c "import sys,json; print(json.load(sys.stdin)['upload_url'])")
FILE_PATH=$(echo "$UPLOAD_INFO" | python3 -c "import sys,json; print(json.load(sys.stdin)['file_path'])")

# Upload file
curl -fsSL -X PUT --data-binary @/path/to/image.npy "$UPLOAD_URL"
```

### Notes

- Uploaded files expire after **1 hour**
- Each call creates a new unique file path
- The `file_path` is what you pass to `infer(inputs=...)`

---

## `infer`

Run inference on a bioimage.io model.

**Asynchronous.** `infer` enqueues a job and returns a `request_id` string immediately. Poll `get_infer_status(request_id=...)` until `completed_at` is set; its `result` is the output dict (or `{"error": "..."}` on failure). See [`get_infer_status`](#get_infer_status) below.

⚠ **Asynchronous describes what happens once it returns. `infer` validates first and can RAISE instead of returning an id.** A rejected input does not become a `failed` job — no job is created at all — so that error can never be observed by polling, and the `try`/`except` has to go around the **submit call**. Measured on app 2.11.26 against `affable-shark`, whose input grid is `min 64, step 16`:

| call | raised by `infer` |
|---|---|
| `inputs={"input0": <250x250 ndarray>}` | `ValueError: Input 'input0' axis 'y' is 250, which is not on the model's grid (min 64, step 16). Nearest valid size: 240 or 256.` |
| `inputs={"input0": <48x48 ndarray>}` | `ValueError: Input 'input0' axis 'y' is 48, which is not on the model's grid (min 64, step 16). Nearest valid size: 64.` |
| `inputs={"input0": arr.tolist()}` | `ValueError: Input 'input0' did not resolve to a numpy array (got list).` |

250 is **well above** the minimum of 64 and is still refused: on a parameterised axis the admissible sizes are `min + n*step`, so `>= min` is not the test. The message names the nearest valid size(s) in both directions — parse it rather than searching for a size yourself.

**The two grid rows are conditional; the third is not.** The type check runs before the RDF is read, so a non-array value is always refused. The grid check is the input-FIT pre-check, and it is **skipped** — leaving the array queued rather than refused — when you passed `default_blocksize_parameter`, when the model is Cellpose 4 (both of those tile, so an off-grid whole-image size is legitimate and refusing it would be the bug), or when the pre-check's RDF read failed, which is the [`checks_skipped`](#checks_skipped--present-only-when-the-pre-checks-could-not-run) case. The separate output-extent pre-check carries no such exemption — it runs whenever the RDF was read — but it has a narrower reach of its own: it passes any model that does not declare exactly one input.

The same array, same model, same app version, differing only by that one kwarg:

```python
await mr.infer(model_id="affable-shark", inputs={"input0": arr_250x250})
# ValueError: Input 'input0' axis 'y' is 250, which is not on the model's
#             grid (min 64, step 16). Nearest valid size: 240 or 256.

await mr.infer(model_id="affable-shark", inputs={"input0": arr_250x250},
               default_blocksize_parameter=128)
# 'ij-f9a78c9a130e'   <- accepted, queued, tiled
```

So do not write a caller that *depends* on getting the raise, and do not read one successful off-grid call as proof the grid does not apply. The table under **`size` is a grid, not a minimum** above says what each case does instead.

Over RPC these surface as the raised `ValueError` wrapped in the transport's remote-exception type, with the original message as the final line of the traceback; the HTTP path was not measured here.

**`result`'s value type is either an array or a presigned URL string, and from app version 2.11.25 the runner decides for you when it has to.** With `return_download_url=True` every output is a URL. With the default `false` an output comes back as the array itself **when the whole status payload still fits in one transport message**, and is converted to a URL automatically when it does not. So a large result no longer breaks the status read — it arrives as a URL you fetch.

**Exception: a Model Runner deployed without a token** (`is_anonymous` in `get_status`; the public one has a token) cannot give download links. There a result over about 260 kB makes the request `failed`, `return_download_url=True` is refused, and over plain HTTP no array can be fetched.

The threshold is a property of the transport, not of the model: a single Hypha RPC message is sent in one piece only up to 263,168 bytes, and the runner reserves a little of that for the message frame, leaving a **262,656-byte** budget.

**That budget applies to the encoded status payload, not to the arrays alone** — it counts the outputs' bytes *plus* each array's header *plus* the surrounding status envelope. So the outputs' raw size (`sum(a.nbytes)`) settles only one side of the question:

- raw size **above** 262,656 bytes — always converted to a URL;
- raw size **at or below** it — the runner encodes the payload and measures it, so a result sitting just under the line can still convert once headers and envelope are counted.

**Do not predict the value's type from the output size. Branch on the type** (see below). Size tells you only that a big result will certainly be a URL.

Measured on the live app at 2.11.25, `affable-shark`, **no `return_download_url` passed on either call**:

| input | output | `result` value |
|---|---|---|
| `(1,1,176,176)` | `(1,2,176,176)` f32 = 247,808 B | the array, inline — completed in 10.1 s |
| `(1,1,288,288)` | `(1,2,288,288)` f32 = 663,552 B | a presigned URL (361 chars), fetched back to the full array — completed in 10.4 s |

⛔ **Over HTTP this is only half fixed, and the half that remains is the small-result one.** An output that stays inline is still an ndarray encoded as raw bytes, and bytes have no JSON encoding at any length — so `get_infer_status` over the HTTP route still answers

```
500 {"detail":"TypeError: Object of type bytes is not JSON serializable"}
```

for any result that stays inline, while the same job read over Hypha RPC returns normally. Measured anonymously on the live app at 2.11.25: `ambitious-ant`'s 262,144-byte output, which stays inline, gave HTTP `500` and RPC `completed`; `affable-shark`'s 663,552-byte output, which converts to a URL, gave HTTP `200 completed`. Note the shape of the trap — **the bigger result is the one HTTP can read.**

**So over HTTP, keep passing `return_download_url=True`** (it is refused only by a Model Runner without a token, see above). It is only on Hypha RPC that the flag became optional.

**What this means for you as a caller.** On Hypha RPC you no longer have to pass `return_download_url=True` to avoid a hang. But you must **branch on the value's type**, because the default path can hand you either:

```python
import io, urllib.request
import numpy as np

value = result[output_key]
if isinstance(value, str):          # a presigned URL
    with urllib.request.urlopen(value) as fh:
        array = np.load(io.BytesIO(fh.read()), allow_pickle=False)
else:                               # already the array
    array = value
```

Pass `return_download_url=True` when you want **one** shape unconditionally — that is still the simplest thing to write, and it is unchanged. A reader who documents one shape as "the" shape of `result` is wrong for the other call.

> **Before 2.11.25** the default path never converted, so both routes failed and the two failures looked nothing alike. Over HTTP *every* inline array output answered `500 {"detail":"TypeError: Object of type bytes is not JSON serializable"}` at any size. Over Hypha RPC it was size-dependent: a large or server-tiled result failed to marshal and `get_infer_status` never returned.
>
> What 2.11.25 changed is the **RPC** half, by converting an over-budget result to a URL. The HTTP half changed only as a side effect: a converted result is a string, so it serialises. An under-budget result is still bytes and still `500`s over HTTP, which is why the warning above tells HTTP callers to keep passing the flag. If you are talking to an older deployment, pass it on either route.

### Parameters

| Name | Type | Required | Default | Description |
|------|------|----------|---------|-------------|
| `model_id` | `str` | **Yes** | — | Model identifier |
| `inputs` | `ndarray \| str \| dict` | **Yes** | — | Input: numpy array (RPC only), file path from `get_upload_url`, or HTTP/S URL |
| `return_download_url` | `bool` | No | `false` | Return download URLs instead of arrays |
| `weights_format` | `str \| null` | No | `null` | Preferred weights format |
| `default_blocksize_parameter` | `int \| null` | No | `null` | Override tiling block size |
| `sample_id` | `str` | No | `"sample"` | Request identifier for logging |
| `cache` | `"skip" \| "check" \| "reuse"` | No | `"check"` | Model-cache policy. `check` (default) compares a published model with the zoo at most once a minute and reloads only if it changed, so for up to one minute after a new version is published the answer may still come from the version before; `skip` forces a full re-download/reload even if warm, and is the way to be sure of the newest version; `reuse` trusts the local cache / warm model with no round-trip. Reload timing surfaces in the `model_download` stage of `get_infer_status`. |

### Input Types

1. **Numpy array** (Hypha RPC only): `inputs=array`, or `inputs={"<input_id>": array}` for a multi-input model. **This works.** Measured against production on app 2.11.25, anonymously, `affable-shark`:

   | form | raw size | result |
   |---|---|---|
   | bare `ndarray` `(1,1,256,256)` f32 | 262,144 B | completed in 10.0 s |
   | `{"input0": <the same array>}` | 262,144 B | completed in 10.6 s |
   | bare `ndarray` `(1,1,1024,1024)` f32 | 4,194,304 B | completed in 4.5 s |

   Still **bound every call** (`asyncio.wait_for`): a bounded call turns any future stall into an error rather than a wait for ever. That is a reason to set a timeout, not a reason to avoid arrays.

   Use the file-path workflow instead when the input is already a file, or when you are calling over **HTTP**, where an array cannot be sent at all.

Each `infer` call returns a `request_id`; the examples below then resolve it via `get_infer_status`.

2. **File path** (recommended — all access methods): Upload first via `get_upload_url`
   ```python
   request_id = await mr.infer(model_id="affable-shark", inputs="temp/uuid.npy", return_download_url=True)
   ```

3. **HTTP/HTTPS URL**: Direct URL to a downloadable `.npy` or image file
   ```python
   request_id = await mr.infer(model_id="affable-shark", inputs="https://example.com/image.npy", return_download_url=True)
   ```

4. **Dict** (multi-input models): Map input names to file paths or URLs
   ```python
   request_id = await mr.infer(model_id="multi-input-model", inputs={"input0": "temp/file1.npy", "input1": "temp/file2.npy"}, return_download_url=True)
   ```

### Response

`infer` returns the `request_id` string. The **`result`** you read from `get_infer_status` is a dict keyed by output id. With `return_download_url=True`:
```json
{"output0": "https://hypha.aicell.io/s3/.../temp/uuid.npy?X-Amz-..."}
```
Without it, each value is **either** the numpy array **or** a URL — the runner converts a result that will not fit in one transport message, so you cannot tell which from the flag alone. Branch on `isinstance(value, str)`; see the `infer` section above.

> **Output keys vary by model** — do not assume `"output0"`. Always read the output key from the model RDF: `rdf["outputs"][0]["id"]` (0.5.x) or `rdf["outputs"][0]["name"]` (0.4.x). Common examples: `"output0"` (affable-shark), `"prediction"` (dazzling-spider). Use `next(iter(result.values()))` as a fallback when key is unknown.

### HTTP POST Usage

⚠ **Two things make the obvious version of this fail.** The POST returns the `request_id` as a **JSON string, quotes included** — pass it on unstripped and the poll answers `404 Unknown request_id '"ij-…"'. Requests expire 60 minutes after completion`, which blames expiry for what is really a quoting bug. And `infer` is asynchronous, so the **first** poll is normally still `model_download`: a single read is never enough.

```bash
BASE="https://hypha.aicell.io/bioimage-io/services/model-runner"
# affable-shark's own test input, so this block runs exactly as it stands
IN="https://hypha.aicell.io/bioimage-io/artifacts/affable-shark/files/test_input_0.npy"

REQ=$(curl -s -X POST "$BASE/infer" \
  -H "Content-Type: application/json" \
  -d "{\"model_id\": \"affable-shark\", \"inputs\": \"$IN\", \"return_download_url\": true}" \
  | tr -d '"[] ')          # strip the JSON punctuation — `jq -r .` does the same,
                           # but jq is not installed in the worker image

for i in $(seq 1 60); do   # poll to a TERMINAL state, never once
  ST=$(curl -s "$BASE/get_infer_status?request_id=$REQ")
  STATE=$(printf '%s' "$ST" | sed -n 's/.*"state": *"\([a-z_]*\)".*/\1/p')
  echo "poll $i: $STATE"
  case "$STATE" in completed|failed|cancelled) break;; esac
  sleep 5
done

# with return_download_url=true each output is a presigned URL; the header is REQUIRED
RES=$(printf '%s' "$ST" | sed -n 's/.*"output0": *"\([^"]*\)".*/\1/p')
curl -fsSL -H 'Accept-Encoding: identity' -o result.npy "$RES"
head -c6 result.npy | grep -q NUMPY || echo "not an npy — did you forget the header?"
```

Measured verbatim against production on app 2.11.25 (`affable-shark`, anonymous):

```
raw POST body        "ij-784788028c6a"        <- the quotes are in the body
polled unstripped    404 Unknown request_id '"ij-784788028c6a"'. Requests expire 60 minutes…
REQ=ij-784788028c6a  poll 1 model_download -> poll 2 running -> poll 3 completed
result.npy           524,416 bytes, NUMPY magic OK
```

### Download Results

```bash
# Once get_infer_status result is populated (return_download_url=True), download each output URL:
curl -fsSL -H 'Accept-Encoding: identity' --output result.npy "<download_url>"

# Load in Python
import numpy as np
result = np.load("result.npy")
```

---

## `get_infer_status`

Poll for an `infer` job's progress and result.

### Parameters

| Name | Type | Required | Description |
|------|------|----------|-------------|
| `request_id` | `str` | **Yes** | The id returned by `infer`. |

### Response

Shared progress dict — terminal when `completed_at` is not `null`, or equivalently when `state` is one of `completed`, `failed` or `cancelled`:

```json
{
  "state": "completed",
  "submitted_at": 1735689590.0,
  "completed_at": 1735689645.0,
  "result": {"output0": "https://…/temp/uuid.npy?X-Amz-…"},
  "stages": {
    "model_download": {"start": 1735689600.0, "end": 1735689625.0},
    "env_setup":      {"start": null, "end": 1735689625.0, "queue_position": null},
    "run":            {"start": 1735689630.0, "end": 1735689645.0, "queue_position": null}
  }
}
```

A result that cannot be stored for download makes the request `failed`, with the reason in `result["error"]`.

**`queue_position` is `null` on a finished job, and `0` does NOT mean done.** It is non-`null` only
while the job is in that stage, and there `0` means the job is EXECUTING, not that it is finished.
`N` means N jobs are ahead of it. Two jobs can execute at once, on two replicas, and both report
`0`. So a poll loop keyed on `queue_position == 0` fires while the work is still running and never
fires when it ends: use `completed_at`, or `state`.

Note the `end` without a `start` in `env_setup` above, and that it equals `model_download.end`.
Neither is a transcription slip. A stage's `end` is the next stage's QUEUE-ENTRY mark, not its
execution start, falling back to `completed_at` once the job is terminal. On an infer job nothing
enters the environment-build stage, so both ends are the same value: the moment the run joined the
GPU queue. `env_setup.start` stays `null` because nothing ever started, and a `start` is only set
once a stage reaches the front of its queue and actually begins. That also means a stage's `end`
can precede `run.start`, by however long the GPU queue was.

`state` is one of `queued`, `model_download`, `env_setup`, `running`, `completed`, `failed` or `cancelled`. `env_setup` is reachable only on a custom-environment test run, so an infer job never reports it, but match on the full set rather than on a subset.

**The per-stage timestamps and the queue position live under `stages`, not at the top level.** There is no top-level `queue_position`, `model_download`, `env_setup` or `running`: a loop that reads those gets `None` or a `KeyError`. The queue position for the GPU queue is `stages.run.queue_position`, and `stages.env_setup` is unused on the infer path.

`result` holds the output dict on success or `{"error": "..."}` on failure. A request expires 60 minutes after completion, and an unknown or expired id raises `KeyError` naming that window.

### `checks_skipped` — present only when the pre-checks could not run

From model-runner **2.11.26**. `infer` pre-checks two things before queueing — that the input fits
the model, and that the model can return a result for an input that size — and both read one RDF.
That read fails **open**: when it fails the job is queued anyway. `checks_skipped` is how you find
out that it did.

```json
{
  "state": "completed",
  "submitted_at": 1735689590.0,
  "completed_at": 1735689645.0,
  "result": {"output0": "https://…/temp/uuid.npy?X-Amz-…"},
  "stages": { "…": "…" },
  "checks_skipped": {
    "checks":   ["input_fit", "output_extent"],
    "reason":   "rdf_unreadable",
    "error":    "TimeoutError",
    "attempts": 2,
    "seconds":  6.51
  }
}
```

- **Test for PRESENCE, not value.** On the normal path the key is **absent** — not present and
  empty — so the common payload is unchanged and `if "checks_skipped" in status:` is the whole
  test.
- **Top level, never inside `result`.** `result` is the model's own output keyed by output-tensor
  name; a caller unpacking it must not meet a field describing the request.
- **`error` is the exception CLASS only**, never its message: a message can carry a URL and this
  field is public.
- **The read is retried once** (5.0 s, then 1.5 s — worst case about 6.5 s). A transient the retry
  survives leaves nothing behind, because the checks then ran.
- **It is not a failure — but ASSERT THE RETURNED SHAPE when it is present.** The job ran
  normally; what you lost is the pre-check. Measured on a fixed-output model, an unchecked
  oversized `(1, 1, 768, 768)` input came back silently cropped to `(1, 2, 256, 256)` and reported
  success. Apply the model's own declared sizes yourself, and compare the output extent against
  what you sent.
- It is persisted with the job, so a replica replaced between queueing and your first poll still
  reports it.

**What its ABSENCE means, stated narrowly: the RDF was READ.** It does *not* mean both checks ran.
Each pre-check also declines by design on shapes it cannot judge — the input-fit check is not run
when the request routes through blocked prediction (an explicit `default_blocksize_parameter`, or a
Cellpose 4 model), and the output-extent check passes any model that does not have exactly one input.
Those deliberate skips are **not** reported by this field.

---

## `test`

Run the official bioimage.io test suite on a model.

**Asynchronous.** `test` returns a `test_run_id` string; poll [`get_test_status`](#get_test_status) until terminal, then read `result` (the report). Each run executes the model in a **child process** for GPU/CUDA context isolation — no residual VRAM stays pinned across calls. The report is **auto-published** to the `bioimage-io/test-reports` collection (`staged/` slot when `stage=True`, else `published/`) under the app's own credentials — there is no `attach_test_report` / `hypha_token` parameter.

### Parameters

| Name | Type | Required | Default | Description |
|------|------|----------|---------|-------------|
| `model_id` | `str` | **Yes** | — | Model identifier |
| `stage` | `bool` | No | `false` | Test the staged version instead of the published one; report lands in the `staged/` slot. **Only for a model the user owns.** Testing someone else's draft produces a report about weights its author has not published, filed against their model. Leave it at the default for every model that is not the user's. |
| `cache` | `"skip" \| "check" \| "reuse"` | No | `"check"` | Model-cache policy (same values as `infer`). `check` (default) re-downloads only if the artifact changed and re-runs the test; `skip` forces a fresh download + re-test, bypassing cached results; `reuse` trusts the cached package and any cached report. |
| `custom_environment` | `bool` | No | `false` | If `true`, run inside the conda env declared by the model's own weights `dependencies` (built via `mamba`, **cached** on the shared PVC and LRU-evicted — not deleted per call). Test-only: `infer()` always uses the shared venv. If `false`, run in the RuntimeApp's shared venv — the same one that serves `infer()`. |

### Usage

```python
# Submit — returns a run id, not the report.
test_run_id = await mr.test(model_id="affable-shark")

# Poll until terminal, then read the report.
import asyncio
while True:
    status = await mr.get_test_status(test_run_id=test_run_id)
    if status["completed_at"] is not None:
        break
    await asyncio.sleep(10)   # NOT 2 — see the polling-interval measurements in
                              # model-runner.md: at a 3-second interval 36-40% of
                              # calls were rejected under load, and the service is
                              # shared. A tight loop costs you throughput, not speed.
report = status["result"]
# A refused or crashed run has NO "status" key — it is {"error": "..."} instead.
print(report.get("status", report.get("error")))   # "passed" / "valid-format" / "failed"

# Model with a custom conda env declared via the weights `dependencies` field.
# Needs mamba or conda on the replica's image; since 2.11.9, refused by name when
# neither is present, as {"error": "Cannot test '<model_id>' with
# custom_environment=True: this model-runner image installs none of [...] ..."}.
test_run_id = await mr.test(model_id="resourceful-lizard", custom_environment=True)
```

---

## `get_test_status`

Poll for a `test` job's progress and result. Same shape as [`get_infer_status`](#get_infer_status); `result` holds the test report (`result["status"]`) on success or `{"error": "..."}` on failure. Runs expire ~24 h after completion.

### Parameters

| Name | Type | Required | Description |
|------|------|----------|-------------|
| `test_run_id` | `str` | **Yes** | The id returned by `test`. |

---

## `cancel_request`

Cancel a queued or running `test` or `infer` request.

### Parameters

| Name | Type | Required | Default | Description |
|------|------|----------|---------|-------------|
| `request_id` | `str` | Yes | — | The id returned by `test()` (`tj-…`) or `infer()` (`ij-…`) |

### Response

```json
{"request_id": "ij-9ecba50d5775", "state": "cancelled", "cancelled": true}
```

**Three things about it that surprise people, all from the service's own description.**

**Routing is by the id prefix**, `tj-` for a test and `ij-` for an infer, so you pass the request id
back exactly as you received it rather than saying which kind it was.

**An already-finished request is a no-op, not an error**: you get `cancelled: false` and the state it
had. So a `false` here does not mean the cancel failed, it usually means you were too late. An
unknown id is the case that raises.

**It frees the queue, not the device.** A GPU call already dispatched to the runtime is not
force-killed, so cancelling a job that has reached the GPU stops anything behind it from waiting on
your slot but does not stop the computation you started. A cancelled request becomes terminal with
`result={"error": "cancelled"}`.

Use it rather than abandoning a timed-out request: an abandoned job keeps its place in the shared
queue and computes a result nobody will read.

---

## `validate`

Validate an RDF dictionary against bioimage.io specifications.

### Parameters

| Name | Type | Required | Default | Description |
|------|------|----------|---------|-------------|
| `rdf_dict` | `dict` | **Yes** | — | Full RDF dictionary |
| `known_files` | `dict \| null` | No | `null` | File path → hash mapping |

### Response

```json
{
    "success": true,
    "details": "Validation summary tables..."
}
```

### Usage

```python
rdf = await mr.get_model_rdf(model_id="affable-shark")
result = await mr.validate(rdf_dict=rdf)
print(f"Valid: {result['success']}")
```

---

## `get_upload_url` — Supported File Formats

| Extension | Format | Best For | Notes |
|-----------|--------|----------|-------|
| `.npy` | NumPy binary | All cases | Preserves exact shape and dtype; preferred format |
| `.png` | PNG image | 2D uint8 images | Lossless; single-channel (grayscale) or 3-channel (RGB) |
| `.tiff` / `.tif` | TIFF image | 2D/3D scientific images | Supports float32. All pages are read, see below |
| `.jpeg` / `.jpg` | JPEG image | 2D RGB previews | Lossy compression; not recommended for analysis |

**TIFF, by upload or by URL (from 2.11.39).** All pages are read. Two to eight channels arrive as `(height, width, channels)`, a stack as `(slices, height, width)`; colours of 16 bits stay `uint16`. A stack that no label marks as one and that has at most 8 slices may be taken for channels. Exception: several pages with a colour palette or inverted grey give the first page.

**Recommendation**: Use `.npy` for all programmatic workflows. Use `.png`/`.tiff` only when the input is already in that format.
