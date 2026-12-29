# Troubleshooting, keyed by error text

**Grep this file for the error text or symptom you just saw; do not read it end to end.**
Each entry gives the cause, one fix, and where needed a pointer to the file with the detail.
Example: `curl -sSL https://bioimage.io/skills/bioengine/references/troubleshooting.md | grep -n -A4 'FieldInfo'`

## Install and local checks

### `ERROR: Package 'bioengine' requires a different Python: 3.10.14 not in '>=3.11'`
The CLI and every app need Python 3.11 or newer. Create the environment with 3.11+ and reinstall.

### `ModuleNotFoundError: No module named 'pydantic'` when importing your app locally
`bioengine[cli]` ships no pydantic. `pip install pydantic` in the CLI environment if you author an app.

### `ModuleNotFoundError: No module named 'ray'` / `cannot import name 'serve' from 'ray'` on `import your_app`
`@bioengine.app` imports `ray.serve` when it runs, and a `[cli]` environment has no Ray, so a decorated module cannot be imported locally. This is the expected end of the local check: it means the decorator arguments were accepted. If Ray is installed (a worker environment), the import simply succeeds, and that is a pass too. Put the logic in a plain module that imports nothing from `bioengine` and test that (`assets/app-template/core.py` shows the split).

### `TypeError: app() got an unexpected keyword argument 'num_gpus'`
A real decorator bug, caught locally by `python -c "import app"`. `num_gpus` is not accepted: request GPU memory with `gpu_memory_mb=<MB>` (`-1` for a whole GPU) and omit it for CPU-only. `gpu_memory_mb=0` is rejected.

### The CLI talks to the wrong server / ignores `HYPHA_SERVER_URL`
The CLI reads `BIOENGINE_SERVER_URL` (default `https://hypha.aicell.io`), not `HYPHA_SERVER_URL`. `export BIOENGINE_SERVER_URL="$HYPHA_SERVER_URL"`.

### A reference page reads as a summary, with code blocks missing
It was fetched with WebFetch, which returns an AI digest. Fetch the raw file with `curl -sSL <url>`.

## Upload and versions

### `must be strictly greater` on upload
Every upload needs a `manifest.yaml` `version` strictly greater (PEP 440) than every version the artifact id already has. Bump `version`. If the id belongs to someone else's app, change `id` instead. `bioengine apps validate` does not check this: it never contacts the workspace.

### `ValueError: No files to upload from ...: git ignores every file in it.`
The app directory sits under a path your git ignores, so the packer packs nothing. Move the app to a tracked path or outside the repository. `git check-ignore -v <path>` names the rule.

### `RuntimeError: Failed to create/update artifact: No manifest file found in files list. Expected 'manifest.yaml'`
The same cause as above, reported by an older local `bioengine` that sent an empty file list. The manifest is fine. Move the app out of the ignored path, or upgrade `bioengine`.

### `Not packing '<file>': git ignores it` / the first replica fails with `FileNotFoundError` on an asset
A git-ignored file (a `*.pt` rule is the usual one) is left out of the upload while the rest succeeds, and the committed version is immutable. Un-ignore the asset, bump `version`, upload again.

### A `.gitignore` beside the app has no effect
Git filtering applies only inside a git work tree. Outside one, a `.gitignore` is inert and the files it names are published (`.git` and `__pycache__` are always skipped). Never put a credential in the app directory: a committed version cannot be withdrawn, only superseded, so revoke any token that went up.

### `apps deploy` printed no `Uploading…` line
It still uploaded. Check the artifact version, not the console output.

