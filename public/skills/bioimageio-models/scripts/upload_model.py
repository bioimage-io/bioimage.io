#!/usr/bin/env python3
"""
upload_model.py — Upload a validated model package to the BioImage Model Zoo.

Usage:
    python hypha_login.py             # writes ./.env, mode 0600
    set -a; . ./.env; set +a          # puts HYPHA_TOKEN in the environment
    python upload_model.py <package_dir>

The token is read from $HYPHA_TOKEN only. It is deliberately NOT a command-line
option: arguments are readable from the process list by any other user on the
machine, which is the same exposure hypha_login.py refuses for its own input.

What it does (and deliberately does NOT do):
  1. Loads the package's rdf.yaml as the manifest.
  2. Creates a STAGED artifact under bioimage-io/bioimage.io with status "draft".
     - Sets `id` / `id_emoji` from the generated alias in the manifest and in the
       uploaded rdf.yaml (the local file is not changed); the website editor
       rejects RDF edits until both match. Otherwise rdf.yaml is uploaded verbatim.
     - `status` is an app-level review field kept only in the Hypha manifest,
       never written into the RDF file (bioimageio.spec's ModelDescr is a closed
       schema and rejects unknown top-level fields).
     - Reviewers are granted `rw+` on the model FROM CREATION via config.permissions.
       create() writes config straight into the enforced base config while the
       artifact stays staged/versionless, so reviewers can edit the model at every
       review stage without anyone committing (or publishing) it. This is the ONE
       frontend/API-reachable moment to grant enforced perms without publishing:
       a later stage=False edit would mint a version (publish); a staged edit is
       silently unenforced.
  3. Uploads every file in the package. Anything at or above 16 MiB goes as a
     multipart upload, streamed from disk a part at a time, each part retried
     on its own with backoff and a timeout sized to the part.
  4. Does NOT commit and does NOT set status to in-review. The model stays a
     staged draft. Run `submit_for_review.py` when you're ready for curator review.

Prints the artifact id — you need it for submit_for_review.py.
"""
import argparse
import asyncio
import json
import os
import sys
from pathlib import Path

SERVER_URL = "https://hypha.aicell.io"
PARENT_ID = "bioimage-io/bioimage.io"  # the main Zoo collection

# The oldest hypha-rpc shown to finish a large upload. Measured, not inferred: on one 5 GB
# package sent as 320 parts, 0.1.12 uploaded every part and then lost the upload at 607.5 s
# on the call that joins them, because the server closes an idle RPC connection after 600 s
# with `1001 (going away) Idle timeout (600s)`; 0.21.47 completed the same file in 632.1 s
# and it read back byte-identical. Nothing between those two was tested, so this is the
# oldest version KNOWN to work rather than the oldest that does.
#
# Keep in step with the floor quoted in hypha_login.py, SKILL.md and
# references/submission-guide.md.
MIN_HYPHA_RPC = (0, 21, 47)

# Permission codes that mark a collection member as a model-zoo reviewer.
# (`r` = public read, `@` = a list of specific readers — neither is a reviewer.)
REVIEWER_CODES = {"rw", "rw+", "*"}
REVIEWER_GRANT = "rw+"  # read/write, NOT delete — what each reviewer gets on the model

# File extensions that count as model weights (higher download weight = ranks
# higher in the popularity sort).

# --- Large-file upload -------------------------------------------------------
# A single PUT of a whole weights file is what made uploads fail: the request
# dies with SSLEOFError, stalls part way, or ends in httpx.ReadError, while small
# files to the same draft succeed. Anything at or above the threshold is sent as
# a multipart upload instead, one part at a time, each part retried on its own.
#
# PART_SIZE is 16 MiB: S3 requires at least 5 MiB for every part but the last,
# and allows at most 10,000 parts, so 16 MiB covers files up to 156 GiB while
# keeping a failed part cheap to resend.
MIN_PART_SIZE = 16 * 1024 * 1024         # the floor, used for everything normal
MULTIPART_THRESHOLD = MIN_PART_SIZE      # below this one PUT is simpler and fine
MAX_PARTS = 10_000                       # the server rejects more than this
S3_MIN_PART = 5 * 1024 * 1024            # S3's own floor for a non-final part
S3_MAX_PART = 5 * 1024 * 1024 * 1024     # and its ceiling for any part

# Backwards-compatible name: the part size for an ordinary file.
PART_SIZE = MIN_PART_SIZE

# Parts go up CONCURRENTLY, because a foundation-model checkpoint is hundreds of
# parts and sending them one at a time makes a multi-gigabyte upload take as
# long as the sum of every round trip. Bounded, not unbounded: too many parallel
# PUTs on a domestic link is how you reproduce the stall this change is meant to
# fix, and each in-flight part also costs its own buffer in memory.
PART_CONCURRENCY = 4

# Retries apply per part, not per file, so a 5 GB upload does not restart
# because one part timed out. Transient network faults and 5xx are retried;
# a 4xx is a real refusal and is raised at once.
MAX_ATTEMPTS = 5
BACKOFF_BASE = 2.0                       # seconds: 2, 4, 8, 16

# Presigned part URLs expire. The default in the backend is one hour, which is
# not enough for a slow link and a multi-gigabyte package, so ask for longer and
# derive it from the actual size rather than hoping.
URL_EXPIRY_FLOOR = 3600
URL_EXPIRY_PER_GB = 3600


def _require_hypha_rpc() -> None:
    """Refuse to start an upload on a hypha-rpc that cannot finish one."""
    try:
        import importlib.metadata as _md
        raw = _md.version("hypha-rpc")
    except Exception:
        return  # Cannot tell; do not block an upload over a missing metadata file.
    parts = []
    for chunk in str(raw).split(".")[:3]:
        # LEADING digits only, stopping at the first non-digit. Joining every digit in the
        # chunk instead reads "4rc9" as 49, so 0.21.4rc9 -- a release candidate of a version
        # BELOW the floor -- compared as 0.21.49 and was allowed through, while plain 0.21.4
        # was correctly refused.
        digits = ""
        for ch in chunk:
            if not ch.isdigit():
                break
            digits += ch
        if not digits:
            return  # Unparseable (a dev build, say). Let it run rather than guess.
        parts.append(int(digits))
    if tuple(parts) >= MIN_HYPHA_RPC:
        return
    need = ".".join(str(n) for n in MIN_HYPHA_RPC)
    sys.exit(
        f"hypha-rpc {raw} cannot complete a large upload: the server closes the idle RPC\n"
        f"connection after 600 s, so the parts upload and the call that joins them fails.\n"
        f"Install at least {need} (it needs Python 3.9+):\n"
        f'    pip install -U "hypha-rpc>={need}"\n'
        f"If pip refuses, you are on Python 3.8 or older and need a newer Python first."
    )


