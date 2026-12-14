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

Tracking apps: verify_app.py has no tracks metric. Save the app's Cell Tracking Challenge
result folder and score it with `python score.py tracks`.

The service id is the app's websocket_service_id from `bioengine apps status`.
A token is read from --token or HYPHA_TOKEN; public apps work without one.
"""
import argparse
import asyncio
import csv
import json
import os
import sys
import tempfile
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
    ap.add_argument("--method", required=True, help="method called once per check image")
    ap.add_argument("--arg", default="image", help="name of the image parameter of --method")
    ap.add_argument("--extra", help='other arguments for --method, as JSON, e.g. \'{"diameter": 30}\'')
    ap.add_argument("--result-key", default="", help="dotted key of the value to score in the result")
    ap.add_argument("--images", required=True, help="folder of check images (the held-out images)")
    ap.add_argument("--truth", required=True, help="folder of references, or a CSV for --metric count")
    ap.add_argument("--metric", required=True, choices=("f1", "count", "psnr", "ssim"))
    ap.add_argument("--goal", type=float, required=True)
    ap.add_argument("--beat", action="store_true", help="the goal is a baseline score that must be beaten: a tie is not met")
    ap.add_argument("--planned", type=int, default=0, help="checks the intake planned (default: all images)")
    ap.add_argument("--iou", type=float, default=0.5)
    ap.add_argument("--tolerance", type=float, default=0.10)
    ap.add_argument("--timeout", type=float, default=300, help="seconds per call")
    return asyncio.run(run(ap.parse_args(argv)))


if __name__ == "__main__":
    sys.exit(main())
