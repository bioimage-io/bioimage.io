# Build or change a BioEngine app

What this covers: writing a new app (or changing one), from the copied template to a version you have measured on a live worker.
Read this when: the user wants their own analysis served as a BioEngine app. Running an existing app is [run-models.md](run-models.md) or [cell-tracker.md](cell-tracker.md).

An app is a folder with a `manifest.yaml` and a Python class. You upload the folder as a Hypha artifact, a worker deploys it with Ray Serve, and it is called as a Hypha service.

## 1. Intake for an app build

Run the [intake](../SKILL.md#1-intake-every-analysis-request) before writing any code. For an app, "done" must be something you can measure on the **deployed** app, for example:

- expected counts on a test image ("this image has 42 nuclei, so the app should report 40 to 44");
- agreement with a reference ("masks reach IoU 0.8 or more against the reference segmentation", "outputs match the original script's to 1e-5");
- a known answer for a known input.

"It deploys" or "the call returns without an error" is not a goal. It shows the app runs, not that it is right.

An app build also ends with a `run_record.json` beside the app ([run-models.md § 8. Write the run record](run-models.md#8-write-the-run-record)): the intake, the model and how it was chosen, the preprocessing, and the verify_app.py result on the deployed app.

**Order of work.** Deploy a minimal working version first and run the end-to-end check (section 7) on the **deployed** app. Then improve. Redeploy after every change the check depends on, and re-run the check on the deployed app. Stop improving once the goal is met and verified there. A better number on your machine that was never deployed is not a result.

**An app that needs a model** calls Model Runner (`bioimage-io/model-runner`) rather than packaging weights: see [run-models.md](run-models.md) for the calls and the shared-runner budget. Unless the user named the model, start with a general model and score it on the user's annotated images ([screen-models.md](screen-models.md), 3 images or fewer), and record the choice and its basis in `run_record.json`.

## 2. Start from the template

Copy [`assets/app-template/`](../assets/app-template/) (fetch each file with curl from `https://bioimage.io/skills/bioengine/assets/app-template/<file>`):

| file | what it is |
|---|---|
| `manifest.yaml` | id, version, entry point, who may call it |
| `object_counter.py` | the service: a thin class with `@bioengine.app`, a no-argument `health()`, one analysis method and a known-answer `smoke_test` |
| `core.py` | the analysis as plain functions, with no BioEngine import, so it runs and is tested on your machine |
| `test_core.py` | known-answer tests: a synthetic image with a known number of objects |

Keep the split: put the analysis in `core.py` (or more plain modules), test it locally with `pytest test_core.py`, and keep the service class thin. Sibling modules are imported **inside** methods (`import core`), like third-party packages.

Then change, in this order: `id` and `name` in the manifest (the id must be new in your workspace), `core.py` and its tests (keep at least one known-answer test that would fail if the pipeline were wrong), the method signatures, and the `pip` pins.

If the first upload of an id you never used is refused for its version, the id is someone else's: change the id, do not raise the version (that would publish your code as their next version).

A known-answer test is what catches a silent pipeline bug. One measured example: renumbering a watershed result with `measure.label(labels > 0)` merges touching objects back into one, because the watershed leaves no background between them. Renumber with `skimage.segmentation.relabel_sequential(labels)[0]` instead.

## 3. `manifest.yaml`

```yaml
name: Object Counter
id: object-counter          # unique in the worker's workspace; the artifact id is <worker workspace>/<id>
id_emoji: "🔢"
description: "..."
type: ray-serve
format_version: 0.6.0
version: 1.0.0              # must increase with every upload; keep three parts (YAML reads 2.10 as 2.1) or quote it
authors: [{name: "...", affiliation: "..."}]
license: MIT
tags: [bioengine]
entry: object_counter:ObjectCounter   # <module>:<class>
authorized_users:
  - "*"                     # who may call it; list emails or user ids to restrict
# frontend_entry: frontend/index.html   # optional web page served next to the app
```

Every field, multi-deployment apps and `authorized_users` per method: [manifest_reference.md](manifest_reference.md). Check the manifest offline before each upload with `bioengine apps validate ./my-app/`. It checks the manifest only, not whether the id is already taken in your workspace.

## 4. The decorators

| decorator | use |
|---|---|
| `@bioengine.app(num_cpus=1, memory_mb=..., gpu_memory_mb=..., pip=[...], max_ongoing_requests=10)` | on the class. CPU-only: omit `gpu_memory_mb` (0 is refused). GPU: the VRAM you measured, in MB, or `-1` for a whole GPU, see § 8 below |
| `@bioengine.method` | exposes a method. Describe every parameter with `Field(..., description=...)`; that becomes the schema callers see. `@bioengine.method(context=True)` also passes the caller's `context` |
| `@bioengine.async_init` | one-shot async setup (load a model). Raising here fails the replica, so it gates traffic |
| `@bioengine.smoke_test` | runs once after `async_init`, in the background. A failure shows in the logs and restarts the replica, but traffic is not held back, so it diagnoses rather than gates |
| `@bioengine.health_check` | called on every health poll; raise to mark the replica unhealthy. A lifecycle hook callers cannot see, not the public no-argument `health()` method of rule 5; its return value is ignored |

`max_ongoing_requests` on the decorator limits one replica. `deploy_app`'s parameter of the same name is a different limit (callers the whole app admits).

## 5. Rules that break apps

1. **Import third-party packages and sibling modules inside methods**, not at the top of the module. Only `bioengine`, `pydantic` and the standard library belong at module level.
2. **Pin every `pip` package to an exact version before writing logic.** The replica runs Python 3.11 and installs the pins there; a pin with no 3.11 wheel fails at deploy time, not locally. Changing pins later rebuilds the environment (minutes). Do not pin `pydantic` unless you must.
3. **Return builtin types only** (`int`, `float`, `str`, `list`, `dict`, `bool`, `None`). Convert at the return statement: `float(x)`, `arr.tolist()`, `str(path)`. A numpy scalar, a `Path` or a `str` subclass from a third-party package can fail on the caller's side.
4. **From `smoke_test`, `health_check` or another method, call the plain function in `core.py`**, not another `@bioengine.method`: `core` is what `test_core.py` tests on your machine. Give plain functions plain defaults (`threshold: float = 0.5`), not `Field(...)`, or an omitted argument stays a `FieldInfo` object.
5. **Give the app a method that takes no arguments** (`health()` in the template). Callers and `scripts/verify_app.py` use it to check the service before anything else.
6. **Write lines you need to read back with `print(..., file=sys.stderr, flush=True)`.** `bioengine.logger` lines below WARNING do not reach the app's logs unless you attach a handler. Read logs with `bioengine apps logs <app-id>`, which includes a crashed replica's log.
7. **Model files and caches are the app's job**: download weights in `async_init`, keep them under the app's own folder, not in a framework cache.

8. **Per-user data: key it on a stable identity.** With `@bioengine.method(context=True)`, `context["user"]["id"]` changes with every token the same person mints. Use `email`, then `parent`, then `id`, the first that is not empty. Changing the key later locks owners out of their records.
9. **Apps that import `torch` 2.5 or newer:** set `os.environ.setdefault("USER", "bioengine")` and the same for `LOGNAME` at the very top of the module, or the import fails with `getpwuid(): uid not found`.

10. **Keep scratch files out of what ships.** The upload takes every file in the app folder. Git-ignore rules apply only when the folder is inside a git work tree, so a `.gitignore` in a plain folder does nothing. Either keep `.venv/`, test data and dev scripts outside the app folder, or run `git init` in it and `printf '__pycache__/\n.venv/\ndev/\n.env\n' > .gitignore` before the first upload. A committed version cannot be changed afterwards.
11. **The worker adds its admins and the user who deploys to `authorized_users`.** Every rule without `"*"` gets them appended, so `apps status` lists more addresses than your manifest. That is expected: your list must be *included*, not matched exactly.
12. **The replica gets the code, not the whole folder.** The artifact keeps every file you upload, but the replica's working copy leaves out `manifest.yaml`, `README*`, `*.md`, `*.ipynb`, images (`*.png`, `*.jpg`, `*.jpeg`, `*.gif`, `*.svg`), `*.pdf`, `frontend/` and every path with a component starting with `.`. A method that opens one of those finds nothing. To report the app's version, keep it as a constant in `core.py` and bump it with the manifest.

Grep [troubleshooting.md](troubleshooting.md) for the text of any error you see.

## 6. Upload, deploy, call

Set the worker once (`export BIOENGINE_WORKER_SERVICE_ID=<workspace>/<worker-client-id>:bioengine-worker`, see [service_ids.md](service_ids.md)) and keep `HYPHA_TOKEN` exported.

```bash
# first deploy of a new app id: upload the folder and deploy it in one step
bioengine apps deploy ./my-app/ --app-id my-app

# wait until the status is RUNNING AND service_ids.websocket_service_id is non-empty
bioengine apps status my-app --json

# list the methods, then call the no-argument one
bioengine call <websocket_service_id> --list-methods
bioengine call <websocket_service_id> health --json

# a method with arguments takes --arg KEY=VALUE (repeat) or --args '<json>'
bioengine call <websocket_service_id> count --json --args '{"image": [[0, 1], [1, 0]]}'
```

- Poll for a non-empty `websocket_service_id`, not for `status == RUNNING`: the status can read RUNNING while the id is still null. If the entry reads `STATUS_UNAVAILABLE`, ask again; it is not a state of your app.
- `bioengine apps deploy` takes no `--version`; it deploys what it uploads.
- A new app gets no token. An app that calls Hypha itself reads `HYPHA_TOKEN`, so pass `--hypha-token` at **every** deploy and update:

  | `--hypha-token` | new app | app that is updated |
  |---|---|---|
  | not given | no token | keeps the token that the worker has stored for it; after a restart of the worker there is none |
  | `same` | the token of this command | the token of this command |
  | `TOKEN` | this token | this token |
  | `''` | no token | its token is cleared |

  This is the CLI from 0.16.204 (`bioengine --version`). An older one gives the app the token of the command when the option is missing, and passes the word `same` on as if it were the token, without an error: update it. Do not use `--env HYPHA_TOKEN=...` instead.
- Before an app that somebody else wrote gets the user's token, ask the user: such an app can act as them.
- From Python, the same calls are `deploy_app`, `get_app_status` and `stop_app` on the worker service; `bioengine <command> --help` lists every flag of the installed CLI.

## 7. The live test loop

There is no useful local emulation of Ray Serve plus Hypha registration, so every round runs on a worker:

1. `pytest test_core.py` locally.
2. Bump `version` in `manifest.yaml`.
3. Deploy. To update an app that is already running, upload and then move it onto the new version with the **same** app id:
   ```bash
   bioengine apps deploy ./my-app/ --app-id my-app
   bioengine apps run my-app --app-id my-app --version 1.0.3
   ```
   Add `--hypha-token same` to both if the app needs a token.
   Omitting `--app-id` starts a second, randomly named instance instead of updating the first.
4. Confirm the update by behaviour: call the method and look for the thing you changed. For about 15 s after `apps run` the replica is being replaced and calls can fail, so retry until a deadline instead of treating the first error as failure. `status`, `running_version` and `version_verified` can all read correctly while the replica still runs the old code. A change to `frontend/` only does not advance `running_version`, so a readiness loop that waits for `running_version` to equal the manifest version never ends; compare the served page instead.
5. Measure the deployed app against the goal:
   ```bash
   python scripts/verify_app.py --service-id <websocket_service_id> --method count --result-key count \
       --images check/ --truth counts.csv --metric count --goal 1.0
   ```
   [`scripts/verify_app.py`](../scripts/verify_app.py) calls `health()` with no arguments, then your method once per check image, scores the results with [`scripts/score.py`](../scripts/score.py) and prints the lines the [check before reporting success](../SKILL.md#4-verify-before-reporting-success) needs. It exits 1 when the goal is not met. Add `--beat` when the goal is a baseline score to beat. For a job-style app (create a job, upload frames, start, poll, fetch a Cell Tracking Challenge zip), add `--job` instead of `--method`: it drives those calls and scores TRA against `--truth <CTC ground-truth folder>`. The method names default to `create_job`, `upload_frames`, `start_tracking`, `get_job_status` and `get_ctc_zip`, and each has a flag (`--create`, `--upload`, `--start`, `--status`, `--result`); see `python scripts/verify_app.py --help`. Do not write your own client for this. The exported CTC result must pass the official TRAMeasure: one gap inside a track makes it refuse the whole result, which verify_app.py reports as not met. Write no gaps: end the track and continue it as a new id with the old one as parent ([cell-tracker.md § Check the result](cell-tracker.md#check-the-result)).
6. Goal met: report by that check. Not met: fix and repeat, or stop and report why, without weakening the goal.

Pre-release versions (`1.2.0-dev1`, `-dev2`, ...) for iterating, then one clean release: `python scripts/upload_app.py ./my-app --worker <worker_service_id> --dev` (plus `--hypha-token same` if the app needs a token), then `--release`. A committed version is immutable; never delete and recreate one to change its code. `upload_app.py --release` uploads the release and then stops the `-dev` app. The pre-releases stay: delete no version of an artifact, because that changes the files of other versions.

## 8. Only if your app needs it

A link written `file.md § Heading` is one section of a long file: fetch that section only, with the command in SKILL.md.

| need | read |
|---|---|
| a web page for the app | [frontend.md](frontend.md) |
| calling other apps (Model Runner) from yours, or several deployments | [app_templates.md § Composition app template](app_templates.md#composition-app-template), [model_serving.md](model_serving.md) |
| reading large remote datasets | [data_sources.md § Reading OME-Zarr, wherever it came from](data_sources.md#reading-ome-zarr-wherever-it-came-from), or the worked example for your store: [§ Worked example: BioImage Archive](data_sources.md#worked-example-bioimage-archive), [§ Worked example: OMERO servers (incl. IDR)](data_sources.md#worked-example-omero-servers-incl-idr) |
| a SLURM (HPC) worker | [hpc_apps.md](hpc_apps.md) |
| why a deploy waits (`unschedulable`, `placement_shortfall`, `resource_shortfall`) | grep [troubleshooting.md](troubleshooting.md) for the field name |

### GPU apps

- **Measure `gpu_memory_mb`, do not guess it.** Deploy once with `gpu_memory_mb=-1` (a whole GPU), add a method that runs your largest expected input between `torch.cuda.reset_peak_memory_stats()` and `torch.cuda.max_memory_allocated()`, then set `gpu_memory_mb` to that peak plus about 30 % and redeploy. Guesses overshoot several-fold and take other users' slots.
- **It is a reservation, not a cap.** Nothing stops a replica from using more than it declared, so the headroom has to be right.
- **An over-request can wait with no error** on a cluster that packs GPUs by VRAM. Give every wait loop a deadline, then grep troubleshooting.md for `unschedulable`.
- **Check that the work ran on the GPU**, not that a GPU exists: assert `next(model.parameters()).is_cuda` (or the equivalent for your framework) in the smoke test.
- **Warm the GPU up in `async_init`** with one dummy inference; the first real call is otherwise about twice as slow.
- Serving a model efficiently (batching, several replicas): [model_serving.md](model_serving.md).
