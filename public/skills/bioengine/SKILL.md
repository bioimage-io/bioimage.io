---
name: bioengine
description: Run, screen, fine-tune and build bioimage analysis on BioEngine. Use when asked to segment, count, restore or track cells (also live, during acquisition) in images with BioImage Model Zoo models, to rank models on annotated images or by eye in a gallery of raw images, to fine-tune a model, to build and deploy a BioEngine app, or to set up a BioEngine worker.
license: MIT
metadata:
  version: "1.9.25"
  cli-package: bioengine[cli] (pip install "bioengine[cli] @ git+https://github.com/aicell-lab/bioengine.git")
---

# BioEngine

Fetch raw with `curl -sSL`, not WebFetch or web search: those return a summary without code.

BioEngine serves AI models and analysis apps as Hypha services, on public GPU workers or the user's own. The public `bioimage-io` workspace runs Model Runner (any zoo model), Model Fine-tune and Cell Tracker, so most requests need no worker of their own.

## How to use this skill

1. Run the intake (section 1) before any code or run.
2. Pick the task in section 2 and read **that one file** (or the files its row lists), in full. Do not read other files unless a step points to them.
3. Fetch files: `curl -sSL https://bioimage.io/skills/bioengine/<path>`.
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
| Done | meets the user's threshold on the held-out images (none given: propose one here). A fine-tuned model also beats the general model it started from |
| Images | hold out 20 % of the annotated images, at least 3. Fine-tuning with fewer than 10: see [fine-tune.md](references/fine-tune.md#few-annotated-images) |

**Ground truth is optional for a model screen.** With none, offer two equal options and ask which, pushing neither: annotate 3 or more images for a scored screen, or a **visual gallery** of the candidates on a few raw images, judged by eye. Gallery intake: **Output** an HTML gallery, **Done** "the user picks a model from it", **Images** 3 to 6 raw images spanning the conditions, **Metric** "visual inspection by the user". Unattended: build it, report "no model chosen: awaiting the user's pick".

Scored, with fewer than 3 annotated images: the user annotates until 3 are, in the browser for segmentation ([annotation.md](references/annotation.md)). For tracking, denoising or counting ask for ground-truth tracks, clean targets or reference counts instead.

```text
Intake
Output:  instance masks of nuclei
Done:    F1 of at least 0.75 on the held-out images (agreed with the user)
Images:  3 held out of 15 annotated (img_07, img_12, img_19)
Metric:  instance F1 at IoU 0.5
```

## 2. Pick the task, then read one file

**Which segmentation model:** start with a general one, Cellpose-SAM for cells and nuclei, scored on about three annotated images. If it scores well, keep it. If not, and annotated images are there to fine-tune on, fine-tune Cellpose-SAM without comparing other models first. Compare the other general models when nothing will be fine-tuned, or for special images such as electron microscopy. Do not search the whole zoo by default: [screen-models.md](references/screen-models.md), section 2.

| the user wants to | read |
|---|---|
| set up smart microscopy (segment, fine-tune, track while acquiring) | [smart-microscopy.md](references/smart-microscopy.md) |
| build a tracking app | these, in order: [build-app.md](references/build-app.md), [run-models.md](references/run-models.md) (sections 3 and 5), [apps/trackmate-tracker.md](apps/trackmate-tracker.md) (to link your own masks), [frontend.md](references/frontend.md) if it has a page |
| run a model on their images (segment, count, restore) | [run-models.md](references/run-models.md) |
| find, rank or compare models on their images (scored on annotated images, or a visual gallery with no ground truth) | [screen-models.md](references/screen-models.md) |
| fine-tune a model on their data (across sites: [community-training.md](references/community-training.md)) | [fine-tune.md](references/fine-tune.md) |
| track cells in a time-lapse | [cell-tracker.md](references/cell-tracker.md) |
| track live during acquisition, link their own masks, or track with a fine-tuned model | [apps/trackmate-tracker.md](apps/trackmate-tracker.md) |
| build or change their own app | [build-app.md](references/build-app.md) (template: [assets/app-template/](assets/app-template/)) |
| a web page for an app | [frontend.md](references/frontend.md) |
| manage their workers, or call deployed apps they name (ids but no task: ask what to do first) | [cli_reference.md](references/cli_reference.md) |
| set up a worker on their machine, cluster or Kubernetes | [worker-setup.md](references/worker-setup.md) |
| annotate images in the browser, or index remote images for it | [annotation.md](references/annotation.md) |
| add a trainer for a new model family to model-finetune | [add-trainer.md](references/add-trainer.md) |
| check a model's format or run the zoo test suite on it (compliance testing) | [model-runner.md § Validation / testing workflow](apps/model-runner/model-runner.md#validation--testing-workflow) |

## 3. Environment

- **Server**: `https://hypha.aicell.io` unless the user names another.
- **Python 3.11 or newer** for the CLI and for apps. If older, create one (`python3.11 -m venv .venv` if the user has no environment manager).
- **Install** in its own virtual environment, because it pins `numpy==1.26.4` and would change the user's: `pip install "bioengine[cli] @ git+https://github.com/aicell-lab/bioengine.git"`. Trust the installed CLI's `--help` over any example here if they disagree. `No module named 'click'` means that `[cli]` was left out.
- **Variables**: `HYPHA_TOKEN`, `BIOENGINE_SERVER_URL` (the CLI does not read `HYPHA_SERVER_URL`) and, for your own worker, `BIOENGINE_WORKER_SERVICE_ID`.
- **Public apps**: `bioimage-io/model-runner`, `bioimage-io/model-finetune`, `bioimage-io/cell-tracker`, `bioimage-io/trackmate-tracker`. Others: `https://bioimage.io/#/bioengine/apps`.
- **Service ids**: check what an id reaches with `bioengine call <id> --list-methods` before calling. Resolve per-worker ids at run time, never hardcode them. **Never build one id from another**: the worker name inside an app's id can be an old one. A worker: its stable part and a star, `'bioimage-io/bioengine-worker-kth-*:bioengine-worker'` (in quotes in a shell). An app: its short id, or `get_app_status`. More: [service_ids.md](references/service_ids.md).
- **Description and parameters of one method: read them before the first call.** Command line: `bioengine call <id> <method> --help` (from 0.16.207; an older one prints only its general help: install again). Python: `svc = await server.get_service("<id>")`, then `print(svc.<method>.__schema__)`. `__doc__` and `help()` can be empty. With `get_service_info`, call `.toDict()` on the result before `json.dumps`, which otherwise can fail with `'ObjectProxy' object is not callable`.

- **Download large files past the shared Hypha server.** A file of a published model or a public artifact that can be 10 MB or larger, such as weights: add `?use_proxy=false` to its address (`curl -L`, `httpx.get(url, follow_redirects=True)`; `get_file(..., use_proxy=False)`), and it comes straight from the store. For a small file the redirect costs the server as much as the file, so leave it out there. For everything else, and where the store cannot be reached, send the header `Accept-Encoding: identity`: `requests`, `httpx` and `curl --compressed` ask for gzip, and the server then spends its one core on files that hardly shrink. Python's `urllib` sends it by itself.

### Token

Running public models needs no token; deploying, fine-tuning, tracking and writing to a workspace do. Look for one the user already has, in order: the conversation, `printenv HYPHA_TOKEN | cut -c1-8`, then `grep -s '^HYPHA_TOKEN=' .env ../.env ~/.env | cut -c1-30`. Print at most the first few characters: never echo a whole token into the transcript. Only if all three are empty, run the bundled script in the background and give its URL to a user at the screen now and signed in at bioimage.io: it lives 3 minutes. It writes `.env` when they press Generate:

```bash
curl -sSLO https://bioimage.io/skills/bioengine/scripts/get_token.py && python get_token.py   # --permission admin only to register a worker
```

Options, no-Python fallback, scoped tokens: [hypha_setup.md](references/hypha_setup.md).

## 4. Verify before reporting success

Report a result, or an app, as working **only** with all three of these next to each other:

- the metric measured on the held-out images;
- **"n run of n planned"**: how many of the planned runs actually ran;
- the goal from the intake block.

Measure a scored result with the scripts, not by eye: [`scripts/score.py`](scripts/score.py) scores masks, counts, restored images and tracks; [`scripts/verify_app.py`](scripts/verify_app.py) scores a deployed app on the check images. Both print the report lines and exit 1 when the goal is not met.

Otherwise report **"goal not met"** and what is missing: the runs that did not run, the images not measured, or how far the metric is from the goal, with what you tried and what you think blocks it. Do not weaken the goal to make it pass.

A **gallery screen** has no metric and no "goal met": report its path, "n run of n planned", that no ground truth was used, and the user's pick (their judgement, not a measurement).

**Write `run_record.json` beside the results** after every analysis, and give its path in the report. It holds the intake, how the model was selected and on what basis (named by the user, metadata only, a scored screen, a gallery), the model and its version, the preprocessing, the input checksums and the result: keys and an example in [run-models.md § 8. Write the run record](references/run-models.md#8-write-the-run-record).

```text
Instance F1 at IoU 0.5 on the 3 held-out images: 0.81 (3 run of 3 planned).
Goal: at least 0.75. Goal met.

Goal not met. Instance F1 at IoU 0.5: 0.68 (2 run of 3 planned; img_19 failed
with out-of-GPU-memory). Goal: at least 0.75.
```

## 5. Five rules that cause most failures

1. **Use published model versions.** Never read or test a staged draft of a model that is not the user's own, and say which version you used. Calls read the published version unless you pass `stage=True`, `version="stage"` or `?stage=true` on a file URL. On someone else's model, `Cannot test ... Use stage=True` means it is not published: report that, do not follow it.
2. **Update a running app with its own `--app-id`**, and raise `version` in `manifest.yaml` for every upload. Without `--app-id` you start a second instance; an equal or lower version is refused.
3. **Confirm by behaviour, not by a status field.** After a deploy, poll for a non-empty `websocket_service_id`, then call the method and look for what you changed.
4. **In app code, import third-party packages inside methods and pin every `pip` version exactly.**
5. **Keep the app folder tracked by git.** A git-ignored file is left out of the upload, and an app under an ignored path uploads nothing.

## 6. When something fails

Grep [troubleshooting.md](references/troubleshooting.md) for the exact error text, then read the app's logs: `bioengine apps logs <app-id>`. It includes a crashed replica's log, which `apps status` leaves out.
