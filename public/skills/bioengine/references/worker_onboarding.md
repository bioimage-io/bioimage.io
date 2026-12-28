# BioEngine worker onboarding

This is the playbook an AI agent runs when the user wants to **start a new BioEngine worker** from scratch. It covers environment selection, the right deployment command, registration, and a 7-check readiness test you must run before declaring the worker ready.

Do not skip the readiness checks. A worker that starts is not necessarily a worker that works.

---

## 0. Hard constraints to surface up front

Mention these to the user before they pick a mode, so they know what they will need:

- **External-cluster mode**: Ray Client requires the worker image's Ray version to **exactly match** the cluster's Ray version. The published image `ghcr.io/aicell-lab/bioengine-worker:0.16.207` ships Ray `2.55.1`, which is the `ARG RAY_VERSION` in the worker repo's `docker/worker.Dockerfile`. Re-read it there when you bump the tag: nothing checks that this sentence keeps up. For any other cluster Ray version the user must build a thin overlay image first (covered in §3c below).
- **SLURM mode**: needs login-node access, a SLURM allocation for the requested CPUs / GPUs / wall time, and Apptainer or Singularity available on compute nodes.
- **Single-machine mode**: needs Docker, Podman, Apptainer, or Singularity on the host. GPU support requires the NVIDIA Container Toolkit.
- **All modes**: the user needs an **admin** Hypha token (not read-only) to register the worker and to create the optional facility dashboard artifact. If they paste a token whose `permission` is anything other than `admin`, registration silently fails.

If any of these is a blocker for the user's environment, stop and resolve it before issuing the deployment command.

---

## 1. Identify the environment

Ask the user 2–3 questions and pick the deployment mode:

| User answer | Mode | Why |
|---|---|---|
| "I have a laptop / workstation / single GPU server" | `single-machine` | One node, Docker-friendly, no scheduler |
| "I have an HPC account with SLURM" | `slurm` | Login node submits jobs via `sbatch` |
| "I have a Kubernetes cluster (or Ray cluster) already running" | `external-cluster` | Worker connects via Ray Client |

If unsure, ask explicitly:
1. Is it a single machine, or a cluster?
2. If cluster: is it managed by SLURM, Kubernetes, or something else?
3. Are GPUs available? How many?

---

## 2. Get a Hypha token

The worker authenticates to https://hypha.aicell.io with a JWT. The full login + workspace + token-minting recipes (browser login flow, `create_workspace`, the BioEngine worker's own admin / read_write / 30-day expiration conventions) live in [SKILL.md § Token](../SKILL.md#token) and [hypha_setup.md](hypha_setup.md). Read that subsection if you're bootstrapping a new user from zero — it covers:

- `hypha_rpc.login()` browser flow with `login_callback` for headless agents
- `server.create_workspace({"id": "...", "persistent": True})` for lab/facility deployments
- `server.generate_token({"permission": "admin", "expires_in": 3600*24*30})` for the worker's bootstrap token
- `server.generate_token({"permission": "read_write", "expires_in": 3600*24*30})` for app tokens

For the worker specifically:

