---
name: bioimageio-models
description: Finds, inspects and downloads models, datasets, applications and notebooks from the BioImage Model Zoo (bioimage.io) over its public HTTP API, and packages, validates and submits new models. Use when a user wants to search the Zoo for a model, a dataset, an application or a notebook, filter by task, modality or framework, read a record's rdf.yaml, its files, a model's test result or score, download weights, or find where the data behind a dataset actually lives, or contribute a trained model: convert model weights to the bioimageio format, create a rdf.yaml manifest, validate a model package, or upload a model to bioimage.io. When the question is about running a model on the user's own images, in-browser or cloud inference, deploying an app or running a worker, load the bioengine skill as well, or instead.
compatibility: Designed for Claude Code, Gemini CLI, or any agentic AI assistant with file system and bash access. Finding, inspecting and downloading models (Part 1) needs only an HTTP client, with no install and no token. Contributing a model (Part 2) requires Python 3.9+ and internet access; to reproduce the BioEngine runtime's own pins when testing locally, use Python 3.10 to 3.12, ideally 3.11.
metadata:
  author: bioimage-io
  version: "1.12"
---

# BioImage Model Zoo — Agent Guide

The **BioImage Model Zoo** (https://bioimage.io) hosts standardized, FAIR AI models for microscopy image analysis, deployed across tools like ilastik, deepImageJ, QuPath, Fiji, and napari.

The Zoo holds four kinds of record, and this skill reaches all of them: **185 models, 65
applications, 50 datasets and 4 notebooks** when these numbers were taken on 2026-12-09. Every
record says which kind it is in its own `type` field, so that is the field to read rather than
guessing from the id or from the page it was found on.

This skill covers two jobs, and what they need from you is very different:

- **Part 1, find and inspect what the Zoo holds.** Search it, filter by task, modality or framework, read a record's metadata, read a model's test result and score, and download files or weights. Models get the most space because they carry the most: datasets and applications have their own section, which is mostly about the one way they differ, namely that their record points at the real thing rather than containing it. This needs **nothing but an HTTP client**: no `pip install`, no token, no `hypha-rpc`. If that is all the user asked for, read Part 1 and stop there.
- **Part 2, contribute a model.** Gather information, build a valid `rdf.yaml` package, validate it, submit it, and **report any issues you encounter along the way** so the Zoo infrastructure keeps improving. This needs Python and a token.

## Which skill you want

| what the user is asking for | where to go |
|---|---|
| find a model, read its metadata, test result or score, download its weights | **Part 1**, below |
| find a dataset or an application, read it, get at the data or the software behind it | **Part 1**, [Datasets, applications and notebooks](#datasets-applications-and-notebooks) |
| contribute a new model, or publish a new version of one | **Part 2**, below |
| run a model on the user's own images, in the browser or on a cloud GPU | the **BioEngine skill** |
| deploy or update a BioEngine app, run a BioEngine worker, manage a deployment | the **BioEngine skill** |

The BioEngine skill is served next to this one, at **https://bioimage.io/skills/bioengine/SKILL.md**. Load it *as well as* this skill when a request mixes the two (find a suitable model, then actually run it on an image), and *instead of* this skill when the request is only about running, serving or deploying. This skill stops at the Zoo's metadata and files: it does not cover inference, GPU workers or app deployment.

> **How to load the linked reference files.** Every `references/...` and `scripts/...` link below resolves to a raw file served from this same site (e.g. `https://bioimage.io/skills/bioimageio-models/references/example-rdf.yaml`). **Always fetch them with raw HTTP** — `curl -sSL <url>` for AI agents, or read directly if you have a local clone of the repo. **Do not use WebFetch / WebSearch** for these links: those tools return an AI-summarised digest that strips the exact YAML fields, SHA256 lines, and code you need to copy verbatim. Treat each reference file as canonical source, not as a webpage.

# Part 1 — Find and inspect what the Zoo holds

## Finding and downloading models

Everything in this section works **without a token** and without installing anything: an HTTP
client is the only requirement. Every call below was run against the live collection before it was
written down, and the numbers are what came back. The searching and downloading readings were taken
on **2026-12-02**; the facet, paging, ordering, weights and test-report readings on **2026-12-09**,
when the collection held **185** published models.

**Read the published version of someone else's model, never a staged one.** The platform will hand
you an unpublished draft without a token, so nothing but this rule stops you. It is set out with
its measurements under [Integrity](#integrity--non-negotiable) in Part 2.

### Searching

One endpoint answers every search:

```bash
BASE=https://hypha.aicell.io/bioimage-io/artifacts/bioimage.io/children

# Free text, models only, newest first, with a count
curl -sS -G "$BASE" \
  --data-urlencode 'filters={"type":"model"}' \
  --data-urlencode 'keywords=nucleus segmentation' \
  --data-urlencode 'stage=false' \
  --data-urlencode 'order_by=created_at>' \
  --data-urlencode 'pagination=true' --data-urlencode 'limit=10'
```

`pagination=true` is what turns the bare list into `{items, total, offset, limit}`. Without it you
get an array and no way to tell a complete answer from a truncated one. The collection held **185**
models when this was written.

**Tags and partner names are keywords, not filters.** This is the one thing that is easy to get
wrong, and it fails loudly rather than quietly:

```bash
# WRONG -> HTTP 500  {"detail":"An unexpected error occurred: Invalid filter key: tags"}
--data-urlencode 'filters={"tags":["cellpose"]}'

# RIGHT: a tag is just a keyword
--data-urlencode 'keywords=cellpose'                 # 16 models

# A partner is a keyword too, matched against the model's links
--data-urlencode 'keywords=ilastik/ilastik'          # 29 models
```

`filters` takes `type` and `manifest.*` fields. Anything else is rejected with that 500.

**Several keywords are ANDed**, comma-separated. Measured, because guessing this wrong silently
returns the wrong set rather than failing:

| keywords | total |
|---|---|
| `cellpose` | 16 |
| `segmentation` | 141 |
| `cellpose,segmentation` | 16 |
| `cellpose,zzzznotathing` | 0 |

If it were OR, the third row would be at least 141 and the fourth would be 16. So build one comma
list from the search text, the tags and the partner, and expect it to narrow. That is exactly what
the website does with its search box and filter chips, so a search run this way and the same search
run on bioimage.io agree.

Two things to note about the results. `stage=false` keeps unpublished drafts out, and you want it:
drafts are listable without a token. And `type` is worth setting, because the collection holds
datasets and applications too. A search for "nucleus segmentation" without it returns
`spicy-cucumber`, which is a training dataset.

### Filtering by task, modality, framework and the other facets

The website's own filter dropdown offers **51 values in 8 categories**, and every one of them is
just a **tag**. There is no separate task, modality or framework field to query: the categories are
a controlled vocabulary over `manifest.tags`, so you filter by passing the value as a keyword.

| category | values |
|---|---|
| `task` | semantic-segmentation, instance-segmentation, object-detection, image-classification, denoising, image-restoration, image-reconstruction, in-silico-labeling |
| `modality` | electron-microscopy, cryo-electron-microscopy, fluorescence-light-microscopy, transmission-light-microscopy, super-resolution-microscopy, x-ray-microscopy, force-microscopy, high-content-imaging, whole-slide-imaging |
| `content` | cells, nuclei, extracellular-vesicles, tissue, plant, mitochondria, vasculature, cell-membrane, brain, whole-organism |
| `dims` | 2d, 3d, 2d-t, 3d-t |
| `framework` | tensorflow, pytorch, tensorflow.js |
| `network` | unet, densenet, resnet, inception, shufflenet |
| `method` | stardist, cellpose, yolo, care, n2v, denoiseg |
| `software` | ilastik, imagej, fiji, imjoy, deepimagej, napari |

A user's own words are not in this vocabulary, so map them onto it before searching: "something to
segment nuclei in EM" is `instance-segmentation` + `nuclei` + `electron-microscopy`.

Values from different categories are comma-separated and AND together:

```bash
BASE=https://hypha.aicell.io/bioimage-io/artifacts/bioimage.io/children

curl -sS -G "$BASE" \
  --data-urlencode 'filters={"type":"model"}' \
  --data-urlencode 'keywords=instance-segmentation,fluorescence-light-microscopy,pytorch' \
  --data-urlencode 'stage=false' \
  --data-urlencode 'pagination=true' --data-urlencode 'limit=100'
```

    instance-segmentation                                         79
    fluorescence-light-microscopy                                 49
    instance-segmentation,fluorescence-light-microscopy           25
    instance-segmentation,fluorescence-light-microscopy,pytorch   23

**Eleven of the 51 values match no model at all**: cryo-electron-microscopy,
super-resolution-microscopy, x-ray-microscopy, force-microscopy, high-content-imaging, 2d-t, 3d-t,
vasculature, tensorflow.js, denoiseg, shufflenet. An empty result from one of those is a real
answer, not a broken query. Offer the user a neighbouring facet rather than retrying.

#### `keywords=` matches text anywhere in the record, so a keyword total is not a tag count

This is the one thing in this section that will mislead you if you skip it, because it fails
quietly and in the direction of returning too much.

| keyword | models carrying it as a TAG (case-insensitive) | keyword total |
|---|---|---|
| `instance-segmentation` | 79 | 79 |
| `fluorescence-light-microscopy` | 49 | 49 |
| `cellpose` | 15 | 16 |
| `unet` | 71 | 124 |
| `pytorch` | 122 | 162 |
| `2d` | 96 | 158 |
| `3d` | 51 | 169 |
| `ilastik` | 10 | 33 |
| `imjoy` | **0** | 46 |

Long hyphenated vocabulary values, which is every `task` and `modality` value, come back exact.
Short and common ones do not, and `imjoy` is on no model's tag list at all while matching 46 of
them. Where the extra hits come from, measured rather than assumed:

- **`manifest.links`, which is a feature.** All 46 `imjoy` hits and 31 of the 33 `ilastik` hits
  match there. When the user wants a model that works in a particular tool, the keyword is the
  right instrument precisely because it reaches links that no tag duplicates.
- **The weights entry's key, also a feature.** 36 of the `pytorch` hits carry no `pytorch` tag but
  genuinely do ship `pytorch_state_dict` weights.
- **`name` and `description`.** 57 and 27 of the `2d` hits respectively.
- **sha256 digests.** `kind-seashell` comes back for `keywords=2d` although its tags are
  `['3d', 'electron-microscopy', 'mitochondria', 'instance-segmentation', 'unet']` and neither its
  name nor its description contains `2d`. The only `2d` in its whole record is inside two sha256
  hashes. **So never search on a two-character keyword.**

**There is no exact tag filter.** All three plausible spellings are refused outright:

    filters={"type":"model","manifest.tags":"2d"}    -> HTTP 500  Invalid filter key: manifest.tags
    filters={"type":"model","manifest.tags":["2d"]}  -> HTTP 500  Invalid filter key: manifest.tags
    filters={"type":"model","tags":"2d"}             -> HTTP 500  Invalid filter key: tags

When you need an exact facet, filter client-side. One request returns every published model's
manifest, so this costs one call rather than 185. **Lower-case the tags as you compare them**, for
the reason just below. (The `python3` here only counts what the one HTTP call already returned, and
uses `json` from the standard library. Nothing in Part 1 needs anything installed.)

```bash
curl -sS -G https://hypha.aicell.io/bioimage-io/artifacts/bioimage.io/children \
  --data-urlencode 'filters={"type":"model"}' --data-urlencode 'stage=false' \
  --data-urlencode 'pagination=true' --data-urlencode 'limit=500' \
| python3 -c 'import json,sys; d=json.load(sys.stdin); print(sum(1 for i in d["items"] if "2d" in [str(t).lower() for t in (i["manifest"].get("tags") or [])]))'
# -> 96.  Drop the .lower() and the very same command answers 84.
```

**Tags are stored as the contributor typed them, and nothing normalises them.** The `2d` facet is
spelled `2d` on 84 models and `2D` on 12. Across the 185 models, 33 distinct tag spellings are not
already lower-case, 90 occurrences in all, among them `UNet`, `Cellpose`, `Plants`, and
`Instance segmentation` with a space where the vocabulary uses a hyphen. The table above is
therefore a convention the website offers, not a constraint the collection enforces, so expect
off-vocabulary spellings and do not treat a local count as complete.

The server side is kinder: `keywords=` is case-insensitive, so `2d` and `2D` both return 158, and
`unet` and `UNet` both return 124. Hold on to that asymmetry. **Use a keyword for recall and a
local filter for precision**, and when precision is what you need, normalise case first.

The local filter is also the only honest way to answer "how many models can I run in PyTorch":
the `pytorch` **tag** is on 122 models, while the `pytorch_state_dict` **weights key** is on 137.

### Paging, and the default limit that silently truncates

`limit` defaults to **100**. Omitting it on a 185-model collection returns 100 items and a `total`
of 185, with no error and no flag of any kind:

    limit omitted   returned 100   total 185      <- silently short
    limit=500       returned 185   total 185
    limit=1000      returned 185   total 185

`limit` is echoed back in the response exactly as you sent it, so it never tells you it capped
anything. **Compare `len(items)` against `total` on every search**, which is the real reason
`pagination=true` matters. To walk a collection larger than one page, move `offset`:

```bash
curl -sS -G "$BASE" --data-urlencode 'filters={"type":"model"}' \
  --data-urlencode 'stage=false' --data-urlencode 'pagination=true' \
  --data-urlencode 'limit=100' --data-urlencode 'offset=100'
```

    offset=0   limit=100  -> 100 items, first affable-shark, last fearless-deer
    offset=100 limit=100  ->  85 items, first good-microbe,  last discreet-angelfish
    union 185 of 185, 0 duplicates

### Ordering, and the sort that is silently ignored

`order_by` takes a field name with a trailing `>` for descending or `<` for ascending.
`download_count>` and `view_count>` both work, and they are what answers "what is popular".

**`order_by=score>` does nothing at all.** The score is not stored on the model artifact, and an
unsupported `order_by` key is not rejected: it falls back to the default order and still answers
200. The control that establishes this is a deliberately nonsensical key:

    order_by=created_at>      first five: discreet-angelfish, determined-bat, generous-lobster, ...
    order_by=score>           first five: IDENTICAL to created_at>
    order_by=zzznotafield>    first five: IDENTICAL to created_at>      <- the control
    order_by=download_count>  first five: famous-fish, happy-elephant, ...   (genuinely different)

All four returned HTTP 200 with `total` 185, so **a 200 here is not evidence that your sort
happened**. To rank by score, read the reports collection as shown below.

### Downloading

```bash
A=https://hypha.aicell.io/bioimage-io/artifacts/affable-shark

curl -sS "$A"                      # the record: manifest, versions, permissions
curl -sS "$A/files/"               # what is in it
curl -sSL -o rdf.yaml "$A/files/rdf.yaml"
curl -sSL -o model.zip "$A/create-zip-file"
```

**Ask for one file unless you genuinely need all of them.** `affable-shark` has 29 files, its
`rdf.yaml` is 4,656 bytes, and `create-zip-file` returns **620 MB**. If you are reading metadata,
checking a licence or looking at the documentation, fetch that file.

**A named version, and the two numbers that are not the same thing.** The record carries both:

```
versions:         ['v0']     <- the artifact's versions, what ?version= accepts
manifest.version: 1.2        <- the author's own release number, NOT addressable
```

Append `?version=v0` to a file or to `create-zip-file` to pin one. Leave it off for the latest
published version. Asking for one that does not exist fails plainly rather than falling back:

```
curl "$A/files/rdf.yaml?version=v999"
-> HTTP 500  {"detail":"Internal server error: Artifact version 'v999' does not exist."}
```

Do not pass `1.2` to `?version=`. It is not a version name and you will get that error, which
reads as if the model were missing. See "Two version numbers, and which one moves" below.

### Downloading just the weights

`rdf.yaml` names the weight file for each format the model ships, as a path relative to the model:

Print the whole `weights:` block as a range, from that key to the next top-level key. **Do not use
a fixed `grep -A<n>`**: the blocks are deep enough that any count you pick from one model silently
truncates on another. On `affable-shark`, `grep -A12 '^weights:'` stops inside the first format's
`kwargs` and never reaches the second format at all.

```bash
curl -sS https://hypha.aicell.io/bioimage-io/artifacts/affable-shark/files/rdf.yaml \
| sed -n '/^weights:/,/^[a-z]/p'
```

    weights:
      pytorch_state_dict:
        source: weights.pt
        sha256: 608f52cd7f5119f7a7b8272395b0c169714e8be34536eaf159820f72a1d6a5b7
        architecture:
          source: unet.py
          sha256: 7f5b15948e8e2c91f78dcff34fbf30af517073e91ba487f3edb982b948d099b3
          callable: UNet2d
          kwargs:
            depth: 4
            final_activation: Sigmoid
            gain: 2
            in_channels: 1
            initial_features: 64
            out_channels: 2
            postprocessing:
            return_side_outputs: false
        pytorch_version: '1.13'
      torchscript:
        source: weights-torchscript.pt
        sha256: 8410950508655a300793b389c815dc30b1334062fc1dadb1e15e55a93cbb99a0
        parent: pytorch_state_dict
        pytorch_version: '1.13'
    config:

That is the command's real output, pasted whole. The last line is the next top-level key, which is
where the range ends and is not part of the weights.

Each format is a block, not a single line. `source` is the weight file, and for
`pytorch_state_dict` the nested `architecture` block names the Python file (`unet.py`), its own
`sha256`, and the class (`UNet2d`) needed to load it, so that format is **two** files rather than
one. `torchscript` is self-contained and carries `parent: pytorch_state_dict` to say what it was
converted from, which is why it is the easier one to consume.

Then fetch that one file. **Every size is in the directory listing, so one request tells you what
a download will cost** before you start it:

```bash
curl -sS https://hypha.aicell.io/bioimage-io/artifacts/affable-shark/files/
```

    {"type":"file","name":"weights.pt",            "size":115785997, "last_modified":...}
    {"type":"file","name":"weights-torchscript.pt","size":115899173, ...}
    {"type":"file","name":"rdf.yaml",              "size":4656,      ...}
    {"type":"directory","name":"new-dir"}

The listing covers **one level at a time**. `affable-shark` shows 12 entries, 11 files and 1
directory, and recursing into that directory brings the real total to the 29 files mentioned
above. Its top-level files sum to 222 MiB, against 620 MB for the whole `create-zip-file`.

A ranged request reports a size without pulling the body, which is useful when you already know
the file name:

    curl -sS -r 0-0 -D - -o /dev/null .../files/weights.pt
    -> HTTP 206    content-range: bytes 0-0/115785997

That header comes back **lower-case** as `content-range`. A case-sensitive read of `Content-Range`
finds nothing and makes the 206 look like an empty answer.

### A model's test result and score

Every published model is tested on the BioEngine GPU runtime, and the result is a **separate
artifact** in the `bioimage-io/test-reports` collection, addressed by the model's own alias. Two
routes, carrying different things:

```bash
M=affable-shark
R=https://hypha.aicell.io/bioimage-io/artifacts/test-report-$M

curl -sS "$R"                                                   # the score
curl -sS "$R/files/published/test_report.json?use_proxy=true"    # the full result
```

Coverage, measured over **every one of the 185 published models**: both routes answered HTTP 200
for all 185, and all 185 scores were numeric. So there is no 404 class to work around on a
published model today. A model that has never been tested still has no report, so branch on the
response rather than assuming one exists.

**The score is on the artifact; the detail is in the file; neither contains the other.**

    GET /test-report-affable-shark             manifest.score = 7.536585365853659
    GET .../files/published/test_report.json   status = "passed"
                                               metadata_completeness = 0.5365853658536586
                                               (no `score` key at all)

The score is additive, so the two reads cross-check each other:

    score = 1 x (valid format) + 2 x (inference runs) + 4 x (tests pass) + metadata_completeness
    7.5366 = 1 + 2 + 4 + 0.5366            <- affable-shark, both terms read above

The reachable integer parts are therefore 0, 1, 3, 5 and 7, and a score in the sevens is the top
band. **Decode by range, never with a bit mask**: `metadata_completeness` can be a full 1.0 and
carry into the integer part. For what the three terms mean and how a contributor raises them, see
[How models are scored and ranked](#how-models-are-scored-and-ranked-on-bioimageio) in Part 2.

**Test for a key before reading it.** Of the 185 detail files, every one readable, 180 carry the
same 17 keys, 3 add `gpu_memory`, `lively-shark` has no `replica_accelerator`, and `naked-microbe`
is missing `inference_check`, `metadata_completeness`, `report_is_trustworthy`,
`replica_accelerator` and `version` outright. Re-measured 2026-12-10 over all 185.

That counts which keys are *present*, over published models. How often the
`metadata_completeness` in this file agrees with the score, counted over every readable report
instead, is in [How to read the score](#how-to-read-the-score) below and only there.

**To rank models by score, read the reports collection once** rather than one request per model:

```bash
curl -sS -G https://hypha.aicell.io/bioimage-io/artifacts/test-reports/children \
  --data-urlencode 'stage=false' --data-urlencode 'pagination=true' \
  --data-urlencode 'limit=500'
```

    total 198, items 198, of which 189 carry a numeric manifest.score
    highest: test-report-powerful-fish 7.7586, test-report-thoughtful-turtle 7.7586,
             test-report-hiding-blowfish 7.7528

That is 198 reports against 185 published models, so a few reports outlive the model they describe.
Join the two collections on the alias instead of assuming they line up.

**Build the report URL from the MODEL's alias, never from the report's own `manifest.id`.** That
field holds the model id, which for older models is a DOI path
(`10.5281/zenodo.5874741/5874742`) and for some is already prefixed (`test-report-frank-frog`).
Interpolating it yields `test-report-10.5281/zenodo...`, which addresses nothing, and the malformed
URL fails the same way a timeout does, so it reads as a server problem rather than as your bug.

### Which models are mine: see Part 2, it needs a token

Listing the models that belong to a particular account is the one inspection task that cannot be
done over the public HTTP API: it needs `HYPHA_TOKEN` and the `hypha_rpc` Python client. So it sits
in Part 2, under [Which models are mine](#which-models-are-mine). Everything else in Part 1 stays
on the public API, with no install and no token.

## Datasets, applications and notebooks

The Zoo is not only models. The same endpoint, the same `filters={"type":...}` argument and the
same `keywords` search reach every kind, so nothing in this section is a new API. What *is*
different is where the actual thing lives, and that is where an agent gets it wrong.

Counted on **2026-12-09**, published records only:

| `type` | how many |
|---|---|
| `model` | 185 |
| `application` | 65 |
| `dataset` | 50 |
| `notebook` | 4 |
| the collection with no `type` filter at all | **305** |

Those four add up to 304. The 305th is a single record of type `tracking`. So do not compute one
count by subtracting the others, and do not assume a record you fetched is one of the four kinds
you expected.

### Telling what kind a record is

Two fields carry it, and on every record checked they agreed:

```bash
curl -sS https://hypha.aicell.io/bioimage-io/artifacts/bitter-cookie \
| python3 -c 'import json,sys; d=json.load(sys.stdin); print(d["type"], d["manifest"]["type"])'
```

    dataset dataset

Read `type`. Do not infer the kind from the id, the tags or the page you found it on.

### Searching them

Identical to searching models. Swap the type:

```bash
BASE=https://hypha.aicell.io/bioimage-io/artifacts/bioimage.io/children

curl -sS -G "$BASE" \
  --data-urlencode 'filters={"type":"dataset"}' \
  --data-urlencode 'keywords=electron' \
  --data-urlencode 'stage=false' \
  --data-urlencode 'pagination=true' --data-urlencode 'limit=5' \
| python3 -c 'import json,sys
d = json.load(sys.stdin)
print(d["total"])
for i in d["items"]:
    print(i["alias"], "|", i["manifest"]["name"])'
```

    8
    zingy-mango | Platynereis EM Traning Data
    tempting-pizza | ISBI Challenge: Segmentation of neuronal structures in EM stacks
    gourmet-bacon | Segmented anisotropic ssTEM dataset of neural tissue
    crunchy-cookie | CREMI: MICCAI Challenge on Circuit Reconstruction from Electron Microscopy Images
    buttery-sandwich | MitoEM Challenge: Large-scale 3D Mitochondria Instance Segmentation

`keywords=segmentation` with `"type":"application"` answers **19**.

**Tags are keywords here too.** The filter key that does not exist for models does not exist for
any other kind either, and it fails as a 500 rather than as an empty result:

```
filters={"type":"application","manifest.tags":"segmentation"}
-> {"detail":"An unexpected error occurred: Invalid filter key: manifest.tags"}
filters={"type":"application","tags":"segmentation"}
-> {"detail":"An unexpected error occurred: Invalid filter key: tags"}
```

### A dataset record is a POINTER, not the data

This is the one thing to take away. A dataset artifact holds its metadata and its cover images.
It does not hold the dataset. Across all 50 published datasets, the `file_count` field reads 4
for 35 of them and never more than 8.

**`file_count` is not a count of files, so do not branch on it.** It reads **0** for 4 datasets
(`luscious-tomato`, `delectable-eggplant`, `bountiful-paella`, `splendid-falafel`) and for 13
applications, and those records are not empty: `luscious-tomato/files/` lists `default.png`
(83,890 bytes) and `rdf.yaml` (1,730), and its zip is 85,868 bytes. Count with `/files/` when the
number matters.

`bitter-cookie` (SNEMI3D) is typical. Its files are `rdf.yaml`, `SNEMI3D.md`, two covers and
their thumbnails, and an animation, and `create-zip-file` returns 13,757,111 bytes of exactly
that. The data itself is at `https://zenodo.org/records/7142003`, which is the record's `source`.

So **the route to the data is a field in the manifest**, and which field it is varies:

| kind | `source` only | `download_url` only | both | neither |
|---|---|---|---|---|
| dataset (50) | 24 | 23 | 3 | 0 |
| application (65) | 15 | 42 | 5 | 3 |

Read **both**. An agent that reads only `source` has no route at all for 23 of 50 datasets and
42 of 65 applications. The three applications with neither are the partner software entries
`icy:icy`, `fiji:Fiji` and `biapy:biapy`, whose home page is in `documentation` or `git_repo`.

```bash
curl -sS https://hypha.aicell.io/bioimage-io/artifacts/bioimage.io/children \
  -G --data-urlencode 'filters={"type":"dataset"}' \
     --data-urlencode 'stage=false' --data-urlencode 'pagination=true' \
     --data-urlencode 'limit=50' \
| python3 -c '
import json,sys
for i in json.load(sys.stdin)["items"]:
    m = i["manifest"]
    print(i["alias"], m.get("source") or m.get("download_url") or "NO POINTER")'
```

    zingy-mango https://doi.org/10.5281/zenodo.3675220
    tempting-pizza https://oc.embl.de/index.php/s/sXJzYVK0xEgowOz/download
    velvety-paella https://zenodo.org/record/5551112
    tangible-pepper https://zenodo.org/record/4665863
    sweet-doughnut https://doi.org/10.5281/zenodo.3748967
    sweet-pineapple https://zenodo.org/record/1175282#.Ynpj81xBwUG
    ... 50 lines, 0 of them NO POINTER

The 27 dataset `source` values that are URLs point at **15 different hosts**: zenodo.org for 8
of them, osf.io for 4, doi.org and github.com for 2 each, then one each for a grand-challenge
site, an EMBL share, Kaggle, EBI and others. There is no single download recipe, and a hardcoded
Zenodo parser covers less than a third of the collection.

### Opening one: address it by `alias`, because a record has three different ids

**`id` is not the thing you put in a URL.** A listed record carries three identifiers and only
one of them addresses it. For the application `imjoy:vizarr`:

| field | value | `GET /artifacts/<value>` |
|---|---|---|
| `alias` | `imjoy:vizarr` | **200** |
| `id` | `bioimage-io/imjoy:vizarr` | 404 |
| `manifest.id` | `imjoy/vizarr` | 404 |
| the nickname alone | `vizarr` | 404 |

So read `alias`, or take the part of `id` after `bioimage-io/`. This is why every example in this
section prints `i["alias"]`. `manifest.id` is the trap: it looks like an id, it is the one an
agent reaches for when the record is already in hand, and it addresses nothing. The model section
above is not an exception, it just does not show the difference: `affable-shark` happens to be
both the alias and the whole of the id after the prefix.

Models and datasets use the memorable nickname alone. **15 of the 65 applications instead carry a
`<partner>:<name>` alias**: `imjoy:vizarr`, `imjoy:ImageJ.JS`, `ilastik:mws-segmentation`,
`icy:icy`, `fiji:Fiji`, `hpa:HPA-Classification`, `dl4miceverywhere:DL4MicEverywhere` and more.
Measured: **0 of 50 datasets and 0 of 185 models** have a colon. The colon is part of the alias,
not a separator to strip: `vizarr` and `Fiji` on their own both 404.

### Reading and downloading its files

The [Downloading](#downloading) recipe above works unchanged for every kind. Address the record by
its alias:

```bash
A=https://hypha.aicell.io/bioimage-io/artifacts/imjoy:vizarr

curl -sS "$A"                      # the record
curl -sS "$A/files/"               # what is in it
curl -sSL "$A/files/rdf.yaml"      # one file
curl -sSL -o app.zip "$A/create-zip-file"
```

The second of those, verbatim:

    [{"type":"file","name":"docs","size":6194,"last_modified":1773251739.613},{"type":"file","name":"rdf.yaml","size":1324,"last_modified":1773251739.793}]

So two files, and the zip of the whole record is 7,752 bytes.

A dataset answers the same way. `bitter-cookie/files/` lists 8 entries, and its `create-zip-file`
is 13,757,111 bytes. Remember what that zip contains: the record, not the dataset.

### Application manifests are the least uniform of the three

Three application records sampled on 2026-12-09 disagreed about which keys even exist.
`assertive-hiking-boot` has an `icon` and a relative `source` and no `license`, `download_url` or
`git_repo`. `whimsical-helmet` and `vibrant-scarf` have `download_url`, `git_repo`, `license` and
`links`, and no `source`.

Present on all three, and safe to read: `name`, `type`, `id`, `tags`, `description`, `authors`,
`covers`, `documentation`, `version`, `format_version`, `badges`, `cite`, `config`, `maintainers`.
Everything else is `.get()`, not `[...]`.

### Notebooks: four of them, and all four are the same thing

`filters={"type":"notebook"}` answers **4**: `silken-briefs`, `flexible-sandal`,
`breezy-handbag` and `invigorating-lab-coat`, which are 2D and 3D UNet training notebooks. All
four carry a `source` that is a `raw.githubusercontent.com` URL into `constantinpape/torch-em`,
all four have `download_url: None`, and their `file_count` is 4 or 5, so the same pointer rule
applies: the notebook lives on GitHub and the record describes it.

There is not enough here to generalise from. Treat a notebook record as a dataset-shaped record
with a `source` and check the field rather than assuming this stays true as the collection grows.

### What you cannot do here

Datasets and applications have **no test report and no score**. Those belong to models and come
from running the model, so the report section above applies to `type: model` only.

The two ways of asking fail differently, and the difference matters because one of them looks like
an outage:

```
GET https://hypha.aicell.io/bioimage-io/artifacts/test-report-bitter-cookie
-> HTTP 404  {"detail":"Artifact not found"}

GET https://hypha.aicell.io/bioimage-io/artifacts/test-reports/children?keywords=bitter-cookie&pagination=true
-> HTTP 200  {"items":[],"total":0,"offset":0,"limit":100}
```

The direct fetch the model section teaches returns a **404**, and that 404 is the expected answer
for a non-model rather than a sign something is wrong. Only the search returns an empty list. Use
the search when the question is "is there a report", and do not retry the 404.

**Running an application is not this skill.** A record of type `application` describes a piece of
software or an ImJoy plugin; launching it, serving it or deploying it is the
[BioEngine skill](https://bioimage.io/skills/bioengine/SKILL.md). Part 1 stops at the record and
its files.

---

# Part 2 — Contribute a model

## Integrity — non-negotiable

**The goal is a genuinely useful, reliable model that the bioimage-analysis community will download, trust, and keep using** — not a green checkmark. Every rule below exists to serve that goal, and shortcutting a rule quietly destroys the very thing that makes a submission worth publishing. Read the *why*, not just the *don't*: these are the reasons a careful uploader wants to follow the guidelines, and violating any of them also wastes reviewer time and gets the model rejected.

- **Never fabricate, copy, edit, or hand-pick test tensors to force validation to pass.** `test_output.npy` must be the genuine result of running the declared preprocessing → declared weights → declared postprocessing on `test_input.npy`. If that pipeline errors, fix the model or the RDF and report the error — do **not** paste the expected output in by hand.
- **Never write architecture / `forward()` code that special-cases the test input.** Detecting the sample/test tensor (by shape, hash, or value) and returning a stored output — or any input-conditional shortcut that isn't part of the real computation — is cheating, full stop. The dynamic reproducibility test compares only the **single declared `(test_input, test_output)` pair** at a loose tolerance (`rtol = atol = 1e-3`), so it *cannot* tell a real model apart from one that merely memorised that one pair. **Passing the test is necessary, not sufficient.** Curators inspect the architecture and will reject models that don't genuinely compute their output.

  *Why the reproducibility test matters:* it is the community's guarantee that the model produces the **same, correct result** when someone else runs it on their own machine. That reproducibility is exactly what lets a researcher rely on the model's output in their analysis. A faked test buys nothing real — it may go green, but the underlying model is broken, so the first user who runs it on their own data gets nonsense, notices immediately, and never trusts that model (or, by extension, the Zoo) again. Honest testing is how you earn a model that people actually adopt; faking it produces a model that is used once and abandoned.

- **Never smuggle dependencies into the package.** Do not vendor an entire library, a wheel, a git checkout, or a base64/zip-encoded blob into the package and decode-and-import it at runtime. If the model needs packages outside the shared BioEngine runtime, use a *sanctioned* path — export to TorchScript/ONNX (fully servable), or declare a conda environment file via the weights entry's `dependencies` field (test-only). Both are covered in [architecture-rules.md](https://bioimage.io/skills/bioimageio-models/references/architecture-rules.md). **Do not bundle a library into the package to make the model look standard-runtime compatible and lift its browse score** (see "How models are scored and ranked" above). A smuggled dependency games the ranking without making the model genuinely servable, and it breaks the moment it lands on a different machine. If the missing dependency is broadly useful and you believe it should just be part of the shared runtime, request that instead: search the open issues first, then open one if needed at https://github.com/bioimage-io/bioimage.io/issues describing the package and why it belongs in the runtime. Expanding the sanctioned runtime lifts every model that needs that package; vendoring a private copy helps none of them.

  *Why bundling a library breaks the model:* it may run in the exact environment you built it in, but a published model's whole point is to run **elsewhere** — on a user's laptop, a different OS/CPU/GPU, a cluster. A hard-coded, encoded copy of a library is frozen to your machine: it can fail to import on a different platform, and it silently drifts out of sync when the *real* dependencies (torch, numpy, the framework) are upgraded around it, so the model that "passed" quietly stops working. Declaring dependencies the sanctioned way lets them resolve and update correctly wherever the model lands — that portability is what makes a model *reusable* instead of a one-machine curiosity.

- **Reference large public weights by URL, don't duplicate them.** When the real trained weights are already published at a stable upstream location (HuggingFace, Zenodo), point the weights `source` at the direct file URL with its `sha256` rather than copying the bytes into the package (see Phase 2). This keeps provenance clear, keeps the package small, and ties the model to the canonical, maintained weights.
- **Never read a staged version of a model that is not yours.** A staged version is an unpublished draft: its author is still working on it, and the published record is the one the community has agreed to stand behind. Downloading, testing, citing or quoting someone else's model always uses the **published** read. The stage argument belongs to your own submission, where it is the entire point of Phases 5 and 6, and to a model the user you are working for owns.

  *Why this is a rule about conduct and not a permission the platform applies:* **nothing stops you.** Measured against the live collection with no token at all, on a published model the caller does not own. `humorous-crab` is used throughout because it **carried a draft when this was measured on 2026-11-30**, which is what made the comparison visible. It no longer does: that draft was published later the same day, so re-running the reads below now returns the same thing each time. The readings are kept because the DIFFERENCE between the two routes is the point, and that does not change; the numbers are a snapshot, not a current fact about this model.

  ```
  # read 2026-11-30, while this model still had a draft; see the note above
  GET /bioimage-io/artifacts/humorous-crab                 -> 200  manifest.version 1.3    staging null
  GET /bioimage-io/artifacts/humorous-crab?version=stage   -> 200  manifest.version '1.2'  staging non-null   <- the DRAFT
  GET /bioimage-io/artifacts/humorous-crab?stage=true      -> 200  manifest.version 1.3    staging null
  ```

  Three things to take from that. The draft is handed to anyone who asks, so this skill is the only thing enforcing the rule. `?version=stage` is the argument that selects it, and on **this** route `?stage=true` is ignored and returns the published record. And the two reads differ in the manifest version and in `staging` (plus `view_count`), so the record itself does say which one you are holding, as long as you read the right field.

  **The file route does not agree with the metadata route about `stage=true`.** There, both arguments select the draft, which is why a stage argument you did not mean to send can change the bytes you download even where it did not change the record you read:

  ```
  # read 2026-11-30, while this model still had a draft
  GET .../humorous-crab/files/                -> cover_em.png last_modified 1787398631.56   (published)
  GET .../humorous-crab/files/?version=stage  -> cover_em.png last_modified 1796056264.54   (draft)
  GET .../humorous-crab/files/?stage=true     -> cover_em.png last_modified 1796056264.54   (draft)
  ```

  **How to tell which one you are holding:** the `staging` key is present in **every** response. What differs is its value: `null` on a published read, a list of pending paths on a staged one. Test for non-null, never for the key being there, or every published read looks staged to you.

  The equivalent through the Python API: `read(artifact_id=...)` is the published version, `read(artifact_id=..., version="stage")` is the draft, and `list(parent_id=..., stage=True)` lists staged children. Measured with no token: 28 staged drafts were listable, all 28 manifests readable, and a staged weight file served a ranged request.

- **A clean package is ~5–9 files** — exactly what `rdf.yaml` references, nothing more. If `generated/` is much larger, something is being bundled that shouldn't be.

In short: the checks are proxies for real qualities users depend on — **reproducibility, portability, and honest provenance**. Optimise for those and the checks pass naturally; optimise for the checks alone and you ship a model that fails the people it was meant to help.

### How models are scored and ranked on bioimage.io

The public model grid on bioimage.io is ordered by a **score** the BioEngine test computes for every model, so the qualities below directly control how far up the browse list a model appears. They are listed in descending weight — put your effort in this order:

1. **Reproducibility (weighted highest).** The model actually runs on the BioEngine GPU runtime and its declared `(test_input, test_output)` pair reproduces. Going from a merely `valid-format` result to a passing test is the single biggest jump in the score, worth twice as much as getting inference to pass. Both are worth more than any amount of metadata: see [Step 6c](#step-6c--after-the-model-is-published-re-test-it-and-read-its-score) for the measured weights and for how to read the number off a published model.
2. **Standard-runtime compatibility.** The model can be *served* on the shared BioEngine runtime via `infer()` — i.e. a TorchScript/ONNX export, or a `pytorch_state_dict` whose architecture imports only the fixed runtime packages. Test-only models that require a custom conda environment (`dependencies: environment.yaml`) still validate and can be published, but they cannot be served on the shared runtime, so they rank below servable models.
3. **Metadata completeness (0..1).** Authors, license, documentation, tags, covers, citations, and the other RDF fields filled in with real information.

> **Do not chase a completeness of 1.0: it is not reachable, and for a single-weight-format model roughly 0.5 is the ceiling.** `bioimageio.spec` computes it as `len(given_keys) / len(full_keys)` over a full dump of the schema (`_internal/common_nodes.py:_get_metadata_completeness`). The denominator therefore contains one slot for *every* weight format (`pytorch_state_dict`, `onnx`, `torchscript`, `keras_hdf5`, `keras_v3`, `tensorflow_js`, `tensorflow_saved_model_bundle`) plus fields assigned at upload rather than by you (`parent`, `id`, `id_emoji`, `version`, `uploader`). A model that ships one weight format is counted as missing the other six. One contributor filled in every meaningful `config.bioimageio.*` field (modality, task, training data, bias and limitations, parameter count, out-of-scope use) and moved the number from 0.262 to 0.476. That is a good score. Fill the fields because the next reader needs them, not to move this number, and **never add a redundant converted weight format purely to raise it**.

Raise all three **honestly** (see the integrity rules above). The score is a proxy for "will this model be useful and trustworthy to the next person" — gaming it produces a model that ranks high but disappoints its first real user.

## Full Process Overview

```
1. Gather info  →  2. Build package  →  3. Static validate  →  4. Dynamic test
→  5. Submit  →  6. Remote validate  →  7. Audit & report improvements
```

Work through each phase in order. When a step fails, fix and retry before proceeding. Keep a running log of every error, workaround, and friction point — you will need this for Phase 7.

---

## Phase 1 — Gather Information

Start by exploring what the user provides: GitHub repo, HuggingFace URL, Zenodo record, local files, or just a description. Extract as much as possible automatically before asking.

**Checklist (gather or ask):**

```
Required:
[ ] Weight file(s) — .pt, .pth, .onnx, .h5, .pb, .zip — path, URL, or HuggingFace model ID
[ ] Model architecture code — for pytorch_state_dict (the Python class)
[ ] Input tensor: shape, dtype, axes, channel names, expected value range
[ ] Output tensor: shape, dtype, axes, channel names, value range
[ ] Preprocessing — prefer adaptable normalization (`zero_mean_unit_variance`, `scale_range`) over fixed values when compatible with the model; verify whether any upstream pipeline already applies it
[ ] Postprocessing — `sigmoid`, `softmax`, `none`, or a custom callable (Cellpose flow dynamics, StarDist NMS, custom decoders → see [references/custom-processing.md](https://bioimage.io/skills/bioimageio-models/references/custom-processing.md)); `softmax` **is** a built-in op on the 0.5 spec line (`id: softmax`, `kwargs: {axis: channel}`) — only `format_version: 0.4.x` lacks it, and there it has to live in `forward()`
[ ] Representative example image(s) for test/sample/cover use — search the source repo/model card/dataset links first, then ask the user if needed
[ ] Model name — specific, human-readable (e.g. "cFOS Segmentation 2D UNet - Mouse Hippocampus")
[ ] Description — 2-4 sentences: what it does, modality, organism/tissue, training data
[ ] License — SPDX identifier (e.g. `MIT`, `CC-BY-4.0`, `CC0-1.0`, `Apache-2.0`, `GPL-3.0`), or a custom license file descriptor for spec >= 0.5.11
[ ] Author name(s)

Optional but strongly recommended:
[ ] Author ORCID, GitHub username, affiliation
[ ] `packaged_by` person(s), especially when packagers differ from model authors
[ ] Citation DOI or URL (paper)
[ ] Tags (modality, task, architecture, framework, organism)
[ ] Git repository URL
[ ] Documentation / README
[ ] Cover image (PNG/JPG, ~2:1 aspect ratio, <500KB) and sample tensors derived from real example data where possible
[ ] Hypha token for submission (ask at submission time; never store or log)
```

**If example images are not provided:** search the model card, source repository, linked dataset, or paper assets for a permissive representative image; otherwise ask the user. Generate a random/synthetic tensor only as a last resort, and say so in the packaging log.
**If cover image not provided:** create a cover from the representative input/output/sample tensors — the spec accepts both `~2:1` (a horizontal input-then-output panel) and `1:1` (a square with input in one corner and prediction in the diagonally-opposite corner separated by a thin line). Matplotlib handles either. Avoid contact sheets, text-heavy previews, unrelated decorative imagery, and multiple cover drafts.

**Downloading from HuggingFace:**
```bash
pip install -q huggingface_hub
python -c "
from huggingface_hub import hf_hub_download, list_repo_files
files = list(list_repo_files('OWNER/REPO'))
print('\\n'.join(files))
"
# Download specific file:
python -c "
from huggingface_hub import hf_hub_download
path = hf_hub_download(repo_id='OWNER/REPO', filename='weights.onnx')
print(path)
"
```

**Downloading from Zenodo:**
```bash
# Files are at: https://zenodo.org/records/RECORD_ID/files/FILENAME
curl -L "https://zenodo.org/records/RECORD_ID/files/FILENAME" -o FILENAME
```

---

## Phase 2 — Build the Package

### Pick the primary weight format first

Every package has exactly one primary weight format. Decide before you copy anything — `rdf.yaml` is the source of truth for what belongs in the upload, and the primary format determines whether an architecture `.py` needs to travel with the weights.

> **Runtimes: pick one framework, all are supported.** `bioimageio.core` (and the BioEngine model runner's universal runtime) support **PyTorch (`pytorch_state_dict`), TorchScript, ONNX, and TensorFlow/Keras (`tensorflow_saved_model_bundle`, `keras_hdf5`, `keras_v3`)** — all backends are installed side by side. A model must declare **at least one** weight format; it does **not** need to provide all of them. `bioimageio test` runs *every* format present, so extra formats mean extra checks, not required ones. Match your format to how the model was trained/exported; only `tensorflow_js` is unsupported for testing.

- **`pytorch_state_dict` — preferred when the architecture can be shared cleanly.** Most transparent: reviewers and downstream users can inspect both the architecture (`.py`) and the trained weights (`.pt`). Requires a self-contained architecture file — see [architecture-rules.md](https://bioimage.io/skills/bioimageio-models/references/architecture-rules.md) for the fixed BioEngine runtime constraints. Add ONNX or TorchScript as **secondary** formats with `parent: pytorch_state_dict` to broaden backend coverage without re-declaring the model.
- **`torchscript` or `onnx` — embedded graph, no `.py`.** The architecture is baked into the weight file. Do **not** ship an architecture `.py` alongside these formats; it will be ignored at best and become stale at worst. Use when the architecture is proprietary, too complex to rewrite portably, or already exported by upstream.
- **Source checkpoints stay outside the package.** A `checkpoint.pth`, HuggingFace snapshot, or Zenodo record you started from is *provenance* — cite it in `cite:` or `training_data:`, don't copy it into `generated/`. The only weight files that belong in the package are the ones `rdf.yaml` actually references.
- **A weights `source` may be a remote URL, not just a local file.** `bioimageio.core` fetches the `source` and verifies its `sha256` whether it is a package-relative path or an `https://…` URL. For large **public foundation-model weights** (e.g. Cellpose-SAM checkpoints on HuggingFace), point `source` at the **direct download URL** with the declared `sha256` instead of duplicating the bytes into the package:
  ```yaml
  weights:
    pytorch_state_dict:
      source: https://huggingface.co/OWNER/REPO/resolve/main/checkpoint.pt   # direct file, not a /tree/ page
      sha256: <checkpoint-sha256>
  ```
  Use a `resolve/main/<file>` (or Zenodo `records/<id>/files/<file>`) direct link — a `/tree/` or landing page is not downloadable. For **gated** HuggingFace weights, the BioEngine model runner injects an `HF_READ_TOKEN` when localizing the file, so a gated `resolve/` URL works remotely; locally you must be logged in to fetch it.

### Build steps

> **Note:** Resolve helper scripts relative to the directory containing this `SKILL.md`. In examples below, set `SKILL_DIR` to that directory.

```bash
mkdir -p model_package/generated
SKILL_DIR=/path/to/bioimageio-models  # directory containing this SKILL.md
printf 'generated/\n' >> model_package/.gitignore
```

1. Create a package source folder for hand-written files (`build_package.py`, architecture source, notes) and a dedicated generated package folder such as `generated/`. Add `generated/` to `.gitignore` when the work sits in a repository.
2. **Only files that `rdf.yaml` will reference belong in `generated/`.** A clean package is usually 5–9 files; if `generated/` grows past that, something is being packaged that shouldn't be.

   Keep:
   - `rdf.yaml` and `README.md`
   - The active weight file per declared format (e.g. `weights.pt` for `pytorch_state_dict`, `weights.onnx` for ONNX)
   - Architecture `.py` — **only** for `pytorch_state_dict`
   - `test_input.npy` and `test_output.npy`
   - One cover image
   - Custom license file when the license isn't SPDX-listed
   - Custom pre/postprocessing `.py` sources declared in `rdf.yaml`

   Drop:
   - Source checkpoints (`checkpoint.pth`, HF snapshots, Zenodo tarballs) — provenance goes in `cite:` / `training_data:`
   - Alternate cover drafts, source TIFFs, ground-truth references, training/validation datasets
   - Validation plots, metrics JSON, TensorBoard logs, notebooks, Fiji macros
   - `build_package.py`, helper scripts, `.gitignore`, packaging notes
   - Anything produced by Phases 5–7 (Hypha upload scripts, tokens, remote-test reports, issue drafts)

3. Copy or download the primary weight file into `generated/`. If a native `pytorch_state_dict` is available, use it as the canonical format and add ONNX/TorchScript as secondary formats with `parent: pytorch_state_dict`. Do not include source checkpoints alongside the exported weights.
4. Copy the architecture `.py` into `generated/` **only** when `pytorch_state_dict` is the primary format. TorchScript and ONNX packages omit `.py` — the graph is embedded in the weight file. Keep the source copy of the architecture outside `generated/` so rebuilds are reproducible — **see architecture rules below**.
5. Compute SHA256 for every file `rdf.yaml` will reference (weights, test tensors, architecture, cover, custom license, custom processing sources):
   ```bash
   python "$SKILL_DIR"/scripts/compute_sha256.py model_package/generated/
   ```
   The script hashes everything in the directory — copy only the hashes for files listed in `rdf.yaml`; ignore any hashes for stray files you left in `generated/`.
6. Generate test tensors if not provided:
   ```bash
   # Basic usage (random input):
   python "$SKILL_DIR"/scripts/generate_test_tensors.py \
     --model model_package/generated/weights.pt --arch model_package/generated/model.py \
     --class MyModel --input-shape "1,1,256,256" --output model_package/generated/

   # If model constructor takes arguments (e.g. in_channels, depth):
   python "$SKILL_DIR"/scripts/generate_test_tensors.py \
     --model model_package/generated/weights.pt --arch model_package/generated/model.py \
     --class UNet2D --kwargs '{"in_channels": 1, "out_channels": 1, "depth": 4}' \
     --input-shape "1,1,256,256" --output model_package/generated/

   # Skip normalization (for pre-normalized data):
   python "$SKILL_DIR"/scripts/generate_test_tensors.py \
     --model model_package/generated/weights.pt --arch model_package/generated/model.py \
     --class MyModel --skip-normalize --input-shape "1,1,256,256" --output model_package/generated/
   ```
7. Write `model_package/generated/rdf.yaml` — see [references/model-spec-reference.md](https://bioimage.io/skills/bioimageio-models/references/model-spec-reference.md). If the model needs custom pre/postprocessing (Cellpose flow dynamics, StarDist NMS, custom normalizers, or any callable that isn't a built-in op), see [references/custom-processing.md](https://bioimage.io/skills/bioimageio-models/references/custom-processing.md) for the `id: custom` pattern (inline `.py` + SHA256 vs. registered ops) — this is preferred over embedding logic in `forward()` when the extra step is data transformation rather than the model itself.
8. Write `model_package/generated/README.md` — describes the **model itself** (what it does, how to use it, provenance). Do not list files or paths; `rdf.yaml` is the source of truth for package contents, and repeating that inventory in the README is where it goes stale. Must contain these sections:
   - `## Description` — what the model does, modality, organism
   - `## Intended Use` — what tasks it is suitable for, known limitations
   - `## Validation` (exact heading, required by `bioimageio test`) — mention test results
   - `## Citation` — reference the paper

### Large models (any file over 2 GiB)

Nothing in this skill's path builds a zip — you assemble `generated/` as a directory and upload the
files individually — so a large model works, with two caveats worth knowing before you start:

- **Don't call `bioimageio package` on it.** `bioimageio.spec` writes archive members via
  `zip.open(name, "w")` without `force_zip64`, so any member over 2 GiB aborts with
  `RuntimeError: File size too large, try using force_zip64` **and leaves a truncated archive
  behind** — which is easy to mistake for a good one. Still present in 0.5.14.1
  ([spec #769](https://github.com/bioimage-io/spec-bioimage-io/issues/769)). If you need an
  archive, force ZIP64 on write-mode members yourself and delete any previous output first.
- **Uploading streams large files in parts, so memory does not track file size.** A file of
  16 MiB or more goes up in parts, four at a time, and `upload_model.py` holds at most four
  parts at once: 64 MiB for any file up to 156 GiB, rising only as the part size grows for
  files larger than that. An 85 MiB upload measures about 64 MiB peak.

There is no published per-model size limit. The mechanical ceiling comes from the 10 000-part
maximum, and the uploader grows the part size to stay under it: 16 MiB parts cover files to
about 156 GiB, and larger files get larger parts rather than more of them. If the weights are
already published somewhere stable, prefer referencing them by URL instead of packaging the
bytes at all (see "A weights `source` may be a remote URL" above).

### A 200 response does not mean the file arrived whole

**`upload_model.py` now checks every file it uploaded before it tells you the upload is complete,
and raises if anything is wrong.** You get a `Verifying N uploaded file(s)...` line and then either
`all N file(s) match their local size` or a list of problems and a non-zero exit.

**For the stronger check, pass `--verify-sha256`.** The size comparison catches truncation and a
file that never arrived, which are the realistic corruptions, but it cannot catch a byte that
changed without changing the length. `--verify-sha256` downloads every weight file back and hashes
it against the sha256 in the descriptor, which is the only way to see that. It is opt-in because it
transfers every weight file a second time, and the run tells you how many MiB that will be before
it starts. A weight the descriptor gives no sha256 for is reported as `NOT CHECKED` rather than
passed.

**If an upload fails part way, resume it: do not start again.** The failure message names the
draft, and `--artifact-id <id>` finishes that draft instead of creating a new one. Files already
stored at the right size are skipped and only the rest are re-sent, so a 900 MiB package that died
on its last file costs one file to finish rather than the whole package. Starting a fresh upload
instead leaves the first draft behind in the staging area, which is the thing this skill tells you
not to do a few sections down.

**"Stored at the right size" is a size comparison, so know what it does not catch.** A file you
edited between the failed run and the resume, which kept the same length, counts as already
stored and is kept stale. Nothing in the resume can see that. If anything in the package changed
in between, upload it fresh rather than resuming, and in any case pass `--verify-sha256` on the
resume: it hashes the weight files and so catches a changed byte that the size check cannot. That
covers the weights with a declared sha256, not every file.

```bash
python "$SKILL_DIR"/scripts/upload_model.py <model_package_dir> --verify-sha256
# and if it fails part way, with the id the failure printed:
python "$SKILL_DIR"/scripts/upload_model.py <model_package_dir> --artifact-id bioimage-io/<alias> --verify-sha256
```

The failure message prints the exact resume command to use, including `--parent` when the draft
is not in the Zoo, so copy it from there rather than retyping it. A resume takes the collection
from the draft itself, and refuses rather than guessing if a `--parent` you pass disagrees with
where the draft actually lives.

A resume also refuses any target that already has a committed version, before it sends a single
file. `--artifact-id` finishes an unpublished draft and nothing else. Pointed at a published model
it would otherwise write into that model's open in-place edit stage, whose files are served
publicly before any commit. The refusal names the versions it found and which kind of stage, if
any, was open: an in-place edit (public before commit) or a new-version draft (private until
committed, and someone's release in progress).
To release a new version of a published model, see [Maintaining your model](#maintaining-your-model).

**To try an upload out first, send it to a collection of your own with `--parent`.** Every run
creates a real artifact, and one created in `bioimage-io/bioimage.io` can only be deleted by that
workspace's owner, so a rehearsal there leaves a draft behind that you cannot clear up yourself.
A collection in your own workspace is disposable. Create one (`type="collection"`), copy the Zoo
collection's `config.id_parts` into it so the generated nickname still resolves, then point the
upload at it. Nothing about the upload changes, and the closing lines about the review step are
left out, because the review step belongs to the Zoo.

```bash
python "$SKILL_DIR"/scripts/upload_model.py <model_package_dir> --parent <your-workspace>/<your-collection>
```

Progress is reported over the whole package rather than per file, as `[3/12] uploaded weights.pt
(812.0 MiB), 410.2 of 900.4 MiB so far`, so a long upload says where it is rather than only what it
just did.

The reason it is worth a check at all: **an interrupted upload usually does not fail loudly.** The
request finishes, the status is 200, and the stored object is a truncated copy of the file on disk.
Nothing notices, the descriptor still declares the sha256 of the whole file, and a model gets
published whose weights are a prefix of the weights that were tested. It turns up much later as an
inference error with nothing pointing back at the upload.

What the check does and does not prove, stated plainly rather than left to be assumed:

- It compares the SIZE the service reports against the size on disk, which was measured to be the
  size that ARRIVED and not the size that was intended. A file whose upload sent 3 MiB of an
  intended 7 MiB is reported as `3145728` bytes.
- So it catches truncation and a file that never arrived, which are the realistic corruptions.
- It does NOT catch a byte that changed without changing the length. That would need the stored
  object's checksum, and there is no call that returns one: the only honest way is to download the
  file back and hash it, which doubles the transfer of every upload.
- A file whose size the service does not report is reported as `NOT checked`, not as empty and not
  as fine. Those are three different things.

If you are not using the script, do the same thing yourself. `list_files` reports a `size` per
entry, and it lists ONE directory rather than a tree, so walk it: a verification that reads only
the root reports success for everything in a subdirectory, which is worse than no verification.

```python
stored = await am.list_files(artifact_id=artifact_id, dir_path=None, stage=True)
# entries are {"name", "type", "size"}; recurse into type == "directory"
```

⚠ **Do not use the artifact's `file_count` for this.** It reads `0` for a staged draft that holds
several files and megabytes of data, measured on the deployed service.

### Multipart upload is available to you and not to the website

Worth knowing because it explains an asymmetry you will otherwise trip over. The service exposes
`put_file_start_multipart(artifact_id, file_path, part_count, expires_in=3600)`, which returns
`{"upload_id", "parts": [{"part_number", "url"}]}` with parts numbered from 1, and
`put_file_complete_multipart(artifact_id, upload_id, parts)` taking `[{"part_number", "etag"}]`.

The etag of each part comes back in the part PUT's `ETag` **response header**. A Python client reads
that header normally. **A browser cannot**, because the deployment does not list `ETag` in
`Access-Control-Expose-Headers`, so page JavaScript has no etags to complete an upload with. That
was measured against the live service with a real part upload, not inferred. It is why the website's
upload page sends each file in a single request while this script uses multipart.

Three limits interact, and every one of them fails late:

| limit | whose | what happens |
|---|---|---|
| 5 MiB minimum per part, last part exempt | S3 | rejected when the upload is COMPLETED, after every byte has been sent |
| 5 GiB maximum per part | S3 | same, and reachable by growing the part size to dodge the limit below |
| 10,000 parts maximum | the service | refused before anything is signed |

The part count is what is capped, not the part size, so `upload_model.py` grows the part size for a
very large file rather than refusing: 16 MiB parts cover files to about 156 GiB, and above that the
size grows. Past 10,000 parts of 5 GiB there is no legal part size at all, and the script now says
so before sending anything instead of discovering it at completion.

⚠ **There is no abort call.** Nothing in the artifact manager tears down a multipart upload, under
any spelling. An upload started and not completed leaves its parts in the bucket with no way for a
client to clean them up, so prefer a single PUT whenever one part would do.

⚠ **Part URLs are signed once.** They all come from the one `expires_in` on the start call, and
there is no way to re-sign a single part, so an upload slower than the expiry can only be restarted.
Size `expires_in` to the upload rather than taking the 3600 second default for a large file.

### Spec 0.5.11+ packaging notes

- Use `format_version: 0.5.11` or the latest released model spec supported by `bioimageio.core`.
- `license` may be either an SPDX identifier or a file descriptor:
  ```yaml
  license:
    source: LICENSE.md
    sha256: <sha256>
  ```
  Use a custom license file when the upstream license is not SPDX-listed.
- `covers` and `documentation` are file descriptors in current spec versions:
  ```yaml
  covers:
    - source: cover0.png
      sha256: <sha256>
  documentation:
    source: README.md
    sha256: <sha256>
  ```
- Add `packaged_by` when the packaging author differs from the model authors:
  ```yaml
  packaged_by:
    - name: "Firstname Lastname"
      github_user: githubhandle
      affiliation: "Institute"
  ```
- Set `maintainers` to the packagers gathered in Phase 1 (the uploader/packager's own name and GitHub handle; ask the user if you don't have it), since they are usually the people who can fix packaging issues and update the submitted package. **Never** populate `maintainers` (or `authors` / `packaged_by`) from the logged-in Hypha account (`server.config.user`) or any shared-login default such as `"BioImage.IO Contributor"`. That identity belongs to whoever's token is currently in use, not to the model's packager, and copying it silently mis-attributes the model to the wrong person.
- Keep all `source` paths relative to the package directory that contains `rdf.yaml`. If artifacts live in `generated/`, validate `generated/rdf.yaml`, not a stale root-level RDF.

### Test-output contract

`test_output.npy` must be generated from `test_input.npy` using exactly the preprocessing, model weights, and output postprocessing declared in `rdf.yaml`.

- Prefer generating reference outputs independently from `bioimageio.core`, as close to the model's native library/runtime as possible (for example PyTorch/Transformers/Keras/Stardist native APIs). Use `bioimageio.core` to validate the package, not as the source of truth for `test_output.npy`.
- If an upstream pipeline already applies the same preprocessing declared in `rdf.yaml`, use the pipeline directly to create `test_output.npy`.
- If the upstream pipeline applies different preprocessing, do not double-normalize or silently rely on it. Either declare the upstream preprocessing in `rdf.yaml`, or bypass the pipeline preprocessing and feed the model tensors that have been preprocessed according to the RDF.
- Inspect pipeline/image-processor configs numerically. For Hugging Face image models, check fields like `do_normalize`, `image_mean`, and `image_std`, and compare actual `pixel_values` to the intended BioImage.IO preprocessing.
- When comparing backends, first confirm outputs are correlated and shaped correctly before loosening tolerances. Device/provider changes should not create drastic differences; large drift usually means a preprocessing or output-selection mismatch.

### Preprocessing preference

- Prefer adaptable input normalization such as `zero_mean_unit_variance` or `scale_range` over fixed constants when the model can reasonably support it. Adaptive normalization is usually more portable across acquisition settings.
- Use `fixed_zero_mean_unit_variance` or `scale_linear` only when the native model contract requires fixed training statistics (for example ImageNet mean/std or published dataset statistics). If fixed values are required, document their source.
- Keep the RDF, reference-output generation, README, and packaging log consistent. Do not switch preprocessing just in the RDF without regenerating `test_output.npy`.

### Architecture file rules (pytorch_state_dict only)

If the model ships `pytorch_state_dict` weights, the architecture `.py` must be self-contained and use only the fixed set of packages pre-installed on the BioEngine model runner. See [references/architecture-rules.md](https://bioimage.io/skills/bioimageio-models/references/architecture-rules.md) for the list (and the authoritative `requirements-runtime.txt` it comes from), the rules on imports / constructor args / self-containment, and Bad/Good examples. When the architecture can't be rewritten into that runtime (e.g. Cellpose backbones), you have two sanctioned options — **do not bundle the missing library into the package**: export to TorchScript/ONNX and skip the `.py` (fully servable), or declare a conda environment file via the weights entry's `dependencies` field for a test-only submission (not servable via `infer()`). Both are detailed in the reference.

Full field reference and annotated example:
- [references/model-spec-reference.md](https://bioimage.io/skills/bioimageio-models/references/model-spec-reference.md)
- [references/example-rdf.yaml](https://bioimage.io/skills/bioimageio-models/references/example-rdf.yaml)

---

## Phase 3 — Static Validation

```bash
pip install -q "bioimageio.spec>=0.5.11"
python -c "
from bioimageio.spec import load_description
desc = load_description('model_package/generated/rdf.yaml')
print('✓ Static validation passed:', type(desc).__name__)
"
```

Fix errors and retry. Common issues:
- Missing `sha256` for a referenced file — run `compute_sha256.py` and update the YAML
- Wrong `format_version` — use `0.5.11` or the latest released model spec supported by the installed `bioimageio.spec` package; custom license files require `0.5.11` or newer
- Duplicate axis `id` values **within** a single tensor (same IDs across input/output tensors is fine)
- `pytorch_state_dict` must NOT have a `parent` field
- `softmax` **is** a valid postprocessing operation on the 0.5 spec line — declare it as `id: softmax` with `kwargs: {axis: channel}` (`SoftmaxDescr` has been in `bioimageio.spec` since 0.5.5.0 and `bioimageio.core` has executed it since 0.9.1, so any version this skill targets has it). Only `format_version: 0.4.x` has no softmax op; there, embed it inside the model's `forward()`
- Current spec versions expect file descriptors for `covers` and `documentation`; include both `source` and `sha256`
- `SizeReference` has NO `scale` field — cannot express "output = input/2". For models with stride/grid > 1 (e.g., StarDist grid=2), use fixed output sizes instead of a reference

---

## Phase 4 — Dynamic Testing

> **Python version requirement:** `bioimageio.core >= 0.8` requires **Python 3.10+** for `pytorch_state_dict` models (uses `TemporaryDirectory(ignore_cleanup_errors=True)`). For `torchscript` and `onnx` models, `bioimageio.core==0.9.0` works on Python 3.8/3.9 without downgrading. On Python 3.8/3.9 with `pytorch_state_dict`, pin to an older version: `pip install "bioimageio.core==0.6.9" "bioimageio.spec==0.5.3.2"`. **To match the BioEngine runtime, use Python 3.11, which is what the runtime itself runs** (both of its images are `FROM python:3.11-slim`); 3.10 and 3.12 work too. The runtime-matching pins below do *not* install on 3.13 or newer, and the next note says why. On 3.10 to 3.12, install the same core/spec pins as the runtime (see [references/architecture-rules.md](https://bioimage.io/skills/bioimageio-models/references/architecture-rules.md)), so the local test matches the remote one.

```bash
pip install -q "bioimageio.core==0.11.0" "bioimageio.spec==0.5.12.0" "numpy==1.26.4"
bioimageio test model_package/generated/rdf.yaml
```

> **`numpy` is pinned here on purpose.** Without it the resolver takes the newest numpy, which is
> 2.x, while the BioEngine runtime runs `numpy==1.26.4`, so a package that tests clean locally can
> still behave differently where it is served. Pin your framework the same way, from the same
> source: the runtime's own
> [`requirements-runtime.txt`](https://github.com/aicell-lab/bioengine/blob/main/apps/model-runner/requirements-runtime.txt),
> which [references/architecture-rules.md](https://bioimage.io/skills/bioimageio-models/references/architecture-rules.md)
> reproduces and which wins if the two ever disagree. Add `"torch==2.7.1" "torchvision==0.22.1"`
> for a PyTorch or TorchScript model, or `"tensorflow==2.16.1"` for a Keras one. Installing the
> framework you do not use is a few hundred megabytes for nothing.
>
> **These pins need Python 3.10 to 3.12, and 3.11 is the one the runtime uses.** They are
> deliberately old enough to match a served environment, so they run out of prebuilt wheels before
> a current Python does. Measured with `uv pip compile --python-version <v> --only-binary :all:`
> on 2026-12-15, which resolves metadata rather than installing:
>
> | pins | 3.10 | 3.11 | 3.12 | 3.13 | 3.14 |
> |---|---|---|---|---|---|
> | core + spec + `numpy==1.26.4` | ok | ok | ok | no wheel | no wheel |
> | the same plus `torch`/`torchvision` | ok | ok | ok | no wheel | no wheel |
> | the same plus `tensorflow` | ok | ok | ok | no wheel | no wheel |
> | core + spec, numpy unpinned | ok | ok | ok | ok (numpy 2.x) | ok (numpy 2.x) |
>
> The last wheel of each is `numpy` 1.26.4 `cp312`, `tensorflow` 2.16.1 `cp312` and `torch` 2.7.1
> `cp313`, so `numpy` is what stops at 3.13 and `tensorflow` would stop there anyway. On 3.13 pip
> does not fail outright, it falls back to building `numpy` from source, which needs a C toolchain
> and takes minutes. Dropping the `numpy` pin makes the line resolve on any version, at the cost of
> testing against numpy 2.x when the runtime serves 1.26.4, which is the whole point of pinning it.

> **Custom pre/postprocessing needs no opt-in flag.** Models declaring `id: custom` with a
> `source: .py` are executed by the same command — there is no `--allow-custom-postprocessing`
> CLI flag and no `allow_custom_postprocessing=` parameter in current `bioimageio.core`. The
> `.py` is imported after its declared `sha256` is verified, and that hash check is the only
> technical control. See [custom-processing.md](https://bioimage.io/skills/bioimageio-models/references/custom-processing.md#security-model).

Or with conda (handles Python version automatically):
```bash
conda create -n bioimageio -c conda-forge bioimageio.core -y
conda run -n bioimageio bioimageio test model_package/generated/rdf.yaml
```

Loads the model, runs on `test_input.npy`, compares to `test_output.npy`.
Fix shape/dtype/preprocessing errors and rerun.

- **This is an honesty check, not just a shape check.** It runs the *real* model on the declared input and compares to the declared output at `rtol = atol = 1e-3`. A green result only means "the declared pair is reproducible" — it does not prove the architecture is genuine (see [Integrity](#integrity--non-negotiable)). Make the model actually run; don't engineer the pair to match.
- **Device.** `bioimageio.core` auto-selects the device — CUDA when `torch.cuda.is_available()`, else CPU — so the architecture must be **device-agnostic**: don't hardcode `.cuda()` or `.cpu()` in the model; `bioimageio.core` moves the module and inputs onto the chosen device. To force a device locally, pass `devices=["cpu"]` / `["cuda"]` to `test_model(...)`. The BioEngine runner tests and serves on GPU, so verify on CUDA when you have one.

Common dynamic test failures:
- `__init__() got an unexpected keyword argument 'ignore_cleanup_errors'` — Python 3.8/3.9 with `bioimageio.core >= 0.8`. Use the pinned versions above or upgrade to Python 3.10+.
- `torch.load(weights_only=True) failed` — weights contain numpy/metadata; extract pure state dict:
  ```python
  checkpoint = torch.load('original.pth', weights_only=False)
  torch.save(checkpoint['model'], 'weights.pt')  # or checkpoint['state_dict'], etc.
  ```
- `test output does not match` — regenerate `test_output.npy` by running the declared preprocessing + model + postprocessing on `test_input.npy`; verify upstream pipeline preprocessing before using it
- `shape mismatch` — check that `test_input.npy` shape matches the `axes` spec exactly
- ONNX passes on CPU but may fail on a device/provider such as CoreML — compare CPU vs provider outputs and record drift. Prefer generating reference outputs with the same provider used for validation, or force CPU during local validation when provider-specific numerical drift is unrelated to package correctness.

---

## Phase 5 — Submit to the Zoo

Use the two prewritten scripts in `scripts/` rather than hand-writing the API calls. They encode the
details that are easy to get wrong (reviewer-permission grant at creation, `status` kept out of the
RDF file, staged-not-committed). [references/submission-guide.md](https://bioimage.io/skills/bioimageio-models/references/submission-guide.md)
documents what they do and the underlying `am.*` calls if you need to adapt them.

1. **Get a Hypha token.** Skip this entirely if `HYPHA_TOKEN` is already in the environment.

   ```bash
   pip install -q "hypha-rpc>=0.21.47" httpx pyyaml
   # Fetch the helper, then run it. `python <url>` does NOT work: python treats
   # the argument as a path on disk and reports that no such file exists.
   curl -fsSL -o hypha_login.py https://bioimage.io/skills/bioimageio-models/scripts/hypha_login.py
   python hypha_login.py --expires-in 30d
   # or, from a local checkout:
   python "$SKILL_DIR"/scripts/hypha_login.py --expires-in 30d
   ```

   It opens a browser, and writes the token to `.env` with mode `0600`. It never prints the token.
   Already have one? `pbpaste | python hypha_login.py --token-from-stdin` keeps it off the command
   line, where other users on the machine can read it out of the process list.

   Then load it:
   ```bash
   set -a; . ./.env; set +a
   ```
   Not `export HYPHA_TOKEN=$(grep HYPHA_TOKEN .env | cut -d= -f2)`: `cut -d= -f2` returns only the
   part before the second `=`, so a padded token is silently truncated and every later call fails
   authentication for a reason that looks nothing like the cause.

   **What the token is, and how long to ask for.** It carries your identity and your rights, so
   anyone holding it can do anything you can until it expires. Measured against `hypha.aicell.io`
   on 2026-12-02:

   | asked for | granted |
   |---|---|
   | nothing (the default) | 1 hour |
   | 30 days | exactly 30 days |
   | 365 days | exactly 365 days |
   | 3 years | exactly 3 years |

   So the default is an hour, which will expire in the middle of a large upload, and **the server
   enforces no maximum at all**. The only limit on how long-lived your credential is, is the number
   you type. 30 days is the recommendation here for that reason, not because anything would stop
   you asking for more.

   The token `generate_token()` issues is scoped `rw` on **your own** workspace. That is enough for
   everything in this skill, and asking for a wider scope gains you nothing: your rights on a model
   in the `bioimage-io` collection do not come from the token's scope at all. They come from that
   model's own permission entry for your account, which is why signing in with a different provider
   can leave you unable to edit a model you own. There is no read-only variant to choose between,
   so there is no decision to make here beyond the lifetime.

   One trap if you adapt the login call yourself: the server builds its login URL with the
   workspace argument **or** `expires_in`, never both. Pass a workspace as well and the expiry is
   dropped with no error and you are handed the one-hour default.

   > **The `hypha-rpc` floor is not cosmetic, and it needs Python 3.9+.** A large upload sends its
   > parts over presigned HTTP, so the RPC connection sits idle while they go, and the server
   > closes an idle connection after 600 s with `1001 (going away) Idle timeout (600s)`. An old
   > client does not survive that: every part uploads and then the call that joins them fails, so
   > you lose the whole upload at its last step. Measured on `0.1.12`: a 5 GB upload sent all 320
   > parts and then failed to complete.
   >
   > The pin matters because of how pip resolves without one. `hypha-rpc` 0.1.12 declares
   > `requires_python >=3.6` and current versions declare `>=3.9`, so on Python 3.8 a bare
   > `pip install hypha-rpc` silently installs the 0.1.12 that cannot finish a large upload.
   > With the floor above, that install FAILS and tells you to upgrade Python, which is the point.
   >
   > The gate is checkable without uploading anything: `python "$SKILL_DIR"/scripts/upload_model.py
   > --self-test` stubs the reported version and asserts eleven cases, including that a release
   > candidate of a version below the floor is refused rather than read as a higher one. It needs
   > no token, no network and no package directory.
2. **Upload the package** with `upload_model.py`. It creates a *staged draft* (not committed, not
   published) and grants the collection's reviewers `rw+` on the model from creation:
   ```bash
   python "$SKILL_DIR"/scripts/upload_model.py <model_package_dir>
   ```
3. Note the printed `artifact_id` (e.g. `bioimage-io/affable-shark`) — you need it for Phase 6.

Do **not** submit for review yet: first run the BioEngine test in Phase 6 and fix any failures.

---

## Phase 6 — Remote Test, Fix, and Request Review

This phase is **mandatory**. After uploading, run the BioEngine test on the staged model, fix any
failures, then submit for curator review. Do not skip review — without it, the model stays invisible.

> **Guardrails — you hold the uploader's own Hypha credentials, which give you full owner rights over
> your artifacts (`am.commit`, in-place `am.edit`, `am.delete`). The website UI normally blocks the
> misuses below, but this skill talks to the artifact-manager API directly and bypasses those guards.
> None of these are technically prevented, which is exactly why you must not do them:**
>
> 1. **Never publish your own model.** Set `status: "in-review"` (Step 6b) and stop. Do **not** call
>    `am.commit(...)` on your model, and do **not** set `status: "published"` yourself. Publishing is
>    the curator's action after review, and it is what mints the citable DOI. Self-publishing bypasses
>    the quality review that makes a zoo model trustworthy and wastes reviewer time. (The only
>    `am.commit` in this whole workflow is on your *own skill-feedback report* in Phase 7 — a different
>    artifact in a different collection. Never on a model.)
> 2. **Never change a published model's weights or content in place.** Publish a **new version**
>    instead. Editing the bytes behind an already-published model silently breaks reproducibility and
>    every citation, DOI, and download link pointing at the existing version. (The website enforces
>    this in the UI; the API does not, so it is on you.)
> 3. **Never delete a published model.** Deletion destroys provenance and breaks every downstream user
>    and DOI resolving to it. If a published model genuinely must be withdrawn, set the
>    `request_deletion` field on the manifest and let a curator handle it. Do not call `am.delete(...)`.
> 4. **Stay inside the status vocabulary and don't orphan staging.** The only valid `status` values are
>    `draft`, `in-review`, `in-revision`, `published`. Don't invent others, and don't discard the
>    staging session on a never-published artifact — that leaves a versionless orphan.

### Step 6a — Run BioEngine remote test on the staged artifact

The BioEngine test runs the model on managed GPU infrastructure and compares outputs to the
test tensors you provided. Use the `bioimage-io/model-runner` service with `stage=True`.

**`test()` is asynchronous** — it returns a `test_run_id` immediately; you then poll
`get_test_status(test_run_id)` until the run finishes. The report is **auto-published** to the
`bioimage-io/test-reports` collection (the `staged/` slot when `stage=True`) — there is no
`attach_test_report` parameter, and contributors do not write to that collection themselves.

⚠ **Do not expect the auto-publish for a STAGED draft parked outside the Zoo collection.** Measured
on a staged draft in another collection in the same workspace: the test ran and returned
`status: "passed"` in about 24 seconds, and no `test-report-<alias>` artifact was created at all.
The newest artifact in `test-reports` was still two days old. So for such a draft the verdict is
only what `get_test_status` hands back, and since the score is a field on the report artifact's
manifest (see Step 6c), **that draft has no score to read**. Take the verdict from
`status["result"]` and do not go looking in the collection for it.

**What decides it is not the collection, and it is not staged-versus-committed either.** Two runs
in the same non-Zoo collection, both on a committed model with a public status, both with
`stage=False`, came out differently:

- one DID get a `test-report-<alias>` artifact, with a `score` on its manifest and a
  `published/test_report.json` in it and no `staged/` slot.
- the other returned `report["published"]` false for both callers and created no report artifact
  at all.

So do not read the limitation above as a rule about which collection a model lives in, and do not
read it as a rule about staging either. Reading the runner source, the publish is skipped when the
report is not trustworthy, when the caller holds no write grant on the model artifact or on the
models collection, or when the app cannot write to `test-reports`. That last part is inference from
source which may be ahead of what is deployed, not something measured here.

What is reliable is to look: read `bioimage-io/test-report-<alias>` and see whether a report
exists for what you tested.

⚠ **Selecting the least loaded replica needs a recent `hypha_rpc`.** The
`{"mode": "select:min:get_load"}` second argument below is a client feature, and on an older
client all three ways of asking for it fail before the model is ever reached. Measured on 0.1.12:

| call | result |
|---|---|
| `get_service(id, {"mode": "select:min:get_load"})` | fails in the client, `webrtc must be true, false or 'auto'` (the second positional parameter is `webrtc` there) |
| `get_service("id?_mode=select:min:get_load")` | fails in the server, `Service id must contain at most one ':'` |
| `get_service("id?_mode=random")` and `first`, `last` | fails in the client, `Service not found: ...?_mode=random@*` |
| `get_service("id")` | works, and resolves to a concrete worker replica |

If the mode argument raises, drop it. The plain id reaches a worker, so the only thing lost is the
load balancing.

```python
import asyncio
import json
from hypha_rpc import connect_to_server

async def run_bioengine_test(artifact_id: str, token: str):
    """
    artifact_id: e.g. "bioimage-io/affable-shark"
    stage=True tells the runner to load from staging (not the public collection)
    """
    async with connect_to_server({
        "server_url": "https://hypha.aicell.io",
        "token": token,
        "method_timeout": 300,
    }) as server:
        runner = await server.get_service(
            "bioimage-io/model-runner",
            {"mode": "select:min:get_load"},
        )
        # model_id is the short alias only (no "bioimage-io/" prefix)
        model_id = artifact_id.split("/")[-1]

        # Submit — returns a run id, not the report.
        test_run_id = await runner.test(
            model_id=model_id,
            stage=True,        # load from staging, not the published collection
            cache="skip",      # force a fresh package download + re-test
        )

        # Poll until terminal. queue_position == 0 (completed_at set) means done;
        # ``result`` then holds the report, or {"error": ...} on failure.
        for _ in range(150):                 # ~5 min at 2 s cadence
            status = await runner.get_test_status(test_run_id=test_run_id)
            if status["completed_at"] is not None:
                break
            await asyncio.sleep(2)
        else:
            raise TimeoutError(f"test run {test_run_id} did not finish in time")

        report = status["result"]
        if isinstance(report, dict) and "error" in report:
            raise RuntimeError(f"BioEngine test failed: {report['error']}")
        print("Status:", report.get("status"))
        print(json.dumps(report, indent=2))
        return report

report = asyncio.run(run_bioengine_test("bioimage-io/affable-shark", token="YOUR_TOKEN"))
```

**Report statuses (`report["status"]`):**
- `passed` — all outputs matched; proceed to Step 6b
- `valid-format` — YAML valid but inference not confirmed; check details
- `failed` — output mismatch or runtime error; see Step 6a-fix

If a **model needs dependencies outside the shared runtime** and you packaged it with a
`dependencies: environment.yaml` weights entry, add `custom_environment=True` to the `test()`
call so the runner builds and tests inside that conda env (first run is slow; see
[architecture-rules.md](https://bioimage.io/skills/bioimageio-models/references/architecture-rules.md)).
Such a model is testable but **not servable for inference** on the shared runtime — prefer a
TorchScript/ONNX export if it must be runnable via `infer()`.

> **For a custom-environment model, `inference_check: failed` is the expected outcome — don't chase
> it.** The report carries an `inference_check` field *separate* from `report["status"]`. The five
> status checks run inside your conda env and can pass 5/5 while `inference_check` fails with a
> `ModuleNotFoundError` for your package, because that check calls a plain `infer()` in the shared
> Ray serving runtime, which by definition does not have your dependencies. It does not affect
> `report["status"]` and it is not something to fix — it is the same non-servability described
> above, surfaced as a field. Chasing it wastes a debugging cycle.

### Step 6a-fix — Fixing remote test failures

> **An artifact stores the RDF twice, and nothing warns you when the two diverge.** `rdf.yaml` is a
> file in the artifact's inventory; the artifact *also* carries a separate stored **manifest**
> record. Different calls update them: `put_file` changes only the file, `am.edit(stage=True,
> manifest=…)` changes only the record. **Any time you change a packaged file that `rdf.yaml`
> hashes — the documentation, the dependencies file, the weights, the architecture — you must
> re-upload the file *and* re-run `am.edit` with the regenerated `rdf.yaml`.** Static validation and
> the BioEngine test both read the *file*, so they stay green while the record rots; a curator reads
> the *record*. The snippet below does both, in that order, which is why it always sends the
> manifest even when you think only files changed. Verify before requesting review:
>
> ```python
> import yaml
> stored = (await am.read(artifact_id=artifact_id, stage=True))["manifest"]
> shipped = yaml.safe_load(open("model_package/generated/rdf.yaml"))
> stale = sorted(k for k, v in shipped.items() if stored.get(k) != v)
> assert not stale, f"stored manifest is stale for: {stale}"
> ```
>
> Every key in the shipped file must match the record. The record legitimately carries a few extra
> keys that never appear in your local `rdf.yaml` (`status`, plus `id` / `id_emoji`, which
> `upload_model.py` adds only to the uploaded copy), which is why this checks one direction rather
> than comparing the two dicts outright.

If the remote test fails, update the staged artifact (no need to re-create it):

```python
import asyncio, yaml, hashlib, httpx
from pathlib import Path
from hypha_rpc import connect_to_server
from upload_model import set_rdf_ids  # scripts/upload_model.py: run from that folder or add it to sys.path

async def reupload_files(artifact_id: str, token: str, package_dir: str):
    package = Path(package_dir)
    async with connect_to_server({
        "server_url": "https://hypha.aicell.io",
        "token": token,
        "method_timeout": 120,
    }) as server:
        am = await server.get_service("public/artifact-manager")

        # Re-sync the stored manifest from the regenerated rdf.yaml.
        # Read the CURRENT staged record and merge on top of it, so fields that
        # never appear in the local rdf.yaml (status, id, id_emoji) survive.
        # Passing the bare rdf.yaml here would clobber them.
        with open(package / "rdf.yaml") as f:
            rdf = yaml.safe_load(f)
        staged = await am.read(artifact_id=artifact_id, stage=True)
        current = staged.get("manifest") or {}
        await am.edit(
            artifact_id=artifact_id,
            manifest={**current, **rdf},
            stage=True,
        )

        # Re-upload the whole package through upload_model.py's own helper, so this takes the
        # same path as a first upload: files of 16 MiB or more go up in parts, each part is
        # retried on its own, and a failure raises instead of printing a tick. That matters
        # most for weights, which are usually what you are re-uploading after a failed test
        # and are usually the largest file in the package.
        from upload_model import _upload_file, _timeout_for, PART_SIZE, WEIGHT_EXTS

        async with httpx.AsyncClient(timeout=_timeout_for(PART_SIZE)) as client:
            for file_path in package.rglob("*"):
                if not file_path.is_file() or "__pycache__" in file_path.parts:
                    continue
                rel = str(file_path.relative_to(package))
                if rel == "rdf.yaml" and current.get("id"):
                    # Keep the id / id_emoji that upload_model.py set: the web editor
                    # rejects RDF edits when the uploaded rdf.yaml lacks them.
                    patched = set_rdf_ids(
                        file_path.read_text("utf-8"), current["id"], current["id_emoji"]
                    ).encode("utf-8")
                    await _upload_file(client, am, artifact_id, rel, patched, 0)
                else:
                    # Weight files are marked as the download, the same as a first upload.
                    # WEIGHT_EXTS is imported rather than retyped, so this cannot drift from
                    # the uploader's own list.
                    weight = 1 if rel.endswith(WEIGHT_EXTS) else 0
                    await _upload_file(client, am, artifact_id, rel, file_path, weight)
                print(f"  ✓ re-uploaded {rel}")

asyncio.run(reupload_files("bioimage-io/affable-shark", token="YOUR_TOKEN", package_dir="model_package/generated/"))
```

After re-uploading, re-run Step 6a. Repeat until the status is `passed` or `valid-format`.

#### If only a handful of elements mismatch, declare a tolerance

A model that is bit-exact locally can still differ by a few elements on the BioEngine GPU. This is
normal for anything using fp16 autocast — accumulation order changes, and boundary pixels move.
**Do not regenerate the test tensors on the hardware that failed** (that bakes one GPU's rounding
into the package and hides the variance from the next user), and do not conclude the package is
broken. The supported way to state the variance is `config.bioimageio.reproducibility_tolerance`:

```yaml
config:
  bioimageio:
    reproducibility_tolerance:
      - output_ids: [instance_labels]
        weights_formats: [pytorch_state_dict]
        mismatched_elements_per_million: 2800
```

- `_get_tolerance` takes the **first** matching entry, so list specific entries before any catch-all.
  An entry with empty `output_ids` / `weights_formats` matches everything.
- `mismatched_elements_per_million` defaults to 100 and is capped at 5000.
- **This whole block is read for `format_version: 0.5.x` models ONLY.** `bioimageio.core` gates on
  `isinstance(model, v0_5.ModelDescr)` (`_resource_tests.py:791`); every other path falls through to
  a hardcoded `mismatched_tol = 0` (`:833`). So on a **0.4.x** RDF a declared
  `reproducibility_tolerance` is silently inert and ANY single mismatching element fails the check,
  with no way to say otherwise. If you are packaging new, you are on 0.5.x and this does not affect
  you. If you are patching an existing 0.4.x model, do not add a tolerance block and expect it to
  work: it will validate, be stored, and change nothing.
- For **integer / label outputs, `relative_tolerance` and `absolute_tolerance` do nothing useful** —
  a boundary pixel flipping from `0` to label `23` is arbitrarily far in both — so use the ppm knob
  alone and leave the other two at their defaults.

**First confirm the difference is numerical noise, not a wrong answer.** A tolerance is for
rounding, not for a model that disagrees with itself. Check that the two outputs are structurally
identical: same instance count, same label set, every differing pixel adjacent to a boundary. If
that does not hold, you have a real bug, and widening the tolerance only hides it.

**Then size the allowance against a structural ceiling, not against your measurement.** Fitting the
number just above the mismatch you happened to observe (say 500 ppm for an observed 430 ppm) leaves
86% of the allowance consumed on the single GPU you tested, so a different card flips the report to
`failed` with no change to the model, and the next person will not know why. Instead work out the
largest allowance that still could not conceal a real error, declare just under it, and **state that
reasoning in the RDF**. Worked example: a 1 016 064-element instance-label output whose smallest
reference instance is 2 907 px gives a ceiling of 2 861 ppm, since an allowance below that cannot
hide an instance being gained, lost, split, or merged. Declaring 2 800 ppm against an observed
385.8 ppm leaves roughly 7x headroom and still bounds the error meaningfully.

Changing `config` means the RDF changed, so re-upload `rdf.yaml` **and** re-sync the stored manifest
(see the warning at the top of this step).

### Step 6b — Request curator review

Once the BioEngine test passes, set `status: "in-review"` in the staged manifest (never
`status: "published"` yourself — see the guardrails at the top of Phase 6).
This makes the model visible to curators in the review queue.

**Submitting for review is a single staged status change (no commit):** run `submit_for_review.py`,
which flips `status: draft -> in-review` in one staged edit. **It does not `commit`** — the model
stays staged and versionless until a curator accepts it, and it does **not** touch permissions
(reviewer access was already granted at upload, Phase 5 Step 2), so a reviewer can edit the in-review
model without anyone committing it.

```bash
python "$SKILL_DIR"/scripts/submit_for_review.py <artifact_id>   # e.g. bioimage-io/affable-shark
```

**What happens next (curator side):**
- Curators see the model in their review queue (`status: in-review`)
- They either keep it `in-review`, send it back as `in-revision` (needs fixes), or accept it
- If `in-revision`: fix issues, re-upload, re-run BioEngine test, then call `request_review` again (sets `in-review`)
- Once accepted, the curator commits and publishes (gets a DOI via Zenodo); the model then shows `status: published`

**Typical review time:** 1–5 business days.

### Step 6c — After the model is published: re-test it and read its score

A curator's accept gives the model a published version. The test you ran in Step 6a tested the
**staged** model, and its verdict went into a staged slot. The number the website shows, and the
number that decides where the model appears in the browse list, comes from a test of the
**published** model. Run one now.

It is the same call as Step 6a with `stage=False`, which is the default:

```python
report = asyncio.run(run_bioengine_test_published("bioimage-io/affable-shark", token=TOKEN))
```

```python
# identical to run_bioengine_test in Step 6a except for this one argument
test_run_id = await runner.test(model_id=model_id, stage=False, cache="skip")
```

⚠ **`stage=False` needs TWO things, and a committed version is only one of them.** The model must
also have a **public `status`** in its manifest, which means any value other than the three the
runner refuses: `draft`, `in-review` and `in-revision`. A curator's accept sets it, so in the
normal flow you never see this, but if you commit a model yourself the status stays whatever was
written at create time, which `upload_model.py` sets to `"draft"`.

The run then fails immediately, and there is no report to read: the runner raises and the run is
marked failed, so what you get back is the error from `get_test_status`, not a report with an
error inside it. The message names both conditions:

```
Cannot test '<alias>' as published (stage=False): the model must have a committed version and a
public status (got versions=True, status='draft'). Use stage=True to test staged edits.
```

Read `versions=True, status='draft'` carefully: the commit worked. Committing mints the version and
does not touch the manifest `status`. Measured on a committed artifact with `staging` None and
`versions: ['v0']`; setting the status to `published` made the identical call run to completion.

> **A re-run REPLACES the previous verdict, and there is no history.** Each slot holds exactly one
> file, so the report you just produced is the only one that remains. Re-test a model you maintain,
> and expect its score and its position in the browse list to move. The staged and published slots
> are independent: a staged test never changes the published verdict, and this published test never
> changes the staged one.

#### Where the report and the score actually live

**The model's own artifact carries no score.** Reading `bioimage-io/<alias>` and looking for one is
a dead end. The verdict lives in a *separate* artifact in the `bioimage-io/test-reports` collection,
and its id is the model's alias with a prefix:

```
bioimage-io/test-report-<model-alias>        e.g. bioimage-io/test-report-affable-shark
```

Note the shape: `test-report-<alias>` is a *child of* the `test-reports` collection. It is **not**
`bioimage-io/test-reports/<alias>`, which does not resolve.

That artifact holds two slots, one file each:

```
published/test_report.json      the verdict for the published model
staged/test_report.json         the verdict for the staged model, from Step 6a
```

**And the score is not in either file.** The report JSON has no `score` field at all. The score is a
field on the report *artifact's manifest*, beside a thumbnail copy of the model's name, tags and
covers:

```python
art = await am.read(artifact_id=f"bioimage-io/test-report-{alias}")
score = art["manifest"]["score"]              # e.g. 7.536585365853659
gpu = art["manifest"].get("gpu_memory")       # peak_mb, device_name, method, ...
# Completeness does NOT come from this manifest. Its `metadata_completeness` is absent on many
# reports and disagrees with the score on most of the rest. Read it from the report JSON below.
```

⚠ **Do not take the metadata completeness off that manifest.** Its `metadata_completeness` key is
missing on many reports, and where it is present it is usually a *different number* from the
completeness the report itself records. The counts behind both of those statements are measured
once, in [How to read the score](#how-to-read-the-score) below, and are deliberately not repeated
here: this file used to give two sets of figures for the same question, taken on different days and
about eighty lines apart, which left a reader no way to tell which to trust.

Two concrete cases, so the shape of the problem is visible without the counts. `affable-shark`, the
example above, has `score` 7.536585365853659 on its manifest, a fraction of 0.536585365853659,
while the same manifest's `metadata_completeness` reads 0.5289256198347108 and the report JSON
gives 0.5365853658536586. `test-report-tough-lion` has no such key at all, its manifest being the
five keys `covers`, `description`, `name`, `score`, `tags` and nothing else, so subscripting it
raises KeyError.

**Take the completeness from the report JSON, or from the score.** Those two agree.

- `rep["metadata_completeness"]` in the report JSON you fetch below. This is the one to prefer, and
  on every readable report measured it was present even where that report's own manifest lacked
  the key.
- or the **fractional part of `score`**, which equals it *up to float rounding* rather than to every
  digit. The runner builds the score by float addition, so compare with a tolerance and never
  with `==`.
- **and only when the run reached a verdict.** `score` is 0.0 whenever the status is not
  `valid-format` or `passed`, so its fraction is then 0.0 and says nothing about completeness. Such
  a report may also have no `metadata_completeness` in its JSON at all:
  `test-report-naked-microbe` is one, status `failed`, with the key absent from the file. Read
  `rep["status"]` first and treat the fraction as meaningless unless it is one of those two values.
  Use `.get()` on the file too, not just on the manifest.

The detailed per-check results are in the file, which you fetch separately:

```python
url = await am.get_file(artifact_id=f"bioimage-io/test-report-{alias}",
                        file_path="published/test_report.json")
rep = json.loads(urllib.request.urlopen(url).read())
rep["status"]                 # passed | valid-format | failed
rep["inference_check"]        # {"status": passed | failed | skipped, "error": ...}
rep["report_is_trustworthy"]  # see below: false means the run did not really happen
rep["details"]                # the named checks, each with status, errors and warnings
rep["tested_at"]              # a UNIX timestamp as a float, not an ISO string
```

> **`report_is_trustworthy: false` is not a warning about the model, it is a warning about the
> report.** The runner's own description for the field is that such a report "records a run that did
> not really happen", and it refuses to serve one as the answer once it is more than six hours old,
> re-running the test instead. So a `false` here means: do not read the status, and do not change
> the model on the strength of it. Re-run with `cache="skip"`, which forces a complete package
> re-download and a fresh test rather than reusing anything.

> **`stage` defaults to `False`, which is the right default here and the wrong one in Step 6a.**
> Omitting the argument after publishing is correct and tests the published model. Omitting it in
> Step 6a tests the *published* model while you believe you are testing your staged edit. On a
> first submission that just fails, because there is nothing published to load. On an edit of an
> existing model it is worse: it tests the version that was already there and reports a pass, so
> you take a green for work the runner never looked at. The published report also
> feeds the runner's cache: when its local cache is gone it reuses the report from the
> `bioimage-io/test-reports` collection rather than re-running, so a stale published verdict can be
> handed back to you until you pass `cache="skip"`.

#### How to read the score

The score is a single number whose two halves mean different things: **the integer part is a quality
tier, and the fraction is how complete the metadata is.**

The tiers come from two fields of the report, and only five values occur:

| `status` | `inference_check` | tier | what it means |
|---|---|---|---|
| `failed` | anything | **0** | the model did not test |
| `valid-format` | not `passed` | **1** | the descriptor is valid, nothing ran |
| `valid-format` | `passed` | **3** | it serves, but the test outputs were not reproduced |
| `passed` | `skipped` or `failed` | **5** | the test passed, but it is not servable on the shared runtime |
| `passed` | `passed` | **7** | the test passed and it serves |

So the two jumps worth working for are `valid-format` to `passed`, which is worth **4**, and making
`inference_check` pass, which is worth **2**. No model scores 2, 4 or 6.

The fraction is the `metadata_completeness` **from the report file**, added to the tier. A model at
tier 7 with richer metadata outranks another at tier 7, and no amount of metadata moves a model past
a higher tier.

> **Two different completeness numbers, and the one in the score is not the one on the manifest.**
> The report artifact's manifest also has a `metadata_completeness` field, and it is a *separate*
> value written at a different moment: across the published collection it differs from the file's in
> most models. Only the file's number is in the score. The browse list ranks by the report
> manifest's `score`, and breaks a tie on download count and then on name, so the manifest's own
> `metadata_completeness` does not move a model in the listing at all. Completeness reaches the
> order through the score's fraction and nowhere else. Do not expect one number to predict the
> other, and do not compute a score from the manifest field.

**Measured on 2026-12-02** against the live collection, so that none of the above is a guess: of 198
report artifacts, 189 carry a numeric score. The tier rule above reproduces the integer part for
**187 of 187** reports whose published slot could be read, with no counterexample, and the two that
could not be read are not evidence either way. Among those 187 the tiers present are 0 (6 models),
1 (11), 3 (38), 5 (12) and 7 (120), which is every one of them and no other value.

**The completeness question, measured on 2026-12-07**, counted once here so that a reader gets one
answer and not two: of those 198 report artifacts, 189 carry a
numeric score and 187 have a readable `published/test_report.json`. The score's fraction equals the
report file's `metadata_completeness` in **186 of 186** files that carry the field, the one
remaining readable file not carrying it at all. The report *manifest*'s own field, which is a
different value, differs from the score's fraction in **90 of 148** manifests that carry both, and
a further **41 of 189** scored manifests have no `metadata_completeness` key whatsoever. That is
why reading it needs `.get()`, and why the report file rather than the manifest is where
completeness comes from.

Part 1 counts the presence of the same key and arrives at a smaller denominator, because it counts
a smaller population: the 185 published models, where the key is present on 184 of them. The count
above covers all 187 readable reports, published models and the handful whose model is no longer
published alike. Both land on the same single file without the key, `naked-microbe`, which is also
the one published model whose detail file lacks it. Re-measured 2026-12-10.

---

## Phase 7 — Audit & Report Improvements

**This phase is mandatory.** After the submission (success or failure), walk your running log and file the reports below. This is how the BioImage Model Zoo infrastructure keeps improving. All boilerplate — `gh issue create` bodies for each target repo and the success-example template — lives in [references/audit-templates.md](https://bioimage.io/skills/bioimageio-models/references/audit-templates.md); copy from there rather than authoring from scratch.

- **7a — Spec / validation issues** (unclear field, unhelpful validation error, missing docs) → file against `bioimage-io/spec-bioimage-io`.
- **7b — Core library issues** (`bioimageio test` crashed or gave wrong results) → file against `bioimage-io/core-bioimage-io-python`.
- **7c — Website / submission issues** (upload flow, Hypha API, bioimage.io UI) → file against `bioimage-io/bioimage.io`.
- **7d — Skill improvements** — if these instructions were confusing or missing steps, file against `bioimage-io/bioimage.io` with a concrete draft of the improved text. Skill source lives at `public/skills/bioimageio-models/`.
- **7e — Success example** — on a successful submission, append the model to [references/success-examples.md](https://bioimage.io/skills/bioimageio-models/references/success-examples.md) so future runs can learn from what worked. Use the append template in `audit-templates.md`.
- **7f — Skill feedback (shared Hypha collection)** — if *this skill itself* was confusing, stale, or contradicted the live system (distinct from the spec/core/website bugs in 7a–7c), also file a structured report in the **`bioimage-io/issues`** collection, tagged `skill: "bioimageio-models"`, with type `skill-issue`. Maintainers triage that collection across every bioimage.io skill, and flip the type to `skill-issue-solved` once a fix lands. Anyone may file, **including without a token**. Reports are **not** publicly readable, so a log buffer or a traceback is safe to attach. One caveat that is not obvious: the collection MANIFEST listing is open to everyone and cannot be closed, so keep free text out of the manifest and put it in `report.md`.

```python
import datetime, os, httpx
from hypha_rpc import connect_to_server

async def submit_skill_feedback(report_md_path, slug, title, summary, tags=None):
    server = await connect_to_server({"server_url": "https://hypha.aicell.io",
                                      "token": os.environ["HYPHA_TOKEN"]})
    am = await server.get_service("public/artifact-manager")
    date = datetime.date.today().isoformat()
    report = await am.create(
        parent_id="bioimage-io/issues",
        alias=f"skill-{date}-bioimageio-models-{slug}",
        type="skill-issue",                       # "website-issue" for the site itself
        # Structural fields only: `list` is open to everyone and returns manifests.
        # `title` and `summary` are free text and go at the top of report.md instead.
        manifest={"name": f"skill-{date}-bioimageio-models-{slug}",
                  "skill": "bioimageio-models", "tags": tags or [],
                  "reported_at": date},
        stage=True,
    )
    put_url = await am.put_file(report.id, file_path="report.md")
    async with httpx.AsyncClient() as c:
        with open(report_md_path, "rb") as f:
            (await c.put(put_url, content=f.read())).raise_for_status()
    await am.commit(report.id)
    return report.id
```

The `report.md` section structure + the full tag list live on the collection manifest — `am.read("bioimage-io/issues").manifest` — fetch from there if this section looks stale.

### Which models are mine

```bash
python "$SKILL_DIR"/scripts/my_models.py            # everything that names you
python "$SKILL_DIR"/scripts/my_models.py --type model --json
```

Needs `HYPHA_TOKEN`. An artifact is yours if **any** of these hold: `created_by` is your account
id, `manifest.uploader.email` is your email, or your name or email appears in `manifest.authors`,
`manifest.maintainers` or `manifest.uploader`.

That last signal is the one that matters and the one a naive query misses. Author entries often
carry a `github_user` and a null `email`, while a Google session carries an email and no GitHub
handle, so the two never meet: for one author on the live collection, matching authors by email
alone finds **0** of their 74 authored artifacts, while the union finds 80. The display name is the
only field that bridges a session and a manifest.

**Being able to edit a model is deliberately not a signal.** "Everything I can write to" looks like
the right rule and is badly wrong: the collection grants each of its reviewers write access on
every model, so for a reviewer that query returns essentially the whole zoo. The script never reads
permissions.

These are the same rules the My Artifacts page applies, so the two agree. Checked, not assumed:
over the same 80 real collection records the script and the website's own matcher return the
identical set of ids, and a name nobody carries returns 0 of the 80.

Three things that will cost you an afternoon otherwise:

- **A token session's `id` is not your account id.** Signed in with a token, which is what any
  script is, `user.id` is ephemeral (`waiting-elderberry-19327878`) and your real account is in
  `user.parent` (`github|12345678`). Filtering `created_by` by `user.id` returns an empty list, not
  an error. The website filters by `id` and is right to: a browser session signs in directly, so
  there `id` IS the account.
- **Pass keyword arguments, not a dict.** `am.list({...})` from Python sends one positional
  argument and the server answers `"Artifact ID must be a string"`. The `_rkwargs` marker you will
  see in the website's TypeScript is a JavaScript-side convention. In Python write
  `am.list(parent_id=..., limit=...)`.
- **One keyword per query.** Hypha ANDs a keyword list, so `[email, name]` returns only artifacts
  carrying both, which for an author whose entries have a null email is none of them. Issue the
  queries separately and merge.

---

## Maintaining your model

Everything above gets a model published. This section is about its life afterwards: changing it, versioning it, and keeping a downloaded copy honest. It applies to a model **you or the user you are working for owns**. For anyone else's model you are a reader, and the published-only rule in Integrity holds.

Every `curl` below was run against the live collection, read-only, on 2026-11-30, and its real
output is shown. The write calls (`edit`, `put_file`, `commit`, `discard`) are NOT run against
the collection anywhere in this file: they are shown as the shape of the call, and the one place
a write was measured, the discard probe further down, used a throwaway in a personal workspace.

### Two version numbers, and which one moves

A published model carries two, and confusing them is the usual cause of a release nobody can cite:

- **The RDF version**, `version:` in your `rdf.yaml` / `bioimageio.yaml`. This is what a citation means.
- **The release list** the Zoo keeps on the artifact, one entry per published release.

Both come from one request, no token needed:

```bash
curl -s https://hypha.aicell.io/bioimage-io/artifacts/affable-shark \
  | python3 -c "import json,sys; d=json.load(sys.stdin); print('rdf version:', d['manifest']['version']); print('releases   :', [v['version'] for v in d['versions']])"
```

```
rdf version: 1.2
releases   : ['v0']
```

A model released more than once shows every entry. Measured on `humorous-crab` on 2026-11-30 at
18:08 UTC: `releases: ['v0', 'v1', 'v2']`, with `manifest.version` reading `1.2` on v0, `1.3` on v1
and `'1.2'` on v2. **Re-run it and you may well see different numbers**, because this is a live
record that its maintainer can release again at any time, and that one did so while this page was
being written. Treat every count and version on this page as a reading taken on 2026-11-30 rather
than a fact about the model.

A new release made through the website is named after the RDF version verbatim **when it is a new
version with a non-empty version field**, so for those the two names stop drifting apart. That is
not universal: v2 above was named `v2`, not `1.2`. Models released before that keep their `v0` / `v1` names deliberately: renaming a published identifier would move a citation that already exists.

### Changing weight files means a new release

**Bump `version` in the descriptor first, and do not rely on being stopped if you forget.** Through
the website, publishing a release can be refused with `This model already has a published version
<v>. Bump the version field in the RDF before publishing a new one`. Two releases claiming one
version number cannot be told apart afterwards, which is what the guard is for.

⚠ **That guard fires far less often than it reads.** It refuses only when the descriptor's version
string EQUALS the name of an existing release. Releases made before the naming change are called
`v0`, `v1` and so on, so for most of the collection a version like `1.3` is never in that list and
an unbumped publish is not refused at all. It compares equality and never order, so it also permits
a version that goes DOWN: measured on 2026-11-30, a release took a published model from `1.3` to
`'1.2'` and nothing objected. Bump deliberately; the guard is a backstop for one narrow case, not a
check that your version makes sense.

**That guard lives in the website, not in the service.** A direct `commit()` is not refused, so an agent publishing through the API gets no warning at all and has to bump the version itself.

**Changing a weight file obliges you to update its `sha256` in the descriptor.** The descriptor declares `weights.<fmt>.sha256` for its own source file, so a new weight with the old hash fails the model's own declared check. Measured on a model published this way: the descriptor declared `c155a21c9c0c...` while the new weight file hashed to `32b92ab64959...`. The architecture entry's `sha256` covers a different file and stays valid as long as you do not touch that file.

**Edit the descriptor surgically rather than round-tripping the YAML.** A `yaml.safe_dump` of one model's `rdf.yaml` was semantically identical, verified by a deep walk, and still rewrote 4344 characters into 5629 by expanding every flow mapping into block style. For a published record that turns a two-line change into a whole-file diff. Replace the hash string and insert the `version:` key as text.

Then publish a **new release**, not an edit of the old one. Editing an already-published version in place blocks weight-file changes on purpose: the weights are what a citation of that version promises, and swapping them underneath it makes every result anyone already published with it unreproducible.

**A new release inherits nothing, and this is the one that silently publishes a broken model.** `commit` copies no files, and the service has no copy method, so a release contains exactly what was uploaded into it. Measured while publishing six models this way: each one needed all 13 of its files re-uploaded, not just the 2 weights that had changed. Upload only the changed weight and you publish a model with no documentation, no covers and no test tensors, and every call returns success.

The website does the copying for you, with a "Copy existing files to new version" option that is on by default and that names any file it could not copy. Through the API it is your job.

### The release cycle through the API

```
edit(artifact_id=..., version="new", stage=True)   a private staged release. The published
                                                   path keeps serving the old bytes until commit
put_file(artifact_id=..., file_path=...)           returns a presigned PUT url, one per file
commit(artifact_id=...)                            publishes it as the new latest
```

Save is `put_file` plus `edit` into the staged release, and publish is `commit`. **Whether a reader sees your unpublished work before that `commit` depends on which kind of stage you opened**, and the answer for an in-place edit is not the one most people assume. See "What Save and Discard actually expose" below before relying on either.

Two traps, both measured:

⚠ **Check the status code of the PUT, every time.** Uploading to a presigned URL can fail in a way that looks like success if you ignore the response. One measured case: publishing new versions of models in the collection, a `urllib` PUT was rejected with 403 while `curl -X PUT --upload-file` of the same bytes succeeded, the likely cause being a default `Content-Type` the URL was not signed for, and the 403 reads as a missing upload permission rather than as a header problem.

It is not universal: a separate probe uploading to an artifact in a personal workspace with a bare `urllib` PUT had its bytes arrive intact. So the condition is not pinned down, which is exactly why the instruction is to read the status rather than to prefer one client. A helper that returns the status as a string and never checks it will publish a version with files missing.

⚠ **`edit(config=...)` replaces `config` wholesale.** Its own docstring says the values "fully replace existing values... they are not deep-merged", so a partial write deletes everything else under `config`. A full round-trip of `config.permissions` silently dropped an `attach` entry that could not then be written back. Prefer the in-place manifest edit for descriptive changes and keep away from `config` unless you have the whole object.

List what the previous release holds, so you know what has to be carried over:

```bash
curl -s https://hypha.aicell.io/bioimage-io/artifacts/affable-shark/files/ \
  | python3 -c "import json,sys; [print(f\"{e['type']:9} {e['name']:28} {e.get('size')}\") for e in json.load(sys.stdin)]"
```

```
file      cover.png                    89114
file      documentation.md             1571
file      rdf.yaml                     4656
file      sample_input_0.tif           65824
file      sample_output_0.tif          524718
file      test_input_0.npy             262272
file      test_output_0.npy            524416
file      unet.py                      20934
file      weights-torchscript.pt       115899173
file      weights.pt                   115785997
file      zero_mean_unit_variance.ijm  845
directory new-dir                      None
```

The **trailing slash matters**: `files/` returns the listing, `files` without it returns `404 File not found`. Entries of type `directory` are not walked for you, so a nested path needs another request for that subdirectory.

### A new release keeps ONLY the files you upload into it

This is the single most expensive thing to get wrong in the release cycle, because it does not
fail. It publishes.

A staged new release starts **empty**. `commit` publishes exactly what you put into it, so every
file whose bytes did not change still has to be re-uploaded, or it is simply not in the new
release. Measured on a throwaway artifact, two files, a new version re-uploading only one of them:

```
v0 (committed)                               ['alpha.txt', 'beta.txt']
v1, after re-uploading ONLY alpha.txt        ['alpha.txt']
```

`beta.txt` did not survive, and nothing warned. The earlier release still holds both, so the file
is not destroyed, but the model people now download has lost it. For a real model that is the
documentation, the covers, the sample images or a second weight format quietly disappearing from
the release that becomes latest.

⚠ **Never call `remove_file` for a file you did not upload into the new release.** To drop a file,
leave it out. Asked to remove one that is not in the staged release, the server says yes and, with
the next `commit`, deletes it from the PUBLISHED release. A second `remove_file` for the same file
does this too, for example a retry after a lost answer. Measured on a throwaway artifact: the file
was gone from `v0`.

So before you commit a new release, list what the previous one holds (the `files/` request above)
and make sure every entry is either re-uploaded or deliberately dropped. Weights are the painful
part: carrying a 100 MB file means downloading and re-uploading it, because there is no server-side
copy between versions. `put_file` takes no source argument, `duplicate` copies whole artifacts
rather than files between versions, and the only tree-copying code in the server is in the
git-storage path, which these S3-backed artifacts do not use.

If you only need to change the description, the covers or the documentation, do not open a new
release at all. Edit in place, below.

### Do not leave a model staged

A staged edit is not a neutral resting state, and leaving one open is the most common way to make
a mess somebody else has to clean up.

Finish every edit you start, with `commit` to publish it or `discard` to drop it. Two reasons, both
specific to this collection rather than general tidiness:

- **An in-place stage is already public.** The bytes you uploaded are served to everyone reading
  the published model from the moment you save them, as measured in "What Save and Discard actually
  expose" below. A half-finished in-place edit left open is a half-finished model in front of users.
- **A draft nobody owns blocks the next person.** The website offers an editor who finds a model
  already staged a way to publish or discard it, precisely because somebody left one behind. The
  reviewer flow and the duplicate scans also have to reason about it.

If a run of yours fails part way through, discard rather than abandoning it:

```
discard(artifact_id=...)       returns the artifact to its last committed state
```

And check before you walk away. The check is `staging`, which is `null` when there is no draft and
a list when there is, but **it has to be a STAGED read, or the check always says "nothing staged"**:

```python
st = (await am.read(artifact_id=..., stage=True))["staging"]     # or version="stage"
if st is not None:
    raise SystemExit(f"a draft is still open: {st}")
```

A plain `am.read(artifact_id=...)` returns the published record, and that record reports
`staging: null` whether or not a draft is open. Measured across nine states on a throwaway
artifact, the plain read said `None` in all nine, including with an in-place draft open and a file
already uploaded into it. So the obvious version of this check is not a weak check, it is no check
at all: it passes every time, including the one time you needed it to stop you.

The staged read also tells you WHICH kind of draft you left open, in the marker entry:

```
created staged, no files          [{'_intent': 'new_version'}]
staged, one file put              [{'path': 'alpha.txt'}, {'_intent': 'new_version'}]
committed, no draft               None
in-place draft open, no files     [{'_intent': 'edit_version'}]
in-place draft, one file put      [{'path': 'alpha.txt'}, {'_intent': 'edit_version'}]
after discard                     None
```

`edit_version` is the in-place kind, the one that is already public, so a leftover
`edit_version` draft is the urgent one. See the note below about `staging` being a list rather
than a mapping.

On the RPC both `stage=True` and `version="stage"` select the draft and agree entry for entry. Do
not carry that over to the HTTP route, where `?stage=true` is ignored and only `?version=stage`
selects it, as the reads at the top of this skill show.

### The website is the other route, and the rules it enforces are the same ones

A maintainer can edit through this API or through the model's page on bioimage.io. The guarantees
that matter are the same either way, and it is worth knowing them before you choose:

- **A new release is for what the model does.** New or changed weight files mean a new release.
  Descriptions, documentation, covers, tags, authors and links are in-place changes.
- **Publishing is not reversible.** There is no undo after a commit. The previous release remains
  in the version list, but the model people fetch as latest has changed, and anyone who pulled it
  in between has those bytes. Confirm before committing rather than after.
- **Discard is the only way back, and only before the commit.** See the caution below: for an
  in-place edit of a published model, treat it as immediately public and not reliably undoable, and
  use a new release for anything you would want to take back.

Where the website's edit page differs is in how it gets there, not in what it guarantees: it holds
your changes in the browser until you save, so nothing reaches the server while you are still
working. A script has no equivalent. Every `put_file` you make is a write, so sequence your uploads
so the descriptor goes last and the model is never published referring to files that are not there
yet.

### Changes that need no new release

Documentation, covers, tags, authors, links, the description: change these in place. An in-place edit overwrites the latest released version and the release list does not grow, which is what you want for a typo or a better cover. The version number is for what the model **does**, not for how it is described.

The call, which is the same three steps with `version` left out:

```
edit(artifact_id=..., manifest=..., stage=True)   an in-place staged edit of the latest release
put_file(artifact_id=..., file_path=...)          only for files whose bytes change
commit(artifact_id=...)                           overwrites that release
```

`edit()` accepts `version` as `None`, `"new"` or `"stage"`. Leaving it out is what makes this in place rather than a new release. Read the warning below before using it on a published model.

### Telling what a pending change will do before you publish it

A read always carries a `staging` key. It is `null` when there is no draft and a list of pending paths when there is, so test it for non-null rather than for being there. Inside that list, a marker entry carries the intent of the pending publish:

- `edit_version` overwrites the latest released version in place.
- `new_version` appends a fresh release.
- `new_artifact` is a draft that has never been released.

Read that field before publishing rather than inferring it from which button you pressed.

### What Save and Discard actually expose

For a **new release** (`version="new"`), nothing a reader of the published model sees changes until `commit`. That is the safe shape and the one to prefer.

For an **in-place staged edit**, it is not true, and the difference is worth stating plainly because it is the opposite of what "staged" suggests: **the staged bytes are served to everyone reading the published artifact straight away.** Measured on Hypha with a throwaway artifact, two files, one edited during the stage and one not, every read authenticated and pinned to the committed version:

```
after commit            edited.txt = V0-EDITED-ORIGINAL    untouched.txt = V0-UNTOUCHED-ORIGINAL
staged, before discard  edited.txt = STAGED-REPLACEMENT    untouched.txt = V0-UNTOUCHED-ORIGINAL
after discard           edited.txt = V0-EDITED-ORIGINAL    untouched.txt = V0-UNTOUCHED-ORIGINAL
```

So an in-place stage is public the moment you save it, and `discard` put the committed bytes back rather than destroying them.

⚠ **Two cautions on that measurement, because it is narrower than it looks.** It was taken on a generic artifact in a personal workspace, not on a model in the collection, so it describes Hypha and not the website's model flow, which goes through different code and different permissions. And the website's own Discard button is **disabled**, with the stated reason that discard on an in-place edit deletes committed files without restoring them: that is the opposite of what the probe above saw, and the contradiction is unresolved. Until it is, treat an in-place edit of a published model as immediately public and not reliably undoable, and use a new release for anything you would want to take back.

**`staging` is a LIST, and the marker is one entry in it.** Reading it as a mapping is the obvious mistake. In Python it is at least loud: `staging.get("_intent")` raises `AttributeError: 'list' object has no attribute 'get'`, so you find out immediately. The silent version is the one to watch for: a guarded read such as `isinstance(staging, dict) and staging.get("_intent")` returns `False`, and a property read in JavaScript (`staging._intent`) returns `undefined`, whatever the server sent. Both are falsy, so a truth test on them looks like "no intent" rather than like a bug. Measured on `humorous-crab` on 2026-11-30, when its draft carried 13 entries:

```python
st = read(artifact_id=..., version="stage")["staging"]   # a list
intent = next((e["_intent"] for e in st if isinstance(e, dict) and "_intent" in e), None)
# -> 'new_version'
```

Find it by scanning the list, which is what the website does too.

### Working with a downloaded model, and noticing when it goes stale

A cached copy has no way of knowing the model moved on. Three signals can tell you, and they catch different things, so which one you need depends on what changed. **No single one of them is sufficient.**

| signal | where it lives | catches | misses |
|---|---|---|---|
| `manifest.version` | the descriptor | a new release, when the author bumped it | an in-place edit, and an author who did not bump |
| `weights.<fmt>.sha256` | the descriptor | changed bytes in a file that declares a hash | every file that declares none |
| `last_modified` | the `files/` listing | any file whose bytes were replaced | a DELETED file, which no longer appears in the listing at all, and it cannot tell a published change from an open in-place draft |

**What the BioEngine model runner actually does**, since the row asks for the equivalent and it is worth copying rather than guessing: it compares each file's `last_modified` from the `files/` listing against a `.file_metadata.json` it stores beside the cache, and it also looks for files that have been deleted. It uses neither the version nor any sha256.

The weak check is the version: compare the `manifest.version` you recorded when you downloaded against the published one. It catches a new release but not an in-place edit, since an in-place edit deliberately leaves the version alone. It is also only a label somebody typed: six models published recently claimed `1.3` for months while holding the bytes of version 1.

It is weaker still than that, and the reason is not obvious from one model. `manifest.version` has no agreed type across the collection, and a quarter of the time there is nothing to compare. Counted over every published model, with no token:

```
185 published models
  str     102   e.g. modest-octopus -> '0.1.3'
  int      44   e.g. hiding-blowfish -> 1
  float    14   e.g. affable-shark -> 1.2
  absent   25   e.g. self-disciplined-blowfish -> None
```

So the obvious comparison is wrong in two ways that both look like "not stale":

```python
1.3 == "1.3"    # False, same version, different type
"1.3" < 1.4     # TypeError: '<' not supported between instances of 'str' and 'float'
```

Compare `str(version)` against `str(version)` if you compare at all, treat an absent version as "unknown, re-check the hash" rather than as unchanged, and never order these values. Twenty-five models cannot answer the version question at all, which is the strongest argument for the hash below.

**The hash is the strongest check, and it covers fewer files than you would expect.** A `sha256` is declared only where the descriptor uses a file descriptor: the weights, the architecture, the test and sample tensors, the attachments. On `affable-shark`, `covers` is the plain string `["cover.png"]` and `documentation` is the plain string `"documentation.md"`, and **neither declares a hash**. Those are exactly the files the "Changes that need no new release" section above edits in place, so the hash check cannot see the one kind of staleness that section creates. Use `last_modified` for them.

Per file that does declare one:

```bash
MODEL=affable-shark
declared=$(curl -s "https://hypha.aicell.io/bioimage-io/artifacts/$MODEL" \
  | python3 -c "import json,sys; print(json.load(sys.stdin)['manifest']['weights']['pytorch_state_dict']['architecture']['sha256'])")
local=$(sha256sum unet.py | cut -d' ' -f1)
echo "declared $declared"
echo "local    $local"
[ "$declared" = "$local" ] && echo "current" || echo "STALE, re-download"
```

On a freshly downloaded copy:

```
declared 7f5b15948e8e2c91f78dcff34fbf30af517073e91ba487f3edb982b948d099b3
local    7f5b15948e8e2c91f78dcff34fbf30af517073e91ba487f3edb982b948d099b3
current
```

Then with one line appended to that same file, which is the half that proves the check works:

```
declared 7f5b15948e8e2c91f78dcff34fbf30af517073e91ba487f3edb982b948d099b3
local    0233b23060c2d258c604324a3a0c622da6b4e328f2a10a12c006bc0e6273355d
STALE, re-download
```

A check that cannot report a stale copy is not a check, so alter a byte and watch it say so before trusting it in a pipeline.

**For every other file, compare `last_modified` from the listing**, which is what the runner does and what catches an in-place edit of documentation or a cover:

```bash
curl -s https://hypha.aicell.io/bioimage-io/artifacts/humorous-crab/files/ \
  | python3 -c "import json,sys; [print(e['name'], e['last_modified']) for e in json.load(sys.stdin) if e['name']=='documentation.md']"
```

```
# read 2026-11-30
documentation.md 1796059180.743
```

Store that number beside the cached file and compare on the next run. A newer value means the bytes were replaced, whether or not anybody touched the version.

If the number differs from the one above, the file was replaced after these notes were written. That is the check working, not a broken command.

**Pinning a version, and a typo that does not look like one.** The plain file route serves the latest release; `?version=vN` pins one:

```
documentation.md              -> 206
documentation.md?version=v0   -> 206
documentation.md?version=v1   -> 206
documentation.md?version=v9   -> 500
documentation.md?version=nonsense -> 500
```

⚠ An unknown version answers **500, not 404**. A downloader that retries on 5xx will retry a typo for ever, so treat 500 from this route as a bad version name rather than a server to wait for.

**Checking a large weight file without downloading it.** `HEAD` is refused on the file route (`405`), so ask for one byte and read the total out of the range header:

```bash
curl -s -r 0-0 -D - -o /dev/null \
  https://hypha.aicell.io/bioimage-io/artifacts/affable-shark/files/weights.pt | grep -i content-range
```

```
content-range: bytes 0-0/115785997
```

A size that differs from your copy proves it is stale; a size that matches proves nothing, so fall back to the hash when it matters. **Re-download is the plain file route** with no stage argument anywhere in it. That is the published
copy in the ordinary case, but not "by definition": while the author has an in-place staged edit
open, that same route serves the staged bytes, as measured above. There is no argument you can add
to avoid it, and pinning `?version=` to the current release does not help either. If you are
refreshing a cache at a moment that matters, check the hash you end up with against the descriptor
rather than trusting the route.

## If Stuck (after 3 retries at any phase)

1. Summarize the exact error and what you tried
2. Check [references/success-examples.md](https://bioimage.io/skills/bioimageio-models/references/success-examples.md) for similar cases
3. Tell the user the specific manual step needed
4. File a GitHub issue (Phase 7) with the error details
5. Share a pre-filled issue URL with the user so they can provide more context

---

## Key Reference Files

This table is the **complete inventory** of the skill directory. The skill is served as flat files
from a static host, so there is no directory listing to browse — if a file is not listed here, it
does not exist, and everything that does exist is listed here. Fetch any of them with
`curl -sSL <url>` (not WebFetch — see the note at the top).

| File | When to Read |
|------|-------------|
| [references/model-spec-reference.md](https://bioimage.io/skills/bioimageio-models/references/model-spec-reference.md) | Writing `rdf.yaml` — all fields explained |
| [references/example-rdf.yaml](https://bioimage.io/skills/bioimageio-models/references/example-rdf.yaml) | Annotated example to copy from |
| [references/architecture-rules.md](https://bioimage.io/skills/bioimageio-models/references/architecture-rules.md) | `pytorch_state_dict` architecture `.py` constraints, allowed packages, Bad/Good examples |
| [references/custom-processing.md](https://bioimage.io/skills/bioimageio-models/references/custom-processing.md) | Custom pre/postprocessing ops (Cellpose flow dynamics, StarDist NMS, custom normalizers), the SHA256 security model, and inline `.py` vs. registered patterns (spec 0.5.10+) |
| [references/submission-guide.md](https://bioimage.io/skills/bioimageio-models/references/submission-guide.md) | Hypha API calls for submission |
| [references/audit-templates.md](https://bioimage.io/skills/bioimageio-models/references/audit-templates.md) | `gh issue create` bodies for Phase 7 audit + success-example append template |
| [references/success-examples.md](https://bioimage.io/skills/bioimageio-models/references/success-examples.md) | Real worked examples from past submissions |
| [scripts/hypha_login.py](https://bioimage.io/skills/bioimageio-models/scripts/hypha_login.py) | Log in to Hypha and save token to `.env` |
| [scripts/compute_sha256.py](https://bioimage.io/skills/bioimageio-models/scripts/compute_sha256.py) | SHA256 hash utility |
| [scripts/generate_test_tensors.py](https://bioimage.io/skills/bioimageio-models/scripts/generate_test_tensors.py) | Generate test_input/output .npy files |
| [scripts/validate_package.sh](https://bioimage.io/skills/bioimageio-models/scripts/validate_package.sh) | One-shot validation runner |
| [scripts/upload_model.py](https://bioimage.io/skills/bioimageio-models/scripts/upload_model.py) | Phase 5 — create the staged draft and upload the package |
| [scripts/submit_for_review.py](https://bioimage.io/skills/bioimageio-models/scripts/submit_for_review.py) | Phase 6b — flip `status: draft -> in-review` |
