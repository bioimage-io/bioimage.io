# Choose a model on the user's images: scored, or a visual gallery

Covers choosing a model on the user's own images: a general model first, others only if it does not do well and will not be fine-tuned (section 2). There are two ways to compare. With ground truth, score them with `scripts/score.py` and report a ranking (sections 1 to 5). Without it, run them on a few raw images and build one HTML gallery that the user judges by eye (section 6). Ground truth is optional: use it when the user has it or wants to annotate.
Read this when the user asks which model works best on their data. To run one known model, read [run-models.md](run-models.md). It also holds the connection, input-shaping and submit/poll code this file reuses.

## 0. Intake first

Write the intake block from [SKILL.md](../SKILL.md) before any run. If the user has no ground truth, offer the scored screen (annotate 3 or more images) and the visual gallery as equal options and ask which; for the gallery, go to section 6 after building the candidate list. For a scored screen the defaults are:

- **Output:** instance masks (or restored images, for denoising).
- **Metric:** instance F1 at IoU 0.5 for segmentation, PSNR or SSIM for denoising.
- **Done:** the chosen model meets the user's threshold on the held-out images. If the user gives none, propose one in the block: it decides whether the first model "scores well". If the user has a model today, the chosen one also has to beat it.
- **Images:** the held-out annotated images (20 %, at least 3).

"n planned" is counted per model: the held-out images that model should run on. A model with a missing run has not met the goal, whatever its mean, because its score covers fewer images than the others. Report each model's "n run of n planned", and the whole screen's (model, image) runs as a total.

## 1. Ground truth

Scoring needs one instance-label array per held-out image: `0` is background and `1..N` are objects.

