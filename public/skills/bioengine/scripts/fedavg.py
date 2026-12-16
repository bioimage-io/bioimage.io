#!/usr/bin/env python3
"""Average the weights the sites of a community (federated) training round return: sample-count-weighted FedAvg.

Each site fine-tunes the same starting checkpoint on its own data and returns its weights. This script
averages them, weighting each site by its number of training images, and writes the next round's
checkpoint. The merge rule (sample-weighted FedAvg):

  - every floating-point tensor is the weighted mean of the sites' tensors (computed in float64, stored
    in the original dtype);
  - non-learned keys (default: diam_labels, diam_mean) and non-floating-point tensors are copied from
    the BASE (the round's starting checkpoint), not averaged;
  - every site must carry the same keys as the base. A site key the base lacks is accepted only if it is
    non-learned, and its value then comes from --fill (or, if cellpose is installed and --fill is not
    given, from a CellposeModel built on the base). Anything else is refused.

  python fedavg.py average --base round1_init.pt --out round2_init.pt \\
      --member site-a=a.pt=52 --member site-b=b.pt=40 --member site-c=c.pt=61 \\
      --fill diam_labels=30 --fill diam_mean=30 --record round1_average.json
  python fedavg.py --self-test

It prints (and with --record writes) a JSON record: the sha256 of the base, of every member and of the
output, the normalised weights, and the largest absolute difference over the learned tensors between the
output and the base and between the output and each member. Needs torch and numpy.
"""
import argparse
import hashlib
import json
import os
import sys
import time

NON_LEARNED = ("diam_labels", "diam_mean")


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def is_non_learned(key, non_learned):
    return key.rsplit(".", 1)[-1] in non_learned


def weighted_mean(members, weights, base, non_learned=NON_LEARNED):
    """members: state dicts; weights: one positive number per member (training-set sizes)."""
    import numpy as np
    import torch
    w = np.asarray(weights, float)
    if len(w) != len(members) or not len(w) or (w <= 0).any():
        raise ValueError("one positive weight per member is required")
    w = w / w.sum()
    out = {}
    for k, v in base.items():
        if is_non_learned(k, non_learned) or not torch.is_floating_point(v):
            out[k] = v.clone()
        else:
            out[k] = sum(float(wi) * sd[k].double() for wi, sd in zip(w, members)).to(v.dtype)
    return out


def max_abs_diff(a, b, non_learned=NON_LEARNED):
    """Largest absolute difference over the LEARNED floating-point tensors (non-learned keys are skipped)."""
    import torch
    m = 0.0
    for k, v in a.items():
        if torch.is_floating_point(v) and k in b and not is_non_learned(k, non_learned):
            m = max(m, float((v.float() - b[k].float()).abs().max()))
    return m


def fill_missing(base, members, non_learned, fill, base_path=None):
    """Add to the base the non-learned keys the members carry and the base lacks. Returns {key: values}."""
    import torch
    extra = set().union(*(set(sd) - set(base) for sd in members))
    bad = sorted(k for k in extra if not is_non_learned(k, non_learned))
    if bad:
        raise SystemExit(f"members carry learned keys the base lacks: {bad[:5]}")
    filled = {}
    net_sd = None
    for k in sorted(extra):
        name = k.rsplit(".", 1)[-1]
        like = next(sd[k] for sd in members if k in sd)
        if name in fill:
            base[k] = torch.full_like(like, float(fill[name]))
        else:
            if net_sd is None:
                try:
                    from cellpose import models as cpm
                except ImportError:
                    raise SystemExit(f"the base lacks {k}: pass --fill {name}=<value> (the base model's value, "
                                     "30 for stock Cellpose-SAM) or install cellpose")
                net_sd = cpm.CellposeModel(gpu=False, pretrained_model=base_path).net.state_dict()
            base[k] = net_sd[k].clone()
        filled[k] = base[k].flatten().tolist()
    return filled


def average(base_path, out_path, members, non_learned=NON_LEARNED, fill=None):
    """members: [(site, path, n_train)]. Writes out_path, returns the JSON record."""
    import torch
    t0 = time.time()
    load = lambda p: torch.load(p, map_location="cpu", weights_only=False)  # noqa: E731
    base = load(base_path)
    sds = [load(p) for _, p, _ in members]
    filled = fill_missing(base, sds, non_learned, fill or {}, base_path)
    for (site, _, _), sd in zip(members, sds):
        if set(sd) != set(base):
            diff = sorted(set(sd) ^ set(base))
            raise SystemExit(f"{site}: its keys differ from the base's: {diff[:5]}")
    out = weighted_mean(sds, [n for _, _, n in members], base, non_learned)
    torch.save(out, out_path)
    total = sum(n for _, _, n in members)
    return {
        "base": base_path, "base_sha256": sha256_file(base_path),
        "out": out_path, "out_sha256": sha256_file(out_path), "out_bytes": os.path.getsize(out_path),
        "members": [{"site": s, "ckpt": p, "n_train": n, "sha256": sha256_file(p)} for s, p, n in members],
        "weights_normalised": [n / total for _, _, n in members],
        "non_learned_from": "base", "non_learned_keys": list(non_learned), "non_learned_filled": filled,
        "max_abs_out_minus_base": max_abs_diff(out, base, non_learned),          # learned tensors only
        "max_abs_out_minus_member": [max_abs_diff(out, sd, non_learned) for sd in sds],
        "secs": round(time.time() - t0, 1),
    }


