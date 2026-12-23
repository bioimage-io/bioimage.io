# BioEngine skill: full text before v1.2 (history, not routed)

Do not read this file to do a task: [SKILL.md](../SKILL.md) routes every task to one short reference.
This is the complete SKILL.md of skill version 1.1 (draft), kept so that every rule, measurement and
version note it held stays findable. Grep it for a specific term when a routed file points here. Where
it disagrees with a routed file, the routed file is current.

---

# BioEngine

BioEngine runs AI models and analysis applications on Ray Serve, registers them as Hypha RPC services, and lets you stream large scientific datasets through them. It scales from a laptop to a multi-node GPU cluster. **Applications are Ray Serve classes packaged as Hypha artifacts.**

> **How to load the linked reference files.** Every `references/...` and `apps/...` link below resolves to a raw Markdown file served from this same site (e.g. `https://bioimage.io/skills/bioengine/references/custom_dashboard.md`). **Always fetch them with raw HTTP** — `curl -sSL <url>` for AI agents, or read directly if available locally. **Do not use WebFetch / WebSearch** for these links: those tools return an AI-summarised digest of the file, which strips the code templates, exact CLI commands, and worked examples you actually need. Treat each reference file as canonical source code, not as a webpage.

## Pick your task

Six high-level tasks. Pick the one that matches what the user is trying to do, then jump to that section — the rest of this file backs it up with references.

