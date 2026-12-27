# Smart microscopy: segment, fine-tune and track while acquiring

What this covers: how the public apps chain, and what is handed from one to the next.
Read this when: the user wants analysis during acquisition, or the whole loop. Run the [intake](../SKILL.md) first.

| Step | App | Hand on | Details |
|---|---|---|---|
| 1. Segment a few sample frames, a general model first | `model-runner` | a `model_id` | [run-models.md](run-models.md), [screen-models.md](screen-models.md) |
| 2. Only if that is not good enough: annotate | browser page | decoded 2-D masks | [annotation.md](annotation.md) |
| 3. Fine-tune and compare on held-out frames | `model-finetune` | a `session_id` | [fine-tune.md](fine-tune.md) |
| 4. Track during acquisition | `trackmate-tracker` | track ids per frame | [trackmate-tracker.md](../apps/trackmate-tracker.md) |

Stop at step 1 if the zoo model meets the goal. For a finished time-lapse and a zoo model, use [cell-tracker.md](cell-tracker.md) instead of step 4.

The model from step 1 or 3 becomes the tracker's segmentation provider:

```python
seg = {"type": "model-finetune", "session_id": sid}       # fine-tuned, step 3
# seg = {"type": "model-runner", "model_id": model_id}    # zoo model, step 1
s = await tracker.start_session(tracker="kalman", max_link_distance=20, segmentation=seg)
for t in range(n_frames):
    image = acquire(t)                                    # your microscope: one 2-D array
    r = await tracker.add_frame(session_id=s["session_id"], image=image, frame=t)
    decide_next(r["label_to_track"], r["mask_labels"])    # your rule: stage, exposure, stop
```

- **Interval.** Measure `r["timing_ms"]["total"]` plus your network time before you set the acquisition interval. Segmentation dominates: on the shared public GPUs it took 5 to 10 s per 700 x 1100 frame (p50, [trackmate-tracker.md](../apps/trackmate-tracker.md)).
- **Ids.** `kalman` ids are final at once, but it finds no divisions. `lap` finds divisions, but its live ids are provisional until `get_tracks`.
- **Keep every image and mask yourself.** Tracker sessions live in the app's memory, and a restart loses them: the tracker page says how to replay saved masks into a new session.
- BioEngine does not drive the microscope: `acquire` and `decide_next` are the user's code.