- **The user has masks:** use them, one file per image with the same stem as the image.
- **None annotated, or fewer than 3:** for segmentation, the user annotates in the browser. Prepare the dataset with [annotation.md](annotation.md) (images already on a remote store) or [annotation_screening.md](annotation_screening.md) (local files: upload, annotate, read back). The browser tool gives instance masks only. For denoising, ask for clean target images instead.
- **Masks read back from the annotation tool are RGB PNGs with the label packed as `(R << 8) | G`.** Converting them to grayscale silently corrupts the labels. Decode them as in [annotation_screening.md § Step 6](annotation_screening.md#step-6--read-the-ground-truth-pairs-back).
- **The user does not want to annotate:** the visual gallery in section 6 needs no ground truth.
- **Never rank or pre-select models without annotation**, also not as a first filter: not by agreement between models, object counts or sizes, and not by how stable the output is under noise. Such a ranking did not find the best model in our tests, and a good model that is dropped here cannot come back. Of what the outputs show, only the two checks in section 2, step 6, may drop a model.

## 2. Build the candidate list

**General models first, not the whole zoo.** To segment cells or nuclei:

1. Score **Cellpose-SAM** on about three annotated images.
2. If it meets the threshold, keep it. Do not search further.
3. If it scores poorly, look at its outlines and at the channels you sent ([run-models.md § 3](run-models.md#3-shape-the-input-to-what-the-model-declares)): a wrong channel mix looks like a bad model. Then take one of two ways:
   - **You will fine-tune: start with Cellpose-SAM** ([fine-tune.md](fine-tune.md)) and skip the comparison. In our tests, picking the best of ten models on three annotated images and then fine-tuning it was no better than fine-tuning Cellpose-SAM straight away. This does not show that Cellpose-SAM is the best model to fine-tune: our training settings were worked out on it, and for electron microscopy the question is open.
   - **You will not fine-tune, or the images are special, such as electron microscopy:** score the other general models below on the same images.
4. If none meets the threshold, fine-tune on the user's annotated images. With fewer than 10, all of them train, and the comparison needs a further one or another way: [fine-tune.md § Few annotated images](fine-tune.md#few-annotated-images).

Searching the whole zoo is **not** the default. Add a specialist only when its description names exactly the user's structure (and image type), or when the user asks for a wide search. Restoration and denoising have no general model here: search for those.

| General model | Call | Good to know |
|---|---|---|
| Cellpose-SAM | Model Runner, `idealistic-eagle` | 3 channels, each side at least 256 (pad a smaller image). The runner tiles larger ones |
| Cellpose-DINO | Model Runner, `famous-sheep` (ViT-L), `passionate-bug` (ViT-B) | 3 channels, each side at least 64 and a multiple of 8 |
| micro-SAM, light microscopy | Model Fine-tune, `model_type="vit_l_lm"` | no padding or tiling needed |
| Cellpose cyto3 | Model Runner, `famous-fish` | 1 channel, exactly 565x807: pad or tile |
| micro-SAM, electron microscopy | Model Fine-tune, `model_type="vit_l_em_organelles"` | **only for mitochondria and similar organelles**, not for axons, neurites or nuclei in electron microscopy |

**Do not run the micro-SAM entries of the zoo through Model Runner for automatic masks** (`diplomatic-bug`, `idealistic-rat`, `faithful-chicken`, `noisy-ox`, `humorous-crab`, `greedy-whale`). They need a box for every object, and without boxes they return an empty mask and no error. Model Fine-tune gives the automatic masks, without a login and without training. This function pads, calls the right app and crops the masks back:

```python
import numpy as np
ft = await server.get_service("bioimage-io/model-finetune")

GENERAL = {"idealistic-eagle", "famous-sheep", "passionate-bug", "famous-fish",
           "vit_l_lm", "vit_l_em_organelles"}

async def general_masks(mr, ft, model, img, **kwargs):
    """img: (H, W), one channel, any size (famous-fish: at most 565x807). Returns (H, W) labels."""
    if model.startswith("vit_"):                                # micro-SAM, in Model Fine-tune
        return (await ft.infer(input_arrays=[await send(ft, img)], model_type=model))[0]["output"]
    h, w = img.shape
    if model == "famous-fish":                                  # one fixed size, no preprocessing of its own
        if h > 565 or w > 807:
            raise ValueError("famous-fish: image larger than 565x807, needs tiles")
        H, W, channels = 565, 807, 1
        lo, hi = np.percentile(img, [1, 99.8])
        img = (img - lo) / max(hi - lo, 1e-6)
    else:                                                       # Cellpose 4: at least 256, a multiple of 8
        H, W, channels = max(256, h + -h % 8), max(256, w + -w % 8), 3
        p1, p99 = np.percentile(img, [1, 99])
        if p1 > 5 * (p99 - p1):                                 # a background far above 0 costs cells
            img = img.astype("float32") - p1
    x = np.pad(img, ((0, H - h), (0, W - w)), mode="reflect")
    x = np.repeat(x[None, None], channels, axis=1).astype("float32")
    x[:, 1:] = 0                                                # Cellpose 4: the image in the first channel only
    res = await run_infer(mr, model, await send(mr, x), **kwargs)
    return np.squeeze(next(iter(res.values())))[:h, :w].astype("int32")
```

`send` is the function from [run-models.md § 4](run-models.md#4-send-the-input-url-by-default): it uploads an image above about 2 MB to the app you call. In the report and in `run_record.json`, write a Model Fine-tune model as `model-finetune:vit_l_lm`.

**When you do search the zoo** (another task, a specialist, or a wide search the user asked for):

1. **Search.** `await mr.search_models(keywords=[...], limit=50)` returns models that pass the inference check. Use synonyms and the presets in [search_keywords.yaml](../apps/model-runner/assets/search_keywords.yaml). Keep only models whose task matches the intake output: segmentation models for masks, restoration models for denoising.
2. **Read each RDF and bucket by what it accepts.** Use `get_model_rdf(model_id=...)` to get the axes, the channel count, a `min`/`step` grid or a fixed size, and the output key. A fixed-size model needs client-side tiling, **except the Cellpose 4 models (Cellpose-SAM, Cellpose-DINO): send them the whole image**, the runner tiles it. Tiling those yourself multiplies the requests on the shared runner. Pad a side below 256 to 256 for Cellpose-SAM, and each side to a multiple of 8 for Cellpose-DINO. The Cellpose 3 models are not tiled by the runner: `famous-fish` accepts exactly 565x807, so pad or tile to that size. A 3-channel model needs a channel decision for grayscale images. Decide per bucket how you will feed it before spending queue time (shaping rules: [run-models.md § 3](run-models.md#3-shape-the-input-to-what-the-model-declares)).
3. **Read the documentation and drop domain mismatches.** Call `get_model_documentation(model_id=...)` for each candidate. Drop brightfield or H&E models for fluorescence and the reverse, models that need channels the user does not have, and models trained at a very different magnification. If the documentation is `None` or the generic spec readme, decide from the RDF `tags` and `description`. Record why each model was dropped.
4. **Screen one member of each duplicate pair.** These pairs are one set of weights packaged for 3-channel and for 1-channel input. Screen the member that matches the image's channel count, not both:

   | 3-channel | 1-channel | weights |
   |---|---|---|
   | `playful-scorpion` | `passionate-rhino` | Cellpose-SAM |
   | `powerful-sloth` | `nice-flamingo` | Cellpose-DINO ViT-B |
   | `forceful-squid` | `upbeat-angelfish` | Cellpose-DINO ViT-L |

   Pair models by the weights named in the description and by `input_shape`, never by file hashes. Details: [model-runner.md § Three model pairs that are one model packaged twice](../apps/model-runner/model-runner.md#three-model-pairs-that-are-one-model-packaged-twice).
5. **Smoke-call every candidate on one image** and drop the ones that fail. Passing the inference check does not mean a model runs on the live runner. Record each failure and its last error line.
6. **Two checks that need no annotation** may drop a candidate, once it has run on at least 3 images that all contain objects:
   - it finds nothing on at least half of them;
   - it returns exactly the same masks for two different images.

   `scripts/gallery.py` marks both. Record what you dropped and why. Nothing else about the outputs tells you which model is better: that takes annotated images (sections 3 to 5) or the user's eye (section 6).

## 3. Run every candidate on every held-out image

The loop takes general models and zoo models. `images` maps each file stem to a 2-D array for the general models; for other models, shape the input as their RDF says.

Loop **models outside, images inside**. Each GPU slot holds one model, so alternating between more models than there are free slots pays a reload again and again, and takes slots from other users. Pass `cache="reuse"` after a model's first successful run.

```python
import os, numpy as np
os.makedirs("screen/pred", exist_ok=True)           # np.save does not create directories
planned = len(models) * len(images)
done, skipped = 0, {}
for model_id in models:                             # models OUTSIDE
    general = model_id in GENERAL                   # section 2; vit_* are not zoo ids
    if not general:
        rdf = await mr.get_model_rdf(model_id=model_id)
        in_key  = rdf["inputs"][0].get("id")  or rdf["inputs"][0].get("name")
        out_key = rdf["outputs"][0].get("id") or rdf["outputs"][0].get("name")
    os.makedirs(f"screen/pred/{model_id}", exist_ok=True)
    for stem, inputs in images.items():             # images INSIDE
        try:
            if general:                             # returns labels already
                labels = await general_masks(mr, ft, model_id, inputs, cache="reuse")
            else:
                res = await run_infer(mr, model_id, {in_key: await send(mr, inputs)}, cache="reuse")
                labels = to_instance_labels(model_id, res[out_key])   # see below
        except Exception as e:                      # an incompatible model, or a fault in to_instance_labels
            skipped[(model_id, stem)] = (str(e).strip() or repr(e)).splitlines()[-1]
            continue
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

`--pred` and `--truth` are directories holding one label array per image with matching stems. The script prints the per-image F1 and the mean. Without `--goal` it judges nothing, which is what a baseline needs. Add `--goal <value> --planned <n held-out images>` to have it print the report lines and exit 1 when the goal is not met. `--planned` is per model. When the goal is to beat a baseline model, pass the baseline's score with `--beat`: a tie is then not met (interface: `python scripts/score.py --help`). For denoising, use `score.py restore --metric psnr` or `--metric ssim` against the clean targets.

Rank models by the mean of the intake metric over the held-out images. If the user wants the stricter view as well, report mAP (the mean F1 over IoU thresholds 0.1 to 0.95 in steps of 0.05) as a second column. Do not replace the intake metric with it.

**A small difference is no ranking.** On ONE set of 6 to 20 images, two models whose mean F1 differs by less than about 0.05 cannot be ranked: mirroring the images, which should change nothing, moved such differences by that much in some cases. Say "cannot be ranked", not "equally good", and choose by something else, such as the outlines, speed or licence. With 3 images even a larger difference can be chance. This is a rule of thumb for one set. It does not hold for means over many sets.

## 5. Report

The report follows the SKILL.md check: the metric on the held-out images, "n run of n planned", and the goal side by side, then "goal met" or "goal not met" and what is missing.

```text
(invented numbers)
4 general models on 3 held-out images (instance F1 at IoU 0.5):
  1. famous-sheep              0.86   3 run of 3 planned
  2. model-finetune:vit_l_lm   0.79   3 run of 3 planned
  3. idealistic-eagle          0.58   3 run of 3 planned   (Cellpose-SAM, tried first)
  4. passionate-bug            0.81   2 run of 3 planned   (img_12 failed: out of GPU memory after 3 retries)
Total: 11 run of 12 planned (famous-fish not run: the images would need tiles).
Goal: at least 0.75. Goal met by famous-sheep and model-finetune:vit_l_lm.
Not met by passionate-bug: its 0.81 covers 2 of 3 images.
```

Also list every model you dropped before running, with the reason. A ranking with silent holes misleads. Save the predictions, the per-image scores and the report together, for example under `screen/`. Write `run_record.json` there too ([run-models.md § 8. Write the run record](run-models.md#8-write-the-run-record)), with `basis` "screened on N annotated images" and the dropped models under `excluded`.

Publication figures (F1 against IoU threshold curves, an input and prediction montage, an HTML report) are optional. Make them only if the user asks, following [model-runner.md § Required illustrations](../apps/model-runner/model-runner.md#required-illustrations).

## 6. Screen without ground truth: a visual gallery

The user picks the model by eye. Nothing is scored.

1. **Images.** 3 to 6 raw images that span the conditions the user cares about (treatments, densities, the worst image). Same stems in every folder, for example `gallery/images/<stem>.tif`. Save each image as the **2-D input the model saw** (the plane, projection or channels you sent), not the raw stack: the gallery cannot show a z-stack or a 5-channel file and marks its row "image unreadable".
2. **Candidates and runs.** Take the general models of section 2, and a specialist only if it fits as described there. Then run every candidate on every image with the loop in section 3 (models outside, images inside, `cache="reuse"`, the shared-runner budget in [run-models.md § 5](run-models.md#5-submit-and-poll)). Save each prediction as `gallery/pred/<model_id>/<stem>.npy`: instance labels for segmentation, the restored image for denoising. The section 3 loop keys `skipped` by `(model_id, stem)` tuples, which JSON cannot hold, so convert it when you save it:
   ```python
   import json
   by_model = {}
   for (m, stem), reason in skipped.items():
       by_model.setdefault(m, {})[stem] = reason
   json.dump(by_model, open("gallery/skipped.json", "w"), indent=1)   # {"<model_id>": {"<stem>": "<reason>"}}
   ```
3. **Build the gallery** with the shipped script, not your own plotting code:
   ```bash
   python scripts/gallery.py --images gallery/images --pred gallery/pred \
       --skipped gallery/skipped.json --out gallery/gallery.html
   ```
   [`scripts/gallery.py`](../scripts/gallery.py) writes one self-contained HTML file: one row per image, one column per model. Each cell shows the input with every object outlined (touching objects show a line between them, so a merge shows as one outline around two cells) and the model id and object count. `--mode restore` shows the restored image beside the input instead. A missing run, a wrong output shape or an unreadable file is marked in its cell with the reason. The columns are ordered by name, which implies no ranking. A model that fails one of the two checks of section 2, step 6, gets a note above its column. `python scripts/gallery.py --self-test` checks it on known images.
4. **Show it to the user** and ask which model they pick. Do not pick for them and do not call any column best. **Unattended** (nobody to ask): build the gallery, stop there, and report "no model chosen: awaiting the user's pick" with its path. Do not fall back to a ranking.
5. **Report** without a score and without "goal met":
   ```text
   Visual gallery of 5 segmentation models on 4 raw images: gallery/gallery.html
   19 run of 20 planned (fearless-crab on drug_2: out of GPU memory after 3 retries).
   No ground truth was used. The user picked idealistic-eagle by visual inspection.
   ```
   List the models dropped before running, with the reason. Write `run_record.json` beside the gallery with `basis` "visual inspection by the user (gallery)", the gallery path, the dropped models under `excluded` and the user's pick as `chosen`.

---
Read next only if: the images need annotating first ([annotation.md](annotation.md), [annotation_screening.md](annotation_screening.md)); a model's output needs postprocessing ([model-runner.md § Output interpretation guide](../apps/model-runner/model-runner.md#output-interpretation-guide)); the best model should be fine-tuned next ([fine-tune.md](fine-tune.md)); an error is not covered ([troubleshooting.md](troubleshooting.md)).
