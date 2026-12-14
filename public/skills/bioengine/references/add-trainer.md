# Add a trainer to model-finetune

What this covers: making `bioimage-io/model-finetune` fine-tune a model family it does not ship with, by deploying your own trainer app and registering it with two environment variables.
Read this when: asked to "make model-finetune train X", or when the training page offers fewer models than expected (check the allow-list first).

## What a trainer is

model-finetune ships three built-in trainers, `microsam`, `cellpose` and `microsam-interactive`. Anything else is an **external trainer**: its own BioEngine app, reached over Hypha RPC and registered by configuration. You never edit model-finetune to add one (a new *built-in* means changing model-finetune itself, which this file does not cover).

A trainer owns a set of `model_type` strings and implements four stages:

| stage | signature | what it does |
|---|---|---|
| `prepare_data` | `(session_id, train, val, params) -> data` | materialise the image/label pairs |
| `train` | `(session_id, model_type, params)` | start the fit and return; the outcome comes from `status` |
| `evaluate` | `(images, model_type, checkpoint, generate_kwargs) -> list` | segment with the fine-tuned checkpoint |
| `export` | `(session_id, request, checkpoint) -> {zip_bytes}` or `{download_url}` | package the result |

model-finetune routes to a trainer only by model type (or by the trainer name a session recorded). What differs between trainers is data: the model types it owns, the `start_training` parameters it honours, where it leaves its checkpoint, and its optional features.

## What your trainer's service must expose

`describe`, `prepare_data`, `train`, `status`, `evaluate` and `export`. `stop` is optional. Build it as an app following [build-app.md](build-app.md).

- **`describe()`** may return a `gpu` dict for its device; without one, and with `min_gpu_memory_mb` 0, it is treated as fitting anywhere. It should return `head_address`, the Ray cluster's address (`ray.get_runtime_context().gcs_address` inside an app). It is required once more than one replica answers: several matches are accepted only when all report the same `head_address`, otherwise the run is refused with `trainer_ambiguous`.
- **`evaluate`** returns a **list, one entry per input image, in the same order**, each a dict with at least `masks`: an `HxW` integer instance label image (`0` background, `1..N` objects). model-finetune passes it to `infer`'s caller unchanged, so a bare array or one stacked array breaks `infer` for every caller.
- **`export`** returns `zip_bytes` or `download_url` (fetched with a 600 s timeout). Neither raises. model-finetune stages and pushes the package as it does a built-in's.

### `train` starts, `status` reports

