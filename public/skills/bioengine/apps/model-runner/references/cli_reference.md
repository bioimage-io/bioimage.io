# BioEngine CLI Reference — model-runner via `bioengine call`

There is **no `bioengine runner` command group**. The CLI exposes exactly three top-level commands — `call`, `apps`, `cluster` — and every model-runner operation is a service method invoked through the generic `bioengine call`:

```
bioengine call <SERVICE_ID> <METHOD> --args '<json>' [--json]
```

Install (Python ≥ 3.11) — **into an environment, not the system Python**:

```bash
sudo apt install -y git python3-venv     # neither is on a stock Debian/Ubuntu
python3 --version                        # need ≥ 3.11
python3 -m venv ~/.venvs/bioengine
source ~/.venvs/bioengine/bin/activate
pip install "bioengine[cli] @ git+https://github.com/aicell-lab/bioengine.git"
```

On Debian and Ubuntu, installing into the system Python instead fails with
`error: externally-managed-environment` ([PEP 668](https://peps.python.org/pep-0668/)) — measured
on `ubuntu:24.04`, whose `python3` is 3.12.3, so the version requirement being met does not save
you. The two `apt` packages are both required, and each failure names what is missing — read the
error, it is the fix: this is a `git+https` install, so without `git` pip stops with
`Cannot find command 'git'`, and without `python3-venv` the `venv` step stops with
`ensurepip is not available … you need to install the python3-venv package`. For conda,
mamba or `uv` instead of `venv`, or a system Python older than 3.11, see
[SKILL.md § 3. Environment](https://bioimage.io/skills/bioengine/SKILL.md#3-environment).

## Resolving `<SERVICE_ID>`

**`bioimage-io/model-runner` works as `<svc>` everywhere below** — on app 2.11.25 the short id exposes all 15 methods, which `--list-methods` confirms. It finds Model Runner at whichever public worker runs it, so do not tie it to a site. While it runs at two sites for a moment, the short id answers `Multiple services found`: then take one full id for all calls of a job ([service_ids.md](../../../references/service_ids.md)).

Below, `<svc>` stands for `bioimage-io/model-runner`.

## Operation → command map

| Operation | Method | Command |
|---|---|---|
| Search models | `search_models` | `bioengine call <svc> search_models --args '{"keywords": ["nuclei","segmentation"], "limit": 5}' --json` |
| Model metadata / I-O spec | `get_model_rdf` | `bioengine call <svc> get_model_rdf --args '{"model_id": "affable-shark"}' --json` |
| Model documentation | `get_model_documentation` | `bioengine call <svc> get_model_documentation --args '{"model_id": "affable-shark"}' --json` |
| Validate an RDF dict | `validate` | `bioengine call <svc> validate --args '{"rdf_dict": {"type":"model", ...}}' --json` |
| Test a model (submit) | `test` | `bioengine call <svc> test --args '{"model_id": "ambitious-ant"}' --json` → `test_run_id` |
| Test status (poll) | `get_test_status` | `bioengine call <svc> get_test_status --args '{"test_run_id": "<id>"}' --json` |
| Request an upload URL | `get_upload_url` | `bioengine call <svc> get_upload_url --args '{"file_type": ".npy"}' --json` |
| Run inference (submit) | `infer` | `bioengine call <svc> infer --args '{"model_id": "affable-shark", "inputs": "<url-or-file_path>"}' --json` → `request_id` |
| Infer status (poll) | `get_infer_status` | `bioengine call <svc> get_infer_status --args '{"request_id": "<id>"}' --json` |

All commands accept `--json` for machine-parseable output.

## `infer` and `test` are asynchronous — submit then poll

Neither returns a result directly. `infer` returns a `request_id`, `test` returns a `test_run_id`; you poll the matching status method until the job is terminal (`completed_at` set, or `state` in `{completed, failed, cancelled}`) and read its `result`. Do NOT key the loop on `queue_position == 0`: there is no top-level `queue_position`, and inside `stages` a `0` means the job is EXECUTING, so such a loop exits while the work is still running and never exits when it ends.

- `infer` → poll `get_infer_status(request_id=...)`; `result` is the output dict (or `{"error": "..."}`).
- `test` → poll `get_test_status(test_run_id=...)`; `result` is the BioImage.IO test report (`result["status"]` ∈ `passed` / `valid-format` / `failed`) **or `{"error": "..."}`**, exactly as for `infer`. A refused or crashed run has no `status` key at all, so branch on `result.get("status")` rather than indexing it — `result["status"]` raises `KeyError` on the error shape.

The report auto-publishes to the `bioimage-io/test-reports` collection — there is no `attach_test_report` parameter. Pass `custom_environment=True` to `test` for a model that declares a `dependencies` conda env (test-only path).

> **`custom_environment=True` needs `mamba` or `conda` on the replica's image, and since model-runner 2.11.9 it is refused by name when neither is there.** It shells out to build the model's declared env, and the images this project publishes (`bioengine-worker`, `model-runner`) are `python:3.11-slim` based and ship neither. `micromamba` is not accepted even when present — it takes `create` rather than `env create`, so its argument shapes are untested.
>
> The refusal arrives as the error shape above. The message names the model, says the deployment is at fault rather than the model, and states that **no test was run and no report was produced** — so there is nothing to interpret as a verdict. It interpolates the model id, so match on a stable fragment rather than the whole string:
>
> ```python
> err = result.get("error", "")
> if "custom_environment=True" in err and "installs none of" in err:
>     ...  # re-run with custom_environment=False, or use an image that ships conda
> ```
>
> Before this was refused explicitly, the missing binary surfaced from deep in the call as a `status="failed"` **validation report about the model**, carrying a traceback as its only detail — so a caller reading `report["status"]` concluded the model was broken when the image was. If you have logic that treats `failed` as a model verdict, that reading was wrong on this path and is now unreachable.
>
> A **different** message, *"needs a conda implementation on PATH…"*, guards the same precondition one layer down for callers that invoke the runtime deployment's `test` directly. You will not see it through `test()` / `get_test_status`, which always goes through the entry deployment.

```bash
# Inference, end to end (submit → poll):
REQ=$(bioengine call <svc> infer --args '{"model_id": "affable-shark", "inputs": "https://…/test_input_0.npy"}' --json)
bioengine call <svc> get_infer_status --args "{\"request_id\": $REQ}" --json    # repeat until "result" is set

# Test, end to end:
RUN=$(bioengine call <svc> test --args '{"model_id": "ambitious-ant"}' --json)
bioengine call <svc> get_test_status --args "{\"test_run_id\": $RUN}" --json    # repeat until "completed_at" is set
```

The Python `run_infer` / `run_test` helpers in `model-runner.md` wrap this submit-and-poll loop.

## Uploading a local image for inference

`infer` does not read local files. Upload first, then pass the returned `file_path`:

1. `get_upload_url --args '{"file_type": ".npy"}'` → `{upload_url, file_path}`.
2. `PUT` the serialized array (`.npy` is lossless and preferred) to `upload_url`.
3. `infer --args '{"model_id": "<id>", "inputs": "<file_path>", "return_download_url": true}'`.
4. Poll `get_infer_status`; with `return_download_url=true` the `result` maps output keys to presigned download URLs (valid ~1 h).

Supported `file_type` values for `get_upload_url`: `.npy`, `.png`, `.tiff`/`.tif`, `.jpeg`/`.jpg`.

## `infer` parameters

| Name | Type | Default | Notes |
|---|---|---|---|
| `model_id` | str | — | Model nickname (the RDF `id`), not the `bioimage-io/` artifact id. |
| `inputs` | ndarray \| str \| dict | — | HTTPS URL, `get_upload_url` file path, raw array, or `{input_id: url/path/array}` for multi-input. |
| `weights_format` | str \| null | null | `pytorch_state_dict` / `torchscript` / `onnx` / `tensorflow_saved_model`; auto if null. |
| `default_blocksize_parameter` | int \| null | null | Override tiling block size (tiled models only). |
| `return_download_url` | bool | false | Return presigned S3 URLs instead of raw arrays. Refused by a Model Runner deployed without a token. |
| `cache` | `skip`\|`check`\|`reuse` | `check` | Model-cache policy. `check` looks for a new version at most once a minute and re-downloads only then; `skip` forces a full re-download/reload; `reuse` trusts the local cache / warm model. Only for a model that nobody else is running or testing: `skip` takes the files away from their job, which then fails. |

## `test` parameters

| Name | Type | Default | Notes |
|---|---|---|---|
| `model_id` | str | — | Model nickname. |
| `stage` | bool | false | Test the staged version; report lands in the `staged/` slot. **Only for a model the user owns** — a draft is unpublished work by its author, and a report on it is filed against their model. |
| `cache` | `skip`\|`check`\|`reuse` | `check` | Model-cache policy (same values as `infer`). `check` re-downloads + re-tests only if the artifact changed; `skip` forces a fresh download + re-test; `reuse` trusts the cached package and report. Only for a model that nobody else is running or testing: `skip` takes the files away from their job, which then fails. |
| `custom_environment` | bool | false | Run inside the model's declared `dependencies` conda env (test-only; env cached on the shared PVC, LRU-evicted). **Needs `mamba` or `conda` on the replica's image; refused by name when neither is present — see the note above.** |

## Environment variables

| Variable | Description | Default |
|---|---|---|
| `BIOENGINE_WORKER_SERVICE_ID` | Concrete worker service id used to resolve app service ids | — |

No auth token is required to read from or run the public `bioimage-io/model-runner`; a token is only needed for your own workspace/worker.

## Error handling

`bioengine call` prints errors to stderr and exits non-zero. For async jobs, a *submitted* job that later fails surfaces as `result: {"error": "..."}` in the status poll — the submit call itself may have already returned `0`. Always inspect the polled `result`.