- Use an **admin** token (the worker mints app + service tokens internally; needs admin to do that).
- 30-day expiration is the BioEngine default — long enough that the worker doesn't need re-bootstrapping during normal operation, short enough to bound the blast radius if leaked.
- Store it in `.env` in the folder the worker starts from: `python get_token.py --permission admin` writes it there (see [hypha_setup.md § 1](hypha_setup.md#1-run-scriptsget_tokenpy-no-copy-paste)), and `set -a; source .env; set +a` loads it. Never paste the value into a command. The workspace name is encoded in the JWT and is auto-detected by the worker on startup.

If the user has already done the login and has a token, skip the whole flow and just collect the env var from them.

---

## 3. Pick the deployment command

### 3a. Single-machine (Docker)

> **If the user has the `bioengine` CLI installed, there is a shortcut.**
> `bioengine worker start -- --mode single-machine --head-num-cpus 4 --head-num-gpus 1`
> builds and runs the `docker run` below for you — correct mounts, `--shm-size`, GPU flags,
> and the token passed through the environment rather than the command line. Add `-d` to
> detach, `--dry-run` to see the command without running it, and use
> `bioengine worker stop` / `bioengine worker logs -f` to manage it. See
> [cli_reference.md § `bioengine worker`](cli_reference.md#bioengine-worker--run-the-worker-container).
> Note the image it picks tracks the *installed* `bioengine` version, so pass `--image` to
> pin a different tag. The hand-written form below stays the reference for hosts without
> the CLI, and for every non-default flag.

Pick the latest worker image tag from `https://github.com/aicell-lab/bioengine/pkgs/container/bioengine-worker`. The examples below name the tag that was current when this page was written, so check that list and substitute a newer one if there is one.

**Two images to choose between.** Both run the same worker with the same flags; they differ only in what is already installed.

| Image | Use when |
|---|---|
| `ghcr.io/aicell-lab/bioengine-worker:<version>` | The default. Each app's environment is built by Ray on first deploy, so the first model takes minutes before it serves. |
| `ghcr.io/aicell-lab/model-runner:2.11.13` | Running bioimage.io models. The model-runner dependencies are preinstalled, so the first deploy skips the environment build and the model serves in well under a minute. |

Swap the image name and change nothing else:

```bash
docker run -d --name bioengine-worker \
  --restart unless-stopped --shm-size=8g --memory=28g --gpus=all \
  -v $HOME/.bioengine:/.bioengine \
  -e HYPHA_TOKEN \
  ghcr.io/aicell-lab/model-runner:2.11.13 \
  python -m bioengine.worker --mode single-machine \
    --head-num-cpus 4 --head-num-gpus 1 --head-memory-in-gb 16
```

Pass `-e HYPHA_TOKEN` with no value so the token comes from your environment — a token written as `-e HYPHA_TOKEN=<value>` is world-readable in `/proc/<pid>/cmdline` for the container's whole life.

> **Set both memory flags, and know that only one of them is a limit.** `--head-memory-in-gb` is a Ray *scheduling reservation* — the same shape as `gpu_memory_mb` for apps. Ray hands out work believing it has that much, and nothing stops the container exceeding it. `--memory` is the container's cgroup limit and is the part that actually bounds the process.
>
> Setting only the reservation is the common mistake, and on a shared machine it is the expensive one. Ray sizes its own memory monitor from `min(cgroup limit, host total)`, so with no `--memory` it measures itself against **the whole machine** and only starts shedding its own tasks at 95% of it — long after the kernel's OOM killer has begun acting. And when the kernel does act it kills Ray's workers first, because Ray marks them `oom_score_adj: 1000` so that a kill costs a retriable task. On a box running only BioEngine that is correct behaviour. On a shared box it means your worker is repeatedly killed for somebody else's allocation.
>
> Keep `--memory` **above** `--head-memory-in-gb`, or Ray schedules into memory it cannot get. A workable rule is reservation + shared-memory size + ~4 GB of overhead: the examples here reserve 16 GB with an 8 GB `--shm-size`, hence `--memory=28g`. Ray's object store lives in shared memory and counts against the same cgroup, which is why it is in the sum.
>
> `bioengine worker start` applies a memory cap for Docker and Podman only. For `apptainer`, `singularity` and `native` it **refuses** an explicit `--memory` rather than silently dropping it, so a command that looks accepted never is. Apptainer does have `--memory` of its own on `run`/`exec`/`shell`, alongside `--memory-reservation` (documented as a soft limit), `--memory-swap` and `--oom-kill-disable`. Those apply cgroups, so as a non-root user they need cgroups v2 in unified mode with systemd delegation, which Ubuntu 22.04, Debian 11 and Fedora 31+ give you by default. On a cgroups v1 host they are root-only. So on a cluster you can either pass apptainer's own `--memory`, or cap the runtime from outside the worker with a systemd `MemoryMax=` or the cgroup your scheduler places the job in: `systemd-run --user --scope -p MemoryMax=28G -- apptainer exec ...`.

Two things to know before you pick it.

Each tag bakes **one** BioEngine version, recorded in the image's `io.bioengine.version` label and its `BIOENGINE_VERSION` env var. The tag itself is the *model-runner app* version, so it tells you nothing about which worker you get — read the label. A tag is immutable, so a newer worker release only reaches this image when someone rebuilds, and that rebuild needs a new app version to be publishable at all.

And `test(custom_environment=True)` does not work in single-machine mode in either image, because `mamba` is absent — neither is `conda`, and `micromamba` is not accepted even when present (it takes `create` rather than `env create`, so its argv shapes are untested). **Since model-runner 2.11.9 the call is refused by name** rather than failing obscurely: `get_test_status(...)["result"]` comes back as `{"error": "Cannot test '<model_id>' with custom_environment=True: this model-runner image installs none of ['mamba', 'conda'] …"}`, which names the two implementations it looked for, says the limitation is the deployment's and not the model's, states that no test was run and no report was produced, and tells you to re-run with `custom_environment=False`. Earlier versions let the missing binary surface from deep in the call, and the service rendered it as a `status="failed"` **validation report about the model** — so the image's limitation read as the model being broken. Pass `custom_environment=False` explicitly either way: `None` inherits from the model's published report, which silently routes foundation models down the custom path.

**Foreground (interactive — good for first runs, easy to Ctrl+C):**

```bash
docker run --rm -it \
  --user $(id -u):$(id -g) \
  --shm-size=8g \
  --memory=28g \
  --gpus=all \
  -v $HOME/.bioengine:/.bioengine \
  -e HYPHA_TOKEN \
  ghcr.io/aicell-lab/bioengine-worker:0.16.207 \
  python -m bioengine.worker \
    --mode single-machine \
    --head-num-cpus 4 \
    --head-num-gpus 1 \
    --head-memory-in-gb 16
```

**Detached (production / agent automation — survives session close, addressable by name):**

```bash
docker run -d --name bioengine-worker \
  --restart unless-stopped \
  --user $(id -u):$(id -g) \
  --shm-size=8g \
  --memory=28g \
  --gpus=all \
  -v $HOME/.bioengine:/.bioengine \
  -e HYPHA_TOKEN \
  ghcr.io/aicell-lab/bioengine-worker:0.16.207 \
  python -m bioengine.worker \
    --mode single-machine \
    --head-num-cpus 4 \
    --head-num-gpus 1 \
    --head-memory-in-gb 16

# Inspect:  docker logs -f bioengine-worker
# Stop:     docker stop bioengine-worker && docker rm bioengine-worker
```

- Omit `--gpus=all` if the host has no GPU.
- Restrict to specific GPUs with `--gpus '"device=0,1"'` (note the doubled quoting; required by Docker's CLI parser).
- Replace `--gpus=all` with `--device nvidia.com/gpu=all` on Podman.
- Use `apptainer exec --nv` on HPC login nodes that have no Docker.
- If you need more than one worker on the same host, give each its own `$HOME/.bioengine-<name>` volume and `--name`.

> **Stable worker identity — `--client-id`.** By default the worker gets a random client_id each restart (e.g. `SemhzYTvD8aj8tZ5M7Rasj`) and its full Hypha service ID drifts: `<workspace>/<random>:bioengine-worker`. Anything that hard-codes the service ID — a [custom dashboard](custom_dashboard.md), an upstream script, a saved URL — breaks the next time the worker restarts. **For any persistent deployment, pass a stable `--client-id`** as the last python argument:
>
> ```bash
> python -m bioengine.worker \
>     --mode single-machine \
>     --head-num-cpus 4 \
>     --head-num-gpus 1 \
>     --client-id bioengine-worker-<facility>     # ← pin this
> ```
>
> The full worker CLI is `python -m bioengine.worker --help` inside the image: `docker run --rm ghcr.io/aicell-lab/bioengine-worker:<version> python -m bioengine.worker --help` (or `bioengine worker start -- --help`).

### 3b. SLURM

The launcher script `start_hpc_worker.sh` wraps a `python -m bioengine.worker --mode slurm` invocation: it loads the apptainer/singularity image, binds SLURM binaries and the workspace dir, then submits Ray-worker jobs via `sbatch` on demand. Everything after the script name is forwarded straight to the worker's argparse, **except**:

- two launcher-only flags the script consumes and strips, so the worker never sees them: `--sandbox` and `--apptainer-cachedir` / `--singularity-cachedir`;
- `--debug`, which the script **reads, validates and rewrites** rather than passing along as typed, because it also decides whether the current checkout is bound over the image. It is the one flag whose accepted spellings differ from the worker's own: it takes an optional boolean value (`--debug false` turns it off), and it refuses a non-boolean value, an empty value, or an abbreviation like `--deb`, exiting non-zero instead of starting. On the way out the script strips whichever spelling you used and re-adds a plain `--debug` **only when the result is on**, so with `--debug false` nothing about the flag reaches the worker at all, and what the worker sees never depends on how you typed it. The full list is in the [`--debug` row of the CLI reference](cli_reference.md#python--m-bioengineworker--worker-process).

Debug mode is not only a log level under the launcher: when it is on, the script binds the current working directory over `/app` in the container, which is what makes a run exercise your checkout instead of the image's copy.

Minimal invocation (downloads + runs the script from `main`):

```bash
set -a; source .env; set +a   # HYPHA_TOKEN (admin), written by get_token.py --permission admin

bash <(curl -s https://raw.githubusercontent.com/aicell-lab/bioengine/main/scripts/start_hpc_worker.sh) \
    --mode slurm \
    --workspace-dir $HOME/.bioengine \
    --client-id bioengine-worker-<facility> \
    --head-num-cpus 4 \
    --head-num-gpus 0 \
    --head-memory-in-gb 16 \
    --default-num-gpus 1 \
    --default-num-cpus 8 \
    --default-mem-in-gb-per-cpu 8 \
    --default-time-limit 04:00:00 \
    --min-workers 0 \
    --max-workers 4 \
    --scale-down-threshold-seconds 300 \
    --further-slurm-args="-A <project> -C thin"
```

Key knobs (most are forwarded directly to `python -m bioengine.worker` — see [cli_reference.md → `python -m bioengine.worker`](cli_reference.md#python--m-bioengineworker--worker-process) for the full list):

| Flag | Purpose | Notes |
|---|---|---|
| `--workspace-dir PATH` | Shared FS path the head binds and mounts on every SLURM job | Must be on a filesystem readable from compute nodes. Default `$HOME/.bioengine`. |
| `--client-id NAME` | Stable Hypha client_id (and therefore stable service ID across restarts) | Without it, the service ID changes every restart. **Always set for persistent SLURM deployments.** |
| `--head-num-cpus / --head-num-gpus / --head-memory-in-gb` | Resources Ray pretends the head has (it runs on the login node) | Login-node policy usually forbids long-running compute, so the head is coordination-only: keep `--head-num-gpus 0`. |
| `--default-num-gpus / --default-num-cpus / --default-mem-in-gb-per-cpu / --default-time-limit` | Defaults baked into every `sbatch` Ray-worker submission | Per-deployment overrides are possible later but these are the cluster's "house" allocations. |
| `--min-workers / --max-workers / --scale-down-threshold-seconds` | Autoscaler bounds | `--min-workers 0` keeps the cluster idle until a deploy_app request comes in. |
| `--further-slurm-args=<one string>` | Extra `sbatch` directives appended to every Ray-worker job | **Join it with `=`**, one string, not multiple tokens. Use for `-A <project>` (account), `-C thin` (constraint), `-p <partition>`, `--qos=<qos>`, `--reservation=<name>`. Quoting after a space is not enough on its own — see the `expected one argument` row in §troubleshooting. |
| `--gpu-slurm-flag '--gres=gpu:{n}'` | Use `--gres=gpu:N` instead of `--gpus=N` for the sbatch GPU directive | Default `--gpus={n}` works on Berzelius and generic clusters; switch to `--gres=gpu:{n}` for clusters that require it (some Slurm setups). Pass `''` to omit entirely when GPUs are requested via `--further-slurm-args`. |
| `--further-apptainer-args=<one string>` | Extra flags forwarded to `apptainer exec` inside each worker job | Useful for `--bind /proj/<lab>:/proj/<lab>` to expose extra filesystems. Join with `=`, for the same reason as `--further-slurm-args`. |
| `--sandbox` | **Launcher-only.** Build/reuse an apptainer sandbox dir instead of pulling a SIF | See below; required on most RHEL-8 HPC systems. |

#### `--sandbox` — required on most HPC systems

Most RHEL-8 / Rocky-8 HPC systems set `kernel.yama.ptrace_scope = 2`, which breaks the default `apptainer pull` → SIF path (`proot` / `mksquashfs` can't trace inside themselves). Symptoms during script startup: an opaque `apptainer build` failure under `~/.apptainer/cache` or a hang.

**Fix:** pass `--sandbox` to the launcher. The script then `apptainer build --sandbox <dir> docker://...` once into `<workspace-dir>/images/<image>-sandbox/` and reuses that directory on subsequent starts. The first build is ~10 min and ~10 GB; pre-stage it before submitting if start-up time matters. The `--sandbox` flag is stripped before the args are forwarded to the Python worker.

Both `--apptainer-cachedir` and `--singularity-cachedir` are similarly launcher-only and are stripped from the forwarded args. Use them to redirect the cache off the default `<workspace-dir>/images/` (e.g. onto a faster local scratch).

#### Running the head from inside `sbatch`

Login-node policy on most HPC sites forbids long-running processes, so the head itself should run as an sbatch job on the CPU partition (the head is coordination-only — `--head-num-gpus 0`). Wrap the `bash <(curl …)` line in a script and submit it:

```bash
#!/bin/bash
#SBATCH -A <project>
#SBATCH -p <cpu-partition>
#SBATCH -c 4
#SBATCH --mem=16G
#SBATCH -t 72:00:00
#SBATCH -J bioengine-head

source ~/.env   # loads HYPHA_TOKEN
bash <(curl -s https://raw.githubusercontent.com/aicell-lab/bioengine/main/scripts/start_hpc_worker.sh) \
    --mode slurm \
    --client-id bioengine-worker-<facility> \
    --sandbox \
    --further-slurm-args="-A <project> -C thin" \
    # … rest of the knobs above
```

Tell the user: their SLURM account must hold allocation for the head job **and** the Ray-worker jobs it spawns. Multi-project users should pass the right `-A` explicitly via `--further-slurm-args` (use `projinfo` to enumerate accounts).

### 3c. External-cluster (KubeRay or any existing Ray cluster)

**Hard constraint**: Ray Client requires the **driver image's Ray version to exactly match the cluster's Ray version**. The published image `ghcr.io/aicell-lab/bioengine-worker:0.16.207` ships **Ray 2.55.1**.

If the cluster runs a different Ray version, build a matching image first:

```bash
# Fast: overlay the published image (pulls ~all of it, swaps only the Ray + env layers)
docker build \
  --build-arg BIOENGINE_IMAGE=ghcr.io/aicell-lab/bioengine-worker:0.16.207 \
  --build-arg RAY_VERSION=<cluster-ray-version> \
  -f docker/worker-ray-overlay.Dockerfile \
  -t bioengine-worker:0.16.207-ray<cluster-ray-version> .
```

The supported Ray range is `>=2.33.0, <3.0.0`. After building, push to a registry your Kubernetes cluster can pull from.

Then run the worker (locally or as a Kubernetes `Deployment`):

```bash
python -m bioengine.worker \
  --mode external-cluster \
  --head-node-address ray://<head-svc> \
  --client-server-port 10001 \
  --client-id bioengine-worker-k8s
```

`--head-node-address` accepts the bare `ray://<host>` form; the port comes from `--client-server-port` (default `10001`). Recommended for production: deploy as a Kubernetes Deployment with a 10 Gi PVC mounted at `/.bioengine`. See the BioEngine README for a complete YAML.

---

## 4. Wait for the worker to register

The worker logs include lines like:

```
[bioengine.worker] registered as service: <workspace>/<client-id>:bioengine-worker
[bioengine.worker] is_ready: True
```

Pull the **full service ID** (`<workspace>/<client-id>:bioengine-worker`) out of the logs — you will need it for the readiness checks and for telling the user how to call their worker.

Smoke test that the worker is callable:

```bash
bioengine call <workspace>/<client-id>:bioengine-worker get_status --json
```

If this hangs or errors, the worker has not finished registering — wait 30 seconds and retry, then inspect logs.

---

## 5. Readiness checklist (7 checks)

Run all seven before telling the user "your worker is ready." Each is a single Python snippet you can execute with `hypha-rpc`.

> **`run_code` API contract — read before writing any check.** `run_code(code=..., remote_options={...})` schedules a Ray task that imports the code string, looks up a top-level function named **`analyze`** (literal), calls it with no arguments, and returns its value in `result["result"]`. Three rules that catch every agent the first time:
> 1. The function MUST be named `analyze`. Anything else raises `Object 'analyze' is not callable: None` — a misleading error that does not name the missing symbol.
> 2. The function MUST return a JSON-serialisable value. `print(...)` lands in the worker logs, not the return.
> 3. Ray resource options go through `remote_options={"num_cpus": ..., "num_gpus": ...}`, **not** as direct kwargs. `num_gpus` is correct *here* and is not a leftover: `remote_options` is passed straight to Ray's own task API, which still counts devices. The `gpu_memory_mb` rewrite in bioengine 0.15.0 applies to `@bioengine.app` only. Don't "fix" this line.
>
> All seven checks below follow this contract.

```python
# Common setup for all checks
import asyncio, os
from hypha_rpc import connect_to_server

SERVER = "https://hypha.aicell.io"
TOKEN  = os.environ["HYPHA_TOKEN"]
WORKER = "<workspace>/<client-id>:bioengine-worker"   # from §4

async def get_worker():
    server = await connect_to_server({"server_url": SERVER, "token": TOKEN})
    return server, await server.get_service(WORKER)
```

### C1 — Worker reachable

```python
async def c1():
    _, w = await get_worker()
    s = await w.get_status()
    assert s["is_ready"] is True
    assert s["worker_mode"] in {"single-machine", "slurm", "external-cluster"}
    return s
```

**Expected**: `is_ready == True`. If `False`, the worker process is up but the Ray cluster has not finished registering — wait, retry, then inspect logs.

### C2 — CPU compute

```python
async def c2():
    _, w = await get_worker()
    code = "def analyze():\n    return 2 + 2"
    out = await w.run_code(code=code, remote_options={"num_cpus": 1})
    assert out["result"] == 4
    return out
```

**Expected**: `run_code` executes a trivial Python expression on a Ray task and returns the output. Failure usually means the Ray cluster is unreachable from the worker process.

### C3 — GPU available (conditional)

Skip if the user said they have no GPU. Otherwise:

```python
async def c3():
    _, w = await get_worker()
    s = await w.get_status()
    total = s["ray_cluster"]["cluster"]["total_gpu"]
    assert total > 0, f"No GPUs detected; expected at least one (worker_mode={s['worker_mode']})"
    code = (
        "def analyze():\n"
        "    import torch\n"
        "    x = torch.ones(1024, 1024, device='cuda')\n"
        "    y = (x @ x).sum()\n"
        "    return {'cuda_available': torch.cuda.is_available(),\n"
        "            'device_count': torch.cuda.device_count(),\n"
        "            'ran_on': str(y.device),\n"
        "            'name': torch.cuda.get_device_name(0),\n"
        "            'peak_mb': round(torch.cuda.max_memory_allocated() / 2**20)}\n"
    )
    return await w.run_code(code=code, remote_options={"num_gpus": 1})
```

**Expected**: `cuda_available: True`, `device_count >= 1`, `ran_on` starting `cuda`, `peak_mb > 0`. If `total_gpu == 0`, the host has no GPU, or the container was started without `--gpus=all`, or the GPU is masked by `CUDA_VISIBLE_DEVICES`. Inspect those in order.

> **`cuda.is_available()` is a check on the host, not on your computation.** It answers "is there a usable driver and device here", and it stays `True` while your code runs entirely on CPU — which is the actual failure mode you are trying to rule out, and it is silent. That is why the snippet above allocates a tensor, does work on it, and reports `ran_on` and `peak_mb`: those come from the tensor, so they cannot be true unless the device was used. Carry the same habit into apps (`assert next(model.parameters()).is_cuda`, `assert out.device.type == "cuda"`).
>
> Do **not** substitute a GPU utilisation reading for this. NVML averages over roughly a 1 second window, so a short call reads `0%` on a card that just ran it, and 0% looks identical to CPU fallback.

### C4 — Outbound network from a Ray task

```python
async def c4():
    _, w = await get_worker()
    code = (
        "def analyze():\n"
        "    import httpx\n"
        "    r = httpx.get('https://hypha.aicell.io/health', timeout=10)\n"
        "    return r.status_code\n"
    )
    out = await w.run_code(code=code, remote_options={"num_cpus": 1})
    assert out["result"] == 200
    return out
```

**Expected**: HTTP 200. If a Ray task cannot reach the Internet, apps that download model weights, stream from OME-Zarr archives, or talk to Hypha at runtime will all fail.

### C5 — App working dir writable

```python
async def c5():
    _, w = await get_worker()
    code = (
        "def analyze():\n"
        "    from pathlib import Path\n"
        "    p = Path('/.bioengine/onboarding-test.txt')\n"
        "    p.write_text('hello')\n"
        "    txt = p.read_text(); p.unlink()\n"
        "    return txt\n"
    )
    out = await w.run_code(code=code, remote_options={"num_cpus": 1})
    assert out["result"] == "hello"
    return out
```

**Expected**: the file roundtrips. If write fails, the workspace dir was not mounted (`-v $HOME/.bioengine:/.bioengine`), or the user lacks write permission, or the PVC (Kubernetes) was not attached.

### C6 — Datasets server reachable (conditional)

Skip if the user does not need the BioEngine datasets server. Otherwise:

```python
async def c6():
    _, w = await get_worker()
    datasets = await w.list_datasets()
    assert isinstance(datasets, (list, dict))
    return datasets
```

**Expected**: a list or dict of available datasets (empty is acceptable on a fresh deployment). If this raises, the datasets server URL is not configured.

### C7 — Hypha artifact creation in the user's workspace

This is the prerequisite for the custom dashboard step (see `custom_dashboard.md`). If C7 fails, the dashboard step cannot run.

```python
async def c7():
    server = await connect_to_server({"server_url": SERVER, "token": TOKEN})
    am = await server.get_service("public/artifact-manager")
    ws = server.config.workspace
    alias = "bioengine-onboarding-test"
    art = await am.create(
        type="application",
        alias=alias,
        manifest={"name": "Onboarding probe", "type": "application"},
        stage=True,
    )
    await am.delete(art.id)
    return art.id
```

**Expected**: artifact ID returned, then cleanly deleted. If `create` raises a permission error, the Hypha token is read-only — generate a new admin token (`permission='admin'`).

### Reporting back to the user

After all checks pass, present a short summary table to the user with the worker's mode, geo location, total CPUs / GPUs / memory, deployment mode, and Ray version (all from `get_status()`).

---

## 6. Common failures and fixes

| Symptom | Likely cause | Fix |
|---|---|---|
| `RuntimeError: Ray Client version mismatch (driver=X, server=Y)` (external-cluster) | Image Ray version ≠ cluster Ray version | Rebuild the image with `--build-arg RAY_VERSION=<cluster>`; push; update Deployment |
| `is_ready: false` 60 s after start | Ray head still booting, or external Ray cluster unreachable | Wait, then re-run C1. If still false: check the Ray dashboard, check `connection-address` |
| C3 returns `cuda_available: false` | No `--gpus=all`, or no NVIDIA Container Toolkit, or wrong CUDA driver | Add `--gpus=all` (Docker) or `--nv` (Apptainer); install [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/install-guide.html) |
| `Permission denied` on C5 | Mount path owned by root or PVC not attached | Run docker with `--user $(id -u):$(id -g)`; verify PVC binding in Kubernetes |
| C7 returns `403 Forbidden` | Token has insufficient permissions | Re-issue token with `permission='admin'` and 30-day expiry |
| SLURM job pending forever | No allocation for requested GPU/time | Lower `--default-num-gpus` or `--default-time-limit`; check `sinfo` for partition; verify the right `-A <project>` via `--further-slurm-args` |
| `Multiple services found` when calling worker | More than one worker registered with the same alias | Pass the full service ID `<workspace>/<client-id>:bioengine-worker`, not just the alias |
| `get_status()` reports `total_memory: 0` in single-machine Docker mode | Ray's auto-detection mis-reads cgroups in some Docker setups (other resource fields are fine) | Cosmetic; not a worker fault. The CPU and GPU counts in the same payload are still correct, so the dashboard / scheduler aren't affected — only the memory card on the dashboard renders as `0 GB / 0 GB`. |
| SLURM launcher fails during `apptainer pull` or hangs in `apptainer build` (RHEL-8 / Rocky-8) | Kernel `yama.ptrace_scope=2` breaks the default `proot/mksquashfs` SIF build path | Add `--sandbox` to the launcher invocation; it builds an apptainer sandbox dir (no proot needed) and caches it at `<workspace-dir>/images/`. See §3b. |
| `--further-slurm-args` raises `expected one argument` or `unrecognized arguments` | The value is a separate token that looks like a flag. Quoting does **not** fix this by itself: the shell strips the quotes, and argparse only accepts a flag-shaped value if it contains a space — so `"-A <project> -C thin"` works while `"--reservation=<name>"` still exits 2 | Join with `=`: `--further-slurm-args=--reservation=<name>`, or `--further-slurm-args="-A <project> -C thin"`. `shlex.split` re-tokenises either. Same for `--further-apptainer-args`. |
| Ray-worker jobs are cancelled by root about an hour in, for low power efficiency | Sites that bill GPU time cancel jobs holding an idle GPU. A worker with no deployment yet draws idle power and looks like a stalled job; NSC Berzelius cancels below a 90 W moving average and exempts only jobs younger than an hour, interactive jobs, and jobs inside a reservation | Submit into an exempt reservation: `--further-slurm-args=--reservation=<name>` (on Berzelius, `safe`). Confirm it admits you first with `sbatch --test-only --reservation=<name> ...`, which creates no job. Scaling idle workers down sooner (`--scale-down-threshold-seconds`) reduces the exposure but does not exempt you. |
| Worker exits cleanly after a brief Hypha 503 / upstream outage | WebSocket reconnect timeout is ~100 s; longer Hypha blips trigger a clean shutdown | Re-submit the sbatch / restart the process. Hypha artifacts persist, but Ray Serve deployments **do not auto-recover** — see §7. |
| `am.get_file(path=...)` raises `unexpected keyword argument 'path'` | The artifact-manager API uses `file_path=`, not `path=` | Call `await am.get_file(artifact_id=..., file_path="manifest.yaml")`. |
| `list_services({"type": "bioengine-apps"})` returns 0 entries despite a running app | Service type is **singular** `bioengine-app` (worker is `bioengine-worker`) | Use `{"type": "bioengine-app"}`. To enumerate apps on a specific worker, prefer `worker.get_app_status(None)`. |

---

## 7. After the worker is ready

Once all 7 checks pass:

- Direct the user to the [BioEngine worker admin page](https://bioimage.io/#/bioengine/worker-admin) to manage their worker, or
- If they asked for a branded dashboard (facility / lab), load **`custom_dashboard.md`** and follow it.
- If they want to deploy an app, load the matching app subskill in `apps/` or follow [build-app.md](build-app.md).

Always remind the user to keep their `HYPHA_TOKEN` private and to rotate it before expiry.

### Worker restarts and app recovery

The Hypha artifact-manager persists every uploaded app artifact, so artifacts survive a worker restart. **Ray Serve deployments do not.** When the worker comes back up it logs `No existing Ray Serve applications needed recovery.` and registers `<workspace>/bioengine-worker` with no apps running.

To bring previously-deployed apps back, either:

1. **Manual re-deploy** — call `worker.deploy_app(artifact_id=..., application_id=..., version=..., hypha_token=...)` (or `bioengine apps run …`) again, passing the **same `application_id`** as before so the service ID resolves to the same name.
2. **Auto-deploy on startup** — pass `--startup-applications '{"artifact_id": "<ws>/my-app", "application_id": "my-app"}'` (one JSON object per `--startup-applications` value, repeatable) when launching the worker. The worker then deploys those apps as part of its bring-up before flipping `is_ready: True`.

For production SLURM deployments the auto-deploy path keeps recovery hands-off across short outages and head-job rotations.

### Leave a feedback report

Worker setup generates the richest feedback in this skill — cluster gotchas, undocumented flags, broken script paths. **If bringing the worker up required reading source, working around a bug, or more than ~3 trial-and-error cycles, file a feedback report.** See [the feedback-report section of history.md](history.md#leave-a-feedback-report) for the template and submit snippet.

Tags that help triage worker-setup reports: `worker-setup`, the mode (`slurm` / `single-machine` / `external-cluster`), and `cluster:<name>` (Berzelius, Dardel, KTH, deNBI, your-site).
