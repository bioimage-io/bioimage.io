# Run a zoo model on the user's images

Covers running one BioImage Model Zoo model on the user's own images through the public Model Runner: choosing the model, shaping the input, submitting, polling and reading the result.
Read this when the user wants a segmentation, denoising or other prediction from an existing zoo model. To compare several models, read [screen-models.md](screen-models.md) instead.

Settle the intake block from [SKILL.md](../SKILL.md) first: the output, what "done" means, the check images and the metric.

## 1. Connect

Install what the examples and `scripts/score.py` use. `imagecodecs` is needed to read LZW-compressed TIFFs, which many microscopes and Fiji write:

```bash
pip install "hypha-rpc>=0.21.40" numpy scipy scikit-image tifffile imagecodecs imageio
```

Every Model Runner call is **anonymous**. Pass no `token` key and no `workspace` key. A stale token is worse than none: an exported, expired `HYPHA_TOKEN` makes every call fail with `Authentication error: Signature verification failed`, so `unset HYPHA_TOKEN` if you see that.

```python
import asyncio
from hypha_rpc import connect_to_server

server = await connect_to_server({"server_url": "https://hypha.aicell.io"})
mr = await server.get_service("bioimage-io/model-runner", {"mode": "random"})   # works also while it runs at two sites
```

From the shell the same id works: `bioengine call bioimage-io/model-runner <method> --args '{...}' --json`. The CLI does not poll for you.