def find_id_emoji(collection_config: dict, model_type: str, short_id: str) -> str:
    """Emoji for a generated id like "naked-rabbit" (port of Upload.tsx findEmoji)."""
    category = {"model": "animal", "application": "object", "dataset": "fruit"}.get(model_type)
    id_parts = collection_config.get("id_parts") or {}
    nouns = id_parts.get(category) or []
    noun = short_id.split("-")[-1]
    return id_parts[f"{category}_emoji"][nouns.index(noun)] if noun in nouns else "🦒"


def set_rdf_ids(rdf_text: str, short_id: str, id_emoji: str) -> str:
    """Return rdf.yaml text with top-level `id` / `id_emoji` set, all other lines unchanged.

    A line edit, not a PyYAML load/dump: RDFs are YAML 1.2 and a PyYAML round
    trip silently rewrites some fields (timestamps, booleans, null forms).
    ponytail: assumes any existing top-level id / id_emoji is a one-line scalar.
    """
    lines = [
        line for line in rdf_text.splitlines(keepends=True)
        if not line.startswith(("id:", "id_emoji:"))
    ]
    if lines and not lines[-1].endswith("\n"):
        lines[-1] += "\n"
    # JSON strings are valid YAML double-quoted scalars.
    lines.append(f"id: {json.dumps(short_id)}\n")
    lines.append(f"id_emoji: {json.dumps(id_emoji, ensure_ascii=False)}\n")
    return "".join(lines)


