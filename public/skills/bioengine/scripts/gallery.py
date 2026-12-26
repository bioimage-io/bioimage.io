#!/usr/bin/env python3
"""Build ONE self-contained HTML gallery of a model screen, for judging by eye with no ground truth.

Rows are images, columns are models. Each cell shows the input with the model's instance outlines
drawn over it and the object count (--mode masks), or the restored image beside the input
(--mode restore). A run that is missing is marked "not run" in its cell, with the reason from
--skipped when you have one. The page says that no ground truth was used.

Layout it reads, the one the screen loop in screen-models.md writes:
  images/<stem>.tif|.tiff|.png|.npy          the raw images
  pred/<model_id>/<stem>.npy|.tif|.png       one prediction per image, same stem (instance labels,
                                             or the restored image for --mode restore)

  python gallery.py --images images/ --pred screen/pred --out screen/gallery.html
  python gallery.py --images images/ --pred screen/pred --out screen/gallery.html \\
      --skipped screen/skipped.json
  python gallery.py --self-test

--skipped is a JSON object {"<model_id>": {"<stem>": "<reason>"}}. The columns are ordered by name, which
implies no ranking. In --mode masks a model gets a note above its column when it finds nothing on at least
half of the images, or returns exactly the same masks for two different images.
Needs numpy, scikit-image, Pillow and tifffile.
"""
import argparse
import base64
import html
import io
import json
import sys
from pathlib import Path

import numpy as np

SUFFIXES = (".tif", ".tiff", ".png", ".npy")
PALETTE = np.array([(255, 215, 0), (0, 200, 255), (255, 90, 90), (120, 255, 120),
                    (255, 140, 0), (200, 120, 255), (255, 255, 255), (255, 105, 180)], np.uint8)


def load(path):
    path = Path(path)
    sfx = path.suffix.lower()
    if sfx == ".npy":
        return np.load(path)
    if sfx in (".tif", ".tiff"):
        import tifffile
        return tifffile.imread(path)
    from PIL import Image
    return np.asarray(Image.open(path))


def to_2d(a, labels=False):
    """Reduce to (y, x). Leading and trailing length-1 axes are dropped; a 3-D array with at most 4
    entries on its last axis is (y, x, c), with at most 4 on its first it is (c, y, x). An image shows
    its channel mean, a label array its first channel."""
    a = np.asarray(a)
    while a.ndim > 2 and a.shape[0] == 1:
        a = a[0]
    while a.ndim > 2 and a.shape[-1] == 1:
        a = a[..., 0]
    if a.ndim == 3:
        if a.shape[-1] <= 4 < min(a.shape[:2]):          # y, x, c
            a = a[..., 0] if labels else a[..., :3].mean(-1)
        elif a.shape[0] <= 4 < min(a.shape[1:]):         # c, y, x
            a = a[0] if labels else a.mean(0)
        else:
            raise ValueError(f"cannot tell the channel axis of shape {a.shape}")
    if a.ndim != 2:
        raise ValueError(f"cannot show an array of shape {a.shape}")
    return a


def norm8(a):
    a = a.astype(np.float32)
    lo, hi = np.percentile(a, (1, 99.8))
    return (np.clip((a - lo) / (hi - lo or 1), 0, 1) * 255).astype(np.uint8)


def shrink(a, max_px, order):
    """Downsample to at most max_px on the long edge (order 0 = nearest, for labels)."""
    s = max(a.shape) / max_px
    if s <= 1:
        return a
    from skimage.transform import resize
    out = resize(a, (round(a.shape[0] / s), round(a.shape[1] / s)), order=order,
                 preserve_range=True, anti_aliasing=order > 0)
    return out.astype(a.dtype)


def png_uri(rgb):
    from PIL import Image
    b = io.BytesIO()
    Image.fromarray(rgb).save(b, format="PNG")
    return "data:image/png;base64," + base64.b64encode(b.getvalue()).decode()


def overlay(img, labels, max_px):
    """Grey input with each object's outline in its own colour; returns (data uri, object count)."""
    from skimage.segmentation import find_boundaries
    count = int(len(np.unique(labels)) - (1 if (labels == 0).any() else 0))
    g = shrink(norm8(img), max_px, 1)
    lab = shrink(labels.astype(np.int64), max_px, 0)
    rgb = np.stack([g] * 3, -1)
    edge = find_boundaries(lab, mode="inner")
    rgb[edge] = PALETTE[lab[edge] % len(PALETTE)]      # 8 colours, cycled by label: touching cells draw a double line
    return png_uri(rgb), count


