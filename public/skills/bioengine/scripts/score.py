#!/usr/bin/env python3
"""Score a result against the user's reference and print the success-check lines.

The metric defaults of the intake (SKILL.md), one subcommand each:

  masks    instance F1 at an IoU threshold (default 0.5), per image and mean
  counts   share of images whose count is within a tolerance (default 10 %) of the reference
  restore  PSNR or SSIM of restored images against clean targets
  tracks   TRA of a Cell Tracking Challenge result folder (needs `pip install py-ctcmetrics`)

Every subcommand takes --goal VALUE, and optionally --planned N (how many images or
sequences the intake planned to check for this one result, e.g. one model) and --beat
(the goal is a baseline score, such as the zero-shot model's, that must be strictly beaten). It prints the metric, "n run of n planned"
and the goal, then "Goal met." or "Goal not met." and what is missing. The exit code
is 0 only when the goal is met. Without --goal, to measure a baseline, it prints the
metric and judges nothing; the exit code is then 0 when every planned check ran.

Images are matched by file stem across --pred and --truth. Reads .npy always, and
.tif/.tiff with `tifffile` or .png with `imageio` when those are installed.

Examples:
  python score.py masks --pred out/ --truth gt/ --goal 0.80 --planned 3
  python score.py counts --pred counts.csv --truth ref.csv --goal 1.0
  python score.py restore --pred out/ --truth clean/ --metric psnr --goal 28
  python score.py tracks --pred res/01_RES --truth gt/01_GT --goal 0.90
  python score.py masks --self-test
"""
import argparse
import csv
import json
import sys
from pathlib import Path

import numpy as np

SUFFIXES = (".npy", ".tif", ".tiff", ".png")


def load_image(path):
    path = Path(path)
    if path.suffix == ".npy":
        return np.load(path)
    if path.suffix in (".tif", ".tiff"):
        import tifffile
        return tifffile.imread(path)
    if path.suffix == ".png":
        import imageio.v3 as iio
        return iio.imread(path)
    raise ValueError(f"cannot read {path}: use .npy, .tif or .png")


def pair_files(pred_dir, truth_dir):
    """Return (pairs, missing): truth stems with a prediction, and truth stems without one."""
    def by_stem(d):
        return {p.stem: p for p in sorted(Path(d).iterdir()) if p.suffix in SUFFIXES}
    pred, truth = by_stem(pred_dir), by_stem(truth_dir)
    if not truth:
        raise SystemExit(f"no reference images ({', '.join(SUFFIXES)}) in {truth_dir}")
    pairs = [(s, pred[s], truth[s]) for s in truth if s in pred]
    missing = [s for s in truth if s not in pred]
    return pairs, missing


# ---------------------------------------------------------------- metrics

def instance_f1(pred, truth, iou_threshold=0.5):
    """F1 of instance label images: a predicted object matches a reference object
    when their IoU exceeds the threshold. Above 0.5 a match is unique, so no
    assignment step is needed; below it, matching is greedy by IoU."""
    pred = np.asarray(pred).astype(np.int64)
    truth = np.asarray(truth).astype(np.int64)
    if pred.shape != truth.shape:
        raise ValueError(f"shape mismatch: prediction {pred.shape}, reference {truth.shape}")
    p_ids = np.unique(pred[pred > 0])
    t_ids = np.unique(truth[truth > 0])
    if len(p_ids) == 0 and len(t_ids) == 0:
        return 1.0, 0, 0, 0
    # overlap counts between every (truth, pred) label pair in one pass
    p_index = np.searchsorted(p_ids, pred)
    t_index = np.searchsorted(t_ids, truth)
    both = (pred > 0) & (truth > 0)
    inter = np.zeros((len(t_ids), len(p_ids)), dtype=np.int64)
    np.add.at(inter, (t_index[both], p_index[both]), 1)
    t_area = np.array([np.count_nonzero(truth == t) for t in t_ids])
    p_area = np.array([np.count_nonzero(pred == p) for p in p_ids])
    union = t_area[:, None] + p_area[None, :] - inter
    iou = np.where(union > 0, inter / np.maximum(union, 1), 0.0)
    matched_t, matched_p, tp = set(), set(), 0
    for ti, pi in sorted(zip(*np.nonzero(iou > iou_threshold)), key=lambda x: -iou[x]):
        if ti not in matched_t and pi not in matched_p:
            matched_t.add(ti); matched_p.add(pi); tp += 1
    fp, fn = len(p_ids) - tp, len(t_ids) - tp
    return 2 * tp / (2 * tp + fp + fn), tp, fp, fn


