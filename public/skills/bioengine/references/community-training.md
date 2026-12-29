# Community training: several sites train one model without sharing images

What this covers: training one Cellpose-SAM model across several sites (laboratories) that each keep their images. Every round, each site fine-tunes the same starting weights through the Model Fine-tune app on its own data; a coordinator averages the returned weights, scores the average on a held-out set, and hands it out as the next round's start. This is federated averaging (FedAvg).
Read this when: the user wants a model trained on data from several sites, or asks for federated, community or collaborative training. One site fine-tuning on its own data is [fine-tune.md](fine-tune.md); read its sections 2 and 3 for the training calls this recipe repeats.

## What the app does, and what you add

- **The app trains, stores and checks each site's contribution.** `start_training(..., init_checkpoint=<URL>)` fine-tunes from the round's starting weights; `contribute(session_id, pool_artifact_id, pool_token)` writes the trained weights into a pool artifact you own and records which checkpoint the session started from.
- **The app does not average a round.** Its `aggregate()` grows a gated "community soup": an equal-weight mean that admits candidates one at a time if they do not lower F1 on a validation split, keeps every earlier member (so round 2 would be averaged together with round 1), and runs only for a coordinator the operator has allow-listed. That is not FedAvg. Per-round averaging is not in the app yet.
- **So the coordinator averages, with [`scripts/fedavg.py`](../scripts/fedavg.py).** Its merge rule: each site weighted by its number of training images; every floating-point tensor averaged; the non-learned `diam_labels` and `diam_mean` and every integer tensor copied from the round's starting checkpoint; a site whose keys differ is refused. `python scripts/fedavg.py --self-test` checks it, including the identity control: N copies of one checkpoint average to that checkpoint.

## 1. Intake and set-up

Write the [intake](../SKILL.md#1-intake-every-analysis-request) first. Defaults for community training:

- **Output:** one Cellpose-SAM checkpoint trained on every site's data.
- **Images:** a held-out test set from every site, never trained on, scored centrally by the coordinator. Each site that cannot share its test images scores them itself and reports only the numbers.
- **Metric:** instance F1 at IoU 0.5, per site and pooled.
- **Done:** the averaged model beats the zero-shot base (`cpsam`) on the pooled held-out set, and each site's held-out F1 is no worse than zero-shot. Fix the number of rounds in advance (for example 5), and leave the length of a round to the app.

Settle with the sites:

- where each site trains: its own BioEngine worker running Model Fine-tune, so its images stay on its machines, or the public app if its images may leave the site;
- each site's number of training images (the averaging weight) and its train and validation image URLs, which its own worker can read;
- one token per site with write access to that round's pool artifact (`contribute`'s `pool_token`).

## 2. One round

The coordinator holds the round's starting checkpoint `init.pt`. Round 1 starts from stock Cellpose-SAM; download its weights once, record their sha256 and keep the file.

1. **Publish the starting weights.** Upload `init.pt` into a private artifact in your workspace with the artifact manager (`create(..., type="generic", stage=True)`, `put_file`, or the multipart calls for a file over a few hundred MB, then `commit`). Get a download URL that outlives the training: `get_file(artifact_id, file_path="init.pt", expires_in=3 * 3600)`.
2. **Create the round's pool**, a private generic artifact, for example `<workspace>/community-pool-r<k>`. A fresh pool per round keeps the rounds apart.
3. **Each site trains and contributes**, through its own Model Fine-tune:
   ```python
   run = await ft.start_training(train_images=train_urls, train_labels=train_label_urls,
                                 val_images=val_urls, val_labels=val_label_urls,
                                 model_type="cpsam", init_checkpoint=init_url,
                                 label=f"community-r{k}-{site}")   # no n_epochs: at least 500 steps
   # poll get_training_status(session_id=...) every 30 to 60 s until COMPLETED (fine-tune.md section 3)
   c = await ft.contribute(run["session_id"], pool_id, pool_token, dataset_fingerprint=f"community-r{k}-{site}")
   ```
   A site that stops at FAILED or STOPPED has no contribution this round. Record it; do not average without it unless the intake allowed that.