def self_test():
    import tempfile
    import torch
    g = torch.Generator().manual_seed(0)
    def sd(scale):
        return {"layer.weight": torch.randn(4, 3, generator=g) * scale, "layer.bias": torch.randn(4, generator=g),
                "half.weight": torch.randn(5, generator=g).half(), "bn.num_batches_tracked": torch.tensor(7),
                "diam_mean": torch.tensor([99.0]), "diam_labels": torch.tensor([99.0])}
    base = sd(1.0); base["diam_mean"][:] = 30.0; base["diam_labels"][:] = 30.0
    learned = ("layer.weight", "layer.bias", "half.weight")
    member = sd(2.0)
    # identity control: averaging N copies of the same weights gives those weights, for any N and any weights
    for n, weights in ((1, [52]), (3, [52, 52, 52]), (4, [52, 40, 61, 7]), (7, [1] * 7)):
        out = weighted_mean([member] * n, weights, base)
        for k in learned:
            assert torch.equal(out[k], member[k]) and out[k].dtype == member[k].dtype, (n, k)
        assert torch.equal(out["diam_mean"], base["diam_mean"]) and torch.equal(out["diam_labels"], base["diam_labels"])
        assert torch.equal(out["bn.num_batches_tracked"], base["bn.num_batches_tracked"])
    # known answer: sites of 1 and 3 images with weights 0 and 1 average to 0.75
    a = {k: (torch.zeros_like(v) if v.is_floating_point() else v) for k, v in base.items()}
    b = {k: (torch.ones_like(v) if v.is_floating_point() else v) for k, v in base.items()}
    out = weighted_mean([a, b], [1, 3], base)
    assert torch.allclose(out["layer.weight"], torch.full((4, 3), 0.75)) and float(out["diam_mean"]) == 30.0
    # negative control: two different members give something different from each of them
    other = sd(3.0)
    out = weighted_mean([member, other], [1, 1], base)
    assert max_abs_diff(out, member) > 0 and max_abs_diff(out, other) > 0
    # files: the record, a fill for keys the base lacks, and refusals
    with tempfile.TemporaryDirectory() as d:
        bare = {k: v for k, v in base.items() if not k.startswith("diam")}
        torch.save(bare, os.path.join(d, "base.pt"))
        for i in range(3):
            torch.save(member, os.path.join(d, f"m{i}.pt"))
        rec = average(os.path.join(d, "base.pt"), os.path.join(d, "out.pt"),
                      [(f"s{i}", os.path.join(d, f"m{i}.pt"), 52) for i in range(3)],
                      fill={"diam_labels": 30, "diam_mean": 30})
        out = torch.load(os.path.join(d, "out.pt"), weights_only=False)
        assert all(torch.equal(out[k], member[k]) for k in learned) and float(out["diam_mean"]) == 30.0
        assert rec["max_abs_out_minus_member"] == [0.0, 0.0, 0.0] and rec["weights_normalised"] == [1 / 3] * 3
        assert rec["non_learned_filled"] == {"diam_labels": [30.0], "diam_mean": [30.0]}
        bad = dict(member); bad["extra.weight"] = torch.zeros(2)
        torch.save(bad, os.path.join(d, "bad.pt"))
        short = {k: v for k, v in member.items() if k != "layer.bias"}
        torch.save(short, os.path.join(d, "short.pt"))
        for members, why in (([("x", os.path.join(d, "bad.pt"), 1)], "learned key the base lacks"),
                             ([("y", os.path.join(d, "m0.pt"), 1), ("z", os.path.join(d, "short.pt"), 1)],
                              "a site missing a key the base has")):
            try:
                average(os.path.join(d, "base.pt"), os.path.join(d, "o2.pt"), members, fill={"diam_labels": 30, "diam_mean": 30})
            except SystemExit:
                pass
            else:
                raise AssertionError(f"not refused: {why}")
    print("self-test passed: N copies of one checkpoint average to that checkpoint (N = 1, 3, 4, 7, equal and "
          "unequal weights), sites of 1 and 3 images average 0 and 1 to 0.75, two different sites give a model "
          "unlike either, non-learned and integer tensors come from the base, a missing non-learned key is "
          "filled, and a learned key the base lacks or a site missing a key the base has is refused.")
    return 0


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--self-test", action="store_true")
    sub = ap.add_subparsers(dest="cmd")
    av = sub.add_parser("average", help="average one round's site checkpoints")
    av.add_argument("--base", required=True, help="the round's starting checkpoint (.pt state dict)")
    av.add_argument("--out", required=True)
    av.add_argument("--member", action="append", required=True, metavar="SITE=PATH=N_TRAIN",
                    help="one per site: its name, its returned checkpoint and its number of training images")
    av.add_argument("--fill", action="append", default=[], metavar="KEY=VALUE",
                    help="value for a non-learned key the base lacks (stock Cellpose-SAM: diam_labels=30, diam_mean=30)")
    av.add_argument("--non-learned", default=",".join(NON_LEARNED), help="comma-separated key names taken from the base")
    av.add_argument("--record", help="also write the JSON record to this file")
    a = ap.parse_args(argv)
    try:
        import torch  # noqa: F401
        import numpy  # noqa: F401
    except ImportError as e:
        raise SystemExit(f"fedavg.py needs torch and numpy: {e}")
    if a.self_test:
        return self_test()
    if a.cmd != "average":
        ap.error("use 'average' or --self-test")
    members = []
    for m in a.member:
        site, path, n = m.rsplit("=", 2)
        members.append((site, path, int(n)))
    fill = dict(f.split("=", 1) for f in a.fill)
    rec = average(a.base, a.out, members, tuple(x for x in a.non_learned.split(",") if x), fill)
    text = json.dumps(rec, indent=1)
    print(text)
    if a.record:
        with open(a.record, "w") as f:
            f.write(text + "\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
