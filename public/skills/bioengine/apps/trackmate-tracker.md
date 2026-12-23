# BioEngine TrackMate-compatible Tracker

**Service ID**: `bioimage-io/trackmate-tracker` · **Server**: `https://hypha.aicell.io`

Cell tracking over time, layered on top of any BioEngine segmentation service. This is **TrackMate-compatible tracking: TrackMate's LAP and Kalman trackers re-implemented in Python, with the LAP tracker provided by [laptrack](https://github.com/yfukai/laptrack)**. The app does not run TrackMate (Fiji/Java). Its tables use TrackMate's feature names, and its XML export opens in TrackMate.

The app does no segmentation itself. You choose where each frame's label mask comes from: a bioimage.io model run by model-runner, a model served by model-finetune, any other Hypha service, or masks you already have.

The reference implementation is [`apps/trackmate-tracker`](https://github.com/aicell-lab/bioengine/tree/main/apps/trackmate-tracker) in the BioEngine repo. Its README has the full parameter list and the validation numbers.

## Use this skill when

- A microscope controller (smart microscopy) needs a track id for every object in each new frame **while the acquisition is still running**. Use the streaming API.
- The user has a 2D+t stack (an array, or a `.npy`/`.tif` file) and wants tracks, divisions and TrackMate-style features. Use the batch API.
- The user has segmentation masks from somewhere else and wants them linked over time.
- The user wants a TrackMate XML file to open in Fiji, or a Cell Tracking Challenge `res_track.txt`.

Not this skill: segmenting single images (see [model-runner](model-runner/model-runner.md)), or training a segmentation model (see [model-finetune.md](model-finetune.md)). 3D+t is not supported.

## Pick the tracker

| `tracker` | TrackMate equivalent | divisions | ids from `add_frame` are |
|---|---|---|---|
| `lap` (default) | LAP tracker (linking, gap closing, splitting, optional merging) | yes | provisional, see below |
| `simple_lap` | Simple LAP tracker (linking, gap closing) | no | provisional, see below |
| `kalman` | Kalman tracker (constant-velocity motion model) | no | final |

Use `kalman` for cells that move steadily in one direction, or when the controller needs ids that never change. Use `lap` when cells divide. `max_link_distance`, `gap_closing_max_distance` and `splitting_max_distance` are in **pixels**. `max_frame_gap` is TrackMate's "Max frame gap": the largest frame difference a link may span, so 2 bridges one missing frame and 1 disables gap closing. A good start for `max_link_distance` is the largest distance a cell moves between two frames, plus about half a cell radius.

## Pick the segmentation provider

Pass `segmentation=` to `start_session` or `submit_stack`:

```python
# any bioimage.io instance-segmentation model, run by model-runner
{"type": "model-runner", "model_id": "passionate-bug"}

# a model served by model-finetune: a built-in model, a fine-tuning session, or an exported model
{"type": "model-finetune", "model_type": "cpsam"}
{"type": "model-finetune", "session_id": "<training session id>"}
{"type": "model-finetune", "model_id": "bioimage-io/<exported model>"}

# any other Hypha service: method(image, **kwargs) must return a 2D label mask
{"type": "service", "service_id": "<workspace>/<service>", "method": "segment", "kwargs": {}}

# precomputed masks: leave segmentation unset and pass mask= / masks= instead of image= / images=
```

What a model-runner model must provide, and what the app does for you:

- **The output must be instance labels**, so each object has its own integer. Cellpose-family models with a `labels` or `masks` output qualify. A model whose output is a probability or boundary map is refused unless you set `"threshold": 0.5` (connected components of the thresholded map) and, for a multi-channel output, `"output_channel": <index>`. Thresholding merges touching cells, so prefer a model that outputs labels.
- **The input is fitted for you.** The app reads the model's declared input axes and adds the batch axis, repeats a grayscale frame over the channels the model wants, and pads (reflect) up to a size the model accepts. It then crops the output back. A model with a fixed input size *smaller* than the frame is refused, because tiling is not supported. Check `get_model_rdf` before you pick one.
- When a model returns several outputs, choose one with `"output_key"`.
- Each frame is one provider call. Transport failures are retried twice (`"retries"`). The per-frame timeout is `"timeout_s"`, 300 s by default.

## Streaming: one frame at a time

```python
from hypha_rpc import connect_to_server

server = await connect_to_server({"server_url": "https://hypha.aicell.io", "token": token})
tracker = await server.get_service("bioimage-io/trackmate-tracker")

s = await tracker.start_session(
    tracker="lap", max_link_distance=20, max_frame_gap=2,
    segmentation={"type": "model-runner", "model_id": "passionate-bug"},
)
sid = s["session_id"]
for t, image in enumerate(microscope.frames()):          # one 2D (Y, X) array per frame
    r = await tracker.add_frame(session_id=sid, image=image, frame=t)
    r["label_to_track"]      # {"<label in this frame's mask>": track_id}
    r["mask_labels"]         # that mask: an array, or a .npy URL when it is over 200 kB
    r["timing_ms"]           # {"segment", "spots", "link", "total"} on the server

final = await tracker.get_tracks(session_id=sid, include=["tracks", "segments"])
await tracker.end_session(session_id=sid, export="trackmate_xml")
```

- **Always pass `frame=`.** Frame numbers are acquisition indices: a skipped number counts as a missing frame and uses up the `max_frame_gap` budget, as in TrackMate. With an explicit frame number, `add_frame` is safe to retry. If the reply to a call was lost, calling again with the same `frame`, if it was the last one added, returns the same answer (`replayed: true`) instead of adding the frame twice.
- With masks you already have, pass `mask=` instead of `image=`. Also passing `image=` fills `MEAN_INTENSITY`.
- A session lives in the app's memory until `end_session`, or 6 h without a call. The app runs one replica for that reason. **A restart of the app loses it**, and the next call raises `unknown session_id`. Save each frame's `mask_labels` as you go (download it at once if it is a URL: it expires after 1 h). To recover, start a new session and replay the saved masks with `add_frame(mask=..., frame=t)`.

### Which track ids are final

With `kalman`, the ids `add_frame` returns are final. With `lap` and `simple_lap` they are **live** ids: the new frame is linked to tracks whose last spot is at most `max_frame_gap` frames earlier. `get_tracks` and `end_session` then solve the whole sequence globally, as TrackMate does. That solve can bridge a gap the live linker missed, attach a daughter cell to its mother, or break a live link, which splits one live track in two. A track keeps the live id of its earliest spot unless an earlier track already holds that id, in which case it gets a new id that no live track ever had. Final ids are unique per track. Every live id whose spots did not all keep it is listed in `id_changes` as `{live_id: [final ids]}`. Use the live ids to steer the next acquisition, and use `get_tracks` for anything that is recorded.

## Batch: a whole stack

```python
up = await tracker.get_upload_url(file_type=".npy")      # for stacks too large to send inline
# PUT the (T, Y, X) .npy to up["upload_url"], then:
job = await tracker.submit_stack(images=up["file_path"],
                                 segmentation={"type": "model-finetune", "model_type": "cpsam"},
                                 tracker="lap", max_link_distance=20, export="trackmate_xml")
while (st := await tracker.get_job(job_id=job))["state"] in ("queued", "running"):
    await asyncio.sleep(2)                                # st["frames_done"] / st["n_frames"]
result = st["result"]
```

`submit_stack` returns at once, because a long stack with a provider takes one provider call per frame. With masks, pass `masks=` instead of `images=`. Both accept a `(T, Y, X)` array, a list of 2D arrays, or one URL or uploaded path to a `.npy` or `.tif`.

## What comes back

| key | content |
|---|---|
| `tracks` | one row per track, with TrackMate's features: `TRACK_ID`, `NUMBER_SPOTS`, `NUMBER_GAPS`, `NUMBER_SPLITS`, `TRACK_DURATION`, `TRACK_DISPLACEMENT`, `TRACK_MEAN_SPEED`, `CONFINEMENT_RATIO`, and more. A dividing cell and its daughters are one track, as in TrackMate |
| `segments` | one row per branch between divisions, with `PARENT_SEGMENT_ID` (the Cell Tracking Challenge notion of a track) |
| `spots`, `edges` | TrackMate's spot and edge features, plus `LABEL_ID` (the mask label) and `LIVE_TRACK_ID` |
| `label_to_track` | per frame, `{mask label: track id}` |
| `export` | `trackmate_xml`, `csv` (four tables), or `ctc` (`res_track.txt` plus `label_maps.json`, which relabels your masks into CTC result masks) |

A table or file too large for one RPC message comes back complete as `{"url": ...}`, valid for 1 h, instead of inline. Positions are in pixels and frames, unless you pass `pixel_size` and `frame_interval` to `start_session`.

## How well it tracks, measured

Cell Tracking Challenge Fluo-N2DL-HeLa, sequence 01 (92 frames, 700 x 1100, about 100 nuclei per frame), with `max_link_distance=25` and `max_frame_gap=2`, scored with the challenge's own TRA measure. The masks were the sequence's silver-truth segmentation, passed as precomputed masks:

| | TRA | TRA of TrackMate 8.1.6 on the same masks | edges identical to TrackMate |
|---|---|---|---|
| `lap` | 0.9944 | 0.9944 | 99.88% |
| `kalman` | 0.9924 | 0.9923 | 99.86% |
| `simple_lap` | 0.9927 | | |
| `lap` with the frames fed in a shuffled order (control) | 0.8159 | | |

These numbers came from the deployed app, frame by frame over RPC, and match an offline run exactly. With segmentation, tracking quality is bounded by the segmentation model. TRA with a provider is lower than with silver-truth masks, mostly because of missed and merged nuclei.

The same sequence, segmented live by each provider and tracked with `lap`, frame by frame:

| provider | TRA | segmentation time per frame (p50 / p95) |
|---|---|---|
| model-finetune, `{"type": "model-finetune", "model_type": "cpsam"}` | 0.9511 | 10.0 s / 14.2 s |
| model-runner, `{"type": "model-runner", "model_id": "passionate-bug"}` | 0.8833 | 5.4 s / 11.7 s |

Those segmentation times are for shared public GPU services, at the time of measurement. They are not a property of the tracker.

## Latency

On the server, one 700 x 1100 frame with about 100 objects takes **about 21 to 24 ms (p50) and 23 to 27 ms (p95)** to turn a mask into spots and link it. The rest of the wait is the network and the segmentation provider. Sending a 1.5 MB mask from a client outside the cluster took 145 to 430 ms (p50) per frame in our runs. A provider adds one model call per frame. Measure your own round trip with `timing_ms` before you set an acquisition interval.

## Credits

TrackMate: Tinevez et al., *Methods* 2017, and Ershov et al., *Nature Methods* 2022 (GPL-3.0). It was the reference for validation, and no TrackMate code is included. laptrack: Fukai and Kawaguchi, *Bioinformatics* 2023 (BSD-3-Clause). The LAP framework: Jaqaman et al., *Nature Methods* 2008.
