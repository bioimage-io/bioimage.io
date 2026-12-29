# Fine-tune a segmentation model

What this covers: fine-tuning micro-SAM, Cellpose-SAM (`cpsam`) or Cellpose-DINO (`cpdino`, `cpdino-vitb`) on the user's annotated image/label pairs with the public `model-finetune` app, then checking the result against the zero-shot model on held-out images.
Read this when: the user wants a better segmentation model than an off-the-shelf one, and has (or will make) annotated pairs. Run the [intake](../SKILL.md) first.

## Before you start

- **From 10 annotated images on, hold out** 20 %, at least 3, as the intake says. Keep them out of `start_training` entirely: not in `train_images`, and not in `val_images` either. Train on the rest; score on the held-out images only. (Below 10 images in `train_images` the app holds none back for validation. The comparison on your held-out images still stands.)
- **Fewer than 10: train on all of them**, and compare as in [Few annotated images](#few-annotated-images).
- **Labels are dense instance masks**: a 2-D integer map, one id per object, every object in the image annotated. `.tif`, `.png`, `.npy`, or a `.geojson` FeatureCollection of polygons in image pixels `(x, y)` with the origin at the top-left and y increasing downward. A y-up GeoJSON rasterises mirrored and trains on wrong masks without any error: flip y before uploading. Masks from the browser annotation page are RGB-packed PNGs, not label images: decode them with `decode_mask` ([annotation.md § Read the masks back](annotation.md#read-the-masks-back)) and pass the arrays. Passed as they are, preflight refuses them with `label is not 2-D`.
- **Outline every cell in the region that trains, also the faint, small and crowded ones. If time is short, outline a small region completely and crop the image (and its mask) to it.** A blank part with cells in it teaches the model to miss them, and a kind of cell that is always left out is the kind that the model learns to miss, and the overall F1 does not tell you which kind that is. Look at each image with its mask before you train, and ask the user about blank parts that hold cells. Measured as F1 at IoU 0.5 with Cellpose-SAM, three training images and simulated faults, mean of 14 image sets:

  | Training images | Result |
  |---|---|
  | A quarter of each annotated, the rest left blank | 0.43 **below the untouched model** |
  | The same quarter, image cropped to it | 0.02 below complete annotation |
  | 10 % of the cells without an outline, at random | 0.03 below complete annotation |
  | 30 % of the cells without an outline, at random | 0.14 below complete annotation, nearly the whole gain of the training |

  With micro-SAM the blank rest did harm as well, and cropping repaired only a part of it. Not tested: more images, and annotation by real people.
- No annotations yet: see [annotation.md](annotation.md) to have the user annotate in the browser.
- A model family this app does not train: see [add-trainer.md](add-trainer.md).
- Several sites training one model without sharing their images: see [community-training.md](community-training.md).

## Few annotated images

With fewer than 10 images the app trains on every one and measures no quality; its reply says so in `quality_note`. Holding out 3 of 3 leaves nothing to train on. Choose one way to compare the tuned model with the untouched one, best first, and write it into the intake:

1. **A further image.** The user annotates one or two more, which are never trained on.
2. **Leave one out in turn.** Train once without each image and score that run on the image it did not see. Average the scores for both models, then train on all images for the model you hand over. With 3 images that is 4 trainings, one after the other: the public app has one training slot, and one run of 500 steps takes 1 to 8 minutes, plus the wait for other users.
3. **By eye.** Show the user the outlines of both models on images that did not train. This is no measurement: report it as the user's judgement.

**Keep the untouched model when the tuned one is not better.** Trained on ONE image, a model can get worse. From three images on, training helped on most of the image sets we tried, not on all, and it brings little where the untouched model already does well. Say how few images the comparison rests on.

**Compare like with like.** Give both models the same settings (thresholds, image size), and choose no setting on the images that score them. An untouched model whose thresholds were picked on the same three images looks better than it is beside a tuned one that never saw its test image.

## Connect

```python
from hypha_rpc import connect_to_server
server = await connect_to_server({"server_url": "https://hypha.aicell.io", "token": HYPHA_TOKEN})
ft = await server.get_service("bioimage-io/model-finetune")
```

If the short id fails because several replicas are registered, resolve the concrete id as in [service_ids.md](service_ids.md). A run belongs to the identity that started it, so use the user's token, not an anonymous connection: an anonymous caller loses sight of its runs when it reconnects.

## 1. Pick a model type the deployment can train

```python
caps = await ft.get_training_capabilities()
trainable = [m["model_type"] for m in caps["models"]
             if m["trainable"] and not m["model_type"].endswith("-interactive")]  # those cannot segment
```

Each entry carries `model_type`, `backend`, `min_gpu_memory_mb`, `trainable` and a `reason`. The `start_training` default, `vit_l_lm`, needs about 24 GB and is not trainable on a 16 GB GPU, so choose from `trainable`. For nuclei and cells in light microscopy, start with Cellpose-SAM (`cpsam`): comparing other models first brought nothing in our tests ([screen-models.md § 2](screen-models.md#2-build-the-candidate-list)). For electron microscopy or other special images, compare models.

## 2. Check the data (`preflight_training_dataset`)

For pairs that are URLs (an S3 bucket, a BioImage Archive study) or uploads, validate every pair before training:

```python
report = await ft.preflight_training_dataset(
    train_images=img_urls, train_labels=label_urls,   # paired 1:1
    enable_clahe=False,   # True equalises low-contrast fluorescence (and makes RGB grayscale)
    stage=True,           # returns re-staged URL lists for start_training
)
```

A bad pair does not raise: `report["pairs"]` lists each with `ok`, shapes, `n_instances` and `error`, and `report["ok"]` is false if any failed. Drop or fix the failed pairs. A pair fails when the label is not 2-D, its size differs from the image's, or it has no object. The staged URLs (`report["train_images"]`, `report["train_labels"]`) expire about an hour after staging, so start training straight away.

Local files: call `get_upload_url(file_type=".tif")` (or `.npy`, `.png`), PUT the file to the returned `upload_url` within the hour, and pass the returned `file_path`. Pass a numpy array directly only below about 2 MB; `send(ft, arr)` from [run-models.md § 4](run-models.md#4-send-the-input-url-by-default) uploads a larger one and returns what to pass, for training and for `infer`.

## 3. Start, watch, stop

```python
run = await ft.start_training(
    train_images=train_imgs, train_labels=train_lbls,
    model_type="cpsam",
    diam_mean=30.0,             # cellpose only: mean object diameter in pixels
    label="nuclei-run-1",
)                               # no n_epochs: the app sets the length
sid = run["session_id"]
print(run.get("n_steps"), run.get("expected_minutes"), run.get("length_warning"), run.get("quality_note"))
st = await ft.get_training_status(session_id=sid)
```

- **Leave `n_epochs` out.** The app then trains 5 epochs, but at least 500 steps, however few the images are. A number you give is used as it is: 20 epochs on 3 images are 60 steps, which hardly change the model. Set it only for a very large set, to repeat a published run, or when `st["length_warning"]` or the comparison shows that a run was too short. The reply and the status name the steps (`n_steps`) and, for Cellpose-SAM, the minutes to expect (`expected_minutes`).
- **Validation:** from 10 images on the app holds a fifth back by itself. Give `val_images` and `val_labels` to choose them; `metrics=["loss", "instance"]` (cellpose only) then measures on them.
- `status` is one of `PREPARING`, `QUEUED` (another run holds the one training slot), `TRAINING`, `COMPLETED`, `FAILED`, `STOPPED`. Poll every 30 to 60 s, with a deadline: a run that was `QUEUED` when the app restarted stays `QUEUED` for ever, so stop it and start again. A bounded loop to copy: [model-finetune.md § Train, watch, serve](../apps/model-finetune.md#train-watch-serve).
- micro-SAM knobs: `n_objects_per_batch` (the main GPU-memory knob, default 8) and `patch_size` (default 512). The cellpose knobs are `diam_mean` and, for `cpdino` and `cpdino-vitb` only, `train_tile_size` (`cpsam` accepts 256 and nothing else).
- From app version 0.30.94 a Cellpose training starts from the exact weights and no longer from rounded ones, so results differ slightly from those of earlier versions.
- A COMPLETED micro-SAM run may show `n_epochs_completed < n_epochs`. That is early stopping, not truncation.
- `val_reused_train: true` in the status means no validation set could be split off, so the in-app metrics were measured on training data.
- `stop_training(session_id=sid)` requests cancellation. The current epoch may finish first.
- To continue a run, pass `resume_session_id=sid`, or pass `init_checkpoint=<weights URL>` (for example an export's `resume_checkpoint_file`). Use one of the two, with the same `model_type`.

The trained model is used through its `session_id`. Give it to the user with your report, and say that it works like a key: whoever has it can run the model, and it cannot be taken back. Do not write it into anything that is published. Do not train again to use the model or to pass it on (section 5).

## 4. Compare with zero-shot on images that did not train

The in-app `instance_metrics` are a progress signal. The verdict comes from the held-out images (or the further image, or the one left out), scored the same way for both models (`send` is in [run-models.md § 4](run-models.md#4-send-the-input-url-by-default)):

```python
import numpy as np
for name, img in held_out.items():
    x = await send(ft, img)                     # copy it from run-models.md, section 4
    tuned = (await ft.infer(input_arrays=[x], session_id=sid))[0]["output"]
    base  = (await ft.infer(input_arrays=[x], model_type="cpsam"))[0]["output"]
    np.save(f"pred_tuned/{name}.npy", tuned)
    np.save(f"pred_base/{name}.npy", base)
```

`infer` returns one `{"output": int32 [H, W] instance mask}` per input. For a cellpose model, `postprocessing={"cellprob_threshold": ..., "flow_threshold": ...}` tunes mask generation.

```bash
python scripts/score.py masks --pred pred_base  --truth truth --iou 0.5
python scripts/score.py masks --pred pred_tuned --truth truth --iou 0.5 --goal <base F1> --beat --planned <n held out>
```

Report by the [check before reporting success](../SKILL.md): the fine-tuned F1, the zero-shot F1, "n run of n planned" and the goal. `--beat` makes a tie with zero-shot count as not met. Take `<base F1>` from the JSON line score.py prints for the zero-shot run, not from the rounded report line: a rounded-down baseline can turn a tie into a pass. When the fine-tuned model does not beat zero-shot, the goal is not met. Say so, with both numbers, and hand over the untouched model.

## 5. Use or ship the model

- **Use it directly:** `infer(input_arrays=[...], session_id=sid)` serves the trained checkpoint. There is no second training and nothing to deploy.
- **Hand it to a colleague: give them the `session_id`.** They do not train again. This is all they run, with their own images:

  ```python
  from hypha_rpc import connect_to_server
  server = await connect_to_server({"server_url": "https://hypha.aicell.io"})
  ft = await server.get_service("bioimage-io/model-finetune")
  masks = (await ft.infer(input_arrays=[image], session_id="<the session_id>"))[0]["output"]
  ```

  Tell them three things:
  - The id works like a key. Whoever has it can read the run's status and settings and run the model, on the public service even without a login, and you cannot take it back. The settings of a continued run include the id of the run it continued, which is such a key too. Give it only to people who may use the model. Exporting, stopping and contributing stay with the owner.
  - The run exists only on the site that trained it. Name the site too. If `infer` answers `No trained checkpoint for session ...` although the run is `COMPLETED` for you, they reached another site: resolve yours as in [service_ids.md](service_ids.md).
  - No date is set for the deletion of a run, but nobody promises to keep it. Export a model that has to last (**Ship it** below).
- **Track with it:** Cell Tracker runs only published zoo models through Model Runner, so it cannot use a training session or an unpublished export. To track with the fine-tuned model now, pass `segmentation={"type": "model-finetune", "session_id": sid}` to the TrackMate-compatible tracker: `submit_stack` for a whole time-lapse, `start_session` + `add_frame` during acquisition. See [apps/trackmate-tracker.md](../apps/trackmate-tracker.md).
- **Ship it:** `export_model(session_id=sid, name=..., description=..., authors=[...])` builds a BioImage.IO package and self-tests it. Poll `get_export_status(export_id)` until `READY`, then `push_export(export_id, files={name: presigned_put_url})` streams it into a staged draft artifact that you created with the user's token. The draft then goes through the normal zoo upload and review. The package details per backend are in [apps/model-finetune.md](../apps/model-finetune.md) and the app's README.

## Deploying your own instance

Use the public deployment unless the user runs their own worker. To deploy it, `hypha_token` is required (the app refuses to start without one) and `version` should be passed explicitly. `MODEL_FINETUNE_BACKENDS` selects `microsam` and/or `cellpose`. `MODEL_FINETUNE_TRAINING=disabled` keeps inference and refuses training; `disable_gpu=True` runs the app on CPU, which suits preflight only. Details: [apps/model-finetune.md § Deploying it](../apps/model-finetune.md#deploying-it).

`bioimage-io/cellpose-finetuning` is an older, separate Cellpose-SAM app that is not deployed. Use `model-finetune` with `model_type="cpsam"` instead.
