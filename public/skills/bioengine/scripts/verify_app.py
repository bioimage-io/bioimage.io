#!/usr/bin/env python3
"""Check a DEPLOYED BioEngine app against the goal from the intake, then print the
success-check lines (metric on the check images, "n run of n planned", goal).

It does three things, in order, and stops at the first failure:
  1. calls the app's no-argument health method (default: `health`), so an app that
     cannot answer a bare call fails here rather than in the user's hands;
  2. calls --method once per check image, passing the image as --arg;
  3. scores the results against the reference with score.py (same folder) and
     exits 0 only when the goal is met.

Requires: pip install hypha-rpc numpy (plus what score.py needs for the metric).

Examples:
  # an app that returns {"labels": [[...]]} for an image
  python verify_app.py --service-id WS/CLIENT:my-app --method segment --result-key labels \\
      --images check/ --truth check_gt/ --metric f1 --goal 0.80
  # the template in assets/app-template, which returns {"count": n}
  python verify_app.py --service-id WS/CLIENT:object-counter --method count --result-key count \\
      --images check/ --truth counts.csv --metric count --goal 1.0

Job-style apps (--job), e.g. a tracking app: create a job, upload the check frames in
order, start it, poll its status, fetch the Cell Tracking Challenge result zip and score
TRA against a CTC ground-truth folder (holding TRA/). Method names are flags; the defaults
are create_job, upload_frames(job_id, frames, start_index) with frames as raw file bytes,
start_tracking, get_job_status (-> {"state": ...}) and get_ctc_zip (zip bytes or a URL);
cancel_job(job_id) is called, if the app has it, on a failed or timed-out job. Frames are
uploaded in natural order (t2 before t10).
  python verify_app.py --job --service-id WS/CLIENT:my-tracker --health-method ping \\
      --images frames/ --truth 01_GT/ --goal 0.90

The service id is the app's websocket_service_id from `bioengine apps status`.
A token is read from --token or HYPHA_TOKEN; public apps work without one.
"""
import argparse
import asyncio
import csv
import io
import json
import os
import re
import sys
import tempfile
import time
import zipfile
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import score  # noqa: E402


def pick(result, key):
    """Follow a dotted key into the returned value ('' returns it whole)."""
    for part in filter(None, (key or "").split(".")):
        if not isinstance(result, dict) or part not in result:
            raise KeyError(f"the result has no '{part}' (keys: {list(result) if isinstance(result, dict) else type(result).__name__})")
        result = result[part]
    return result


async def run_job(a, svc):
    """Drive a job-style app once over all frames; return (result folder or None, why)."""
    natural = lambda p: [int(t) if t.isdigit() else t for t in re.split(r"(\d+)", p.name)]  # noqa: E731
    frames = sorted((p for p in Path(a.images).iterdir() if p.suffix in (".tif", ".tiff", ".png", ".npy")),
                    key=natural)  # t2 before t10 even without zero-padding
    if not frames:
        return None, f"no frames in {a.images}"
    call = lambda name, **kw: asyncio.wait_for(getattr(svc, name)(**kw), a.timeout)  # noqa: E731
    job = await call(a.create)
    jid = job.get(a.job_id_key) if isinstance(job, dict) else job
    if not jid:
        return None, f"{a.create}() returned no '{a.job_id_key}': {str(job)[:200]}"
    print(f"{a.create}() -> job {jid}")
    try:
        res, why = await _drive_job(a, call, jid, frames)
    except Exception as e:  # noqa: BLE001
        res, why = None, f"{type(e).__name__}: {str(e)[:300]}"
    if res is None:  # we stop waiting for this job: free the app's resources for it
        await _cancel(a, svc, jid, why)
    return res, why


async def _cancel(a, svc, jid, why):
    """Best effort: tell the app to drop a job we stopped waiting for (a no-op if it has no such method)."""
    if not a.cancel or not hasattr(svc, a.cancel):
        return
    try:
        await asyncio.wait_for(getattr(svc, a.cancel)(job_id=jid), a.timeout)
        print(f"{a.cancel}(job {jid}) called: {why}")
    except Exception as e:  # noqa: BLE001
        print(f"{a.cancel}(job {jid}) failed: {type(e).__name__}: {e}")