### `Version '<v>' of '<artifact>' is currently deployed as application '<app>'. Stop it first with stop_app().`
You are deleting a version. Leave it in place instead: a delete moves the later versions onto other versions' files, and the next upload can contain the deleted version's files ([amun-ai/hypha#1072](https://github.com/amun-ai/hypha/issues/1072)). `scripts/upload_app.py` publishes a release without deleting anything.

### A released version serves a dev bundle, or files you removed
A version of this artifact was deleted at some point. The released version cannot be repaired. Raise `version` and publish again with `scripts/upload_app.py --release`, which compares the stored files with your folder and exits 1 while they differ. One new version may not be enough: every deleted version can put its files into one later upload. Repeat until the script accepts the release. Delete no version.

## Deploy and resources

### Omitting `--app-id` created a second, randomly named instance
`bioengine apps run <artifact>` without `--app-id` always creates a new instance. To update, find the id with `bioengine apps status` and pass `--app-id <running-id>`.

### A redeploy came back on the old code (`version`, `running_version`, `version_verified` all stale, `status: RUNNING`)
`bioengine apps deploy` on an already-running app-id does not reliably roll the replica forward. Upload with `deploy`, then move the instance: `bioengine apps run <app> --app-id <app> --version <new>`. Confirm by calling the method and seeing the change; `status: RUNNING` and `version_verified` are not evidence.

### `deploy_app` returned `version_source: "inherited"`
The application_id was already running, so omitting `version` kept the version it was on. Pass `version=` explicitly, or require `version_source == "latest"`. With an explicit `version`, `version_source` is always `requested` and proves nothing: a version that cannot be served raises instead, so wrap the call in `try`/`except`.

### `ModuleNotFoundError` at import inside the replica
Add the package to `pip=[...]` on `@bioengine.app` and import third-party packages inside methods, not at module top level. `pip=[...]` resolves against the replica's Python 3.11, so pin versions that have 3.11 wheels.

### `DEPLOY_FAILED` / `UNHEALTHY` with a generic message (`The deployments ['X'] are UNHEALTHY.`)
The real error (pip, runtime_env, import) is in `deployments[<name>].message` of `bioengine apps status <id> --json`. For a crashed replica use `bioengine apps logs <id>` and read `death_cause`.

### `RuntimeError: HYPHA_TOKEN environment variable is not set.` (in `deployments[<name>].message`)
The app calls back into Hypha and was deployed without a token. Deploy with `--hypha-token same` (CLI 0.16.204 or newer, gives it the token of the command) or `hypha_token=` (Python). The CLI gives a new app no token by itself since 0.16.204. Always pass it: a redeploy over a running instance silently reuses the previous token, so the same command fails on a worker without a prior instance.

### The app ignores `--env HYPHA_TOKEN=...`
The `hypha_token` parameter overwrites an env-supplied `HYPHA_TOKEN`. Use `--hypha-token`.

### `pydantic-core` version mismatch at deploy / `'FieldInfo' object has no attribute 'exclude_if'`
An explicit `pydantic` pin in the app resolves to a different `pydantic-core` than the driver. Remove the pin (BioEngine injects the driver's pydantic), or pin the driver's exact version. See [manifest_reference.md § Pydantic compatibility](manifest_reference.md#pydantic-compatibility-important).

### `PydanticUserError: '<method>' is not fully defined; you should define 'Optional', then call '<method>.model_rebuild()'`
Delete `from __future__ import annotations` from every module that holds a `@bioengine.method`. Under it, annotations are strings that the schema builder resolves without your module's globals.

### `KeyError: getpwuid(): uid not found` when importing `torch`
`torch._dynamo` calls `getpass.getuser()` at import. Before importing torch, at the top of the module: `os.environ.setdefault("USER", "bioengine")` and the same for `LOGNAME`.

### Mutable `Field([...])` default crashes at startup
Use `Field(None)` and assign the default inside the method.

### Composition runtime not injected
Wiring is the import plus the type hint: `from runtime_a import RuntimeA` and annotate the `__init__` parameter `runtime_a: RuntimeA`. There is no `deployments:` list to match. Entry deployments take `num_cpus=0` and no `gpu_memory_mb`. See [app_templates.md § Composition app template](app_templates.md#composition-app-template).

### `ValueError: Insufficient resources for application '<id>'` (request dict printed)
The CPU or RAM request does not fit any single node; no app was created, so there is nothing to poll. The message does not name which resource was short: change one of `num_cpus` / `memory_mb` / `gpu_memory_mb` at a time and re-read `bioengine cluster status`. On top of `memory_mb` the app's proxy reserves 0.5 GiB (`deploy_app(proxy_memory_in_gb=...)`), so leave room under the node's `total_memory`.

### `Insufficient resources` right after `bioengine apps stop`
Stopping does not free VRAM at once, and the stop's wait covers the application, not its memory. Poll `bioengine cluster status` until the resource is back, then redeploy.

### App stuck in `DEPLOYING` for minutes with no error
Usually a request no node can place: a VRAM over-request queues rather than fails. Give every wait loop a deadline (3 minutes for a warm image), then read `deployments.<name>.unschedulable` and `placement_shortfall` (live, compared against each node's total capacity) and `resource_shortfall` (deploy-time, compared against free capacity, can be `null`).
- `unschedulable: true` with a shortfall larger than your biggest node: lower the request.
- `unschedulable: true` with `largest_node: 0`: a worker is present that advertises no `VRAM_MB`; lowering `gpu_memory_mb` cannot fix it.
- `false` with an empty shortfall: contention, a node still joining, or a reading taken before Ray Serve reported; wait, then read again.
On a SLURM worker a pending deploy is the normal cold start: read [hpc_apps.md](hpc_apps.md) before putting a deadline on it. Size from `bioengine cluster status`: a replica must fit one node.

### Status message: `This may never resolve on its own -- it needs a node that fits or a smaller request. Do not call deploy_app again`
No node can hold the request. Take it literally: lower the request or add a node, and do not call `deploy_app` again (that starts a second deployment).

### `Assuming Ray autoscaling is available.` in the worker log / app stays `NOT_STARTED`
On an external cluster an over-request is never refused; the worker waits for autoscaling. If no bigger node arrives the app stays `NOT_STARTED` for ever. Lower the request.

## GPU

### GPU utilisation reads 0 % during a call that ran
NVML averages over about 1 s, so a short call is invisible. Assert on the tensors instead: `next(model.parameters()).is_cuda` and `out.device.type == "cuda"`.

### `torch.cuda.is_available()` is `True` but the model runs on CPU
It answers for the host, not your model. Use the tensor assertions above.

### First request far slower than later ones, weights already loaded
CUDA context and kernel autotuning. Run one throwaway forward pass at a realistic input shape in `@bioengine.async_init`.

### The replica uses more VRAM than `gpu_memory_mb`, or co-tenants OOM
`gpu_memory_mb` is a scheduling reservation, not a cap. Measure the real peak and request that plus headroom. See [model_serving.md § GPU allocation strategies](model_serving.md#gpu-allocation-strategies).

### `application_resources.num_gpus: 0`, `used_gpu: 0.01`, or `used_gpu_memory` that matches nothing
These reported GPU numbers are unreliable. Use the tensor assertions, or `nvidia-smi` on the node.

### `nvml_compute_processes` PIDs match nothing you can see
They are host PIDs; the container's `os.getpid()` is in another namespace. Do not match on them.

### GPU out of memory under concurrent jobs: `torch.OutOfMemoryError` / `Failed to unpickle serialized exception`
Transient on a shared GPU. Retry with a wait. The retry loop: [model-runner.md § Inference retry on OOM](../apps/model-runner/model-runner.md#inference-retry-on-oom) (fetch that section only).

## Status, logs and service ids

### Which states there are
- App (`status`): `NOT_STARTED`, `DEPLOYING`, `RUNNING`, `DEPLOY_FAILED`, `UNHEALTHY`, `DELETING`, `NOT_RUNNING` (stopped, never deployed, or a mistyped id) and `STATUS_UNAVAILABLE` (below).
- Each deployment inside it: `UPDATING` (starting or being replaced, not an error), `HEALTHY`, `UNHEALTHY`, `DEPLOY_FAILED`, `UPSCALING`, `DOWNSCALING`.

### `STATUS_UNAVAILABLE`
The worker could not read that one app. It says nothing about the app's health. The entry has only `status` and `message`: read `message` for the reason. Re-reading the app alone returns the same entry. Check `status` before indexing into an entry.

### `KeyError: 'service_ids'` or `KeyError: 'deployments'` from a `get_app_status` reply
The entry is `STATUS_UNAVAILABLE` (above). Check `status` first; do not hide it with `.get("service_ids", {})`, which turns "unknown" into "no services".

### Every app comes back `STATUS_UNAVAILABLE`
One worker-level stall, not many broken apps. Check the worker's logs and the Ray head.

### The whole `get_app_status` call hangs
An older worker reads every app with no per-app bound. Pass `application_ids=[...]`, or upgrade the worker.

### `AssertionError: Service ID must be a string.` right after a (re)deploy
`websocket_service_id` is still `null` while `status` already reads `RUNNING`. Poll until `service_ids.websocket_service_id` is non-empty, not until `RUNNING`. A null id with `service_registered: false` can also mean Hypha lost the registration; keep polling, the worker asks the app to register again.

### `AssertionError: Multiple services found for <workspace>/*:<name>`
`<workspace>/<name>` matches that service on any client, and two are registered. Pass the full id `<workspace>/<client-id>:<name>` from `get_app_status` or `get_status`. Do not use `connect_service()` to clear it: it picks the first match. See [service_ids.md § Multiple services found](service_ids.md#multiple-services-found-what-the-short-form-actually-asks-for).

### `KeyError: Service not found`
The id names nothing registered. Re-resolve it from `bioengine apps status <id> --json` → `service_ids`.

### `Target peer ... is not connected`
The sub-client it names is gone, usually a replaced replica. Re-resolve through `get_app_status` and retry with a bounded wait; the id may come back the same and recover.

### `list_services({"type": "bioengine-apps"})` returns nothing
The type is singular: `bioengine-app` (workers are `bioengine-worker`). To list one worker's apps, prefer `worker.get_app_status(None)`.

### `get_app_status` returned a dict when you expected one app
It is always keyed by app id. Index it: `status[app_id]`.

### `apps status --json` fails to parse while `DEPLOYING`
Pip output leaks control characters into `message`/`logs`. Parse with `json.loads(text, strict=False)`.

### Frontend URL missing from `bioengine apps status`
Read `static_site_url` from `bioengine apps status <id> --json`.

### `running_version` never advances after a redeploy
Expected when only `frontend/` changed: the replica restarts (about 10 to 15 s unavailable) but keeps its version. Verify the frontend by fetching `static_site_url`. Ship the backend change and confirm it before frontend code that depends on it.

### `running_version` is `null` on a healthy app
No entry replica identity is recorded yet, or the proxy could not be read. Not an error; read again.

### Your own log lines are missing from `apps logs` / `apps status --logs`
`bioengine.logger` and stdlib `logging` lines below WARNING are dropped by default. Use `print(..., file=sys.stderr, flush=True)`, or attach a `logging.StreamHandler(sys.stderr)` to `bioengine.logger` once at module level and log at WARNING. Print one line you know runs before trusting an empty log.

### `bioengine apps logs` shows nothing for a crashed replica / `death_cause`
`apps logs` asks for the dead replica; `apps status` does not. Read `death_cause` (`reason`, `message`) on the dead replica's entry.

### `logs`, `deliberately_stopped_replicas` or `death_causes_unavailable` missing from the reply
A caller who is not a worker admin and not named EXPLICITLY in the app's `authorized_users` gets a public view without them. A `"*"` entry does not count: it lets anyone call the app, not read its logs. Absent means withheld, not empty.

### `AttributeError: 'str' object has no attribute 'get'` while walking `logs`
`{"error": "<message>"}` replaces the whole `logs` map. Guard with `isinstance(rec, dict)`.

### Log timestamps disagree with the clock (negative ages)
They are in the zone named by the record's `timezone` (e.g. `CET`), not UTC, and `timezone` can be absent. Apply it when present; do not default it to UTC.

### `--logs 40` returned hundreds of lines
`--logs N` is per replica per stream, a hint, not a total. Slice on your side.

### `--logs -1` returned only the startup banner
On a worker older than 0.16.166, `-1` reads about the first 64 KiB, and a large finite N is cut the same way (it loses the recent end). Keep tails to a few hundred lines there.

### `delete_app` returned `None` / app still listed as `NOT_RUNNING`
`None` is success. Confirm with `bioengine apps list` (artifact gone) or `apps status <id>`; `NOT_RUNNING` there means gone.

### App vanished after a worker restart
Artifacts persist, deployments do not. Redeploy with the same `application_id`, or start the worker with `--startup-applications '{"artifact_id": "...", "application_id": "..."}'`.

## Calling an app

### `Error: Got unexpected extra arguments` from `bioengine call`
A bare `key=value` is not accepted. Pass `--arg key=value` (repeatable) or `--args '<json>'`.

### `ModuleNotFoundError: No module named 'torch'` on the client
The app returned a third-party type, e.g. `torch.__version__` (a `str` subclass), a numpy scalar, a `Path`, an `Enum`, a pydantic model or a `datetime`. Coerce at the return statement: `str()`, `float()`, `int()`, `.tolist()`, `.value`, `.model_dump()`, `.isoformat()`. Test leaves with `type(o) is str`, not `isinstance`. Containers the client receives are `ObjectProxy` (a `dict` subclass), so check those with `isinstance(o, dict)`.

### numpy array over RPC error
Return `arr.tolist()`. Calls between composed deployments inside one app may pass numpy directly.

### `TimeoutError: Method call timed out`
The client's 30 s timer is an idle timer that the callee resets by heartbeat. Read the service id in the message: it names the hop whose timer fired. If it is another service your app called, apply this rule to that service and use its submit-and-poll API. For a plain service you registered yourself, keep its event loop free (`async def`, or `run_in_executor` for blocking work). Raise the bound with `method_timeout` on connect.

### `TimeoutError: Method '<m>' on application '<app>' did not complete within 600.0 seconds.`
The app proxy cancels any call at 600 s, and nothing raises that cap. Split the work into submit and poll: [app_templates.md § A method that fronts a queued job: submit and poll, not one call](app_templates.md#a-method-that-fronts-a-queued-job-submit-and-poll-not-one-call).

### `TypeError: float() argument must be a string or a real number, not 'FieldInfo'`
A function with a `Field(...)` default was called without that argument and without pydantic validation, typically a plain function in `core.py`, so the default stayed a `FieldInfo` object. Give plain functions plain defaults (`threshold: float = 0.5`). A `@bioengine.method` fills its defaults, also when the class calls it (on a worker older than 0.16.4, `context=True` methods did not).

### Blocking inference stalls the event loop
`await asyncio.get_event_loop().run_in_executor(None, fn)`.

### Long cold start on the first request
Keep `min_replicas: 1` and load the model in `@bioengine.async_init`.

### A user cannot see their own records after minting a new token
`context["user"]["id"]` is per token, not per person. Key ownership on `email`, then `parent`, then `id`; when reading old records, accept a match on any of the three.

### `am.get_file(path=...)` raises `unexpected keyword argument 'path'`
The keyword is `file_path`: `await am.get_file(artifact_id=..., file_path=...)`.

### A dict from a service raises `AttributeError` / `KeyError`, or `.get()` gives a silent `None`
Service replies are `ObjectProxy` objects. For an absent key, `x.key` raises `AttributeError`, `x["key"]` raises `KeyError` and `x.get("key")` returns `None`. Check for the key explicitly where `None` would be read as a value.

## Auth and tokens

### `ConnectionAbortedError: ... Current workspace encoded in the token (...) does not match the specified workspace (...)`
A personal token cannot connect to another workspace. Connect without `workspace=`, or use a token minted for that workspace. See [hypha_setup.md](hypha_setup.md).

### The token page says `Log in to generate a token.`
The user must sign in first (Login, top right), then return and press Generate.

### `403 Forbidden` from the worker's admin calls
The token lacks permission. Mint one with `permission='admin'` for the worker's workspace.

### `get_upload_url` refused: `... runs in public read-only mode`
The model-runner instance was deployed without a token, so it cannot write uploads. Use a runner deployed with `--hypha-token`, or pass images inline.

### A staged (draft) model version was read
Testing, running and deploying use the published version. Do not pass `stage=True`, `?version=stage` or `version="stage"` for a model that is not the user's own, even when a service message suggests it.

## Models and inference (model-runner)

### `ValueError: Input '<name>' axis 'y' is <n>, which is not on the model's grid (min <m>, step <s>). Nearest valid size: ...`
`infer` refused the input before queueing, so there is no job to poll. Resize or crop to `min + n*step` (the message names the nearest sizes), or pass `default_blocksize_parameter` to tile. Wrap the submit in `try`/`except`.

### `ValueError: This model's output '<name>' is declared at a fixed y=<n>, so it cannot return more than <n> along that axis`
The model's output extent is fixed. Tile the image to the declared input size yourself.

### `has no axis with the 3 channels that the model declares`: a single-channel image for a Cellpose model
It declares exactly 3 channels. Put the image into the first one and leave the other two empty: `np.stack([g, 0 * g, 0 * g])[None]`. When the background is far above 0, subtract it first. The refusal may still suggest `np.repeat`: do not follow that, nor a model description of `famous-sheep` or `passionate-bug` that says to copy the channel. The reason, and which models it was measured with: [run-models.md § 3](run-models.md#3-shape-the-input-to-what-the-model-declares).

### Job `state: failed` with `result.error` starting `Runtime busy, retry later:`
The runner is saturated. Retry later; nothing is wrong with the model or input.

### `ImportError: Failed to import <file>.py`
The model's architecture module raised, usually on a missing dependency. Read the chained cause (`err.__cause__`), typically `ModuleNotFoundError: No module named 'torchvision'`, and install it.

### `ModuleNotFoundError: No module named '<pkg>'` from the inference child
The runner's environment lacks a package the model needs. Pick another model.

### `ValueError: Invalid model description: ... 'index_key' is expected to be an integer or a string`
A local `bioimageio.core` install that resolved `pydantic` 2.14 or newer; every model load then fails. Reinstall with `pydantic<2.14`. The model is fine.

### `500 TypeError: Object of type bytes is not JSON serializable` reading a completed job, or an RPC timeout on it
The outputs are arrays: plain HTTP cannot carry them at any size, and a client older than hypha-rpc 0.20.47 may wait for ever for an answer above 260 kB. Submit with `return_download_url=True` and download the outputs.

### `"ValueError: Out of range float values are not JSON compliant"` from the RDF HTTP endpoint
Fetch the RDF as YAML instead: [api_reference.md § `get_model_rdf`](../apps/model-runner/references/api_reference.md#get_model_rdf) (fetch that section only).

### `KeyError` from `get_infer_status` / `get_test_status`
Unknown id, or its record expired (1 hour after an infer completes). Start a new run.

### A `bioengine call` job returned 0 but the work failed
A submitted job reports failure as `result: {"error": "..."}` in the status poll. Always inspect the polled `result`.

## Fine-tuning and tracking

### `[refusal:<code>]` in an exception from model-finetune
A published refusal code; match `\[refusal:([a-z_]+)\]`, not the prose. Prefer `get_training_capabilities()`, whose `reason_code` says per model whether a request would be refused. `annotation_only_regions`: the labels hold only regions, so there is nothing to train on.

### `trainer_not_allowlisted` / a registered trainer is not offered
`MODEL_FINETUNE_TRAINER_ALLOWLIST` names trainers that may train; unset means the built-ins only. List every trainer you want, e.g. `microsam,microsam-interactive,cellpose,<yours>`. A name that is not registered fails the deployment.

### Pixel IoU stays near 0 while fine-tuning Cellpose-SAM on brightfield
Expected for the pixel metric. Judge with the instance AP in `instance_metrics`.

### The tracker refuses a model whose output is a probability or boundary map
Tracking needs instance labels. Pick a model with a `labels` or `masks` output, or set `"threshold": 0.5` to label connected components. See [cell-tracker.md](cell-tracker.md).

## Worker setup

### `RuntimeError: Ray Client version mismatch (driver=X, server=Y)`
The image's Ray version differs from the cluster's. Rebuild with `--build-arg RAY_VERSION=<cluster>`.

### `is_ready: false` 60 s after start
The Ray head is still booting or the external Ray cluster is unreachable. Wait, then check the Ray dashboard and `connection-address`.

### `cuda_available: false`
Missing `--gpus=all` (Docker) or `--nv` (Apptainer), the NVIDIA Container Toolkit, or a matching driver.

### `Permission denied` on the workspace mount
Run Docker with `--user $(id -u):$(id -g)`; check the PVC is bound.

### `--further-slurm-args` raises `expected one argument` or `unrecognized arguments`
Join the value with `=`: `--further-slurm-args=--reservation=<name>`, or quote several: `--further-slurm-args="-A <project> -C thin"`. Same for `--further-apptainer-args`.

### SLURM job pending for ever
No allocation fits. Lower `--default-num-gpus` or `--default-time-limit`, check `sinfo`, pass the project with `--further-slurm-args`.

### Ray worker jobs cancelled about an hour in for low power use
The site cancels jobs that draw little power. From worker 0.16.183, set `--gpu-min-power-watts` to the site's floor, and the worker releases such a job itself before the site cancels it (only while it has more nodes than `--min-workers`). Or submit into an exempt reservation, if the site has one: `--further-slurm-args=--reservation=<name>`.

### SLURM launcher fails in `apptainer pull` / hangs in `apptainer build`
Kernel `yama.ptrace_scope=2`. Add `--sandbox` to the launcher.

### `get_status()` reports `total_memory: 0` in single-machine Docker
Ray misreads cgroups. Cosmetic; CPU and GPU counts are correct.

### Worker exits after a short Hypha outage
The WebSocket reconnect gives up after about 100 s. Restart the worker; redeploy apps or use `--startup-applications`.

More: [worker_onboarding.md § 6. Common failures and fixes](worker_onboarding.md#6-common-failures-and-fixes).