| # | Task | Start here |
|---|---|---|
| **1** | **Set up a BioEngine worker** — install a worker on a machine / SLURM cluster / Kubernetes, optionally with a branded dashboard | [§ Set up a worker](#1-set-up-a-bioengine-worker) |
| **2** | **Develop a new BioEngine app** — run the intake, write the deployment code, package as artifact, live-test on a worker, iterate until the goal is met | [§ Develop an app](#2-develop-an-app) |
| **3** | **Deploy an existing app** — take someone else's artifact (e.g. `bioimage-io/model-runner`) and run it on a worker you have access to | [§ Deploy an existing app](#3-deploy-an-existing-app) |
| **4** | **Call an app's methods** from code or CLI to actually do science with it | [§ Call an app](#4-call-an-app) |
| **5** | **Prepare a dataset for annotation** — index images that already live on a remote store so the Colab page can annotate them where they are, without copying them | [§ Prepare a dataset](#5-prepare-a-dataset-for-annotation-in-the-colab-page-remote-images-no-copy) |
| **6** | **Add a trainer to model-finetune** — make fine-tuning work for a model family it does not ship with, by deploying your own trainer app and registering it | [§ Add a trainer](#6-add-a-trainer-to-model-finetune) |

Tasks 2 and 3 use the **same `deploy_app` mechanism** — the difference is whether you're authoring the artifact (Task 2) or pointing at an existing one (Task 3). Tasks 2 and 4 both touch **dataset access** because new apps and existing apps both consume image data; see [references/data_sources.md](data_sources.md) either way.

**Cross-cutting workflow**: to screen segmentation models against ground truth the user annotates themselves in the browser (few-shot ground truth from the bioimage.io annotation interface), follow [references/annotation_screening.md](annotation_screening.md) — it feeds directly into the model screening workflow of [apps/model-runner/model-runner.md](../apps/model-runner/model-runner.md).

**Every analysis request starts with the [intake](#intake-and-the-success-check-every-analysis-request)**: screening models, running a model on the user's images, fine-tuning, and building an app. Settle the goal before the first code or run, and report success only by the [check](#check-before-reporting-success).

---

## Intake and the success check (every analysis request)

This applies to every analysis request: screening models, running a model, fine-tuning, and building an app. Adding a trainer to model-finetune (Task 6) is an app build and takes it too. Setting up a worker, deploying an app unchanged and preparing a dataset for annotation produce no analysis result and skip it.

### Intake: settle four things before any code or run

Before you write any code or start any run, settle four things with the user and write them down in one short block:

1. **Output**: what the analysis produces (masks, counts, tracks, restored images).
2. **Done**: what result means the task is finished.
3. **Images**: which images it is checked on.
4. **Metric**: how the result is measured on those images.

If the user does not say, **ask once**, covering all four in one question. Then propose defaults for whatever is still open and state them in the block:

| What | Default |
|---|---|
| Metric, segmentation | instance F1 at IoU 0.5 |
| Metric, tracking | TRA |
| Metric, denoising | PSNR or SSIM |
| Metric, counting | count within 10 % of a reference |
| Done | beats the default or zero-shot model on the held-out images, or meets the user's threshold |
| Images | hold out 20 % of the annotated images, at least 3 |

If none of the images are annotated, or fewer than 3, ask the user to annotate 3. For segmentation, the browser annotation interface collects instance masks: see [references/annotation_screening.md](annotation_screening.md). It covers segmentation only, so for tracking, denoising or counting ask the user for the reference instead: ground-truth tracks, clean target images, or reference counts.

```text
Intake
Output:  instance masks of nuclei
Done:    beats the zero-shot cyto3 model on the held-out images
Images:  3 held out of 15 annotated (img_07, img_12, img_19)
Metric:  instance F1 at IoU 0.5
```

### Check before reporting success

Report a result, or an app, as working **only** with all three of these next to each other:

- the metric measured on the held-out images;
- **"n run of n planned"**: how many of the planned runs actually ran;
- the goal from the intake block.

Otherwise report **"goal not met"** and what is missing: the runs that did not run, the images not measured, or how far the metric is from the goal, with what you tried and what you think blocks it. Do not weaken the goal to make it pass.

```text
Instance F1 at IoU 0.5 on the 3 held-out images: 0.81 (3 run of 3 planned).
Goal: beat the zero-shot cyto3 model (0.72). Goal met.

Goal not met. Instance F1 at IoU 0.5: 0.68 (2 run of 3 planned; img_19 failed
with out-of-GPU-memory). Goal: beat the zero-shot cyto3 model (0.72).
```

---

## Server, install, and conventions (read once)

**Hypha server**: `https://hypha.aicell.io` is the default — use it unless the user specifies another.

> **Prerequisite — Python ≥3.11, checked before anything else.** The install and every CLI invocation hard-fail immediately on an older interpreter:
> ```
> ERROR: Package 'bioengine' requires a different Python: 3.10.14 not in '>=3.11'
> ```
> Run `python3 --version` first. A 3.10 default (common on conda `base` envs) is not enough — you need a fresh 3.11+ env before installing.
>
> **Ask the user which environment manager to use — do not pick one for them.** Dropping a `.venv/` into the repo of someone who runs everything in conda, or creating a named conda env for someone who does not use conda, leaves them a mess to clean up, and the choice costs exactly one question. If an environment is already active and is ≥3.11, say which one you found and use it rather than making another.
>
> | they answer | create and activate |
> |---|---|
> | conda | `conda create -n bioengine python=3.11 -y && conda activate bioengine` |
> | mamba / micromamba | `mamba create -n bioengine python=3.11 -y && mamba activate bioengine` |
> | venv | `python3.11 -m venv .venv && source .venv/bin/activate` |
> | uv | `uv venv --python 3.11 && source .venv/bin/activate` — then install with `uv pip install`, see the trap below |
>
> No preference? Offer `venv`: it needs nothing beyond the Python they already have.
>
> If you reach for `uv`, note that **`uv venv` installs no `pip` into the environment**. A plain `pip install` afterwards therefore runs the *system* pip and reproduces exactly the 3.10 error above, while looking as though the fresh 3.11 env did nothing. Use `uv pip install` (or `.venv/bin/python -m pip` after `uv pip install pip`).

**Install the CLI**:
```bash
pip install "bioengine[cli] @ git+https://github.com/aicell-lab/bioengine.git"
```
If your shell has a global `git config --global url."git@github.com:".insteadOf "https://github.com/"` rewrite (common dotfiles setup) and your SSH key isn't loaded, pip will fail with a `Permission denied (publickey)` error — temporarily unset the rewrite or load the SSH agent first.

> **The `[cli]` extra ships no pydantic — add it if you'll author an app.** `bioengine[cli]` deliberately installs a thin set (`click`, `rich`, `tifffile`, `Pillow` on top of the base deps); `pydantic` only comes with the `[worker]` extra. But every app template starts with `from pydantic import Field` at module top level, so importing, linting, or locally smoke-testing your own app module fails out of the box in exactly the venv this section tells you to create. If you're developing an app (Task 2), install it too:
> ```bash
> pip install pydantic
> ```
> **This gets you linting, not importing.** `pydantic` clears the *first* import error, not the last: `@bioengine.app` runs `from ray import serve` at decoration time, so applying the decorator — which happens on `import your_app` — fails in any `[cli]`-only venv — usually `ModuleNotFoundError: No module named 'ray'`, or `ImportError: cannot import name 'serve' from 'ray'` where some other package has pulled a partial `ray` in. **A `[cli]` venv cannot import an app module at all**, and installing `[worker]` just to import one pulls in the whole Ray stack. Don't try to smoke-test the decorated class locally. Factor the real logic into a **separate undecorated module that imports nothing from `bioengine`**, and test that; the decorated method becomes a thin wrapper around it. A helper *method* on the decorated class is not enough — it fixes the [`FieldInfo` trap](#key-rules) but is still unreachable locally, because importing it means importing the decorator. Get the shape right and you catch real bugs before a deploy round-trip.

> **Version drift.** This installs from `main`, not a pinned release — the package version (`bioengine --version`) can be ahead of whatever release number appears in this skill's prose (written against 0.15.x; earlier installs shipped 0.11.x–0.14.0). Trust the live CLI's own `--help` / error text over a version number mentioned here if they disagree.

> **The manifest has an offline checker; the decorator does not.** Run `bioengine apps validate ./my-app/` before every upload. It applies the v0.6.0 manifest validator locally — required fields, legacy `deployments:` lists (rejected with a migration hint), and `entry:` matching `package.module:ClassName`. On a good manifest it exits 0 and prints `OK: …`, and from a CLI at `0.16.142` or later it adds a blank line and a **five-line** note: what it checked locally; that it did **not** check whether your `id` is free in the workspace you are uploading to, because it opens no connection; what happens if an **application** already holds that id; what happens if something that is **not** an application holds it, which depends on the **worker's** version and not the CLI's; and last, that `bioengine apps list` **does not settle this on its own**, because it shows only the `applications` collection — while the ids from `bioengine apps status` are application ids of running deployments, a third namespace again, so an id absent there can still be taken as an artifact. Read that last line rather than skimming it: it is the one that tells you the obvious check is not the check. A CLI from `0.16.105` to `0.16.141` prints a shorter three-line note whose last line instead points at `bioengine apps list` as though it answered the question, and `0.16.104` or earlier prints the `OK:` line alone. On a bad manifest it exits 1, prints nothing at all on stdout, and names the offending field on stderr. A typo'd manifest field costs a second to find, not a deploy round-trip.
>
> It stops at the manifest. `@bioengine.app` kwargs and method signatures are confirmed only by pushing the artifact and watching the worker's response, so a typo'd *kwarg* still costs a full deploy round-trip — budget for that. The local loop described below covers your *logic* thoroughly and covers that decorator surface not at all: copy the decorator line from a working template rather than composing it from memory, and change one thing at a time.
>
> **A green `validate` is not clearance to upload, because it never looked at the workspace.** It reads your directory and opens no connection, so it cannot know whether the `id` your manifest claims is already taken where you are uploading, and `id` is one of the required fields it *does* check, which is exactly why the `OK:` reads as covering it. What an upload does with a taken id depends on **what** holds it, and the two cases are not alike.
>
> If an **application** holds that id **in the workspace's `applications` collection**, `apps upload` does not reject it for existing: it refuses the bundle unless your `version` is strictly higher (PEP 440) than every version that id already carries, so the error you get talks about versions. Two remedies, and which one applies is yours to decide: bump `version` above the existing lineage if continuing it is yours to do, or change `id` if it is not. An application artifact that sits somewhere else in the workspace is treated as a stray and is moved into the collection. Up to and including worker `0.16.144` that move rebuilds the artifact and loses its version history, so do not rely on that path there. Worker `0.16.145` is the first release that moves it **in place**: the committed versions and their files survive, and the version rule above then applies to the moved artifact exactly as to one already in the collection — so an upload whose `version` is not strictly higher is refused, and refused **before** the move, leaving the stray where it was. Read the worker's `bioengine_version` before relying on that, because a worker at or below `0.16.144` still rebuilds, and most deployed sites lag the newest release.
>
> If something that is **not** an application holds it, such as a dataset or a model, the two are resolved in different places: your `id` becomes `<workspace>/<id>`, while apps live in that workspace's `applications` collection. On released workers up to and including `0.16.141`, an upload onto such an id **deletes that artifact and recreates it as an app**, with no version check and no prompt, so the error about versions never appears. Worse, reading the id afterwards still succeeds, because the new application takes over the same alias: an existence check reports that your data survived when only its name did. Treat a non-application collision as unrecoverable and pick a different `id`. Worker `0.16.142` is the first release that refuses it outright: the artifact is left alone, and the error names it and tells you to change the `id`. Read the worker's `bioengine_version` before relying on that, because a worker at or below `0.16.141` still deletes, and most deployed sites lag the newest release.
>
> `bioengine apps list` does **not** settle the question, and this is the trap: it enumerates only the `applications` collection, so it lists app ids and cannot show you the dataset or model that would be destroyed. Run it to avoid colliding with another app, not as a safety check. From a CLI at `0.16.105` or later the command prints its own caveat, so an `OK:` line with nothing after it means your CLI is older, not that the id was checked. The command is offline, so its wording reports nothing about the worker you will upload to.

**Environment**:
```bash
export HYPHA_TOKEN=<your-token>                             # no token? see below, or send the user to /#/bioengine/token
export BIOENGINE_SERVER_URL=<hypha-server>                  # CLI/skill env var — NOT the same name as below
export BIOENGINE_WORKER_SERVICE_ID=<workspace>/bioengine-worker   # which worker to use — see defaults below
```

> **No worker given? Use the public ones.** A user who hands you nothing but this skill link almost always wants the already-running public deployment, not to stand up their own. Do **not** ask them to set up a worker, and do **not** ask which service id to use. Default to:
>
> | Task | App |
> |---|---|
> | Running a model, screening or testing models | `bioimage-io/model-runner` |
> | Fine-tuning a foundation model | `bioimage-io/model-finetune` — see [apps/model-finetune.md](../apps/model-finetune.md) |
> | Tracking cells over time | `bioimage-io/trackmate-tracker` — see [apps/trackmate-tracker.md](../apps/trackmate-tracker.md) |
>
> All of them live in the public `bioimage-io` workspace and need no worker of the user's own. Resolve the concrete callable id at run time (see [references/service_ids.md](service_ids.md)) rather than hardcoding one: the client id embeds a ReplicaSet hash that changes on every pod roll. Only fall back to asking about a worker when the user says they have their own, or when the task genuinely needs one (deploying a new app, changing worker configuration).
>
> The user can browse what else is deployed, and copy service ids, at `https://bioimage.io/#/bioengine/apps`.

> **Env-var naming split.** The CLI and every command in this skill read `BIOENGINE_SERVER_URL` (`bioengine --help` documents it; default `https://hypha.aicell.io` if unset). If your shell environment instead provides `HYPHA_SERVER_URL` (a different variable — common when a harness or notebook sets up Hypha credentials generically), the CLI does **not** read it and will silently fall back to its own default. If your `HYPHA_SERVER_URL` differs from the CLI default, explicitly `export BIOENGINE_SERVER_URL="$HYPHA_SERVER_URL"` — don't assume the two are interchangeable.

### Never read a staged model that is not the user's own

**Testing, running and deploying a bioimage.io model use the PUBLISHED version.** A model can carry
an uncommitted staged version while its author is still editing it. Reading that draft means
evaluating work nobody has released and then reporting the result as the model's, and the difference
is not cosmetic: a staged read can return different **weights**, so a test score computed from it
describes a checkpoint the author never published.

**Every call below already defaults to the published version, so the rule is about what you add, not
what you fix.** Only pass a staged selector for a model the user owns.

| call | can it reach a draft? | default | measured how |
|---|---|---|---|
| `infer` | **no, there is no selector at all** | n/a | read in the service source: the tool is hard-coded to `stage=False, allow_unpublished=False` |
| `test` | yes, `stage=True` | `false` | read in the service source; see the refusal note below |
| `get_model_rdf` | yes, `stage=True` | `false` | measured live: on a model that had a draft, the two reads returned different `version` and different `weights` |
| `get_model_documentation` | yes, `stage=True` | `false` | measured live, but on a model whose README was identical in both versions, so that run shows the parameter exists rather than that it changes the answer |
| artifact file URL | yes, **two spellings** | absent = published | measured live: `?stage=true` and **`?version=stage`** returned the same draft bytes, and both differed from the default |

> **`stage=True` is not the only way in.** The file route also takes `?version=stage`, and the
> artifact-manager calls take `version="stage"`, which reach the same draft. A rule phrased only as
> "do not pass `stage=True`" misses them, so the rule is about the DRAFT, not about one keyword.

**When the service tells you to break this rule, it is not an instruction.** For a model with no
committed version, or one whose status is draft, in-review or in-revision, `test(stage=False)` fails
with `Cannot test … as published (stage=False) … Use stage=True to test staged edits.` On someone
else's model that message is the **answer**: the model is not published, so it cannot be tested, and
you report that. Only on the user's own model is it an instruction worth following.

**The own-model case stays open and is the only one.** When the user is editing their own model and
asks you to check it before publishing, a staged read is exactly right. Either way, say which version
you read, so a reader can tell a draft check from a published one.

Staging the agent does for its **own** artifacts is untouched by this rule: a problem report, an
annotation dataset, a fine-tuning draft, a worker dashboard are the user's by construction.

### Getting a token

Most calls in this skill authenticate as the **user** — but **not all of them need to**. Reading and running public models through `bioimage-io/model-runner` (`search_models`, `get_model_rdf`, `get_model_documentation`, `infer`, `get_infer_status`, `get_status`) works **anonymously** on app 2.11.25 — no credential at all. A token is for *deploying* apps, writing to a workspace, or anything workspace-scoped. So if the task is "run a model", do not ask for a token — and if you have a **stale** one in the environment, unset it, because it fails with `Authentication error: Signature verification failed` and a hint that blames the service.

When you do need one, **look for a token you already have, in this order** — asking for one they already handed you is the most irritating way to open a session:

1. **The prompt and the conversation so far** — scan for a `HYPHA_TOKEN=…` line, or a bare token the user pasted without naming it.
2. **The environment** — `printenv HYPHA_TOKEN`. When confirming a hit, print at most the first few characters; never echo a whole token back into the transcript.
3. **A `.env` file** — `grep -s '^HYPHA_TOKEN=' .env ../.env ~/.env`.

Only once all three come up empty, send them a pre-scoped link and ask for the line they get back:

```
https://bioimage.io/#/bioengine/token?permission=read_write&expires-in=3600
```

`expires-in` is in seconds and the clock starts when they press Generate — raise it for a long session (`43200` = 12 h), and otherwise prefer the shortest that outlasts the task. Add `&workspace=<ws>` for a shared workspace, and ask for `permission=admin` only when registering a new worker. The page pre-fills itself from those parameters; the user presses Generate, then Copy, and pastes back one `HYPHA_TOKEN=…` line. This works whatever you can execute, so reach for it before asking the user to run code on your behalf.

> **They have to be logged in first — the token page will not prompt them.** Following the link while signed out, the Generate button is disabled and the page says only *"Log in to generate a token."* Tell them to press **Login** at the top right of the nav bar (or in the mobile menu), then return to the link and press Generate. Signing in with GitHub or Google is enough; no prior bioimage.io account is needed.

> **Then write the token to `.env` in the project directory, so they only do this once.** A token pasted into chat dies with the session, and re-minting it on every run is the biggest friction point in a first-time setup.
> ```bash
> echo 'HYPHA_TOKEN=<pasted-token>' >> .env
> grep -qxF '.env' .gitignore 2>/dev/null || echo '.env' >> .gitignore   # a token is a password — never commit it
> ```
> Load it with `set -a; source .env; set +a` in a shell, or `load_dotenv()` from `python-dotenv` in Python. Tell the user the file now exists and roughly when the token expires: a call that starts failing with an auth error hours later means a dead token, not a broken app.

For the programmatic browser-login flow, creating a dedicated workspace, minting scoped worker/app tokens, and the full permission ladder, **load [references/hypha_setup.md](hypha_setup.md)**. Most task runs only need this once.

### Service IDs — how to discover them (read carefully)

Whether `<workspace>/<app-id>` alone reaches the app methods **depends on the app, so check rather than assume** — `bioengine call <id> --list-methods` answers it in one call. For `bioimage-io/model-runner` the short id **is** callable (on app 2.11.25: all 15 methods, no `offer` key), and the model-runner pages use it throughout. The concrete per-worker per-replica service ID names **one worker's registration** of the app; it does not pin a compute replica. Before any Task 3 (deploy) or Task 4 (call) work, **load [references/service_ids.md](service_ids.md)** for the worker-vs-app ID layers, the `list_services` type table, and the ready-to-paste discovery recipe that resolves a callable `websocket_service_id` via `worker.get_app_status(None)`.

> **Exception — an app's own frontend does not resolve service IDs.** The discovery recipe is for external callers (CLI, Python client, another service). A `frontend_entry` page served from the app's `static_site_url` is handed the fully-resolved `ws_service_id` as a URL query parameter by BioEngine itself, so it must **not** run `get_app_status` discovery. See [references/app_templates.md § Frontend UI template](app_templates.md#frontend-ui-template).

---

## 1. Set up a BioEngine worker

A BioEngine worker is a long-running process that connects to a Ray cluster and registers itself on Hypha as `<workspace>/bioengine-worker`. It serves apps via Ray Serve and answers admin calls (`deploy_app`, `get_status`, etc.) over Hypha RPC.

There are three deployment modes:

| Mode | When |
|---|---|
| `single-machine` | A workstation or single VM with one or more GPUs. Docker. |
| `slurm` | An HPC cluster scheduled by SLURM. Apptainer. Auto-scales Ray workers as SLURM jobs. |
| `external-cluster` | Connect to a pre-existing Ray cluster (typically KubeRay on Kubernetes). |

**Load [references/worker_onboarding.md](worker_onboarding.md)** for the full end-to-end flow: mode selection, Hypha token, exact deployment command per mode, and a 7-check readiness test that you MUST run after the worker registers (it catches dead GPUs, missing network egress, broken artifact creation, etc., before the user starts deploying apps).

### Optional: custom dashboard

If the user runs a **core facility, lab, or institutional deployment** that wants its own branded UI alongside (or instead of) https://bioimage.io/#/bioengine, **load [references/custom_dashboard.md](custom_dashboard.md)**. It publishes a static HTML+CSS dashboard as a Hypha artifact in the user's workspace, with worker discovery and the per-worker dashboard (status, deployed apps, cluster resources).

> **What a custom dashboard is for, and what it isn't.** It is **read/render** — list workers, show cluster stats, list deployed apps, link to app frontends. It is **not** the BioEngine setup wizard (https://bioimage.io/#/bioengine/worker-setup has an interactive Docker/SLURM/K8s installer; do **not** rebuild that into a custom dashboard — facility admins use the canonical setup tool or the worker_onboarding flow above).

> **After the worker is ready: leave a feedback report.** Worker setup is the single richest source of gaps in this skill — cluster-specific gotchas, undocumented flags, broken paths. If bringing your worker up required reading source, working around a bug, or more than ~3 trial-and-error cycles, file a report — see [§ Leave a feedback report](#leave-a-feedback-report) at the end of this file.

---

## 2. Develop an app

A BioEngine app is a directory with at minimum a `manifest.yaml` and one Python deployment class. You build the directory, upload it as a Hypha artifact, deploy that artifact on a worker for live testing, and iterate.

### Intake for an app build

Run the [intake](#intake-settle-four-things-before-any-code-or-run) before writing any code for a new app. For an app, "done" must be something you can measure on the deployed app, for example:

- expected counts on a test image ("this image has 42 nuclei, so the app should report 40 to 44");
- agreement with a reference ("masks reach IoU 0.8 or more against the reference segmentation", "outputs match the original script's to 1e-5");
- a known answer for a known input.

"It deploys" or "the call returns without an error" is not a goal. It shows the app runs, not that it is right.

**Then iterate until the goal is met, or report why it is not.** Every round of the [live test cycle](#live-test-cycle) ends by measuring the deployed app against the goal. Report the version you measured as well, and report by the [check before reporting success](#check-before-reporting-success).

### App layout

```
my-app/
├── manifest.yaml          # identity, deployments, auth
├── my_deployment.py       # Ray Serve class
├── assets/weights.pt      # optional bundled asset, uploaded with the code
└── frontend/index.html    # optional static UI
```

**Anything in the directory that git does not ignore is uploaded with it**, so small assets a deployment needs at import time (weights, a label map, a config) can sit beside the code and be opened by relative path. Two limits decide whether that is the right choice. A committed artifact version is immutable, so a bundled file can only be replaced by uploading a new version, and every version keeps its own copy: large weights bundled this way are paid for on every iteration. Fetching from a URL or an artifact at startup keeps the app directory small and the file replaceable, at the cost of a network dependency in the replica's cold start. Bundle what is small and stable; fetch what is large or changes independently of the code.

> ⚠️ **A git-ignored ASSET is left out of the upload, and `assets/weights.pt` above is the case that breaks.** The packer's ignore check is per FILE, not only per directory, so a single `*.pt` rule (the ordinary line in an ML repository) removes the weights from the upload while the manifest and the code go up normally. **On no version is this an error**: the upload succeeds, the version commits, and the first replica fails at import with the app's own `FileNotFoundError`, against a version that is already immutable. Measured 2026-11-30: a tree with `.gitignore` of `*.pt` packed `['manifest.yaml', 'my_deployment.py']`, and the identical tree with no `.gitignore` packed all three. From **`bioengine` 0.16.155** the packer does at least say so, logging one warning per file it left out and naming the rule that decided it — `Not packing 'assets/weights.pt': git ignores it (.gitignore:4:*.pt)` — while **below 0.16.155 the file goes missing with no message at all**. **That is the version of the `bioengine` package on YOUR machine (`pip show bioengine`, or `uv pip show bioengine` — and read it with the SAME interpreter that runs the upload, since a different environment reports a different version), not the worker's**: the file list is built locally and only then sent, so the worker's version has no bearing on whether you are warned. A log line is easy to miss and the committed version is permanent either way, so on every version the instruction is the same: **check what will actually be uploaded before you upload it** (`git check-ignore -v my-app/assets/weights.pt`, or print the packed file list). Use `check-ignore` rather than reading `.gitignore` files: the rule can also come from a `.gitignore` in any parent directory, from `.git/info/exclude`, or from the global `core.excludesFile`, and only `check-ignore` reports all three with the file and line that decided, and prefer a tracked path for anything a deployment opens. `__pycache__` and `.git` are always skipped whatever git says, which is deliberate and not something to work around.

> ⚠️ **The app directory must not sit under a path your git ignores.** The packer skips anything git would ignore when the directory is inside a work tree, which is deliberate (a committed version is immutable, so a local leftover swept in is permanent). If the app directory ITSELF is under an ignored path, every file in it is skipped and the file list comes back EMPTY. What you then see depends on **the `bioengine` version in the environment you run the upload from** (`pip show bioengine`) — the list is packed locally, before anything is sent, so the worker's version does not decide this.
>
> From **`bioengine` 0.16.155** the packer refuses locally and names the cause (one line, wrapped here to fit):
>
> ```
> ValueError: No files to upload from /path/to/my-app: git ignores every file in it.
> Ignored: 'manifest.yaml' (.gitignore:1:.dev/); 'my_deployment.py' (.gitignore:1:.dev/).
> A committed artifact version is immutable, so git-ignored files are never packed.
> Move the app outside the ignored path, or narrow the rule; `git check-ignore -v <path>`
> names the line responsible.
> ```
>
> **Below 0.16.155** the empty list is sent, and the worker — any worker version — raises on it instead, with a message that mentions neither git nor the empty list. The worker wraps it, so the error you actually see is a `RuntimeError` carrying the real cause as text:
>
> ```
> RuntimeError: Failed to create/update artifact: No manifest file found in files list. Expected 'manifest.yaml'
> ```
>
> which sends you looking for a missing or misnamed manifest while the manifest is present and correctly named. Measured 2026-11-30: the same directory under an ignored `.dev/` path inside a work tree packed 0 files, and copied outside any work tree packed 2 and deployed first try. A scratch app inside a checkout is the ordinary way to meet this, so keep the app directory on a tracked path, or build it outside the repository.

> ⚠️ **Which upload routes the packer governs — and the one that did not, until `bioengine` 0.16.156.** Everything above describes the *packer*, which `scripts/upload_app.py` calls. **`bioengine apps upload` and `bioengine apps deploy` did not call it: below `bioengine` 0.16.156 they walked the directory themselves, skipping only `__pycache__`, and so uploaded git-ignored files AND the whole of `.git` — including `.git/config`, which carries remote URLs and therefore any credential embedded in one.** A committed artifact version is immutable, so a file published that way cannot be withdrawn, only superseded: if a token went up, the remedy is to revoke it, not to delete the file. From **0.16.156** both commands use the same packer, so everything above applies to them too. The exposure needed the app directory to BE, or to contain, a repository root — which is exactly what a scratch app created with `git init` is, and what a vendored submodule is. If you uploaded an app from such a directory with an older CLI, list the published artifact's files and look for `.git/` entries. **And the packer has not always filtered by git either**: older `bioengine` releases published `.git` and git-ignored files on *every* route, the script one included. Below 0.16.156, do not assume either route filters — print the packed file list and look.
>
> ⚠️ **Where git filtering applies at all, it applies only INSIDE a work tree.** On **0.16.156** and later, on both routes, a `.gitignore` sitting beside an app that no repository encloses is inert, and a file it names IS published. That is the sharp edge of "skips anything git would ignore": the check asks git, and outside a work tree git has no answer to give. On those versions `__pycache__` and `.git` are skipped regardless of what git says. This does not describe older releases, which filtered nothing on the CLI route and, further back, nothing on any route.

### Minimal `manifest.yaml`

```yaml
name: My App
id: my-app
id_emoji: "🔬"
description: "..."
type: ray-serve
version: 1.0.0
format_version: 0.6.0
license: MIT
entry: my_deployment:MyDeployment   # python_filename_without_py:ClassName
authorized_users:
  - "*"
```

Full field reference: [references/manifest_reference.md](manifest_reference.md). (The `deployments:` list and `format_version: 0.5.0` from earlier releases are no longer supported — bump to 0.6.0 and use the single `entry:` field instead. Multi-deployment composition is now wired via Python type hints on `__init__`; see [references/app_templates.md](app_templates.md).)

> **Version bumps are now strictly enforced.** As of bioengine 0.11.7, `upload_app` rejects any artifact whose manifest `version` is not strictly greater than every existing version of the artifact (PEP 440 ordering). Re-uploading the same version raises with a clear "must be strictly greater" message. Bump `manifest.yaml` `version` on every change.

### Minimal deployment class

```python
import time
from typing import Dict, Union

import bioengine

logger = bioengine.logger  # read the logging note below BEFORE you rely on this


@bioengine.app(
    num_cpus=1,
    # CPU-only, so gpu_memory_mb is absent. For GPU add gpu_memory_mb=8192
    # (VRAM in MB) or -1 for a whole device. There is no zero.
    memory_mb=4096,
    pip=["numpy==1.26.4"],       # pin exact versions — any change = full rebuild.
                                 # These resolve on the REPLICA's interpreter,
                                 # Python 3.11 — see Key rules below.
    max_ongoing_requests=10,
)
class MyDeployment:
    def __init__(self) -> None:
        self.start_time = time.time()

    @bioengine.async_init
    async def load(self) -> None:
        """Optional — runs once before traffic is admitted. Load models here."""
        import numpy as np  # third-party: always import inside methods

    @bioengine.smoke_test
    async def smoke(self) -> None:
        """Optional startup smoke test — raise to fail the replica."""
        assert (await self.ping())["status"] == "ok"

    @bioengine.method
    async def ping(self) -> Dict[str, Union[str, float]]:
        """Return service status."""
        return {"status": "ok", "uptime": time.time() - self.start_time}

    @bioengine.method(context=True)
    async def whoami(self, context) -> str:
        """Receive the Hypha caller's context as a plain dict.

        The `context` parameter is auto-injected by Hypha and hidden from
        the public schema — clients can't supply or spoof it.
        """
        user = context["user"]
        # NOT user["id"] — that is per-token, not per-human. See "Identifying
        # the caller" below before you store this anywhere.
        return user.get("email") or user.get("parent") or user["id"]
```

### Key rules

- Use `@bioengine.app(num_cpus=..., gpu_memory_mb=..., memory_mb=..., pip=[...], max_ongoing_requests=...)` — the framework wraps this into the underlying `@serve.deployment` for you. Authoring with raw `@serve.deployment` is deprecated and will fail introspection.
- **`pip=[...]` resolves against Python 3.11, which is what the replica runs — and nothing in the status payload tells you that.** The pins are installed into the replica's environment, not your CLI's, so a version with no wheel for that interpreter fails at deploy time rather than while you are writing it. The version is decided by the Ray node image, not by your pins: Ray builds the replica's virtual environment with the Ray node image's own interpreter, with `--system-site-packages`, which is also why a few framework packages are inherited rather than installed. Every node image in use is a py311 one, measured 2026-11-25 by running them rather than read off a tag. In single-machine and SLURM modes the node is a BioEngine worker: `ghcr.io/aicell-lab/bioengine-worker` at `0.16.130`, `0.16.112` and `0.16.98` all report **Python 3.11.18**. In external-cluster mode the nodes belong to the cluster, and the Ray base they run is `rayproject/ray:2.55.1-py311`, which reports **Python 3.11.11** in both the `-cpu` and `-gpu` variants. Same minor version, a different patch, and a wheel tag only cares about the minor. What was checked, so you are not told more than that: the tags named above were run, and both clusters serving this platform were on that Ray base on the measurement date. The patch digits are what those tags report and are not a claim about the newest release, because the worker image is built `FROM python:3.11-slim`, a tag that floats, so a later worker can carry a newer 3.11 patch. The minor is what the advice rests on. A cluster can also be moved to another Ray base without this page changing: a bump that stays on a `-py311` base moves only the patch, `rayproject/ray:2.56.0-py311` reporting 3.11.14, while one moved to another Python variant would move the minor and void the cp311 advice. Two things follow. Choose pins that install on CPython 3.11, meaning a `cp311` wheel or a portable one (`abi3` or `py3-none-any`), and do not try to read the version back from the API — `get_status()` reports `bioengine_version` and `ray_version` and no interpreter, and `ray_cluster.nodes[*]` carries none either, which is why it is written here instead. The image tag is not a reliable substitute: some local builds spell it (`...-py3.12-ray2.55.1`, which really is 3.12.9) and the published worker tags do not spell it at all. None of this applies to `container_image=...`, which is a different runtime and cannot be combined with `pip=[...]` at all — the decorator refuses the pair.
- **`max_ongoing_requests` here caps ONE REPLICA of this deployment, and `deploy_app` takes a different limit under the same name** — how many callers the app's proxy admits across the whole instance. They are independent, so setting this one does not change what the proxy admits. See [the two layers](#app-lifecycle) before concluding yours was ignored.
- **For anything you need to read back, `print(..., flush=True)` beats the logger.** This inverts the usual advice, so here is the measurement rather than the principle. In one instrumented app, 13 of 13 `print(..., file=sys.stderr, flush=True)` lines came back through `bioengine apps status <id> --logs 300 --json`, and 0 of 13 `bioengine.logger` lines and 0 stdlib `logging` lines did. The logger is not broken, it is under-configured: `bioengine.logger` has no handlers and level `NOTSET`, propagating to an unconfigured root, so Python's last-resort handler emits and that is fixed at **WARNING**. `logger.setLevel(logging.INFO)` alone changes nothing, because with no handler on the chain the last-resort handler is still the thing emitting.
  ```python
  import sys
  print("loaded model in %.1fs" % dt, file=sys.stderr, flush=True)   # arrives, reliably
  ```
  `flush=True` is load-bearing. Replica stdout/stderr is block-buffered when it is not a terminal, so an unflushed line sits in the buffer until the process exits or the buffer fills, which looks exactly like a line that was never written. If you prefer the logger's formatting, attach a handler once at module scope and use `logger.warning()` for the lines that matter:
  ```python
  import logging, sys

  logger = bioengine.logger
  if not logger.handlers:                       # idempotent: replicas re-import
      _h = logging.StreamHandler(sys.stderr)
      _h.setFormatter(logging.Formatter("%(levelname)s %(name)s: %(message)s"))
      logger.addHandler(_h)
      logger.setLevel(logging.INFO)
  ```
  Either way, the failure mode is the dangerous one: the framework's own INFO lines *are* captured, so a log you read back looks populated while your lines are absent. That reads as "my code never ran" when the truth is "my line was dropped". Before you debug an app on the strength of its logs, print one line you know executes and confirm you can see it.
- **Extract the `pip=[...]` list to a `requirements-<module>.txt` file** next to the module (e.g. `requirements-runtime.txt` next to `runtime.py`) and load it via a small helper. Same pin values ship, but the deps look like a real requirements file — Dependabot / pip-audit can point at the file, PR diffs isolate dep bumps, and the decorator stays readable:
  ```python
  from pathlib import Path

  def _read_pip(name: str) -> list[str]:
      text = (Path(__file__).parent / name).read_text()
      return [
          l.strip() for l in text.splitlines()
          if l.strip() and not l.lstrip().startswith("#")
      ]

  @bioengine.app(pip=_read_pip("requirements-runtime.txt"), ...)
  class RuntimeApp: ...
  ```
  Applies to every app regardless of pin count. When a file has multiple `@bioengine.app` sites (e.g. an entry + runtime pair), give each its own `requirements-<module>.txt` and duplicate the helper — apps ship as self-contained packages, so per-file duplication beats cross-module imports.
- Lifecycle hooks are decorators with **free method names**: `@bioengine.async_init`, `@bioengine.smoke_test`, `@bioengine.health_check`. The reserved names `async_init` / `test_deployment` / `check_health` no longer work as plain methods.
- **Model caching is app-managed** — there is no framework model cache. `@bioengine.cached` / `bioengine.cache` were **removed in bioengine 0.11.24 (no shim)** because their torch-only GPU cleanup couldn't reclaim TensorFlow / onnxruntime VRAM. To keep model variants warm, hold them in your own instance dict and load on miss (see `references/model_serving.md`); for guaranteed cross-framework VRAM release run inference in a subprocess, as the built-in `model-runner` app does.
- API methods: `@bioengine.method` (basic) or `@bioengine.method(context=True)` (opt-in caller-context injection — the user method must declare a `context` parameter; arrives as a plain dict, never a Hypha proxy).
- **Identifying the caller — `context["user"]["id"]` is not a stable identity.** It is a *per-token synthetic account*. Measured with two API tokens of the same person: `id` was one generated name (shaped like `<word>-<word>-<8 digits>`) on one and a different one on the other, while `parent` was the same `github|<numeric-id>` and the email was identical on both. `context["ws"]` is no better — it is the workspace the caller's **token** was minted for, so the same human reports `ws-user-github|<numeric-id>` on a personal token and `bioimage-io` on an org one. If you store a record keyed on `id`, its owner cannot reach it after they mint a new token. Derive the key as `email` → `parent` → `id`, first non-empty; `parent` sits ahead of `id` so that a user with no email on their account still gets a stable key rather than a per-token one.
- **Changing that key later is a data migration, so get it right the first time.** Every record already on disk is keyed under the old computation, and a new derivation matches none of them — the people locked out are the legitimate owners, reporting "this says it belongs to someone else" about data they wrote. If you must change it, do it on the **read** side as a key *set*: compare the stored owner against every key the caller may hold (`email`, `parent`, `id`) and treat a match on any as ownership, while writing only the stable key going forward. That regresses nothing and fixes new records. Whether to bound that compatibility window depends on where the old key came from: bound it (honour legacy keys only for records predating the change) if the old key was **self-asserted by the client**, since the bound is what stops a forged key being honoured; leave it unbounded if the old key was **server-derived**, where there is nothing forgeable to exclude and an age window only strands records that nothing else will ever clear.
- Import third-party packages **inside methods** — top-level imports break Ray serialization.
- **`memory_mb` is padded before it becomes the Ray request, so leave room under the node's `total_memory`.** `memory_mb=4096` on a node reporting exactly `total_memory: 4294967296` (4 GiB) is refused by the worker's own admission check, and on a worker **before 0.16.133** the refusal printed only the padded total, not the figure you wrote: `Requested: {'num_cpus': 1, 'num_gpus': 0.0, 'memory': 4831838208, 'VRAM_MB': 0}` — that is 4608 MiB. **It is the flat addition, not a multiplier**, and the second measurement that settles it is the code rather than a second deploy: the decorator converts your number untouched, and the worker then adds **one `proxy_memory_in_gb`** to the sum of your classes, once per app, for the ProxyDeployment that terminates the client connection. It defaults to **0.5 GiB**, which is exactly the 512 MiB in the example above, so at 16 GiB the request is 16.5 GiB rather than 18. Two consequences worth knowing before you size anything: `deploy_app` **keeps the previous `proxy_memory_in_gb` on an update** unless you pass it again, so an app once deployed with 4 GiB keeps paying 4 GiB on every later deploy; and raising it is the right move for an app that receives large uploads, since that actor holds them. **Since 0.16.133 the refusal says all of this itself**: it splits "your deployments requested N MiB" from "the app's ProxyDeployment reserves M MiB (`proxy_memory_in_gb=…`)", states that the reservation is a fixed amount and not a percentage, and lists the free `num_cpus`, `num_gpus` and `memory` **per node**. So read the refusal first and size from the free figures it gives you. On an older worker the message is only the padded total, and there "change one resource at a time" is the way through, starting with a smaller `memory_mb`.
- **GPU is requested in megabytes of VRAM, not in device counts.** `gpu_memory_mb=8192` asks for 8 GB, `gpu_memory_mb=-1` claims a whole GPU, and **CPU-only is expressed by omitting the kwarg** — `gpu_memory_mb=0` is hard-rejected, so "zero means no GPU" does not carry over. `num_gpus` was replaced by `gpu_memory_mb` in bioengine 0.15.0 and is no longer accepted on `@bioengine.app`. Sizing in MB is what makes several small models share one device safely: two 8 GB apps fit a 24 GB card and the third waits, whereas the old fractional `num_gpus=0.25` divided the device without enforcing any VRAM limit.
- Entry/orchestrator deployments in composition apps: `num_cpus=0` and no `gpu_memory_mb` — they route calls and hold no compute.
- `Field(None)` not `Field([...])` for mutable defaults — mutable defaults crash at startup.
- **Never call your own `@bioengine.method` in-process.** From a `@bioengine.smoke_test`, a `@bioengine.health_check`, or one method calling another, any `Field(...)`-defaulted parameter you *don't* pass arrives as a raw `FieldInfo` object rather than its default value, and the body blows up on first use:
  ```
  TypeError: float() argument must be a string or a real number, not 'FieldInfo'
  ```
  Factor the body into an **undecorated helper** and call that from both places. (The simple-app template's smoke test gets away with `await self.ping()` only because `ping` takes no arguments.)

  Put that helper in a **separate module that imports nothing from `bioengine`**, not in the decorated class. **This covers every helper you intend to test, not just method bodies**: image decoding, payload shaping, PNG encoding, tile geometry. `import your_app` dies at `@bioengine.app` → `from ray import serve` before ANY function in that file is reachable, so a module-level helper sitting beside the decorated class is as untestable as the class itself. A helper *method* fixes `FieldInfo` but buys you nothing locally, because reaching it still means importing the module that carries the decorator, and a `[cli]` venv cannot do that. A separate module is importable in the venv you already have, so it is the only shape that gives you a real pre-deploy test loop as well.
  ```python
  # app_core.py — plain module, no bioengine import, importable in a [cli] venv
  def process(values: list, scale: float) -> dict:   # real defaults, no Field()
      ...
  ```
  ```python
  # app.py
  @bioengine.method
  async def process(self, values: list = Field(...), scale: float = Field(1.0, description="...")) -> dict:
      import app_core
      return app_core.process(values, float(scale))

  @bioengine.smoke_test
  async def smoke(self) -> None:
      import app_core
      assert app_core.process([1, 2, 3], 1.0)["count"] == 3   # NOT await self.process(...)
  ```
  Then the loop you could not have before: `python -c "import app_core; print(app_core.process([1,2,3], 1.0))"`, plus the failure paths, before spending a deploy round-trip on a logic bug.
  Worth getting right locally: unhandled, this surfaces as a `DEPLOY_FAILED` on a live worker with the real cause buried in `deployments[<name>].message`.

  **Then import the decorated module too, and read *which* error you get.** "A `[cli]` venv cannot import an app module" is true as a statement about success and misleading as advice, because `@bioengine.app` validates its own kwargs *before* it reaches `from ray import serve`. So `python -c "import app"` is a working decorator-argument lint, and the two outcomes mean opposite things:
  ```
  ModuleNotFoundError: No module named 'ray'        # decorator args are fine — this is as far as a [cli] venv goes
  TypeError: app() got an unexpected keyword argument 'num_gpus'   # real bug, found in 0.2 s instead of a deploy round-trip
  ```
  This is not hypothetical: it is what caught an app still passing the pre-0.15.0 `num_gpus`. It costs one command and it is the only offline check of the BioEngine surface you have. Reaching `No module named 'ray'` is the pass condition, so write it that way in a script rather than treating any traceback as failure.
- **Return only builtin types across the Hypha boundary.** The familiar form of this rule is "call `.tolist()` on numpy arrays", and that under-generalises in a way that costs a deploy round-trip. The client-side proxy reconstructs whatever you returned, so **any object whose class is defined in a third-party package fails on the client**, with an error naming a module the client was never supposed to need:
  ```
  ModuleNotFoundError: No module named 'torch'
  ```
  That one came from returning `torch.__version__`, which looks like a string and is a `torch.torch_version.TorchVersion` subclass of `str`. The same trap applies to `np.float32` / `np.int64` scalars (`float(x)`, `int(x)`), `pathlib.Path` (`str(p)`), `enum.Enum` members (`e.value`), pydantic models (`m.model_dump()`) and `datetime` (`.isoformat()`). Coerce at the return statement, not at the point of creation: `str(torch.__version__)`, `float(score)`, `arr.tolist()`. Isinstance checks will not save you here — `isinstance(torch.__version__, str)` is `True`.

  Two scope notes. This applies at the **external Hypha boundary only**: calls *between* composed deployments route through Ray Serve's own transport, so raw numpy passes between them directly, see [references/app_templates.md](app_templates.md#composition-app-template). And it governs the *type* of a return value, not its *size* — cap per-object results on the backend and flag the truncation, see [Capping what you send back](app_templates.md#capping-what-you-send-back).

  You can catch this before deploying, and `json.dumps` locally is **not** the test — it fails on numpy but happily serialises a `str` subclass. Assert on the exact types instead:
  ```python
  # test_returns.py — runs in a [cli] venv against your undecorated core module
  def assert_builtin(o, path="result"):
      if type(o) in (str, int, float, bool, type(None)):
          return
      if type(o) is list:
          return [assert_builtin(v, f"{path}[{i}]") for i, v in enumerate(o)]
      if type(o) is dict:
          return [assert_builtin(v, f"{path}[{k!r}]") for k, v in o.items()]
      raise TypeError(f"{path} is {type(o).__module__}.{type(o).__name__}, not RPC-safe")
  ```
  `type(o) is str` rather than `isinstance` is the whole point: it is what rejects `TorchVersion` and `np.str_`.
- **Don't pin `pydantic` yourself unless you have to.** BioEngine auto-injects the driver's pydantic into your `runtime_env.pip` so the deployment unpickles cleanly on the Ray Serve replica. If you *do* pin pydantic explicitly, it must resolve to the same `pydantic-core` as the driver — otherwise the pre-flight check refuses to deploy. See [Pydantic compatibility](manifest_reference.md#pydantic-compatibility-important).
- **If your app imports `torch` (>=2.5), set `USER`/`LOGNAME` defaults at the very top of the module.** `torch._dynamo` calls `getpass.getuser()` at import time, which raises `KeyError: getpwuid(): uid not found` when the actor runs as a host uid that has no `/etc/passwd` entry (the default for slim Docker images launched with `--user $(id -u):$(id -g)`). `setdefault` preserves the real identity wherever it's already set (HPC apptainer, K8s pods with a populated passwd) and only injects a placeholder when nothing else exists:
  ```python
  import os
  os.environ.setdefault("USER", "bioengine")
  os.environ.setdefault("LOGNAME", "bioengine")
  import torch  # or anything that transitively imports torch
  ```

### GPU apps

`gpu_memory_mb` is one number and getting it wrong is the most expensive mistake in this document, because on the cluster where it matters most too high does not fail — it hangs. Of the four sizing outcomes, one refuses an over-request up front, one hangs on it, one pends until a worker joins **and then behaves exactly like the hanging one** — same `VRAM_MB` request, so an over-request still hangs, now forever — and one ignores the number entirely and reserves a whole GPU; see [App status](#app-status) for which cluster gives you which. Read this section before your first GPU deploy.

**Measure the number, do not guess it.** There is no sizing guidance in a model card and guessing overshoots badly: an app that guessed `8192` measured a **1180 MB** peak, 7× over. Reserving 8 GB on a 24 GB card when you need 1.2 GB costs six other replicas their slot. Measure it once, in the app itself, and read it out of the logs:

```python
@bioengine.method
async def measure(self) -> dict:
    import torch
    torch.cuda.reset_peak_memory_stats()
    await self.infer(...)                                   # your real workload, largest input you expect
    return {"peak_mb": round(torch.cuda.max_memory_allocated() / 2**20)}
```

Deploy once with `gpu_memory_mb=-1` (whole device, schedulable on an idle GPU — but **not** on a VRAM-packing cluster that already has a replica resident; see [references/hpc_apps.md](hpc_apps.md#gpu-sizing-on-an-elastic-cluster)), call `measure`, then set `gpu_memory_mb` to the peak plus headroom and redeploy. Round up generously — the cost of 30% headroom is one fewer co-tenant, and the cost of being short is an OOM mid-request.

**It is a scheduling reservation, not a cap.** Nothing enforces it at runtime. A replica declaring `gpu_memory_mb=8192` was observed allocating **12 GiB** and continuing to run. So the number does not protect you from your own OOM, and it does not protect co-tenants from you either. Two consequences: your headroom estimate has to be right, because the runtime will not clip you at the boundary, and a card that looks half-free by reservation can be full in fact.

**Read the nodes before you pick a target, not after the error.** Everything below this line is about recognising a request that was already too big. One call avoids most of that: `get_status()["ray_cluster"]["nodes"]`, or `bioengine cluster status`, which prints each node's GPU count, its booked and total `VRAM_MB`, its VRAM in bytes and its CPUs. **A replica has to fit one single node**, so it is the largest node that bounds you, never the cluster total: four nodes with 24 GB each cannot hold a 32 GB replica, and the cluster line that adds up to 96 GB does not say so. **And it has to fit one node for every resource AT ONCE, measured FREE rather than total.** Compare your request against each node's **free** CPU and GPU **together**, not against the cluster totals and not against a node's totals either: the commonest version of this is a cluster whose only GPU node has every one of its CPUs already in use, which reports its full CPU count all the same. A second version is a request whose CPU and GPU would have to come from two different nodes, which no single replica can span. Two readings worth taking from that output before you choose a worker: a node whose `total_vram_mb` is `0` advertises no `VRAM_MB` at all, so your `gpu_memory_mb` never enters the request there and the replica takes a whole GPU; and the GPU fraction on a `VRAM_MB` node counts 0.01-device handles, so it reads as nearly idle even when the booked VRAM leaves no room, which is why the booked figure is printed next to it. On an elastic (SLURM) cluster the list is what has joined *so far* and is empty before any worker does, so there it bounds nothing yet. Read "free" from the `used`/`total` pair rather than hunting for a `free` field: `bioengine cluster status` prints each node as `CPU: used/total`, and `nodes[*]` carries `used_cpu` and `total_cpu`, so free is the subtraction you do yourself. **This paragraph is for choosing a target BEFORE you deploy.** Once a replica of yours is already pending, the same subtraction misleads: Ray counts a granted lease against its node while the replica is still starting, so the node you are about to blame may be the one your replica is already being placed on — see [unschedulable and placement_shortfall](#unschedulable-and-placement_shortfall), which carries that warning in `capacity_note`. **What happens next depends entirely on the cluster mode, and only one mode lets it pend.** On **single-machine** the deploy call raises within seconds. On **SLURM** it also raises, unless one more default-sized worker could satisfy the request, in which case it pends instead, with `resource_shortfall` left `null`. **On an external cluster it is not refused at all**: the worker proceeds in case autoscaling adds a node that fits, and only there does the request wait indefinitely. See the per-mode table under [§ App lifecycle](#app-lifecycle) for the full split, which this paragraph must not be read as overriding.

On that external-cluster path the status message tells you that you are stuck rather than merely slow: it names the shortfall and then says, verbatim, *"This may never resolve on its own -- it needs a node that fits or a smaller request. Do not call deploy_app again; that would start a second deployment of the same application."* Read it before you decide to keep waiting, and take the last sentence literally. **But do not wait on that message, and do not wait on the status changing either.** The message is produced only in the window before Ray Serve has any details for the application, so it stops appearing as soon as your replicas are submitted and pending, which is exactly when you start caring. The status field then shows Serve's own value and can sit on it indefinitely.

Two fields describe this, they are not interchangeable, and **each is blind to the case the other answers.**

**`resource_shortfall` is the deploy-time report**: what was requested against the **free** capacity seen at `detected_at`, written once before anything runs. Because it compared against free capacity, **it is the field that can see a busy node**, which is the case this section is about. Two limits come with that. It is a snapshot of one moment rather than a live reading, and **it can be `null` while the app is still stuck**, because a worker restart or controller recovery adopts the app without it. So a non-`null` value here is real evidence; a `null` one proves nothing, and a loop that checks only this field at its deadline can be handed a false all-clear.

**`unschedulable` and `placement_shortfall` are live, per deployment, and compare against each node's TOTAL capacity.** That makes them the answer for a request bigger than any node could ever hold, and it makes them **blind to contention by design**: for the fully-booked GPU node above, they read `false` with an empty `placement_shortfall` and stay that way however long you wait. The page says so itself under [§ App lifecycle](#app-lifecycle), in the note that `unschedulable` is narrower than "cannot be placed right now" and that contention never shows up in it. Read that before treating a `false` as an all-clear.

**A status that is not changing is not progress**, so give any wait loop a deadline, and at the end of it read both: a non-`null` `resource_shortfall` for the busy-node case, and the live pair for the too-big-for-any-node case.

**Over-requesting VRAM hangs with no terminal state on the path where your number becomes a `VRAM_MB` request** — a cluster that advertises it. That is the failure you must recognise, because the skill's usual "poll until terminal state" advice deadlocks on it. The other three paths do something else: with a smallest-GPU size known, `deploy_app` raises up front and you get an error rather than a wait; on an elastic cluster with no GPU worker yet, the request pends until one joins — but it is **the same `VRAM_MB` request**, entered through the same branch, so once a worker is there it is compared against that worker's GPU exactly as above. A request that fits starts; one that does not goes back to hanging with no terminal state, and now nothing else is coming. `placement_shortfall` then reads a non-zero `largest_node`, which is how you tell this from a worker that advertises no `VRAM_MB` (`largest_node: 0`) and from the true cold start before anything has joined (`false` with an empty shortfall, since SLURM excludes the head from node status); and where nothing is known, `gpu_memory_mb` never enters the request at all — the replica reserves a whole GPU and then runs or runs out of memory, so an over-request shows up as a crash, not a hang.

| You over-request | What happens |
|---|---|
| CPU or RAM | the **deploy call itself raises** `ValueError: Insufficient resources`, within seconds (single-machine). **No app is created, so there is no status to poll and it never reads `DEPLOY_FAILED`.** See the per-mode table below: one mode never fails at all |
| VRAM | stays `DEPLOYING` indefinitely — measured at **10.8 minutes** before it was killed by hand |

On the `VRAM_MB` path Ray has nothing to schedule the replica onto, so it queues rather than failing. Put a wall-clock deadline on every GPU deploy loop (3 minutes is generous for an app whose image is warm), and at the deadline **ask `unschedulable` rather than assuming**. This is the one path where that field answers the question cleanly: your number became a `VRAM_MB` request, so an over-request exceeds the node's own `total_vram_mb` and reports `true` with the shortfall naming it. A `false` here means the opposite diagnosis — contention, or a reading taken before Ray Serve wrote its slow-start message — and the fix for that is waiting or capacity, not a smaller number. `bioengine cluster status` will show the request pending against a device that cannot satisfy it.

**On a SLURM worker this diagnosis is invalid** — pending is the designed cold-start path there, and the wait includes the site's own queue. Read [references/hpc_apps.md](hpc_apps.md#2-a-deploy-is-a-queue-submission-so-still-deploying-is-not-a-diagnosis) before putting a deadline on anything.

**The insufficient-resources error does not name the resource that was short.** It prints the whole request dict and leaves you to compare it against the cluster yourself. Change one resource at a time when you are converging on a working set, or you will not know which one moved.

**Warm up the device in `async_init`.** Preloading weights is not enough. With the model already resident, the first call still cost **2.19×** the tenth — that is CUDA context creation, kernel autotuning and cuDNN algorithm selection, all triggered by the first tensor that actually reaches the device. One throwaway forward pass in `async_init` moves the whole cost into startup, where nobody is waiting on it:

```python
@bioengine.async_init
async def load(self) -> None:
    import numpy as np, torch
    self._model = ...                                       # weights on device
    with torch.inference_mode():
        self._model(self._to_tensor(np.zeros((256, 256), np.float32)))   # discard the result
```

Use a realistically-shaped input. A warm-up at the wrong shape re-triggers autotuning when the real one arrives.

**Verify your computation ran on the GPU, not merely that a GPU exists.** `torch.cuda.is_available()` answers a question about the *host* and stays `True` while your model quietly runs on CPU. Assert on the tensors instead:

```python
assert next(self._model.parameters()).is_cuda        # weights are on the device
assert out.device.type == "cuda"                     # so is the output
```

And do not use GPU utilisation to answer this. NVML averages over roughly a **1 second** window, so a sub-second inference call reads **0%** on a card that just ran it — which looks exactly like silent CPU fallback. If you want a utilisation reading to mean something, loop the call for several seconds while you sample.

**Treat the reported GPU numbers as unreliable.** On a working GPU app, `application_resources.num_gpus` read `0`, and `bioengine cluster status` reported `used_gpu: 0.01`. `used_gpu_memory` was wrong in both directions in the same session: **466 MiB with nothing deployed**, and **1624 MiB after everything had stopped**, against 15 MiB actually on the card. These fields are for rough capacity planning. For "is my app on the GPU", use the tensor assertions above, and for "what is really on the card", read `nvidia-smi` on the node.

**Stopping an app does not free its GPU immediately, and waiting for the stop is not the same as waiting for the resources.** From **`bioengine` CLI 0.16.158** (`bioengine --version`, not the worker's) `bioengine apps stop` waits by default until the worker no longer has the application, so it no longer returns while the undeployment is merely scheduled. That is a statement about the *application*, not about its memory: the command polls `get_app_status` for `NOT_RUNNING` or an absent entry, and nothing in that check looks at VRAM. A redeploy issued 5 seconds after an old-style stop failed with `Insufficient resources`, and whether the resources are back by the time the new wait returns is **not measured**. So keep polling `bioengine cluster status` until the VRAM is actually released rather than sleeping a fixed amount, or trusting the stop's exit.

For VRAM sizing procedure, release-between-calls patterns and per-strategy examples, **load [references/model_serving.md](model_serving.md#gpu-allocation-strategies)**.

### Apps on an HPC (SLURM) worker

If the worker you are targeting runs `--mode slurm`, four things change for your app, and two pieces of advice above become wrong. **Load [references/hpc_apps.md](hpc_apps.md) before you write the app**, not after it fails.

The short version: every Ray worker node is an `sbatch` job with a wall clock (default `4:00:00`), so **any unit of work that can outlive it must checkpoint and resume**; a deploy may wait in the site's SLURM queue, so "still `DEPLOYING`" is not a diagnosis; a node whose GPU does nothing for about five minutes is given back even with a live replica on it, so an idle app disappears into the queue and a long CPU phase can be cut off; and cross-replica coordination must go through the shared workspace directory, whose shared-ness an app currently cannot detect at runtime.

### Composition apps and frontends

For apps with multiple deployments (e.g. one entry deployment routing to several runtimes) or a frontend HTML UI, **load [references/app_templates.md](app_templates.md)** — full working templates for simple, composition, and frontend cases.

### Advanced serving patterns

GPU VRAM sizing and release, multiplexing, HuggingFace integration, BioImage.IO model loading, auto-scaling: **load [references/model_serving.md](model_serving.md)**.

### Streaming datasets into your app

If your app reads image data, stream it from a public repository or from the BioEngine local data server instead of bundling it. **Load [references/data_sources.md](data_sources.md)** for the BioImage Archive workflow, the choice between `zarr.open(uri)` (vanilla fsspec) and `HttpZarrStore(base_url=uri)` (shared chunk cache), and how to read OME-Zarr from a local BioEngine dataset through the same code path via `bioengine.datasets`.

### Live test cycle

Live testing on a real worker is **required** before bumping version. There is no useful local emulation of Ray Serve + Hypha registration — deploy to a worker the user has access to.

Each round ends by measuring the deployed app against the goal from its [intake](#intake-for-an-app-build). Keep iterating until it is met, or stop and report why it is not.

```bash
# 1. Upload + deploy in one step. Use this for the FIRST deploy of an app-id.
#    To update an app that is ALREADY running, see "Updating a running app" below —
#    deploy alone does not reliably roll the running replica forward.
bioengine apps deploy ./my-app/ --app-id my-app --hypha-token $HYPHA_TOKEN

# 2. Monitor (wait for all deployments to reach HEALTHY)
bioengine apps status my-app --logs 50

# 3. Call — try <workspace>/my-app first and check it with `--list-methods`; whether the
#    short id carries the methods depends on the app (see "Service IDs" above). Resolve the
#    concrete per-replica service ID when it does not, or to name one worker's app.
bioengine apps status my-app --json
#   → check result["my-app"]["status"] != "STATUS_UNAVAILABLE" FIRST (worker 0.16.167+):
#     such an entry has no service_ids at all, so the next line raises KeyError — see the
#     ⚠ below and "STATUS_UNAVAILABLE is not a state of your app"
#   → then find result["my-app"]["service_ids"]["websocket_service_id"]
#   → the same payload carries "static_site_url", the app's frontend URL
#
# POLL FOR A NON-EMPTY websocket_service_id, NOT FOR status == RUNNING. After a redeploy the
# status can read RUNNING with both deployments HEALTHY and the right running_version, while
# service_ids.websocket_service_id is still null — and get_service then raises
# "AssertionError: Service ID must be a string." Every automated deploy-then-call loop hits
# this, so gate on the field you are about to use.
#
# From worker 0.16.178 the same null also means "Hypha says this service does not exist":
# the worker checks each app's registration with Hypha, so an app can read RUNNING with
# service_registered false and null ids while its service is gone. Keep polling; the
# worker asks the app to register again after a few minutes. The payload's
# service_registration_check.verdict says how it knows: "present"/"absent" are Hypha's
# answer, "unanswered"/"unreachable" mean the worker could not ask, so service_registered
# is then only the app proxy's own last report.
#
# ⚠ But FIRST check status != "STATUS_UNAVAILABLE" (worker 0.16.167+, see "STATUS_UNAVAILABLE
# is not a state of your app"). Such an entry has no service_ids at all, so indexing into it
# raises KeyError and the loop dies instead of polling again — and the app may be running
# fine. Treat it as "ask again", never as a failure.
bioengine call <ws>/<worker_client_id>-<replica>:my-app ping --json

# A method that takes arguments needs --arg/--args. A bare key=value is NOT
# accepted and fails with "Error: Got unexpected extra arguments":
bioengine call <ws>/<worker_client_id>-<replica>:my-app greet --json --arg name=Wei
```

> **Updating a running app: use `apps run --version`, not `apps deploy`.** `bioengine apps deploy` against an app-id that is already running uploads the new artifact version and restarts the replica, but the restarted replica has been observed coming back **on the old code**, with `version`, `running_version` and `version_verified` all reporting the stale version while `status` stays `RUNNING`. Reproduced deterministically on two consecutive Python changes. The path that reliably rolls a running instance forward is two steps:
>
> ```bash
> bioengine apps deploy ./my-app/ --app-id my-app --hypha-token $HYPHA_TOKEN   # uploads the new artifact version
> bioengine apps run my-app --app-id my-app --version 1.0.3                    # moves the RUNNING instance onto it
> ```
>
> `apps run` takes `--version`; `apps deploy` has none. The update lands in roughly 25–30 s. Tracked upstream as [aicell-lab/bioengine#157](https://github.com/aicell-lab/bioengine/issues/157).
>
> **Confirm the update behaviourally, not from a status field.** After the update, call the method and look for the thing you changed. `status: RUNNING` is worthless as an update signal, because an app being updated was already `RUNNING` — a "poll until terminal state" loop exits on the first poll, one second in, reporting success on a stale replica. `version_verified: true` has been observed while the live code was two versions old.
>
> **`running_version` only tracks the Python replica.** The static frontend and the Ray Serve deployment version-skew independently, by design. Redeploy with a change to `frontend/` only and **`running_version` never advances — polling it waits forever** while the new HTML is already being served. Verify the two separately: `running_version` for Python changes, and `curl` on `static_site_url` diffed against your local file for frontend changes.
>
> Be precise about *why*, because the comfortable explanation is wrong and it hides an outage. The replica is **not** kept. A frontend-only redeploy restarts it: replica uptime measured at 70.0 s before and 3.9 s after, with a ~10–15 s window in which the app is unavailable, while the Python files were md5-identical. What does not happen is a *version bump* — the replica comes back at the same version, which is why the number you are polling never moves. So a frontend-only change is not free. If the app is serving users, that redeploy costs them the same interruption a Python change would.
>
> **That skew has a user-facing consequence, so deploy defensively.** The static site serves the artifact head while the replica serves whatever version it is actually on. A redeploy that changes both can therefore put a new UI in front of users while the old backend is still answering, and the UI asks for a field the backend cannot return. Two habits make this survivable. Land the Python change and confirm it behaviourally *before* shipping frontend code that depends on it. And render new fields defensively — `o.newMetric != null ? fmt(o.newMetric) : "—"` degrades to a dash instead of `undefined` across the window where the two disagree.

> **HYPHA_TOKEN inside deployments.** Apps that connect back to Hypha internally need `HYPHA_TOKEN` set in the Ray actor environment. Always pass `--hypha-token $HYPHA_TOKEN` (CLI) or `hypha_token=token` (Python API). Do **NOT** use `--env HYPHA_TOKEN=...`. It is not ignored: the `hypha_token` parameter takes precedence and **overwrites** it, so a token passed that way is not what the replica ends up using. See [Per-deployment tokens](#per-deployment-tokens) for the one path where the env value does reach a replica, and why it is not durable there either.

After verifying behaviour: bump `version` in `manifest.yaml` and commit.

### Versioning & the dev-iteration workflow

A committed artifact version is **immutable** and its content is exactly what a deploy runs, so a version string must map to one bundle forever. Two rules keep that true:

- **Never delete-and-recreate a committed version to change its code, and never deploy a staged (uncommitted) version** — deploy pinned, committed versions only.
- Upload only through the worker (`upload_app` / `scripts/upload_app.py`): it uploads the **whole folder** and rejects any `manifest.yaml` version that isn't strictly greater than every existing one (PEP 440).

To iterate without inflating the release history, use pre-releases: upload `X.Y.Z-dev1`, `-dev2`, … (each a real, deployable, strictly-increasing pre-release), then delete the `-dev*` pre-releases and publish the verified bundle **once** as `X.Y.Z`. Hypha supports `delete(artifact_id, version=…)`; pre-releases have no consumers so deleting them is safe — **never delete a *released* version** (it breaks `list_apps().artifact_versions` consumers).

**Order matters: delete the pre-releases BEFORE uploading the release, and delete them newest-first.** Deleting a version re-points every later version at the preceding slot's payload, so deleting afterwards leaves `X.Y.Z` silently serving a dev bundle — it still resolves and still deploys, it just returns the wrong files. Deleting first is safe because the pre-releases are the newest versions at that point, so nothing follows them to shift; within them, working backwards keeps that true for every single delete. `worker.delete_app_version` enforces this from BioEngine 0.16.53 — it refuses any version that has a later committed version, naming the ones at risk.

**Stop `<app>-dev` before deleting its pre-releases, and WAIT for it to be gone.** `delete_app_version` also refuses a version that is *currently deployed* (`Version 'X' of 'Y' is currently deployed as application 'Z'. Stop it first with stop_app().`), and a `--dev` run always leaves `<app>-dev` running on the newest pre-release. So the full order is: `stop_app('<app>-dev')`, wait until it is really gone, delete the pre-releases newest-first, then upload the release.

The wait is the part that is easy to miss, because **`stop_app` is fire and forget**: it starts the teardown in a background task and returns at once, while the worker keeps the application in the table the delete guard reads. That teardown covers a `serve.delete` that can take up to a minute, plus a confirmation window after it. Stop and delete back to back and you get the very refusal the stop was meant to clear. Poll `get_app_status(application_ids=['<app>-dev'])` until it answers `NOT_RUNNING`, which the worker returns exactly when the application has left that table, and put a deadline on the loop (three minutes is generous).

On a worker older than 0.16.53 there is no `delete_app_version` at all and the delete falls through to `public/artifact-manager`, which has **no deployed-version guard**: there, deleting a still-deployed version is not refused, it simply happens, and the release then serves the dev bundle. So confirm the app is gone whichever worker you are on. The helper does all of this:

```bash
# iterate — uploads <version>-devN (auto), deploys <app>-dev; test, fix, repeat
python scripts/upload_app.py ./my-app --worker <worker_service_id> --dev [--disable-gpu]

# publish — stops <app>-dev and waits for it to go, deletes the -dev* pre-releases,
#           THEN uploads the SAME folder as the clean release <version>
python scripts/upload_app.py ./my-app --worker <worker_service_id> --release
```

`<version>` is read from `manifest.yaml`; the local file is never modified.

> **After your first live deploy of a new app: leave a feedback report.** If `runtime_env`, RPC schema, composition wiring, or anything in `app_templates.md` / `model_serving.md` tripped you up, see [§ Leave a feedback report](#leave-a-feedback-report) at the end of this file. The first agent to write a fresh app for a domain almost always has the most valuable feedback.

---

## 3. Deploy an existing app

You have an artifact ID (e.g. `bioimage-io/model-runner`) and a worker you have access to. You don't need the app's source — just deploy the artifact.

### CLI

```bash
# First check what's already running:
bioengine apps status

# Deploy a fresh instance with a stable, addressable ID.
# Pass --hypha-token if the app talks back to Hypha internally (most do):
bioengine apps run bioimage-io/cellpose-finetuning \
    --app-id cellpose-finetuning \
    --hypha-token $HYPHA_TOKEN

# To update an already-running instance to the latest artifact version,
# pass the SAME --app-id as the running instance:
bioengine apps run bioimage-io/cellpose-finetuning \
    --app-id cellpose-finetuning \
    --hypha-token $HYPHA_TOKEN
```

### Python — `worker.deploy_app(...)`

Equivalent path when you already have a Hypha client open (no separate CLI process). Use this from agents that resolve the worker themselves rather than via the `BIOENGINE_WORKER_SERVICE_ID` env var — with `worker_service_id()` from [references/service_ids.md](service_ids.md), which resolves over HTTP, **not** with `list_services`, which hangs against a busy workspace:

```python
# NOT f"{workspace}/bioengine-worker": that names a service without naming the
# client that registered it, so it fails as soon as the workspace holds more
# than one worker. See references/service_ids.md.
worker = await server.get_service(worker_service_id(workspace, "bioengine-worker-kth"))
result = await worker.deploy_app(
    artifact_id="bioimage-io/cellpose-finetuning",
    application_id="cellpose-finetuning",   # stable id ⇒ stable, addressable service
    hypha_token=token,                      # apps that register back to Hypha need this
    # version="0.0.28",                     # optional pin; read "Which version you get" below
)

# BioEngine 0.16.29+ returns a mapping; 0.16.28 and earlier return a bare string.
# Workers are pinned individually and you generally cannot tell which one you are
# talking to, so take the id from the value in hand rather than from a version check.
app_id = result if isinstance(result, str) else result["application_id"]
```

The artifact path is the **default deployment route for any agent that doesn't have a local clone of the app's source** — the CLI's `bioengine apps deploy ./my-app/` form is for app *authors* uploading a new version.

#### What `deploy_app` returns

**BioEngine 0.16.29 and later** return a mapping:

```python
{"application_id": str, "artifact_id": str, "version": str, "version_source": str}
```

`version_source` is one of `requested`, `latest`, or `inherited`. `artifact_id` comes back because a bare artifact name is expanded server-side, so the id you get is not always the id you passed.

**BioEngine 0.16.28 and earlier** return the resolved `application_id` as a bare string. Use the `isinstance` shim above until every worker you target is on 0.16.29+, then drop it.

#### Which version you get

**If you want the newest published version, omit `version` and then require `version_source == "latest"`.**

```python
if not isinstance(result, str) and result["version_source"] == "inherited":
    raise RuntimeError(
        f"expected to deploy the newest version, got {result['version']} "
        "because that application_id was already running"
    )
```

That check can fail, so it protects you. `inherited` means the `application_id` was already running and **you got the version it was already on, not the artifact's newest**. This is the trap: omitting `version` does *not* mean "latest" for an application_id that already exists. `bioengine apps deploy` aborts on `inherited` for exactly this reason.

**Do not check `version_source` when you passed an explicit `version`.** It is always `requested` on that path, so a guard like `if result["version_source"] != "requested"` can never fire, and comparing `result["version"]` against what you asked for is vacuous for the same reason: the value is echoed back. A version that cannot be served **raises** instead, so the protection on that path is `try` / `except`, not a field check.

| you passed | you get | `version_source` |
|---|---|---|
| a version that exists | that version, rolling forward **or back** | `requested` |
| a version that does not exist | `ValueError` | (raises) |
| nothing, application_id already running | the running version | `inherited` |
| nothing, fresh application_id | the artifact head | `latest` |

> **Known limit.** If the artifact has an **open uncommitted stage**, Hypha's `read()` returns the published state without consulting the version index, so your requested version is silently ignored while `version_source` still reports `requested`. This is the one case where `requested` is actively misleading rather than merely uninformative, it is pre-existing in the artifact layer, and it is not detectable from the return value.

### Per-deployment scaling

Pass `scaling={class_name: {num_replicas | autoscaling_config}}` to fix or autoscale each user `@bioengine.app` deployment independently. The map key is the **class name** as shown under `deployments` in `get_app_status`; the ProxyDeployment (WebSocket/WebRTC bridge) is always one replica and not addressable:

```python
await worker.deploy_app(
    artifact_id="bioimage-io/my-app",
    application_id="my-app",
    scaling={
        "EntryDeployment": {
            "autoscaling_config": {
                "min_replicas": 1, "max_replicas": 8,
                "target_num_ongoing_requests_per_replica": 4,
            },
        },
        "RuntimeDeployment": {"num_replicas": 1},
    },
)
```

Each entry sets exactly one of `num_replicas` or `autoscaling_config` (Ray Serve's own constraint). Classes not in the map run at one fixed replica. On update with a matching `application_id`, the full scaling map replaces the previous one — pass the previous value back unmodified for any deployment you don't want to change. Omitting `scaling` on an update preserves the prior map; passing `scaling={}` resets every deployment to defaults. The map round-trips through worker restarts via `app_data["scaling"]`.

### App-cache inspection (`list_app_directories`, `clear_app_directory`)

For dashboards and disk-cleanup automation. The worker exposes two on-demand admin methods that walk the Ray actor pods' `apps_workdir` (where v0.11.4+ replica caches actually live — the worker pod itself is FS-thin):

```python
dirs = await worker.list_app_directories()
# → [{name, application_id, path, is_running, size_bytes, last_used_unix, node_id}, ...]
# `last_used_unix` is the latest mtime in the cache tree (proxy for "last used");
# `node_id` identifies which Ray node holds each entry (per-node FS topologies show
# the same application once per node that cached it).

# Refuses if the app is still RUNNING; stop_app first.
await worker.clear_app_directory(application_id="model-runner")
# → {mode: "shared"|"per_node", deleted_on: [node_ids], not_found_on: [node_ids]}
```

The first call probes whether `apps_workdir` is shared across Ray nodes (writes a marker, reads from every node, deletes); the result is cached for the worker's lifetime. **The worker never triggers these calls automatically — they are dashboard-only.**

> **`--hypha-token` is required for any app that calls back into Hypha** — model-runner, cellpose-finetuning, anything that registers services or reads datasets via Hypha RPC. Without it the deployment fails inside the actor with `RuntimeError: HYPHA_TOKEN environment variable is not set.` (you'll find this in `deployments[<name>].message`, not the top-level error). If you don't know whether an app needs it: pass it anyway, it's harmless.
>
> **Subtle trap: the "previous-token" fallback.** When `application_id` matches an already-running instance, `deploy_app` silently reuses the previously stored token if `--hypha-token` is omitted. So a redeploy on a worker that *already has the app running* will "succeed" without it — while the same redeploy on a worker *without a prior instance* fails. **Always pass it.** Don't rely on the fallback; agents that test on one worker and then deploy to another get bitten by exactly this.

#### Per-deployment tokens

Each `deploy_app` call can carry its OWN token, and each is independently revocable. The token you pass is written into the deployment's secrets and merged into every replica's runtime env at bind time, so user code reading `os.getenv("HYPHA_TOKEN")` in `__init__` receives it.

```python
await worker.deploy_app(artifact_id=..., application_id="app-a", hypha_token=token_a)
await worker.deploy_app(artifact_id=..., application_id="app-b", hypha_token=token_b)
```

CLI: `--hypha-token`.

**Do not reach for `--env HYPHA_TOKEN=...`.** The `hypha_token` parameter takes precedence and OVERWRITES an env-supplied value, so a token passed that way is not what the replica ends up using. On the one path where the env value does reach the replica (an explicitly empty `--hypha-token ''`, which the CLI does not do by default) it is not durable either: `HYPHA_TOKEN` is stripped from the recovery blob, so an app the worker has ADOPTED holds no token of its own and an update that omits `hypha_token` injects nothing. Check `recovered_app` in `get_app_status` rather than trying to remember whether a restart happened: the pod may have been rolled by someone else, and "after a restart" is only one cause of adoption. Read the flag in ONE direction only. `recovered_app: true` guarantees no token is stored. `false` means "not adopted", it does NOT mean a token is waiting for you: an app deployed over RPC without `hypha_token`, and an adopted app already redeployed once without it, both report `false` with no token. So pass `hypha_token` on every update that needs one, rather than inferring from this flag that you can omit it. The CLI's own warning calls this "silently ignored", which is the wrong mental model: the value is not filtered out, it is overwritten, and the practical question a reader has is where the token they are seeing came from.

**The limit, stated rather than implied.** Per-deployment tokens give you REVOCABILITY, not least privilege. Any token that can write a shared artifact in workspace W carries W's scope, so two deployments writing the same artifact hold equivalent power even with different tokens. Narrowing scope is not available today and the block is in Hypha, not BioEngine: `extra_scopes` is additive, grants nothing on its own, and marks the token specialized so it cannot open an app's startup RPC connection. So there is no artifact-scoped credential an app can actually use. Revoking one deployment's token without touching the others is achievable now; giving one deployment less authority than another is not.


> **CRITICAL — artifact ≠ app, `--app-id` is required to update.** One artifact can be deployed many times with different `--app-id`s. Running `bioengine apps run <artifact>` **without `--app-id` always creates a new instance with a random ID** — it never updates an existing running one. To update a running app, you MUST pass `--app-id <running-app-id>` (which you find via `bioengine apps status`).
>
> ```bash
> # WRONG — spawns a brand-new random instance, does NOT update cellpose-finetuning:
> bioengine apps run bioimage-io/cellpose-finetuning
>
> # CORRECT — updates the running 'cellpose-finetuning' instance to the latest version:
> bioengine apps run bioimage-io/cellpose-finetuning --app-id cellpose-finetuning
> ```

### App lifecycle

**Every `bioengine apps` command that talks to a worker needs one named**, which is all of them
except `validate`: `upload`, `run`, `list`, `status`, `logs`, `stop` and `deploy`. Without
`--worker` or `BIOENGINE_WORKER_SERVICE_ID` in the environment they exit with
`Error: No BioEngine worker service ID specified.` `validate` is the exception and is offline, which
is why the advice above runs it with no worker at all.

That bites hardest on `apps list`, because the advice around it is "run this before you pick a
name", so it is the first worker-facing command a new agent runs. Resolve the id once (see
[references/service_ids.md](service_ids.md)) and export it:

```bash
# the value is whatever service_ids.md resolves for your site; the client-id shape
# differs between sites and some carry no hash at all
export BIOENGINE_WORKER_SERVICE_ID=bioimage-io/bioengine-worker-<site>:bioengine-worker
```

```bash
bioengine apps list                            # what artifacts are available to deploy
bioengine apps status [APP_ID]                 # what's actually running on the worker
bioengine apps status <app-id> --logs 50 --json  # actor logs, LIVE replicas only (see the caveat below)
bioengine apps logs <app-id> -n 50             # the same logs plus the last DEAD replica — use after a crash
bioengine apps stop <app-id> -y                # stop a running instance (-y skips the confirmation prompt)
```

App states: `NOT_STARTED` → `DEPLOYING` → `RUNNING` / `DEPLOY_FAILED`. Deployments are ready when all reach `HEALTHY`.

**That state machine describes a *first* deploy only.** An app you are updating is already `RUNNING`, so a "poll until terminal state" loop exits on the first poll and reports success on whatever replica is live — stale or not. For updates, ignore `status` and confirm behaviourally (see [Live test cycle](#live-test-cycle)).

**`STATUS_UNAVAILABLE` is not a state of your app — it is the worker saying it could not find out.** From worker **0.16.167** each application's status is read under its own bound, so one application that never answers no longer costs you the others. The application it could not read comes back as a two-key entry — **no `deployments` map and no `service_ids`**, so check an entry's `status` before indexing into it:

```json
{"status": "STATUS_UNAVAILABLE",
 "message": "Status for 'x' could not be read: the read exceeded the 30s per-application bound. This says nothing about whether the application is healthy -- only that this worker could not determine it. The worker log carries the underlying cause, with a traceback where there was one."}
```

Read it as **unknown**, never as a fault — the application may be perfectly healthy. Every reason uses the same `Status for '<id>' could not be read: <reason>.` opening, and only `<reason>` differs: the bound firing gives `the read exceeded the 30s per-application bound`, a read that *raises* gives the exception, as in `KeyError: 'deployments'`, and one that is cancelled gives `CancelledError`. ⚠ **Match on the opening, not on a bound or a timeout** — only the first of those three mentions a limit, because only that one reached a limit. Three consequences for your code. Do not treat it as terminal in a poll loop, because nothing about the app has been established. Do not treat it as `NOT_RUNNING`, which is a statement about the *app* where this is a statement about the *read* — conflating them reads a running app as stopped. And read each entry on its own: an entry that is NOT unavailable is complete and correct, so do not discard a whole reply over one bad entry — but do not read the surviving entries as proof the others were merely unlucky, because the next paragraph but one explains when they are not.

**Re-reading the one application on its own does NOT get you a better error.** A single-application call goes through the same bound and the same exception collection, so `get_app_status(application_ids=['x'])` returns the same `STATUS_UNAVAILABLE` entry — after waiting the full bound again if the read is hung. `message` is the only place the reason appears in the reply, so read it rather than the status alone; for a read that *raised*, the worker's own log carries the traceback, which the reply never does.

**If EVERY entry comes back unavailable, read that as a worker-level problem, not as many broken apps.** The per-application reads share one proxy actor that Ray serialises, so a read stuck inside that actor delays the ones queued behind it and they can time out in turn. The bound isolates an application that is slow on its own; it does not isolate contention on the shared actor. The work before the reads — the connection check and the cluster-wide Serve-details read — is not bounded at all, so a wedged head still hangs the call. ⚠ **This shape is new for the call you probably make, so assume your code does NOT already handle it.** `DEPLOYING` and `NOT_RUNNING` return a similar two-key entry, but only when you *name* an application the worker is not tracking. An unfiltered `get_app_status(None)` covers tracked applications only, and before 0.16.167 every tracked entry carried both `deployments` and `service_ids` — so for an unfiltered reply this is the first time an entry can be missing them. Any line that reaches straight into `entry["service_ids"]["websocket_service_id"]` or `entry["deployments"]` now raises `KeyError` on a **running** application the worker merely could not read. Guard on `status` first:

```python
info = (await worker.get_app_status(None))["my-app"]
if info["status"] == "STATUS_UNAVAILABLE":
    raise RuntimeError(f"the worker could not read this app: {info['message']}")
sid = info["service_ids"]["websocket_service_id"]
```

A bare `.get("service_ids", {})` is worse than the `KeyError` here: it turns "the worker could not tell us" into "this app has no services", which is the `NOT_RUNNING` conflation warned about above, in "Read it as unknown". **Before that worker version an unresponsive application hung the entire call**, so you got nothing: not a partial result, and no indication of which application was stuck.

**And `DEPLOYING` is not guaranteed to be transient.** A replica Ray cannot place is unschedulable rather than invalid, so it queues in `DEPLOYING` with no timeout and no `DEPLOY_FAILED` — measured at 10.8 minutes before manual intervention. **Whether an over-request is refused or queues depends on the cluster, not on the mode**, and every outcome below is live. `builder.py`'s GPU sizing has **four** cases, and only one of them checks anything at deploy time:

* **`VRAM_MB` advertised** — your `gpu_memory_mb` becomes a `VRAM_MB` resource request and there is **no deploy-time check**. An over-request pends in Ray, which is the 10.8-minute `DEPLOYING` hang above: still reachable. A single-GPU head advertises `VRAM_MB` when VRAM detection succeeds, and so do **single-GPU** SLURM workers when `nvidia-smi` detection succeeds on the node. A **multi-GPU** node deliberately does not — a node-level sum would let a replica claim more than any one device has.
* **No GPU node has reported in yet on an elastic (SLURM) cluster** — no smallest-GPU size is known, so this also takes the no-check path. Submitting before the first GPU worker starts means an impossible request pends rather than being refused.
* **`VRAM_MB` not advertised**, with a smallest-GPU size known — sizing falls back to a GPU fraction, and *that* path is **the only one that refuses at deploy time**, since 0.15.0: *"gpu_memory_mb=N does not fit the smallest GPU on the cluster (M MB)"*.
* **Nothing known at all** — not elastic, no `VRAM_MB`, and no smallest-GPU size (the proxy is unreachable, or no node reported GPU memory). Sizing falls through to `num_gpus = 1.0` with a logged warning and **no check**: the replica reserves a whole GPU whatever you asked for. A request far larger than any device is neither refused nor sized down; it simply waits for a whole GPU.

**How to tell which case you are in:** a node that does not advertise `VRAM_MB` reports `total_vram_mb: 0` in the per-node cluster status. If every GPU node reports `0`, you are on one of the non-`VRAM_MB` paths and whether you get a refusal depends on whether a smallest-GPU size is known.

**A CPU or RAM over-request fails fast only where the worker gates on it, and one mode never gates at all.** The admission check runs before deployment, comparing the request against each node's free resources (per node, because a replica has to fit one node), and then branches on the cluster mode:

| mode | an over-request it cannot place |
|---|---|
| single-machine | raises at deploy time: `ValueError: Insufficient resources for application '<id>'`, with the per-node free figures. This is the fail-fast case: it is a pre-flight check, so it answers in seconds rather than minutes |
| SLURM | first asks whether one more worker *could* satisfy it, from `default_num_cpus` / `default_num_gpus` / `default_mem_in_gb_per_cpu` and the `max_workers` headroom, counting a submitted-but-unregistered job as capacity on the way. If one could, the deploy PENDS until that worker joins, and **`resource_shortfall` stays `null` the whole time** because the check decided the request is satisfiable. A job that never starts (full partition, held job) therefore looks exactly like a healthy pending deploy: read `squeue` for the worker's job and keep a wall-clock deadline on the loop. If none could, it raises as above |
| external-cluster | **never raises.** It logs the same refusal as a warning with `Assuming Ray autoscaling is available.` and proceeds |

So on an external cluster an unplaceable CPU or RAM request does not fail at all: it waits for a node that may never come, which is the `NOT_STARTED`-is-terminal case described below. Read `resource_shortfall` rather than waiting on a failure that is not coming.

**What `unschedulable` actually reports is narrower than "cannot be placed right now".** The comparison is against each node's **total** capacity, not its free capacity — a replica has to fit on one node, so the question asked is whether *any single node could ever* satisfy the requirement, however idle the cluster. Two consequences a reader has to have:

* **Contention never shows up.** A requirement that fits a node but is temporarily held by a sibling leaves `unschedulable: false` and an empty `placement_shortfall`. Measured: 16000 MB against a 24000 MB node reports `{"unschedulable": false, "placement_shortfall": {}}`. That is the measurement, taken from the projection in isolation. **So `false` does not mean "not a placement problem".**

  What it does **not** license is reading `false` plus an empty shortfall as *"therefore contention"*. From **0.16.159** that reading has one cause fewer — resources are ANDed per node, so a requirement split across two nodes (the CPUs on one, the GPU on another) is now reported as `unschedulable: true` instead of hiding here. But at least three causes remain and the field cannot tell them apart:

  * **contention** — a sibling holds the node, and waiting fixes it;
  * **a healthy cold start** — a replica building its `runtime_env` is pending with `false` and an empty shortfall, and nothing is wrong at all;
  * **an uncomparable requirement** — an accelerator label or custom resource no node reports is never compared, and absence of evidence is reported as no shortfall.

  So a pending replica in that state still needs a wall-clock deadline rather than an explanation. `capacity_by_node` is what narrows it: compare the requirement against one node's `total` and `used` — reading `capacity_note` first, because `used` may already include this replica's own lease.
* **A growing cluster is a false positive.** On a cluster that could add a larger node than it currently has, a replica the autoscaler would eventually place is reported as a shortfall. The worker leaves that in deliberately, because the alternative is reporting nothing.

What it does catch is the permanent case: a requirement no node in the cluster can hold — a node lost, or a request larger than the biggest machine. Since 0.16.121 `get_app_status` names that directly: see [unschedulable and placement_shortfall](#unschedulable-and-placement_shortfall). Every wait loop still needs a wall-clock deadline of its own — see [GPU apps](#gpu-apps).

#### `unschedulable` and `placement_shortfall`

Per deployment in `get_app_status`, from worker 0.16.121:

```jsonc
"deployments": {
  "MyApp": {
    "status": "UPSCALING",          // identical for a stuck deployment and one waking up
    "replica_states": {},           // also identical — so neither field separates them
    "unschedulable": true,
    "placement_shortfall": { "VRAM_MB": { "required": 80000.0, "largest_node": 24000.0 } },

    // from worker 0.16.159 — absent on anything older
    // `required` is the WHOLE requirement, so it always contains whatever
    // `placement_shortfall` names — both are parsed from the same message.
    "required":         { "CPU": 5.0, "GPU": 1.0, "VRAM_MB": 80000.0 },
    "capacity_by_node": {
      "<node id>": {
        // keyed by RESOURCE name, not by the node-status field name
        "total": { "CPU": 8.0, "GPU": 1.0, "memory": 34359738368.0, "VRAM_MB": 24000.0 },
        "used":  { "CPU": 5.0, "GPU": 1.0, "memory": 8589934592.0,  "VRAM_MB": 16000.0 }
      }
    },
    "capacity_note": "total is what each node could ever hold; used is what the cluster status ..."
  }
}
```

All five keys are always present, so you never have to tell an absent key from a `false` or empty
one. When no requirement could be read out of the status message, `required` and `capacity_by_node`
are empty dicts and `capacity_note` is the empty string.

**`used` may already include the lease of the replica you are asking about.** Ray charges a granted
lease to a node while the replica is still pending, so a node that looks short by about one
replica's worth may be the node this replica is already being placed on. Compute `total - used` and
render "no room" and you will say that about a healthy cold start. `capacity_note` carries this
warning in the payload itself, in prose, for exactly that reason — if you show the numbers, show the
note beside them.

Two more things that will bite a naive consumer:

- `used` is passed through **unclamped by this projection**. It is clamped one layer earlier, where
  the figures are produced (`used = max(0, total - available)`), so a real worker gives you
  `used <= total` and you will not actually see a negative — do not go hunting for one. Guard the
  subtraction anyway, because nothing in the projection enforces it. `unschedulable` never reads
  `used`, so a skewed figure there never skews the boolean.
- A resource whose figure could not be read is **omitted** from its inner dict rather than reported
  as `0` — reporting zero would assert "idle" about a node nothing is known about. Treat both inner
  dicts as partial and index them with `.get()`.

**Why it exists.** A deployment whose replicas cannot be placed and one waking from
`min_replicas: 0` are *both* `UPSCALING` at zero `RUNNING` replicas, with identical
`replica_states`. Before this there was nothing to read.

**Two limits, both deliberate.**

- `unschedulable: false` is **not** a guarantee of placeability. A requirement in a resource
  with no counterpart in the node status — an accelerator label — is reported as no shortfall
  rather than guessed at.
- On a cluster that can grow a **bigger node** than any it currently has, a replica the
  autoscaler would eventually place reads `unschedulable: true` while it grows. The comparison
  is against the largest node that exists now.

`placement_shortfall` compares against the largest **single** node, because a replica is one
actor and has to fit on one node: two 24 GB cards on two nodes do not serve one 40 GB replica.

**From 0.16.159 `unschedulable` ANDs the resources per node, and that fixes a case it used to miss
silently.** Before, each resource was maximised across the cluster independently, so a requirement
of 4 CPUs and 1 GPU was judged placeable when *some* node had the CPUs and *some other* node had
the GPU. Nothing could place it, the deploy pended with no terminal state, and the report pointed
elsewhere: `unschedulable: false` with an **empty** `placement_shortfall`, which reads as "no
placement problem". Now the question asked is whether one node's totals satisfy every comparable
resource at once, so that case reports `true`.

Two properties of that comparison are worth knowing before you act on it. It is against each node's
**total** capacity, never its bookings, so the answer does not move when a node gets busy — what is
booked right now is `capacity_by_node.used`, for you to judge. And a requirement nothing could be
compared against on any node is still reported as no finding rather than as a shortfall, which is
the same "we could not look is not a verdict" rule as everywhere else here.


**`NOT_STARTED` can be terminal too, and the status alone never says so.** On an external cluster a deploy that no *single* node has room for is not rejected: the worker proceeds on the assumption that autoscaling will add a bigger node. When none arrives the app stays at `NOT_STARTED` with no `DEPLOY_FAILED`, no registered service and no app logs, because no replica ever started. It will not leave that state on its own, so a poll loop waiting for `RUNNING` waits forever: it needs a smaller request or a node that fits.

From worker `0.16.108` the status payload answers this directly, in `resource_shortfall`:

- `null` whenever some node had room, which is the ordinary case and means nothing is wrong. An app that is merely still deploying reads `null` here, so do not go hunting.
- otherwise `{"requested": {...}, "free_per_node": {"<node_id>": {...}}, "cluster_free": {...}, "detected_at": <unix float>}`. The pair worth reading is `requested` against `free_per_node`.
- **absent entirely** on workers before `0.16.108`, where its absence means "this worker cannot tell you" rather than "there is no shortfall". Treat missing and `null` as the same thing only once you know the worker's version.

`cluster_free` is diagnostic, **not** the admission test. Admission is per node, so four free GPUs spread over two nodes do not admit a four-GPU replica, and a cluster total that looks sufficient can accompany a deploy that genuinely cannot be placed.

> **`bioengine apps status --json` response shape.** The top-level dict is keyed by **app id** (not flat). The real payload carries about 27 keys per app; these are the ones worth knowing:
> ```json
> {
>   "my-app-id": {
>     "status": "RUNNING",
>     "version": "1.0.3",              // target: the artifact version the worker was last told to run
>     "running_version": "1.0.2",      // live: what the Python replica is ACTUALLY executing — can be null, see below
>     "version_verified": true,        // do not trust as an update signal — see below
>     "deployments": {
>       "MyDeployment":    {"status": "HEALTHY", "message": "...",
>                           "logs": {"<replica_id>": {"stdout": ["…"], "stderr": ["…"], "…": "…"}}},
>       "ProxyDeployment": {"status": "HEALTHY", "…": "…"}
>     },
>     "service_ids": {"websocket_service_id": "...", "webrtc_service_id": "..."}
>   }
> }
> ```
> So `result[app_id]["deployments"][deployment_name]["message"]` is where the actionable detail lives. The bare `bioengine apps status` output only prints per-deployment *status*, not the message — always pass `--json` when debugging.
>
> `version` vs `running_version` is the pair that actually diagnoses a stuck update, and they can disagree for minutes. `version_verified` reads like a guarantee and is not one: it has been observed `true` while the replica was two versions behind. Other fields you will see and can ignore for most work: `auto_redeploy`, `recovered_app`, `application_kwargs`, `scaling`, `start_time`, `last_updated_at`.
>
> **`running_version` is not always a version string — it can be `null` (Python `None`) on a perfectly healthy app.** The worker derives it from the *entry* deployment's replica identity, which the proxy records separately from Serve's own health. Three situations therefore yield `null`: no replica is in `RUNNING` state yet; replicas are up but the proxy has not recorded an identity for the entry replica yet; or the proxy could not be read at all. `status: RUNNING`, every deployment `HEALTHY`, `version: 1.0.0` and `running_version: null` therefore co-occur legitimately, and that is the normal reading a few seconds into a first deploy. A readiness gate written as `running_version == manifest_version` hangs forever on an app that is already serving traffic — which is the same trap as the frontend-only case above, reached a different way. Gate on a real call, as the live-test cycle does.
>
> **Two reported values do not echo your decorator, and neither means it was ignored.** `memory` has been observed reporting `2684354560` (2560 MiB) against a declared `memory_mb=2048`, and `gpu_enabled: true` for a CPU-only app whose own `application_resources` correctly read `{"num_cpus": 1, "num_gpus": 0, "VRAM_MB": 0}`. Read `application_resources` for what the app actually requested. The `memory` gap is not noise and is worth understanding rather than ignoring: 2560 MiB is 2048 plus the 512 MiB `proxy_memory_in_gb` default, the same addition described under [Key rules](#key-rules), and it is why the worker refuses a `memory_mb` equal to the node's `total_memory`. That refusal is the worker's own admission check, which blocks on a single-machine or SLURM worker; on an external cluster it warns and proceeds instead, and Ray then places the proxy actor wherever it fits.
>
> **The top-level `max_ongoing_requests` is NOT your decorator's — it is a different limit under the same name, and this one is worth chasing.** `@bioengine.app(max_ongoing_requests=...)` is a Ray Serve cap on **one replica of your deployment**. The `max_ongoing_requests` passed to `deploy_app` is how many callers the application's **ProxyDeployment admits across the whole instance**. The two are independent: setting either leaves the other at its default, so an author who wants "at most 4 at a time" and writes it in the decorator still has a proxy admitting the default 10. `get_app_status` reports the proxy's at the top level, which is why a declared `4` reads back as `10` — the 10 is somebody else's number, not your 4 being discarded. Measured 2026-11-12 on three live apps: `omezarr-view` 0.2.4 declares 32 and reported 10, `annotation-broker` 0.12.2 declares 20 and reported 10, and `model-runner` 2.11.6 declares 10 and reported 150 — a value no app source anywhere declares. Newer workers report your decorator's value separately, under `deployments.<ClassName>.max_ongoing_requests` — check for that key rather than for a version. Present means it is your deployment's own per-replica cap, `null` for the `ProxyDeployment` (which has no decorator) and for any deployment that sets no cap; absent means your worker predates the field and the top-level number is the only one you can see.
>
> **`application_resources` is the better field, not a reliable one, and on GPU it is neither.** The same field read `num_gpus: 0` for an app that was demonstrably running on the device. Nothing in this payload settles whether your work reached a GPU — assert on tensor placement inside the app instead, see [GPU apps](#gpu-apps).

> **`bioengine apps list --json` has a different top-level shape from `apps status --json`.** These are the two commands you will use together to verify a deletion, and they are not keyed alike. `apps list --json` is keyed by **full artifact id** and each value wraps the manifest one level down:
> ```json
> {"bioimage-io/my-app": {"manifest": {"name": "My App", "version": "1.0.3", "…": "…"}}}
> ```
> So it is `result["<workspace>/<alias>"]["manifest"]["version"]`, against `result["<app-id>"]["status"]` for `apps status --json`. A filter written for one shape returns an empty result against the other, with no error to tell you which one you were holding.

> **`logs` is nested two levels deep, and `bioengine apps logs` prints it — from client 0.16.45 on.** Older clients read `logs` off the replica projection, where that key never exists, so the command printed empty per-deployment sections while thousands of characters sat one level up; fixed in **0.16.45**, so upgrade rather than work around it. **After a crash `apps logs` is the one to reach for, not `apps status`**: only `apps logs` asks for a dead replica (`n_previous_replica=1`), and the crashed replica is the one whose logs you want. Measured on a live worker — per deployment, `apps logs` returned 2 replicas and `apps status --logs N --json` returned 1, the live one. In either payload `deployments[<name>]["logs"]` is **keyed by replica id, and each value is a dict**, not a string and not a list:
> ```python
> {"<replica-id>": {"creation_timestamp": ..., "timezone": ..., "stdout": [...], "stderr": [...]}}
> # a replica that has DIED carries one more key, from worker 0.16.65:
> {"<replica-id>": {"…": "…", "death_cause": {"reason": "OOM", "message": "…"}}}
> ```
> Two ways to get this wrong, and the second is the dangerous one. Slicing the outer dict as if it were text raises `TypeError: unhashable type: 'slice'`, which at least tells you. Iterating a replica value directly yields its **keys** — you print `creation_timestamp`, `timezone`, `stdout`, `stderr`, and on a dead replica `death_cause` too, and read them as log lines, with no error at all. Count on the key *names*, never on how many there are: the set grew by one in 0.16.65 and may grow again. Reach the lists explicitly:
> ```python
> for replica_id, rec in dep.get("logs", {}).items():
>     if not isinstance(rec, dict):      # the `error` entry is a plain string
>         print(f"--- {replica_id}: {rec}")
>         continue
>     lines = rec.get("stdout", []) + rec.get("stderr", [])
>     print(f"--- {replica_id}")
>     print("\n".join(lines[-50:]))
> ```
> **A replica that died tells you why, and the logs alone will not.** From worker **0.16.65** each dead replica's entry carries `death_cause`, because Ray Serve's controller only logs "crashed, marking it unhealthy immediately" and keeps no cause — so the replica that matters most is the one whose logs explain least. The value is `{"reason": ..., "message": ...}` or `None`:
>
> | `reason` | means |
> |---|---|
> | `OOM` | Ray's own memory monitor killed it. `message` carries Ray's error text. |
> | `WORKER_DIED` | the process exited on its own — a signal, or a crash. |
> | `NODE_DIED` | the node went away; `message` is appended with the node's own reason. |
> | `RAY_KILL` | a deliberate stop. |
> | `UNKNOWN` | Ray held a cause but no reason field. |
>
> ```python
> for replica_id, rec in dep.get("logs", {}).items():
>     if not isinstance(rec, dict):
>         continue
>     cause = rec.get("death_cause")          # absent or None on a live replica
>     if cause:
>         print(f"{replica_id} died: {cause['reason']} — {cause['message']}")
> ```
>
> `None` and absent both mean "no cause to report", and they are **not** the same as healthy: Ray returns no cause for a live actor *and* for a dead one the GCS has already evicted, so a dead replica you ask about too late looks exactly like a live one. Use the replica's presence in `get_deployment_replicas` to tell those apart, not `death_cause`. Against a worker older than 0.16.65 the key is simply absent, so `rec.get("death_cause")` is the safe read and a `KeyError` means you indexed it instead.
>
> **The timestamps inside those log lines are not UTC — and `timezone`, which tells you the zone, is NOT always there.** When a replica record carries `timezone` (e.g. `"CET"`) it names the zone of the timestamps *within* `stdout`/`stderr`, not UTC. Apply it before comparing them to a clock: **not applying it shifts every age by the offset**, in whichever direction the offset's sign gives. Measured on a de.NBI replica logging in `CET` (UTC+1): a line **8.1 minutes** old gave an age of **minus 51.9 minutes** against `datetime.utcnow()`.
>
> **Neither direction is safe in general. Which one hurts you depends on what your threshold guards:**
>
> | your check | zone AHEAD of UTC (age too small) | zone BEHIND UTC (age too large) |
> |---|---|---|
> | **gate on quiet** — "proceed only if nothing for 30 min" | refuses to proceed. Noisy, not harmful | **proceeds while traffic is live.** Silent |
> | **alarm on silence** — "alert if newest line older than 30 min" | **alerts an hour late.** A line 85 min old reads as 25, so nothing fires | alerts early. Noisy, not harmful |
>
> So an ahead-of-UTC zone is not the harmless one — it is exactly what makes a staleness watchdog report "everything is fine" about an app that stopped logging an hour ago.
>
> **And a negative age is a sufficient but NOT a necessary sign that the zone was missed.** It only appears for lines *younger than the offset*: under `CET`, a line 90 minutes old reads as 30 minutes old — positive, plausible, and wrong, with no signal at all. Treating a negative age as a could-not-run is worth doing and catches only part of it; the whole fix is to apply the zone, and to refuse when a record does not carry one.
>
> **And `creation_timestamp` is not the escape hatch it looks like.** It is a plain epoch value, so the arithmetic is easy — but it is `time.time()` taken when the replica **registered**, not when any line was written, so it dates the replica and cannot date a log line. It is conditional too, on the same `if ... is not None` as `timezone`. Use it for "how long has this replica been up", and for a line's age apply the zone or admit you cannot compute one.
>
> **The key is conditional, so do not default it to UTC.** The worker attaches it only `if timezone is not None`, and **four** shapes arrive without it — none of them needing unusual arguments:
>
> | zone-less shape | when |
> |---|---|
> | `{"stdout": [], "stderr": [], "death_cause": ..., "logs_omitted": True}` | every abnormally dead replica at the default `n_previous_replica=0` |
> | `{"stdout": [], "stderr": ["Error retrieving logs: ..."]}` | a replica whose log fetch raised — live or dead |
> | a normal record with no `timezone` | a replica registered with no zone in its metadata |
> | `{"error": "<message>"}` | see below: this one is **not** an entry |
>
> So any deployment with a crashed replica hands you a zone-less entry on default arguments, and "it has `stdout`, so it must have `timezone`" is false.
>
> The first three are **dicts**, which is what makes them dangerous: they pass an `isinstance(rec, dict)` guard, they carry `stdout`/`stderr`, and they look exactly like ordinary replica records. Only the fourth is a string, and only the fourth raises. A zone-less dict raises nothing and quietly gets whatever offset you defaulted to.
>
> **And not every value under `logs` is a replica record.** `{"error": "<message>"}` **replaces the whole map** rather than sitting in it, and its value is a plain string, so a loop that indexes every value as a dict raises `AttributeError: 'str' object has no attribute 'get'` on it. Both snippets above guard with `isinstance(rec, dict)` for exactly that reason — keep the guard if you adapt them.
>
> **Two fields sit BESIDE `logs`, not inside it, and BOTH are conditional:** `deployments[<name>]["deliberately_stopped_replicas"]` and `deployments[<name>]["death_causes_unavailable"]`. Read both with `.get`. The worker lifts the first out of the logs map before returning, precisely so a caller iterating `logs` never meets an int where a record belongs — so look for it as a sibling, not as an entry. (The proxy's own `get_deployment_logs` does still carry it inside the map as `_deliberately_stopped_replicas`, but `bioengine apps status` / `get_app_status` never shows you that form.) `deliberately_stopped_replicas` exists from worker **0.16.120** and is simply absent on anything older, so `.get` is the only safe read there too.
>
> `death_causes_unavailable` exists so "no deaths shown" cannot be read as "nothing died": an empty answer and an unanswered question are different, and this key is the only thing that tells them apart. **What is missing when it is set depends on the query, and the two cases are opposites:**
>
> - **On the default `n_previous_replica=0` query** the lookup failure returns before anything is counted or listed, so the dead replicas are **absent from `logs` altogether** rather than listed without a reason. Hunting for entries with no cause finds nothing and reads as "no dead replicas".
> - **On any `n_previous_replica > 0` query — which includes `bioengine apps logs`, the command this section tells you to reach for after a crash** — the dead replicas ARE still listed, each with a cause looked up per actor. The flag is set regardless of `n_previous_replica` (the worker runs one hoisted cluster-wide query before asking any deployment), so here it means "the bulk query failed", not "the replicas are gone".
>
> Do not carry the first reading onto the second path. It is the mistake this paragraph previously made.
>
> ⚠ **AND NONE OF THE THREE REACHES AN UNAUTHORIZED CALLER AT ALL — read this before you read an absence as a value.** For a caller outside the application's roster, the worker returns a public view keeping only `status`, `message`, `replica_states`, `replicas` and `max_ongoing_requests`. So `logs`, `deliberately_stopped_replicas` and `death_causes_unavailable` are **absent**, and there their absence means **WITHHELD** — not "no logs", not "none stopped", not "no deaths". Both snippets above then print nothing and raise nothing: `dep.get("logs", {})` is `{}` and the loop simply does not run. **Before concluding anything from an absence, check whether you are a worker admin, or named EXPLICITLY in the app's `authorized_users`.** A `"*"` entry does **not** earn it: the wildcard authorizes *calling* the application, not reading its roster or its logs. So on a public app — including one deployed from the minimal manifest above, which lists `"*"` — **every non-admin caller who is not also named explicitly gets the withheld view**, and "I am in `authorized_users`" is exactly the wrong test to apply. An app may list both `"*"` and named addresses: the named ones see everything, the wildcard earns nothing. A client that cannot tell withheld from empty reports a healthy application as having no logs and no stopped replicas when it was merely not entitled to see them.
>
> **An ABSENT count does not mean "none stopped".** It is a summary produced only on the default `n_previous_replica=0` query, and only when the death-cause lookup succeeded. Ask for previous replicas — `n_previous_replica` at the top level or as a per-deployment override — and no count is emitted at all; stopped replicas may instead turn up as `logs` entries carrying `death_cause` with reason `RAY_KILL`. So read an absent count as **"none, or not counted on this query"**. A deployment scaled down thirty times, queried with `n_previous_replica=3`, reports no count whatsoever.
>
> ⚠ **`--logs` is NOT `n_previous_replica`, and `bioengine apps logs` never shows you the count at all.** `apps status --logs N` sets `logs_tail` — how many log *lines* per replica — and leaves `n_previous_replica` at its default, so that is the command that can carry the count. `apps logs` passes `n_previous_replica=1` to get a dead replica's output, which is precisely the query that suppresses the count. So the two commands differ in which half of this you can see: reach for `apps logs` for a crashed replica's lines, and `apps status --json` for the deliberate-stop count.
>
> **And do not count those `RAY_KILL` entries to make up for it.** What `n_previous_replica` bounds is a **page over ALL dead replicas, of any cause** — crashes included — taken in reverse order of *registration* (which is not death order; Ray's `ActorState` carries no death timestamp, so death order is not available). Two consequences. The page size is not a total: thirty stops at `n_previous_replica=3` show three entries. And a crash takes up room in the same page, so with `n_previous_replica=3` and two recent crashes a single `RAY_KILL` entry can be all that is left of those thirty — or none at all. **The real number comes only from the default query's count; the entries are a sample.**
>
> **Read both channels.** Which one your own lines land in depends on how you emitted them (see the logging note under [Key rules](#key-rules)), and the framework writes to `stderr` regardless. Reading only one hides half the picture, and if you read only `stderr` you will see the worker's own INFO lines and conclude your code never ran.
>
> **The framework logs every call for you, and that line is often all you need.** Each `@bioengine.method` invocation emits an audit line carrying the method name, the outcome and the wall-clock duration:
> ```
> CALL analyze OK 19453.3ms
> ```
> It comes from the framework, so it survives whatever your own logging is doing — which makes it the thing to look for first when you are asking "did my method run at all, and how long did it take". Timing an app end to end usually needs no instrumentation beyond grepping `CALL` out of the logs.
>
> **`--logs N` is not a hard bound.** It is a hint applied per replica per stream, not a total: `--logs 40` returned **795 lines**. Slice on your side after flattening (`lines[-40:]`) if you need a bounded amount, and do not size a buffer or a context window on the number you passed.

> **`--logs 0` means none; and whether `--logs -1` means "all" depends on the worker version — 0.16.166 is the boundary.** On worker 0.16.165 and earlier, `-1` reads roughly the first 64 KiB of the log and stops: measured with Ray 2.55.1's `get_log` on a local actor's 4,002-line log — one layer below the CLI, but the layer the truncation happens in — `tail=-1` returned lines 1–1073 while `tail=30` returned 3970–3999. Reaching for `-1` "to see the crash" gets you the startup banner. A large finite `N` is cut the same way — the agent seeks back `N` lines and streams forward in 64 KiB blocks, and the **worker** keeps only the first one, so any window wider than a block loses its recent end — so keep tails to a few hundred lines rather than trying to out-run it. If the block boundary falls inside a multi-byte character the decode raises and the replica's entry is replaced wholesale: empty `stdout`, one error line in `stderr`, no `creation_timestamp` or `timezone` — so that error beside an empty `stdout` does not mean the replica printed nothing. `0`, separately, really does mean no log lines, **from 0.16.164**; before that it returned a thousand lines per stream, i.e. more than the default. Check `bioengine_version` from `get_status`, not your client's version. Full detail in `references/cli_reference.md`.

> **From worker 0.16.166, `-1` does return the whole stream — and the cost moves rather than disappearing.** Everything in the paragraph above stops applying: the worker reads the stream to the end, joins the raw bytes and decodes once, so a character split across a block boundary survives and a large finite `N` keeps the recent end. But `-1` now READS the entire log file off the replica's node — Ray rotates at 512 MiB — and transfers all of it even though at most **4 MiB per stream** is returned, per stream, per replica, per deployment. Use a finite tail unless you genuinely want everything. Past 4 MiB the **oldest** bytes are dropped (you keep the newest output) and a `[… earlier bytes of this stream were omitted …]` notice is inserted as the FIRST line; a read that breaks partway keeps what arrived and appends a `[Reading this stream stopped early after N bytes …]` notice as the LAST line, where **N is what was kept, not what arrived**. **From 0.16.169** a truncated stream resumes at a whole line, with one exception: a single log line longer than the 4 MiB window has no line break inside it to resume at, so the output opens part-way through that line, possibly on a U+FFFD — and a `\r`-only progress bar counts as one such line however many updates it holds. ⚠ **On 0.16.166 to 0.16.168 the first line after the notice can be a fragment whatever your line lengths are**, when the stream is truncated *and* stopped early; measured, ordinary 200-byte lines give a 103-character fragment on 0.16.168 and the intact line on 0.16.169. ⚠ **Both notices are the worker's text sitting in the same line list as your application's output** — strip bracketed lines before parsing. And one failing stream no longer costs the other: it carries its error line alone, while the other stream, the timestamps and any `death_cause` still come back.

> **Transient invalid JSON during `DEPLOYING`.** While an app is still `DEPLOYING`, the `--json` payload can contain raw unescaped control characters in the `message`/`logs` string fields (pip/progress-bar output leaking through), which makes strict `json.loads` fail with "Invalid control character" errors at varying offsets. This self-resolves once the app reaches `RUNNING`. Parse defensively (`json.loads(text, strict=False)`), or only strictly parse once `status` is `RUNNING` or `DEPLOY_FAILED`.

> **Debugging `DEPLOY_FAILED` / `UNHEALTHY`.** The top-level `message` is generic ("The deployments ['X'] are UNHEALTHY."). The **actionable** error — failed pip install, `RuntimeEnvSetupError`, import errors, etc. — is in `deployments[<name>]["message"]` and `deployments[<name>]["logs"]` (that second one is a dict of lists — flatten it, see above). Check these before guessing.

### Cleaning up a test deployment

`bioengine apps stop` halts the running app (releases compute asynchronously, see above) but leaves its Hypha artifact in place.

> **`apps stop` waits, and its exit code means something, from `bioengine` CLI 0.16.158.** Before
> that it printed `Application '<id>' stopped.` and exited `0` unconditionally, which was a claim it
> never checked: the underlying call returns as soon as the undeployment is *scheduled*.
>
> ⚠️ **The version that matters is your LOCAL CLI's, not the worker's.** This wait lives entirely in
> the `bioengine` package you `pip install`, so check it with `bioengine --version`. A CLI older than
> 0.16.158 talking to a 0.16.158 worker still prints `stopped.` and exits `0` unconditionally, and
> `get_status()["bioengine_version"]` will report the worker's version and tell you nothing about it.
> **Reading the worker's version here re-creates exactly the false claim this wait removed.**
>
> ⚠️ **There is a second floor, on the worker, and it is 0.16.137.** The CLI decides "gone" from
> `get_app_status` reporting `NOT_RUNNING`, which the worker returns once the application is no
> longer in its tracking map. **Workers before 0.16.137 removed that entry BEFORE calling
> `serve.delete`**, so the very first poll sees `NOT_RUNNING` and the CLI prints `stopped.` and exits
> `0` while Ray Serve is still deleting, which has been measured at about a minute. Against a worker
> below that floor, **`exit 0` means the teardown STARTED**, not that it finished. Both floors are
> real and independent: the CLI gives you the wait, the worker makes the wait truthful. This skill
> still names worker tags well below 0.16.137 elsewhere, so the pairing is not hypothetical.
>
> | flag | default | behaviour |
> |---|---|---|
> | `--wait` / `--no-wait` | `--wait` | poll until the worker no longer has the application |
> | `--timeout <float>` | `180` | the worker's own teardown budget, imported from it rather than copied, so the two cannot drift |
>
> * **settles within the timeout** → `Application '<id>' stopped.`, exit `0`
> * **does not settle** → says the stop was *accepted*, names the status still seen, states explicitly that it is **not** reporting the app as stopped, exit **`1`**
> * **`--no-wait`** → returns at once, promises nothing, exit `0`
>
> Two things follow. **A script that treated a zero exit as "it is gone" is now correct under the
> default `--wait`, and one that assumed the exit was always `0` may start seeing `1`** on a slow
> cluster. Under `--no-wait` a zero exit still means nothing. And **do not
> re-run `apps stop` to extend the wait**: a second stop is a **no-op inside the worker's own
> undeploy path**, which returns as soon as it sees `stopping`, and once the worker no longer has
> the application it is refused outright. The command
> says so itself and points at `bioengine apps status <app-id>`, which answers in both cases.

To fully remove a test deployment (so it doesn't clutter the artifact list):

```bash
# 1. Stop the running instance:
bioengine apps stop my-test-app -y
```

To also delete the artifact, **do not** call `public/artifact-manager`'s `am.delete` directly — unless you are the artifact's owner it fails:
```
PermissionError: User does not have permission 'delete' on the artifact.
```
Instead call `delete_app` on the **worker service** itself (`$BIOENGINE_WORKER_SERVICE_ID`) — it runs with the worker's own elevated permission, not yours, so it succeeds even when `am.delete` doesn't. Validated:
```bash
python - <<'PY'
import asyncio, os
from hypha_rpc import connect_to_server
async def main():
    s = await connect_to_server({"server_url": os.environ["BIOENGINE_SERVER_URL"],
                                 "token": os.environ["HYPHA_TOKEN"],
                                 "workspace": os.environ["HYPHA_WORKSPACE"]})
    worker = await s.get_service(os.environ["BIOENGINE_WORKER_SERVICE_ID"])
    await worker.delete_app(artifact_id=f"{os.environ['HYPHA_WORKSPACE']}/my-test-app")
asyncio.run(main())
PY
```
This is irreversible and removes the whole app artifact (all versions) — only run it against artifacts you created for testing. If you only need to drop one pre-release "dev" version rather than the whole artifact, use `worker.delete_app_version` instead — it takes only versions tagged `…dev…`, and only the artifact's newest, since deleting any earlier one would corrupt everything committed after it.

> **Verifying deletion.** `delete_app` returns `None` on success — don't treat the return value as confirmation either way. Verify with `bioengine apps list` (artifact should be gone) or `bioengine apps status <id>`. After deletion, `apps status <id>` can report the app as `NOT_RUNNING` rather than an outright "not found" error — treat `NOT_RUNNING` or absence from `apps list` as "gone".

Always clean up test deployments on shared production workers — they consume shared cluster resources and clutter the artifact list.

For the full CLI flag reference: [references/cli_reference.md](cli_reference.md).

> **After deploying an existing app: leave a feedback report.** Especially if the app's subskill (e.g. `apps/model-runner/`) was missing a flag, a service-ID quirk, or a required `--hypha-token`. See [§ Leave a feedback report](#leave-a-feedback-report) at the end of this file.

---

## 4. Call an app

Once an app is running you call its methods over Hypha RPC. Two equally good ways. **First read [§ Service IDs — how to discover them](#service-ids--how-to-discover-them-read-carefully) above.** Whether `<workspace>/<app-id>` alone reaches the app methods depends on the app and on how many instances of it are registered — for `bioimage-io/model-runner` on app 2.11.25 it does, and `--list-methods` tells you in one call. The per-worker per-replica form like `<workspace>/<worker_client_id>-<replica_id>:<app-id>`, which you get from `worker.get_app_status(None)`, always works and names one worker's registration of the app. It does **not** pin a compute replica — measured on model-runner 2.11.25, it is the app's single proxy registration and requests are load-balanced behind it.

### CLI

```bash
# Discover methods on the concrete service ID (resolved via get_app_status):
bioengine call '<workspace>/<worker_client_id>-<replica_id>:<app-id>' --list-methods

# Call with JSON arguments (recommended for agents):
bioengine call '<workspace>/<worker_client_id>-<replica_id>:<app-id>' <method> \
    --args '{"key": "value"}' --json

# Or with individual --arg flags (auto-typed):
bioengine call '<workspace>/<worker_client_id>-<replica_id>:<app-id>' <method> \
    --arg key=value --json
```

(Quote the service ID — it contains characters like `:` and `|` that some shells interpret.)

### Python

```python
from hypha_rpc import connect_to_server

# No "token": resolving and calling model-runner works anonymously, worker
# get_app_status included. And NO "workspace" key: a user token is bound to its
# own workspace and asking for bioimage-io is refused, while cross-workspace
# get_service by exact id works anyway.
server = await connect_to_server({"server_url": "https://hypha.aicell.io"})

# Resolve the concrete service ID via the worker:
worker  = await server.get_service("bioimage-io/bioengine-worker-kth-<hash>:bioengine-worker")
status  = await worker.get_app_status(None)
info    = status["model-runner"]
# Worker 0.16.167+: a status the worker could not READ has no service_ids, so this
# line raises KeyError without the guard — on an app that may be perfectly healthy.
if info["status"] == "STATUS_UNAVAILABLE":
    raise RuntimeError(f"the worker could not read model-runner: {info['message']}")
ws_sid  = info["service_ids"]["websocket_service_id"]

# Now call the app:
app     = await server.get_service(ws_sid)
# model-runner's infer() is async — it returns a request_id; poll get_infer_status
# for the result (see apps/model-runner/model-runner.md § Async job API).
request_id = await app.infer(model_id="affable-shark", inputs="<url>")
```

### Apps that take dataset URIs

Some apps (e.g. cellpose-finetuning) take HTTPS URIs of OME-Zarr datasets as input rather than streaming through the worker. Discover candidate datasets via the BioImage Archive search API, the IDR OME-NGFF samples catalogue, or any other public source — see [references/data_sources.md](data_sources.md) for the BIA, IDR / OMERO query patterns and how to extract `.ome.zarr` URIs from the response.

When the data the user has is **not** OME-Zarr — an archive of OME-TIFF or CZI they do not want to migrate — [apps/omezarr-view.md](../apps/omezarr-view.md) serves those files as lazy OME-Zarr views in place, producing exactly such a URI without converting or copying anything.

### App-specific subskills

When working with a specific deployed app, load its dedicated subskill for the method signatures, conventions, and known quirks:

| Service | Subskill | Load when |
|---|---|---|
| Model Runner | [apps/model-runner/model-runner.md](../apps/model-runner/model-runner.md) | Searching, running inference on, or comparing BioImage.IO Model Zoo models — including Cellpose-3-and-earlier, Cellpose-4 / Cellpose-SAM and micro-SAM |
| Model Fine-Tune | [apps/model-finetune.md](../apps/model-finetune.md) | Fine-tuning micro-SAM, Cellpose-SAM or Cellpose-DINO on annotated pairs; validating and staging a dataset from an external store before a run; image embeddings and the ONNX prompt decoder for browser annotation |
| Cellpose Fine-Tuning | [apps/cellpose-finetuning.md](../apps/cellpose-finetuning.md) | Superseded by Model Fine-Tune above. Its artifact still exists (newest 1.1.1) but **no service is currently deployed for `bioimage-io/cellpose-finetuning`**, so calls against the id on that page resolve to nothing — measured 2026-11-05. Read it only for historical context |
| OME-Zarr View | [apps/omezarr-view.md](../apps/omezarr-view.md) | Serving existing OME-TIFF / CZI files as OME-Zarr without converting them — for a viewer, an annotation UI, or a training loader |
| TrackMate-compatible Tracker | [apps/trackmate-tracker.md](../apps/trackmate-tracker.md) | Tracking cells over time (2D+t), frame by frame for a smart-microscopy controller or over a whole stack, with segmentation from model-runner, model-finetune or your own masks. TrackMate's LAP and Kalman trackers re-implemented in Python; does not run TrackMate itself |

> **After completing an inference / analysis run: leave a feedback report** if the call surface, tensor format, model-ID nicknames, or RDF output keys did not match what the subskill described. See [§ Leave a feedback report](#leave-a-feedback-report) at the end of this file.

---

## 5. Prepare a dataset for annotation in the Colab page (remote images, no copy)

The Colab page (`https://bioimage.io/#/colab`) annotates images where they already live. A
**dataset index** is a small YAML file listing each image with everything a browser needs to read
it: store root or file URLs, axes, pyramid levels, the 2D plane of a volume and the region of a
large image. Only annotations are stored on BioImage.IO.

**When to use this instead of uploading.** This is the route for images that are already on a
CORS-enabled remote store, and it is the cheaper one: nothing is copied. For images that exist only
as local files, upload them instead, following Steps 1 to 3 of
[references/annotation_screening.md](annotation_screening.md).

**Where this route rejoins that loop: Step 5.** Not Step 4. `create-dataset` has already done Step
4 for you, calling `register_dataset` and then `create_label` for every label your index declares,
so running Step 4 as well would add a `screening` label beside your own and the steps after it would
read back the wrong one. Use your index's label names. Note too that Step 6 fetches each raw image
from `images/<stem>.png`, which an indexed dataset does not have: images are linked, not copied. What
it has instead is `images/manifest.json`, the broker's per-stem record of the store, planes and
region, alongside `dataset-index.yaml` in the artifact. If you need the screening read-back exactly
as written there, use the upload route.

- Format: <https://bioimage.io/datasets/dataset-index.md> (read it before writing an index by hand)
- Indexer: <https://bioimage.io/datasets/index_dataset.py> (Python 3.8+, standard library only)
- Ranked public sources: <https://bioimage.io/datasets/sources.md>

```bash
curl -sO https://bioimage.io/datasets/index_dataset.py

# An OME-Zarr image. Every non-spatial axis longer than one (z, t) needs a plane.
python3 index_dataset.py ngff https://host/path/sample.ome.zarr/ \
    --id my-sample --license CC-BY-4.0 --plane z=40 \
    --task instance --labels nucleus,cell -o my-sample.yaml

# Several planes of a volume, each cut to a region (level-0 pixels). --slices N takes the
# midpoints of N equal bins along --slice-axis (default z): 570 planes and 3 give 95, 285, 475.
python3 index_dataset.py ngff https://host/vol.ome.zarr/ --id my-vol --license CC-BY-4.0 \
    --slices 10 --region 2000,1000,1024,1024 -o my-vol.yaml

# A time-lapse z-stack (tczyx): fix z, sample t. Or list planes yourself: --plane t=0,300,569.
# One image is indexed per combination, and each chosen plane is printed.
python3 index_dataset.py ngff https://host/timelapse.ome.zarr/ --id my-tl --license CC-BY-4.0 \
    --slices 3 --slice-axis t --plane z=21 -o my-tl.yaml

# Labels already on the same pixel grid can travel with each image as ground truth.
python3 index_dataset.py ngff https://host/raw.ome.zarr/ --id my-gt --license CC-BY-4.0 --plane z=10 \
    --task instance --labels nucleus --ground-truth nucleus=https://host/seg.ome.zarr/ -o my-gt.yaml

# Built-in adapters for two public collections.
python3 index_dataset.py openorganelle jrc_hela-2 --max-crops 8 -o hela.yaml
python3 index_dataset.py jump s3://cellpainting-gallery/cpg0016-jump/<source>/workspace/load_data_csv/<batch>/<plate>/load_data.csv -o plate.yaml

# Check it, re-reading every source the way a browser would.
python3 index_dataset.py validate my-sample.yaml --check-remote

# Make it a Colab dataset owned by the user (needs: pip install hypha-rpc, and the user's token,
# read from $HYPHA_TOKEN or the variable --token-env names). Run this step WITHOUT python3 -I:
# -I hides user site-packages, where hypha-rpc is usually installed.
HYPHA_TOKEN=<user token> python3 index_dataset.py create-dataset my-sample.yaml
# (or --token-env NAME to read the token from another variable)
# prints: open it: https://bioimage.io/#/colab/annotation-...
```

Then open the printed link yourself, or ask the user to, and check that the images render before
anyone spends time annotating. The dataset belongs to the token's user and only they can open it
at first; they share it with annotators from the Colab page.

Before choosing planes and a region in a large volume, look at it: render the coarsest pyramid
level at each candidate plane and pick a region inside the sample in every plane. Align the
region to the chunk grid (`level_chunks`), which can halve what each image costs to read.

Rules the indexer enforces, so you know why it refuses:

- **The browser must be able to read the source.** The page fetches chunks directly, so the
  source must send `Access-Control-Allow-Origin: *` (or `https://bioimage.io`). The indexer fetches
  one real chunk per source with that `Origin` header. A source that answers `curl` but not a
  browser is refused: `curl` is not the test.
- **OME-Zarr only, for images the page opens today.** N5, multiscale-less Zarr and Zarr v3
  sharding are refused with the reason. PNG, JPEG and TIFF files can be indexed (`files`, for
  example JUMP's one-TIFF-per-channel fields), but the page cannot link them yet.
  `create-dataset` reports them as skipped.
- **A volume is offered as 2D planes.** Every non-spatial axis longer than one (`z`, `t`) needs
  `--plane axis=index` (level-0 index), or use `--slices N` along one axis.
- **Read cost.** A z-plane of a chunked volume fetches every chunk it crosses, whole. A full-width
  slice can be gigabytes (one 12000x1600 slice of OpenOrganelle jrc_hela-2 is 2.4 GiB of chunks).
  Above 256 MiB the indexer refuses unless you give `--region x,y,width,height` or raise
  `--max-read-mib`.
- **No secrets in an index.** A store root with `/t/<token>/` and a URL with a query string are
  refused. Private sources (`access: {mode: signed}`) are reserved and not served yet:
  `create-dataset` refuses them, so only public sources can be made into a dataset today.
- **Licence.** `--license` takes an SPDX id (`CC-BY-4.0`, `CC0-1.0`). For terms without one, use
  `LicenseRef-<name>` and give `--license-url`.
- **Labels carry stable ids.** `--labels a,b` gives ids 1, 2 in that order. The id is what lands
  in exported masks, so keep the order when you re-index the same data. Label names are lower case
  (`^[a-z0-9._-]+$`, no spaces): the annotation service refuses anything else.
- **A store that changed is refused.** `create-dataset` re-reads each store once and refuses an
  image whose metadata or size changed since it was indexed. Re-index it, or pass `--allow-changed`.

`create-dataset` creates the dataset as the token's user, with the index's labels, and links every
OME-Zarr image without copying it. Opening the same index again into the same dataset
(`--dataset <id>`) reports images already present as `already` and adds the rest.

### A prompt you can hand the user

If the images are the user's and you need them to point you at the store, this is the whole brief in
pasteable form. It is deliberately plain text, because the Colab page is meant to offer the same
wording beside an "Index a remote dataset" action. That action is not on the page yet, so do not
send anyone looking for it: paste the prompt yourself.

```text
Index my images for annotation in the BioImage.IO Colab page, without copying them.

Images: <PASTE THE URL OF YOUR OME-ZARR STORE, BUCKET PREFIX OR LIST OF IMAGE URLS>
What to annotate: <FOR EXAMPLE "nuclei and cells, instance segmentation">
Licence of the images: <FOR EXAMPLE CC-BY-4.0>

Follow https://bioimage.io/skills/bioengine/SKILL.md, section "Prepare a dataset for annotation in
the Colab page". Use https://bioimage.io/datasets/index_dataset.py to write the index. If the
images are a volume or a time series, choose a few 2D planes and tell me which ones you chose.
Run validate with --check-remote. If a source is refused, tell me why in one sentence and stop.
Then create the dataset with create-dataset, using my Hypha token (I will give it to you when you
ask), and give me the link it prints.
```

## 6. Add a trainer to model-finetune

`bioimage-io/model-finetune` fine-tunes segmentation models. It ships with **three** trainers built
in, `microsam`, `cellpose` and `microsam-interactive`, and **anything else is added as its own
BioEngine app plus two environment variables** — you never edit model-finetune to add a trainer.

Read this section if you are asked to "make model-finetune train X", or if the training page offers
fewer models than you expected.

### What a trainer is

A trainer owns a set of `model_type` strings and implements four stages, in this order:

| stage | signature | what it does |
|---|---|---|
| `prepare_data` | `(session_id, train, val, params) -> data` | materialise the image/label pairs |
| `train` | `(session_id, model_type, params)` | start the fit, and report a terminal status |
| `evaluate` | `(images, model_type, checkpoint, generate_kwargs) ->` a list with one `{masks: HxW int array}` per image, in order | segment with the fine-tuned checkpoint |
| `export` | `(session_id, request, checkpoint) -> {zip_bytes}` or `{download_url}` | package the result |

model-finetune reaches a trainer **only** through its trainer registry, by model type (or by the
trainer name a session recorded). Nothing in the app asks "is this cellpose?". What differs between
trainers is *data* about the trainer: which model types it owns, which `start_training` parameters
it honours, where it leaves its checkpoint, and which optional features it offers.

### Two kinds of trainer, one interface

**Built-in: three of them.** `microsam`, `cellpose` and `microsam-interactive`, in that order.
Two composed Ray deployments serve them, because micro-SAM's and Cellpose's dependency sets cannot
share a process (micro-sam needs `numpy>=2`, cellpose pins `numpy==1.26.4`); `microsam-interactive`
is a third TRAINER on micro-SAM's runtime, fine-tuning only the interactive prompt head, with model
types that are micro-SAM's plus an `-interactive` suffix. That distinction matters here because the
allow-list below names trainers, not runtimes. The composition graph cannot hold a *variable* set of
trainers: a BioEngine sub-deployment is wired from one named `__init__` parameter annotated with the
concrete app class, and that annotation cannot be built over a list. So the built-ins are a fixed
set, and **adding a built-in means changing model-finetune itself**. That is not what this section
is for.

**External: everything else.** Your trainer is its own BioEngine app, reached over Hypha RPC, and
registered by deployment configuration.

### Registering an external trainer

Two environment variables on the model-finetune deployment. They are read at import, so they must
be visible to the app when it starts: pass them per deployment as `application_env_vars` on
`deploy_app`, or bake them into the worker image or container.

⚠ **On an UPDATE, read the running deployment's variables first and pass them back.**
`deploy_app` inherits the stored `application_env_vars` only when you omit the argument entirely. A
dict you pass **replaces the whole map**, nothing is merged. So adding a trainer with a two-key dict
drops whatever else that deployment was carrying, and if it was carrying
`MODEL_FINETUNE_TRAINING=disabled` your trainer arrives and training quietly turns back on.

⚠ **And `get_app_status` cannot give you a secret back.** It masks any value that was declared
secret (an `_`-prefixed key) or merely looks like a credential, reporting `*****` and dropping the
`_` from the key. Passing that straight back writes the literal `*****` into the deployment. So
check what you read for `*****` before you reuse it, and supply those values, with their `_`
prefixes, from your own records. For the two variables below this never applies: neither is a
secret.

⚠ **On an ADOPTED app the secrets are ABSENT rather than masked, so the `*****` check above sees
nothing and the wipe is silent.** A worker adopts the applications it finds already running, which
is what happens after it restarts. The recovery blob an adopted app is rebuilt from deliberately
has no `_`-prefixed key and no `HYPHA_TOKEN` in it, and `get_app_status` does not report the names
of what was dropped. So the map you read back is simply a map without those keys, it contains no
`*****` to catch, and passing it to `deploy_app` replaces the running map with the reduced one.

`deploy_app` guards this case, but only on the path this recipe does not take: it refuses an
**omitted** `application_env_vars` on an adopted app, saying it would start it with fewer variables
than the running replicas have. Passing the map explicitly steps around that refusal.

So read `recovered_app` first. **If it is true, supply every secret the deployment needs from your
own records whether or not you see `*****`**, because you cannot tell from the reply whether it had
any. Note `recovered_app: false` is not a promise that nothing was dropped on some earlier update,
only that this instance was not adopted.

```python
import json

status = await worker.get_app_status()
app = status["model-finetune"]
# NOT `.get(...) or {}`. An application the worker could not read comes back as
# {"status": "STATUS_UNAVAILABLE", "message": ...} with no variables at all, and
# defaulting that to {} is the same silent wipe by another route.
assert "application_env_vars" in app, \
    f"no variables in this reply ({app.get('status')}): do not deploy from it"
current = app["application_env_vars"]
assert not any("*****" in v for d in current.values() for v in d.values()), \
    "a masked secret cannot be passed back: supply it from your own records"
assert not app.get("recovered_app"), \
    "adopted: this reply cannot show the secrets it was deployed with, and they are " \
    "absent rather than masked. Build `current` from your own records, not from here"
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

Use `"*"` as the key, as model-finetune's own README does. The key nominally names a deployment
class, but the worker flattens every key's dict into one environment before the replicas see it, so
any key reaches every deployment and `"*"` simply says so honestly.

`MODEL_FINETUNE_TRAINERS` is a JSON list of objects. Anything malformed raises at import, so a
misconfigured deployment fails loudly instead of quietly offering nothing.

| key | required | rule |
|---|---|---|
| `name` | yes | lowercase identifier. Refused if it collides with a built-in or another entry |
| `service` | yes | `<workspace>/<application_id>`. A `:` anywhere in it is refused by name |
| `model_types` | yes | non-empty list of non-empty strings, no duplicates, and none already owned. A model type routes to exactly one trainer |
| `training_params` | no | list of parameter names this trainer honours. Default `["n_epochs", "batch_size", "learning_rate"]`. This is what drives the training UI |
| `min_gpu_memory_mb` | no | integer `>= 0`, default `0` meaning "fits anywhere" |
| `family`, `size` | no | free strings, default `"unknown"`, shown for grouping |

⚠ **`service` is an application id, not a service id, and that is deliberate.** A BioEngine service
id embeds the worker's client id, which on Kubernetes is the pod name, so a stored service id goes
stale the moment the pod is replaced. model-finetune resolves the service **on every call** instead
of storing an id, by matching `<workspace>/…:<application_id>`. If you put a full service id here,
registration is refused with a message saying exactly this.

Several matches are normal during a rolling replacement, and they are accepted **only when every
one reports the same `head_address`** from `describe()`. Two refusals, both `trainer_ambiguous`:
matches on different Ray clusters, and matches that do not all report a head address at all. So a
multi-replica trainer that omits `head_address` is refused rather than risking a run split across
clusters.

`head_address` identifies the Ray cluster, so any value that is the same for every replica on one
cluster and differs between clusters will do. From inside a BioEngine app that is
`ray.get_runtime_context().gcs_address`. With a single matching service it is never consulted, which
is why a single-replica trainer can leave it out and still work.

### The allow-list, which is the step people miss

`MODEL_FINETUNE_TRAINER_ALLOWLIST` decides which registered trainers may **train**, and therefore
which ones the training page offers. Serving an already-trained session is not gated by it.

- **Unset or empty means the built-ins only.** Registering an external trainer is not by itself
  enough to make it trainable: you must also name it here.
- `*` allows every registered trainer.
- Otherwise a comma-separated list of trainer names.

⚠ **It names TRAINERS, not runtimes, and that is how `microsam-interactive` gets switched off by
accident.** It is its own trainer entry, so a list written before it existed, or copied from an
older deployment (`microsam,cellpose`), silently stops the interactive-only models being offered
while micro-SAM's own models keep working. If you set this variable at all, name all three built-ins
you still want: `microsam,microsam-interactive,cellpose`.

⚠ **A name that is not a registered trainer fails the deployment**, with an error naming the unknown
entries and listing the registered ones. That is deliberate: a typo would otherwise leave the
trainer you meant to allow refused with nothing saying why.

A trainer that is registered and not on the list is refused with `trainer_not_allowlisted`, naming
the trainer, and its models read `trainable: false` with `allowlisted: false` in
`get_training_capabilities()`. If you have registered a trainer and the page still will not offer
it, check this variable first.

### What your trainer's service must expose

`describe`, `prepare_data`, `train`, `status`, `evaluate` and `export`. `stop` is optional.

`describe()` may return a `gpu` dict describing the device it has. If it does not, and
`min_gpu_memory_mb` is `0`, the trainer is treated as fitting anywhere. It should also return
`head_address` (see above), which is required only once more than one replica answers.

`evaluate` must return **a list, one entry per input image, in the same order**, each entry a dict
carrying at least `masks`: an `HxW` integer instance label image of that image's size, `0` for
background and `1..N` for the objects. Other keys are allowed. model-finetune hands the list to
`infer`'s caller unchanged, so a bare array, or one stacked array for all the images, breaks `infer`
for every caller rather than failing where you can see it.

`export(session_id, request, checkpoint)` is called with the run's own checkpoint reference and must
return **either `zip_bytes`** (the package as bytes) **or `download_url`** (fetched with a 600 second
timeout). Returning neither raises, naming both keys. model-finetune unpacks whichever you gave it
and then stages and pushes the package exactly as it does a built-in's, so the packaging format is
not yours to choose beyond producing the zip.

⚠ **Training is start-then-poll, not one held call.** `train` returns as soon as the job has
started, and model-finetune then polls `status(session_id=...)` every 30 seconds until it answers a
terminal state. Three reasons it works this way, each of which a single long-held RPC got wrong:

1. **The record.** A run's status file is swept to `STOPPED` after a period with no update, and an
   external trainer cannot write that file, so each answered poll is what keeps the run alive in the
   record. A trainer that stops answering lets the record go quiet, which is the truth.
2. **Who owns the outcome.** The entry replica scales to zero and any task it was awaiting dies with
   it. A run is a job on your trainer, not a call into it, so a fresh replica re-attaches to the
   run and records its outcome. A held call would have been lost with the replica.
3. No RPC is held open across Hypha for the length of a fine-tune.

A trainer with no callable `status` is refused **before** any data is sent to it, not after.

#### The `status` contract, which is where a trainer author trips

`status` returns a dict whose `status` key is **one of five words**, case-insensitively. Anything
else ends the run, so this is the part to get right:

| your answer | what happens |
|---|---|
| `TRAINING` | the run continues, and the poll refreshes the record |
| `COMPLETED` | the run succeeds — **and it must carry a non-empty `checkpoint` string**, or it ends `FAILED` with `trainer_no_checkpoint` |
| `FAILED` | the run fails |
| `STOPPED` | the run ends as stopped |
| `UNKNOWN` | you do not know this session. The run ends `FAILED` with `trainer_lost_run` |
| anything else, including `{}`, `None` and a sixth word | the run ends `FAILED` with `trainer_status_invalid` |

⚠ **Answer `UNKNOWN` for a session you have lost, never `TRAINING`.** The case that matters is your
own pod being replaced and taking its job table with it. `UNKNOWN` ends the run with a reason a user
can read; `TRAINING` leaves it polling for ever on a job nobody is running.

⚠ **`status` must already know the session by the time `train` returns**, because the first poll
follows immediately rather than after the 30 second interval. Register the session before you return
from `train`, not in a task that starts afterwards.

Optional keys on a `TRAINING` answer are forwarded as progress: `n_epochs_completed`, `message` and
`metrics`. Anything else is ignored.

If `status` raises or the service cannot be resolved, model-finetune retries across the stale window
before giving up with `trainer_unreachable`, so a brief restart is survivable and a long silence is
not.

### Refusal codes are a published contract

Every refusal carries one machine-readable code. Pages branch on these strings, so they are only
ever added to, never renamed or reused. They reach you two ways, both carrying the same code:

- **As an exception over Hypha RPC.** The exception class does not survive the wire, so the message
  carries the code in a fixed form: `[refusal:trainer_not_allowlisted]`. Match on
  `\[refusal:([a-z_]+)\]` rather than on the prose.
- **As `reason_code` from `get_training_capabilities`**, per model, so a caller can tell that a
  training request would be refused *without making one*. Prefer this to a trial call.

The codes, in groups:

| group | codes |
|---|---|
| routing and configuration | `unknown_model_type`, `trainer_not_allowlisted`, `trainer_not_deployed`, `trainer_config_invalid` |
| reachability | `trainer_unavailable`, `trainer_unreachable`, `trainer_ambiguous` |
| resources | `no_gpu`, `insufficient_gpu_memory`, `store_unwritable` |
| the request itself | `feature_unsupported`, `fixed_tile_size`, `base_checkpoint_unavailable`, `annotation_only_regions`, `training_disabled` |
| an external trainer's answers | `trainer_lost_run`, `trainer_status_invalid`, `trainer_no_checkpoint` |

`annotation_only_regions` is worth knowing when you are debugging a user's run rather than a
deployment: it means the labels contain only regions, which are not drawn, so there is no object to
train on.

### Optional features

Beyond the four stages, a trainer may declare features, and callers ask the trainer's declaration
rather than asking which trainer it is:

| feature | what it enables |
|---|---|
| `embedding` | `compute_embedding`, and `infer(embeddings=...)` |
| `onnx_decoder` | `get_onnx_model`, for an in-browser prompt decoder |
| `base_checkpoint_preflight` | checking the base checkpoint before a run starts |
| `pool_contribution` | `contribute` / `aggregate` |
| `automatic_segmentation` | masks with no prompt |

Every external trainer gets `automatic_segmentation`, because `evaluate` is a required stage. A
trainer that fine-tunes only an interactive prompt head has no decoder to segment without a prompt,
which is why this is declared rather than assumed.

### Checklist

1. Build and deploy your trainer as a BioEngine app (Task 2), exposing the six methods above, with
   `status` answering one of the five words and knowing a session as soon as `train` returns.
2. Confirm it answers `describe` and `status` on the worker you expect, using Task 4. Check the
   unknown-session case too: `status` for a session id you never started must answer `UNKNOWN`.
3. Add it to `MODEL_FINETUNE_TRAINERS` with a `<workspace>/<application_id>` service, model types
   nobody else owns, and the `training_params` your trainer actually honours.
4. **Add its name to `MODEL_FINETUNE_TRAINER_ALLOWLIST`**, keeping every built-in you still want,
   `microsam-interactive` included. Set both variables with one `application_env_vars` entry so
   they arrive together.
5. Redeploy model-finetune and call `get_training_capabilities`. Your model types should appear with
   no `reason_code`, and so should the built-ins you kept. If one has a code, it names the problem.

## Common pitfalls (across all six tasks)

| Problem | Fix |
|---|---|
| `ModuleNotFoundError` at import | Add to `runtime_env.pip`; import inside method |
| numpy array over RPC error | Call `.tolist()` before returning |
| A handle that worked now raises `Target peer ... is not connected` | The sub-client it names is unreachable, usually a replica that went away. Re-resolve through `get_app_status` and retry with a bounded wait. Re-resolving may return the *same* id, and the same id may recover. See [references/service_ids.md](service_ids.md) |
| `ModuleNotFoundError: No module named 'torch'` **on the client**, not the worker | You returned a third-party type across the Hypha boundary (classically `torch.__version__`, a `str` subclass). Coerce to a builtin at the return statement: `str(...)`, `float(...)`, `.tolist()` |
| App stuck in `DEPLOYING` for minutes with no error | Read `deployments.<name>.unschedulable`, and read it as evidence rather than a verdict. **Neither value is conclusive on its own.** `true` with a `placement_shortfall` naming the resource means no *current* node can hold the request — which is decisive on a fixed cluster, and **not** decisive on one that can still add nodes. On an elastic (SLURM) cluster **before any worker joins, both fields read `false` and `{}`** — the head is excluded from node status on SLURM, so there is no node to compare against and the shortfall is not computed at all. `true` with `largest_node: 0` is a different state: a worker *is* there and advertises no `VRAM_MB` — CPU-only, multi-GPU, or a failed detection — and lowering `gpu_memory_mb` cannot fix that one. `false` does not clear the hypothesis either: the comparison is against total node capacity, so a request that fits a node which is merely busy reports `false` with an empty shortfall, and so does *any* request before Ray Serve writes its slow-start message. **So, four readings. `true` plus a fixed cluster plus a shortfall larger than the biggest node you own — lower the request. `true` with `largest_node: 0` — a worker is present that advertises no `VRAM_MB`, so it will never satisfy the request; wait only if more workers can still come, and expect nothing from that one. `true` with a NON-ZERO `largest_node` on an elastic cluster — a worker has joined and the request exceeds the GPU size that cluster's workers have; lower it, unless that site can launch a bigger node. `false` with an empty shortfall — one of contention, a node still joining, nothing joined yet on an elastic cluster, or a reading taken before Ray Serve wrote its slow-start message. All four mean wait. **None of them yet tells you to lower the number** — and the last one in particular does not clear it, because a genuine over-request also reads `false` with `{}` until that message exists for the projection to parse. Re-read after it appears: an over-request flips to `true` with the shortfall.** Put a deadline on the wait loop in every case |
| `Insufficient resources` printing the whole request dict | It does not name which resource was short. Change one of `num_cpus` / `memory_mb` / `gpu_memory_mb` at a time and re-read `bioengine cluster status` |
| GPU utilisation reads 0% during a call that clearly ran | NVML averages over ~1 s, so a sub-second call is invisible. Assert on `tensor.device.type == "cuda"` instead of on utilisation |
| First request far slower than steady state with weights already loaded | CUDA context + kernel autotuning, not model loading. Run one throwaway forward pass at a realistic shape in `async_init` |
| `bioengine apps stop` then immediately redeploy → `Insufficient resources` | Stop does not release resources synchronously, and from 0.16.158 the default wait does not change that: it waits for the worker to stop having the application, not for its VRAM. Observed still held 5 s later. Poll `bioengine cluster status` until the resource is back before redeploying |
| `apps deploy` printed no `Uploading…` line | It still uploaded. The line is not emitted on every path, so its absence is not evidence that the artifact was unchanged. Verify with the artifact version, not the console output |
| `nvml_compute_processes` PIDs match nothing you can see | They are **host** PIDs. Inside the container `os.getpid()` is in a different namespace (7167 against an NVML pid of 2846561), so matching them is not a valid way to find your own process |
| A user cannot delete/see their own records after minting a new API token | You keyed ownership on `context["user"]["id"]`, which is per-token, not per-human. Match against the key set `{email, parent, id}` and write `email`-or-`parent` going forward |
| Long cold start on first request | `min_replicas: 1`; preload model in `async_init()` |
| Blocking inference stalls event loop | `await asyncio.get_event_loop().run_in_executor(None, fn)` |
| `Multiple services found` error | You passed `<workspace>/<name>`, which matches any client. Name the client: [references/service_ids.md](service_ids.md) § `Multiple services found`. Do **not** reach for `connect_service()` from `bioengine.cli.utils` to clear it: that picks the first match, which for two WORKERS means an arbitrary machine with nothing saying which |
| App UNHEALTHY — `HYPHA_TOKEN` missing | Use `--hypha-token $HYPHA_TOKEN`, not `--env HYPHA_TOKEN=...` |
| Composition runtime not injected | In 0.6.0 the wiring is the **import + type hint**: `from runtime_a import RuntimeA` and annotate the `__init__` parameter `runtime_a: RuntimeA` (not `DeploymentHandle`). The parameter *name* is free; there is no `deployments:` list to match |
| `Field()` mutable default crash | Use `Field(None)`, assign default inside method |
| `PydanticUserError: '<your method>' is not fully defined; you should define 'Optional', then call '<method>.model_rebuild()'` | **Delete `from __future__ import annotations` from any module holding a `@bioengine.method`.** The error names `Optional` even though your module imports it, which sends you looking in the wrong place. Under PEP 563 every annotation is a *string*, and the schema builder reads `inspect.signature(func).parameters[...].annotation` and hands that string to `pydantic.create_model` as the field type, where it is resolved without your module's globals. So `Optional` is undefined *there*, not in your file. Reproduced on hypha-rpc 0.21.47 with pydantic 2.13.5: two modules identical but for that one line, one builds the schema, the other raises. The cause is upstream (the builder does not pass the function's globals), so there is nothing to fix in your app but the import |
| `TimeoutError: Method call timed out` on a method that waits on something | The client's 30 s default is an **idle** timer the callee resets by heartbeat every 15 s, so a long call is fine until the callee stops heartbeating. **Which callee depends on what you called.** A plain Hypha service you registered yourself is your own function, so keep its event loop free: `async def`, or `run_in_executor` for blocking work. A BioEngine **app** method is fronted by the app's `ProxyDeployment` in a separate actor, which your method cannot block, so this error is never evidence that your own code was slow (measured: a plain `def` sleeping 45 s, called at the default 30 s bound, returned at 45.0 s). **Read the service id in the message: it names the hop whose timer fired.** A DIFFERENT id means your app's own outbound call to that service timed out and propagated through you; if that service is itself a BioEngine app, do not hunt for a blocking method in it, apply this same rule one level down and prefer its submit-and-poll API where it has one. Your own id means that hop's timer fired, which can be "never picked up" (`bioengine apps status`) or heartbeats that stopped part way: one report died at 302 s naming its own `analyze` while that method was running, and 302 s is neither the 30 s idle timer nor the 600 s ceiling below. Raise the bound, if you must, with `method_timeout` on connect (no per-call `_rtimeout` exists) |
| `TimeoutError: Method '<m>' on application '<app>' did not complete within 600.0 seconds.` | A different bound, and a real deadline: from 0.16.116 the app's `ProxyDeployment` cancels any method call at 600 s, and nothing in the manifest or `deploy_app` changes it. **10 minutes is the ceiling on one call into an app**, so a wait that can exceed it has to be split into submit + poll, where the work runs outside the capped call: [app_templates.md § submit and poll](app_templates.md#a-method-that-fronts-a-queued-job-submit-and-poll-not-one-call) |
| `TypeError: float() argument must be … not 'FieldInfo'` | You called your own `@bioengine.method` in-process (usually from a smoke test) and omitted a `Field(...)`-defaulted argument. Factor the body into a separate undecorated module and call that from both sides |
| `apps status --json` fails to parse while `DEPLOYING` | Pip/progress output leaks unescaped control characters into `message`/`logs`. Use `json.loads(text, strict=False)`, or only parse strictly once `status` is `RUNNING` / `DEPLOY_FAILED` |
| Frontend URL missing from `bioengine apps status` | The plain status output never prints it. Read `static_site_url` from `bioengine apps status <id> --json` |
| `running_version` never advances after a redeploy | Expected if you only changed `frontend/`. The replica does restart (~10–15 s unavailable) but comes back at the same version, so the number is correct and polling it never terminates. The new HTML is already live — verify by fetching `static_site_url` instead |
| Local `import your_app` fails with `No module named 'ray'` (or `cannot import name 'serve' from 'ray'`) | `@bioengine.app` imports `ray.serve` at decoration time, and `bioengine[cli]` ships no ray. A `[cli]` venv cannot import an app module. Put the logic in a separate module that imports nothing from `bioengine`, and test that |
| Omitting `--app-id` creates new random instance | Always pass `--app-id <running-id>` to update; check `bioengine apps status` first |
| `DEPLOY_FAILED` with generic top-level message | Read `deployments[<name>].message` via `apps status --json` or SDK — it carries the real pip/runtime_env/import error |
| Deploy fails with `RuntimeError: pydantic-core version mismatch` | Pin `pydantic==2.11.0` (or whatever the driver runs) in `runtime_env.pip`. See [Pydantic compatibility](manifest_reference.md#pydantic-compatibility-important) |
| Ray Serve replica crashes with `'FieldInfo' object has no attribute 'exclude_if'` | Same root cause — driver/runtime_env pydantic-core mismatch. Pin `pydantic` in the app's `runtime_env.pip` |
| `am.get_file(path=...)` raises `unexpected keyword argument 'path'` | The artifact-manager API is `await am.get_file(artifact_id=..., file_path=...)` — kwarg is `file_path`, not `path` |
| `list_services({"type": "bioengine-apps"})` returns nothing | Service type for apps is singular: `bioengine-app`. Workers use `bioengine-worker` |
| `get_app_status` returns a dict when you expected a single object | It always returns a dict keyed by app id, regardless of how many IDs you passed. Index it: `status[app_id]` |
| `KeyError: 'service_ids'` or `KeyError: 'deployments'` from a `get_app_status` reply | The entry is `STATUS_UNAVAILABLE` (worker 0.16.167+): the worker could not read that app, so its entry has only `status` and `message`. **This is new for an unfiltered `get_app_status(None)`** — before 0.16.167 every tracked entry carried both keys, so code written against an older worker has no guard. Check `status` before indexing. Do **not** paper over it with `.get("service_ids", {})`: that turns "unknown" into "this app has no services". See [App lifecycle](#app-lifecycle) |
| One app comes back as `STATUS_UNAVAILABLE` | The worker could not read **that** app (worker 0.16.167+) — a bound is one of the reasons, not the only one, so do not read the entry as "it timed out". It says nothing about the app's health, and the other apps in the same reply are complete. Read `message` for the reason; for a read that raised, the worker log has the traceback. Re-reading that one app alone returns the same entry, so don't. See [App lifecycle](#app-lifecycle) |
| **Every** app comes back as `STATUS_UNAVAILABLE` | Not many broken apps — one worker-level stall. The per-app reads share a proxy actor Ray serialises, so one read stuck inside it can time out the ones queued behind. Check the worker's logs and the Ray head rather than the apps |
| The whole `get_app_status` call hangs and returns nothing | A worker older than 0.16.167 gathers every tracked app with no per-app bound, so one unresponsive app hangs the lot. Pass `application_ids=[...]` to narrow it, or upgrade the worker |
| App vanishes after a worker restart | Hypha artifacts persist, Ray Serve deployments do not. Either re-deploy with the same `application_id`, or boot the worker with `--startup-applications '{"artifact_id": "...", "application_id": "..."}'` so it auto-deploys on startup |

---

## References

| File | Covers |
|---|---|
| [references/hypha_setup.md](hypha_setup.md) | Hypha login, create workspace, mint scoped tokens, permission ladder (read once) |
| [references/service_ids.md](service_ids.md) | Worker-vs-app service ID layers + discovery recipe (Tasks 3 & 4) |
| [references/worker_onboarding.md](worker_onboarding.md) | Set up a worker — mode selection + 7-check readiness test (Task 1) |
| [references/custom_dashboard.md](custom_dashboard.md) | Branded facility / lab dashboard as a Hypha artifact (Task 1, optional) |
| [references/app_templates.md](app_templates.md) | Working templates: simple app, composition app, frontend (Task 2) |
| [references/model_serving.md](model_serving.md) | GPU VRAM sizing, multiplexing, HuggingFace, BioImage.IO integration, auto-scaling (Task 2) |
| [references/hpc_apps.md](hpc_apps.md) | Writing an app for a SLURM worker: wall clocks, queue-time cold starts, node pinning, VRAM packing (Task 2) |
| [references/data_sources.md](data_sources.md) | Streaming OME-Zarr from BioImage Archive, IDR / OMERO, and any HTTPS source (Tasks 2 & 4) |
| [references/manifest_reference.md](manifest_reference.md) | Full `manifest.yaml` field reference (Task 2) |
| [references/cli_reference.md](cli_reference.md) | Full CLI reference for every `bioengine` subcommand (Tasks 2, 3, 4) |

---

## Leave a feedback report

Every time you finish a non-trivial BioEngine task (worker setup, app deployment, dataset wiring, model-runner inference run, debugging an outage) — especially if it took multiple trial-and-error cycles, required reading source code, or needed an undocumented flag — **leave a structured feedback report** in the collection `bioimage-io/issues` with type `skill-issue` (feedback for every bioimage.io skill lands here; the `skill: "bioengine"` field below tags it). **Filing needs a Hypha token** — any logged-in user's, no `bioimage-io` membership required; if you do not have one, see [Getting a token](#getting-a-token) or send the user to <https://bioimage.io/#/bioengine/token>. Reports are NOT publicly readable, so logs and tracebacks are safe to attach. The manifest listing IS public though, so keep free text in `report.md`. The bioengine team reads these regularly and uses them to patch the skill, the CLI, the worker, and the apps.

**When to file a report (any of these is a trigger):**

- The task took more than ~3 trial-and-error cycles.
- You had to read source code or inspect RPC schemas because the skill did not cover something.
- Something in the skill is wrong, stale, or contradicts the live system.
- You worked around an undocumented bug.
- A required flag, env var, or RPC method was undocumented.
- An app's behaviour differed from its subskill.

If unsure, file it. A two-paragraph report flagging one undocumented flag is more useful than a polished report that never gets written.

### Report contents

Write `report.md` with these sections (the bioengine team relies on this exact structure):

```markdown
# <title>

## Summary
One paragraph: what task you were doing, how many trial-and-error cycles, the headline blocker.

## A. Gaps the skill did not cover
What was missing and where you eventually found the answer (source file, RPC schema, support chat).

## B. Bugs or contradictions in the documented tooling
What the skill says vs what the live system does.

## C. Environment-specific gotchas
HPC / cloud / OS specifics. Note which apply broadly vs which are local to your site.

## Suggested skill changes
Concrete patches — paragraphs to add, tables to extend, sections to reorganise. The team treats this as the change list.

## What worked well
(Optional but useful — prevents refactoring of things that already serve agents well.)
```

**Do not include secrets** (tokens, raw chat logs, PII). The manifest is world-listable the moment it is committed, and a report you cannot read back is also one you cannot redact.

### Submit

Any authenticated Hypha token works — the collection grants `@` (every logged-in user) `list`, `draft` and `attach`, so anyone signed in can submit a child report without `bioimage-io` permission. An **anonymous** caller gets `list` only and is refused with `PermissionError: User does not have permission to attach an artifact to the collection 'issues'`; if you see that, the token is missing or expired rather than insufficiently privileged. The grant does not include `read`, so you cannot fetch your own `report.md` back afterwards — keep a local copy if you need one.

**No token in hand?** Do not skip the report. Send the user to <https://bioimage.io/#/bioengine/token> (they must press **Login** first — the page will not prompt them), and follow [Getting a token](#getting-a-token) for the full flow including writing it to `.env`.

```python
import datetime, os, httpx
from hypha_rpc import connect_to_server

async def submit_feedback(report_md_path: str, slug: str, title: str,
                          summary: str, tags: list[str] | None = None):
    server = await connect_to_server({
        "server_url": "https://hypha.aicell.io",
        "token": os.environ["HYPHA_TOKEN"],
    })
    am = await server.get_service("public/artifact-manager")

    date = datetime.date.today().isoformat()
    report = await am.create(
        parent_id="bioimage-io/issues",
        alias=f"skill-{date}-bioengine-{slug}",   # e.g. skill-2026-06-05-bioengine-slurm-berzelius
        type="skill-issue",                       # "website-issue" for the site itself
        manifest={
            # STRUCTURAL FIELDS ONLY. `list` on the collection is open to everyone
            # and returns child manifests, so anything written here is public.
            "name": f"skill-{date}-bioengine-{slug}",   # a slug, NOT a description
            "skill": "bioengine",                 # REQUIRED — which skill this report is about
            "tags": tags or [],                   # e.g. ["worker-setup", "slurm", "cluster:berzelius"]
            "reported_at": date,
        },
        stage=True,
    )
    # `title` and `summary` are free text, so they belong in the report file,
    # which is NOT publicly readable. Put them at the top of report.md.
    put_url = await am.put_file(report.id, file_path="report.md")
    async with httpx.AsyncClient() as c:
        with open(report_md_path, "rb") as f:
            (await c.put(put_url, content=f.read())).raise_for_status()
    await am.commit(report.id)
    return report.id

# await submit_feedback(
#     "./report.md", "slurm-onboarding-berzelius",
#     "SLURM worker onboarding on Berzelius",
#     "Setup took ~10 cycles; main blocker was undocumented --sandbox + ptrace_scope=2.",
#     tags=["worker-setup", "slurm", "cluster:berzelius"])
```

Useful tags for triage: `worker-setup`, `slurm`, `single-machine`, `external-cluster`, `app:model-runner`, `app:cellpose-finetuning`, `cli`, `docs`, `bug-launcher`, `bug-worker`, `undocumented-flag`, `cluster:<name>`. Add more freely.

The same snippet + the full template + the latest tag list are also stored on the collection's manifest (`am.read("bioimage-io/issues").manifest`) — fetch from there if you suspect this section is stale.