`train` returns as soon as the job has started. model-finetune then polls `status(session_id=...)` every 30 seconds until a terminal answer, and the first poll comes **immediately**, so `status` must already know the session when `train` returns: register it before returning, not in a task that starts afterwards. A trainer with no callable `status` is refused before any data is sent. (Polling keeps the run's record alive and lets a fresh model-finetune replica re-attach to a run; a long-held call would die with the replica.)

`status` returns a dict whose `status` key is one of five words, case-insensitive:

| your answer | what happens |
|---|---|
| `TRAINING` | the run continues; optional `n_epochs_completed`, `message`, `metrics` are shown as progress |
| `COMPLETED` | success, and it **must** carry a non-empty `checkpoint` string, or the run fails with `trainer_no_checkpoint` |
| `FAILED` | the run fails |
| `STOPPED` | the run ends as stopped |
| `UNKNOWN` | you do not know this session; the run fails with `trainer_lost_run` |
| anything else (`{}`, `None`, another word) | the run fails with `trainer_status_invalid` |

Answer `UNKNOWN` for a session you lost (for example after your pod was replaced), never `TRAINING`: `TRAINING` keeps model-finetune polling a job nobody runs.

If `status` raises or the service cannot be resolved, model-finetune retries for a while and then fails with `trainer_unreachable`, so a short restart is survivable.

## Register it: two environment variables

Set both on the model-finetune deployment as `application_env_vars` on `deploy_app` (or bake them into the worker image). They are read at import, and a malformed value fails the deployment loudly.

**`MODEL_FINETUNE_TRAINERS`**, a JSON list of objects:

| key | required | rule |
|---|---|---|
| `name` | yes | lowercase identifier, not a built-in's or another entry's |
| `service` | yes | `<workspace>/<application_id>`, never a full service id (no `:`). It is resolved on every call, because a stored service id goes stale when the worker's pod is replaced |
| `model_types` | yes | non-empty list, no duplicates, none owned by another trainer |
| `training_params` | no | parameter names it honours; default `["n_epochs", "batch_size", "learning_rate"]`; drives the training UI |
| `min_gpu_memory_mb` | no | integer `>= 0`, default `0` (fits anywhere) |
| `family`, `size` | no | free strings for grouping, default `"unknown"` |

**`MODEL_FINETUNE_TRAINER_ALLOWLIST`**: which registered trainers may **train**, and therefore which the training page offers. This is the step people miss.

- Unset or empty means **built-ins only**: a registered external trainer is not trainable until you name it here.
- `*` allows every registered trainer; otherwise a comma-separated list of names.
- It names trainers, not runtimes. If you set it, name every built-in you still want, `microsam-interactive` included: `microsam,microsam-interactive,cellpose,<yours>`. A list without `microsam-interactive` silently stops offering the interactive models.
- A name that is not registered fails the deployment, with an error listing the registered names.
- A registered trainer that is not listed is refused with `trainer_not_allowlisted`, and its models read `trainable: false`, `allowlisted: false` in `get_training_capabilities()`.

### Updating the running deployment without losing its other variables

A dict passed to `deploy_app` **replaces** the stored `application_env_vars` entirely; nothing is merged. So read the running map and pass it back with your two keys added. Two traps: `get_app_status` reports secrets masked as `*****` (passing that back writes the literal string), and an app the worker **adopted** after a restart (`recovered_app: true`) has its secrets absent rather than masked. In both cases supply the secrets from your own records.

```python
import json

status = await worker.get_app_status()
app = status["model-finetune"]
# Not `.get(...) or {}`: a STATUS_UNAVAILABLE entry has no variables, and {} would wipe them.
assert "application_env_vars" in app, f"no variables in this reply ({app.get('status')})"
current = app["application_env_vars"]
assert not any("*****" in v for d in current.values() for v in d.values()), \
    "a masked secret cannot be passed back: supply it from your own records"
assert not app.get("recovered_app"), \
    "adopted app: its secrets are absent from this reply; build the map from your own records"
env = dict(current.get("*") or {})
env.update({
    "MODEL_FINETUNE_TRAINERS": json.dumps([{
        "name": "stardist",
        "service": "my-workspace/stardist-trainer",   # <workspace>/<application_id>
        "model_types": ["stardist-2d"],
    }]),
    "MODEL_FINETUNE_TRAINER_ALLOWLIST": "microsam,microsam-interactive,cellpose,stardist",
})
await worker.deploy_app(
    artifact_id="bioimage-io/model-finetune",
    application_id="model-finetune",     # the RUNNING id, or you get a new instance
    hypha_token=HYPHA_TOKEN,
    application_env_vars={**current, "*": env},
)
```

The `"*"` key reaches every deployment of the app: the worker merges all keys into one environment.

## Refusal codes

Every refusal carries one machine-readable code; codes are only ever added, never renamed. Over Hypha RPC the code is in the message as `[refusal:<code>]`, so match `\[refusal:([a-z_]+)\]`, not the prose. `get_training_capabilities()` reports the same code per model as `reason_code`, so you can tell a request would be refused without making it.

| group | codes |
|---|---|
| routing and configuration | `unknown_model_type`, `trainer_not_allowlisted`, `trainer_not_deployed`, `trainer_config_invalid` |
| reachability | `trainer_unavailable`, `trainer_unreachable`, `trainer_ambiguous` |
| resources | `no_gpu`, `insufficient_gpu_memory`, `store_unwritable` |
| the request | `feature_unsupported`, `fixed_tile_size`, `base_checkpoint_unavailable`, `annotation_only_regions` (the labels hold only regions, so there is no object to train on), `training_disabled` |
| an external trainer's answers | `trainer_lost_run`, `trainer_status_invalid`, `trainer_no_checkpoint` |

## Optional features

A trainer may declare features; callers check the declaration, not the trainer's name: `embedding` (`compute_embedding`, `infer(embeddings=...)`), `onnx_decoder` (`get_onnx_model`), `base_checkpoint_preflight`, `pool_contribution` (`contribute` / `aggregate`), `automatic_segmentation` (masks without a prompt). Every external trainer gets `automatic_segmentation`, because `evaluate` is required.

## Checklist

1. Build and deploy the trainer app with the six methods; `status` answers one of the five words and knows a session as soon as `train` returns.
2. Call `describe` and `status` on it (see [build-app.md](build-app.md) for calling an app). `status` for a session id you never started must answer `UNKNOWN`.
3. Add it to `MODEL_FINETUNE_TRAINERS` with a `<workspace>/<application_id>` service, model types nobody else owns, and the `training_params` it honours.
4. Add its name to `MODEL_FINETUNE_TRAINER_ALLOWLIST`, keeping the built-ins you want, `microsam-interactive` included. Set both variables in one `application_env_vars` entry.
5. Redeploy model-finetune and call `get_training_capabilities()`: your model types, and the built-ins you kept, appear with no `reason_code`. A code names the problem.
6. Then fine-tune and check it like any other model: [fine-tune.md](fine-tune.md).