Submit and poll through the same `mr`: a request is known only at the site that took it. If you leave out the mode and `get_service` raises `Multiple services found`, a second Model Runner is registered in the workspace. To name one of them, see [model-runner.md § Service ID — discover before calling](../apps/model-runner/model-runner.md#service-id--discover-before-calling).

## 2. Choose the model

**Cells or nuclei to segment: start with Cellpose-SAM (`idealistic-eagle`), not with a search.** Score it on about three annotated images of the user. If it scores well, keep it and stop. If it scores poorly, see [screen-models.md § 2](screen-models.md#2-build-the-candidate-list): fine-tune Cellpose-SAM, or compare the other general models when you will not fine-tune. Search the zoo for other tasks (restoration, denoising), or for a specialist whose description names exactly the user's structure:

```python
hits = await mr.search_models(keywords=["nuclei", "segmentation"], limit=10)
for h in hits:
    print(h["model_id"], h["description"][:60], h["fits_here"], h["fits_here_reason"])
```

- A hit has the keys `model_id`, `description`, `gpu_memory`, `fits_here`, `fits_here_reason`. There is no `id` and no `name`. Hits are `ObjectProxy` objects, so `h.get("id")` returns `None` silently: use `h["key"]`, and `dict(h)` to see what is there.
- Keywords are AND-matched against model tags. If a search returns little, try synonyms ("restoration", "noise" for denoising). Known working presets are in [assets/search_keywords.yaml](../apps/model-runner/assets/search_keywords.yaml).
- `search_models` returns only models that pass the inference check (`ignore_checks=False` is the default).
- `fits_here` is `null` for most models because no GPU memory was measured. Treat only `False` as "does not fit". Details: [model-runner.md § Will it fit your GPU? `gpu_memory` and `fits_here` on a search hit](../apps/model-runner/model-runner.md#will-it-fit-your-gpu-gpu_memory-and-fits_here-on-a-search-hit).

If the user names a model family, these ids skip the search:

| User says | `model_id` |
|---|---|
| Cellpose cyto3, an older general cell model | `famous-fish` |
| StarDist nuclei, fluorescence | `fearless-crab` |
| StarDist nuclei, brightfield or H&E (never fluorescence) | `chatty-frog` |
| HPA nucleus / HPA cell body (3-channel) | `conscientious-seashell` / `loyal-parrot` |
| UNet nucleus (foreground + boundary) | `affable-shark` |
| Cellpose-SAM (3-channel; pad a side below 256; send the whole image, the runner tiles it) | `idealistic-eagle` |
| Cellpose-DINO (3-channel; pad each side to a multiple of 8) | `famous-sheep` (ViT-L) / `passionate-bug` (ViT-B) |
| micro-SAM, automatic masks | not Model Runner: [screen-models.md § 2](screen-models.md#2-build-the-candidate-list) |
| Denoising | `dazzling-spider` (output key `prediction`) |
| Mitochondria in EM, 2D | `territorial-cricket` |

More ids and the traps around them (models that are advertised but fail, prediction enhancers that read like segmenters): [model-runner.md § Canonical model IDs](../apps/model-runner/model-runner.md#canonical-model-ids).

**A pick from metadata alone needs a look.** If the user did not name the model and you have no annotated images to screen on, run 2 or 3 candidates (for cells and nuclei: Cellpose-SAM and one or two other general models) on one of the user's images, save their outlines side by side (`selection_check.png`), and show it before the full run. Record the basis as "metadata only" in the run record (section 8), with what the check showed.

Then read the model before you run it:

```python
rdf = await mr.get_model_rdf(model_id=model_id)
inp, out = rdf["inputs"][0], rdf["outputs"][0]
in_key  = inp.get("id")  or inp.get("name")     # 0.5.x RDF: id; 0.4.x RDF: name
out_key = out.get("id")  or out.get("name")     # never assume "output0"
doc = await mr.get_model_documentation(model_id=model_id)   # str or None
```

`get_model_documentation` returns `None` for many models. Handle that first, and then fall back to the RDF `tags` and `description`. A model trained on brightfield or H&E is wrong for fluorescence and the reverse. Some models are served a generic readme instead of their own (it starts with `# Specifications for bioimage.io`): treat that as no documentation. See [model-runner.md § Step 3: Read model documentation before running](../apps/model-runner/model-runner.md#step-3-read-model-documentation-before-running).

## 3. Shape the input to what the model declares

The runner does **not** reshape or resize anything. Read `rdf["inputs"][0]["axes"]` and conform to it.

- **Leading axes.** A bare `(H, W)` sent to a model declaring `(batch, channel, y, x)` is refused. Add them: `arr[None, None, ...]`. Multi-channel models take `(1, C, H, W)`.
- **Channels.** A model that declares 3 channels (Cellpose-SAM, HPA, RGB models) refuses a single-channel array. What a grayscale image needs depends on the model. **Cellpose-SAM and Cellpose-DINO** (`idealistic-eagle`, `famous-sheep`, `passionate-bug`): use the first channel and leave the other two empty, as Cellpose itself does, `np.stack([g, 0 * g, 0 * g])[None]`. On most images it makes no difference; on some unstained cells copying the channel cost 0.03 to 0.13 F1. **Subtract the background first only when it is far above 0 against the image's own range**, as in some raw 16-bit camera images: `p1, p99 = np.percentile(g, [1, 99])`, and if `p1 > 5 * (p99 - p1)`: `g = g.astype("float32") - p1`, with several stains in each channel. The zoo's packages put a border of zeros around the image before they normalise it, and next to such a background that border costs cells. Do not do it on every image: on ordinary ones it changes nothing on average, and in single image sets it cost some F1. The limit of 5 was chosen after seeing the data: such images had 22 and more, ordinary ones at most 7, nothing between was tried, and the effect on ordinary images was measured for `idealistic-eagle` and `famous-sheep` only. `general_masks` in [screen-models.md](screen-models.md) does this for you. The descriptions of the two DINO models may still say to copy it: do not. **micro-SAM** in Model Fine-tune: send one plane, the app copies it, as that model needs. *Measured for all three Cellpose models, with Cellpose's own program and with the zoo's packages, and for micro-SAM `vit_l_lm` and `vit_b_lm`.* Any other model: read its description. Record what you sent.
- **Look at every channel on its own before you join channels.** Do not merge a channel that shows cell bodies with channels that show nuclei, for example by their maximum: it fills in the cells, and the model then outlines whole cells where nuclei were asked for. Send only the channels that show the structure the user wants, and record which ones.
- **Size grid.** A parameterised axis accepts `min + n*step` only, not any size above `min`. The refusal names the nearest valid size: use it.
- **Fixed size.** A model that declares a fixed size accepts only that size. Pad a smaller image to it and crop the result back. Tile a larger one client-side and assemble the result yourself. **Exception: the Cellpose 4 models (Cellpose-SAM, Cellpose-DINO) are tiled by the runner.** You recognise them by the `cellpose_flow_dynamics` step in the output's `postprocessing` in the RDF. Send the whole image as one request (Cellpose-SAM refuses a side below 256, Cellpose-DINO a side below 64 or not a multiple of 8: pad, then crop the masks back): a whole 700x1100 frame returned 700x1100 labels in 18 to 32 s. Tiling it yourself sends about 24 requests per frame for the same result. **The Cellpose 3 models are not tiled:** read their RDF like any other. `famous-fish` (cyto3) accepts exactly 565x807, and a smaller or a larger image is refused. Pad or tile to that size, or use Cellpose-SAM (`idealistic-eagle`).
- **Downsampling: segment coarse, measure fine.** Downsample only when the objects must be smaller in pixels for the model (Cellpose expects about 30 px diameters) or the image is too large to send. If only the image size is the problem, tile at native resolution on the size grid instead. When you do downsample, upsample the labels back nearest-neighbour, measure on the full-resolution image, record the factor, and report the boundary check in section 7 (against a native or finer reference).
- **Normalisation.** Send float32. The runner applies the `preprocessing` that the RDF declares, so do not repeat it. When the RDF declares none (`famous-fish`), a percentile normalisation (1 to 99.8) is usually enough. **Dim objects:** if the score shows reference objects being missed, look at their intensity. When they are dim, clip the bright tail (normalise to a lower upper percentile) or log-compress the image before segmenting, and re-score. Choose the setting on the held-out images, and record it in `run_record.json`.
- **Check the output shape against the input.** A replica can return a single block of an oversized input with no warning. Compare `prob.shape[-2:]` with the input's spatial shape and raise if they differ.

Full input table, multi-input dict form and the error strings: [model-runner.md § infer() input convention](../apps/model-runner/model-runner.md#infer-input-convention).

## 4. Send the input: URL by default

| How | When |
|---|---|
| an `https://` URL the worker can fetch | default |
| `get_upload_url` + HTTP PUT, then pass the returned `file_path` | a local file, and **every array above about 2 MB** |
| an inline `np.ndarray` | a small tile or a shape check, below about 2 MB |

An array inside the call costs the shared server more than twice the work of an upload. This function decides by size, and works for Model Runner and Model Fine-tune. The names are not guessable, so copy it:

```python
import io, urllib.request, numpy as np

async def send(app, arr):
    """What to pass as input: a small array as it is, a larger one as an uploaded file."""
    if isinstance(arr, str) or arr.nbytes < 2_000_000:      # a string is a URL or a file_path
        return arr
    slot = await app.get_upload_url(file_type=".npy")   # one of .npy .png .tif .tiff .jpg .jpeg
    buf = io.BytesIO(); np.save(buf, arr)                # -> {"upload_url": ..., "file_path": ...}
    urllib.request.urlopen(urllib.request.Request(
        slot["upload_url"], data=buf.getvalue(), method="PUT",
        headers={"Content-Type": "application/octet-stream"}))
    return slot["file_path"]                             # the PATH, not the URL

inputs = await send(mr, arr)
```

A slot expires after one hour, so request it just before the upload. Uploading works anonymously when the runner itself has storage access: `(await mr.get_status())["s3_upload_available"]` says so. The shell version with `curl` is in [model-runner.md § Uploading a local image — the full contract](../apps/model-runner/model-runner.md#uploading-a-local-image--the-full-contract).

**A TIFF by URL or upload** is read whole, with all pages: two to eight channels arrive as `(height, width, channels)`, a stack as `(slices, height, width)`. Bring it into the model's axes yourself, best as `.npy`. Details: [api_reference.md § `get_upload_url` — Supported File Formats](../apps/model-runner/references/api_reference.md#get_upload_url--supported-file-formats).

Inputs larger than a few hundred MB: tile or use a pyramid level. A single call into the app is capped at 600 s, including fetching the input.

## 5. Submit and poll

`infer` returns a `request_id`, not a result. Poll `get_infer_status(request_id=...)` every **10 seconds or slower** until `completed_at` is set (or `state` is `completed`, `failed` or `cancelled`). Faster polling does not get your result sooner; it gets other callers' requests rejected.

**The public Model Runner is shared and has few GPUs.** Budget your use of it:
- segment each image once, save the labels, and tune everything downstream (thresholds, linking) offline on the saved labels;
- keep at most 3 requests in flight, and run all images of one model before the next model: each GPU slot holds one model, and loading a large one takes about 30 s. When all slots are in use by other models, your first call can wait 60 s more. `(await mr.get_status())["gpus"]` lists the slots with the model each one holds;
- screen models or preprocessing on 3 images or fewer;
- call `cancel_request(request_id=...)` for every job you stop waiting for, including when you kill your own script.

```python
import asyncio, io, random, time, urllib.request
import numpy as np

async def run_infer(mr, model_id, inputs, *, timeout=900, **kwargs):
    """Submit, poll, return {output_key: ndarray}. Raises on failure or timeout."""
    rid = await asyncio.wait_for(mr.infer(model_id=model_id, inputs=inputs,
                                          return_download_url=True, **kwargs), 120)
    deadline = time.monotonic() + timeout
    while True:
        st = await asyncio.wait_for(mr.get_infer_status(request_id=rid), 180)
        if st["completed_at"] is not None:
            res = st["result"]
            if "error" in res:
                raise RuntimeError(res["error"])
            def fetch(url):
                with urllib.request.urlopen(url) as r:
                    return np.load(io.BytesIO(r.read()), allow_pickle=False)
            return {k: fetch(v) if isinstance(v, str) else np.asarray(v) for k, v in res.items()}
        if time.monotonic() > deadline:
            await mr.cancel_request(request_id=rid)     # give the GPU slot back
            raise TimeoutError(f"{rid} not finished after {timeout}s")
        await asyncio.sleep(10 * random.uniform(1.0, 1.3))

result = await run_infer(mr, model_id, {in_key: inputs})
prob = result[out_key]
```

What the helper relies on:

- **`infer` can raise instead of returning an id.** It checks the input against the model before it queues anything, so a wrong size or channel count raises from the submit and no job exists. Wrap the submit, and also check the polled state: the size pre-check is skipped for the Cellpose 4 models and when you pass `default_blocksize_parameter`, and both pre-checks were skipped when the status carries a top-level `checks_skipped`.
- **`return_download_url=True` returns each output as a presigned `.npy` URL.** It makes the result type predictable and is required on the HTTP route. A Model Runner deployed without a token refuses it (`is_anonymous` in `get_status`; the public one has a token). With `curl`, pass `-H 'Accept-Encoding: identity'` and quote the URL, or you save the gzip body instead of the array.
- **The status fields.** The stage timestamps and the queue position are under `st["stages"]`, not at the top level. The result is `{output_key: value}` or `{"error": "..."}`.
- **Abandoning a request.** Call `cancel_request(request_id=...)` whenever you stop waiting, so the queued job does not run for nobody.
- **Expiry.** A finished request is kept for 1 hour. Poll it through to completion. A later `get_infer_status` raises `KeyError`.
- **Many images, one model.** Pass `cache="reuse"` after the first successful run. The default `"check"` compares a published model with the zoo at most once a minute, so for up to a minute after a new version is published the answer may come from the old one. `cache="skip"` takes the newest for sure, but use it only for a model that nobody else is running: it takes the files away from a running job, which then fails.

How busy the service is: `(await mr.get_status())["queue"]["unfinished"]`. Field-by-field reference: [model-runner.md § `get_status()["queue"]` — how busy the service is, without polling every job](../apps/model-runner/model-runner.md#get_statusqueue--how-busy-the-service-is-without-polling-every-job) (fetch that section only).

## 6. When it fails

Read the **last line** of a remote error. The head is truncated transport noise. The exception type and message are at the end.

| What you see | What to do |
|---|---|
| a `failed` job whose error starts with `Runtime busy, retry later:` | the service is saturated. Nothing ran. Retry later, not immediately |
| out of memory (`OutOfMemoryError`, `CUDA out of memory`, `unpickle serialized`) | transient. Retry the same call after 15, 30, then 45 s. Retry only on these |
| `not on the model's grid ... Nearest valid size: N` | resize or pad to N |
| `has no axis with the 3 channels that the model declares`, or `axis 'c' is 1, but the model declares a fixed 3` | fill the three channels as this model wants it (section 3) |
| `This model's output ... is declared at a fixed y=...` | tile to the model's declared input size |
| no answer for minutes on a fixed-size model | the input shape is wrong. Conform to the RDF |
| `ModuleNotFoundError` from the inference child | the model needs a package the runner lacks. Choose another model |

For any other error, grep [troubleshooting.md](troubleshooting.md) for its text.

If the public queue is the problem: for a few images, run the model locally with `pip install "bioimageio.core==0.11.0" "pydantic<2.14"` (the version the runner uses), plus the model's own framework, for example `torch`. For many repeated jobs, deploy your own Model Runner. Your own Model Runner is an app like any other: `bioengine apps run bioimage-io/model-runner --app-id model-runner --hypha-token same` (CLI 0.16.204 or newer) on your worker ([worker-setup.md](worker-setup.md)).

## 7. Read the output, then check it

Outputs are raw tensors, not instance labels. A UNet nucleus model returns foreground and boundary probabilities. A StarDist model needs its own postprocessing. A softmax model needs the right channel. Read [model-runner.md § Output interpretation guide](../apps/model-runner/model-runner.md#output-interpretation-guide) for the model you used before you count or measure anything.

Then score the result on the held-out images from the intake with `scripts/score.py`: `masks` for segmentation, `counts` for counting, `restore` for denoising. Report it in the form the SKILL.md check asks for: the metric, "n run of n planned", and the goal.

**Boundary check, for any per-cell measurement on downsampled masks.** Coarse labels put background pixels inside cell edges and cut cell pixels off. Measure how much each cell's value changes when its mask is eroded by 2 px, at the factor you used **and** at a reference: native masks (factor 1), or the finest factor the model handles, on one crop. A real gradient in the cell (a dim rim, a bright membrane) shifts the value at every factor, so act on the **excess** over the reference, not on the shift itself. If the excess is comparable to the difference you want to measure (between conditions, between cell types), segment at a finer scale or report per-cell values from the eroded masks. Report the factor, both shifts and the excess. It matters most where edge pixels carry the least signal (FLIM lifetimes, low-photon images).

```python
from scipy import ndimage as ndi
from skimage.morphology import disk
from skimage.transform import resize

def upsample(small_labels, shape):                          # nearest-neighbour, no smoothing
    return resize(small_labels, shape, order=0, preserve_range=True,
                  anti_aliasing=False).astype(np.int32)

def boundary_shift(labels, value, r=2):
    """Median relative change of each cell's mean value when its mask is eroded by r px."""
    ids = np.unique(labels)[1:]
    fp = disk(r)                                            # touching cells are kept apart
    core = np.where((ndi.minimum_filter(labels, footprint=fp) == labels) &
                    (ndi.maximum_filter(labels, footprint=fp) == labels), labels, 0)
    full = np.array(ndi.mean(value, labels, ids))
    eroded = np.array(ndi.mean(value, core, ids))           # NaN for a cell erosion removed
    return np.nanmedian(np.abs(eroded - full) / np.abs(full))

# on one crop: labels from the model at the factor you used, and at the reference factor
s_used = boundary_shift(upsample(labels_used, crop.shape[-2:]), crop)
s_ref = boundary_shift(upsample(labels_ref, crop.shape[-2:]), crop)
print(f"factor {factor}: shift {s_used:.1%}; reference (factor {ref_factor}) {s_ref:.1%}; "
      f"excess {s_used - s_ref:+.1%}")
```

## 8. Write the run record

After every analysis, write `run_record.json` beside the results and give its path in the report. It records what you chose, not only what ran: a reader must be able to repeat the run and see why this model.

```json
{
  "intake": {"output": "instance masks of nuclei", "done": "F1 of at least 0.75 on the held-out images",
             "images": "img_07, img_12, img_19 held out of 15", "metric": "instance F1 at IoU 0.5"},
  "selection": {"basis": "screened on 3 annotated images",
                "search_terms": [],
                "candidates": ["idealistic-eagle", "famous-sheep", "model-finetune:vit_l_lm"],
                "excluded": {"famous-fish": "would need tiles for these images"},
                "chosen": "famous-sheep"},
  "model": {"id": "famous-sheep", "rdf_version": "0.1.5", "provenance": null},
  "preprocessing": {"channels": "grayscale in the first of 3, others empty", "normalisation": "by the runner (RDF)",
                    "scale_factor": 4, "tiling": null, "boundary_check": "median shift 0.4 %, max 1.9 %"},
  "inputs": [{"file": "img_07.tif", "sha256": "..."}],
  "result": {"metric": 0.86, "runs": "3 run of 3 planned", "goal": "at least 0.75", "met": true}
}
```

`basis` is one of "named by user", "metadata only" (then also the outcome of the side-by-side check in section 2), "screened on N annotated images", or "visual inspection by the user (gallery)" (then also the gallery path and the model the user picked, or `null` while they have not). A ranking without annotated images is never a basis. Set `model.provenance` to the `provenance` block of the job status when the runner returns one, and to `null` otherwise: the RDF `version` and the input sha256 then identify the run. Take `rdf_version` from `rdf.get("version")`.

---
Read next only if: you are comparing several models ([screen-models.md](screen-models.md)); a model needs postprocessing ([model-runner.md § Output interpretation guide](../apps/model-runner/model-runner.md#output-interpretation-guide)); you hit an error not in the table ([troubleshooting.md](troubleshooting.md)).