def side_by_side(img, restored, max_px):
    a, b = shrink(norm8(img), max_px, 1), shrink(norm8(restored), max_px, 1)
    gap = np.full((a.shape[0], 4), 255, np.uint8)
    both = np.concatenate([a, gap, b], 1)
    return png_uri(np.stack([both] * 3, -1))


def checks(outputs):
    """The two checks that need no annotation. `outputs` is [(stem, image, labels), ...] of the runs of one
    model that worked. Returns one sentence per failed check. Fewer than 3 runs say nothing."""
    if len(outputs) < 3:
        return []
    notes = []
    empty = sum(not (lab > 0).any() for _, _, lab in outputs)
    if 2 * empty >= len(outputs):
        notes.append(f"found nothing on {empty} of {len(outputs)} images")
    for k, (s1, im1, l1) in enumerate(outputs):
        for s2, im2, l2 in outputs[k + 1:]:
            if (l1 > 0).any() and np.array_equal(l1, l2) and not np.array_equal(im1, im2):
                notes.append(f"exactly the same masks for {s1} and {s2}")
                return notes
    return notes


def build(images_dir, pred_dir, mode="masks", skipped=None, max_px=384, title=None):
    images = sorted(p for p in Path(images_dir).iterdir() if p.suffix.lower() in SUFFIXES)   # a.TIF counts
    if not images:
        raise SystemExit(f"no images ({', '.join(SUFFIXES)}) in {images_dir}")
    found = sorted(p.name for p in Path(pred_dir).iterdir() if p.is_dir()) if Path(pred_dir).is_dir() else []
    skipped = skipped or {}
    models = sorted({*found, *skipped})
    outputs = {m: [] for m in models}
    n_run, rows = 0, []
    for ip in images:
        try:
            img = to_2d(load(ip))
        except ImportError:
            raise                            # a missing package is not a bad image: stop loudly
        except Exception as e:  # noqa: BLE001  one unreadable image marks its own row, not the whole gallery
            why = html.escape(f"{type(e).__name__}: {e}"[:200])
            rows.append(f'<tr><th class="stem">{html.escape(ip.stem)}</th>' + "".join(
                f'<td class="miss"><div class="tag">image unreadable</div><div class="why">{why}. '
                f'Save the 2-D input the model saw, not the raw stack.</div></td>' for _ in models) + "</tr>")
            continue
        cells = [f'<th class="stem">{html.escape(ip.stem)}</th>']
        for m in models:
            mdir = Path(pred_dir) / m        # exact stem: "s" must not match "s.b.npy"; any suffix case
            hits = sorted(p for p in mdir.iterdir() if p.stem == ip.stem and p.suffix.lower() in SUFFIXES) \
                if mdir.is_dir() else []
            why = (skipped.get(m) or {}).get(ip.stem)
            if not hits:
                reason = html.escape(why or "no prediction file")
                cells.append(f'<td class="miss"><div class="tag">not run</div><div class="why">{reason}</div></td>')
                continue
            try:
                pred = to_2d(load(hits[0]), labels=(mode == "masks"))
                if pred.shape != img.shape:
                    cells.append(f'<td class="miss"><div class="tag">shape mismatch</div><div class="why">'
                                 f'prediction {pred.shape}, image {img.shape}</div></td>')
                    continue
                if mode == "masks":
                    uri, count = overlay(img, pred, max_px)
                    note = f"{count} objects"
                    outputs[m].append((ip.stem, img, pred))
                else:
                    uri, note = side_by_side(img, pred, max_px), "input | restored"
            except Exception as e:  # noqa: BLE001  one bad file must not sink the gallery
                cells.append(f'<td class="miss"><div class="tag">unreadable</div><div class="why">'
                             f'{html.escape(type(e).__name__ + ": " + str(e))[:200]}</div></td>')
                continue
            n_run += 1
            cells.append(f'<td><img src="{uri}" alt="{html.escape(m)} on {html.escape(ip.stem)}">'
                         f'<div class="cap"><b>{html.escape(m)}</b> &middot; {note}</div></td>')
        rows.append("<tr>" + "".join(cells) + "</tr>")
    planned = len(images) * len(models)
    notes = {m: checks(outputs[m]) for m in models}
    head = "".join(f'<th>{html.escape(m)}' + "".join(f'<div class="why">Check: {html.escape(n)}</div>' for n in notes[m])
                   + "</th>" for m in models)
    title = title or "Model screen: visual gallery"
    page = f"""<!doctype html><html><head><meta charset="utf-8"><title>{html.escape(title)}</title>
<style>
body{{font:14px system-ui,sans-serif;margin:16px;color:#222}}
.note{{background:#fff8e1;border:1px solid #f0d58c;padding:8px 12px;margin:8px 0 16px;max-width:60em}}
table{{border-collapse:collapse}} th,td{{border:1px solid #ddd;padding:4px;vertical-align:top;text-align:center}}
thead th{{position:sticky;top:0;background:#fafafa}} th.stem{{text-align:left;font-weight:normal}}
img{{display:block;max-width:{max_px}px;image-rendering:pixelated}} .cap{{font-size:12px;margin-top:2px}}
td.miss{{background:#f6f6f6;color:#a33;min-width:120px}} .tag{{font-weight:bold}} .why{{font-size:12px;color:#666}}
</style></head><body>
<h1>{html.escape(title)}</h1>
<div class="note"><b>No ground truth was used.</b> These are the models' predictions on your raw images,
{n_run} run of {planned} planned ({len(images)} images x {len(models)} models).
Each object a model found is outlined; two touching objects show a line between them, so two cells inside one outline were merged. Choose by eye: there is no score here, and the columns are ordered by name.</div>
<table><thead><tr><th>image</th>{head}</tr></thead><tbody>
{''.join(rows)}
</tbody></table></body></html>"""
    return page, n_run, planned