def _part_size_for(total_bytes: int) -> int:
    """Part size for a file, grown so the part count stays under the server's cap.

    At the 16 MiB floor the 10,000-part limit tops out at about 156 GiB, and a
    file past that used to fail outright. Rather than refuse, grow the part size
    just enough: the part count is what the server caps, not the part size.
    Rounded up to a MiB so the numbers stay readable in the log.
    """
    size = MIN_PART_SIZE
    if total_bytes > MIN_PART_SIZE * MAX_PARTS:
        needed = -(-total_bytes // MAX_PARTS)          # ceil division
        size = max(MIN_PART_SIZE, -(-needed // (1024 * 1024)) * 1024 * 1024)
    assert size >= S3_MIN_PART
    # S3 caps a single PART at 5 GiB as well as flooring it at 5 MiB, and growing the part size
    # to dodge the 10,000-part limit walks straight into that ceiling: past 10,000 * 5 GiB there
    # is no legal part size at all. The assert above only checks the floor, so without this a file
    # that large would be cut into parts S3 refuses, and it would refuse them on COMPLETION, after
    # every byte had been sent. Say so before sending anything instead.
    if size > S3_MAX_PART:
        raise ValueError(
            f"file of {total_bytes} bytes cannot be uploaded: it needs {size}-byte parts, above "
            f"S3's {S3_MAX_PART}-byte maximum per part"
        )
    return size


def _expiry_for(total_bytes: int) -> int:
    """How long the presigned URLs must stay valid, from the size actually sent."""
    gigabytes = total_bytes / (1024 ** 3)
    return int(URL_EXPIRY_FLOOR + URL_EXPIRY_PER_GB * gigabytes)


def _timeout_for(part_bytes: int) -> "httpx.Timeout":
    """A timeout sized to the part, not a flat number.

    The old code used one 300 s timeout for the whole file, which is both too
    long for a 2 MB file and too short for a slow 5 GB one. Allow 60 s of
    connect/handshake plus 30 s per MiB, with a floor so tiny parts still get a
    sane window.
    """
    import httpx

    seconds = max(120.0, 30.0 * (part_bytes / (1024 * 1024)))
    return httpx.Timeout(connect=60.0, read=seconds, write=seconds, pool=60.0)


#: 4xx codes that ARE worth retrying, against the general rule below.
#: 408 is the server saying the request timed out, 429 is it saying to slow down.
#: Both are explicitly temporary, and a proxy in front of the object store can
#: emit either even when the store itself would have said 503.
RETRYABLE_4XX = frozenset({408, 429})


async def _put_with_retry(client, url: str, data: bytes, what: str) -> str:
    """PUT one body, retrying transient faults. Returns the response ETag.

    Retries a connection error, a timeout, any 5xx, and the two 4xx codes that
    mean "temporary" (see RETRYABLE_4XX). Every other 4xx is NOT retried: it
    means the request itself is wrong (expired URL, bad signature, refused by
    policy) and resending it only wastes the user's time.

    The timeout is set PER REQUEST from this body's size. It used to be set once
    on the client from the PART_SIZE constant, which meant every part ran under
    the same flat window no matter how big it was: fine at the usual 16 MiB, but
    a 525 MiB part on a slow link got the same 480 s, which is a 1.1 MB/s floor.
    That defeated the adaptive part sizing it was supposed to support.
    """
    import httpx

    last = None
    for attempt in range(1, MAX_ATTEMPTS + 1):
        try:
            resp = await client.put(url, content=data, headers={"Content-Type": ""},
                                    timeout=_timeout_for(len(data)))
            if resp.status_code >= 500 or resp.status_code in RETRYABLE_4XX:
                raise httpx.HTTPStatusError(
                    f"server error {resp.status_code}", request=resp.request, response=resp
                )
            resp.raise_for_status()
            etag = (resp.headers.get("ETag") or resp.headers.get("etag") or "").strip('"')
            return etag
        except httpx.HTTPStatusError as exc:
            code = exc.response.status_code if exc.response is not None else 0
            if code < 500 and code not in RETRYABLE_4XX:
                # Do NOT re-raise httpx's own error here. Its message embeds the full URL, and
                # these are presigned: the signature is in the query string, so a refused upload
                # would print a working credential into the contributor's terminal and into any
                # log or issue they paste it into. Report the part and the status instead, which
                # is also what they need to act on.
                raise RuntimeError(
                    f"{what}: upload refused with HTTP {code}; not retried, because a {code} "
                    f"means the request itself cannot succeed (an expired link, a bad signature "
                    f"or a permission problem). Re-run the upload to get fresh links."
                ) from None
            last = exc
        except (httpx.TransportError, httpx.TimeoutException) as exc:
            last = exc
        if attempt < MAX_ATTEMPTS:
            delay = BACKOFF_BASE ** attempt
            print(f"    {what}: attempt {attempt} failed ({type(last).__name__}); "
                  f"retrying in {delay:.0f}s")
            await asyncio.sleep(delay)
    raise RuntimeError(f"{what}: giving up after {MAX_ATTEMPTS} attempts: {last!r}")


async def _upload_single(client, am, artifact_id: str, rel_path: str,
                         data: bytes, weight: float) -> None:
    """Small file: one presigned PUT, still retried."""
    url = await am.put_file(artifact_id=artifact_id, file_path=rel_path,
                            download_weight=weight)
    await _put_with_retry(client, url, data, rel_path)


async def _upload_multipart(client, am, artifact_id: str, rel_path: str,
                            source, size: int, weight: float) -> None:
    """Large file: multipart upload, parts sent concurrently, each retried alone.

    `source` is either a Path to stream from disk, or bytes already in memory
    (the rewritten rdf.yaml). Reading per part matters: the old code called
    read_bytes() on the whole file, so an 85 MB weights file became an 85 MB
    buffer before a single byte moved. Here at most PART_CONCURRENCY parts are
    resident at once. That bound is PART_CONCURRENCY x the part size, so it is
    flat at 64 MiB for anything up to 156 GiB, and grows with the part size above
    that: about 420 MiB for a 1 TiB file and 2.1 GiB for a 5 TiB one. Still far
    below holding the whole file, which is what the single-PUT path did, but not
    constant, so it is stated rather than rounded off to "whatever the size".

    There is no abort call in the artifact service's API, only start and complete,
    so a multipart upload that fails partway cannot be torn down from here. The
    parts already sent stay until the draft itself is discarded or deleted. On a
    store that is short of space that is worth knowing, so discard a draft whose
    upload failed rather than retrying into the same one indefinitely.
    """
    part_size = _part_size_for(size)
    part_count = (size + part_size - 1) // part_size
    if part_count > MAX_PARTS:            # cannot happen via _part_size_for; a guard, not a path
        raise RuntimeError(
            f"{rel_path} is {size} bytes, which still needs {part_count} parts and the "
            f"server allows {MAX_PARTS}."
        )
    started = await am.put_file_start_multipart(
        artifact_id=artifact_id,
        file_path=rel_path,
        part_count=part_count,
        download_weight=weight,
        expires_in=_expiry_for(size),
    )
    upload_id = started["upload_id"]
    part_urls = {p["part_number"]: p["url"] for p in started["parts"]}
    # Check the server gave us a URL for every part BEFORE uploading any of them.
    # Without this, a short or renumbered list fails as a bare `KeyError: 4` partway
    # through, after several parts have already gone up, and a contributor has no way
    # to tell from that whether retrying is worth anything. The later
    # `len(results) != part_count` check cannot catch it: gather() propagates the
    # KeyError before that line is ever reached.
    missing = sorted(set(range(1, part_count + 1)) - set(part_urls))
    if missing:
        raise RuntimeError(
            f"{rel_path}: the server started a multipart upload but returned "
            f"{len(part_urls)} part URL(s) for {part_count} part(s); "
            f"missing part number(s) {missing[:10]}. Nothing was uploaded."
        )
    print(f"    multipart: {part_count} part(s) of up to {part_size // (1024*1024)} MiB, "
          f"{PART_CONCURRENCY} at a time")

    def read_part(number: int) -> bytes:
        offset = (number - 1) * part_size
        if isinstance(source, (bytes, bytearray)):
            return bytes(source)[offset:offset + part_size]
        with open(source, "rb") as handle:     # a handle per part: concurrent
            handle.seek(offset)                # readers must not share a cursor
            return handle.read(part_size)

    done = 0
    results: dict[int, str] = {}
    semaphore = asyncio.Semaphore(PART_CONCURRENCY)

    async def one(number: int) -> None:
        nonlocal done
        async with semaphore:
            chunk = await asyncio.get_event_loop().run_in_executor(None, read_part, number)
            etag = await _put_with_retry(
                client, part_urls[number], chunk,
                f"{rel_path} part {number}/{part_count}",
            )
            if not etag:
                raise RuntimeError(
                    f"{rel_path} part {number}: the server returned no ETag, so the "
                    f"upload cannot be completed."
                )
            results[number] = etag
            done += 1
            if part_count <= 8 or done % 10 == 0 or done == part_count:
                print(f"    {done}/{part_count} parts uploaded")

    # Cancel the siblings when one part gives up, and WAIT for them before raising.
    # A plain gather() propagates the first error but leaves the other parts running,
    # so they keep PUTting into a client that is already closing. What the contributor
    # then sees is the real error buried under a ReadError from an unrelated part, and
    # a backoff message printed after the script has already decided to stop.
    tasks = [asyncio.ensure_future(one(n)) for n in range(1, part_count + 1)]
    try:
        await asyncio.gather(*tasks)
    except BaseException:
        for task in tasks:
            if not task.done():
                task.cancel()
        # Swallow the cancellations only: the original exception is re-raised below.
        await asyncio.gather(*tasks, return_exceptions=True)
        raise

    if len(results) != part_count:
        raise RuntimeError(
            f"{rel_path}: {len(results)} of {part_count} parts returned an ETag; "
            f"refusing to complete a partial upload."
        )
    parts = [{"part_number": n, "etag": results[n]} for n in sorted(results)]
    await am.put_file_complete_multipart(
        artifact_id=artifact_id, upload_id=upload_id, parts=parts
    )


def _weight_file_paths(manifest: dict) -> list:
    """The package paths of a model's weight files, as this uploader stores them.

    ONE RULE, used twice: for the keys of config.download_weights and for the download_weight
    argument of each put_file. They have to agree, because Hypha MERGES the per-file weights into
    config.download_weights when the artifact is committed. A review measured the consequence of
    them not agreeing: this script gave weight 1 to any file ending .pt .pth .onnx .h5 .pb or
    .zip, so a package carrying a sample_input.h5 or a docs.zip had that file counted as a weight
    download from the moment the model was committed, whatever the config said at creation.

    This uploader stores a package's files under their relative paths, directories and all, so a
    source is its stored path. A relative "./" prefix is stripped, because the counter compares
    against the stored path. A remote source, which the spec allows, is dropped: it is not a file
    in this artifact, so neither a key nor a weight for it could ever be matched.
    """
    if manifest.get("type") != "model":
        return []
    weights = manifest.get("weights")
    if not isinstance(weights, dict):
        return []
    paths = []
    for entry in weights.values():
        source = (entry or {}).get("source") if isinstance(entry, dict) else None
        if not isinstance(source, str) or not source:
            continue
        if "://" in source:
            continue
        path = source[2:] if source.startswith("./") else source
        if path and path not in paths:
            paths.append(path)
    return paths


def _weight_sha256s(manifest: dict) -> dict:
    """{stored path: declared sha256} for the descriptor's weight files.

    Parallel to _weight_file_paths and deliberately NOT folded into it: that function answers
    "which files are weights", which the uploader needs on every run, and this one answers "what
    does the descriptor claim they hash to", which only --verify-sha256 needs. A weight entry may
    carry no sha256 at all, and the spec allows that, so a missing hash has to be reportable as
    "not checked" rather than as a mismatch against None.
    """
    if manifest.get("type") != "model":
        return {}
    weights = manifest.get("weights")
    if not isinstance(weights, dict):
        return {}
    out = {}
    for entry in weights.values():
        if not isinstance(entry, dict):
            continue
        source = entry.get("source")
        digest = entry.get("sha256")
        if not isinstance(source, str) or not source:
            continue
        if "://" in source:          # remote source: not a file in this artifact
            continue
        stored = source[2:] if source.startswith("./") else source
        if isinstance(digest, str) and digest:
            out[stored] = digest.lower()
    return out


def _download_weights_config(manifest: dict) -> dict:
    """`{"download_weights": {...}}` for a model, or `{}` when there is nothing to count.

    Hypha attributes a download to the entry in `config.download_weights` whose KEY matches what
    was fetched, so a model created without one has its weight downloads go uncounted for good:
    nothing later in the flow adds it. Measured 2026-11-27: 22 of 185 models in the collection
    were in that state, because neither this script nor the website ever set it.

    Only weight files count, which is the instruction. Counting a cover image or a sample input
    would inflate a model whose thumbnail happens to be popular.

    THE ZIP KEY IS "create-zip-file", WITH HYPHENS. It is the name of the HTTP endpoint that
    downloads a whole model (`/artifacts/<id>/create-zip-file`). An underscored spelling matches
    no request and counts nothing.

    A relative `./` prefix is stripped, because the counter compares against the stored path and
    `./weights.pt` would match nothing. A remote `source`, which the spec allows, is dropped: it
    is not a file in this artifact, so an entry for it could never be matched.
    """
    paths = _weight_file_paths(manifest)
    if not paths:
        return {}
    return {"download_weights": {**{p: 1 for p in paths}, "create-zip-file": 1}}


def build_reviewer_permissions(collection_config: dict) -> dict:
    """Reviewer ids from the collection, each granted rw+ on the new model.

    Never downgrades anyone already at `*` (they're skipped; create() gives the
    uploader `*` automatically). Returns a plain {user_id: code} dict.
    """
    perms: dict[str, str] = {}
    for uid, code in (collection_config.get("permissions") or {}).items():
        # Codes can be non-string (the `@` key maps to a list of reader ids);
        # those are never reviewers. Guard the type before the set membership
        # test (matches roles.ts `typeof code === 'string'`).
        if isinstance(code, str) and code in REVIEWER_CODES and code != "*":
            perms[uid] = REVIEWER_GRANT
    return perms


async def _upload_file(client, am, artifact_id: str, rel_path: str,
                       source, weight: float) -> int:
    """Upload one file by whichever path suits its size. Returns the size in bytes.

    `source` is a Path to stream from disk, or bytes already in memory. This is the only
    place that decides between the single-request and the multipart path, so callers, and
    the re-upload snippet documented in SKILL.md, cannot drift away from the script.
    """
    size = len(source) if isinstance(source, (bytes, bytearray)) else source.stat().st_size
    if size >= MULTIPART_THRESHOLD:
        await _upload_multipart(client, am, artifact_id, rel_path, source, size, weight)
    else:
        data = source if isinstance(source, (bytes, bytearray)) else source.read_bytes()
        await _upload_single(client, am, artifact_id, rel_path, data, weight)
    return size


async def _stored_sizes(am, artifact_id: str, dir_path: str = None) -> dict:
    """Every stored file under `dir_path`, as {path relative to the artifact: size}.

    `list_files` lists ONE directory, not a tree, so this walks. A package with weights in a
    subdirectory would otherwise be verified only at its root, and a check that silently skips
    most of what it was meant to check is worse than no check: it reports success.

    A directory entry is recursed into. A file whose size the server does not report is recorded
    as None rather than 0, because those mean different things and `verify_upload` has to be able
    to tell "this file is empty" from "this file was not checked".
    """
    entries = await am.list_files(
        artifact_id=artifact_id, dir_path=dir_path, stage=True, limit=10_000
    )
    sizes = {}
    for entry in entries:
        name = entry.get("name")
        path = f"{dir_path}/{name}" if dir_path else name
        if entry.get("type") == "directory":
            sizes.update(await _stored_sizes(am, artifact_id, path))
        else:
            size = entry.get("size")
            sizes[path] = size if isinstance(size, int) else None
    return sizes


async def verify_upload(am, artifact_id: str, expected: dict) -> list:
    """Check that every file uploaded actually arrived whole. Returns a list of problems.

    WHY THIS EXISTS. An interrupted upload does not usually fail loudly. The request finishes, the
    status is 200, and the stored object is a TRUNCATED copy. Nothing notices, the descriptor still
    declares the sha256 of the whole local file, and a model gets published whose weights are a
    prefix of the weights that were tested. It surfaces later as an inference error with nothing
    pointing back at the upload.

    WHAT SIZE CATCHES, AND WHAT IT DOES NOT. The stored object's checksum is not something the
    service will tell you: there is no "hash this file" call, and the only way to get one is to
    download the file back and hash it, which doubles the transfer. The size the service reports
    was measured to be the size that ARRIVED rather than the size that was intended: a file whose
    upload sent 3 MiB of an intended 7 MiB is reported as 3145728 bytes. So size catches
    truncation and a file that never arrived, which are the realistic corruptions, and it cannot
    catch a byte that changed without changing the length.

    THAT GAP IS NOT CLOSED BY THIS FUNCTION, AND IT IS NOT A JUDGEMENT MADE HERE. The request asked
    for verification against the sha256 in the descriptor. `--verify-sha256` does exactly that, by
    downloading each weight file back and hashing it (see verify_sha256 below). It is opt-in
    because of the doubled transfer, not because size was ruled sufficient: an earlier version of
    this docstring argued that case and settling a scope question in a docstring is not this
    script's to do.

    Do NOT use the artifact's own `file_count` for this. It reads 0 for a staged draft holding
    several files and megabytes of data, measured at the same time as the above.
    """
    stored = await _stored_sizes(am, artifact_id)
    problems = []
    for path, size in sorted(expected.items()):
        if path not in stored:
            problems.append(f"{path} is not in the artifact at all, its upload did not complete")
        elif stored[path] is None:
            problems.append(f"{path} was NOT checked, the service reported no size for it")
        elif stored[path] != size:
            got, want = stored[path], size
            how = "only " if got < want else ""
            problems.append(f"{path} is {how}{got} bytes in the artifact but {want} bytes locally")
    return problems


def _download_client():
    """A client for reading files back.

    By itself httpx asks for a compressed answer. The server then compresses every weight file on its
    one core, and everybody else waits for that long. So the files are asked for as they are.
    """
    import httpx

    return httpx.AsyncClient(timeout=_timeout_for(PART_SIZE), follow_redirects=True,
                             headers={"Accept-Encoding": "identity"})


async def verify_sha256(am, artifact_id: str, declared: dict, client) -> list:
    """Download each weight file back and hash it against the descriptor. Returns problems.

    This is the check the request actually asked for: "verification of every uploaded file by
    checksum (the sha256 in the descriptor)". It is the only way to catch a byte that changed
    without changing the length, which a size comparison cannot see.

    IT COSTS A SECOND TRANSFER of every weight file, which is why it is behind --verify-sha256
    rather than always on. For a multi-gigabyte package that is minutes, not seconds, and the
    caller is told the total before it starts rather than discovering it.

    HASHED IN CHUNKS, never read whole. A weight file is routinely larger than the machine's free
    memory, and `response.content` on a 4 GiB download is how a verification step becomes the
    thing that kills the upload it was meant to protect.

    A weight with no sha256 in the descriptor is reported as NOT CHECKED rather than passed. The
    spec allows the field to be absent, so silence here would read as a clean verification of a
    file nothing was known about.
    """
    import hashlib

    problems = []
    for path in sorted(declared):
        want = declared[path]
        try:
            # From the storage itself, by a signed address: the server would have to send all of it, on
            # the one core that everybody shares. And this is a check, not a download to be counted.
            url = await am.get_file(
                artifact_id=artifact_id, file_path=path, use_proxy=False, silent=True
            )
        except Exception as exc:
            problems.append(f"{path}: could not get a download url to verify it ({exc})")
            continue
        digest = hashlib.sha256()
        total = 0
        try:
            async with client.stream("GET", url) as response:
                response.raise_for_status()
                async for chunk in response.aiter_bytes(1024 * 1024):
                    digest.update(chunk)
                    total += len(chunk)
        except Exception as exc:
            problems.append(f"{path}: could not be downloaded back to verify it ({exc})")
            continue
        got = digest.hexdigest()
        if got != want:
            problems.append(
                f"{path} hashes to {got} in the artifact but the descriptor declares {want} "
                f"({total} bytes read back)"
            )
    return problems


def refuse_resume_into_published(artifact_id: str, existing: dict) -> None:
    """Refuse a resume whose target has committed versions.

    A resume exists to finish an unpublished staged draft: one with no committed version yet.
    An artifact that already has a committed version is a published model, and two things can
    happen if a resume is pointed at one:

    - It has an open edit of the published release (`_intent: edit_version`). A resume would mix
      this package into a release that people have downloaded and cited. This is the case the guard
      exists for.
    - It has an open new-version draft (`_intent: new_version`), which is what a model in the
      "Maintaining your model" flow carries. It is somebody's release in progress, and a resume
      would mix this package into it.
    - It has no open stage. The artifact manager refuses the first file write ("Artifact must be in
      staging mode."), so nothing is written, but only after a server traceback that does not say
      why.

    Both are refused here, before any file is sent, with a message that says what was found.
    """
    versions = existing.get("versions") or []
    if not versions:
        return
    latest = versions[-1].get("version") if isinstance(versions[-1], dict) else versions[-1]
    staging = existing.get("staging")
    # `staging` is a LIST of file entries plus one `{"_intent": ...}` marker, not a mapping.
    intent = None
    if isinstance(staging, list):
        intent = next((e["_intent"] for e in staging
                       if isinstance(e, dict) and "_intent" in e), None)
    if staging is None:
        stage = "and no open stage"
    elif intent == "edit_version":
        stage = "and an OPEN edit of the published release, which people have downloaded and cited"
    elif intent == "new_version":
        stage = "and an open new-version draft, which belongs to that model's release flow"
    else:
        stage = f"and an open stage of unrecognised kind ({intent or 'no intent marker'})"
    found = f"{len(versions)} committed version(s), latest {latest}, {stage}"
    raise RuntimeError(
        f"--artifact-id {artifact_id} is not an unpublished staged draft: it has {found}. "
        f"A resume only finishes a draft this uploader created and has not published, so nothing "
        f"was uploaded. To release a new version of a published model, follow \"Maintaining your "
        f"model\" in this skill or use the website's new-version flow: this uploader does not "
        f"edit published models. If you meant to resume, use the artifact id printed by the run "
        f"that failed."
    )


async def upload_model(
    package_dir: str,
    token: str,
    artifact_id: str = None,
    verify_hashes: bool = False,
    parent_id: str = None,
) -> str:
    # WHICH COLLECTION THIS UPLOAD GOES INTO. The Zoo unless the caller names another one, so
    # the default behaviour is unchanged and nobody has to pass anything to submit a model.
    #
    # An override exists because this script's write path cannot otherwise be rehearsed. Every
    # run creates a real artifact, and an artifact in the Zoo collection is one only a workspace
    # owner can remove, so trying out an upload, or testing the resume path, leaves a throwaway
    # behind that the person who made it cannot clear up. Pointing the run at a collection in
    # your own workspace makes it disposable.
    parent = parent_id or PARENT_ID
    into_the_zoo = parent == PARENT_ID
    package = Path(package_dir).resolve()
    rdf_path = package / "rdf.yaml"
    if not rdf_path.exists():
        raise FileNotFoundError(f"rdf.yaml not found in {package}")

    import yaml  # pip install pyyaml
    with open(rdf_path) as f:
        manifest = yaml.safe_load(f)

    name = manifest.get("name", "unnamed-model")
    model_type = manifest.get("type", "model")
    print(f"Uploading: {name} (type={model_type})")

    # alias pattern is type-specific (matches the website's Upload.tsx logic).
    alias_pattern = {
        "model": "{animal_adjective}-{animal}",
        "dataset": "{fruit_adjective}-{fruit}",
        "application": "{object_adjective}-{object}",
    }.get(model_type, "{object_adjective}-{object}")

    import httpx
    from hypha_rpc import connect_to_server

    _require_hypha_rpc()

    async with connect_to_server({
        "server_url": SERVER_URL,
        "token": token,
        "method_timeout": 120,
    }) as server:
        am = await server.get_service("public/artifact-manager")

        # A RESUME IS READ FIRST, because the draft itself knows which collection it is in and
        # this run does not.
        #
        # The parent used to come from the flag alone, so everything downstream of it was a guess
        # about a draft that already exists. Two measured consequences, both wrong advice rather
        # than data loss: resuming a draft in your own collection without repeating --parent read
        # the ZOO, so the run ended by telling you to submit a throwaway for curator review; and
        # resuming a Zoo draft WITH a stray --parent said "there is no review step" about a
        # submission that very much has one. Nothing checked that the two agreed, either.
        #
        # Reading the artifact answers it: `read()` returns `parent_id`, and that is the truth
        # about where the draft lives. An explicit --parent that disagrees is a mistake worth
        # stopping for rather than resolving silently, because the two candidates are "your own
        # scratch collection" and "the public Zoo".
        resuming = bool(artifact_id)
        existing_manifest = {}
        ids_missing = True          # a draft that does not exist yet has neither
        if resuming:
            existing = await am.read(artifact_id=artifact_id, stage=True)
            refuse_resume_into_published(artifact_id, existing)
            existing_manifest = existing.get("manifest") or {}
            print(f"Resuming staged artifact: {artifact_id}")
            stored_parent = existing.get("parent_id")
            if stored_parent:
                if parent_id and parent_id != stored_parent:
                    raise RuntimeError(
                        f"--parent says {parent_id} but {artifact_id} is in {stored_parent}. "
                        f"A resume uploads into the draft that already exists, so the collection "
                        f"is not this run's to choose. Drop --parent, or pass "
                        f"--parent {stored_parent}."
                    )
                parent = stored_parent
                into_the_zoo = parent == PARENT_ID
            # Whether this draft still needs its id and emoji. Decided here, where the stored
            # manifest is in hand, because it also decides whether the collection has to be read
            # at all.
            ids_missing = (not existing_manifest.get("id")
                           or not existing_manifest.get("id_emoji"))

        # THE COLLECTION IS READ ONLY WHEN SOMETHING ACTUALLY NEEDS IT, and on a resume usually
        # nothing does.
        #
        # It answers two questions: the reviewer set for the permission grant, which only a
        # create() uses, and the emoji for an id, which only a draft missing one needs. Reading it
        # unconditionally turned a read the run did not need into a requirement, and that is an
        # ACCESS REGRESSION rather than a wasted call: a co-maintainer can hold write access to a
        # draft while having no read on the collection it sits in, and such a person could resume
        # an upload before and could not afterwards. Raised by review on exactly that ground.
        collection = {}
        reviewer_permissions = {}
        permissions = {}
        if not resuming or ids_missing:
            collection = await am.read(artifact_id=parent)
            reviewer_permissions = build_reviewer_permissions(collection.get("config") or {})
            permissions = dict(reviewer_permissions)
        # Grant the uploader's ACCOUNT, by email, at `rd+` and nothing more.
        #
        # Why a grant is needed at all: `create()` gives `*` to the id of the
        # token that made the call, and a token minted by `generate_token` has
        # its own random id that expires with it. Without a second key the
        # account loses all access to its own submission once that token is
        # gone, typically after 12 hours.
        #
        # Why the email and not the account id: permission checks match on the
        # email, and the email is what survives the account changing how it
        # signs in.
        #
        # Why `rd+` and not `*`: `rd+` expands to read, get_file, get_status,
        # list, list_files, edit, put_file, remove_file, discard_changes and
        # draft. It does NOT include `commit`, `detach` or `mutate`. So the
        # uploader can keep working on their submission but cannot publish it
        # themselves, which is what keeps the curator review in the path. A `*`
        # grant here would let any contributor commit their own model and skip
        # review entirely.
            user = server.config.get("user") or {}
            email = user.get("email")
            if email:
                permissions[email] = "rd+"

        # RESUMING an existing draft, or creating a new one.
        #
        # WHY A RESUME PATH EXISTS AT ALL. Every run used to create() a NEW staged artifact, so a
        # failure half way through a large package left the user with a partial draft and a message
        # telling them to re-upload the missing files by hand. That is the one thing the request
        # forbids, and a plain re-run was no remedy either: it abandoned the first draft, which
        # contradicts this skill's own rule about not leaving a model staged.
        if resuming:
            # Trust the artifact's own id and emoji rather than minting new ones: they are already
            # in its stored rdf.yaml, and the editor refuses any edit where the two disagree.
            short_id = (existing_manifest.get("id")
                        or str(artifact_id).split("/")[-1])
            id_emoji = existing_manifest.get("id_emoji")
            # A DRAFT MAY NEVER HAVE BEEN GIVEN THEM, and then trusting it is trusting nothing.
            # The id and emoji are written by the `edit()` below, which happens AFTER `create()`,
            # so a run that died in between, or during that edit itself, leaves a draft whose
            # manifest carries neither. Measured by review: the resume then uploaded an rdf.yaml
            # saying `id_emoji: null` and never set them on the manifest at all, which is exactly
            # the id-versus-emoji disagreement the resume branch exists to avoid, reached from the
            # other side. `ids_missing` is decided further up, where it also governs whether the
            # collection is read.
        else:
            artifact = await am.create(
                parent_id=parent,
                alias=alias_pattern,
                type=model_type,
                manifest={**manifest, "status": "draft"},  # app-level manifest only
                config={"permissions": permissions, **_download_weights_config(manifest)},
                stage=True,           # staged = not publicly visible; awaits curator review
                overwrite=False,
            )
            artifact_id = artifact["id"]
            print(f"Created staged artifact: {artifact_id}")
            print(f"  granted rw+ to {len(reviewer_permissions)} reviewer(s)")
            short_id = artifact_id.split("/")[-1]
            id_emoji = None
            ids_missing = True          # a draft created a moment ago has neither yet

        # The alias is only known after create(), so set id / id_emoji here, in both the manifest
        # and the uploaded rdf.yaml, as Upload.tsx does. The editor (Edit.tsx validateRdfContent)
        # rejects any RDF edit until both match.
        #
        # NOT SKIPPED WHOLESALE ON A RESUME ANY MORE, which is the fix, but the reason the skip
        # existed still holds and is why the emoji is derived from the STORED id: find_id_emoji
        # maps a noun to an emoji, so asking it about the alias the draft already has gives the
        # answer the draft already has. Deriving it from a NEWLY minted alias is what would hand
        # the same draft a different emoji and make the editor refuse every later edit. A resume
        # that finds both fields present therefore writes nothing.
        #
        # AND IT MERGES INTO THE STORED MANIFEST RATHER THAN REPLACING IT. `edit(manifest=...)`
        # replaces the manifest wholesale, so sending only the local package's fields dropped
        # every key that existed solely on the stored draft and forced `status` back to "draft".
        # Neither is this run's to decide:
        #
        #   stored only   kept. The stored draft is the only place those keys exist, and this run
        #                 was never given them. Said plainly, because it IS a chosen rule and not
        #                 a neutral one: a draft whose id edit never ran was created by this same
        #                 script from an earlier copy of the package, so a key that is stored but
        #                 absent locally can equally be one the contributor has since DELETED from
        #                 their rdf.yaml, and keeping it puts the manifest at odds with the
        #                 rdf.yaml this run uploads. That is accepted, because the alternative
        #                 drops data that exists nowhere else on the evidence of an absence.
        #   in both       the local package wins. A resume continues the upload of THIS package,
        #                 so its descriptor is what the user is asking to have stored.
        #   status        the stored value wins, including over a `status` a local rdf.yaml
        #                 carries. Where such a local status comes from is NOT claimed here: this
        #                 script's create() writes `status` into the Hypha manifest only, and the
        #                 rdf.yaml it uploads comes from set_rdf_ids, which writes no status. The
        #                 precedence is pinned because it has to be decided either way, not
        #                 because that input was shown to be common. It is not descriptor
        #                 content, it is how far the submission has got, and every step of the
        #                 review workflow owns a part of it and this repair owns none: create()
        #                 above writes "draft", submit_for_review.py flips it to "in-review", and
        #                 a curator's accept publishes.
        #                 What was MEASURED of the old behaviour is that a draft sitting
        #                 at "in-review" was put back to "draft" by a repair that was only meant to
        #                 fill in an emoji. Why that matters beyond the label: a public status is
        #                 what the BioEngine runner requires before it will test a model as
        #                 published ("the model must have a committed version and a public
        #                 status"). Whether this edit, which is staged, can reach a COMMITTED
        #                 model's status was not measured and is not claimed.
        #
        # On a create there is no stored manifest, `existing_manifest` is empty, and the fallback
        # keeps the "draft" this path has always written.
        if ids_missing:
            if not id_emoji:
                id_emoji = find_id_emoji(collection.get("config") or {}, model_type, short_id)
            await am.edit(
                artifact_id=artifact_id,
                manifest={
                    **existing_manifest,
                    **manifest,
                    "id": short_id,
                    "id_emoji": id_emoji,
                    "status": existing_manifest.get("status") or "draft",
                },
                stage=True,
            )
        rdf_bytes = set_rdf_ids(rdf_path.read_text(encoding="utf-8"), short_id, id_emoji).encode("utf-8")
        print(f"  id: {short_id}  id_emoji: {id_emoji}")

        # WHAT TO APPEND TO EVERY PRINTED RESUME COMMAND. A command that names the draft but not
        # its collection is wrong for any collection except the Zoo, and these messages are
        # printed exactly when someone is going to copy them verbatim. Empty for a Zoo draft, so
        # the common case stays as short as it was.
        resume_parent = "" if into_the_zoo else f" --parent {parent}"

        # Upload every file in the package (skip build junk).
        files = [
            f for f in package.rglob("*")
            if f.is_file() and "__pycache__" not in f.parts
        ]
        weight_paths = _weight_file_paths(manifest)

        # Sizes computed BEFORE anything is sent, so progress can be reported against the whole
        # package rather than per file. Without a total, "uploaded weights.pt (812 MiB)" tells a
        # user nothing about whether they are a tenth or nine tenths of the way through, which is
        # the difference between waiting and giving up.
        plan = []
        for file_path in files:
            rel_path = str(file_path.relative_to(package))
            is_rdf = file_path == rdf_path
            plan.append((
                file_path,
                rel_path,
                is_rdf,
                len(rdf_bytes) if is_rdf else file_path.stat().st_size,
            ))
        package_bytes = sum(size for _, _, _, size in plan)
        print(f"  {len(plan)} file(s), {package_bytes / (1024 * 1024):.1f} MiB in total")

        # On a resume, ask what is already there and skip anything stored at the right size. The
        # size check is the same one verify_upload uses, so a file that arrived TRUNCATED earlier
        # is re-sent rather than skipped; a hash check cannot be used here because the service
        # will not hash a stored object, and downloading every file back to decide what to skip
        # would cost more than re-uploading it.
        already = await _stored_sizes(am, artifact_id) if resuming else {}
        if resuming:
            intact = sum(1 for _, rel, _, size in plan if already.get(rel) == size)
            print(f"  {intact} of {len(plan)} file(s) already stored at the right size, skipping those")

        # What was sent, so it can be checked against what arrived once everything is up.
        expected_sizes = {}
        sent_bytes = 0
        async with httpx.AsyncClient(timeout=_timeout_for(PART_SIZE)) as client:
            for index, (file_path, rel_path, is_rdf, size) in enumerate(plan, start=1):
                megabytes = size / (1024 * 1024)
                # Every file is recorded as expected whether or not it is sent this run: the
                # verification below is about the ARTIFACT's contents, not about this run's work.
                expected_sizes[rel_path] = size

                if resuming and already.get(rel_path) == size:
                    sent_bytes += size
                    print(f"  [{index}/{len(plan)}] skipped {rel_path} ({megabytes:.1f} MiB), already stored")
                    continue

                # EXACTLY the descriptor's weight files, by stored path. Matching on the
                # extension counted a sample input or a docs archive as a weight.
                weight = 1 if rel_path in weight_paths else 0
                if size >= MULTIPART_THRESHOLD:
                    print(f"  [{index}/{len(plan)}] uploading {rel_path} ({megabytes:.1f} MiB)")
                try:
                    await _upload_file(
                        client, am, artifact_id, rel_path,
                        rdf_bytes if is_rdf else file_path, weight,
                    )
                except Exception as exc:
                    # THE ID HAS TO SURVIVE THE FAILURE, or --artifact-id is unreachable.
                    #
                    # A dropped connection part way through a large package is the case the
                    # resume path exists for, and it is the one case that used to lose the only
                    # thing a resume needs. The two verification failures below already printed
                    # the artifact and the resume command. A failure HERE did not: the exception
                    # from the transfer propagated untouched, so the contributor saw a traceback
                    # ending in a timeout or a 500, with no id anywhere in it, and the only
                    # option left was to start again and abandon the draft. Measured on a live
                    # run against a throwaway collection before this was added.
                    #
                    # The original exception is chained rather than replaced: the reason the
                    # upload died is what tells someone whether resuming is even worth trying.
                    print(f"  artifact: {artifact_id}")
                    raise RuntimeError(
                        f"The upload failed on {rel_path} ({megabytes:.1f} MiB), file {index} of "
                        f"{len(plan)}, after {sent_bytes / (1024 * 1024):.1f} of "
                        f"{package_bytes / (1024 * 1024):.1f} MiB. The draft is kept. Re-run with "
                        f"--artifact-id {artifact_id}{resume_parent} to finish it: the files already stored at "
                        f"the right size are skipped and only the rest are sent. Do not start a "
                        f"new upload, which would leave this draft behind in the staging area."
                    ) from exc
                sent_bytes += size
                print(
                    f"  [{index}/{len(plan)}] uploaded {rel_path} ({megabytes:.1f} MiB)"
                    f", {sent_bytes / (1024 * 1024):.1f} of {package_bytes / (1024 * 1024):.1f} MiB so far"
                )

        # Check that everything arrived whole BEFORE telling anyone the upload is complete.
        print(f"\nVerifying {len(expected_sizes)} uploaded file(s)...")
        problems = await verify_upload(am, artifact_id, expected_sizes)
        if problems:
            # Raised rather than warned. A truncated weight file publishes a model that loads and
            # returns nonsense, and the artifact id is printed first so the upload can be repaired
            # instead of being started again from nothing.
            print(f"  artifact: {artifact_id}")
            for problem in problems:
                print(f"  PROBLEM: {problem}")
            raise RuntimeError(
                f"{len(problems)} of {len(expected_sizes)} uploaded file(s) did not arrive intact. "
                f"Re-run with --artifact-id {artifact_id}{resume_parent} to finish this draft: it keeps the files "
                f"that are already stored at the right size and re-sends only the rest. Do not "
                f"start a new upload, which would abandon this draft in the staging area."
            )
        print(f"  all {len(expected_sizes)} file(s) match their local size")

        # The checksum pass the request asked for, opt-in because it transfers everything again.
        if verify_hashes:
            declared = _weight_sha256s(manifest)
            unchecked = [p for p in _weight_file_paths(manifest) if p not in declared]
            if not declared:
                print("\n--verify-sha256: the descriptor declares no weight sha256, nothing to check")
            else:
                total = sum(expected_sizes.get(path, 0) for path in declared)
                print(
                    f"\nVerifying {len(declared)} weight file(s) by sha256, "
                    f"{total / (1024 * 1024):.1f} MiB to download back..."
                )
                async with _download_client() as client:
                    hash_problems = await verify_sha256(am, artifact_id, declared, client)
                for path in unchecked:
                    print(f"  NOT CHECKED: {path} has no sha256 in the descriptor")
                if hash_problems:
                    print(f"  artifact: {artifact_id}")
                    for problem in hash_problems:
                        print(f"  PROBLEM: {problem}")
                    raise RuntimeError(
                        f"{len(hash_problems)} weight file(s) do not match the sha256 in the "
                        f"descriptor. Re-run with --artifact-id {artifact_id}{resume_parent} to replace them."
                    )
                print(f"  all {len(declared)} weight file(s) match the descriptor's sha256")

        # NO commit: the model stays a staged draft for curator review.
        print("\nUpload complete (staged draft, not yet submitted for review).")
        print(f"Artifact ID: {artifact_id}")
        # THE CLOSING ADVICE IS ONLY TRUE FOR A ZOO DRAFT, so it is not printed for any other
        # collection. The website's upload form reads drafts of the Zoo collection, and
        # submit_for_review.py asks the Zoo's curators to look at one. Printing either line
        # after an upload into somebody's own workspace would hand them a link that opens
        # nothing and tell them to request a review that no one is going to receive.
        if into_the_zoo:
            staging_url = f"https://bioimage.io/#/upload?artifact_id={artifact_id}&stage=true"
            # Same caveat as submit_for_review.py: this reopens the upload form on the
            # draft, it is not a preview of a published model page.
            print(f"Resume editing: {staging_url}")
            print(f"\nNext: python submit_for_review.py {artifact_id}")
        else:
            print(f"Collection: {parent} (not the Zoo, so there is no review step)")
        return artifact_id


def _self_test() -> int:
    """Exercise the version gate without uploading anything: `upload_model.py --self-test`.

    It needs no network, no token and no package directory, so it is the one part of this
    script a contributor can run before touching the zoo. Each case stubs the version that
    `importlib.metadata` reports and asserts whether the gate lets the upload start.

    The 0.21.4rc9 case is why this exists: an earlier parser joined every digit in a chunk,
    read "4rc9" as 49, and let a release candidate of 0.21.4 through while refusing plain
    0.21.4.
    """
    import importlib.metadata as _md

    cases = [
        # version reported     allowed?  why this case is here
        ("0.1.12",             False, "measured to lose a 5 GB upload at its final step"),
        ("0.9.0",              False, "sorts ABOVE the floor as text, so a string compare would pass it"),
        ("0.20.16",            False, "inside the 0.20 line, below the floor"),
        ("0.21.46",            False, "one patch below the floor"),
        ("0.21.4",             False, "0.21.4 is below 0.21.47"),
        ("0.21.4rc9",          False, "a candidate of a version below the floor, NOT 0.21.49"),
        ("0.21.47",            True,  "the floor itself, measured to complete the same upload"),
        ("0.21.47.dev0",       True,  "a pre-release of the floor"),
        ("0.22.0rc1",          True,  "a candidate of a version above the floor"),
        ("1.0.0",              True,  "above the floor"),
    ]
    original = _md.version
    failures = 0
    try:
        for raw, want_allowed, why in cases:
            _md.version = lambda name, _r=raw: _r
            try:
                _require_hypha_rpc()
                got_allowed = True
            except SystemExit:
                got_allowed = False
            ok = got_allowed == want_allowed
            failures += 0 if ok else 1
            print("%-4s %-14s %-8s %s" % (
                "ok" if ok else "FAIL", raw,
                "allowed" if got_allowed else "refused", why))
        # A version that cannot be read at all must WARN and continue, never block an upload.
        def _raise(name):
            raise RuntimeError("no metadata")
        _md.version = _raise
        try:
            _require_hypha_rpc()
            print("ok   <unreadable>   allowed  an unreadable version must not block an upload")
        except SystemExit:
            failures += 1
            print("FAIL <unreadable>   refused  an unreadable version must not block an upload")
    finally:
        _md.version = original
    print("\n%d case(s), %d failed" % (len(cases) + 1, failures))
    return 1 if failures else 0


def main() -> None:
    # Before argparse, so the self-test needs no package_dir and no token.
    if "--self-test" in sys.argv[1:]:
        sys.exit(_self_test())
    parser = argparse.ArgumentParser(description="Upload a model package to the BioImage Model Zoo.")
    parser.add_argument("package_dir", help="Path to the validated model package directory")
    parser.add_argument(
        "--artifact-id",
        help="Finish an existing staged draft instead of creating a new one. Files already "
             "stored at the right size are skipped, the rest are re-sent. Use the id printed "
             "by the run that failed.",
    )
    parser.add_argument(
        "--verify-sha256",
        action="store_true",
        help="After uploading, download every weight file back and check it against the sha256 "
             "in the descriptor. Catches a changed byte, which the size check cannot. Costs a "
             "second transfer of every weight file.",
    )
    parser.add_argument(
        "--parent",
        metavar="COLLECTION_ID",
        help="Upload into this collection instead of the Model Zoo. For trying the upload out, "
             f"or testing a resume, against a collection in your own workspace, where you can "
             f"delete what you create. Every run makes a real artifact, and one created in "
             f"{PARENT_ID} can only be removed by that workspace's owner. Default: "
             f"{PARENT_ID}.",
    )
    args = parser.parse_args()
    # Environment only. A `--token` option used to be accepted here, and taking a credential as a
    # command-line argument puts it in the process list, where any other user on the machine can
    # read it. hypha_login.py already refuses its own token that way, so accepting one here
    # contradicted the script it tells people to use.
    token = os.environ.get("HYPHA_TOKEN")
    if not token:
        print(
            "No Hypha token. Run `python hypha_login.py` to write ./.env, then load it:\n"
            "    set -a; . ./.env; set +a\n"
            "Passing the token as an argument is not supported: arguments are readable "
            "from the process list by other users.",
            file=sys.stderr,
        )
        sys.exit(1)
    asyncio.run(upload_model(
        args.package_dir,
        token,
        artifact_id=args.artifact_id,
        verify_hashes=args.verify_sha256,
        parent_id=args.parent,
    ))


if __name__ == "__main__":
    main()