def psnr(pred, truth):
    pred, truth = np.asarray(pred, dtype=np.float64), np.asarray(truth, dtype=np.float64)
    mse = np.mean((pred - truth) ** 2)
    data_range = float(truth.max() - truth.min()) or 1.0
    return float("inf") if mse == 0 else float(10 * np.log10(data_range ** 2 / mse))


def ssim(pred, truth):
    from skimage.metrics import structural_similarity
    truth = np.asarray(truth, dtype=np.float64)
    return float(structural_similarity(np.asarray(pred, dtype=np.float64), truth,
                                       data_range=float(truth.max() - truth.min()) or 1.0))


# ---------------------------------------------------------------- report

def report(metric_name, value, n_run, n_planned, goal, higher_is_better=True, missing=(), beat=False):
    if goal is None:
        shown = "n/a" if value is None else f"{value:.4g}"
        complete = value is not None and n_run >= n_planned
        print(f"{metric_name}: {shown} ({n_run} run of {n_planned} planned).")
        print("No --goal given, so nothing was judged." + ("" if complete else
              " Not every planned check ran" + (f": {', '.join(missing)}" if missing else "") + "."))
        print(json.dumps({"metric": metric_name, "value": value, "n_run": n_run,
                          "n_planned": n_planned, "goal": None, "goal_met": None}))
        return 0 if complete else 1

    def passes(v):
        if beat:
            return v > goal if higher_is_better else v < goal
        return v >= goal if higher_is_better else v <= goal
    met = value is not None and passes(value) and n_run >= n_planned
    shown = "n/a" if value is None else f"{value:.4g}"
    print(f"{metric_name}: {shown} ({n_run} run of {n_planned} planned).")
    op = ('>' if higher_is_better else '<') if beat else ('>=' if higher_is_better else '<=')
    print(f"Goal: {metric_name} {op} {goal:g}" + (" (must beat the baseline; a tie is not met)." if beat else "."))
    if met:
        print("Goal met.")
    else:
        why = []
        if n_run < n_planned:
            why.append(f"{n_planned - n_run} planned check(s) did not run"
                       + (f": {', '.join(missing)}" if missing else ""))
        if value is not None and not passes(value):
            why.append("the metric only ties the baseline, and it has to beat it" if value == goal
                       else f"the metric is {abs(value - goal):.4g} from the goal")
        print("Goal not met. Missing: " + "; ".join(why or ["no measurement"]) + ".")
    print(json.dumps({"metric": metric_name, "value": value, "n_run": n_run,
                      "n_planned": n_planned, "goal": goal, "goal_met": met}))
    return 0 if met else 1


def cmd_masks(a):
    pairs, missing = pair_files(a.pred, a.truth)
    scores = []
    for stem, p, t in pairs:
        f1, tp, fp, fn = instance_f1(load_image(p), load_image(t), a.iou)
        scores.append(f1)
        print(f"  {stem}: F1 {f1:.3f} (TP {tp}, FP {fp}, FN {fn})")
    planned = a.planned or len(pairs) + len(missing)
    value = float(np.mean(scores)) if scores else None
    return report(f"Instance F1 at IoU {a.iou:g}", value, len(scores), planned, a.goal, missing=missing, beat=a.beat)


def read_counts(path):
    with open(path, newline="") as f:
        rows = list(csv.reader(f))
    if rows and not rows[0][1].replace(".", "", 1).lstrip("-").isdigit():
        rows = rows[1:]  # header
    return {r[0]: float(r[1]) for r in rows if len(r) >= 2}


def cmd_counts(a):
    pred, truth = read_counts(a.pred), read_counts(a.truth)
    within = []
    for name, ref in truth.items():
        if name not in pred:
            continue
        ok = abs(pred[name] - ref) <= a.tolerance * max(abs(ref), 1e-9)
        within.append(ok)
        print(f"  {name}: count {pred[name]:g}, reference {ref:g}, {'within' if ok else 'outside'} {a.tolerance:.0%}")
    missing = [n for n in truth if n not in pred]
    planned = a.planned or len(truth)
    value = float(np.mean(within)) if within else None
    return report(f"Share of images counted within {a.tolerance:.0%}", value, len(within), planned, a.goal,
                  missing=missing, beat=a.beat)


