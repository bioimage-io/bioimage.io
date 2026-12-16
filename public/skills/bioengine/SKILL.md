---
name: bioengine
description: Run, screen, fine-tune and build bioimage analysis on BioEngine. Use when asked to segment, count, restore or track cells in images with BioImage Model Zoo models, to rank models on annotated images or by eye in a gallery of raw images, to fine-tune a model, to build and deploy a BioEngine app, or to set up a BioEngine worker. Every analysis starts with a short intake (output, done, images, metric) and ends with a measured check on held-out images (a gallery screen ends with the user's choice).
license: MIT
metadata:
  version: "1.4"
  cli-package: bioengine[cli] (pip install "bioengine[cli] @ git+https://github.com/aicell-lab/bioengine.git")
---

# BioEngine

BioEngine serves AI models and analysis apps as Hypha services, on public GPU workers or the user's own. The public `bioimage-io` workspace runs Model Runner (any zoo model), Model Fine-tune and Cell Tracker, so most requests need no worker of their own.

## How to use this skill

1. Run the intake (section 1) before any code or run.
2. Pick the task in section 2 and read **that one file** (or the files its row lists), in full. Do not read other files unless a step points to them.
3. Fetch files raw: `curl -sSL https://bioimage.io/skills/bioengine/<path>`. Do not use WebFetch or a web search: they return a summary and drop the code and commands.
   A link written as `file.md § Heading` points into a long file: fetch **only that section**, never the whole file. Put the text after `§` in `h`, without backticks; it matches the start of the heading:
   ```bash
   curl -sSL https://bioimage.io/skills/bioengine/<path> | awk -v h='<Heading>' '/^```/{f=!f} !f && /^#+ /{n=index($0," ")-1; t=substr($0,n+2); gsub(/`/,"",t); if(p && n<=L) exit; if(!p && index(t,h)==1){p=1; L=n}} p'
   ```
4. When something fails, see section 6 instead of reading ahead.

## 1. Intake: every analysis request

This applies to every analysis request: running a model, screening models, fine-tuning, tracking, and building an app (adding a trainer counts as building an app). Setting up a worker, deploying an app unchanged, testing a model for the zoo and preparing a dataset for annotation skip it.

Before you write any code or start any run, settle four things with the user and write them down in one short block:

1. **Output**: what the analysis produces (masks, counts, tracks, restored images).
2. **Done**: what result means the task is finished.
3. **Images**: which images it is checked on.
4. **Metric**: how the result is measured on those images.

If the request already states them, copy them into the block: it is still required. If the user does not say, **ask once**, covering all four in one question. Then propose defaults for whatever is still open and state them in the block. If nobody can answer (an unattended run), write the block with the defaults and continue.

| What | Default |
|---|---|
| Metric, segmentation | instance F1 at IoU 0.5 |
| Metric, tracking | TRA |
| Metric, denoising | PSNR or SSIM |
| Metric, counting | count within 10 % of a reference |
| Done | beats the default or zero-shot model on the held-out images, or meets the user's threshold |
| Images | hold out 20 % of the annotated images, at least 3 |

**Ground truth is optional for a model screen.** With none, offer two equal options and ask which, pushing neither: annotate 3 or more images for a scored screen, or a **visual gallery** of every candidate on a few raw images, judged by eye. Gallery intake: **Output** an HTML gallery, **Done** "the user picks a model from it", **Images** 3 to 6 raw images spanning the conditions, **Metric** "visual inspection by the user". Unattended: build it, report "no model chosen: awaiting the user's pick".

Scored, with fewer than 3 annotated images: the user annotates until 3 are, in the browser for segmentation ([references/annotation.md](references/annotation.md)). For tracking, denoising or counting ask for ground-truth tracks, clean targets or reference counts instead.

```text
Intake
Output:  instance masks of nuclei
Done:    beats the zero-shot cyto3 model on the held-out images
Images:  3 held out of 15 annotated (img_07, img_12, img_19)
Metric:  instance F1 at IoU 0.5
```

## 2. Pick the task, then read one file

| the user wants to | read |
|---|---|
| build a tracking app | these, in order: [build-app.md](references/build-app.md), [run-models.md](references/run-models.md) (sections 3 and 5), [cell-tracker.md § Live acquisition](references/cell-tracker.md#live-acquisition-or-masks-you-already-have) (to link your own masks), [frontend.md](references/frontend.md) if it has a page |
| run a model on their images (segment, count, restore) | [references/run-models.md](references/run-models.md) |
| find or rank the best model on their images (scored on annotated images, or a visual gallery with no ground truth) | [references/screen-models.md](references/screen-models.md) |
| fine-tune a model on their data (across sites: [community-training.md](references/community-training.md)) | [references/fine-tune.md](references/fine-tune.md) |
| track cells in a time-lapse | [references/cell-tracker.md](references/cell-tracker.md) |
| build or change their own app | [references/build-app.md](references/build-app.md) (template: [assets/app-template/](assets/app-template/)) |
| a web page for an app | [references/frontend.md](references/frontend.md) |
| set up a worker on their machine, cluster or Kubernetes | [references/worker-setup.md](references/worker-setup.md) |
| annotate images in the browser, or index remote images for it | [references/annotation.md](references/annotation.md) |
| add a trainer for a new model family to model-finetune | [references/add-trainer.md](references/add-trainer.md) |
| check a model's format or run the zoo test suite on it (compliance testing) | [model-runner.md § Validation / testing workflow](apps/model-runner/model-runner.md#validation--testing-workflow) |

## 3. Environment

- **Server**: `https://hypha.aicell.io` unless the user names another.
- **Python 3.11 or newer** for the CLI and for apps. If the active environment is older, create a new one with the user's environment manager (or `python3.11 -m venv .venv` if they have none).
- **Install**: `pip install "bioengine[cli] @ git+https://github.com/aicell-lab/bioengine.git"`. Trust the installed CLI's `--help` over any example here if they disagree.
- **Variables**: `HYPHA_TOKEN`, `BIOENGINE_SERVER_URL` (the CLI does not read `HYPHA_SERVER_URL`) and, for your own worker, `BIOENGINE_WORKER_SERVICE_ID`.
- **Public apps** (no worker of the user's own): `bioimage-io/model-runner`, `bioimage-io/model-finetune`, `bioimage-io/cell-tracker`. Browse others at `https://bioimage.io/#/bioengine/apps`.
- **Service ids**: check what an id reaches with `bioengine call <id> --list-methods` before calling. Resolve per-worker ids at run time, never hardcode them: [references/service_ids.md](references/service_ids.md).

### Token

Running public models through Model Runner works without a token. Deploying, fine-tuning, tracking and writing to a workspace need one. Look for one the user already has, in this order: the conversation, `printenv HYPHA_TOKEN | cut -c1-8`, then `grep -s '^HYPHA_TOKEN=' .env ../.env ~/.env | cut -c1-30`. Print at most the first few characters: never echo a whole token into the transcript. Only if all three are empty, send the user this link (they must be logged in at bioimage.io first) and ask for the line it gives them:

```text
https://bioimage.io/#/bioengine/token?permission=read_write&expires-in=3600
```

Write the token they paste to `.env` and add `.env` to `.gitignore`. Workspaces, scoped tokens and the permission ladder: [references/hypha_setup.md](references/hypha_setup.md).

## 4. Verify before reporting success

Report a result, or an app, as working **only** with all three of these next to each other:

- the metric measured on the held-out images;
- **"n run of n planned"**: how many of the planned runs actually ran;
- the goal from the intake block.

Measure a scored result with the scripts, not by eye: [`scripts/score.py`](scripts/score.py) scores masks, counts, restored images and tracks; [`scripts/verify_app.py`](scripts/verify_app.py) calls a deployed app on the check images and scores the results. Both print the report lines and exit 1 when the goal is not met.

Otherwise report **"goal not met"** and what is missing: the runs that did not run, the images not measured, or how far the metric is from the goal, with what you tried and what you think blocks it. Do not weaken the goal to make it pass.

A **gallery screen** has no metric and no "goal met": report its path, "n run of n planned", that no ground truth was used, and the user's pick (their judgement, not a measurement).

**Write `run_record.json` beside the results** after every analysis, and give its path in the report. It holds the intake, how the model was selected and on what basis (named by the user, metadata only, a scored screen, a gallery), the model and its version, the preprocessing, the input checksums and the result: keys and an example in [run-models.md § 8. Write the run record](references/run-models.md#8-write-the-run-record).

```text
Instance F1 at IoU 0.5 on the 3 held-out images: 0.81 (3 run of 3 planned).
Goal: beat zero-shot cyto3 (0.72). Goal met.

Goal not met. Instance F1 at IoU 0.5: 0.68 (2 run of 3 planned; img_19 failed
with out-of-GPU-memory). Goal: beat zero-shot cyto3 (0.72).
```

## 5. Five rules that cause most failures

1. **Use published model versions.** Never read or test a staged draft of a model that is not the user's own, and say which version you used. Calls read the published version unless you pass `stage=True`, `version="stage"` or `?stage=true` on a file URL. On someone else's model, `Cannot test ... Use stage=True` means it is not published: report that, do not follow it.
2. **Update a running app with its own `--app-id`**, and raise `version` in `manifest.yaml` for every upload. Without `--app-id` you start a second instance; an equal or lower version is refused.
3. **Confirm by behaviour, not by a status field.** After a deploy, poll for a non-empty `websocket_service_id`, then call the method and look for what you changed.
4. **In app code, import third-party packages inside methods and pin every `pip` version exactly.** The replica runs Python 3.11.
5. **Keep the app folder tracked by git.** A git-ignored file is left out of the upload, and an app under an ignored path uploads nothing.

## 6. When something fails

Grep [references/troubleshooting.md](references/troubleshooting.md) for the exact error text, then read the app's logs: `bioengine apps status <app-id> --logs 100`.
