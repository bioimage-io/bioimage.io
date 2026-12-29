# BioEngine CLI Reference

Two CLIs ship with this repo:

| CLI | Entry point | Audience |
|---|---|---|
| **`bioengine`** | `pip install "bioengine[cli] @ git+https://github.com/aicell-lab/bioengine.git"` (Python ≥3.11) | App authors and end users — deploy apps, call services, inspect clusters. Also wraps worker startup via [§ `bioengine worker`](#bioengine-worker--run-the-worker-container). |
| **`python -m bioengine.worker`** | Built into the published worker image `ghcr.io/aicell-lab/bioengine-worker:<version>` | Operators bringing up a worker process (Docker, SLURM, K8s). Documented in [§ `python -m bioengine.worker` — worker process](#python--m-bioengineworker--worker-process). |

This document covers both. Most agents only need the `bioengine` half; jump to the worker section when bringing up infrastructure.

## Prerequisites

```bash
set -a; source .env; set +a   # HYPHA_TOKEN. No token? scripts/get_token.py (hypha_setup.md, section 1)
export BIOENGINE_WORKER_SERVICE_ID=<workspace>/<worker-client-id>:bioengine-worker  # full id, see service_ids.md
export BIOENGINE_SERVER_URL=https://hypha.aicell.io               # optional, this is the default
```

## How to read the command blocks below

They are condensed summaries. Run `bioengine <command> --help` for the exact text of the version you installed, and trust it over this page.
A block differs from that output in two ways: it adds an **`Arguments:`** section, which click does not print, and it wraps an optional positional in brackets (`[APP_ID...]`).

**Every `apps` and `cluster` command that connects to a worker also takes `--worker SERVICE_ID` and `--token TOKEN`**, or the `BIOENGINE_WORKER_SERVICE_ID` and `HYPHA_TOKEN` variables above. `apps validate` is the exception: it connects to nothing.

---

## `bioengine call` — call any service method

```
Usage: bioengine call [OPTIONS] SERVICE_ID [METHOD]

Call any method on any deployed BioEngine service.

Arguments:
  SERVICE_ID   Hypha service ID, e.g. 'bioimage-io/model-runner' or 'my-workspace/my-app'
  METHOD       Method to call (omit with --list-methods)

Options:
  --args JSON          Arguments as a JSON object: '{"key": "val", "n": 10}'
  --arg KEY=VALUE      Individual argument (auto-typed: int/float/bool/str). Repeat for multiple.
  --list-methods       List the methods, with the first sentence of each
  --json               Output as JSON (auto-enabled when stdout is not a TTY)
  --token TOKEN        Auth token (or HYPHA_TOKEN env var)
```

**Read a method's help before the first call:** `bioengine call <id> <method> --help` prints its description, parameters, types and defaults, with `--json` its schema (from 0.16.207; an older version prints only the general help). Some methods return a request id to ask with, not the result.

**Examples:** (`get_status` and `search_models` are real model-runner methods. There is no `ping` and no `search` — both exit 1 with `Method '…' not found`. `--list-methods` is the authority.)

```bash
# Discover methods, then read one
bioengine call bioimage-io/model-runner --list-methods
bioengine call bioimage-io/model-runner infer --help

# Call with no arguments
bioengine call bioimage-io/model-runner get_status --json

# Call with JSON arguments (recommended for AI agents)
bioengine call bioimage-io/model-runner search_models --args '{"keywords": ["nucleus"], "limit": 5}' --json

# Call with individual --arg flags (auto-typed)
bioengine call bioimage-io/my-app process --arg text=hello --arg max_length=100 --json

# Mix --args base with --arg overrides
bioengine call bioimage-io/my-app run --args '{"mode": "fast"}' --arg debug=true --json
```

**Argument auto-typing with `--arg`:**
- `"true"` / `"false"` → `bool`
- Digits only → `int`
- Digits with decimal → `float`
- Else → `str`
- For lists/dicts use `--args '{"key": [1,2,3]}'` instead

---

## `bioengine apps` — deploy and manage applications

### `bioengine apps validate`

```
Usage: bioengine apps validate [OPTIONS] APP_DIR

Validate a local BioEngine app directory's manifest.yaml.

Runs the v0.6.0 manifest validator locally — checks for required fields,
rejects legacy `deployments:` lists with a migration hint, and verifies
that `entry:` matches `package.module:ClassName`.

Offline: it opens no connection, so it cannot tell you whether `id` is
already taken in the workspace you upload to. The success output says so.

Arguments:
  APP_DIR   Directory with manifest.yaml and deployment .py file(s)

Options:
  (none — this is the one command that takes neither --worker nor --token,
   because it opens no connection)
```

```bash
bioengine apps validate ./my-app/
# OK: /path/to/my-app/manifest.yaml is a valid v0.6.0 BioEngine app manifest.
# (followed by a note on what was not checked)
```

A manifest that fails prints nothing on stdout, exits 1 and names the field on stderr.

**A green `validate` is not clearance to upload.** It cannot know whether the `id` is already taken in the workspace, and what happens then depends on what holds it:

- **An application holds the id:** the upload is refused unless its version is higher than every version the id already has. If that app is not yours, change the id, not the version.
- **Something else holds it (a dataset, a model):** a worker at `0.16.142` or later refuses the upload. **A worker at `0.16.141` or below deletes that artifact and recreates it as an app.** Read the worker's version first: `bioengine call <worker-service-id> get_status`, field `bioengine_version`. The version of your CLI says nothing about it.

`bioengine apps list` does not settle it, because it shows applications only, and the ids of `bioengine apps status` are those of running deployments, not of artifacts. Pick an id you know is free.

### `bioengine apps deploy`

```
Usage: bioengine apps deploy [OPTIONS] APP_DIR

Upload and immediately deploy a local BioEngine app directory.

Arguments:
  APP_DIR   Directory with manifest.yaml and deployment .py file(s)

Options:
  --app-id ID          Stable instance ID (pass same ID to update in-place; default: auto-generated)
  --no-gpu             Disable GPU even if worker has GPUs
  --env KEY=VALUE      Environment variable (repeat for multiple; prefix with _ for secrets)
  --hypha-token TOKEN  Token injected as HYPHA_TOKEN inside the Ray actor.
                       Required for apps that connect back to Hypha.
                       Default: none for a new app; an updated app keeps the
                       stored one, which a restart of the worker removes.
                       same = the token of this command. '' = clear it.
  --worker SERVICE     Worker service ID (or BIOENGINE_WORKER_SERVICE_ID)
  --token TOKEN        Auth token (or HYPHA_TOKEN)
```

> **Important**: an app that calls Hypha itself needs `--hypha-token same` or `--hypha-token TOKEN` at every deploy and update. A CLI before 0.16.204 gives the app the token of the command by default, and passes the word `same` on as if it were the token, without an error. Do not use `--env HYPHA_TOKEN=...`: `--hypha-token` overwrites it, and without that option it is lost when the worker restarts. See [build-app.md § 6](build-app.md#6-upload-deploy-call).

```bash
bioengine apps deploy ./my-app/
bioengine apps deploy ./my-app/ --app-id my-app   # stable ID — enables in-place updates
bioengine apps deploy ./my-app/ --no-gpu --env _API_KEY=secret
bioengine apps deploy ./my-app/ --app-id my-app --hypha-token same
```

### `bioengine apps upload`

```
Usage: bioengine apps upload [OPTIONS] APP_DIR

Upload app files to Hypha artifact storage (without deploying).
Prints the artifact ID on success — pass it to `bioengine apps run`.

Arguments:
  APP_DIR   Directory with manifest.yaml and deployment .py file(s)

Options:
  --public             Make the uploaded artifact publicly readable
                       (accessible without a token). Off by default.
  --worker SERVICE     Worker service ID (or BIOENGINE_WORKER_SERVICE_ID)
  --token TOKEN        Auth token (or HYPHA_TOKEN)
```

> **`--public` widens who can read the bundle, not just who can run it.** It makes the uploaded artifact readable without a token, so treat it as publishing the app directory's contents. It is off by default; prefer uploading private and widening deliberately, since an app bundle often carries more than the code you meant to share.

### `bioengine apps run`

```
Usage: bioengine apps run [OPTIONS] ARTIFACT_ID

Deploy a BioEngine application from artifact storage.

Options:
  --app-id ID          Instance ID (pass same ID to update in-place)
  --version VER        Specific artifact version. Omitting it does NOT mean "latest"
                       when --app-id names an already-running instance: that keeps the
                       version it is on. See history.md § Which version you get.
  --no-gpu             Disable GPU
  --env KEY=VALUE      Environment variable (repeat for multiple)
  --hypha-token TOKEN  Token injected as HYPHA_TOKEN inside the Ray actor.
                       Required for apps that connect back to Hypha.
                       Default: none for a new app; an updated app keeps the
                       stored one, which a restart of the worker removes.
                       same = the token of this command. '' = clear it.
```

> **Important**: an app that calls Hypha itself needs `--hypha-token same` or `--hypha-token TOKEN` at every deploy and update. A CLI before 0.16.204 gives the app the token of the command by default, and passes the word `same` on as if it were the token, without an error. Do not use `--env HYPHA_TOKEN=...`: `--hypha-token` overwrites it, and without that option it is lost when the worker restarts. See [build-app.md § 6](build-app.md#6-upload-deploy-call).

```bash
bioengine apps run bioimage-io/my-app
bioengine apps run bioimage-io/my-app --app-id production --version 1.2.0
bioengine apps run bioimage-io/my-app --hypha-token same
```

### `bioengine apps list`

```
Usage: bioengine apps list [OPTIONS]
Options: --json
```

### `bioengine apps status`

```
Usage: bioengine apps status [OPTIONS] [APP_ID...]

Arguments:
  APP_ID...   One or more app IDs (default: all running apps)

Options:
  --logs N   Log lines per replica [default: 10]; 0 for none; -1 depends on the
             worker version, see below
  --json
```

### `bioengine apps logs`

```
Usage: bioengine apps logs [OPTIONS] APP_ID
Options: -n/--tail N [default: 100] (0 for none; -1 for the whole stream, see below), --json
```

`--tail N` and `--logs N` count lines per replica per stream (`logs_tail` of `get_app_status`, 30 if you call that directly). Use a few hundred lines to see the recent end. `0` returns no log lines, only the replicas, their timestamps and any death cause. `-1` returns the whole stream: the worker then reads the complete log file, which can be hundreds of megabytes, so avoid it on a long-lived app. A value below `-1` is refused.

- At most 4 MiB per stream comes back. When more was dropped, the **oldest** bytes are gone and the first line says so: `[<n> earlier bytes of this stream were omitted: ...]`. A read that breaks partway keeps what arrived and says so in the last line: `[Reading this stream stopped early after <n> bytes ...]`. Both lines are the worker's text, not your app's.
- The line after the "omitted" notice is a whole one, unless a single line is longer than 4 MiB: then the output opens in the middle of it. A progress bar that writes `\r` without `\n` is one line, so this is where you meet it.
- A stream that could not be read carries one error line; the other stream and `death_cause` still come back.

This describes workers from `0.16.172`. Before `0.16.166`, `-1` and a large `N` return the **oldest** 64 KiB, so a crash at the end is missing: keep `N` to a few hundred there. Read `bioengine_version` from `get_status` to know which you have.

**Use this, not `apps status`, after a crash.** Only `apps logs` requests a dead replica's logs (`n_previous_replica=1`); `apps status` fetches live replicas only, because every dead replica adds a GCS lookup to a command meant for polling. Measured on a live worker: per deployment `apps logs` returned 2 replicas, `apps status --logs N --json` returned 1.

`--json` on either command returns the same shape — the full status dict keyed by app id — in which `deployments[<name>]["logs"]` is a dict keyed by replica id whose values are **dicts** — `creation_timestamp`, `timezone`, `stdout`, `stderr`, plus `death_cause` on a dead replica — with `stdout`/`stderr` the lists of lines. Slicing the outer dict as text raises `TypeError: unhashable type: 'slice'`; iterating a replica value yields its key names, which is the silent failure. Flatten it with a loop over `logs.items()` and each value's `stdout`/`stderr` lists ([troubleshooting.md § Status, logs and service ids](troubleshooting.md#status-logs-and-service-ids)).

### `bioengine apps stop`

```
Usage: bioengine apps stop [OPTIONS] APP_ID
Options: -y/--yes            (skip confirmation)
         --wait/--no-wait    (default: --wait) wait until the worker no longer has the app
         --timeout FLOAT     (default: 180.0) seconds to wait before giving up
```

**Note:** `stop` removes the running deployment; does NOT delete the artifact from storage.

**`--wait` is the default from CLI 0.16.158, and the exit code carries the result.** It settles to
exit `0` with `Application '<id>' stopped.`, or exit **`1`** saying the stop was accepted but not
observed to finish. `--no-wait` returns at once and its exit `0` means nothing. The wait is only
truthful against a worker at 0.16.137 or newer, and it says nothing about when the VRAM comes back.
See [history.md § Cleaning up a test deployment](history.md#cleaning-up-a-test-deployment) for both version
floors and the resource caveat, and [troubleshooting.md](troubleshooting.md) for `Insufficient resources` right after a stop. Its
delete snippet reads `HYPHA_WORKSPACE`: the artifact lives in the worker's workspace, so take that from the worker service id (the part before `/`) instead.

---

## `bioengine cluster` — inspect cluster resources

### `bioengine cluster status`

```
Usage: bioengine cluster status [OPTIONS]

Show GPU and CPU usage across the Ray cluster.

Options:
  --json     Output as JSON
  --worker   Worker service ID (or BIOENGINE_WORKER_SERVICE_ID)
  --token    Auth token
```

```bash
bioengine cluster status
bioengine cluster status --json
```

**JSON output fields:**
```json
{
  "cluster": {"total_cpu": 46, "used_cpu": 8, "total_gpu": 4, "used_gpu": 2},
  "nodes": {
    "<node-id>": {
      "node_ip": "10.42.23.40", "head": false,
      "total_cpu": 10, "used_cpu": 1,
      "total_gpu": 1, "used_gpu": 0.5,
      "total_vram_mb": 16384, "used_vram_mb": 8192,
      "total_gpu_memory": 17179869184, "used_gpu_memory": 964689920,
      "total_memory": 67108864000, "used_memory": 8589934592,
      "total_object_store_memory": 2147483648, "used_object_store_memory": 0,
      "accelerator_type": "A40", "gpu_device_name": "NVIDIA A40-16C",
      "slurm_job_id": null
    }
  }
}
```

**`total_vram_mb` and `used_vram_mb` are the `VRAM_MB` resource that Ray schedules against, not a reading of GPU memory.** `0` means "no node advertised it", not "no GPU memory". It is set only on a node that BioEngine itself starts with exactly one GPU declared, and only if `nvidia-smi` answers there:

| where the node comes from | `total_vram_mb` |
|---|---|
| a head BioEngine starts, 1 GPU, all visible cards the same size | that card's VRAM |
| a head BioEngine starts, 1 GPU, visible cards of different sizes | `0`. Pin the worker to one card with `CUDA_VISIBLE_DEVICES` and it is that card's VRAM |
| a SLURM worker job, 1 GPU | the first card `nvidia-smi` lists, which need not be the one the job was given |
| a head or worker with several GPUs | `0` |
| an external cluster | `0`, unless whoever starts the nodes declares `VRAM_MB` (on KubeRay in `rayStartParams`) |

**What to read for what:**

- Can a replica be placed by memory: `total_vram_mb`.
- Which card it is: `gpu_device_name`. `accelerator_type` is only Ray's scheduling label: `"NVIDIA GeForce RTX 3090"` becomes `"G"`, and a 16 GB slice of an A40 reads `"A40"`.
- GPU memory of the whole node: `total_gpu_memory` (and `used_gpu_memory`), in bytes, or `"NA"` when the Ray dashboard cannot be reached. Do not divide it by `total_gpu` for a per-card size: the first counts every card on the node, the second only those declared to Ray. Ask `nvidia-smi` on the node.

Both name fields read `"NA"` on a CPU-only node. `slurm_job_id` is `null` outside SLURM mode.

---

## Environment variables

| Variable | Description |
|---|---|
| `BIOENGINE_WORKER_SERVICE_ID` | Worker service ID (required for `apps` and `cluster` commands) |
| `HYPHA_TOKEN` or `BIOENGINE_TOKEN` | Auth token |
| `BIOENGINE_SERVER_URL` | Hypha server URL (default: `https://hypha.aicell.io`) |
| `BIOENGINE_CLI_TRACEBACK` | Set to `1` to keep the full remote traceback on errors. By default the CLI prints only the exception a remote failure ended on, because a server-side traceback arrives doubled and buries the actionable line |

---

## Secret environment variables

Prefix env var names with `_` to mark as secret (hidden from status output; the underscore is stripped inside the deployment):

```bash
bioengine apps deploy ./my-app/ --env _API_KEY=secret
# Inside deployment: os.environ["API_KEY"]
```

---

## File encoding

- Text files (`.py`, `.yaml`, `.md`): uploaded as UTF-8 text
- Binary files: uploaded as base64
- `__pycache__` directories are excluded automatically

---

## `bioengine worker` — run the worker container

A convenience wrapper that launches the published worker image for you, so you do not have to hand-write a `docker run` with the right mounts, GPU flags and shm size. It is a thin shim: **everything after `--` is forwarded verbatim** to `python -m bioengine.worker` inside the container, so every worker option in the next section is available without this command knowing about it.

```bash
bioengine worker start -- --mode single-machine --head-num-cpus 4
bioengine worker start -d --no-gpus -- --mode single-machine --head-num-cpus 4
bioengine worker start --dry-run -- --mode single-machine --head-num-cpus 4   # print the command, secrets masked
bioengine worker start -- --help                            # the worker process's own flags
```

> **The `--` is load-bearing.** Without it, `--mode` is parsed as an option of `bioengine worker start`, which does not have one.

### `bioengine worker start`

| Option | Default | Description |
|---|---|---|
| `--runtime [auto\|docker\|podman\|apptainer\|singularity\|native]` | `auto` | `auto` picks the first of docker, podman, apptainer, singularity on PATH. `native` runs the worker in this environment instead of a container (requires the `worker` extra). |
| `--image IMAGE` | `ghcr.io/aicell-lab/bioengine-worker:<installed bioengine version>` | Worker image. The default tracks the *installed* `bioengine` version, so a stale CLI silently launches a stale worker. |
| `--workspace-dir DIRECTORY` | `~/.bioengine` | Host directory mounted as the worker workspace. |
| `--name TEXT` | `bioengine-worker` | Container name — this is the handle `bioengine worker stop` and `logs` use. Override it if a worker is already running on this host that you must not disturb. |
| `--shm-size TEXT` | `8g` | Shared memory size. |
| `--memory LIMIT` | `auto` | Container memory limit, passed to the runtime as `--memory`. `auto` is 90% of this host's total memory; give a size (e.g. `32g`) to set it yourself, or `none` for no limit. It matters because Ray sizes its own memory monitor from the cgroup limit when there is one and from the host's total when there is not — so an uncapped worker only starts shedding its own tasks once the whole machine is nearly gone, by which point the kernel's OOM killer has usually already acted. **docker/podman only**: with `apptainer`, `singularity` or `native` an *explicit* limit is refused rather than silently dropped, while the `auto` default stays silent so those runtimes still start. |
| `--census / --no-census` | `--census` | Join the host resource census: every worker on the host advertises what it was *promised* into a shared directory, so each can warn you at startup when this host has been handed out more memory than it has, or the same GPU twice. Advisory only — it adds startup warnings and a worker-status field and changes nothing about scheduling. It exists because a worker cannot read a sibling's cgroup or argv from inside its own container, so there is no other way for co-tenants to compare notes. Ignored for `--runtime native`, which reads the host directly and has nothing to bind. |
| `--census-dir DIRECTORY` | `~/.bioengine-hosts` | Where that census is kept on the host. Shared by every worker on the machine, so workers only see each other if they agree on this path — the default is a sibling of `--workspace-dir`'s default precisely so that two workers with different workspaces still land in the same census. Mounted into the container at `/.bioengine-hosts`, and the container name reaches the worker alongside it so a co-tenancy warning names something you recognise instead of a container id. Created if absent. |
| `--gpus / --no-gpus` | on when `nvidia-smi` is present | Request GPUs. |
| `-d, --detach` |  | Run the container in the background. |
| `--token TOKEN` | `$HYPHA_TOKEN` / `$BIOENGINE_TOKEN` | Hypha auth token. **Passed via the environment, not the command line**, so it does not land in the container's `/proc/<pid>/cmdline`. |
| `--dry-run` |  | Print the command instead of running it. Credential values are masked. |

### `bioengine worker stop` / `bioengine worker logs`

| Option | Default | Description |
|---|---|---|
| `--runtime [auto\|docker\|podman]` | `auto` | Only docker and podman have named containers; apptainer/singularity/native have none, and both commands refuse with an explanation rather than guessing. |
| `--name TEXT` | `bioengine-worker` | Container name. |
| `-f, --follow` |  | `logs` only — follow log output. |
| `--tail N` |  | `logs` only — show only the last N lines. |

For `apptainer`, `singularity` or `native` runs there is no container to address: stop the worker process directly, and read its log file under the workspace directory instead.

---

## `python -m bioengine.worker` — worker process

The worker is launched as a Python module inside the published worker image (`ghcr.io/aicell-lab/bioengine-worker:<version>`). For SLURM, the launcher script `scripts/start_hpc_worker.sh` wraps this same invocation (see [worker_onboarding.md § 3b](worker_onboarding.md#3b-slurm)). Nearly every flag below is forwarded straight through, with two kinds of exception:

- the **launcher-only** flags, which the launcher consumes and strips so the worker never sees them (`--sandbox`, `--apptainer-cachedir` / `--singularity-cachedir` — see [Launcher-only flags](#launcher-only-flags-slurm-start_hpc_workersh));
- **`--debug`**, which the launcher *reads and rewrites* rather than passing along as typed, because it also decides whether the current checkout is bound over the image. Whatever spelling you use is stripped, and a bare `--debug` is forwarded **only when the result is on** — so `--debug false` forwards nothing at all. It accepts spellings the worker's own parser does not, and refuses spellings the worker's parser would have accepted. See the `--debug` row below.

```
Usage: python -m bioengine.worker --mode {single-machine,slurm,external-cluster} [OPTIONS]
```

Live `--help` (mirrors this section but stays in sync with the image):

```bash
docker run --rm ghcr.io/aicell-lab/bioengine-worker:<version> python -m bioengine.worker --help
```

### Core options

| Flag | Required | Description |
|---|:--:|---|
| `--mode {single-machine,slurm,external-cluster}` | ✓ | Deployment mode. |
| `--admin-users EMAIL [EMAIL …]` |  | Users with admin access to the worker. Defaults to the authenticated JWT user's **email address** — so an account that has no email contributes nothing, and this flag is then the only source of admins. Since 0.16.151 such a worker starts normally and logs a warning naming the account; before that it refused with *"Invalid admin_users list provided"*, which blamed this flag when the flag was valid. If skipping the email would leave no admins at all, the worker refuses to start and says so. **`*` is no longer honoured** — it is dropped with a warning at startup. It used to make every caller that can reach the Hypha server a full admin, anonymous ones included, because the worker service is public. Users named here can never *lose* admin rights on a running worker, and demoting one takes **two steps**: drop the email from this flag and restart, *then* call `remove_admin_user`. The restart alone does not revoke it — the persisted admin list overrides this flag and still carries it. |
| `--service-visibility public\|protected` | `public` | Hypha visibility of the worker service (since 0.16.176). `public` lists the worker to every client of the Hypha server, anonymous ones included, and lets anyone call its read-only methods such as `get_status` and `get_app_status`. `protected` makes the worker visible and callable **only by members of its own workspace**, for an internal worker. That limit applies to every method: an `--admin-users` entry who is not a workspace member cannot control the worker, and `--enable-access-requests` only reaches members. A tokenless `get_status` is refused too, so a health or startup probe that curls it without a token fails under `protected`; point it at the heartbeat file or give it a token first. Apps register their own services, which stay public and are gated by their `authorized_users`. |
| `--no-location-lookup` | off | From 0.16.208. Do not ask public web services (`ipwho.is`, then others) for the region of this computer. `geo_location` in `get_status` then has `null` in every field. By default the worker asks once at the start, and again until it gets an answer. |
| `--enable-access-requests` |  | Let non-admins ask to become an admin of this worker. Adds `request_admin_access` and `get_admin_access_request` to the worker's public Hypha service, plus `list_access_requests` and `resolve_access_request` for admins. One request per account, keyed on email; a denial stands until an admin clears it. **Off by default** — turning it on puts a method on a public service that any logged-in caller on the Hypha server can invoke. With the flag off, none of the four methods is registered, so a client must treat their absence as normal. |
| `--workspace-dir PATH` |  | Worker workspace (Ray data, logs, app workdir, auto-detected dataset-server socket). Mounted into the container at `/.bioengine` in single-machine mode; bound to `${HOME}/.bioengine` in SLURM mode. |
| `--ray-workspace-dir PATH` |  | External-cluster only — workspace path on the remote Ray cluster (when it differs from the local one). |
| `--startup-applications JSON [JSON …]` |  | Apps to auto-deploy at startup. Each value is a single JSON object string, e.g. `'{"artifact_id": "bioimage-io/model-runner", "application_id": "model-runner"}'`. Repeat the flag for multiple apps. Re-applied on every worker restart, so it is the production way to make Ray Serve deployments survive restarts. |
| `--monitoring-interval-seconds N` |  | Health-check cadence. |
| `--dashboard-url URL` |  | Base URL of the BioEngine dashboard registered with Hypha (shown in the worker's service metadata). |
| `--worker-name NAME` |  | Display name for the Hypha service. Default `BioEngine Worker`. |
| `--log-file PATH` |  | Log file path. `off` → console only. Default: `<workspace_dir>/logs/<timestamp>.log`. |
| `--heartbeat-file PATH` |  | Liveness heartbeat file, rewritten after every completed monitoring pass. Check it with `python -m bioengine.heartbeat PATH`, which exits non-zero once the loop has stopped completing passes and needs no network access — that is what makes it usable as a Kubernetes `livenessProbe`. Default: `bioengine_worker_heartbeat.json` in the system temp dir. **Keep it off any network filesystem, including the workspace directory** — otherwise both the write and the probe's read become hostage to that filesystem. Note the deadline is derived, not constant: `backoff_max_seconds + 6 × monitoring_interval`, so `--monitoring-interval-seconds` moves it. |
| `--debug` | off | Enable DEBUG-level logging. **Under the SLURM launcher this flag is special** — it is the one worker flag the launcher reads rather than only forwarding, because it also binds the current checkout over the image. There it takes an optional boolean value in either separator form, `--debug VALUE` or `--debug=VALUE`, from one case-insensitive list: `true`/`1`/`yes`/`y`/`on` and `false`/`0`/`no`/`n`/`off`. A bare `--debug` means on wherever it sits, including as the last argument. An explicit off value turns it **off**. Repeats are last-wins, so `--debug --debug false` is off. Anything else is refused and the launcher exits non-zero rather than starting: a non-boolean value (`--debug maybe`), an empty value (`--debug ''` or `--debug=`), and an abbreviation (`--deb`) — the last because the worker's own parser *would* accept the abbreviation, which would turn debug logging on while silently skipping the bind, leaving the run measuring the published image. Whatever you typed is then stripped, and a bare `--debug` is forwarded to the worker **only when the result is on**; when it is off, nothing is forwarded. Running the worker module directly, without the launcher, `--debug` is a plain on/off flag that takes no value. |
| `--graceful-shutdown-timeout SECONDS` |  | Timeout for graceful shutdown. |

### Hypha options

| Flag | Description |
|---|---|
| `--server-url URL` | Hypha server. Default `https://hypha.aicell.io`. |
| `--workspace NAME` | Workspace to register in. Default: workspace encoded in the JWT (auto-detected). |
| `--token-file PATH` | Path to a file holding the Hypha token. In `single-machine` and `slurm` mode use the `HYPHA_TOKEN` env var instead: from 0.16.204 the worker warns about this option there. In `external-cluster` mode it is **preferred over `--token`**: the value never reaches the process table, and it pairs directly with a mounted Kubernetes Secret. Caveat for K8s — a secret file is root-owned mode 0400, so a pod running `runAsNonRoot` with no `fsGroup` cannot read it, and an unreadable `--token-file` is a hard startup error rather than a fall-through. |
| `--token TOKEN` | Hypha token. Must be an **admin** token (the worker makes a token for each startup application that has none). **SECURITY: the value is world-readable in `/proc/<pid>/cmdline` for the lifetime of the process** — prefer the `HYPHA_TOKEN` env var, or `--token-file` in `external-cluster` mode. On Kubernetes this is worse than it looks: `$(VAR)` is expanded at render time, so the Deployment spec still shows the placeholder while the live process carries the secret. Token sources in precedence order: `--token-file`, `--token`, `HYPHA_TOKEN`, interactive login. An **empty** value is not "unset" — on the `bioengine` CLI an empty `--hypha-token` *clears* a stored token rather than reusing it. |
| `--client-id ID` | Stable Hypha client_id. **Strongly recommended for any persistent deployment** — without it, the service ID changes every restart and dashboards / saved URLs break. |

### Ray Cluster options

| Flag | Default | Description |
|---|---|---|
| `--head-node-address ADDRESS` | first system IP | Head-node IP. In `external-cluster` mode this is the cluster head's address. |
| `--head-node-port PORT` | Ray default | Ray head + GCS port. |
| `--node-manager-port PORT` | Ray default | Ray node-manager port. |
| `--object-manager-port PORT` | Ray default | Ray object-manager port. |
| `--redis-shard-port PORT` | Ray default | Ray internal Redis port. |
| `--serve-port PORT` | Ray default | Ray Serve HTTP port. |
| `--dashboard-port PORT` | Ray default | Ray dashboard port. |
| `--client-server-port PORT` | Ray default | Ray Client server port (used by `external-cluster`). |
| `--head-num-cpus N` | `0` | CPUs the head reports. `0` is coordination-only (right on a SLURM login node). ⚠ **Required above 0 in `--mode single-machine`** — see below. |
| `--head-num-gpus N` | `0` | GPUs the head reports. Single-machine: set to your GPU count. SLURM: keep `0`. |
| `--head-memory-in-gb GB` | autodetect | Head memory advertised to Ray. |
| `--head-object-store-memory-in-gb GB` | Ray decides by the memory of the whole machine; SLURM: 10 % of the memory the head's job may use | Shared memory for the objects that Ray passes between processes on the head node. Objects beyond it are written to disk. |
| `--head-memory-budget-fraction FRACTION` | `0.9` | Fraction of the host's total memory that `--head-memory-in-gb` plus the memory already held by **other tenants of the same host** may occupy before a warning is logged at startup. `0` disables the check. Warns only — it never prevents the worker from starting. |
| `--runtime-env-pip-cache-size-gb GB` | `30` | Cap on Ray's runtime_env pip cache. Bigger cache = faster re-deploys. The worker applies it by exporting `RAY_RUNTIME_ENV_PIP_CACHE_SIZE_GB` for the Ray processes it starts itself, and Ray reads that cap **per node**, so which nodes it reaches depends on the mode. `single-machine`: the whole cluster. `slurm`: **the head node only** — the compute-node raylets start under `apptainer exec --cleanenv`, which is not given this variable, so they keep Ray's own default of 10 GB, and 10 is the figure to size compute-node scratch from. `external-cluster`: **inert**, because the Ray pods are created by the cluster operator; set the cap on the pod spec instead. Where it applies, a value of `0` or less is refused at startup. |
| `--runtime-env-setup-timeout-seconds SECONDS` | `3600` | From 0.16.208. How long the packages of one app may take to install on one node. Ray ends a longer installation, removes what is there and starts from nothing, three times in all. Raise it where the connection is slow or the packages are large. |
| `--no-ray-cleanup` |  | Skip clean-up of previous Ray cluster processes/data. Use with caution. |
| `--enable-container-runtime` |  | Opt-in: allow apps declared with `@bioengine.app(container_image=…)` to run inside a prebuilt container image as their Ray Serve runtime. **`single-machine` mode only.** Requires a rootful worker with podman + nvidia-container-toolkit; the worker generates a podman-compatible CDI spec at startup for GPU passthrough. Pip remains the default runtime. |

⚠ **`--mode single-machine` refuses its own default for `--head-num-cpus`, so
you must pass the flag.** In that mode the head node is the only node there is,
so 0 CPUs means nothing can run. From **0.16.171** the worker says which flag to
pass; before that it refused with `When running on a single machine,
'head_num_cpus' must be greater than 0`, which names an attribute rather than a
flag. `--head-num-cpus 2` is enough to start. The other two modes get their
workers elsewhere and are unaffected. In Python, `RayCluster(head_num_cpus=...)`
has the same default of 0.

**Usage reports of Ray.** In `single-machine` and `slurm` mode Ray sends none (from 0.16.208); `RAY_USAGE_STATS_ENABLED=1` in the worker's environment allows them. In `external-cluster` mode the worker does not start Ray and cannot switch them off: set `RAY_USAGE_STATS_ENABLED=0` on the Ray nodes.

### SLURM Job options (mode = `slurm`)

| Flag | Default | Description |
|---|---|---|
| `--image IMAGE` | image baked into the launcher | Container image used for Ray-worker `sbatch` jobs. Accepts `docker://...`, a local `.sif`, or an apptainer sandbox dir. |
| `--worker-workspace-dir PATH` | `--workspace-dir` | Workspace path bound inside each worker job's container. Required when the launch-side `--workspace-dir` is a local realpath that differs from the compute-node mount point. |
| `--default-num-gpus N` |  | GPUs per Ray-worker sbatch job. This one is still a **device count** — it sizes the SLURM allocation, not a deployment. What each app then claims out of that allocation is set per-deployment with `@bioengine.app(gpu_memory_mb=...)`. |
| `--default-num-cpus N` |  | CPUs per Ray-worker sbatch job. |
| `--default-mem-in-gb-per-cpu GB` |  | Memory per CPU. Total job memory = `num_cpus × mem_per_cpu`. |
| `--default-time-limit HH:MM:SS` |  | Wall time per sbatch job. |
| `--further-slurm-args=STR` |  | One string of extra sbatch directives, re-tokenised with `shlex.split` and emitted as one `#SBATCH` line each. Use for account, partition, qos, constraints, and reservations. **Join it with `=`**: `--further-slurm-args="-A <project> -C thin"` or `--further-slurm-args=--reservation=<name>`. Space-separated works only when the value contains a space, so a lone `--reservation=<name>` after a space exits 2 with `expected one argument` even when quoted — the shell removes the quotes and argparse sees a flag. |
| `--gpu-slurm-flag '--gres=gpu:{n}'` | `--gpus={n}` | Template for the GPU sbatch directive (`{n}` is replaced with the GPU count). Default works on Berzelius and generic clusters; switch to `--gres=gpu:{n}` for clusters that require gres. Empty string omits the directive (use when GPUs are requested via `--further-slurm-args`). |
| `--further-apptainer-args=STR` |  | Extra `apptainer exec` flags inside the worker job, e.g. `--further-apptainer-args="--bind /proj/<lab>:/proj/<lab>"`. Re-tokenised with `shlex.split`. Join with `=` for the same reason as `--further-slurm-args`. |

### Ray Autoscaler options

| Flag | Description |
|---|---|
| `--min-workers N` | Floor on Ray-worker nodes. `0` keeps the cluster idle until a deploy_app request comes in. While the worker has this many nodes or fewer it releases none, not even one that the site is about to cancel for low power. |
| `--max-workers N` | Ceiling on Ray-worker nodes. Prevents runaway scaling. |
| `--scale-up-cooldown-seconds SECONDS` | Cooldown between scale-up actions. |
| `--scale-down-check-interval-seconds SECONDS` | Interval between scale-down checks. |
| `--scale-down-threshold-seconds SECONDS` | Idle time before a worker node is scaled down. In `--mode slurm` a node whose GPU does nothing counts as idle even with a replica on it, see [hpc_apps.md § 3](hpc_apps.md). |
| `--enable-gpu-churn-brake` | Opt-in, `--mode slurm` only, **off by default and expected to stay off**. Stops re-provisioning a GPU worker for a replica that was given a GPU and never used it. A GPU counts as used if it drew power, or if a request ran or finished on its node (from 0.16.186). Work that an app starts in the background, and leaves running after its call has returned, is not seen while the GPU is idle. With this on, an app whose GPU counts as unused waits at least twice `--scale-down-threshold-seconds` for its next GPU instead of about one turn. Turn it on only where every deployment is long-running. |
| `--max-pending-workers N` | `--mode slurm` only, from 0.16.185. Default `4`. How many worker jobs may wait in the queue at once. The worker submits one job per GPU request that no node can take, so several GPUs are queued for at the same time instead of one after another. With several `--slurm-accounts` this is the limit **for each account**. Keep it within what each account may have pending. `1` gives the behaviour before 0.16.185: one job at a time. |
| `--slurm-accounts ACCOUNT[,ACCOUNT...]` | `--mode slurm` only, from 0.16.185. Unset by default. Accounts for worker jobs, in order of preference. A job goes to the first one, unless one of this worker's own jobs has waited there longer than `--account-overflow-after-seconds`; then it goes to the next. Do not also set `--account` or `-A` in `--further-slurm-args`: the worker refuses the combination. |
| `--account-overflow-after-seconds SECONDS` | Only with `--slurm-accounts`, from 0.16.185. Default `1800`. A job that has waited this long stays queued, and its request is also submitted under the next account. |
| `--gpu-min-power-watts WATTS` | `--mode slurm` only, from 0.16.183. Off by default. For sites that cancel GPU jobs drawing little power (NSC Berzelius documents 100 W, averaged, after the first hour). Set it to the site's floor and the worker releases such a job before the site cancels it, as long as it has more nodes than `--min-workers`. It changes when a replica loses its GPU, see [hpc_apps.md § 3](hpc_apps.md): one that draws little power keeps it until shortly before the site's limit, however busy it looks, because the site counts power and nothing else. A GPU that reports no power, such as a MIG instance, is never released for being idle. |
| `--gpu-power-ema-seconds SECONDS` | Only with `--gpu-min-power-watts`, from 0.16.183. Default `300`. Time constant of the power average. If the site does not publish its own, a shorter value releases earlier, which is the safe direction. |
| `--gpu-power-grace-seconds SECONDS` | Only with `--gpu-min-power-watts`, from 0.16.183. Default `3600`. How long after its start the site leaves a job alone. |

### Launcher-only flags (SLURM `start_hpc_worker.sh`)

These are **not** worker-process flags — they are consumed by the bash launcher and stripped before the args are forwarded to `python -m bioengine.worker`:

| Flag | Purpose |
|---|---|
| `--sandbox` | Build (or reuse) an apptainer sandbox dir from the docker reference and use it as the image. Required on most RHEL-8 / Rocky-8 HPC systems where `yama.ptrace_scope=2` breaks the default `apptainer build` SIF path. First build is ~10 min and ~10 GB; cached under `<workspace-dir>/images/`. |
| `--apptainer-cachedir PATH` / `--singularity-cachedir PATH` | Override the apptainer/singularity cache location (default `<workspace-dir>/images/`). Useful when scratch is faster than the workspace dir. Both flags are stripped from the args forwarded to the Python worker. |

These two are the only flags the launcher *unconditionally* strips. They are not the only flags it *reads*: `--debug` is read by the launcher — it decides the bind of the current checkout — and whatever spelling you typed is then stripped too. A bare `--debug` is re-added **only when the result is on**; when it is off, nothing about `--debug` reaches the worker. So the forwarded form never depends on how you typed it. Its accepted and refused spellings are in the [`--debug` row](#python--m-bioengineworker--worker-process) above.

### Examples

```bash
# Single-machine, 1 GPU (Docker)
python -m bioengine.worker \
    --mode single-machine \
    --head-num-cpus 4 \
    --head-num-gpus 1 \
    --client-id bioengine-worker-lab

# SLURM head (typically wrapped by start_hpc_worker.sh + sbatch)
python -m bioengine.worker \
    --mode slurm \
    --workspace-dir /home/me/.bioengine \
    --client-id bioengine-worker-berzelius \
    --head-num-cpus 4 --head-num-gpus 0 --head-memory-in-gb 16 \
    --default-num-gpus 1 --default-num-cpus 8 --default-mem-in-gb-per-cpu 8 \
    --default-time-limit 04:00:00 \
    --min-workers 0 --max-workers 4 --scale-down-threshold-seconds 300 \
    --further-slurm-args="-A naiss-2024-99-999 -C thin"

# External Ray cluster (KubeRay)
python -m bioengine.worker \
    --mode external-cluster \
    --head-node-address 10.0.0.100 \
    --client-server-port 10001 \
    --client-id bioengine-worker-k8s
```