def self_test():
    import tempfile
    rng = np.random.default_rng(0)
    with tempfile.TemporaryDirectory() as d:
        d = Path(d)
        (d / "img").mkdir(); (d / "pred/good").mkdir(parents=True); (d / "pred/partial").mkdir(parents=True)
        yy, xx = np.mgrid[:200, :300]
        for k, stem in enumerate(("a", "b")):
            lab = np.zeros((200, 300), np.int32)
            for i, (cy, cx) in enumerate([(50, 60), (120, 200), (150, 80)][: 2 + k], 1):
                lab[(yy - cy) ** 2 + (xx - cx) ** 2 < 25 ** 2] = i
            np.save(d / f"img/{stem}.npy", (lab > 0) * 100.0 + rng.normal(10, 2, lab.shape))
            np.save(d / f"pred/good/{stem}.npy", lab)
        np.save(d / "pred/partial/a.npy", np.zeros((200, 300), np.int32))
        np.save(d / "pred/partial/b.npy", np.zeros((10, 10), np.int32))          # wrong shape
        page, n_run, planned = build(d / "img", d / "pred",
                                     skipped={"broken": {"a": "out of GPU memory"}})
        assert (n_run, planned) == (3, 6), (n_run, planned)
        assert "2 objects" in page and "3 objects" in page and "0 objects" in page
        assert "shape mismatch" in page and "out of GPU memory" in page and "no prediction file" in page
        assert "No ground truth was used" in page and "3 run of 6 planned" in page
        assert page.index(">broken<") < page.index(">good<") < page.index(">partial<"), "columns not by name"
        assert "Check:" not in page, "2 images are too few for a check"
        assert page.count("data:image/png;base64,") == 3
        page_r, n_r, _ = build(d / "img", d / "pred", mode="restore")
        assert n_r == 3 and "input | restored" in page_r
        # a dotted sibling stem must not lend its prediction: row "s" has 1 object, "s.b" has 3
        e = d / "dot"; (e / "img").mkdir(parents=True); (e / "pred/m").mkdir(parents=True)
        for stem, k in (("s", 1), ("s.b", 3)):
            lab = np.zeros((60, 80), np.int32)
            for i in range(k):
                lab[5 + 15 * i: 15 + 15 * i, 10:20] = i + 1
            np.save(e / f"img/{stem}.npy", lab * 50.0); np.save(e / f"pred/m/{stem}.npy", lab)
        page_d, _, _ = build(e / "img", e / "pred")
        rows = {r.split("</th>")[0].split(">")[-1]: r for r in page_d.split("<tr>")[2:]}
        assert "1 objects" in rows["s"] and "3 objects" in rows["s.b"], "a row showed another image's prediction"
        # (y, x, 1) and (y, x, 2) inputs are images with a channel axis, not strips
        assert to_2d(np.zeros((60, 80, 1))).shape == (60, 80) and to_2d(np.zeros((60, 80, 2))).shape == (60, 80)
        assert to_2d(np.zeros((2, 60, 80))).shape == (60, 80) and to_2d(np.zeros((60, 80, 3))).shape == (60, 80)
        # the two checks: what they mark, and what they must leave alone
        c = d / "chk"; (c / "img").mkdir(parents=True)
        one, two = np.zeros((60, 80), np.int32), np.zeros((60, 80), np.int32)
        one[5:15, 5:15] = 1; two[30:40, 40:60] = 1; none = np.zeros((60, 80), np.int32)
        for k, stem in enumerate(("p", "q", "r", "s")):
            np.save(c / f"img/{stem}.npy", rng.normal(10 + k, 2, (60, 80)))
        for m, labs in {"blind": (none, none, one, two), "fixed": (one, two, two + 0, one * 0 + np.eye(60, 80, dtype=np.int32)),
                        "fine": (none, one, two, one * 0 + np.eye(60, 80, dtype=np.int32))}.items():
            (c / f"pred/{m}").mkdir(parents=True)
            for stem, lab in zip(("p", "q", "r", "s"), labs):
                np.save(c / f"pred/{m}/{stem}.npy", lab)
        page_c, _, _ = build(c / "img", c / "pred")
        heads = {h.split("<")[0]: h for h in page_c.split("<thead>")[1].split("</thead>")[0].split("<th>")[2:]}
        assert "found nothing on 2 of 4 images" in heads["blind"], heads
        assert "exactly the same masks for q and r" in heads["fixed"] and "nothing" not in heads["fixed"], heads
        assert "Check:" not in heads["fine"], heads
        assert not checks([("p", one, none), ("q", two, none)]), "2 runs are too few for a check"
        np.save(c / "img/r.npy", np.load(c / "img/q.npy"))                     # the same image twice may give the same masks
        assert "same masks" not in build(c / "img", c / "pred")[0]
        # a z-stack marks its own row and the gallery is still written; an upper-case suffix is read
        np.save(e / "img/zstack.npy", np.zeros((10, 60, 80)))
        (e / "img/s.npy").rename(e / "img/s.NPY")
        page_z, n_z, planned_z = build(e / "img", e / "pred")
        assert "image unreadable" in page_z and "1 objects" in page_z and (n_z, planned_z) == (2, 3), (n_z, planned_z)
    print("self-test passed: counts 2 and 3 on the known images, 0 on an empty prediction, a wrong shape and a "
          "missing run are marked, the reason from --skipped is shown, the columns are ordered by name, "
          "3 run of 6 planned, restore mode draws input beside output, a dotted sibling stem does not lend its "
          "prediction, (y, x, 1) and (y, x, 2) inputs keep their shape, a z-stack marks only its own row, "
          "an upper-case suffix is read, a model that finds nothing on half of the images or gives two images the "
          "same masks is marked, one empty image or the same image twice is not.")
    return 0