async def _drive_job(a, call, jid, frames):
    data = [p.read_bytes() for p in frames]
    for i in range(0, len(data), a.batch):
        await call(a.upload, job_id=jid, frames=data[i:i + a.batch], start_index=i)
    print(f"{a.upload}(): {len(data)} frames in batches of {a.batch}")
    print(f"{a.start}() -> {str(await call(a.start, job_id=jid))[:200]}")
    t0, st = time.time(), {}
    while True:
        st = await call(a.status, job_id=jid)
        state = str(st.get("state") if isinstance(st, dict) else st).lower()
        if state in ("completed", "done", "succeeded", "success", "finished"):
            break
        if state in ("failed", "error", "cancelled", "canceled"):
            msg = st.get("message", "") if isinstance(st, dict) else ""
            return None, f"the job ended '{state}': {str(msg)[:300]}"
        if time.time() - t0 > a.job_timeout:
            return None, f"the job was still '{state}' after {a.job_timeout:.0f} s"
        await asyncio.sleep(a.poll)
    print(f"{a.status}() -> {state} after {time.time() - t0:.0f} s")
    z = await call(a.result, job_id=jid)
    if isinstance(z, str) and z.startswith("http"):
        import urllib.request
        z = urllib.request.urlopen(z, timeout=a.timeout).read()
    out = Path(tempfile.mkdtemp(prefix="verify_app_job_"))
    try:
        zipfile.ZipFile(io.BytesIO(bytes(z))).extractall(out)
    except Exception as e:  # noqa: BLE001
        return None, f"{a.result}() did not return a zip: {type(e).__name__}: {e}"
    # the result folder is the one holding mask*.tif (top level or one folder down)
    hits = sorted({p.parent for p in out.rglob("mask*.tif")})
    if not hits:
        return None, f"the zip from {a.result}() holds no mask*.tif"
    return hits[0], ""