def cmd_restore(a):
    fn = psnr if a.metric == "psnr" else ssim
    pairs, missing = pair_files(a.pred, a.truth)
    scores = []
    for stem, p, t in pairs:
        s = fn(load_image(p), load_image(t))
        scores.append(s)
        print(f"  {stem}: {a.metric.upper()} {s:.4g}")
    planned = a.planned or len(pairs) + len(missing)
    value = float(np.mean(scores)) if scores else None
    return report(a.metric.upper(), value, len(scores), planned, a.goal, missing=missing, beat=a.beat)


def cmd_tracks(a):
    try:
        from ctc_metrics import evaluate_sequence
    except ImportError:
        raise SystemExit("tracks needs the CTC metrics package: pip install py-ctcmetrics")
    import warnings
    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        result = evaluate_sequence(str(a.pred), str(a.truth), metrics=["TRA"])
    value = result.get("TRA")
    if value is None or result.get("Valid") == 0:
        # The official TRAMeasure refuses an invalid result as a whole, so this is a failure, not a 0.
        why = "; ".join(str(w.message).rstrip(".") for w in caught[:5]) or "no reason given"
        print(f"Invalid CTC result, refused as a whole (the official TRAMeasure refuses it too): {why}. "
              "A track that is missing in a frame must end there and continue as a new track whose "
              "parent is the old one in res_track.txt; no gaps inside a track.")
        value = None
    return report("TRA", None if value is None else float(value), 1 if value is not None else 0,
                  a.planned or 1, a.goal, beat=a.beat)


def self_test():
    """Known answers, so a broken scorer cannot report a goal as met."""
    truth = np.zeros((40, 40), int)
    truth[2:10, 2:10], truth[20:30, 20:30], truth[30:38, 2:10] = 1, 2, 3
    assert instance_f1(truth, truth)[0] == 1.0
    pred = truth.copy(); pred[30:38, 2:10] = 0                      # one object missed
    f1, tp, fp, fn = instance_f1(pred, truth)
    assert (tp, fp, fn) == (2, 0, 1) and abs(f1 - 0.8) < 1e-9, (f1, tp, fp, fn)
    shifted = np.zeros_like(truth); shifted[6:14, 6:14] = 7         # IoU 16/112 < 0.5
    assert instance_f1(shifted, (truth == 1).astype(int))[1] == 0
    assert psnr(truth, truth) == float("inf") and psnr(truth + 1, truth) < 30
    import contextlib, io
    with contextlib.redirect_stdout(io.StringIO()):
        assert report("F1", 0.72, 3, 3, 0.72) == 0 and report("F1", 0.72, 3, 3, 0.72, beat=True) == 1
        assert report("F1", 0.9, 2, 3, 0.72) == 1
        assert report("F1", 0.72, 3, 3, None) == 0 and report("F1", 0.72, 2, 3, None) == 1
        assert report("F1", None, 0, 3, None) == 1
    print("self-test passed: F1 1.0 on identical masks, 0.8 with one of three missed, "
          "no match below IoU 0.5, PSNR finite only for a changed image, a tie fails --beat, "
          "a missing run fails the goal.")
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    for name in ("masks", "counts", "restore", "tracks"):
        s = sub.add_parser(name)
        s.add_argument("--pred"); s.add_argument("--truth")
        s.add_argument("--goal", type=float)
        s.add_argument("--planned", type=int, default=0,
                       help="checks the intake planned for THIS result, e.g. the held-out images of one model (default: all references)")
        s.add_argument("--beat", action="store_true",
                       help="the goal is a baseline score that must be beaten: a tie is not met")
        s.add_argument("--self-test", action="store_true")
        if name == "masks":
            s.add_argument("--iou", type=float, default=0.5)
        if name == "counts":
            s.add_argument("--tolerance", type=float, default=0.10)
        if name == "restore":
            s.add_argument("--metric", choices=("psnr", "ssim"), default="psnr")
    a = ap.parse_args(argv)
    if a.self_test:
        return self_test()
    if a.pred is None or a.truth is None:
        ap.error("--pred and --truth are required")
    if a.beat and a.goal is None:
        ap.error("--beat needs --goal, the baseline score to beat")
    return {"masks": cmd_masks, "counts": cmd_counts, "restore": cmd_restore, "tracks": cmd_tracks}[a.cmd](a)


if __name__ == "__main__":
    sys.exit(main())
