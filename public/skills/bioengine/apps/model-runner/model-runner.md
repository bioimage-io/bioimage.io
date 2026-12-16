# BioEngine Model Runner

Inference and discovery service for [BioImage.IO Model Zoo](https://bioimage.io) models. Runs on remote BioEngine workers — no local GPU required.

> **One runner serves every model, Cellpose-3 included.** From **model-runner 2.11.2** this runner loads Cellpose-3-and-earlier architectures from a separate internal environment, alongside Cellpose-4 (Cellpose-SAM / Cellpose-DINO) and micro-SAM. `bioimage-io/model-runner` is the only service id you need; there is no separate runner to resolve ids against.
>
> On **older workers** (before 2.11.2) this runner's runtime shipped Cellpose 4 only and rejected Cellpose-3 models. Workers are pinned and roll independently, so check the worker's deployed version before assuming which behaviour you get.
>
> **A grayscale image is refused by Cellpose-SAM — replicate the channel before sending.** Cellpose-4 / Cellpose-SAM declares its channel axis as `min=3, max=3`, so a single-channel array is rejected before inference starts, at any image size. A large share of real microscopy is single-channel, so this is the most common input failure, and it is a *different* axis from the size gotcha below — the size can be perfectly fine. Fix it on your side, because the runner will not reshape your array for you:
>
> ```python
> # arr is (y, x) or (1, 1, y, x) grayscale; Cellpose-SAM wants 3 channels
> import numpy as np
> arr = np.atleast_3d(arr)                      # -> (y, x, 1) if it was 2-D
> rgb = np.repeat(arr, 3, axis=-1)              # -> (y, x, 3)
> ```
>
> That replication is a deliberate choice you are making about your data, which is why the runner does not do it silently: it returns segmentations people treat as measurements, and a caller who sent one channel because their data IS one channel would otherwise get a plausible result computed on an array they never supplied. From the version carrying that fix the error names the axis, the required count and this remedy instead of reprinting bioimageio's raw `AxisInfo` objects.
>
> Cellpose-3 models declare large minimum input sizes. Sending a smaller array fails with an axis-size error before inference starts, which looks like a loading failure but is not: `famous-fish` needs at least 565x807, `happy-elephant` 1024x1024, `merry-gorilla` 1440x1920, `thoughtful-chipmunk` 1680x1475.

## Use this skill when

- The user wants to run a known BioImage.IO model on an image.
- The user wants to find candidate models for a task (e.g. nuclei segmentation, denoising).
- The user wants to compare multiple models against ground truth.
- The user wants to validate a model RDF or run BioImage.IO compliance tests.

## Contributing a model to the Zoo?

This skill is for **calling** an already-deployed model-runner to run existing BioImage.IO models. To **package and submit a new model** to the Zoo (RDF creation, weight-format conversion, static + dynamic validation, submission workflow, and the fixed runtime environment your architecture code will run against), load the [`bioimageio-models`](https://bioimage.io/skills/bioimageio-models/SKILL.md) skill instead.

## Setup

**Create an environment first — on Debian or Ubuntu a bare `pip install` is refused.** Their
system Python ships [PEP 668](https://peps.python.org/pep-0668/)'s `EXTERNALLY-MANAGED` marker,
so installing into it fails with:

```
error: externally-managed-environment
× This environment is externally managed
```

Measured on `ubuntu:24.04`, whose `python3` is **3.12.3** — so this hits you even though the
version requirement below is satisfied. The version is not the problem; the *environment* is.

```bash
sudo apt install -y git python3-venv     # neither is on a stock Debian/Ubuntu
python3 --version                        # need ≥ 3.11
python3 -m venv ~/.venvs/bioengine
source ~/.venvs/bioengine/bin/activate
pip install "bioengine[cli] @ git+https://github.com/aicell-lab/bioengine.git"
```

**Both prerequisites are real, and each failure names what is missing — read the error, it is the
fix.** This is a `git+https` install, so without `git` pip stops with
`ERROR: Cannot find command 'git' - do you have 'git' installed and in your PATH?`; without
`python3-venv`, `python3 -m venv` stops with `ensurepip is not available … you need to install
the python3-venv package`. Stock Debian and Ubuntu images ship neither.

If your system Python is older than 3.11 — Ubuntu 22.04 ships 3.10 — a venv built from it does
not help: the install fails with `requires a different Python`. Get a 3.11+ interpreter first;
the conda, mamba, `venv` and `uv` one-liners, and a `uv` trap worth reading, are in
[SKILL.md § 3. Environment](../../SKILL.md#3-environment).
Ask the user which of those they want rather than assuming `venv`.

If you only need to *read* the zoo — search, RDFs, documentation — you can skip the CLI entirely
and call the service from Python with `hypha_rpc`, as the next section does.

## Quick start — search the zoo in ten lines

Every **model-runner** call is **anonymous**: no `token` key, and no `workspace` key either.
(Deploying an app is the exception — see § Deploying and updating the model-runner app.) This
script runs as written.

```python
import asyncio
from hypha_rpc import connect_to_server


async def main():
    server = await connect_to_server({"server_url": "https://hypha.aicell.io"})
    mr = await server.get_service("bioimage-io/model-runner")

    hits = await mr.search_models(keywords=["nuclei segmentation"], limit=5)

    for h in hits:
        fit = h.get("fits_here")
        fit_text = {True: "fits", False: "too big"}.get(fit, h.get("fits_here_reason"))
        print(f"{h.get('model_id'):26s} {str(h.get('description'))[:44]:44s} {fit_text}")


asyncio.run(main())
```

Measured output, run verbatim against production on 2026-12-04:

```
chatty-frog                StarDist - Object Detection with Star-convex no GPU memory has been measured for this model yet
fearless-crab              StarDist - Object Detection with Star-convex no GPU memory has been measured for this model yet
conscientious-seashell     Nuclei segmentation model for segmenting ima no GPU memory has been measured for this model yet
happy-elephant             Segmentation of Epithelial Cells             no GPU memory has been measured for this model yet
merry-gorilla              Segmentation of nuclei in cultured cells ove no GPU memory has been measured for this model yet
```

⚠ **The keys are `model_id`, `description`, `gpu_memory`, `fits_here`, `fits_here_reason` — there
is no `id` and no `name`.** A hit is an `ObjectProxy`, so `h.get("id")` returns `None` instead of
raising: guess those names and you get one blank line per hit, which reads as "search is broken"
rather than "wrong key". Measured on the five keys above; `dict(h)` prints what is really there.

⚠ **`fits_here` is `null` for almost every model, and that is not an error.** Measured
2026-12-04 over all **169** hits: 3 carry a `gpu_memory` measurement, 2 answer `fits_here: true`,
and **167 answer `null`** — the overwhelming majority because no GPU memory has been measured for
that model yet. Print `fits_here_reason` alongside it, as above, or your fit column is a column of
`None`. Full semantics in [§ Will it fit your GPU?](#will-it-fit-your-gpu-gpu_memory-and-fits_here-on-a-search-hit).

⚠ **Poll every 10 seconds or slower.** `infer()` and `test()` return a job id, not a result, so you
poll — and the interval is load-bearing, not a style choice. Measured on the live app with 20
concurrent clients for 240 s: at a 3-second interval **36–40% of calls were rejected**; at 10
seconds, **none were**, the same number of jobs completed (395 against 374), and end-to-end p50
barely moved (10.9 s → 12.0 s). Polling harder does not get your result sooner — it starts your
next job sooner and crowds out someone else's. At 50 clients, 26% were rejected even at 10
seconds, so treat 10 s as a floor rather than a target. The full numbers, why a submit costs two
orders of magnitude more than a poll, and the back-off advice are in
[§ Async job API](#async-job-api--infer-and-test-return-job-ids).

## Service ID — discover before calling

The model-runner is deployed on one or more BioEngine workers in the `bioimage-io` workspace.

**`bioimage-io/model-runner` is callable.** On app 2.11.25 the short id exposes all 15 service methods (`infer`, `get_infer_status`, `search_models`, `get_model_rdf`, `get_status`, …) over Hypha RPC, over `bioengine call`, and as the HTTP base `https://hypha.aicell.io/bioimage-io/services/model-runner/…`. There is **no** `offer` key on it. Use it for any method, from Python, from `bioengine call`, or over HTTP.

⚠ **The short id resolves while exactly ONE model-runner is registered in the workspace.** The short form asks for `<workspace>/*:model-runner`, so a *second registration* makes it raise `AssertionError: Multiple services found` (see [references/service_ids.md](../../references/service_ids.md#multiple-services-found-what-the-short-form-actually-asks-for)). What does **not** create one is scaling: measured on app 2.11.25 with **3 Ray Serve replicas serving, there is still exactly 1 Hypha registration**, because the app registers once and Ray load-balances behind it. A second *worker* running model-runner, or a second deployment of the app under another `application_id`, is what adds one. If you ever see `Multiple services found`, resolve the per-replica id with the recipe below.

**No credential is needed for any of this.** Every model-runner call on this page — `search_models`, `get_model_rdf`, `get_model_documentation`, `infer`, `get_infer_status`, `get_status` — works **anonymously** on app 2.11.25. Connect with no `token` key at all; a *stale* token is worse than none, because it fails with `Authentication error: Signature verification failed` and a hint pointing at the service rather than at your shell. (A token is needed to *deploy* an app or write to a workspace, not to call this one.)

**The per-worker per-replica form names ONE worker's registration of the app.** Use it to be explicit about *which deployment* you are calling when a workspace has more than one, and as the fallback when the short form cannot resolve.

⚠ **It does not pin a GPU replica and it does not keep you on a warm child.** Measured on app 2.11.25: that id is the app's single **proxy** registration, byte-identical to what the short form resolves to, and calls through it are load-balanced across all 3 runtime replicas. Both ids reach the same place. Nothing a caller can pass selects a runtime replica, so do not choose this form expecting model-warmth or affinity — for that, order your work so one model's images run together (see § Loop models OUTSIDE, images INSIDE).

```
bioimage-io/bioengine-worker-<site>-<hash>-<replica>:model-runner
```

Check either form for yourself with `bioengine call <id> --list-methods`.

Find the concrete ID via the worker:

```python
from hypha_rpc import connect_to_server
# No "token": these calls are anonymous. And NO "workspace" key either — a token
# minted without `&workspace=` is bound to your own workspace and connecting as
# bioimage-io is refused; reach its services by exact id.
s = await connect_to_server({"server_url": "https://hypha.aicell.io"})

# 1. Pick a worker. model-runner runs on the KTH worker; the deNBI one does NOT
#    have it (measured 2026-11-30: deNBI reported 16 applications, none of them
#    model-runner, while KTH reported annotation-broker, model-runner and
#    omezarr-view). Treat that as a SNAPSHOT and let step 2 be the check: a
#    worker that is not running the app answers with the app absent from
#    get_app_status, which is the only reliable way to know.
#    Do NOT use `list_services` in a script: it hangs against a busy workspace,
#    with no upper bound, and a hung script looks exactly like a dead worker.
#    `worker_service_id()` is the ready-to-paste HTTP helper in
#    references/service_ids.md § "Step 1's helper: resolve the worker over HTTP, never by RPC listing".
#    It also refuses rather than guessing when your match hits both sites.
worker_sid = worker_service_id("bioimage-io", "bioengine-worker-kth")

# 2. Get the concrete app service ID from the worker:
worker = await s.get_service(worker_sid)
status = await worker.get_app_status(None)
# ⚠ worker 0.16.167+: an entry the worker could not READ has no service_ids,
#   so reaching straight into them raises KeyError on an app that may be running
#   fine. A KeyError here is NOT evidence the app is stopped.
info = status["model-runner"]
if info["status"] == "STATUS_UNAVAILABLE":
    raise RuntimeError(f"the worker could not read model-runner: {info['message']}")
mr_sid = info["service_ids"]["websocket_service_id"]
#   → "bioimage-io/bioengine-worker-kth-<hash>-<replica>:model-runner"

# 3. Get the actual model-runner service:
mr = await s.get_service(mr_sid)
```

The **CLI form `bioengine call bioimage-io/model-runner <method>`** works as written — the short id needs no resolution and no `BIOENGINE_WORKER_SERVICE_ID`. Set that variable, or pass a per-replica id, only when you want a specific replica.

If the user has their own worker, the same recipe applies — substitute their workspace and worker client_id.

## CLI reference

The `bioengine call` command is the generic interface for calling any service method. Model-runner specific operations map to service methods called via `bioengine call`:

| Operation | Command |
|---|---|
| Search models | `bioengine call bioimage-io/model-runner search_models --args '{"keywords": [...], "limit": 10}' --json` |
| Model metadata/RDF | `bioengine call bioimage-io/model-runner get_model_rdf --args '{"model_id": "<id>"}' --json` |
| Model documentation | `bioengine call bioimage-io/model-runner get_model_documentation --args '{"model_id": "<id>"}' --json` |
| Validate RDF | `bioengine call bioimage-io/model-runner validate --args '{"rdf_dict": {...}}' --json` (takes the parsed RDF dict, **not** a `model_id`) |
| Test model (submit) | `bioengine call bioimage-io/model-runner test --args '{"model_id": "<id>"}' --json` → returns a `test_run_id` |
| Test status (poll) | `bioengine call bioimage-io/model-runner get_test_status --args '{"test_run_id": "<id>"}' --json` |
| Run inference (submit) | `bioengine call <ws>/<worker_client_id>-<replica_id>:model-runner infer --args '{"model_id": "<id>", "inputs": "<url>"}' --json` → returns a `request_id` |
| Infer status (poll) | `bioengine call <...>:model-runner get_infer_status --args '{"request_id": "<id>"}' --json` |
| List methods | `bioengine call bioimage-io/model-runner --list-methods` |

All commands accept `--json` for machine-parseable output.

> **`infer()` and `test()` are asynchronous.** Each returns a **job id** rather than a result. For `infer` the job id comes back only once the submit has read the model's RDF and staged the input, so a URL or `file_path` input is fetched during the submit (see [§ Async job API](#async-job-api--infer-and-test-return-job-ids)). `test()` takes no input to stage and does not read the RDF on the submit path. Poll `get_infer_status(request_id=...)` / `get_test_status(test_run_id=...)` until the job is terminal (`completed_at` set, or `state` in `{completed, failed, cancelled}`); the `result` field then holds the inference dict / test report, or `{"error": "..."}` on failure. The `bioengine call` CLI does **not** poll for you — do it in a loop, or use the Python helpers in [§ Async job API](#async-job-api--infer-and-test-return-job-ids) below.
>
> ⚠ **But `infer` validates BEFORE it queues, so it can raise instead of returning an id — and then there is no job to poll.** Asynchronous describes what happens *once it returns*. An input refused this way never becomes a `state: failed` job, because no job was ever created, so `try`/`except` around the **submit call** is not optional. Measured on app 2.11.26 against `affable-shark` (grid `min 64, step 16`), both raising from `infer` itself:
>
> ```
> inputs={"input0": <250x250>}  ValueError: Input 'input0' axis 'y' is 250, which is not on the
>                               model's grid (min 64, step 16). Nearest valid size: 240 or 256.
> inputs={"input0": <48x48>}    ValueError: Input 'input0' axis 'y' is 48, which is not on the
>                               model's grid (min 64, step 16). Nearest valid size: 64.
> ```
>
> Note the first one is **larger than the minimum** and still refused: on a parameterised model the size must be `min + n*step`, not merely `>= min`. The message names the nearest valid size(s) — use it instead of guessing. A value that is not a numpy array is refused too (`Input 'input0' did not resolve to a numpy array (got list)`), which is what you get from the natural-looking `arr.tolist()`.
>
> **Handle BOTH, because the grid check does not always run.** It is skipped — and the array queued instead of refused — when you pass `default_blocksize_parameter`, when the model is Cellpose (both tile, so an off-grid whole image is fine there), or when the pre-check's RDF read failed, which is the `checks_skipped` case further down. In that last case the same off-grid array becomes a job that fails *inside the runtime*, and you see it only by polling. So wrap the submit **and** check the polled state; neither alone catches every bad input. Full conditions in [references/api_reference.md](references/api_reference.md#infer).

## Input size — upload to a URL, and keep inline arrays small

**Nothing in model-runner enforces an input size limit.** Measured on 2026-11-27 against the app
source: the only `MAX_*` ceiling anywhere in it governs the conda environment cache
(`CONDA_ENV_CACHE_MAX_GB`), not your data. So an oversized input does **not** come back as a clean
"too large" error — it degrades instead: a slow call, a saturated admission slot, a result you
cannot read, or a replica under memory pressure that every other caller is sharing. The numbers
below are **advisory ceilings, not limits the service will enforce for you** — and the 16 MB /
64 MB figures are a judgement with a safety margin, **not measured**. The size at which `infer`
actually fails has not been established.

| how you pass `inputs` | how the bytes travel | advisory ceiling |
|---|---|---|
| `get_upload_url()` + HTTP PUT, then `inputs="<file_path>"` | **straight to object storage over HTTP, bypassing the Hypha websocket** — the presigned URL is Hypha's own S3 proxy (`https://hypha.aicell.io/s3/...`), so it bypasses the websocket and the app, not Hypha | **the go-to way for anything over ~16 MB** — but it ends in the SAME place as a direct URL: `infer` resolves a `file_path` through the same loader, which fetches it and reads the whole response into memory. So the binding bound is the **entry replica's 4 GiB, shared by every caller**, not the size of the PUT. Not measured; tile or pyramid rather than relying on a single large object |
| a direct `https://` URL | fetched **during your call, by the entry replica**: `infer` resolves a URL synchronously before it queues anything, reads the whole response into memory and decodes it | bounded by the **entry replica's 4 GiB, shared by every caller** — this path avoids the queued-proxy cost but NOT the shared-memory constraint below. Not measured; treat a few hundred MB as the point to tile or pyramid instead |
| `inputs=<np.ndarray>` inline | across the **one** Hypha websocket that app's proxy owns, in 256 KB chunks | keep under **16 MB**; do not exceed **64 MB** |

`get_upload_url` depends on **the runner's** credentials, not yours. It is refused when that
model-runner was deployed without a token — the refusal says so, naming
`HYPHA_TOKEN ... runs in public read-only mode` — and the check is the runner's own login, not the
identity of the caller. **Your own connection may be anonymous and still use this path.**

Ask the instance rather than assuming: `get_status()["s3_upload_available"]`. Measured
anonymously against the public KTH runner, 2026-11-30: `s3_upload_available: True`, so an agent
with no token of its own can upload there.

### Why the inline array is the constrained path, and why a transfer test will mislead you

- Every byte crosses that single websocket in **256 KB chunks** (`hypha_rpc` 0.21.40
  `CHUNK_SIZE = 262144`; anything larger is split and sent sequentially).
- Measured on 2026-11-27 on that transport: **52 MB/s, and a single 128 MB payload moved in 2.4 s
  with no disconnect.** So transport is **not** the binding constraint up to at least 128 MB.
  That is precisely why the ceiling above is *lower than what a transfer survives*: a successful
  send tells you nothing about what the array then costs everyone else.
- The binding constraints are downstream. The proxy holds your decoded payload in actor memory
  for as long as the request is queued; a submit holds an admission slot for **0.74–2.8 s** and a
  large array lengthens that; and model-runner runs on a **single replica** whose memory and GPU
  every concurrent caller shares.
- The **result** has its own, separate failure, and it is not about size: when a result is tiled
  server-side the assembled array fails to marshal back and `get_infer_status` never returns — a
  320x320 Cellpose-SAM result, far under a few MB, never returns. Ask for
  `return_download_url=True` whenever the input may be tiled, **regardless of size**, and note
  this applies however the input was sent. See the `return_download_url` warning in
  [§ Async job API](#async-job-api--infer-and-test-return-job-ids).
- A second, separate reason to ask for the URL, observed on the public KTH app (2026-11-30): when a
  completed job's outputs are raw arrays, **its status is unreadable by both transports** — the
  HTTP route answers `500 TypeError: Object of type bytes is not JSON serializable`, and the RPC
  route times out on the size. The job itself succeeded; only reading it fails, so the GPU work is
  spent and then discarded. With `return_download_url=True` each output comes back as a presigned
  URL string and the status answers normally.

**So: send a URL by default.** Reach for an inline `np.ndarray` only for small arrays — a single
tile, a thumbnail, a quick shape check — and never as the way you move a dataset.

## Async job API — `infer()` and `test()` return job ids

Both `infer()` and `test()` are **submit-and-poll**. Calling them enqueues a background job on the worker and returns a short id string; you then poll a status method until the job is terminal and read its `result`. That keeps the GPU free while requests queue.

**What goes into the background job is the model download and the GPU work** (`model_download` and `running` in the `state` list below; `env_setup` is reached by custom-environment *test* runs only, never by `infer`). **Your input is not one of them.** A URL or an uploaded `file_path` is fetched, decoded and written to disk *inside* your `infer` call, before it queues anything, which is why the input table above bounds that path by the entry replica's memory rather than by the queue. You get one thing for it: a broken or expired URL raises on the submit instead of surfacing much later as a failed job.

**So a submit is not free, and it is not milliseconds.** Before `infer` returns a `request_id` it reads the model's RDF over the network (bounded at 5.0 s, and from 2.11.26 retried once with a 1.5 s bound, so about 6.5 s at worst) and writes every input to disk, which it does for an inline array too. That is consistent with the **0.74 to 2.8 s** a submit is measured holding its admission slot below, two orders of magnitude longer than a poll, though that figure is the whole slot hold and has never been broken down into the RDF read, the staging, the routing and the queueing. A URL or `file_path` input adds its fetch and decode on top, with **no overall bound** short of the 600 s cap in the next paragraph: the fetch retries up to 4 times with a 180 s timeout per operation, so a stalled connection is cut and retried, while a slow trickle is not bounded by those timeouts.

**And it is not a style choice: a blocking call could not do this job.** model-runner is a BioEngine
app, so every call to it goes through its own `ProxyDeployment`, which from BioEngine 0.16.116 wraps
each method call in `asyncio.wait_for(..., timeout=600)`, cancels the work at the cap and raises
`Method '<m>' on application 'model-runner' did not complete within 600.0 seconds.` Nothing in the
manifest or in `deploy_app` changes that number, and raising the client's `method_timeout` does not
move it. So **ten minutes is the hard ceiling on any single call into this app**, while a queued GPU
job can easily take longer. Submit-and-poll keeps the *GPU* work clear of that ceiling, which is the
part that can run for hours.

⚠️ **It does not keep your input fetch clear of it.** The cap wraps the whole call, and the
`wait_for` there bounds the work rather than only the wait, so the fetch and decode that `infer`
performs before it queues anything are inside the ten minutes along with everything else. A URL slow
or large enough to spend ten minutes being fetched fails the submit with that same
`did not complete within 600.0 seconds` message, and no `request_id` comes back.

`get_upload_url` moves *your* upload out of the app's cap, because the PUT goes straight to object
storage rather than through a call into the app. Whether anything else times that PUT is not
established here. It does **not** move the fetch out: as the input table says, the
`file_path` goes through the same loader, so `infer` still downloads it inside the call. What changes
is where the bytes come from, the cluster's own object storage rather than your network. Nothing on
either path makes the fetch free of the ten minutes, so for anything genuinely large the answer is to
tile or pyramid rather than to pick a different input form. Do not wrap `infer` in a longer wait
either way, since the cap is the worker's and not the client's.

The shared status shape (same for infer and test):

```python
{
  "state":        str,          # queued | model_download | env_setup | running | completed | failed | cancelled
  "submitted_at": float,        # unix ts when queued
  "completed_at": float | None, # ts finished; None until terminal
  "result":       dict | None,  # inference dict / test report on success,
                                # {"error": "..."} on failure, None until done
  "stages": {                   # per-stage timeline AND the queue position
    "model_download": {"start": float | None, "end": float | None},
    "env_setup":      {"start": float | None, "end": float | None,
                       "queue_position": int | None},   # custom-env test runs only
    "run":            {"start": float | None, "end": float | None,
                       "queue_position": int | None},   # shared test+infer GPU queue
  },

  # OPTIONAL, infer only, from model-runner 2.11.26. ABSENT unless the pre-check
  # RDF read failed both attempts — test for presence, never for value.
  "checks_skipped": {
    "checks":   ["input_fit", "output_extent"],
    "reason":   "rdf_unreadable",
    "error":    str,     # the exception CLASS, never its message
    "attempts": int,
    "seconds":  float,
  },
}
```

**The stage timestamps and the queue position are inside `stages`.** There is no top-level
`queue_position`, `model_download`, `env_setup` or `running`: a loop that reads those gets `None`
or a `KeyError`. Terminal is `completed_at is not None`, or equivalently `state` in
`{completed, failed, cancelled}`.

**`checks_skipped` says your job was queued WITHOUT its pre-checks.** `infer` checks that the input
fits the model and that the model can return a result for an input that size, and both read one
RDF. That read fails open, so when it fails the job is queued anyway; from **2.11.26** the read is
retried once (5.0 s, then 1.5 s) and, if both attempts fail, this field says so instead of the
server staying silent. It is not an error — the job runs normally — but the result is unvalidated
on shape, so apply the model's declared sizes yourself. It is at the **top level**, never inside
`result`, and it is written into `job.json` too, so a replica replaced between queueing and your
first poll still reports it. Its **absence means the RDF was read**, not that both checks ran: each
pre-check also declines by design on shapes it cannot judge. Full field reference in
[references/api_reference.md § get_infer_status](references/api_reference.md#get_infer_status).

**Job records: an infer request survives a replica replacement, a test run does not.** Both
registries live in memory on the single Entry replica and both expire after completion (infer 1 h,
test 24 h), but they are not equally durable, so do not reason about them together:

- **infer** mirrors every record to `<request_id>/job.json` on the app's shared `HOME` and rebuilds
  the registry when a replica starts, so autoscaling the Entry tier to zero and back does not lose
  a request that had already finished. One that was still running when the replica died is not
  resumed: it comes back `completed` if the runtime had already written its outputs, and `failed`
  otherwise, with an error saying so. All of this assumes the app's `HOME` is on storage every node
  the deployment can land on can read, which is the same assumption the entry-to-runtime handoff
  already makes.
- **test** is in memory only. Runs from a killed replica simply disappear, and `get_test_status`
  raises `KeyError` for their ids.

Either way, poll a job through to completion rather than stashing its id for later: once the TTL
sweeps the record, both getters raise `KeyError`.

Two blocking helpers used throughout this skill. `mr` is the resolved model-runner handle (see [Service ID](#service-id--discover-before-calling)):

⚠️ **Poll every 10 seconds or slower, and do not shorten it.** Measured on the live KTH app, 20
concurrent clients for 240 s: at a 3-second interval **36-40% of calls were rejected** with
`has reached its maximum of N concurrent requests`; at 10 seconds, **none were**, and the same number
of jobs completed (395 against 374). End-to-end p50 barely moved, 10.9 s → 12.0 s.

The reason is not that polling is expensive — it is cheap. A `get_infer_status` call occupies an
admission slot for only **~19 ms**, so even 90 clients polling once a second use under a fifth of the
limit. What a tight poll actually does is **pace you**: noticing completion sooner makes you submit
sooner, and a *submit* holds its slot for **0.74-2.8 s** — two orders of magnitude longer. At the
3-second interval those 20 clients issued 618 requests instead of 374 and the concurrent submissions
saturated admission; the extra 244 requests produced no extra results, only errors. Polling harder
does not get your result sooner. It starts your next job sooner, and crowds out somebody else's for
no additional completed work.

So treat 10 s as a floor, not a target, and if you want a faster first answer back off
(2 s, then 5 s, then 10 s) rather than holding a tight constant. Note also that this is not a
capacity knob: at 50 clients, 26% were rejected even at a 10-second interval while completed
throughput stayed flat (368 against 374 at 20 clients), so beyond a certain load the service is
limited downstream of admission and politeness is the only thing that still helps.

⚠️ **CHECK THE SHAPE YOU GET BACK. Do not assume an oversized input was tiled.** Whether a replica
tiles an input larger than the model's declared size, or quietly runs one block and returns that,
**differs between live replicas**. Measured on 2026-11-26, same model (`territorial-cricket`,
declared `y=256, x=256`), same call, same day, one input of 768x1024:

| replica | returned |
|---|---|
| `…-5867665999-vsrtp-…:model-runner` | `(1, 1, 768, 1024)`, tiled internally |
| `…-9c4c8d75c-x24hj-…:model-runner` (after a pod roll) | `(1, 1, 256, 256)`, one block, **no warning** |

The second case is the dangerous one, because nothing about it looks wrong: the array is
well-formed, the job reports success, and a caller measuring an object count or an area fraction
then measures a 256x256 CROP of its own image and reports it as the whole. In the run that found
this, it surfaced only because an overlay step indexed a 768-row image with a 256-row mask and
raised `IndexError`.

So, whatever the model declares:

```python
# run_infer returns the output DICT, so index the output key before touching .shape.
rdf = await mr.get_model_rdf(model_id=model_id)
out_key = rdf["outputs"][0].get("id") or rdf["outputs"][0].get("name")

result = await run_infer(mr, model_id, url)     # or your own submit+poll
prob = np.asarray(result[out_key])
if prob.shape[-2:] != image.shape[-2:]:
    raise RuntimeError(f"model returned {prob.shape[-2:]} for an input of {image.shape[-2:]}")
```

and when the RDF declares a FIXED input size, tile client-side rather than relying on the server
to do it. Cellpose models (Cellpose-SAM included) are the exception: the runner tiles them, so send
the whole image. A failed assertion costs one run; a silently cropped measurement is wrong and looks fine.

✅ **From app version 2.11.25 the runner converts an oversized result to a presigned URL by itself,
so the hang below is fixed** — but **still bound every status call**, because a per-call timeout is
what turns any future stall into an error instead of a wait for ever.

A result is sent inline while the **encoded status payload** fits the transport's single-message
budget of **262,656 bytes**, and is converted to a URL when it does not. That payload is the
outputs' bytes plus each array's header plus the status envelope — so the outputs' raw size is not
the test. Raw size above 262,656 bytes always converts; raw size just below it may convert too,
once headers and envelope are counted. **Never predict the type from the size — branch on it.**
Measured on the live KTH app at 2.11.25 with `affable-shark`, **no `return_download_url` passed**:

| input | output raw size | `result` value | wall clock |
|---|---|---|---|
| 176x176 | 247,808 B (under budget) | the array, inline | completed 10.1 s |
| 288x288 | 663,552 B (over budget) | a presigned URL, fetched back to the full array | completed 10.4 s |

So **over Hypha RPC** the default path no longer hangs on a large or server-tiled result. The cost is
that `result`'s value type is **no longer predictable from the flag alone** — branch on
`isinstance(value, str)`, or pass `return_download_url=True` to get one shape unconditionally. The
helper below does the latter and fetches the array for you, which is still the simplest thing to
write.

⛔ **Over the HTTP route, keep passing `return_download_url=True`.** An inline (under-budget) result
is raw bytes, which have no JSON encoding at any length, so `get_infer_status` over HTTP still
answers `500 {"detail":"TypeError: Object of type bytes is not JSON serializable"}` — while the same
job read over RPC returns normally. Measured anonymously at 2.11.25, polling the same job on both
routes: `ambitious-ant`'s 262,144-byte output, which stays inline, gave HTTP
`500` and RPC `completed`, while the 663,552-byte case above, which converts to a URL, gave HTTP
`200 completed`. The **bigger** result is the one HTTP can read, so do not diagnose this as "my
array was too big".

> **Before 2.11.25**, with Cellpose-SAM on the same upload path: 256x256 (native) completed ~3 s
> inline, while 320x320, 512x512 and 640x480 **never returned** inline and completed in 4.3-5.0 s
> with `return_download_url=True`; 192x192 failed server-side either way (smaller than one tile, a
> separate defect). In a 100-client run with mixed sizes only 27 of 100 completed on the inline path.
> Those figures are why the flag was mandatory before 2.11.25. If you are talking to an older deployment,
> pass it.

```python
import asyncio, io, random, time, urllib.request
import numpy as np

async def cancel_on_timeout(mr, request_id, kind, timeout):
    """Raise TimeoutError for an abandoned job, having tried to cancel it first.

    An abandoned request is not free: it stays in the shared GPU queue and WILL
    run, taking a slot from everyone else to produce a result nobody reads. So
    give it back. `cancel_request` is best-effort by design, routes on the id
    prefix (`tj-` test, `ij-` infer), and is a no-op on an already finished
    request (`cancelled: False`). A GPU call already dispatched to the runtime is
    NOT force-killed: it runs to completion on the replica and its result is
    discarded, so cancelling frees the queue, not the GPU already in use.
    """
    try:
        got = await asyncio.wait_for(mr.cancel_request(request_id=request_id), timeout=30)
        note = "cancelled" if got.get("cancelled") else f"not cancellable (state {got.get('state')})"
    except Exception as e:                       # noqa: BLE001 - the timeout is the real error
        note = f"cancel_request failed: {e!r}"
    raise TimeoutError(f"{kind} {request_id} timed out after {timeout}s; {note}")

async def run_infer(mr, model_id, inputs, *, poll=10.0, timeout=300,
                    status_timeout=180, submit_timeout=120,
                    return_download_url=True, **kwargs):
    """Submit an inference job and block until the result dict is ready.

    ``return_download_url=True`` is the default deliberately — see the warning below.
    Extra kwargs (weights_format, device, ...) pass through."""
    # BOUND THE SUBMIT TOO, not only the polls. Under two concurrent clients
    # `infer` and `get_upload_url` have both been seen raising
    # "TimeoutError: Method call timed out" on a loaded runner.
    #
    # Be precise about what this bound adds, because hypha-rpc already has one:
    # its own per-call timer defaults to 30 s, so an unanswered call normally
    # raises on its own. What the timer does NOT cover is a callee that stays
    # alive and keeps heartbeating without ever returning, because a remote
    # heartbeat resets it. That is the case this wait_for catches, and it is
    # why the bound is an outer limit rather than a latency budget. A quiet
    # runner accepts an `infer` in well under a second.
    request_id = await asyncio.wait_for(
        mr.infer(model_id=model_id, inputs=inputs,
                 return_download_url=return_download_url, **kwargs),
        timeout=submit_timeout)
    deadline = time.monotonic() + timeout
    while True:
        # wait_for is NOT optional: for some inputs the status call does not return at all,
        # and without a per-call bound the client waits for ever rather than erroring.
        #
        # But do NOT make that bound tight. The FIRST poll after the job finishes is the one
        # that materialises the result: the app reads the output arrays off its shared storage
        # and mints a presigned URL per output before answering. That poll therefore takes
        # time proportional to the output, and a short cap aborts exactly the call that was
        # about to hand you the answer. 180 s is a bound against a hang, not a latency budget.
        st = await asyncio.wait_for(mr.get_infer_status(request_id=request_id),
                                    timeout=status_timeout)
        if st["completed_at"] is not None:        # or st["state"] in {completed, failed, cancelled}
            result = st["result"]
            if isinstance(result, dict) and "error" in result:
                raise RuntimeError(f"inference failed: {result['error']}")
            if return_download_url:
                # Each value is a presigned .npy URL rather than an inline array.
                #
                # Offloading matters in app code: urlopen is blocking, and awaiting it
                # directly inside a Ray Serve replica stalls that replica's event loop for
                # the whole download, so every other caller it is serving waits too.
                # run_in_executor rather than asyncio.to_thread, which needs Python 3.9 and
                # raises AttributeError on 3.8.
                def fetch(url):
                    # http.client, which urllib.request uses, sends
                    # `Accept-Encoding: identity`, so the body arrives uncompressed and
                    # np.load can read it straight (the header is in http.client's
                    # putrequest, not in urllib, if you go looking). A client that OFFERS gzip
                    # must also decompress: requests and aiohttp do, a plain curl does not
                    # (see the curl section below).
                    with urllib.request.urlopen(url) as r:
                        return np.load(io.BytesIO(r.read()), allow_pickle=False)
                loop = asyncio.get_event_loop()
                return {k: (await loop.run_in_executor(None, fetch, v)) if isinstance(v, str) else v
                        for k, v in result.items()}
            return result
        if time.monotonic() > deadline:
            await cancel_on_timeout(mr, request_id, "infer", timeout)
        # jittered so that N clients starting together do not all poll on the same tick
        await asyncio.sleep(poll * random.uniform(0.8, 1.2))

async def run_test(mr, model_id, *, poll=10.0, timeout=600, **kwargs):
    """Submit a test job and block until the report is ready.
    Extra kwargs: stage, cache, custom_environment.

    `stage=True` is ONLY for a model the user owns: it tests the author's
    unpublished draft and files the report in the `staged/` slot against
    their model. Leave it at the default for anyone else's model, so the
    report describes the published version. See references/history.md
    § Never read a staged model that is not the user's own."""
    test_run_id = await mr.test(model_id=model_id, **kwargs)
    deadline = time.monotonic() + timeout
    while True:
        st = await mr.get_test_status(test_run_id=test_run_id)
        if st["completed_at"] is not None:
            report = st["result"]
            if isinstance(report, dict) and "error" in report:
                raise RuntimeError(f"test failed: {report['error']}")
            return report
        if time.monotonic() > deadline:
            await cancel_on_timeout(mr, test_run_id, "test", timeout)
        await asyncio.sleep(poll * random.uniform(0.8, 1.2))
```

Everywhere below, `await run_infer(mr, model_id, inputs)` returns the output dict directly — it is the submit-and-poll wrapper, not a raw `mr.infer` (which returns only the id).

**`cancel_request(request_id=...)` exists, and giving up without calling it is antisocial.** The
queue is shared, so a job you have stopped waiting for still runs: it takes a GPU slot from the next
caller to compute a result nobody reads. Both wrappers above now call it on their own timeout, and
you should call it anywhere else you abandon a request (a user navigating away, a batch loop moving
on). What it does, and does not do:

- It routes on the id prefix, `tj-` for a `test` and `ij-` for an `infer`, so one method covers both.
- It returns `{"request_id", "state", "cancelled"}`. `cancelled: False` means there was nothing to
  cancel, which is the answer for an already finished request rather than an error.
- The request becomes terminal `cancelled`, with `result = {"error": "cancelled"}`, so a poll loop
  that keys on `completed_at` or on a terminal `state` ends cleanly.
- **It is best-effort, and it does not stop a GPU call that has already been dispatched.** That call
  runs to completion on the replica and its result is thrown away. So cancelling frees the queue
  behind the job, not the device the job is already on.
- An unknown id raises `KeyError`, which includes an id whose TTL has passed (1 hour after an infer
  completes, 24 hours for a test).

**If the queue is the problem, you do not have to use this service at all.** The page's advice up to
here is about being a good tenant of one shared replica, and none of it shortens the queue. Two ways
out, and the right one depends on how many jobs you have:

- **A few images, one model: run it locally.** The same models are a `pip install bioimageio.core`
  away, and `bioimageio.core` is what the website's own Test button delegates to, so it is not a
  lesser path. `bioimageio predict --help` is the CLI;
  `bioimageio.core.create_prediction_pipeline` is the library. What you give up is real and worth
  stating: you build the model's environment yourself (the weights framework, its version, CUDA if
  you want the GPU), you get no GPU unless the machine you are on has one, and you produce no entry
  in the zoo's test-reports collection. What you gain is a queue of one. Mind the
  spec/core version chain while you are at it: a `bioimageio.core` too old for a model's
  `format_version` rejects an otherwise valid RDF.

  > ⚠️ **Pin `pydantic<2.14`, or the bare `pip install bioimageio.core` above gives you a broken
  > install.** Measured 2026-11-30: a fresh resolve for Python 3.11 picks `bioimageio.core` 0.11.0,
  > which pins `bioimageio.spec` 0.5.12.0, which declares `pydantic<3,>=2.10.3` and therefore admits
  > `pydantic` 2.14.4. On that combination **every** model load fails:
  >
  > ```
  > >>> load_model_description("affable-shark")
  > ValueError: Invalid model description:
  > : Value error, Error calling function `package_file_descr_serializer`:
  >   TypeError: 'index_key' is expected to be an integer or a string, got 'SerializationInfo(...)'
  > ```
  >
  > It is the serialiser, not your model or your call, so it reproduces on any id. Measured against
  > `load_model_description("affable-shark")` with `bioimageio.spec==0.5.12.0`:
  >
  > | `pydantic` | result |
  > |---|---|
  > | 2.11.10, 2.12.5, 2.13.5 | loads |
  > | 2.14.0, 2.14.2, 2.14.4 | raises as above |
  > | below 2.10.3 | not installable: spec requires `>=2.10.3` |
  >
  > So `pip install "bioimageio.core" "pydantic<2.14"`. Two pieces of advice in circulation are
  > wrong and were checked here: the break starts at **2.14**, not 2.12, and `pydantic<2.10` is not
  > a fix because spec will not install with it at all.

  > ⚠️ **`ImportError: Failed to import ...py` names the file and almost never means the file is
  > broken.** Loading a model whose architecture is a custom module runs that module, and
  > `bioimageio.core` wraps ANY exception it raises into one message:
  >
  > ```python
  > except Exception as e:
  >     raise ImportError(f"Failed to import {source}") from e   # digest_spec.py
  > ```
  >
  > So a missing dependency the architecture imports, `torchvision` being the usual one, surfaces as
  > `ImportError: Failed to import attention_unet.py`, which reads like a corrupt or truncated
  > download and sends you to re-fetch a file that is fine. **The real cause is chained, not lost:**
  > read the `The above exception was the direct cause ...` block in the traceback, or
  > `err.__cause__` if you caught it, and you will usually find
  > `ModuleNotFoundError: No module named 'torchvision'`. Install what the architecture imports and
  > the same model loads. This is why the environment is yours to build on this path: the model's
  > weights entry names its framework, but its architecture module may import anything.
- **Many jobs, repeatedly: run your own model-runner.** Deploy the same app to a worker you control
  and you get the same API with a queue nobody else is in. See
  [build-app.md § 6. Upload, deploy, call](../../references/build-app.md#6-upload-deploy-call); the artifact id is
  `bioimage-io/model-runner`.

Nothing in a client can make the public queue shorter. Those two can.

### `get_status()["queue"]` — how busy the service is, without polling every job

`stages` tells you what ONE job is waiting on. `get_status()` carries a `queue` key that
answers the same question for the whole service, as seven integers:

```python
status = await mr.get_status()
status["queue"]
# {'queued': 0, 'downloading_model': 0, 'building_env': 0, 'waiting_to_route': 0,
#  'waiting_for_gpu': 0, 'running_on_gpu': 0, 'unfinished': 0}
```

Each counter is a number of UNFINISHED jobs, service-wide and not per job, and the counts
cover **both `infer` and `test` jobs** — there is no split by kind. What moves a job into
each one:

- `queued` — accepted, nothing started yet.
- `downloading_model` — fetching model files.
- `building_env` — building a custom environment. **Only `test(custom_environment=...)`
  runs reach this.** An `infer` request that is building its alternate venv does NOT appear
  here; it counts under `waiting_for_gpu`.
- `waiting_to_route` — dispatched to the inference tier, no replica has taken it yet. This
  is the state that used to be invisible, and the one a backlog shows up in.
- `waiting_for_gpu` — for `infer`, a replica has it but has not started computing, which
  also covers building the alternate venv per the note above. For `test`, it is any running
  job whose start the service has not yet recorded. That is recorded only when someone
  polls `get_test_status`, so an unpolled running test shows here rather than under
  `running_on_gpu`.
- `running_on_gpu` — computing now.
- `unfinished` — the total, i.e. the sum of the other six.

`unfinished` is the cheap way to tell "the service is saturated" from "my request is
stuck", which otherwise needs a poll per job id. The key is additive: nothing was removed
or renamed, so existing `get_status()` callers are unaffected.

**A request the service cannot place is REFUSED rather than retried for ever — and the
refusal arrives as a FAILED JOB, not as an exception from `infer`.** `infer` still returns
a request id from the submit, on the same timing as any other submit; the refusal is recorded on the
job:

```python
st = await mr.get_infer_status(request_id=rid)
if st["state"] == "failed" and str(st["result"].get("error", "")).startswith(
    "Runtime busy, retry later:"
):
    ...   # saturation, not a bad model or input: retry later
```

The full message:

```
Runtime busy, retry later: request '<id>' waited <N>s for a free inference replica and
never reached one, so no inference was attempted. The model and the input were not at
fault. Retry when the service is less busy; get_status() reports the current queue depth.
```

So do NOT wrap `infer` in a try/except hoping to catch this — nothing is raised there, and
a caller that waits for an exception waits for ever. Test the prefix on a `failed` job as
above. (Users of the blocking `run_infer` helper see it in whatever that helper raises.)

Treat it as an expected outcome under load rather than a fault: **retry later, and do not
re-submit immediately**, because an immediate retry is what saturation looks like from the
service's side. "No inference was attempted" is literal, so there is no partial result to
clean up.

What is measured here and what is not, since this page labels the difference: the `queue`
shape above was read from the live public instance, and the quoted refusal is the exact
string the shipped runner raises. NOT measured — the refusal path was never exercised
against the public instance, because it needs more concurrent inference requests than the
shared GPU replica admits, which is a load test on other people's capacity.

## Default operating mode

- Use the CLI for all operations — it handles upload, RPC connection, and download automatically.
- Input formats: `.npy` (lossless, preferred), `.tif`/`.tiff`, `.png`.
- Output format: `.npy` by default; `.tif` if output path ends in `.tif`.
- Default to models that pass BioImage.IO checks (omit `--ignore-checks` unless necessary).
- **Output keys vary by model** — read `outputs[0].id` from the RDF (`get_model_rdf`), not assume `"output0"`.
- **Search keywords**: AND-matched against model tags. If a keyword like `"denoising"` returns few results, try synonyms: `"restoration"`, `"noise"`. Use `assets/search_keywords.yaml` for known working presets.
- **Every dict this service returns over RPC is an `ObjectProxy`**, not a plain dict, nested ones included: a `search_models` hit, `get_model_rdf` and its `inputs[0]`, `get_infer_status` and its `stages`. For an ABSENT key the three ways of asking disagree, which is the part that bites: `x.key` raises `AttributeError`, `x["key"]` raises `KeyError`, and `x.get("key")` returns `None` — so `.get()` is the one that turns a missing field into a silent `None`, and a screening loop built on it prints a tidy column of `None` rather than failing. `dict(x)` shows what is really there; `json.dumps(x, default=str)` serialises it. Measured, with the three outcomes, in [references/api_reference.md § get_model_rdf](references/api_reference.md#get_model_rdf).

### Will it fit your GPU? `gpu_memory` and `fits_here` on a search hit

Every `search_models` hit carries three GPU-memory fields: `gpu_memory` (the measurement from the model's last BioEngine test, or `null`), `fits_here` (`true` / `false` / `null`) and `fits_here_reason` (a sentence). `fits_here` is answered **by the worker you are talking to**, against its largest SINGLE GPU — a model runs on one device, never on the cluster total — so the same model can answer `true` on one deployment and `false` on another.

**Write the `null` path first; it is the normal case, not the edge case.** Measured 2026-12-04 on the public service (app 2.11.26): of **169 hits, 167 had `gpu_memory: null`**. Two carried a measurement — `faithful-chicken` at 756.6 MB and `greedy-whale` at 716.6 MB, both on an `NVIDIA A40-16C`.

A measured hit, verbatim, from that run — this is the whole `gpu_memory` shape, and every key below is present whenever `gpu_memory` is not `null`:

```python
hit["model_id"]         # 'faithful-chicken'
hit["gpu_memory"]       # {'mode': 'cuda', 'peak_mb': 756.6,
                        #  'device_name': 'NVIDIA A40-16C',
                        #  'device_total_mb': 16180.2,
                        #  'measured_at': '2026-12-02T13:58:23Z',
                        #  'framework': 'pytorch_state_dict',
                        #  'method': 'device-delta', 'sample_interval_ms': 250,
                        #  'exclusive': None, 'upper_bound': True}
hit["fits_here"]        # True
hit["fits_here_reason"] # 'needs about 757 MB and the largest single GPU here
                        #  has about 15866 MB free'
```

An unmeasured hit carries the same three keys with `gpu_memory` and `fits_here` both `None`, and `fits_here_reason` saying why — e.g. `affable-shark` → `'no GPU memory has been measured for this model yet'`. It is still returned.

`device_total_mb` is the measuring device's size, **not** the one you are deploying to; `fits_here` is what compares against the worker in front of you.

```python
hit = hits[0]
gm = hit["gpu_memory"]                  # subscript, not .get() — see the ObjectProxy note above
if hit["fits_here"] is False:
    skip(hit["model_id"], hit["fits_here_reason"])   # the only confident "no"
elif hit["fits_here"] is None:
    note(hit["fits_here_reason"])        # UNDECIDED — never treat as "no"
    if gm is not None and isinstance(gm["peak_mb"], (int, float)):
        # undecided, but measured: decide it yourself against a GPU you know
        consider(hit["model_id"], needs_mb=gm["peak_mb"])
```

⚠ **`fits_here: null` does not mean "not measured yet".** There are five ways to reach it and only the first is "no measurement". In the other **four** the model has been tested: its last test ran on CPU, so it records no GPU figure; the report is incomplete; some GPU here reports an unknown size or occupancy; or it is **this worker** whose free GPU memory could not be read. Only `fits_here_reason` distinguishes them. Of those four, the **last two** carry a real `peak_mb` you can compare against a GPU you know about yourself — the incomplete case does not, because that is the reason returned precisely when `peak_mb` is not a number.

Be careful which way you read that, because the two halves point opposite ways. By **kind**, four of the five are not fixed by re-testing. By **frequency**, the `null`s you will actually meet today are overwhelmingly the first kind — on 2026-12-04 all **167** of them were "no GPU memory has been measured for this model yet", and for those re-testing is exactly the right advice. So do not tell a user to wait for a test without reading the reason, and do not assume the reason is one of the rare four. The five strings are tabulated in [references/api_reference.md § search_models](references/api_reference.md#search_models).

⚠ **`peak_mb` errs in opposite directions on two different axes.** It is an **upper bound in space** — the reader is device-wide, so anything else on the card during the run is inside the number, and `exclusive` is always `null` because the replica holds a CUDA context and cannot establish an idle card from inside. That is the safe direction for a fit check: it can hide a model that would have fitted, never recommend one that will not. It is a **lower bound in time** — a spike shorter than `sample_interval_ms` is never sampled. And it measures the model running its **own declared test input**, so it answers "can this load and run its test case here", not "can it run MY image". Size your own run with headroom.

Nothing is hidden on these grounds: a model that does not fit is flagged and still returned, because a removed row carries no reason.

## Single model inference workflow

```text
- [ ] Step 1: Search for models — call search_models(keywords=[...])
- [ ] Step 2: Inspect the best candidate — call get_model_rdf(model_id)
- [ ] Step 3: Read model documentation — get_model_documentation(model_id) — verify domain compatibility
- [ ] Step 4: Run inference — submit infer(model_id, inputs), then poll get_infer_status
- [ ] Step 5: Validate output — load result array with numpy, check shape and values
```

There is no `bioengine runner` command group — everything is `bioengine call <svc> <method>`. Inference is asynchronous: `infer` returns a `request_id`, then you poll `get_infer_status`.

```bash
# Full example (CLI form — assumes BIOENGINE_WORKER_SERVICE_ID is set
# to a concrete worker like bioimage-io/bioengine-worker-kth-<hash>:bioengine-worker):
bioengine call <model-runner-concrete-svc-id> search_models \
    --args '{"keywords": ["nuclei", "segmentation"], "limit": 5}' --json
bioengine call <model-runner-concrete-svc-id> get_model_rdf \
    --args '{"model_id": "affable-shark"}' --json

# Inference: submit → get a request_id → poll until completed_at is set.
REQ=$(bioengine call <model-runner-concrete-svc-id> infer \
    --args '{"model_id": "affable-shark", "inputs": "<url>"}' --json)
bioengine call <model-runner-concrete-svc-id> get_infer_status \
    --args "{\"request_id\": $REQ}" --json     # repeat until "result" is populated
```

In Python, the `run_infer` helper above wraps this submit-and-poll loop.

### Direct Python — the actual API

Submit-and-poll `infer()` is the API — use the `run_infer` helper from [§ Async job API](#async-job-api--infer-and-test-return-job-ids). Write the small amount of tensor-prep glue yourself: import `numpy` / `httpx` / `tifffile` etc. and do it in your own script.

> There used to be a `scripts/utils.py` beside this page offering ready-made inference and tensor-prep helpers. It was removed on 2026-11-30 because four of its nine functions were measurably wrong, including both of its inference entry points. `infer_http` read the submit-and-poll `request_id` string as a dict of output URLs, so it raised on its first call *after* enqueueing a GPU job it then had no id to cancel. `infer_with_retry` was the second: it wrapped `infer_http`, so it inherited that, and its retry loop was dead for exactly this failure — it retried only on four OOM keywords, and the raise is an `AttributeError` about a `str` having no `values`, which matches none of them. So either entry point abandons one queued job and then reports a Python error that reads like a bug in your own code rather than a GPU job you now own. If you have a copy, delete it, and check `get_load` for what a past run left behind.

```python
from hypha_rpc import connect_to_server
import asyncio, time, httpx, numpy as np, io

# 1. Resolve the concrete model-runner service ID (see "Service ID — discover before calling" above)
# No "token" — model-runner calls are anonymous. NO "workspace" key either, for
# the same reason as above.
s = await connect_to_server({"server_url": "https://hypha.aicell.io"})
# worker_service_id() resolves over HTTP instead of enumerating by RPC, because
# `list_services` hangs against a busy workspace — see references/service_ids.md.
worker = await s.get_service(worker_service_id("bioimage-io", "bioengine-worker-kth"))
# ⚠ worker 0.16.167+: an entry the worker could not READ has no service_ids,
#   so reaching straight into them raises KeyError on an app that may be running
#   fine. A KeyError here is NOT evidence the app is stopped.
info = (await worker.get_app_status(None))["model-runner"]
if info["status"] == "STATUS_UNAVAILABLE":
    raise RuntimeError(f"the worker could not read model-runner: {info['message']}")
mr_sid = info["service_ids"]["websocket_service_id"]
mr = await s.get_service(mr_sid)

# 2. (Optional) inspect the RDF — returns an ObjectProxy, json.dumps with default=str if you want to print it.
rdf = await mr.get_model_rdf(model_id="affable-shark")
input_axes = rdf["inputs"][0].get("axes", "bcyx")   # e.g. "bcyx" (RDF 0.4.x) or [{name:"b"},...] (0.5.x)
output_key = rdf["outputs"][0].get("id") or rdf["outputs"][0].get("name")

# 3. Run inference via run_infer (submit + poll get_infer_status; see § Async job API).
#    `inputs` accepts an HTTPS URL OR a serialised tensor. For models with bundled
#    test inputs, the URL pattern is:
#      https://hypha.aicell.io/<workspace>/artifacts/<model-alias>/files/<relative-source>
#    where <relative-source> is what `rdf.inputs[0].test_tensor.source` returns.
test_url = f"https://hypha.aicell.io/bioimage-io/artifacts/affable-shark/files/test_input_0.npy"
result = await run_infer(mr, "affable-shark", test_url)   # returns the output dict
output_array = np.asarray(result[output_key])              # output_key is e.g. "output0"

#    A bare `await mr.infer(...)` instead returns only the request_id string —
#    you would then have to poll get_infer_status yourself.

# 4. (Optional) percentile-normalise / reshape your own input array before sending.
#    A tiny inline helper is usually enough — there is no library to import.
def normalize_percentile(img, pmin=1.0, pmax=99.8):
    lo, hi = np.percentile(img, [pmin, pmax])
    return ((img.clip(lo, hi) - lo) / max(hi - lo, 1e-8)).astype(np.float32)
```

**Output keys vary by model** — read `outputs[0].id` (RDF 0.5.x) or `outputs[0].name` (RDF 0.4.x), don't assume `"output0"`. On shape errors: inspect the RDF, reshape to match `inputs[0].axes`, then retry before discarding the model.

## Model screening / comparison workflow

> **No ground truth yet?** For segmentation screening, the user can annotate their own images in the bioimage.io annotation interface and those annotations become the screening ground truth — see [references/annotation_screening.md](../../references/annotation_screening.md) for the full loop (create private dataset, user annotates, read the label masks back).

```text
- [ ] Step 1: Clarify task type (segmentation / denoising / restoration / detection)
- [ ] Step 2: Gather candidates from search_models (keywords from assets/search_keywords.yaml); see § Candidate pool
- [ ] Step 2b: **Group the candidates by admissible input size before running any of them.** Read each candidate's `rdf["inputs"][0]` and bucket by what it accepts: a `min`/`step` grid, or a FIXED size. One input array cannot serve both buckets, and a fixed-size model will refuse or silently mis-answer anything else, so decide per bucket how you will feed it (pad onto the grid, or tile client-side and assemble; Cellpose models, Cellpose-SAM included, take the whole image because the runner tiles them) before spending queue time. Also read the OUTPUT extent here, not later: see the refusal below
- [ ] Step 3: For each candidate — call get_model_documentation to read the README
- [ ] Step 4: Filter candidates — discard domain mismatches based on documentation
- [ ] Step 5: Run all suitable models on the same input — loop `await run_infer(mr, model_id, <url>)` (submit+poll wrapper; see § Async job API)
- [ ] Step 6: Score models — compute mAP over IoU thresholds 0.1–0.95 (step 0.05). Use whatever IoU library is appropriate to your task; for instance segmentation, a small Hungarian-matching helper computing F1 per threshold is enough. Pixel-level IoU/Dice you can compute inline with numpy.
- [ ] Step 7: Save all artifacts to comparison_results/
- [ ] Step 8: Generate Illustration 1 (F1 vs IoU threshold curve), Illustration 2 (montage)
- [ ] Step 9: Write comparison_summary.json
- [ ] Step 10: Generate HTML report
```

### Three model pairs that are one model packaged twice

`search_models` returns these as six models with near-identical descriptions. They are **three
pairs, each one set of upstream weights packaged twice: once for 3-channel input and once for
single-channel input.** The manifests say so themselves.

| 3-channel | 1-channel | upstream weights (per the manifests) | `input_shape` |
|---|---|---|---|
| `playful-scorpion` | `passionate-rhino` | Cellpose-SAM, `cpsam_v2` | `[256,256,3]` / `[256,256,1]` |
| `powerful-sloth` | `nice-flamingo` | Cellpose-DINO ViT-B, `cpdino-vitb` | `[384,384,3]` / `[384,384,1]` |
| `forceful-squid` | `upbeat-angelfish` | Cellpose-DINO ViT-L, `cpdino` | `[384,384,3]` / `[384,384,1]` |

**Screen ONE member per pair, chosen by your image's channel count.** Measured on the
`playful-scorpion` / `passionate-rhino` pair: a synthetic 256x256 grayscale image `g` sent as
`[g, 0, 0]` to the 3-channel member and as `g` to the 1-channel member gives **bit-identical
outputs**, `max|diff| = 0.0` on all three output channels, mask agreement 1.0. The 3-channel
member's own description says a grayscale image goes in the first channel with the other two set to
zero, which is exactly that. Screening both spends twice the queue to rank the same function twice.
For a genuine 2- or 3-channel image only the 3-channel member applies.

**The two Cellpose-DINO pairs are NOT measured.** They carry the same packaging pattern and the same
self-description, so the same thing is very likely true of them, but only the Cellpose-SAM pair was
run. Treat them as probably-equivalent and confirm before relying on it, rather than reading the row
above as three measurements.

> **A hash comparison cannot detect this kind of duplicate, so do not build your dedup on one.** The
> two members' checkpoint files have DIFFERENT sha256 (`8f0d799a` vs `2930a62b` for the Cellpose-SAM
> pair), while the function they compute is the same. Different bytes are not different training:
> the weights are repackaged per input shape. The opposite trap is also real, so neither direction
> works alone: all six share one architecture file (`2b00ca9c`), so intersecting every `sha256` under
> `weights:` reports every pair as identical for the wrong reason. **Pair them by upstream weights
> named in the description and by `input_shape`, not by file hashes.**

### Candidate pool — two sources

The screening pool is the **union** of two model sources; gather both before scoring:

1. **model-runner models that pass the inference check.** Derive "passes the inference check" from the `bioimage-io/test-reports` collection: each per-model child artifact carries `manifest["score"]` (`+1` valid format, `+2` inference check passed, `+4` reproducible core test, `+0…1` metadata completeness). A model passes the inference check when **`score >= 3`** (the `+2` tier). `search_models(ignore_checks=False)` also returns only passing models and is the convenient default; use the test-reports score when you need the explicit signal.

   **Passing the check is not the same as being runnable on the live runner.** Two models in that
   pool have been reported failing every call: `stupendous-sheep`, whose inference child cannot
   import `empanada`, and `good-microbe`. So make the FIRST call of a screening pass a one-image
   smoke call per candidate and drop whatever fails, instead of discovering it part way through a
   run of hundreds of calls. The cost is one call per candidate; the alternative is a screening
   table with holes in it and no record of why.
2. **Cellpose-3 models** need no separate source from 2.11.2: `search_models` returns them and `mr.infer` runs them like anything else. Note they declare large minimum input sizes (see the banner at the top), so a too-small array fails before inference rather than during it.

> **Loop models OUTSIDE, images INSIDE.** The runner keeps one warm child and evicts it whenever
> the model changes, logging `🔄 [predict] Evicting warm child (model switch) before loading …`.
> Alternating models within one request stream therefore pays a respawn, about 8 s observed, on
> every single call. Driving all images for one model, then moving to the next, pays it once per
> model. The loop below is written that way.

**Three things in this loop are not optional**, and each was measured failing without them: `np.save` does **not** create its directory; a result value may be a **URL string** rather than an array, and `np.asarray` of a URL is a silent 0-d array; and a screening pool will contain a model that **rejects your input**, which must skip rather than end the pass.

```python
# Run multiple models and save all outputs.
# Assumes `mr` is the resolved model-runner handle (see "Direct Python — the actual API" above)
# and `test_url` is an HTTPS URL the worker can fetch.
import io, os, urllib.request
import numpy as np

os.makedirs("comparison_results", exist_ok=True)  # np.save will NOT create it

def as_array(value):
    """A result value is EITHER an ndarray OR a presigned URL string — the runner
    converts an oversized result by itself. np.asarray on the URL would give a
    0-d array of the string and save a file that looks fine and is not."""
    if isinstance(value, str):
        with urllib.request.urlopen(value) as fh:
            return np.load(io.BytesIO(fh.read()), allow_pickle=False)
    return np.asarray(value)

model_ids = ["affable-shark", "ambitious-ant", "chatty-frog"]
image_urls = [test_url]                           # however many you have
results, skipped = {}, {}
for model_id in model_ids:                        # models OUTSIDE: one eviction each
    rdf = await mr.get_model_rdf(model_id=model_id)
    out_key = rdf["outputs"][0].get("id") or rdf["outputs"][0].get("name")
    for i, url in enumerate(image_urls):          # images INSIDE: the child stays warm
        try:
            r = await run_infer(mr, model_id, url)  # submit + poll; see § Async job API
        except Exception as e:                      # an incompatible model is normal
            skipped[(model_id, i)] = str(e).strip().splitlines()[-1]
            continue
        results[(model_id, i)] = as_array(r[out_key] if out_key in r
                                          else next(iter(r.values())))
        np.save(f"comparison_results/{model_id}_{i}_output.npy", results[(model_id, i)])

for key, why in skipped.items():                  # report them; do not hide them
    print("skipped", key, why)
```

Measured verbatim against production on app 2.11.25, with `test_url` = `affable-shark`'s own
`test_input_0.npy` — **2 scored, 1 skipped**, and the saved files hold real masks:

```
ok   affable-shark: output0 (1, 2, 256, 256) saved
ok   ambitious-ant: output0 (1, 1, 512, 512) saved
SKIP chatty-frog: ValueError: Input 'input' axis 'y' is 1, which is not on the model's
                  grid (min 208, step 16). Nearest valid size: 208.
```

`chatty-frog` is not a broken model here — it is a brightfield/H&E StarDist model being handed a
single-channel fluorescence image, which the page warns about further down.

`as_array` is a guard, not a formality. The `run_infer` above passes `return_download_url=True` and
fetches the arrays for you, so on that path the values are already arrays and `as_array` simply
passes them through. Call `infer` yourself without the flag — or swap in a helper that does not
fetch — and a result over the size budget arrives as a presigned URL **string**: measured on this
same pair, both outputs came back as URLs, and `np.asarray` on one writes a `.npy` holding a
361-character string at shape `()`. That file looks fine until something reads it.

`fearless-crab` and `conscientious-seashell` reject this same input too
(`axis 'y' is 1`, and `axis 'c' is 1 but the model declares a fixed 3`), so pick the pool from the
RDF's declared axes, not by name.

### Step 3: Read model documentation before running

**Always call `get_model_documentation` for every candidate before running inference.** This fetches the model's README markdown file, which contains:
- Training data domain (brightfield, fluorescence, H&E, electron microscopy, etc.)
- Required input channels and expected staining protocols
- Recommended preprocessing steps
- Known limitations and magnification constraints

**HTTP endpoint**:
```
GET https://hypha.aicell.io/bioimage-io/services/model-runner/get_model_documentation?model_id={model_id}
```

**Python (RPC)**:
```python
from hypha_rpc import connect_to_server
server = await connect_to_server(server_url="https://hypha.aicell.io")
# `mr` is the handle from the "Service ID" section above. Either id works here:
# get_service("bioimage-io/model-runner") is fine, and a per-replica id pins one
# replica.
doc = await mr.get_model_documentation(model_id="affable-shark")
# Returns: the documentation text, or None. None covers three cases, not just a
# missing file: the RDF has no `documentation` field, the referenced file 404s,
# or the download fails. HANDLE None FIRST -- it is the commonest non-text
# outcome, not a theoretical branch. Measured 2026-12-01 over every model
# search_models(limit=500) returns, which is 168 that pass the inference checks
# (185 with ignore_checks=True):
#     131  model-specific text
#      24  None            <- including stupendous-sheep
#      13  the generic bioimage.io SPEC readme, not this model's (see below)
#       0  the empty string
# So `if doc == "":` guards nothing today, and `if doc is None:` is the branch
# that actually fires. An earlier note here said all 52 models returned a
# non-empty string; both the count and the conclusion were wrong.
```

**HTTP (standard library only — `requests` is NOT part of the documented install)**:
```python
import json, urllib.parse, urllib.request

qs = urllib.parse.urlencode({"model_id": "affable-shark"})
url = ("https://hypha.aicell.io/bioimage-io/services/model-runner/"
       f"get_model_documentation?{qs}")
with urllib.request.urlopen(url) as fh:
    doc = json.load(fh)        # Markdown string or null
```

**Decision rules after reading documentation**:
- Model trained on H&E/brightfield → skip if input is fluorescence (and vice versa)
- Model requires 3+ channels → skip if only 1 channel is available (unless you can provide all required channels). Note this limitation in `comparison_summary.json` under `"notes"` — do NOT annotate this in the figures themselves; it belongs in the HTML report.
- Model trained on whole-slide-imaging at 40× → skip if your image is at a very different magnification
- If documentation is None or returns the bioimage.io spec README (not model-specific) → fall back to RDF `tags`, `description`, and test tensor inspection (see domain mismatch section below).

  **Known server bug: 13 models are served the generic bioimage.io SPECIFICATION readme instead of their own.** It is not one model's README leaking to the others: the body is the `spec-bioimage-io` repository's own README, so every affected model is a victim and none is the source. Measured 2026-12-01 over the 168 models `search_models` returns: `beautiful-sheep`, `chatty-frog`, `conscientious-seashell`, `creative-panda`, `fearless-crab`, `funny-butterfly`, `humorous-owl`, `loyal-parrot`, `nice-peacock`, `non-judgemental-eagle`, `organized-cricket`, `placid-llama`, `polite-pig`.

  **Detect it on the first markdown heading, which is `# Specifications for bioimage.io`.** That is the one test measured to catch all 13. Three plausible alternatives do not work, and two of them were published here:

  | test | why it fails |
  |---|---|
  | contains `"bioimage.io specification"` | never matches. The heading reads "Specifications for bioimage.io", the other word order |
  | starts with `"# BioImage.IO"` | never matches. The body opens with shields.io badge images, so no heading is first |
  | content identical across models | wrong in both directions. 12 of the 13 share one body but `funny-butterfly` carries a different, shorter snapshot of the same upstream readme, so identity misses it. And three pairs share a genuinely model-specific readme (`dazzling-crab`/`hiding-blowfish`, `hiding-tiger`/`joyful-pig`, `plucky-koala`/`zestful-bug`), so identity would discard real documentation |

  Do not match on a byte count or a hash either: the upstream readme changes, and it already differs between the affected models. When detected, fall back to RDF tags.

Also check the RDF `tags` and `description` fields from `get_model_rdf` as a secondary signal.

**Artifact layout** (always save here — create folder if missing):

```
comparison_results/
├── {model_id}_output.npy              # raw prediction per model
├── illustration1_f1_vs_iou.pdf        # Illustration 1: F1 vs IoU threshold curves
├── illustration1_f1_vs_iou.png        # same at 300 DPI
├── illustration2_montage.pdf          # Illustration 2: input/GT/predictions montage
├── illustration2_montage.png          # same at 300 DPI
├── comparison_summary.json
└── model_comparison_report.html       # self-contained HTML with all figures embedded
```

**Generate HTML report** (always run at the end — auto-discovers all illustrations):

```bash
python scripts/generate_report.py --output-dir comparison_results/
```

### Required illustrations

Every screening run **must produce two illustrations** plus an HTML report. Generate them as publication-quality figures (Nature/Cell style):
- Figure width: 7.0 inches (Nature Methods single-column)
- Font: Arial or Helvetica, 7–8 pt for axis labels, 6 pt for tick labels
- Resolution: 300 DPI PNG + PDF with embedded fonts (`pdf.fonttype=42`, `ps.fonttype=42`)
- No chartjunk: remove top/right spines, subtle gridlines (#e0e0e0, `zorder=0`)
- Colors: use colorblind-friendly palettes (e.g. ColorBrewer diverging/sequential)
- All labels must be legible at print size — minimum 6 pt
- **No panel labels** (no "a", "b", "c") — panels are combined at the journal layout stage

---

#### Illustration 1 — F1 vs IoU threshold curve

**Skip only if there is exactly one suitable model** (single-candidate result). In that case, embed the mAP value as a text annotation in Illustration 2 instead.

**For instance segmentation tasks**: compute F1 at each IoU threshold from 0.1 to 0.95 (step 0.05; 18 thresholds). Plot one curve per model. The mAP is the area under this curve (mean of the 18 F1 values). This shows both peak performance and how quickly each model degrades at strict IoU requirements. (Write the per-threshold F1 inline using Hungarian matching on instance masks, or use any segmentation-metrics library you prefer.)

**For other tasks**: choose the most appropriate metric (PSNR/SSIM for denoising) and label the axis accordingly.

**Layout rules**:
- x-axis: IoU threshold 0.1→0.95; y-axis: F1 score 0→1
- One line per model, colored consistently with the montage (use a shared COLOR_MAP keyed by model name, ordered best→worst by mAP; colorblind-friendly palette)
- Legend with model IDs and mAP values, placed outside the plot area (upper right)
- No top/right spines; subtle gridlines (#e0e0e0)
- figsize=(6.5, 3.0) for Nature Methods single-column

**Python implementation** (use matplotlib; do NOT use seaborn):

```python
import numpy as np
import matplotlib
import matplotlib.pyplot as plt

matplotlib.rcParams.update({
    "font.family": "sans-serif", "font.sans-serif": ["Arial", "Helvetica", "DejaVu Sans"],
    "font.size": 7, "axes.titlesize": 7, "axes.labelsize": 7,
    "xtick.labelsize": 6, "ytick.labelsize": 6, "legend.fontsize": 6,
    "axes.linewidth": 0.6, "pdf.fonttype": 42, "ps.fonttype": 42,
})

THRESHOLDS = np.round(np.arange(0.1, 1.0, 0.05), 2)
# Assign colors best→worst by mAP rank (colorblind-friendly, no green — reserved for GT overlays)
COLORS_N = ["#5B8DB8", "#C47D45", "#3AAFA9", "#8B6BA8"]   # blue, orange, teal, purple
rank_order = sorted(models, key=lambda m: map_scores[m], reverse=True)
COLOR_MAP = {m: COLORS_N[i] for i, m in enumerate(rank_order)}

fig, ax = plt.subplots(figsize=(6.5, 3.0))
for model_id in rank_order:
    f1_curve = [results[model_id][f"f1_{t}"] for t in THRESHOLDS]
    mAP = np.mean(f1_curve)
    ax.plot(THRESHOLDS, f1_curve, color=COLOR_MAP[model_id], lw=1.5,
            label=f"{model_id}  (mAP={mAP:.3f})")

ax.set_xlabel("IoU threshold", labelpad=3)
ax.set_ylabel("F1 score", labelpad=3)
ax.set_xlim(0.1, 0.95)
ax.set_ylim(0, 1.0)
ax.xaxis.grid(True, color="#e0e0e0", lw=0.5, zorder=0)
ax.yaxis.grid(True, color="#e0e0e0", lw=0.5, zorder=0)
ax.set_axisbelow(True)
ax.spines["top"].set_visible(False)
ax.spines["right"].set_visible(False)
ax.legend(loc="upper right", frameon=False, fontsize=6, handlelength=1.5)

fig.savefig("illustration1_f1_vs_iou.pdf", bbox_inches="tight")
fig.savefig("illustration1_f1_vs_iou.png", bbox_inches="tight", dpi=300)
```

---

#### Illustration 2 — Input / GT / Predictions montage

Show all screened models in a single figure. **Models are ordered in the same rank order as Illustration 1** (best first). Iterate over `ranking` directly — **NOT** `plot_order` (which is worst-first and used only for barplot y-axis). Panel idx=0 (top-left) = best model, idx=N-1 (bottom-right) = worst model.

**Layout**:
- Row 1: Input image | Ground truth (if available) — centered, with empty columns as padding if needed
- Remaining rows: one panel per model prediction, in ranked order
- If ≤ 6 models: use a 2-column grid (input/GT in cols 1-2 of row 1; pairs of models per row below)
- If > 6 models: use a 3-column grid
- Each panel: title = model ID (6 pt, bold), subtitle = metric value e.g. "F1 = 0.909 | mIoU = 0.956" (5.5 pt, grey `#555555`)
- **Title and subtitle text must be dark (`#111111` / `#555555`)** — they render above/below the axes on the white figure background, NOT inside the dark panel. Using white text here makes titles invisible.
- Elements drawn **inside** the panel (scale bar line and label) must be white for contrast against the dark background.
- Do NOT add channel limitation notes to panels — record these in `comparison_summary.json` under `"notes"` and in the HTML report
- Spacing: panels must be **tight** — use `hspace=0.38` and `wspace=0.04` in GridSpec (enough to avoid subtitle/title overlap without large gaps).
- Figure background: `fig.patch.set_facecolor("white")` — white outer background for journal compatibility
- Each panel background: **always `#141414`** (near-black), regardless of figure background. Dark panel backgrounds make fluorescence/instance-segmentation overlays look significantly better. Never use white or grey for image panels.
- Scale bar in bottom-left corner (white line + label, 5.5 pt)
- For segmentation outputs: render as colored instance overlay (tab20 colormap, background `#141414`). Do NOT show raw probability maps — always postprocess to instance labels first.
- For the input panel: apply CLAHE (`skimage.exposure.equalize_adapthist`) and display as grayscale (`cmap="gray"`)
- For GT: render as colored instance overlay, same style as predictions
- No panel labels (no "a", "b", "c")

**Python**:
```python
fig.patch.set_facecolor("white")                 # white outer background for journal
# Iterate ranking (best-first): idx=0 → top-left, idx=N-1 → bottom-right
for idx, model_id in enumerate(ranking):          # NOT plot_order (which is reversed)
    row = 1 + idx // N_COLS
    col_start = (idx % N_COLS) * 2
    ax = fig.add_subplot(gs[row, col_start : col_start + 2])
    # ... render prediction panel ...
    ax.set_facecolor("#141414")                  # always dark, regardless of fig bg
    ax.set_title(model_id, fontsize=6, fontweight="bold", pad=3, color="#111111")
    ax.text(0.5, -0.06, f"F1 = {metrics[model_id]['f1']:.3f}", ...)  # color="#555555"
fig.savefig("illustration2_montage.pdf", bbox_inches="tight", facecolor=fig.get_facecolor())
fig.savefig("illustration2_montage.png", bbox_inches="tight", dpi=300, facecolor=fig.get_facecolor())
```

---

**comparison_summary.json schema**:

```json
{
  "task": "nuclei segmentation",
  "dataset": "Human Protein Atlas field 3235, 512x512 center crop",
  "input_channel": "405nm (DAPI/nucleus)",
  "keywords": ["nuclei", "fluorescence"],
  "candidates": ["model-id-1", "model-id-2"],
  "excluded": {"model-id-x": "domain mismatch: trained on H&E brightfield"},
  "mAP_summary": {
    "model-id-1": {"mAP": 0.783, "mAP_std": 0.045}
  },
  "metrics": {
    "model-id-1": {"f1_mean": 0.909, "f1_std": 0.04, "per_sample": {...}}
  },
  "failed_models": {"model-id-3": "shape mismatch error message"},
  "best_model": "model-id-1",
  "ground_truth_n_cells": 12,
  "ranking": ["model-id-1", "model-id-2"],
  "evaluation_method": "mAP: mean F1 over IoU thresholds 0.1–0.95 (step 0.05, 18 thresholds); greedy matching per threshold",
  "notes": {
    "model-id-2": "HPA model: requires 3 channels (DAPI+488+638). Run with ch1=ch2=zeros — degraded performance expected."
  }
}
```

## Unsupervised screening workflow (no ground truth)

Use this when the user has unlabelled images and wants to rank candidate models without ground truth. Implements **Consistency-based Model Ranking (CMR-NHD)** from Talks et al. 2026 (arXiv:2503.00450) entirely as a client-side loop over `mr.infer()` — no worker changes.

**Method.** For each `(model, image)` pair: run `infer()` on the clean image, run it again on a Gaussian-perturbed copy, then score the agreement between the two binary foreground masks as **IoU restricted to the union of foreground pixels** (Eq. 2 in the paper). The per-model score is the **median across images** (Eq. 5). Rank models by descending CMR.

**Use only with ≥ 5 images.** Per-model CMR on a single image is dominated by which model has the smoothest decision surface, not which is most accurate. The paper aggregates as median across the dataset; respect that.

```text
- [ ] Step 1: Clarify task type. **CMR as written scores semantic-segmentation outputs. It is not that Eq. 2 cannot take an instance model, it is that the published loop's threshold cannot, and that the score would answer a different question.** Eq. 2 is IoU over the union of foreground pixels, so a label map binarised with `labels > 0` feeds it perfectly well. What breaks is the `threshold=0.5` rule in `per_image_cmr`: instance ids `0..N` put every labelled pixel above 0.5, so the score stops depending on the labels at all, which is why label channels are skipped **when they hold more than one object**. A label map with a single object is `0..1`, which IS in [0, 1], so it is scored rather than skipped, and the driver then drops the model when the scorable set changes between images. If you binarise with `> 0` yourself you get a valid number, but it measures **foreground** consistency only: two models can agree on every foreground pixel and split the instances completely differently, so it will not rank instance quality. Use it that way only if foreground agreement is what you want to rank, and say so in the report
- [ ] Step 2: Gather candidates from search_models(ignore_checks=False) (or test-reports score ≥ 3); see § Candidate pool
- [ ] Step 3: For each candidate — call get_model_documentation to read the README, exclude domain mismatches
- [ ] Step 4: Run all suitable models on each image, both clean and perturbed — 2·K·N infer() calls
- [ ] Step 5: Compute per-(model, image) CMR-NHD; aggregate as median across images per model
- [ ] Step 6: Flag mode-collapse models (mean foreground fraction <1% or >95%)
- [ ] Step 7: Save artifacts to comparison_results/
- [ ] Step 8: Generate Illustration 1 (CMR per-model bar chart), Illustration 2 (clean/perturbed prediction montage)
- [ ] Step 9: Write comparison_summary.json
- [ ] Step 10: Generate HTML report
```

**`add_gaussian_noise` must clip before casting back, and the driver below is why you may never
have noticed.** Cast an integer image back without a clip and the noise wraps: a bright object near
the dtype ceiling returns near zero, a dark pixel near the floor returns near white. Measured on a
128x128 uint8 fixture, `sigma_frac=0.10`, built as zeros with one 40x40 block at 252 and another at
8 (so p1 = 0, p99 = 252, sigma = 25.2): 683 of the 1600 pixels at 252 landed below 50, 6818 of the
14784 pixels at or below 8 landed above 200, and a foreground mask at >127 went from 1600 pixels to
7894.

**The documented loop below is NOT affected, and that is the point of saying so.** It does
`np.load(p).astype(np.float32)` before any perturbation, so its arrays are never integer and never
wrapped. Measured through this page's own `cmr_nhd_binary`, comparing an unclipped helper with the
clipped one on the fixture above:

| input dtype | unclipped | clipped |
|---|---|---|
| `uint8` | foreground 1600 to 7894, CMR-NHD **0.1027** | foreground 1600 to 1600, CMR-NHD **1.0000** |
| `float32` (what the loop uses) | CMR-NHD 1.0000 | CMR-NHD 1.0000 |

So the wrap bites a caller who drops that cast or passes a uint array straight in, and nobody who
ran the loop as written. This is a trap in the helper for reuse outside the loop, not a defect in
the published workflow. Note also that an unclipped uint run scores 0.1027 rather than 0.0: it
reports a large spurious change, not a total one, which is harder to notice than a zero would be.

```python
# Assumes `mr` is the resolved model-runner handle and `infer_with_retry` is in scope
# (see "Direct Python — the actual API" and "Inference retry on OOM" above).
import numpy as np

def add_gaussian_noise(img, sigma_frac=0.10, seed=0):
    """Additive Gaussian noise scaled to sigma_frac * (p99 - p1) of the input.

    Clips before casting back to an integer dtype, or the noise wraps.
    """
    p1, p99 = np.percentile(img, [1, 99])
    sigma = sigma_frac * max(p99 - p1, 1e-6)
    rng = np.random.default_rng(seed)
    noised = img + rng.normal(0.0, sigma, size=img.shape)
    if np.issubdtype(img.dtype, np.integer):
        info = np.iinfo(img.dtype)
        noised = np.clip(noised, info.min, info.max)
    return noised.astype(img.dtype)

def cmr_nhd_binary(y_clean_bin, y_pert_bin):
    """Foreground-restricted normalised Hamming distance (Eq. 2). Returns NaN if both masks empty."""
    union = y_clean_bin | y_pert_bin
    n_union = int(union.sum())
    if n_union == 0:
        return float("nan")
    n_disagree = int((y_clean_bin != y_pert_bin)[union].sum())
    return 1.0 - n_disagree / n_union

def to_channel_first(arr, out_descr):
    """Reshape one raw output to (channel, *space), using the RDF's OWN axes.

    DO NOT assume the channel axis is first. StarDist's output is `byxc`, so its
    33 channels are LAST: a loop over axis 0 of that array scores image ROWS as
    channels, which produces a plausible number rather than an error. One agent
    read a CMR of 1.0 off exactly that.

    `out_descr` is `rdf["outputs"][i]`, so this reads 0.5.x (axes is a list of
    objects with a `type`) and 0.4.x (axes is a STRING such as `"byxc"`) alike.
    """
    a = np.asarray(arr)
    axes = out_descr.get("axes")
    if isinstance(axes, str):                       # 0.4.x
        kinds = ["batch" if k == "b" else "channel" if k == "c" else "space"
                 for k in axes]
    else:                                           # 0.5.x
        kinds = [(ax.get("type") if isinstance(ax, dict) else None)
                 for ax in (axes or [])]
    if len(kinds) != a.ndim:
        raise ValueError(f"the RDF declares {len(kinds)} output axes {kinds} but the "
                         f"array has {a.ndim} ({a.shape}); do not guess which is which")
    batch = [i for i, k in enumerate(kinds) if k == "batch"]
    chans = [i for i, k in enumerate(kinds) if k == "channel"]
    for i in sorted(batch, reverse=True):
        if a.shape[i] != 1:
            raise ValueError("a batch axis with more than one entry: score each item "
                             "separately rather than averaging them together")
        a = a.take(0, axis=i)
    if not chans:
        return a[None]                              # no channel axis: one channel
    c = chans[0] - sum(1 for b in batch if b < chans[0])
    return np.moveaxis(a, c, 0)

def per_image_cmr(clean_out, pert_out, out_descr, threshold=0.5):
    """Reduce two raw model outputs to one CMR-NHD score (mean across output channels).

    `out_descr` is `rdf["outputs"][i]`, and it is REQUIRED: the channel axis comes
    from the RDF, never from the array's shape.

    ONLY channels that are PROBABILITY-LIKE are scored, and that test is a
    measurement, not a promise about the model: a channel is scored when all its
    values lie in [0, 1], in BOTH images. Everything else is skipped and listed
    in `skipped_channels`, because a threshold at `threshold` means nothing on it:

      * instance LABELS (ids 0..N) put every labelled pixel above 0.5, so the
        score stops depending on the labels. Integer or float32 alike; the dtype
        is the model author's choice and is not the signal.
      * DISTANCE or other regression channels (StarDist's 32 ray distances, for
        example) are mostly >= 0.5 whatever the model predicted.
      * FLOW or vector channels are signed, so >= 0.5 is an arbitrary half-plane.

    If NOTHING is scorable the call raises rather than returning a number.
    A SOFTMAX output whose channels are mutually exclusive classes IS in [0, 1]
    and so is not caught here: it is wrong for a different reason and wants an
    argmax first. See the note below.
    """
    ca = to_channel_first(clean_out, out_descr)
    pa = to_channel_first(pert_out, out_descr)

    def probability_like(arr):
        return float(arr.min()) >= 0.0 and float(arr.max()) <= 1.0

    scores, fg_clean, fg_pert, skipped, scored_idx = [], [], [], [], []
    for c in range(ca.shape[0]):
        if not (probability_like(ca[c]) and probability_like(pa[c])):
            skipped.append({"channel": c,
                            "clean_range": [float(ca[c].min()), float(ca[c].max())],
                            "pert_range": [float(pa[c].min()), float(pa[c].max())]})
            continue
        scored_idx.append(c)
        yh, yt = ca[c] >= threshold, pa[c] >= threshold
        scores.append(cmr_nhd_binary(yh, yt))
        fg_clean.append(float(yh.mean()))
        fg_pert.append(float(yt.mean()))
    if not scores:
        raise ValueError(
            f"none of this output's {ca.shape[0]} channels is probability-like "
            f"(ranges {[(s['clean_range']) for s in skipped][:4]}...), so a threshold "
            f"at {threshold} would measure nothing. Score labels with a matching "
            f"metric, flows with a continuous one, or pick the model's own "
            f"probability channel and pass that.")
    valid = [s for s in scores if not np.isnan(s)]
    return {
        "cmr": float(np.mean(valid)) if valid else float("nan"),
        "per_channel": scores,
        "fg_clean": fg_clean,   # foreground fraction, for mode-collapse detection
        "fg_pert": fg_pert,
        # READ THIS before trusting the number: a StarDist-style output scores
        # 1 channel of 33 and the other 32 are not masks at all.
        "scored_channels": len(scores),
        "total_channels": int(ca.shape[0]),
        "skipped_channels": skipped,
        # WHICH channels, not just how many. The test is per IMAGE, so a model
        # can score a different SET on two images of the same run -- see the
        # driver, which refuses to average across that.
        "scored_index": tuple(scored_idx),
    }

def argmax_class_mask(out, class_index):
    """Binary mask for one class of a SOFTMAX output: argmax, not a threshold."""
    a = np.asarray(out)
    while a.ndim > 3 and a.shape[0] == 1:
        a = a[0]
    return a.argmax(axis=0) == class_index

# ---- driver loop --------------------------------------------------------------
model_ids = ["affable-shark", "resourceful-otter", "stupendous-blowfish"]
images    = [np.load(p).astype(np.float32) for p in image_paths]   # N images
SIGMA_FRAC, THRESHOLD = 0.10, 0.5

per_model = {}    # model_id -> list[per-image CMR]
fg_track  = {}    # model_id -> list[mean foreground fraction across (clean, pert)]
failed    = {}    # model_id -> error string
scored_on = {}    # model_id -> (channels scored, channels total). PRINT THIS.

for mid in model_ids:
    try:
        rdf = await mr.get_model_rdf(model_id=mid)
        out_descr = rdf["outputs"][0]          # carries the AXES, not just the key
        out_key = out_descr.get("id") or out_descr.get("name")
    except Exception as e:
        failed[mid] = f"RDF lookup failed: {e}"
        continue
    cmr_list, fg_list, scored_sets = [], [], set()
    for i, img in enumerate(images):
        img_pert = add_gaussian_noise(img, SIGMA_FRAC, seed=i)
        try:
            r_clean = await infer_with_retry(mr, mid, img)
            r_pert  = await infer_with_retry(mr, mid, img_pert)
        except Exception as e:
            failed[mid] = f"inference failed on image {i}: {e}"
            cmr_list = []   # discard partial
            break
        try:
            scored = per_image_cmr(r_clean[out_key], r_pert[out_key], out_descr, THRESHOLD)
        except ValueError as e:
            # NOTHING in this output was scorable (every channel outside [0,1]),
            # or the declared axes do not match the array. Record it and move on
            # rather than scoring something meaningless: a model dropped here is
            # honest, a model scored wrongly corrupts the whole ranking.
            failed[mid] = f"not scorable by CMR on image {i}: {e}"
            cmr_list = []
            break
        # The scorable set is decided PER IMAGE, so it can differ between two
        # images of the same model: a 2-object label channel has values outside
        # [0,1] and is skipped, while a 1-object one does not and is scored, and
        # then the median mixes a 1-of-2 score with a 2-of-2 one and tracks the
        # object count instead of the perturbation. Refuse that outright.
        scored_sets.add(scored["scored_index"])
        if len(scored_sets) > 1:
            failed[mid] = (f"the scorable channel set changed between images "
                           f"({sorted(scored_sets)}), so these scores are not comparable")
            cmr_list = []
            break
        if not np.isnan(scored["cmr"]):
            cmr_list.append(scored["cmr"])
        fg_list.extend(scored["fg_clean"] + scored["fg_pert"])
    if cmr_list:
        per_model[mid] = cmr_list
        fg_track[mid] = fg_list
        scored_on[mid] = (len(next(iter(scored_sets))), scored["total_channels"])

# ---- aggregate, flag mode collapse, rank --------------------------------------
MODE_COLLAPSE_LO, MODE_COLLAPSE_HI = 0.01, 0.95
scores = {m: float(np.median(v)) for m, v in per_model.items()}
fg_mean = {m: float(np.mean(fg_track[m])) for m in per_model}
collapsed = {m: fg_mean[m] for m in per_model
             if fg_mean[m] < MODE_COLLAPSE_LO or fg_mean[m] > MODE_COLLAPSE_HI}
ranking = sorted(scores, key=scores.get, reverse=True)   # best → worst

print(f"Median CMR ranking (n={len(images)} images, sigma_frac={SIGMA_FRAC}):")
for r, m in enumerate(ranking, 1):
    flag = "  ⚠ MODE-COLLAPSE" if m in collapsed else ""
    s_n, s_tot = scored_on[m]
    # The channel count is part of the result, not a footnote: a model scored on
    # 1 of 33 channels and one scored on 2 of 2 are not the same measurement.
    print(f"  {r}. {m:32s} CMR={scores[m]:.4f}  fg={fg_mean[m]:.3f}  "
          f"ch={s_n}/{s_tot}{flag}")
```

### The channel axis is in the RDF, and four kinds of channel cannot be scored this way

**Read the channel axis off `rdf["outputs"][i]["axes"]`, never off the array's shape.** This is the
one that silently corrupts a ranking rather than failing. StarDist's output is `byxc`: 33 channels,
LAST. Feed that to a loop over axis 0 and it scores image ROWS as channels, which returns a
plausible number. An agent read **CMR 1.0** off exactly that and ranked a model top on it. The
`to_channel_first` helper above takes the output descriptor and handles both format versions (0.5.x
axes are objects with a `type`, 0.4.x `axes` is a string like `"byxc"`), and it raises rather than
guessing when the declared axis count does not match the array.

**A threshold only means something on a channel whose values are in [0, 1], so that is what the
helper checks, per channel, in both images.** Anything outside that range is skipped and reported in
`skipped_channels`; if nothing is left, the call raises instead of returning a number. The dtype is
not the signal, because the output's `data_type` is the model author's choice: a label map arrives
as `float32` as readily as `int32`.

Four kinds of channel, three of which this catches for you, and what to do instead:

- **Distance or other regression channels.** This is the one that produced the reported fake score,
  and fixing the channel axis alone does not fix it. StarDist's 33 channels are not 33 masks:
  channel 0 is the object probability and channels 1 to 32 are ray distances in pixels. Measured on
  `fearless-crab`'s own `test_output.npy`: channel 0 runs 0 to 0.919 with 1.7% of pixels at or above
  0.5, while channels 1, 2, 16 and 32 reach 37.7, 36.8, 39.3 and 38.4 with **99.9%** of their pixels
  at or above 0.5 (and some values negative). Threshold all 33 and the 32 distance channels agree
  with themselves whatever the model did, which floors the score near 0.97 for a model that found no
  nuclei at all. Score the probability channel alone, and say in the report that that is what you
  scored.
- **An instance-label map** (ids 0..N). Thresholding ids at 0.5 marks every labelled pixel as
  foreground, so the score stops depending on the labels and reports agreement that is really just
  "both images had objects somewhere". Compare labels with a matching metric, or binarise with
  `arr > 0` deliberately and say so.
- **A flow or vector field** (signed, often two or three channels of direction): `>= 0.5` on a flow
  component is an arbitrary half-plane, not a mask. Score flows with a continuous measure (cosine
  similarity per pixel, or mean absolute difference), or score the model's own label output instead,
  which is what a Cellpose-style model gives you alongside the flows.
- **A softmax output**, whose channels are mutually exclusive. This one is NOT caught by the range
  check, because a softmax channel really is in [0, 1]. It is wrong for a different reason, and it
  wants an argmax first: the next section.

**So read `scored_channels` and `total_channels` before you trust `cmr`.** A StarDist-style output
scores 1 of 33, and a ranking that mixes it with a model scoring 2 of 2 is comparing two different
measurements. The driver above prints the pair on every ranking line for that reason.

**And the test is per IMAGE, which is a trap the driver has to close.** The same model can score a
different SET of channels on two of your images: a label channel holding a single object has values
in [0, 1] and is scored, while the same channel on an image with two objects does not and is
skipped. Measured on a 2-channel `[probability, labels]` output with the probability fully inverted
in the perturbed run, the same destruction in both images: the 1-object image gives `cmr` 0.5 over
2 of 2 channels, and the 2-object image gives 0.0 over 1 of 2. A median across those tracks the
object count, not the perturbation. So the driver records `scored_index` per image and DROPS a model
whose scorable set changes, rather than averaging two different measurements into one number.

### Softmax outputs break the per-channel threshold, in two measured ways

`per_image_cmr` thresholds each channel independently, which is right for a sigmoid-style output
whose channels are separate binary masks and wrong for a **softmax** output whose channels are
mutually exclusive classes (the 3-class UNets below, for example). Both failures are quiet:

- **Everything reads as no data.** With three classes summing to 1, a pixel can have every channel
  below 0.5. Measured on a synthetic `(1, 3, 8, 8)` softmax whose predicted class flips at
  **every** pixel (argmax agreement 0.0), with channel values 0.40/0.35/0.25 before and
  0.25/0.35/0.40 after: `per_image_cmr` returns `cmr = nan` and `per_channel = [nan, nan, nan]`.
  A driver loop that skips NaNs drops the image entirely, so a total change of prediction
  disappears from the results.
- **A real collapse is diluted.** Measured on a softmax where the background class is unchanged
  and a 9-pixel nucleus blob vanishes completely: the nucleus channel scores `0.0`, the background
  channel `0.859`, the empty class `nan`, and the reported mean is **0.43**. That reads as
  partial robustness for a prediction that was destroyed, because agreement on background is
  averaged in with the class you care about.

For a softmax output, reduce to one class first and compare masks, using `argmax_class_mask`
above:

```python
k = 2                                             # the class of interest
yc, yp = argmax_class_mask(r_clean[out_key], k), argmax_class_mask(r_pert[out_key], k)
score = cmr_nhd_binary(yc, yp)
```

Pick `k` from the model's own channel meanings rather than by guessing. Where to look, in order:
the [output interpretation guide](#common-output-formats) and the HPA section below carry a
per-model mapping for the models named there; otherwise read the output axes from
`get_model_rdf`, where a 0.5.x channel axis carries `channel_names`. Note that a **0.4.x RDF has
no `channel_names` at all**, so for one of those the mapping tables, or the model's own
documentation, are all you have.

### Mode collapse — the main failure mode

A model that predicts entirely foreground or entirely background under both clean and perturbed inputs gets an **artificially high CMR** (the perturbation can't disagree with the empty/saturated mask). The paper flags this as the primary failure mode (Sec 5.1).

Detect it by tracking the **mean foreground fraction** across all `(image, clean+perturbed, channel)` combinations:
- `< 1%` → near-background-collapse (model is predicting nothing)
- `> 95%` → saturation (model is predicting everything as foreground)

Surface flagged models in the ranking output **and** in `comparison_summary.json` under `"mode_collapse"`. **Do not silently drop them** — the user needs to see why a model is suspect. A model can be number 1 by CMR and still be useless because it predicts all-zeros.

### Perturbation tuning

| `sigma_frac` | Effect |
|---|---|
| `0.02–0.05` | Almost no signal — CMR clusters near 1.0, ranking is dominated by quantisation noise. |
| **`0.10`** | **Default.** Paper's recommended starting point; CMR-NHD drops to 0.5–0.9 for typical models — good dynamic range. |
| `0.20–0.40` | Aggressive — CMR collapses toward 0; only useful if all models score ≥ 0.95 at 0.10. |

If models cluster tightly within ±0.02 of each other at `sigma_frac=0.10`, double it. If they cluster near 0, halve it. The metric is monotonic in perturbation strength (validated on the live worker, 2026-06-10).

### Illustration 1 — CMR per-model bar chart (unsupervised variant)

Replaces "F1 vs IoU threshold" — there is no labelled threshold sweep.

- Horizontal bar chart, models sorted **worst → best** on y-axis (so the best model is on top in the visual reading order)
- One bar per model, error bar = MAD (median absolute deviation) across images
- Mode-collapse models drawn in **red** with a `⚠` annotation; non-collapsed in the standard COLOR_MAP palette
- x-axis: `0` to `1`; vertical reference line at the **lowest CMR among non-collapsed models** as the "credible floor"
- figsize=(6.5, max(2.5, 0.35 * n_models))

```python
import numpy as np, matplotlib.pyplot as plt
plot_order = sorted(ranking, key=lambda m: scores[m])   # worst → best (bottom → top)
mads = {m: float(np.median(np.abs(np.array(per_model[m]) - scores[m]))) for m in ranking}
colors = ["#C0392B" if m in collapsed else "#5B8DB8" for m in plot_order]

fig, ax = plt.subplots(figsize=(6.5, max(2.5, 0.35 * len(ranking))))
y = np.arange(len(plot_order))
ax.barh(y, [scores[m] for m in plot_order],
        xerr=[mads[m] for m in plot_order],
        color=colors, edgecolor="#222", lw=0.4, error_kw=dict(lw=0.6))
for i, m in enumerate(plot_order):
    if m in collapsed:
        ax.text(scores[m] + 0.01, i, "⚠ mode collapse", va="center", fontsize=6, color="#C0392B")
ax.set_yticks(y); ax.set_yticklabels(plot_order)
ax.set_xlabel("Median CMR-NHD across images"); ax.set_xlim(0, 1.0)
ax.spines["top"].set_visible(False); ax.spines["right"].set_visible(False)
ax.xaxis.grid(True, color="#e0e0e0", lw=0.5, zorder=0); ax.set_axisbelow(True)
fig.savefig("illustration1_cmr_ranking.pdf", bbox_inches="tight")
fig.savefig("illustration1_cmr_ranking.png", bbox_inches="tight", dpi=300)
```

### Illustration 2 — Clean / Perturbed prediction montage (unsupervised variant)

Same layout rules as the supervised montage (#141414 panel background, white scale bar, dark titles outside panels), but **two columns per model** (clean prediction | perturbed prediction) instead of one. This makes the consistency the metric measures visually obvious to the reader.

- Row 1: Input image (clean) | Input image (perturbed) — leftmost image is the actual input, rightmost shows the noise applied
- Remaining rows: one row per model in ranked order; col 1 = clean prediction, col 2 = perturbed prediction
- Each model's row gets a subtitle: `"CMR = 0.84"` or `"CMR = 0.99 (⚠ mode collapse)"` between the two panels

### comparison_summary.json schema (unsupervised variant)

```json
{
  "task": "nuclei segmentation",
  "dataset": "user-supplied unlabelled images (n=12)",
  "evaluation_method": "CMR-NHD (Talks et al. 2026, arXiv:2503.00450); Gaussian perturbation sigma_frac=0.10; median across images",
  "candidates": ["model-id-1", "model-id-2"],
  "excluded": {"model-id-x": "domain mismatch: trained on H&E brightfield"},
  "cmr_scores": {
    "model-id-1": {"median": 0.843, "mad": 0.021, "per_image": [0.81, 0.86, ...]}
  },
  "mode_collapse": {
    "model-id-3": {"mean_foreground_fraction": 0.998, "reason": "saturated foreground predictions"}
  },
  "failed_models": {"model-id-4": "shape mismatch error"},
  "best_model": "model-id-1",
  "ranking": ["model-id-1", "model-id-2"],
  "perturbation": {"type": "gaussian", "sigma_frac": 0.10, "threshold": 0.5},
  "notes": {}
}
```

### Combining with the supervised workflow

If the user has ground truth for **some** images, run both: report supervised mAP on labelled images **and** unsupervised CMR on the full set. Spearman ρ between the two rankings on the overlap is a useful sanity check — if `ρ < 0.3` on n ≥ 10 models, treat the CMR ranking with skepticism and surface the disagreement in the report.

### Known limitations

- **Single-image runs are unreliable.** With N=1 image and tightly-clustered models (e.g. 5 UNets trained on near-identical nucleus datasets), per-image CMR is dominated by decision-surface smoothness, not accuracy. Validated on the live worker, 2026-06-10: 5 nucleus models on `affable-shark`'s test tensor gave Spearman ρ(CMR, true IoU) = −0.50 (n.s.). **The paper aggregates across ≥ 50 images per dataset; respect that floor.**
- **Instance segmentation not supported by this code.** Use CMR-ARS (Eq. 3) for instance models — requires `sklearn.metrics.adjusted_rand_score` and per-model instance postprocessing (NMS / watershed). Defer to v2.
- **Feature-space perturbations (CMR-DropOut) are stronger** in the paper but require reaching into the model's intermediate layers — not implementable as a black-box client wrapper. Input perturbations are paper-equivalent in most settings (Tab. 1).

## Validation / testing workflow

```text
- [ ] Step 1: validate — synchronous format compliance check (pass rdf_dict, not a file path)
- [ ] Step 2: test — submit; runs the official BioImage.IO test suite on GPU (may be cached)
- [ ] Step 3: poll get_test_status until completed_at is set; read result (the report)
- [ ] Step 4: Review report — check report["status"] (passed / valid-format / failed) and details
```

```bash
# validate is synchronous and takes rdf_dict (the parsed YAML as a dict), not a file path
bioengine call bioimage-io/model-runner validate --args '{"rdf_dict": {"type": "model", ...}}' --json

# test is asynchronous: submit returns a test_run_id, then poll get_test_status.
RUN=$(bioengine call bioimage-io/model-runner test --args '{"model_id": "ambitious-ant"}' --json)
bioengine call bioimage-io/model-runner get_test_status --args "{\"test_run_id\": $RUN}" --json
# cache="skip" forces a fresh package download + re-test ("check" default re-downloads only if the
# artifact changed; "reuse" trusts the cached package and report):
bioengine call bioimage-io/model-runner test --args '{"model_id": "ambitious-ant", "cache": "skip"}' --json
```

> **`cache` matters more on repeated `infer` than on `test`.** The default `"check"` re-verifies
> the cached model package against upstream on EVERY call, which is paid per call when you drive
> one model over many tiles or many images. Measured on a tiled 768x1024 run: `cache="reuse"`,
> plus a bounded fan-out of 4 concurrent tiles, took one image from about 30 s per 256x256 tile to
> 277 s for the whole image. Use `"reuse"` once you have run the model successfully at least once.

In Python, `report = await run_test(mr, "ambitious-ant")` submits and polls in one call (see [§ Async job API](#async-job-api--infer-and-test-return-job-ids)). Pass `custom_environment=True` for a model that declares a `dependencies` conda env (test-only; the report auto-publishes to the `bioimage-io/test-reports` collection).

## Inference retry on OOM

GPU workers can return an out-of-memory error when multiple jobs are running simultaneously. The error surfaces as a `RuntimeError` or `torch.OutOfMemoryError` (often re-raised as `Failed to unpickle serialized exception` from the Ray worker). **This is transient — wait and retry.**

Wrap every inference call in a retry loop:

```python
import asyncio

async def infer_with_retry(mr, model_id, inputs, max_retries=3, retry_delay=15):
    """Run inference (submit + poll via run_infer), retrying on OOM with back-off.
    `mr` is the resolved model-runner handle; `run_infer` is from § Async job API.
    The OOM surfaces from get_infer_status's result["error"], which run_infer re-raises.
    """
    for attempt in range(max_retries):
        try:
            return await run_infer(mr, model_id, inputs)
        except Exception as e:
            err = str(e).lower()
            is_oom = any(kw in err for kw in [
                "outofmemory", "out of memory", "cuda out", "unpickle serialized",
            ])
            if is_oom and attempt < max_retries - 1:
                wait = retry_delay * (attempt + 1)   # 15s, 30s, 45s
                print(f"  OOM on {model_id} (attempt {attempt+1}), retrying in {wait}s…")
                await asyncio.sleep(wait)
            else:
                raise
```

- **Max retries**: 3 (configurable). Total worst-case wait before giving up: ~90 s.
- **Delay**: linear back-off — 15 s, 30 s, 45 s. GPU memory is freed quickly once the previous job finishes.
- **Only retry on OOM**: other errors (shape mismatch, model not found, timeout) should fail immediately.
- If all retries are exhausted, record the model in `failed_models` with the error message and continue with remaining models.

## Validation loop (quality-critical runs)

Run inference → if failure, inspect error and RDF constraints (`get_model_rdf`) → adjust dimensions or normalization → rerun → repeat until success or clear incompatibility → record what changed and why.

## Output interpretation guide

Model outputs are **raw tensors** — not ready-to-use instance labels. Always read the RDF to understand channel semantics before interpreting results.

### Common output formats

| Model type | Output shape | Interpretation |
|---|---|---|
| UNet nucleus (e.g. affable-shark) | `(1, 2, H, W)` | ch0=foreground prob, ch1=boundary prob. Use `foreground - boundary` → watershed |
| UNet softmax (e.g. conscientious-seashell) | `(1, 3, H, W)` | Softmax probabilities across 3 classes, summing to 1 per pixel. Do NOT pick the nucleus channel by lowest mean: see [HPA multi-channel models](#hpa-multi-channel-models-conscientious-seashell-loyal-parrot) below for this model's actual channel order and the correlation test that identifies it. |
| StarDist | `(1, H, W, 33)` | ch0=object probability, ch1–32=star polygon radii. Requires NMS postprocessing — do NOT threshold naively. |
| Restoration (e.g. dazzling-spider) | `(1, 1, H, W)` | Direct output; output key is `"prediction"` not `"output0"` |

### HPA multi-channel models (conscientious-seashell, loyal-parrot)

These models expect **3 channels** (not just nucleus staining):
- **Channel 0**: 405nm (DAPI/nucleus staining, normalized to [0,1])
- **Channel 1**: 488nm (ER or microtubule channel, normalized to [0,1])
- **Channel 2**: 638nm (protein of interest, normalized to [0,1])

Input shape: `(1, 3, 512, 512)` float32. Normalize each channel independently with percentile normalization (p1=1, p99=99.8). If only the DAPI channel is available, fill ch1 and ch2 with zeros — performance degrades, but the model still runs. Record this limitation in `comparison_summary.json` under `"notes"`, NOT as an annotation on the figures.

**Output channel selection** (`conscientious-seashell`): output shape is `(1, 3, H, W)` softmax probabilities:
- ch0 = background (typically high mean ≈ 0.85)
- ch1 = unused / zeros when input ch1+ch2 are zeros
- ch2 = nucleus probability (positive correlation with DAPI)

**Critical**: select the nucleus channel using `argmax(correlation_with_dapi)` — NOT `argmax(abs(correlation))`. Background (ch0) has equal absolute correlation magnitude to nucleus (ch2) but negative sign. Using abs() silently selects the background channel.

```python
# Correct nucleus channel selection for conscientious-seashell
output = ...  # shape (1, 3, H, W)
dapi_flat = ch405n.ravel()
correlations = [np.corrcoef(output[0, c].ravel(), dapi_flat)[0,1] for c in range(3)]
nucleus_ch = np.argmax(correlations)  # NOT argmax(abs(correlations))
nucleus_prob = output[0, nucleus_ch]
```

`loyal-parrot` is a **cell body** model (whole-cell segmentation), not nucleus-only. Include only if the task is whole-cell segmentation. It oversegments when used for nucleus-only tasks.

### StarDist postprocessing

StarDist output ch0 is the **object probability map** — values are typically very sparse (>99% of pixels near 0 even for images with many nuclei). Apply NMS using the 32 radii channels:

**Threshold tuning**: `prob_thresh=0.5` may miss dim or small nuclei. Use `prob_thresh=0.4` as the default — inspect the probability map distribution and lower the threshold if you see false negatives on visually clear nuclei. The `min_distance` parameter in `peak_local_max` controls over-detection; increase it (e.g. 8–12) for large nuclei.

```python
import numpy as np
from skimage.feature import peak_local_max
from skimage.draw import polygon

def stardist_nms(prob, radii, prob_thresh=0.4, nms_thresh=0.3, min_radius=5):
    H, W = prob.shape
    n_rays = radii.shape[-1]
    angles = np.linspace(0, 2*np.pi, n_rays, endpoint=False)
    lm = peak_local_max(prob, min_distance=5, threshold_abs=prob_thresh)
    if len(lm) == 0:
        return np.zeros((H, W), dtype=int)
    # Sort by score, apply greedy NMS
    order = np.argsort(-prob[lm[:, 0], lm[:, 1]])
    lm = lm[order]
    labels = np.zeros((H, W), dtype=int)
    kept = []; inst_id = 0
    for y, x in lm:
        r = np.abs(radii[y, x])
        if r.mean() < min_radius:
            continue
        poly_y = np.clip(y + r * np.sin(angles), 0, H-1)
        poly_x = np.clip(x + r * np.cos(angles), 0, W-1)
        rr, cc = polygon(poly_y, poly_x, shape=(H, W))
        if len(rr) < 20:
            continue
        cur = np.zeros((H, W), dtype=bool); cur[rr, cc] = True
        if any((np.logical_and(cur, p).sum() / (np.logical_or(cur, p).sum()+1e-6)) > nms_thresh for p in kept):
            continue
        inst_id += 1; labels[rr, cc] = inst_id; kept.append(cur)
    return labels
```

### Resolution sensitivity

StarDist models tagged `whole-slide-imaging` are trained at specific magnifications. If the detected cell radii (mean of ch1–ch32 at top-probability pixels) are much larger or smaller than actual cell sizes in your image, the model is mismatched to your resolution. Switch to a model trained at your acquisition settings.

### Domain mismatch — brightfield vs fluorescence

**Critical**: Some models tagged `nuclei` or `segmentation` are trained on H&E brightfield images, not fluorescence. In brightfield/H&E, nuclei appear **dark on a bright background**; in fluorescence, nuclei are **bright on a dark background**. Running a brightfield-trained model on fluorescence data (or vice versa) produces detections with zero overlap with actual nuclei — F1=0.

**Prevention (do this first)**: Call `get_model_documentation(model_id)` before running any model. The README describes the training domain explicitly. Exclude models with incompatible domains before running inference — this saves time and prevents misleading results.

**Fallback detection** (if documentation is None or ambiguous):
1. Check the model's test input: `inputs[0].test_tensor.source` — download it and inspect visually
2. If test input has high mean pixel values (e.g. >80 for 8-bit) across all channels → brightfield
3. If test input has low mean with bright spots → fluorescence
4. Check RDF `tags` for `"brightfield"`, `"histopathology"`, `"H&E"` → skip for fluorescence tasks
5. After inference: if probability at ground-truth nucleus centroids is all ≈ 0.000 → domain is wrong

**Input scale is NOT the cause**: StarDist models (`chatty-frog`, `fearless-crab`) internally normalize their input. Sending [0,1] vs [0,255] values produces identical outputs (correlation=1.000). The domain difference (fluorescence vs brightfield) is the actual problem.

**chatty-frog** (`whole-slide-imaging`, StarDist RGB): trained on brightfield/H&E. Do NOT use for fluorescence microscopy. Use **fearless-crab** instead for fluorescence single-channel nuclei.

### Search keyword guide for HPA images

For Human Protein Atlas fluorescence images, use these keywords in order of reliability:

| Task | Best keywords |
|---|---|
| Nucleus segmentation | `["nuclei", "segmentation"]` |
| Cell segmentation | `["cell", "segmentation", "fluorescence"]` |
| HPA-specific | `["HPA"]` or search conscientious-seashell / loyal-parrot directly |
| Denoising | `["restoration", "2D"]` (not `"denoising"` — may return 0 results) |

`conscientious-seashell` = HPA nucleus model (3-channel). `loyal-parrot` = HPA cell body model (3-channel).

## Canonical model IDs

`infer()` and the other lookup methods take a model **nickname** (the `id` field in the RDF). A few high-value defaults to short-circuit `search_models` when the user names a model family:

| User says | `model_id` | Notes |
|---|---|---|
| "Cellpose" / "cyto" | `famous-fish` | Cellpose `cyto3` base model — generalist cell segmentation. Returns `outputs[0].id == "masks"`. |
| "StarDist nuclei (fluorescence)" | `fearless-crab` | StarDist single-channel fluorescence nucleus model. See [StarDist postprocessing](#stardist-postprocessing). |
| "StarDist nuclei (brightfield / H&E)" | `chatty-frog` | StarDist RGB whole-slide-imaging model. **Do not use for fluorescence** (zero overlap, F1=0). |
| "HPA nucleus" | `conscientious-seashell` | 3-channel HPA nucleus model. See [HPA multi-channel models](#hpa-multi-channel-models-conscientious-seashell-loyal-parrot). |
| "HPA cell body" | `loyal-parrot` | 3-channel HPA whole-cell model. |
| "BBBC-style nucleus segmentation" | `affable-shark` | UNet 2-channel (foreground + boundary). |
| "Denoising / restoration" | `dazzling-spider` | Output key is `"prediction"`, not `"output0"`. |
| "Mitochondria in EM (2D)" | `territorial-cricket` | BiaPy 2D U-Net trained on **Lucchi++**. Declares a fixed `256x256` single-channel input and returns ONE sigmoid probability channel under `output0`, so it needs connected-component labelling for a count. Alternatives with the same shape and training set: `poisonous-spider` (Attention U-Net), `gleeful-skunk` (Residual U-Net), `sensible-cat` (U-NeXt V2). |

Two traps in that corner of the zoo, both measured 2026-11-26:

- **`stupendous-sheep` (2D MitoNet) is advertised and currently unusable.** It is the only
  mitochondria *instance* model, so it is the obvious first pick for a counting task, and
  `search_models` returns it. Inference fails after ~12 s with
  `ModuleNotFoundError: No module named 'empanada'` from the inference child: the runner's
  environment lacks the package. `get_model_documentation` also returns `None` for it (measured
  2026-12-01; it is one of 24 that do, and nothing in the collection returns an empty string),
  while returning full READMEs for the BiaPy models beside it.
- **The `shallow2deep` models are not standalone segmenters.** `hiding-blowfish`,
  `dazzling-crab` and `independent-shrimp` are prediction *enhancers*, and their
  `search_models` descriptions read exactly like a segmenter's.

Ten BiaPy models answer `search_models(["mitochondria"])` with the identical description
"Mitochondria segmentation for electron microscopy", and only the RDF tells 2D from 3D and
Lucchi++ from MitoEM or VNC. `search_models` returns `{"model_id": ..., "description": ...}` and
nothing else, so the axes, the declared size and the tags all need a `get_model_rdf` per
candidate.

When in doubt, call `search_models(keywords=[...])` first — these IDs are stable but the zoo evolves and fine-tuned variants of cellpose are published as their own nicknames.

## `infer()` input convention

`mr.infer(model_id, inputs)` accepts these `inputs` types (and returns a `request_id` — poll `get_infer_status`, or use `run_infer`):

| `inputs` type | Behaviour |
|---|---|
| `str` URL (`https://…/test_input_0.npy`) | Worker downloads, deserialises, runs. Use for bundled test tensors. |
| `str` file path from `get_upload_url` | **Preferred, and the only memory-safe route for a local file.** Upload the bytes to the presigned URL, then pass the returned `file_path`. The worker resolves it and spills it to disk, so the image never sits in the proxy actor's memory. Worked example below. A bare path needs no key: the worker stages it under an internal single-input sentinel that the model loader maps onto the model's one input member, so a bare path works even when that member is not called `input0` (measured against a 0.4.x model whose only input is called `input`). |
| `numpy.ndarray` | Sent over RPC, which means the decoded array is held in the proxy actor's memory for the whole call. Fine for one caller, and the wrong choice under concurrency — see the note after the example. **There is no internal reshape: shape the array the way the model declares.** A bare `(H, W)` for a model that declares four axes is REFUSED, with `Input 'input0' has 2 axes (520, 696), but the model declares 4 (batch,channel,y,x). Reshape the array to 4 axes before submitting — a singleton batch or channel axis is usually what is missing.` — measured verbatim against 2.11.26, where the input id, the shape and the axis list are the ones your own call used. For a 1-channel array against a multi-channel model the refusal names the axis, the required count and the `np.repeat` remedy. Add the leading axes yourself: `arr[None, None, ...]` for `(batch, channel, y, x)`, and pre-stack multi-channel models (HPA, RGB) to `(1, C, H, W)`. |
| `dict[str, np.ndarray \| str]` | Required for multi-input models, and a fine default for a single-input one. Key matches `rdf.inputs[i].id` (`.name` on a 0.4.x RDF). |

**Read the TAIL of a failure, not the head.** A remote error arrives as a traceback that the
transport has already truncated mid-frame, so the first lines are frame noise and the exception
type and message are at the END. Printing `repr(e)` and reading the last line is the difference
between "RemoteError:Traceback (most recent call last):" and
"ModuleNotFoundError: No module named 'empanada'".

**A multi-input model needs the dict form, and keying from the RDF is a good habit for a
single-input one too.** It is the same amount of code either way, and it makes the call say which
tensor the array is for instead of relying on there being exactly one:

```python
rdf = await mr.get_model_rdf(model_id=model_id)
first = rdf["inputs"][0]
key = first.get("id") or first.get("name")   # 0.5.x names it `id`, 0.4.x names it `name`
result = await run_infer(mr, model_id, {key: file_path})
```

**Take the input key with that `or`, not `["id"]`.** On a 0.4.x RDF the field comes back as `None`
(measured on a 0.4.1 model: `id` is `None`, `name` is `'input'`), so `rdf["inputs"][0]["id"]` hands
you `None`, and the dict you build is keyed on `None` instead of on a member the model declares.
The screening examples earlier on this page already use the same `or` for the OUTPUT key.

**`'InputTensorDescr' object has no attribute 'id'` is not your bug, and is already fixed.** It
comes from the runner, not from your call: `get_model_rdf` hands you a dict, and a dict cannot
raise it. The runner's own fit check read `.id` off an input descriptor, which a 0.4.x model does
not have. It arrived in model-runner 2.11.14 and is declined cleanly from 2.11.15 on, so seeing it
means the app you are calling is older than that, and there is nothing to change in your code.

**One error with no confirmed cause.** `block with members [] does not overlap with sample
members []` has been reported three times, so it is worth recognising, but no explanation of it is
confirmed, including the obvious one. It is **not** caused by sending a bare path for a model whose
input member is not `input0`: that exact call was run against such a model and succeeded.

One candidate was examined and ruled out, recorded so nobody spends the afternoon on it again. The
runner's 2.11.14 axes check could answer `True` for a 0.4.x model whose axes it had not read and so
route it into the wrong branch, which looks like a promising explanation. It is not reachable: in
that dispatch the separate, unguarded fit check is evaluated first and raises `AttributeError` on
the 0.4.x descriptor before the axes check is called at all, and the only branch that skips the fit
check calls neither. So on 2.11.14 a 0.4.x model raises the error above instead. The axes check is
UNGUARDED only in that one version: before 2.11.14 it did not exist and the fit check ran only for
Cellpose models, so a 0.4.x model never reached either, and from 2.11.15 both checks decline a
0.4.x descriptor rather than misreading it.

If you hit it, record the model id, the RDF format version, the app's version and the exact
`inputs` you passed.


### Uploading a local image — the full contract

Three steps, and none of the names are guessable from the signature, so copy them:

```python
import asyncio, io, numpy as np, urllib.request
from PIL import Image

# 1. ask for a slot. The kwarg is `file_type` (NOT `suffix`), and it must be one of
#    ".npy" ".png" ".tiff" ".tif" ".jpeg" ".jpg"
slot = await mr.get_upload_url(file_type=".png")
# -> {"upload_url": "https://…", "file_path": "…"}   NOTE: "upload_url", not "url"

# 2. PUT the bytes yourself — the worker does not fetch them for you.
#    urlopen is blocking, so inside app code hand it to a thread: awaiting it on the
#    event loop stalls the replica for the whole upload. run_in_executor works on
#    every supported Python; asyncio.to_thread needs 3.9.
buf = io.BytesIO()
Image.fromarray(arr.astype("uint8")).save(buf, format="PNG")

def put(url, data):
    urllib.request.urlopen(urllib.request.Request(
        url, data=data, method="PUT",
        headers={"Content-Type": "application/octet-stream"}))

await asyncio.get_event_loop().run_in_executor(
    None, put, slot["upload_url"], buf.getvalue())

# 3. infer on the RETURNED PATH, not the URL
result = await run_infer(mr, model_id, slot["file_path"])   # submit + poll
```

The slot has a **1-hour TTL**, so request it immediately before the upload rather than reusing one.

#### The same thing from the shell, with no Python

Verified end to end against the live KTH app. `jq` is not present in the worker image, so the
extraction below uses `sed` and needs nothing installed:

```bash
MR='bioimage-io/model-runner'     # the short id is callable; see § Service ID for
                                  # the per-replica form: one worker's registration

# A real input, so this block runs as it stands: the model's own test tensor.
# Note the file is test_input.npy here — NOT the test_input_0.npy some models use.
curl -fsSL -o cell.npy \
  "https://hypha.aicell.io/bioimage-io/artifacts/idealistic-eagle/files/test_input.npy"

SLOT=$(bioengine call "$MR" get_upload_url --args '{"file_type": ".npy"}' --json)
URL=$(printf '%s' "$SLOT" | sed -n 's/.*"upload_url": "\([^"]*\)".*/\1/p')
FP=$(printf  '%s' "$SLOT" | sed -n 's/.*"file_path": "\([^"]*\)".*/\1/p')

curl -fsS -X PUT --data-binary @cell.npy "$URL"     # the worker does not fetch it for you

RID=$(bioengine call "$MR" infer \
        --args "{\"model_id\": \"idealistic-eagle\", \"inputs\": \"$FP\",
                 \"return_download_url\": true}" --json | tr -d '"[] ')

# POLL. `infer` is asynchronous and the CLI does not poll for you, so a single
# read lands on `model_download`, leaves $RES empty, and the curl below then
# fails with exit 3 and a `--compressed` hint that has nothing to do with it.
for i in $(seq 1 60); do
  ST=$(bioengine call "$MR" get_infer_status --args "{\"request_id\": \"$RID\"}" --json)
  STATE=$(printf '%s' "$ST" | sed -n 's/.*"state": *"\([a-z_]*\)".*/\1/p')
  echo "poll $i: $STATE"
  case "$STATE" in completed|failed|cancelled) break;; esac
  sleep 5
done

# the result is a presigned .npy URL; --compressed is REQUIRED (see below)
RES=$(printf '%s' "$ST" | sed -n 's/.*"labels": *"\([^"]*\)".*/\1/p')
curl -s --compressed -o result.npy "$RES"
```

Measured verbatim against production on app 2.11.25, **with no token** — 7 polls,
`model_download → running → completed`, `result.npy` at `(1, 1, 256, 256)` float32.

⚠ **An expired token in your environment breaks this and does not look like it.** With a stale
`HYPHA_TOKEN` exported, every `bioengine call` above fails with `Authentication error: Signature
verification failed` and the hint `Check the service ID and make sure the service is running` —
which points at the service rather than at your shell. These calls need no credential at all, so
if you see that error, `unset HYPHA_TOKEN` first.

**Two things here will cost you an hour if you skip them.** Quote `"$RES"` — a presigned URL is
full of `&`, and an unquoted one is split by the shell into a truncated URL that S3 answers with a
403 `AccessDenied` document. And pass `--compressed`: the object is served `Content-Encoding: gzip`,
so a plain `curl` writes the **1887-byte gzip body** instead of the array, and `np.load` then fails
with `Cannot load file containing pickled data` — an error that names the wrong cause entirely.
Measured on the live app:

```
curl --compressed -o result.npy "$RES"   -> 1,048,704 bytes, magic \x93NUMPY, np.load OK (1,1,512,512)
curl              -o result.npy "$RES"   ->     1,887 bytes, gzip blob, np.load raises
```

Note also that `curl -w '%{size_download}'` reports the **wire** size, 1887, in both cases — so a
size check on that number cannot tell a good fetch from a bad one. **Assert on the magic bytes of
the file you wrote, not on any size:**

```bash
head -c6 result.npy | grep -q NUMPY || { echo "not an npy — did you forget --compressed?"; exit 1; }
```

Sizes are the wrong thing to pin. 1887 is the gzipped body and 1,048,704 the array *today*; if the
endpoint ever stops serving `Content-Encoding: gzip` the wire size becomes the larger number and any
check written against either literal breaks. The magic survives both.

`infer` returns the id alone, so poll `get_infer_status` until `state` is `completed`, `failed` or
`cancelled`. **Do not size a timeout from a quoted latency.** A warm replica can answer in about
five seconds, and the same model on the same image has been measured at 55 s cold, 106 to 170 s
mid-session, and 350 to 490 s with several clients active. The number moves with queue load, which
you cannot see, so a deadline set from the happy case kills healthy jobs. Quoting note: the `--args` value is JSON
inside a shell string, so the inner quotes have to be escaped as above; a single-quoted `--args`
cannot interpolate `$FP`.


**Why this path rather than passing the array.** `infer()` resolves URL and uploaded-path inputs and spills them to disk under `$HOME/.model-runner-inference/<request_id>/input/`, so a large image does not occupy RAM during the queue-and-download wait. An `np.ndarray` sent over RPC is instead held decoded in the ProxyDeployment actor for the lifetime of the call, and that actor admits a bounded number of concurrent requests precisely because a queued caller keeps its payload resident. Under concurrency the array path is what turns a busy app into a memory problem; the upload path is not. If you are writing a client that many people will run at once, use the upload path.

**A model whose OUTPUT extent is fixed is refused BEFORE the job is created, from model-runner
2.11.16.** This one is worth reading even if you never hit it, because of what it replaced. A model
may declare a fixed output spatial extent, and such a model cannot return more than that extent
however large the input. Before 2.11.16 the server tiled the input, predicted every block, and then
wrote them all into an output canvas sized from the declared output, so **all but one tile was
discarded and the call reported success**: a silently cropped result that looks like a complete one.

**What your exception actually contains.** Measured 2026-12-01 against `kind-badger` (declared output
`masks.y=512`, `masks.x=512`) with a `(1, 1, 1024, 1024)` input: HTTP **400**, and

```
ValueError: This model's output 'masks' is declared at a fixed y=512, so it cannot return more than
512 along that axis — but the input supplies 1024. The server would predict the whole image in tiles
and then return only one 512-wide piece of it, reporting success. Submit tiles of 512 — the model's
own declared input size — and assemble the results yourself, so they cover what you sent.
```

It begins at `This model's output`. **The `⛔ Refusing inference for … before queueing:` prefix is a
SERVER log line and is not in your exception**, so do not grep your error for it.

**It costs no queue slot.** The refusal is raised before the job is created: measured, `get_load` was
`0.0` before and `0.0` after, and no `request_id` came back. So this is cheap to provoke deliberately
while you work out a model's admissible sizes.

**Which refusal you get depends on the path.** For a non-Cellpose model the input-FIT check runs
first, so a 1024 input to a fixed-input model gets the fit refusal instead; the output refusal is
reached on the blocked path, meaning a Cellpose RDF or a call that sets
`default_blocksize_parameter`. The measurement above set it to `1` for exactly that reason.

**Do what the message says**: tile to the model's declared input size and assemble client-side,
rather than sending the whole image and trusting the output.

> ⚠️ **When the pre-check cannot read the RDF, the job is queued UNCHECKED — and from
> model-runner 2.11.26 you are told so.** Both pre-checks (the input FIT check and the output
> extent check above) read one RDF, and that read fails **open** by design: a pre-check that
> refused on a guess would reject work the model would have accepted. The job is queued exactly
> as before. What changed in 2.11.26 is the **silence** — the read is now retried once (5.0 s,
> then 1.5 s; worst case about 6.5 s), and if *both* attempts fail, `get_infer_status` carries a
> top-level **`checks_skipped`**. See [`get_infer_status`](references/api_reference.md#get_infer_status)
> for the field. Before 2.11.26 there was no field, no warning and no error to detect it by.
>
> **An ABSENT `checks_skipped` means the RDF was READ. It does not mean both checks ran.** Each
> pre-check also declines, quietly and by design, on shapes it cannot judge: the input-fit check
> is not run when the request routes through blocked prediction (an explicit
> `default_blocksize_parameter`, or a Cellpose model), and the output-extent check passes any
> model that does not have exactly one input. So the rule above still stands: whenever a model's
> output extent is fixed, tile to the declared input size **regardless of whether a refusal
> arrives**. Cellpose models are the exception: send them the whole image (next paragraph), and
> tile only if this output refusal actually names them.

**Shape is not negotiable, and a wrong shape does not fail cleanly.** A model declaring a fixed input size accepts that size only — there is no resize anywhere in the runner. **Cellpose models are the exception: send the whole image.** Cellpose-SAM (`idealistic-eagle`) declares `[batch, channel(3), y=256, x=256]`, but the runner routes Cellpose models through blocked prediction and tiles them itself. Measured 2026-12-14: a whole 700x1100 three-channel frame returned `(1, 1, 700, 1100)` labels in 17.6 to 32 s, one request per frame. (An earlier measurement recorded 512x512 and 640x480 inputs hanging. The whole-frame runs above are newer; if a whole image hangs, check `get_status()["queue"]` before blaming the shape.) Tiling a Cellpose input to 256x256 yourself multiplies the requests (about 24 per 700x1100 frame) for no gain. Read `rdf["inputs"][0]["axes"]` and conform to it before sending, and treat "no response" as a probable shape mismatch rather than a slow model.

**Channel count is checked too, and grayscale is the common way to trip it.** Cellpose-SAM
(`idealistic-eagle`) declares three channels, so a single-channel image is refused before inference
starts — measured in production, a 1-channel array fails in ~3 s while the same pixels as 3 channels
complete in ~32 s. A real workshop participant hit this with an 807x696 grayscale micrograph, and
most microscopy is single-channel, so expect it.

```python
rdf = await mr.get_model_rdf(model_id=model_id)
ch = next((a for a in rdf["inputs"][0]["axes"] if a.get("type") == "channel"), None)
need = len(ch.get("channel_names") or []) if ch else None     # 3 for Cellpose-SAM
```

**The remedy is yours to choose, and it is not free.** Stacking one channel into three lets the model
run, but the extra channels are *invented*: the mask you get back was computed partly on data you did
not supply. For a model whose channels carry no declared meaning — Cellpose-SAM's are named
`channel0/1/2` — two obvious fabrications (repeat the channel; put it in channel 0 and zero the rest)
agree to 0.9997 per pixel on the same image, so neither is obviously better than the other. That
agreement says they are *similarly* wrong, not that either is faithful. Decide deliberately, and
record which you used alongside the result:

```python
arr3 = np.repeat(arr1, 3, axis=channel_axis)     # explicit, and worth noting in your provenance
```

If your single channel means something specific — one stain, one wavelength — a model that wants
three is arguably the wrong model for it, and that is worth knowing before the mask informs a
measurement.

Once resolved, the `result` (from `get_infer_status` / `run_infer`) is a `dict` keyed by the RDF's `outputs[i].id` (e.g. `"masks"`, `"prediction"`, `"output0"` — model-dependent). Always read the key from the RDF; do **not** hard-code `"output0"`:

```python
rdf = await mr.get_model_rdf(model_id=model_id)
out_key = rdf["outputs"][0]["id"]
result = await run_infer(mr, model_id, image)   # submit + poll; see § Async job API
masks = np.asarray(result[out_key])
```

## Per-request pre/postprocessing overrides

Since **model-runner 2.0.0**, `infer()` takes two optional dicts that patch the model's declared
processing ops for that one call, shaped `{op_id: {kwarg: value}}`:

| Argument | Effect |
|---|---|
| `preprocessing={"scale_range": {"min_percentile": 1.0, "max_percentile": 99.0}}` | Patch the kwargs of a declared preprocessing op. |
| `postprocessing={"cellpose_flow_dynamics": {"flow_threshold": 0.4, "cellprob_threshold": 0.0, "min_size": 15}}` | Patch a declared postprocessing op. |
| `postprocessing={"cellpose_flow_dynamics": None}` | **Drop** the op — returns the model's raw output, here the Cellpose flow field instead of instance masks. |

Rules that bite:

- The overrides are applied to an **in-memory copy of the RDF**. The published artifact is never modified, and nothing leaks into the next request.
- **An op id the model does not declare is an error**, not a no-op. Read `rdf["outputs"][i]["postprocessing"]` before guessing an id.
- A *changed override set* reloads the resident pipeline, so alternating override sets on a hot model costs a reload each time. Keep one set per screening pass.
- Dropping the instance-segmentation step changes the **shape** of the result, not its key: the output member keeps its RDF id (e.g. `labels`), it just now carries the raw head.
- `postprocessing={"microsam_watershed": ...}` is the one **extra key that is not a declared op** — it configures the micro-SAM instance-segmentation watershed, and setting it to `None` returns the AIS distance maps.

```python
# Instance masks with a looser flow threshold
masks = await run_infer(
    mr, model_id, image,
    postprocessing={"cellpose_flow_dynamics": {"flow_threshold": 0.6}},
)

# Raw flow field — do the flow dynamics yourself (or on a second call)
flows = await run_infer(
    mr, model_id, image,
    postprocessing={"cellpose_flow_dynamics": None},
)
```

In practice the Cellpose-3 zoo models declare no processing ops at all, so there is nothing to override for them.

#### Three-channel Cellpose outputs, and why the channel order depends on the model

Some Cellpose models hand you Cellpose's raw maps rather than instance masks, as three channels. **The order is not the same for all of them, so read the RDF before you slice.** Two disjoint groups, measured 2026-12-01 across all 168 models `search_models` returns:

**Group 1, the six BiaPy re-implementations: the probability is channel 0, and the RDF says so.** `passionate-rhino`, `nice-flamingo`, `upbeat-angelfish` (single-channel) and `playful-scorpion`, `powerful-sloth`, `forceful-squid` (up to 3 channels) declare `channel_names: ["F", "Gv", "Gh"]` on their output channel axis, with `representation: F+Gv+Gh`. Their RDF description spells out the meaning: *"'F' (cell probability, after a sigmoid), 'Gv' and 'Gh' (vertical and horizontal flows, x5)"*.

| channel | name | what it is | threshold |
|---|---|---|---|
| 0 | `F` | cell probability, **already through a sigmoid**, so in `[0, 1]` | `0.5` |
| 1 | `Gv` | vertical flow, scaled **x5** | not a mask |
| 2 | `Gh` | horizontal flow, scaled **x5** | not a mask |

These need no `postprocessing` override at all. Raw maps are simply what they return, and Cellpose's flow-following post-processing is what turns them into instances, as BiaPy does when consuming them.

**Group 2, the four models that declare a `cellpose_flow_dynamics` op: dropping the op puts the probability LAST.** Only `idealistic-eagle`, `famous-sheep`, `passionate-bug` and `sneaky-panda` declare that op, so they are the only models the override in the table above applies to. Measured against `idealistic-eagle`, one job, a single centred Gaussian blob on a 256x256x3 input, output `(1, 3, 256, 256)` float32:

| channel | what it is | measured range | how it was identified |
|---|---|---|---|
| 0 | flow along **y** | -1.14 to 1.39, mean 0.003 | top and bottom half-means differ (0.011 vs -0.005), left and right equal to three decimals |
| 1 | flow along **x** | -1.37 to 1.30, mean 0.002 | the mirror image: left and right differ (0.010 vs -0.006), top and bottom equal |
| 2 | **cell probability**, as **logits** | -11.24 to 1.40, mean -9.41 | symmetric along both axes, and the only channel not centred on zero |

Here the probability is channel 2 and it is a **logit, not a probability**, so threshold it at `0.0` and not at `0.5`. That is also why `cellprob_threshold` defaults to `0.0`. Only `idealistic-eagle` was run; the other three are grouped with it because they declare the same op, which is not the same as having been measured.

**So the two groups are opposites, and guessing is how you get a bad mask.** Slice channel 0 on a group-2 model, or channel 2 on a group-1 model, and you get a signed flow field with mean near zero, which thresholds to roughly half the image and reads as a catastrophically bad segmentation rather than as the wrong channel. Read `rdf["outputs"][0]["axes"]` first: a `channel_names` of `["F","Gv","Gh"]` is group 1, and the F-first order is then declared rather than inferred.

The blob was used so that neither group's identification rests on reading value ranges: each flow channel is antisymmetric along its own axis and flat along the other, which separates the two flows from each other and from the probability head.

**The Cellpose-3 zoo models are in neither group, and they do not all return the same thing.** They declare no ops, so there is nothing to drop, and what you get back is whatever their RDF names. Measured live 2026-12-01:

- `famous-fish`, `happy-elephant`, `merry-gorilla` and `thoughtful-chipmunk` declare a single `masks` output, so for these there is nothing to slice.
- **`philosophical-panda` is a third raw-maps case and belongs to neither group above.** It declares `flow` with `channel_names: ["flow1", "flow2", "flow3"]`, plus a 256-feature `style` output and `downsampled_0` to `downsampled_3`. It has **no `masks` output at all**, so it hands you the raw Cellpose head and leaves the flow-dynamics step to you. **What `flow1`, `flow2` and `flow3` mean in that order is NOT measured**, here or anywhere else in this skill. Do not assume it matches either group above: the two groups are already opposites of each other, so a third naming scheme is as likely to be a third order. Measure it before you rely on it.

## Deploying and updating the model-runner app

You only need this section if you're **bringing model-runner up on a new worker** (e.g. running BioEngine in your own workspace). For everyday inference, point at an already-deployed model-runner using the discovery recipe above — no deploy step needed.

### Deploy an already-published artifact (most common — operators)

If `bioimage-io/model-runner` exists in the artifact manager and you just want to run it on your worker, use the worker's `deploy_app` RPC. No local clone of the app source is required:

```python
from hypha_rpc import connect_to_server

s = await connect_to_server({"server_url": "https://hypha.aicell.io",
                             "token": admin_token})
my_workspace = s.config.workspace      # the workspace admin_token is bound to; passing
                                       # "workspace" for any other one is refused at connect
# Resolve it rather than using f"{my_workspace}/bioengine-worker". That short
# form asks for a service called `bioengine-worker` on ANY client in the
# workspace, so it works only while yours holds exactly one worker and fails
# the day a second is registered, with no change on your side. Nothing
# guarantees one worker per workspace, so do not rely on it.
#
# The match string has to name YOUR worker's client-id stem, not the service
# name: every worker id ends in `:bioengine-worker`, so passing that matches
# them all and `worker_service_id` refuses, listing the candidates. Read the
# stem off the worker's own startup log, or off an HTTP listing of the
# workspace.
worker = await s.get_service(worker_service_id(my_workspace, "<your-worker-client-id-stem>"))

result = await worker.deploy_app(
    artifact_id="bioimage-io/model-runner",
    application_id="model-runner",            # stable app id ⇒ stable service id
    hypha_token=admin_token,                  # required: model-runner registers Hypha services internally
    # version="1.2.3",                        # optional pin. Omitting it does NOT mean "latest" when
    #                                         # this application_id is already running: see
    #                                         # references/history.md § Which version you get.
)
# 0.16.29+ returns a mapping, earlier workers a bare string. See
# references/history.md § What `deploy_app` returns.
app_id = result if isinstance(result, str) else result["application_id"]

```

Or via the CLI:

```bash
export BIOENGINE_WORKER_SERVICE_ID=<my-workspace>/bioengine-worker
bioengine apps run bioimage-io/model-runner --app-id model-runner --hypha-token $HYPHA_TOKEN
```

The `application_id` **must** be passed for any kind of update — omitting it always spawns a brand-new random instance. See [history.md § 3. Deploy an existing app](../../references/history.md#3-deploy-an-existing-app) for the full rationale.

> **`hypha_token` trap on cross-worker deploys.** When `application_id` matches an existing running instance on a worker, `deploy_app` silently reuses the previously stored token if `--hypha-token` is omitted. So a redeploy on a worker that already has `model-runner` running will "succeed" without it — while the same call on a worker without a prior instance fails inside the actor (model-runner registers Hypha services in `__init__`, so it dies hard without `HYPHA_TOKEN`). Always pass it.

### Develop and publish a new model-runner version (app authors)

This is the path used by maintainers of the `bioimage-io/model-runner` artifact itself — it requires a local clone of `aicell-lab/bioengine` and write access to the `bioimage-io` workspace:

```bash
export BIOENGINE_WORKER_SERVICE_ID=bioimage-io/bioengine-worker
bioengine apps deploy ./apps/model-runner/ \
  --app-id model-runner \
  --hypha-token $HYPHA_TOKEN
```

`bioengine apps deploy` uploads the local directory as a new artifact version AND deploys it in one step. When updating an existing deployment, the new version automatically inherits all env vars and init args/kwargs from the previous app — do **not** pass `--env` again unless intentionally rotating a secret:

```bash
bioengine apps upload ./apps/model-runner/
bioengine apps run bioimage-io/model-runner --app-id model-runner
# HYPHA_TOKEN and all other env vars are carried over automatically
```

## References

- Full API endpoint docs and examples: [references/api_reference.md](references/api_reference.md)
- RDF format spec (0.4.x vs 0.5.x axes, output keys): [references/rdf_format.md](references/rdf_format.md)
- Task/modality keyword presets: [assets/search_keywords.yaml](assets/search_keywords.yaml)
- CLI source and advanced usage: [references/cli_reference.md](references/cli_reference.md)