async def run(a):
    from hypha_rpc import connect_to_server

    config = {"server_url": a.server_url}
    token = a.token or os.environ.get("HYPHA_TOKEN")
    if token:
        config["token"] = token
    server = await connect_to_server(config)
    try:
        svc = await server.get_service(a.service_id)

        # 1. bare health call
        try:
            health = await asyncio.wait_for(getattr(svc, a.health_method)(), a.timeout)
        except Exception as e:  # noqa: BLE001
            print(f"Goal not met. Missing: the no-argument call {a.health_method}() failed: "
                  f"{type(e).__name__}: {e}")
            return 1
        print(f"{a.health_method}() answered: {json.dumps(health, default=str)[:300]}")

        if a.job:
            try:
                res, why = await run_job(a, svc)
            except Exception as e:  # noqa: BLE001
                res, why = None, f"{type(e).__name__}: {str(e)[:300]}"
            if res is None:
                print(f"Goal not met. Missing: the job did not produce a result: {why}")
                print(json.dumps({"metric": "TRA", "value": None, "n_run": 0, "n_planned": a.planned or 1,
                                  "goal": a.goal, "goal_met": False}))
                return 1
            print(f"result folder: {res}")
            return score.cmd_tracks(argparse.Namespace(pred=res, truth=a.truth, goal=a.goal,
                                                       planned=a.planned, beat=a.beat))

        # 2. one call per check image
        images = sorted(p for p in Path(a.images).iterdir() if p.suffix in score.SUFFIXES)
        if not images:
            print(f"no check images ({', '.join(score.SUFFIXES)}) in {a.images}")
            return 2
        extra = json.loads(a.extra) if a.extra else {}
        out = Path(tempfile.mkdtemp(prefix="verify_app_"))
        results, failed = {}, []
        for p in images:
            try:
                ret = await asyncio.wait_for(
                    getattr(svc, a.method)(**{a.arg: score.load_image(p), **extra}), a.timeout)
                results[p.stem] = pick(ret, a.result_key)
                print(f"  {p.stem}: {a.method}() returned")
            except Exception as e:  # noqa: BLE001
                failed.append(p.stem)
                print(f"  {p.stem}: {a.method}() FAILED: {type(e).__name__}: {str(e)[:200]}")
    finally:
        await server.disconnect()

    # 3. score
    planned = a.planned or len(images)
    if a.metric == "count":
        pred_csv = out / "counts.csv"
        with open(pred_csv, "w", newline="") as f:
            csv.writer(f).writerows((k, float(v)) for k, v in results.items())
        ns = argparse.Namespace(pred=pred_csv, truth=a.truth, goal=a.goal, planned=planned,
                                tolerance=a.tolerance, beat=a.beat)
        return score.cmd_counts(ns)
    for stem, value in results.items():
        np.save(out / f"{stem}.npy", np.asarray(value))
    if a.metric == "f1":
        ns = argparse.Namespace(pred=out, truth=a.truth, goal=a.goal, planned=planned, iou=a.iou, beat=a.beat)
        return score.cmd_masks(ns)
    ns = argparse.Namespace(pred=out, truth=a.truth, goal=a.goal, planned=planned, metric=a.metric, beat=a.beat)
    return score.cmd_restore(ns)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--service-id", required=True)
    ap.add_argument("--server-url", default="https://hypha.aicell.io")
    ap.add_argument("--token")
    ap.add_argument("--health-method", default="health", help="method called with no arguments first")
    ap.add_argument("--method", help="method called once per check image (not with --job)")
    ap.add_argument("--arg", default="image", help="name of the image parameter of --method")
    ap.add_argument("--extra", help='other arguments for --method, as JSON, e.g. \'{"diameter": 30}\'')
    ap.add_argument("--result-key", default="", help="dotted key of the value to score in the result")
    ap.add_argument("--images", required=True, help="folder of check images (the held-out images); with --job, the frames in order")
    ap.add_argument("--truth", required=True, help="folder of references, a CSV for --metric count, or with --job a CTC GT folder holding TRA/")
    ap.add_argument("--metric", choices=("f1", "count", "psnr", "ssim"), help="not with --job, which scores TRA")
    ap.add_argument("--goal", type=float, required=True)
    ap.add_argument("--beat", action="store_true", help="the goal is a baseline score that must be beaten: a tie is not met")
    ap.add_argument("--planned", type=int, default=0, help="checks the intake planned (default: all images)")
    ap.add_argument("--iou", type=float, default=0.5)
    ap.add_argument("--tolerance", type=float, default=0.10)
    ap.add_argument("--timeout", type=float, default=300, help="seconds per call")
    job = ap.add_argument_group("job-style apps (--job): method names and polling")
    job.add_argument("--job", action="store_true", help="drive a create/upload/start/status/result job and score TRA")
    job.add_argument("--create", default="create_job")
    job.add_argument("--upload", default="upload_frames", help="called as (job_id, frames, start_index)")
    job.add_argument("--start", default="start_tracking")
    job.add_argument("--status", default="get_job_status", help='returns {"state": ...}')
    job.add_argument("--result", default="get_ctc_zip", help="returns zip bytes or a URL")
    job.add_argument("--job-id-key", default="job_id")
    job.add_argument("--cancel", default="cancel_job",
                     help="called as (job_id) when the job fails, times out or errors; skipped if the app has no such method; '' to never call it")
    job.add_argument("--batch", type=int, default=5, help="frames per upload call")
    job.add_argument("--poll", type=float, default=10, help="seconds between status calls")
    job.add_argument("--job-timeout", type=float, default=2700, help="seconds before the job counts as failed")
    a = ap.parse_args(argv)
    if not a.job and not (a.method and a.metric):
        ap.error("--method and --metric are required unless --job is given")
    return asyncio.run(run(a))


if __name__ == "__main__":
    sys.exit(main())