4. **Check that every site trained from this round's weights.** Read the pool's `pool_index.json`, find each site's entry by `contribution_id`, and read its metadata file (`metadata_path`). Its `base_checkpoint_sha256` must equal the sha256 of `init.pt`, and its `l2_from_base_basis` must be `"session_init_checkpoint"`. Anything else means the site trained from another checkpoint, for example the stock model when the URL could not be read: stop the round and rerun that site.
5. **Download each contribution** from the pool (`weights_path` in `pool_index.json`) and compare its sha256 and size with `weights_sha256` and `n_bytes`. A checkpoint is about 1.2 GB; resume a cut download rather than restarting it.
6. **Average:**
   ```bash
   python scripts/fedavg.py average --base init.pt --out round<k>.pt \
       --member site-a=site-a.pt=52 --member site-b=site-b.pt=40 --member site-c=site-c.pt=61 \
       --fill diam_labels=30 --fill diam_mean=30 --record round<k>_average.json
   ```
   `N_TRAIN` after the second `=` is the site's number of training images: take it from the contribution's `n_train_images` in `pool_index.json`, and stop if it differs from what the site declared. `--fill` is needed when the starting checkpoint lacks the non-learned keys the trained checkpoints carry, as the stock Cellpose-SAM file does; 30 is stock Cellpose-SAM's value. The record holds every sha256 and the largest change from the base and from each site. A 0 against the base means nothing was learned; a 0 against one site means only that site's weights arrived.
7. **Score centrally** (section 3).
8. **Delete round k's pool artifact and round k's starting-weights artifact** (the ones made in steps 1 and 2 of this round). They hold every site's weights. Keep `round<k>.pt` locally.
9. **Next round or stop.** If rounds remain, `round<k>.pt` is the next round's `init.pt`: go to step 1 with k + 1. After the last planned round, give the sites the final checkpoint (a download URL from a new private artifact, as in step 1, or the file itself), report (section 4), and leave no pool or starting-weights artifact behind.

## 3. Score the average

The app serves a model only from a training session, so score the averaged checkpoint where it is, with `pip install cellpose==4.2.1.1`, the version Model Fine-tune trains with. A GPU makes it minutes instead of hours:

```python
from cellpose import models
import numpy as np, tifffile
m = models.CellposeModel(gpu=True, pretrained_model="round3.pt")
for name, path in held_out.items():   # every site's held-out images; name = the stem of its truth mask
    np.save(f"pred/round3/{name}.npy", m.eval(tifffile.imread(path), normalize=True)[0].astype(np.int32))
```

Predict the zero-shot base the same way, with round 1's `init.pt`, or with `pretrained_model="cpsam_v2"` if round 1 started from the stock model. Model Fine-tune calls these weights `cpsam`, but in the Cellpose package `cpsam` is an older set. Then score both with the shipped script against the held-out masks:

```bash
python scripts/score.py masks --pred pred/base   --truth truth --iou 0.5
python scripts/score.py masks --pred pred/round3 --truth truth --iou 0.5 --goal <base F1> --beat --planned <n held out>
```

Score each site's held-out images separately as well (one `--pred`/`--truth` pair per site): a pooled gain can hide a site that got worse. Take `<base F1>` from the JSON line score.py prints.

## 4. Report

Per round, side by side: the pooled and per-site F1 of the average and of zero-shot, "n run of n planned" for the sites that contributed and for the held-out images, and the goal. Then "goal met" or "goal not met" with what is missing.

```text
Round 3 of 5. Sites contributing: 4 of 4. Held-out images scored: 120 of 120.
Instance F1 at IoU 0.5, pooled: 0.81 (zero-shot cpsam 0.74).
Per site: A 0.84 (0.80), B 0.79 (0.71), C 0.77 (0.78), D 0.83 (0.70).
Goal: beat zero-shot pooled, and no site below its zero-shot score.
Goal not met. Missing: site C is below zero-shot (0.77 vs 0.78).
```

Write `run_record.json` beside the results ([run-models.md § 8. Write the run record](run-models.md#8-write-the-run-record)), with `basis` "named by user" for the starting model, and per round the `fedavg.py` record, the sites that contributed with their training-set sizes, and the scores.

---
Read next only if: a site's training fails ([troubleshooting.md](troubleshooting.md)); you need the training options in detail ([fine-tune.md](fine-tune.md), [apps/model-finetune.md](../apps/model-finetune.md)); a site deploys its own Model Fine-tune ([fine-tune.md § Deploying your own instance](fine-tune.md#deploying-your-own-instance)).
