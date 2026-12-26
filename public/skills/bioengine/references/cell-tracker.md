# Track cells in a 2D time-lapse

What this covers: the public `cell-tracker` app. It segments every frame with a BioImage Model Zoo model run by Model Runner, links the cells over time with TrackMate's LAP, Simple LAP or Kalman tracker, and returns tracks, per-cell tables and a Cell Tracking Challenge (CTC) result folder.
Read this when: the user wants cells tracked, counted per frame, or measured over time in a 2D time-lapse they already have. Run the [intake](../SKILL.md) first. The default metric for tracking is TRA.

## What it accepts

- **2D time-lapses only.** A z-stack or a multichannel image is refused with a message saying so. A 3D `.npy` array is read as `(T, Y, X)`.
- Frames as separate TIFF, PNG or NPY files (ordered by file name), or one `(T, Y, X)` TIFF stack. All frames must have the same size.
- One file is at most 256 MB, and a user's open uploads at most 300 MB of **decoded** pixels. One run is at most 900 MB, counting the images plus 4 bytes per pixel for results. Split a longer time-lapse into parts.
- **Zero-pad frame numbers** (`t002.tif`, not `t2.tif`): names are sorted as text.
- **`start_tracking` uses up the dataset.** To try other parameters, create a new dataset and upload the frames again.
- A signed-in user. Each user sees only their own runs. Finished runs are kept for 14 days (at most 20 per user), and they survive app restarts.
- Each user may have 2 runs queued or running at a time.

The app also has a web page for people who want to click through it. The calls below are for code.

## Run it

```python
import asyncio
from hypha_rpc import connect_to_server
server = await connect_to_server({"server_url": "https://hypha.aicell.io", "token": HYPHA_TOKEN})
ct = await server.get_service("bioimage-io/cell-tracker")

ds = await ct.create_dataset(name="hela-run-1")
for p in sorted(frame_paths):                 # one file per call keeps messages small
    await ct.add_frames(dataset_id=ds["dataset_id"],
                        files=[{"name": p.name, "data": p.read_bytes()}])

job = await ct.start_tracking(
    dataset_id=ds["dataset_id"],
    model_id="passionate-bug",       # default; any 2D zoo model Model Runner can run
    tracker="lap",                   # "lap", "simple_lap" or "kalman"
    max_link_distance=25.0,          # pixels
    max_frame_gap=2,                 # 2 bridges one missed frame; 1 disables gap closing
    allow_splitting=True,            # divisions (lap only)
    pixel_size_um=0.65,              # optional calibration
    frame_interval_min=10.0,         # optional calibration
)
while (st := await ct.get_job(job_id=job["job_id"]))["state"] in ("queued", "running"):
    await asyncio.sleep(10)
```

- **Large files.** Above a few MB, send a file in pieces with `add_file_chunk(dataset_id, name, index, total, data)`. Chunks may be re-sent, and the file is decoded when its last chunk arrives.
- **Progress.** `get_job` returns `state` (`queued`, `running`, `completed`, `failed`, `cancelled`), `phase`, `frames_segmented` and `frames_linked` out of `n_frames`. A run interrupted by a restart resumes on its own within a few minutes, and `phase` says so.
- **Cancel.** `cancel_job(job_id)` stops a run and discards its partial results. `list_jobs()` lists the caller's runs.
- **Retry on busy.** "Cell Tracker is busy with other users' runs" or "holding too much data" means: wait a few minutes and start again.

## Choose the parameters

- **Segmentation model.** `list_models()` returns the models tested with this app, the default and a `recommended` one from the app's own screening. Any other 2D zoo model id is accepted when Model Runner can run it. Its input and output are read from the model's RDF, and a model the app cannot feed or read is refused with the reason. To pick a model for the user's own images, screen candidates first ([screen-models.md](screen-models.md)), then pass the winner as `model_id`.
- **Model Runner.** `model_runner` defaults to `bioimage-io/model-runner`. Pass `'<workspace>/<service>'` to use another one, which must be a public service.
- **Tracker.** Use `lap` (the default) when cells divide. Use `kalman` for cells that move steadily in one direction. `simple_lap` links and closes gaps without divisions.
- **Distances.** `max_link_distance` is in pixels even when a calibration is given: set it to the largest distance a cell moves between two frames, plus about half a cell radius.
- **Divisions.** `division_search=True` (with `tracker="lap"` and `allow_splitting=True`) searches divisions separately from frame-to-frame links, with limits scaled to the median cell diameter the app measures. `get_job` reports that diameter and the limits it used.
- **Calibration.** `pixel_size_um` and `frame_interval_min` are optional. Given, the calibrated tables carry distances in µm, times in minutes and speeds per minute, and each converted column names its unit.

## Results

For a completed job:

| call | returns |
|---|---|
| `get_results_zip(job_id)` | zip bytes: the CTC folder (`maskNNN.tif` and `res_track.txt`), `tracks.csv`, `cells.csv` and, with a calibration, a `calibrated/` folder |
| `get_table(job_id, name, units)` | one table as text. `name` is `tracks.csv`, `cells.csv`, `segments.csv` or `res_track.txt`, and `units` is `"px"` or `"calibrated"` |
| `get_text_results(job_id)` | `res_track.txt`, `tracks.csv` and `cells.csv` as text |
| `get_tracks_table(job_id)` | TrackMate track features, one row per track, and the CTC segments |
| `get_cells(job_id)` | every cell in every frame, column-oriented |
| `get_ctc_mask(job_id, frame)` | one frame's CTC mask (uint16 TIFF bytes, label = track segment id) |
| `get_frame(job_id, frame)` | one frame for display: an 8-bit image PNG and the labels packed into an RGB PNG (`label = R*65536 + G*256 + B`) |

`tracks.csv` holds per-track speed, displacement and duration. `cells.csv` holds per-cell measures over time (area, intensity, shape, speed).

## Check the result

Unzip `get_results_zip`, `pip install py-ctcmetrics==1.3.5`, and score the CTC folder against the user's ground-truth tracks, also in CTC format (a CTC ground-truth folder):

```bash
python scripts/score.py tracks --pred results/ctc --truth gt --goal <TRA goal> --planned <n sequences>
```

A CTC result with a **gap inside a track** (a track id listed in `res_track.txt` for frames where its mask is missing) is invalid, and the official TRAMeasure refuses the **whole** result, not just that track. `score.py tracks` reports it as "Invalid CTC result" and the goal as not met. If your own code writes CTC output, end a track at the last frame it is present and continue it as a new id whose parent (4th column of `res_track.txt`) is the old one.

Without ground-truth tracks, agree a reference with the user in the intake, for example a count per frame within 10 % of a manual count (`score.py counts`), or division counts from `cells.csv` checked against a few frames the user counted. Report by the [check before reporting success](../SKILL.md).

## Live acquisition, or masks you already have

`cell-tracker` runs on a finished time-lapse and does its own segmentation. Three cases go to the separate `bioimage-io/trackmate-tracker` app, which links and takes its masks from a provider you choose: tracking while acquisition is running (its streaming API gives the microscope controller a track id per frame), linking label masks the user already has, and segmenting with a model fine-tuned in model-finetune (`{"type": "model-finetune", "session_id": ...}`), which `start_tracking` cannot take. It also exports TrackMate XML. See [apps/trackmate-tracker.md](../apps/trackmate-tracker.md).
