# Screen and rank zoo models on the user's annotated images

Covers comparing several BioImage Model Zoo models on the user's own images with ground truth, scoring them with `scripts/score.py`, and reporting the ranking.
Read this when the user asks which model works best on their data. To run one known model, read [run-models.md](run-models.md). It also holds the connection, input-shaping and submit/poll code this file reuses.

## 0. Intake first

Write the intake block from [SKILL.md](../SKILL.md) before any run. For a screen the defaults are:

- **Output:** instance masks (or restored images, for denoising).
- **Metric:** instance F1 at IoU 0.5 for segmentation, PSNR or SSIM for denoising.
- **Done:** the best model beats the default or zero-shot model on the held-out images, or meets the user's threshold. Name that baseline in the block, for example the generalist Cellpose model `famous-fish` or the model the user uses today.
- **Images:** the held-out annotated images (20 %, at least 3).

"n planned" is counted per model: the held-out images that model should run on. A model with a missing run has not met the goal, whatever its mean, because its score covers fewer images than the others. Report each model's "n run of n planned", and the whole screen's (model, image) runs as a total.

## 1. Ground truth

Scoring needs one instance-label array per held-out image: `0` is background and `1..N` are objects.

- **The user has masks:** use them, one file per image with the same stem as the image.
- **None annotated, or fewer than 3:** for segmentation, the user annotates in the browser. Prepare the dataset with [annotation.md](annotation.md) (images already on a remote store) or [annotation_screening.md](annotation_screening.md) (local files: upload, annotate, read back). The browser tool gives instance masks only. For denoising, ask for clean target images instead.
- **Masks read back from the annotation tool are RGB PNGs with the label packed as `(R << 8) | G`.** Converting them to grayscale silently corrupts the labels. Decode them as in [annotation_screening.md § Step 6](annotation_screening.md#step-6--read-the-ground-truth-pairs-back).
- **No ground truth at all, and the user cannot provide any:** the unsupervised ranking in [model-runner.md § Unsupervised screening workflow (no ground truth)](../apps/model-runner/model-runner.md#unsupervised-screening-workflow-no-ground-truth) is the fallback (fetch that section only; it is about 10k tokens, the one long section this skill routes to, and only on this branch). It is unreliable on a single image and needs many images, so say in the report that no ground truth was used.

## 2. Build the candidate list

1. **Search.** `await mr.search_models(keywords=[...], limit=50)` returns models that pass the inference check. Use synonyms and the presets in [search_keywords.yaml](../apps/model-runner/assets/search_keywords.yaml). Keep only models whose task matches the intake output: segmentation models for masks, restoration models for denoising.
2. **Read each RDF and bucket by what it accepts.** Use `get_model_rdf(model_id=...)` to get the axes, the channel count, a `min`/`step` grid or a fixed size, and the output key. A fixed-size model needs client-side tiling, **except Cellpose models (Cellpose-SAM included): send them the whole image**, the runner tiles it. Tiling them yourself multiplies the requests on the shared runner. A 3-channel model needs a channel decision for grayscale images. Decide per bucket how you will feed it before spending queue time (shaping rules: [run-models.md § 3](run-models.md#3-shape-the-input-to-what-the-model-declares)).
3. **Read the documentation and drop domain mismatches.** Call `get_model_documentation(model_id=...)` for each candidate. Drop brightfield or H&E models for fluorescence and the reverse, models that need channels the user does not have, and models trained at a very different magnification. If the documentation is `None` or the generic spec readme, decide from the RDF `tags` and `description`. Record why each model was dropped.
4. **Screen one member of each duplicate pair.** These pairs are one set of weights packaged for 3-channel and for 1-channel input. Screen the member that matches the image's channel count, not both:

   | 3-channel | 1-channel | weights |
   |---|---|---|
   | `playful-scorpion` | `passionate-rhino` | Cellpose-SAM |
   | `powerful-sloth` | `nice-flamingo` | Cellpose-DINO ViT-B |
   | `forceful-squid` | `upbeat-angelfish` | Cellpose-DINO ViT-L |

   Pair models by the weights named in the description and by `input_shape`, never by file hashes. Details: [model-runner.md § Three model pairs that are one model packaged twice](../apps/model-runner/model-runner.md#three-model-pairs-that-are-one-model-packaged-twice).
5. **Smoke-call every candidate on one image** and drop the ones that fail. Passing the inference check does not mean a model runs on the live runner. Record each failure and its last error line.

## 3. Run every candidate on every held-out image

Loop **models outside, images inside**. The runner keeps one model warm and evicts it when the model changes, so alternating models pays a reload on every call. Pass `cache="reuse"` after a model's first successful run.

```python
import os, numpy as np
os.makedirs("screen/pred", exist_ok=True)           # np.save does not create directories
planned = len(models) * len(images)
done, skipped = 0, {}
for model_id in models:                             # models OUTSIDE
    rdf = await mr.get_model_rdf(model_id=model_id)
    in_key  = rdf["inputs"][0].get("id")  or rdf["inputs"][0].get("name")
    out_key = rdf["outputs"][0].get("id") or rdf["outputs"][0].get("name")
    os.makedirs(f"screen/pred/{model_id}", exist_ok=True)
    for stem, inputs in images.items():             # images INSIDE
        try:
            res = await run_infer(mr, model_id, {in_key: inputs}, cache="reuse")
        except Exception as e:                      # an incompatible model is normal
            skipped[(model_id, stem)] = str(e).strip().splitlines()[-1]
            continue
        labels = to_instance_labels(model_id, res[out_key])   # see below
        np.save(f"screen/pred/{model_id}/{stem}.npy", labels)
        done += 1
print(f"{done} run of {planned} planned"); print(skipped)
```

`run_infer` is the submit-and-poll helper from [run-models.md § 5](run-models.md#5-submit-and-poll). It retries nothing. On an out-of-memory error, retry that call after 15, 30 and 45 s before you record it as skipped.

**`to_instance_labels` is model-specific, and it is where screens go wrong.** Outputs are raw tensors:

- foreground and boundary probabilities (UNet nucleus models): threshold `foreground - boundary`, then label or watershed;
- StarDist distances and probabilities: need StarDist's own postprocessing;
- softmax classes (HPA models): pick the nucleus channel by the documented order, not by its mean;
- Cellpose models (`famous-fish`, `idealistic-eagle`): return instance labels directly.

Check each model's output in [model-runner.md § Output interpretation guide](../apps/model-runner/model-runner.md#output-interpretation-guide) before scoring it, and check that every prediction has the input's spatial shape.

## 4. Score

Score each model's predictions against the ground truth with the shipped script. Do not write your own matching code:

```bash
for m in screen/pred/*/; do
  python scripts/score.py masks --pred "$m" --truth screen/truth --iou 0.5
done
```

`--pred` and `--truth` are directories holding one label array per image with matching stems. The script prints the per-image F1 and the mean. Add `--goal <value> --planned <n held-out images>` to have it print the report lines and exit 1 when the goal is not met. `--planned` is per model. When the goal is to beat a baseline model, pass the baseline's score with `--beat`: a tie is then not met (interface: `python scripts/score.py --help`). For denoising, use `score.py restore --metric psnr` or `--metric ssim` against the clean targets.

Rank models by the mean of the intake metric over the held-out images. If the user wants the stricter view as well, report mAP (the mean F1 over IoU thresholds 0.1 to 0.95 in steps of 0.05) as a second column. Do not replace the intake metric with it.

## 5. Report

The report follows the SKILL.md check: the metric on the held-out images, "n run of n planned", and the goal side by side, then "goal met" or "goal not met" and what is missing.

```text
Screen of 7 segmentation models on 3 held-out images (instance F1 at IoU 0.5):
  1. idealistic-eagle   0.86   3 run of 3 planned
  2. affable-shark      0.79   3 run of 3 planned
  3. famous-fish        0.72   3 run of 3 planned   (baseline, zero-shot Cellpose cyto3)
  4. fearless-crab      0.81   2 run of 3 planned   (img_12 failed: out of GPU memory after 3 retries)
  ...
Screen total: 19 run of 21 planned (chatty-frog skipped: brightfield model, fluorescence input).
Goal: beat the baseline (0.72). Goal met by idealistic-eagle and affable-shark.
Not met by fearless-crab: its 0.81 covers 2 of 3 images.
```

Also list every model you dropped before running, with the reason. A ranking with silent holes misleads. Save the predictions, the per-image scores and the report together, for example under `screen/`. Write `run_record.json` there too ([run-models.md § 8. Write the run record](run-models.md#8-write-the-run-record)), with `basis` "screened on N annotated images" (or "unsupervised consistency ranking") and the dropped models under `excluded`.

Publication figures (F1 against IoU threshold curves, an input and prediction montage, an HTML report) are optional. Make them only if the user asks, following [model-runner.md § Required illustrations](../apps/model-runner/model-runner.md#required-illustrations).

---
Read next only if: the images need annotating first ([annotation.md](annotation.md), [annotation_screening.md](annotation_screening.md)); a model's output needs postprocessing ([model-runner.md § Output interpretation guide](../apps/model-runner/model-runner.md#output-interpretation-guide)); the best model should be fine-tuned next ([fine-tune.md](fine-tune.md)); an error is not covered ([troubleshooting.md](troubleshooting.md)).
