# Set up a BioEngine worker

What this covers: starting your own BioEngine worker on a workstation, a SLURM cluster or an existing Ray cluster, checking that it works, and an optional branded dashboard.
Read this when: the user has their own hardware and wants to run apps on it. To run models, screen, fine-tune or track cells on the public apps, skip this file: those need no worker of the user's own.

## What a worker is

A BioEngine worker is a long-running process that connects to a Ray cluster and registers itself on Hypha as `<workspace>/<client-id>:bioengine-worker`. It serves apps through Ray Serve and answers admin calls (`deploy_app`, `get_status`, `get_app_status`, `stop_app`) over Hypha RPC.

## Pick the mode

| The user has | Mode | Runtime |
|---|---|---|
| a laptop, workstation or single GPU server | `single-machine` | Docker, Podman, Apptainer or Singularity on the host; GPUs need the NVIDIA Container Toolkit |
| an HPC account on a SLURM cluster | `slurm` | Apptainer or Singularity on the compute nodes; Ray workers scale as SLURM jobs |
| a running Ray cluster (typically KubeRay on Kubernetes) | `external-cluster` | the worker connects with Ray Client |

If it is not clear, ask once: single machine or cluster; if a cluster, SLURM, Kubernetes or something else; are there GPUs, and how many.

Constraints to tell the user before they choose:

- **Every mode needs an admin Hypha token.** The worker mints app and service tokens itself, so a `read_write` token is not enough and registration fails. The token page is `https://bioimage.io/#/bioengine/token`; [hypha_setup.md](hypha_setup.md) has the scripted route and how to create a workspace for a lab or facility.
- **`external-cluster`**: the worker image's Ray version must equal the cluster's Ray version exactly. For any other Ray version, build the thin overlay image described in [worker_onboarding.md § 3c. External-cluster (KubeRay or any existing Ray cluster)](worker_onboarding.md#3c-external-cluster-kuberay-or-any-existing-ray-cluster).
- **`slurm`**: login-node access, an allocation for the CPUs, GPUs and wall time requested, and Apptainer or Singularity on the compute nodes.

## Start it

Two routes give the exact command for each mode:

- **The setup wizard** at `https://bioimage.io/#/bioengine/worker-setup` builds the Docker, SLURM or Kubernetes command interactively. Send a person there.
- **[worker_onboarding.md § 3. Pick the deployment command](worker_onboarding.md#3-pick-the-deployment-command)** has the command per mode for an agent to run. On a single machine the CLI wraps the container: `bioengine worker start`, `bioengine worker logs`, `bioengine worker stop`. Everything after `--` goes to the worker itself; `bioengine worker start -- --help` lists those options.

Two rules that break a first start:

- `--mode single-machine` refuses a head CPU count of 0, and 0 is the default. Always pass `--head-num-cpus` above 0.
- A value for `--further-slurm-args` or `--further-apptainer-args` that starts with `-` must be joined with `=`: `--further-slurm-args=--reservation=<name>`, or quoted with a space inside, `--further-slurm-args="-A <project> -C thin"`. A separate token that looks like a flag exits 2.

Detail for clusters: [hpc_apps.md](hpc_apps.md) (what apps on a SLURM worker must do differently) and [worker_onboarding.md § 3b. SLURM](worker_onboarding.md#3b-slurm) (`--sandbox` on RHEL-8 class systems, running the head from inside `sbatch`).

## Wait for it to register

The worker logs `registered as service: <workspace>/<client-id>:bioengine-worker` and then `is_ready: True`. Take the **full** service id from that line, then check it answers:

```bash
bioengine call <workspace>/<client-id>:bioengine-worker get_status --json
```

If this hangs or errors, wait 30 s and retry, then read the logs. Use the full id, not `<workspace>/bioengine-worker`: a workspace with more than one worker answers the short form with `Multiple services found`.

## Prove it works: the readiness checks

A worker that starts is not a worker that works. Run all seven checks in [worker_onboarding.md § 5. Readiness checklist (7 checks)](worker_onboarding.md#5-readiness-checklist-7-checks) before telling the user it is ready:

| Check | Catches |
|---|---|
| C1 worker reachable | registration did not finish |
| C2 CPU compute | Ray cannot run a task |
| C3 GPU available (if GPUs) | no `--gpus=all` / `--nv`, no NVIDIA Container Toolkit, wrong driver |
| C4 outbound network from a Ray task | no egress, so apps cannot download models or packages |
| C5 app working directory writable | a mount owned by root, or a volume not attached |
| C6 datasets server reachable (if used) | the data path apps stream from |
| C7 Hypha artifact creation in the user's workspace | a token without `admin` permission |

Then report to the user: mode, total CPUs, GPUs and memory, and the Ray version, all from `get_status()`. A `total_memory` of 0 in single-machine Docker mode is a known misreading of cgroups by Ray and is cosmetic: the CPU and GPU counts are correct.

## After it is ready

- Manage it at `https://bioimage.io/#/bioengine/worker-admin`.
- To deploy an app on it, follow [build-app.md](build-app.md).
- Keep `HYPHA_TOKEN` private and rotate it before it expires (30 days is the usual lifetime of a worker token).
- **Apps do not survive a worker restart.** Artifacts persist, Ray Serve deployments do not. Redeploy with the same `application_id`, or start the worker with `--startup-applications '{"artifact_id": "<ws>/my-app", "application_id": "my-app"}'` (one JSON object per value, repeatable) so it deploys them before it reports ready.
- A worker exits cleanly when Hypha is unreachable for more than about 100 s. Restart it (resubmit the `sbatch` job on SLURM); with `--startup-applications` its apps come back with it.

Failures by error message: [worker_onboarding.md § 6. Common failures and fixes](worker_onboarding.md#6-common-failures-and-fixes), and [troubleshooting.md](troubleshooting.md).

## Optional: a branded dashboard

For a core facility, lab or institute that wants its own page next to `https://bioimage.io/#/bioengine`, follow [custom_dashboard.md § 4. Publish script (Python)](custom_dashboard.md#4-publish-script-python) and [§ 5. Minimal `index.html` template](custom_dashboard.md#5-minimal-indexhtml-template) (fetch those sections only). It publishes a static HTML page as a Hypha artifact that lists the worker, its cluster resources and its deployed apps, with links to app frontends.

It only reads and renders. It is not a setup wizard: for installing workers, use `https://bioimage.io/#/bioengine/worker-setup` or this file, and do not rebuild an installer into the dashboard.