def need_deps():
    """Fail once, clearly, instead of marking every cell 'unreadable'."""
    missing = []
    for mod, pkg in (("skimage", "scikit-image"), ("PIL", "Pillow"), ("tifffile", "tifffile")):
        try:
            __import__(mod)
        except ImportError:
            missing.append(pkg)
    if missing:
        raise SystemExit(f"gallery.py needs {' and '.join(missing)}: pip install {' '.join(missing)}")


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--images")
    ap.add_argument("--pred", help="folder with one subfolder of predictions per model")
    ap.add_argument("--out", default="gallery.html")
    ap.add_argument("--mode", choices=("masks", "restore"), default="masks")
    ap.add_argument("--skipped", help='JSON file {"<model_id>": {"<stem>": "<reason>"}}')
    ap.add_argument("--max-px", type=int, default=384, help="long edge of each cell image")
    ap.add_argument("--title")
    ap.add_argument("--self-test", action="store_true")
    a = ap.parse_args(argv)
    need_deps()
    if a.self_test:
        return self_test()
    if not (a.images and a.pred):
        ap.error("--images and --pred are required")
    skipped = json.loads(Path(a.skipped).read_text()) if a.skipped else None
    page, n_run, planned = build(a.images, a.pred, a.mode, skipped, a.max_px, a.title)
    Path(a.out).write_text(page)
    print(f"wrote {a.out}: {n_run} run of {planned} planned. No ground truth was used; the choice is the user's.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
