#!/usr/bin/env python3
"""Tests for upload_model.py's large-file upload path (GitHub issue #162).

Run: python3 -I test_upload_model.py

The defect being fixed: every file was sent as ONE PUT of the whole body held
in memory, so an 85 MB weights file died with SSLEOFError or stalled part way
while small files to the same draft succeeded.

Every assertion here is paired with a control wherever a control can differ, so
a check that stopped discriminating shows up as a failure rather than a pass.
"""

from __future__ import annotations

import asyncio
import sys
import types
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

# httpx is imported at module scope by upload_model; provide the pieces used.
if "httpx" not in sys.modules:
    httpx = types.ModuleType("httpx")

    class _Timeout:
        def __init__(self, connect=None, read=None, write=None, pool=None):
            self.connect, self.read, self.write, self.pool = connect, read, write, pool

    class _TransportError(Exception):
        pass

    class _TimeoutException(Exception):
        pass

    class _HTTPStatusError(Exception):
        def __init__(self, msg, request=None, response=None):
            super().__init__(msg)
            self.request, self.response = request, response

    httpx.Timeout = _Timeout
    httpx.TransportError = _TransportError
    httpx.TimeoutException = _TimeoutException
    httpx.HTTPStatusError = _HTTPStatusError
    httpx.AsyncClient = object
    sys.modules["httpx"] = httpx
if "hypha_rpc" not in sys.modules:
    m = types.ModuleType("hypha_rpc")
    m.connect_to_server = lambda *a, **k: None
    sys.modules["hypha_rpc"] = m
if "yaml" not in sys.modules:
    y = types.ModuleType("yaml")
    y.safe_load = lambda *a, **k: {}
    sys.modules["yaml"] = y

import httpx  # noqa: E402
import upload_model as um  # noqa: E402

# The cases below drive the REAL upload_model() with a stub `hypha_rpc` in sys.modules, but the
# version gate inside it asks importlib.metadata about the REAL INSTALLED distribution, which the
# stub does not replace. So on any machine with an old hypha-rpc installed the gate refused the
# stubbed runs and its sys.exit tore the suite down partway: measured 60 of 131 checks on a box
# with 0.1.12 installed, with no summary line, while the same suite passed 131/131 on an
# interpreter that happened to have no hypha-rpc at all.
#
# It is held rather than deleted. The arm at the end restores it and exercises it at its CALL
# SITE, which --self-test cannot do: that stubs the reported version and tests the comparison, so
# a mutant that deletes the _require_hypha_rpc() call from upload_model() still passes 11 of 11.
_real_require_hypha_rpc = um._require_hypha_rpc
um._require_hypha_rpc = lambda: None

PASS, FAIL = [], []


def chk(name, cond, detail=""):
    (PASS if cond else FAIL).append(name)
    print(f"  {'ok  ' if cond else 'FAIL'}  {name}" + (f"  [{detail}]" if detail else ""))


class Resp:
    def __init__(self, status=200, etag='"abc"'):
        self.status_code = status
        self.headers = {"ETag": etag} if etag else {}
        self.request = None

    def raise_for_status(self):
        if self.status_code >= 400:
            raise httpx.HTTPStatusError(f"status {self.status_code}",
                                        request=None, response=self)


class FakeClient:
    """Records every PUT body so a test can assert how the file was split."""

    def __init__(self, script=None):
        self.puts = []          # (url, length)
        self.script = list(script or [])
        self.timeout = None
        # Every per-request timeout seen, so a test can assert the timeout is
        # APPLIED and not merely computed. The double used to reject the kwarg
        # outright, which is why a flat client-wide timeout went unnoticed.
        self.put_timeouts = []

    async def put(self, url, content=None, headers=None, timeout=None):
        self.puts.append((url, len(content)))
        self.put_timeouts.append(timeout)
        if self.script:
            nxt = self.script.pop(0)
            if isinstance(nxt, Exception):
                raise nxt
            return nxt
        return Resp()


class FakeAM:
    def __init__(self):
        self.started = []
        self.completed = []
        self.single = []

    async def put_file(self, artifact_id, file_path, download_weight=0):
        self.single.append(file_path)
        return f"https://s3.invalid/{file_path}"

    async def put_file_start_multipart(self, artifact_id, file_path, part_count,
                                       download_weight=0, expires_in=None):
        self.started.append({"file_path": file_path, "part_count": part_count,
                             "expires_in": expires_in})
        return {"upload_id": "upl-1",
                "parts": [{"part_number": i, "url": f"https://s3.invalid/p{i}"}
                          for i in range(1, part_count + 1)]}

    async def put_file_complete_multipart(self, artifact_id, upload_id, parts):
        self.completed.append({"upload_id": upload_id, "parts": parts})
        return {"success": True}


run = asyncio.get_event_loop().run_until_complete

print("\n[1] a large file is split into parts, streamed from disk")
import tempfile  # noqa: E402

with tempfile.TemporaryDirectory() as td:
    big = Path(td) / "weights.pt"
    size = um.PART_SIZE * 2 + 1234          # two full parts and a remainder
    big.write_bytes(b"x" * size)
    cl, am = FakeClient(), FakeAM()
    run(um._upload_multipart(cl, am, "a/b", "weights.pt", big, size, 1))
    chk("start_multipart asked for the right part count",
        am.started and am.started[0]["part_count"] == 3, f"{am.started}")
    chk("one PUT per part", len(cl.puts) == 3, f"{len(cl.puts)} puts")
    # Order-independent on purpose: parts go up concurrently, so the ORDER in
    # which the client saw them is not meaningful. What must hold is the
    # multiset of sizes, two full parts and one short remainder.
    chk("the part sizes are two full parts and one remainder",
        sorted(n for _, n in cl.puts) == sorted([um.PART_SIZE, um.PART_SIZE, 1234]),
        f"{sorted(n for _, n in cl.puts)}")
    chk("CONTROL no part exceeds the part size",
        all(n <= um.PART_SIZE for _, n in cl.puts))
    chk("every byte was sent exactly once", sum(n for _, n in cl.puts) == size)
    chk("complete was called with one etag per part",
        am.completed and [p["part_number"] for p in am.completed[0]["parts"]] == [1, 2, 3],
        f"{am.completed}")
    chk("CONTROL no single-PUT path was used", am.single == [], f"{am.single}")
    chk("the URL expiry is larger than the one-hour default",
        am.started[0]["expires_in"] >= um.URL_EXPIRY_FLOOR, f"{am.started[0]['expires_in']}")

print("\n[2] the threshold: small files still take the simple path")
chk("MULTIPART_THRESHOLD is a real size", um.MULTIPART_THRESHOLD >= 5 * 1024 * 1024,
    f"{um.MULTIPART_THRESHOLD}")
cl, am = FakeClient(), FakeAM()
run(um._upload_single(cl, am, "a/b", "small.txt", b"hello", 0))
chk("a small file uses put_file, not multipart", am.single == ["small.txt"] and not am.started)
chk("and sends exactly one PUT", len(cl.puts) == 1)

print("\n[3] retries: a transient fault does not lose the upload")
cl = FakeClient(script=[httpx.TransportError("reset"),
                        httpx.TimeoutException("stalled"),
                        Resp(500, etag=None),
                        Resp(200, '"good"')])
um.BACKOFF_BASE = 1.0001          # keep the test fast; the logic is unchanged
etag = run(um._put_with_retry(cl, "https://s3.invalid/p1", b"body", "part 1/1"))
chk("it retried through three faults and succeeded", etag == "good", etag)
chk("it really did send four requests", len(cl.puts) == 4, f"{len(cl.puts)}")

cl = FakeClient(script=[httpx.TransportError("x")] * um.MAX_ATTEMPTS)
try:
    run(um._put_with_retry(cl, "u", b"b", "part"))
    chk("CONTROL it gives up after MAX_ATTEMPTS", False, "no exception raised")
except RuntimeError as exc:
    chk("CONTROL it gives up after MAX_ATTEMPTS", "giving up" in str(exc))
    chk("and did not retry forever", len(cl.puts) == um.MAX_ATTEMPTS, f"{len(cl.puts)}")

print("\n[4] a 4xx is NOT retried, because resending cannot help")
cl = FakeClient(script=[Resp(403, etag=None)])
try:
    run(um._put_with_retry(cl, "u", b"b", "part"))
    chk("a 403 raises at once", False, "no exception")
except RuntimeError as exc:
    # RuntimeError, not httpx's HTTPStatusError: the raise is deliberately re-wrapped so the
    # message cannot carry the presigned URL. See case [16].
    chk("a 403 raises at once", "403" in str(exc), str(exc)[:60])
    chk("CONTROL and was attempted only once", len(cl.puts) == 1, f"{len(cl.puts)}")

print("\n[5] a missing ETag is caught, not silently completed")
with tempfile.TemporaryDirectory() as td:
    f = Path(td) / "w.bin"
    f.write_bytes(b"y" * (um.PART_SIZE + 10))
    cl = FakeClient(script=[Resp(200, etag=None), Resp(200, '"e2"')])
    am = FakeAM()
    try:
        run(um._upload_multipart(cl, am, "a/b", "w.bin", f, um.PART_SIZE + 10, 1))
        chk("an empty ETag aborts the upload", False, "it completed anyway")
    except RuntimeError as exc:
        chk("an empty ETag aborts the upload", "no ETag" in str(exc))
        chk("CONTROL and complete_multipart was never called", am.completed == [])

print("\n[6] timeouts scale with the part, instead of one flat number")
small = um._timeout_for(1024)
large = um._timeout_for(um.PART_SIZE)
chk("a bigger part gets a longer read timeout", large.read > small.read,
    f"{small.read} -> {large.read}")
chk("even a tiny part keeps a sane floor", small.read >= 120, f"{small.read}")
chk("connect stays bounded", large.connect == 60.0, f"{large.connect}")

print("\n[7] expiry scales with the file, so a slow big upload does not expire")
chk("a 10 GB file asks for more than a 1 GB file",
    um._expiry_for(10 * 1024 ** 3) > um._expiry_for(1024 ** 3))
chk("CONTROL a tiny file still gets at least the floor",
    um._expiry_for(1) >= um.URL_EXPIRY_FLOOR, f"{um._expiry_for(1)}")


print("\n[8] adaptive part size: a file past the 10,000-part cap must not fail")
chk("a small file keeps the floor", um._part_size_for(100 * 1024 ** 2) == um.MIN_PART_SIZE)
for gb in (200, 500, 1000):
    size = gb * 1024 ** 3
    ps = um._part_size_for(size)
    parts = -(-size // ps)
    chk(f"a {gb} GB file fits under the cap", parts <= um.MAX_PARTS, f"{parts} parts of {ps//(1024*1024)} MiB")
    chk(f"CONTROL a {gb} GB file would NOT fit at the 16 MiB floor",
        -(-size // um.MIN_PART_SIZE) > um.MAX_PARTS)
chk("every adaptive part size respects S3's own 5 MiB floor",
    all(um._part_size_for(g * 1024 ** 3) >= um.S3_MIN_PART for g in (1, 200, 1000)))

print("\n[9] a many-part upload, at the scale of a multi-GB checkpoint")
# Exercise the REAL code path at 320 parts, the part count of a 5 GB file, by
# shrinking the part size instead of moving 5 GB.
_floor, _ps, _s3 = um.MIN_PART_SIZE, um.PART_SIZE, um.S3_MIN_PART
um.MIN_PART_SIZE = um.PART_SIZE = 1024
um.S3_MIN_PART = 512          # scale S3's own floor with the simulation
try:
    with tempfile.TemporaryDirectory() as td:
        f = Path(td) / "foundation.safetensors"
        total = 1024 * 320 + 511          # 321 parts, last one short
        f.write_bytes(bytes(range(256)) * (total // 256) + b"Z" * (total % 256))
        cl, am = FakeClient(), FakeAM()
        run(um._upload_multipart(cl, am, "a/b", "foundation.safetensors", f, total, 1))
        chk("start asked for 321 parts", am.started[0]["part_count"] == 321, f"{am.started[0]}")
        chk("321 PUTs were sent", len(cl.puts) == 321, f"{len(cl.puts)}")
        chk("every byte sent exactly once", sum(n for _, n in cl.puts) == total,
            f"{sum(n for _,n in cl.puts)} vs {total}")
        got = [p["part_number"] for p in am.completed[0]["parts"]]
        chk("parts are completed in ASCENDING order despite concurrency",
            got == sorted(got) and got == list(range(1, 322)), f"first={got[:3]} last={got[-3:]}")
        chk("every completed part carries an etag",
            all(p["etag"] for p in am.completed[0]["parts"]))

    print("\n[10] concurrency is bounded, not unbounded")
    class CountingClient(FakeClient):
        def __init__(self):
            super().__init__(); self.inflight = 0; self.peak = 0
        async def put(self, url, content=None, headers=None, timeout=None):
            self.inflight += 1; self.peak = max(self.peak, self.inflight)
            try:
                await asyncio.sleep(0.002)
                return await super().put(url, content=content, headers=headers,
                                         timeout=timeout)
            finally:
                self.inflight -= 1
    with tempfile.TemporaryDirectory() as td:
        f = Path(td) / "w.bin"; total = 1024 * 40
        f.write_bytes(b"q" * total)
        cl, am = CountingClient(), FakeAM()
        run(um._upload_multipart(cl, am, "a/b", "w.bin", f, total, 0))
        chk("more than one part was in flight at once", cl.peak > 1, f"peak={cl.peak}")
        chk("and never more than PART_CONCURRENCY", cl.peak <= um.PART_CONCURRENCY,
            f"peak={cl.peak} limit={um.PART_CONCURRENCY}")
finally:
    um.MIN_PART_SIZE, um.PART_SIZE, um.S3_MIN_PART = _floor, _ps, _s3

print("\n[11] a partial upload is never completed")
_floor, _ps, _s3 = um.MIN_PART_SIZE, um.PART_SIZE, um.S3_MIN_PART
um.MIN_PART_SIZE = um.PART_SIZE = 1024
um.S3_MIN_PART = 512          # scale S3's own floor with the simulation
try:
    with tempfile.TemporaryDirectory() as td:
        f = Path(td) / "w.bin"; total = 1024 * 4
        f.write_bytes(b"r" * total)
        cl = FakeClient(script=[Resp(200,'"a"'), Resp(403, etag=None),
                                Resp(200,'"c"'), Resp(200,'"d"')])
        am = FakeAM()
        try:
            run(um._upload_multipart(cl, am, "a/b", "w.bin", f, total, 0))
            chk("a 403 on one part aborts the whole upload", False, "it completed")
        except RuntimeError as exc:
            # Re-wrapped so the message cannot carry the presigned URL; see case [16].
            chk("a 403 on one part aborts the whole upload", "403" in str(exc), str(exc)[:50])
            chk("CONTROL and complete_multipart was never called", am.completed == [],
                f"{am.completed}")
finally:
    um.MIN_PART_SIZE, um.PART_SIZE, um.S3_MIN_PART = _floor, _ps, _s3

print("\n[12] the per-part timeout is APPLIED, not just computed")
# Review found the file documented a part-sized timeout in three places while every
# PUT ran under one flat client-wide value. Case [6] asserted that _timeout_for
# SCALES, which stayed green over that gap, because scaling a number nobody passes
# to the client proves nothing. These assert it reaches the request.
with tempfile.TemporaryDirectory() as td:
    _floor, _ps, _s3 = um.MIN_PART_SIZE, um.PART_SIZE, um.S3_MIN_PART
    try:
        # 8 MiB parts give 240 s; the 1 MiB tail falls back to the 120 s floor.
        # Below 4 MiB every part hits the floor and this test cannot discriminate,
        # which is how the first version of it failed with three equal values.
        um.MIN_PART_SIZE = um.PART_SIZE = 8 * 1024 * 1024
        um.S3_MIN_PART = 1
        f = Path(td) / "w.bin"
        total = 8 * 1024 * 1024 * 2 + 1024 * 1024      # 2 full parts + a 1 MiB tail
        f.write_bytes(b"z" * total)
        c, am = FakeClient(), FakeAM()
        asyncio.get_event_loop().run_until_complete(
            um._upload_multipart(c, am, "ws/a", "w.bin", f, total, 0))
        chk("every PUT carried a timeout", c.put_timeouts and all(
            t is not None for t in c.put_timeouts), f"{c.put_timeouts}")
        reads = [t.read for t in c.put_timeouts if t is not None]
        # The short final part must get a SMALLER window than a full part, which is
        # only true if the timeout is derived from each body rather than a constant.
        chk("the short last part gets its own smaller timeout",
            len(set(reads)) > 1 and min(reads) < max(reads), f"{reads}")
        # There WAS a line here labelled CONTROL asserting `len(set(reads)) != 1`.
        # It was decoration: with the timeout removed, `reads` is empty, so the set
        # has length 0, which is also not 1, and it stayed green while the two
        # assertions above went red. The two above are the control. Measured by
        # deleting the `timeout=` argument: 2 failures, this line still passing.
    finally:
        um.MIN_PART_SIZE, um.PART_SIZE, um.S3_MIN_PART = _floor, _ps, _s3

print("\n[13] a short part-URL list is refused BEFORE anything is uploaded")
# This used to surface as a bare `KeyError: 4` partway through, after real parts had
# already gone up, and the guard that was written could never fire because gather()
# raised first.
with tempfile.TemporaryDirectory() as td:
    _floor, _ps, _s3 = um.MIN_PART_SIZE, um.PART_SIZE, um.S3_MIN_PART
    try:
        um.MIN_PART_SIZE = um.PART_SIZE = 1024
        um.S3_MIN_PART = 1
        f = Path(td) / "w.bin"
        f.write_bytes(b"z" * 4096)          # wants 4 parts
        class ShortAM(FakeAM):
            async def put_file_start_multipart(self, *a, **kw):
                full = await super().put_file_start_multipart(*a, **kw)
                full["parts"] = full["parts"][:-1]     # one URL missing
                return full
        c, am = FakeClient(), ShortAM()
        try:
            asyncio.get_event_loop().run_until_complete(
                um._upload_multipart(c, am, "ws/a", "w.bin", f, 4096, 0))
            raised = ""
        except Exception as exc:
            raised = f"{type(exc).__name__}: {exc}"
        chk("it raises rather than KeyError-ing", "RuntimeError" in raised, raised[:90])
        chk("the message names the missing part", "missing part number" in raised, raised[:90])
        chk("and NOTHING was uploaded first", c.puts == [], f"{len(c.puts)} PUT(s)")
        # CONTROL: the same file, same sizes, a COMPLETE list. If this failed too,
        # the guard above would be rejecting something unrelated to the short list.
        c2, am2 = FakeClient(), FakeAM()
        asyncio.get_event_loop().run_until_complete(
            um._upload_multipart(c2, am2, "ws/a", "w.bin", f, 4096, 0))
        chk("CONTROL the same file uploads fine with a complete list",
            len(c2.puts) == 4, f"{len(c2.puts)} PUT(s)")
    finally:
        um.MIN_PART_SIZE, um.PART_SIZE, um.S3_MIN_PART = _floor, _ps, _s3

print("\n[14] 408 and 429 retry; every other 4xx still fails fast")
for code, should_retry in ((408, True), (429, True), (403, False), (400, False), (503, True)):
    c = FakeClient(script=[Resp(code), Resp(200)])
    try:
        etag = asyncio.get_event_loop().run_until_complete(
            um._put_with_retry(c, "http://x/p1", b"abc", "p1"))
        ok = True
    except Exception:
        ok = False
    chk(f"{code}: {'retried and recovered' if should_retry else 'failed fast'}",
        ok is should_retry, f"{len(c.puts)} attempt(s)")

print("\n[15] a failing part cancels its siblings instead of leaving them running")
# Review measured this as correct but found the suite blind to it: reverting the
# wrapper left the suite green. My first attempt at this case was ALSO green on that
# mutant, for a reason worth writing down: run_until_complete stops the loop as soon
# as the coroutine raises, so the slow siblings never resume and never record that
# they finished. "Did a sibling finish late" is therefore untestable from outside the
# loop; both versions look identical.
#
# What does discriminate is the task STATE at the moment of the raise, inspected from
# inside the still-running loop. The wrapper cancels and awaits the siblings before
# re-raising, so none is left pending. A plain gather() leaves them running.
with tempfile.TemporaryDirectory() as td:
    _floor, _ps, _s3 = um.MIN_PART_SIZE, um.PART_SIZE, um.S3_MIN_PART
    try:
        um.MIN_PART_SIZE = um.PART_SIZE = 1024
        um.S3_MIN_PART = 1
        f = Path(td) / "w.bin"
        f.write_bytes(b"z" * 4096)                  # 4 parts

        class SlowSiblingClient(FakeClient):
            """The 2nd part URL fails at once with a 403; the others take 0.3 s."""
            def __init__(self):
                super().__init__()
                self._idx = {}

            async def put(self, url, content=None, headers=None, timeout=None):
                if url not in self._idx:
                    self._idx[url] = len(self._idx) + 1
                if self._idx[url] == 2:
                    return Resp(403)
                await asyncio.sleep(0.3)
                return await super().put(url, content=content, headers=headers,
                                         timeout=timeout)

        async def drive():
            before = set(asyncio.all_tasks())
            c, am = SlowSiblingClient(), FakeAM()
            try:
                await um._upload_multipart(c, am, "ws/a", "w.bin", f, 4096, 0)
                return "", 0, len(c._idx)
            except Exception as exc:
                # Tasks this upload created that are STILL not finished.
                leftover = [t for t in asyncio.all_tasks()
                            if t not in before and not t.done()]
                return type(exc).__name__, len(leftover), len(c._idx)

        raised, leftover, attempted = asyncio.get_event_loop().run_until_complete(drive())
        chk("the upload still fails", raised != "", raised)
        chk("no sibling task is left running when the error is raised",
            leftover == 0, f"{leftover} task(s) still pending")
        chk("CONTROL the siblings really were in flight to begin with",
            attempted > 1, f"{attempted} part URL(s) attempted")
    finally:
        um.MIN_PART_SIZE, um.PART_SIZE, um.S3_MIN_PART = _floor, _ps, _s3

print("\n[16] a refused upload does not print the presigned URL")
# A presigned URL carries its signature in the query string, so httpx's own error message is a
# working credential. A contributor pastes that into an issue without thinking about it.
SECRET_URL = "https://store.example/bucket/w.bin?X-Amz-Signature=deadbeefcafe&X-Amz-Expires=900"
c = FakeClient(script=[Resp(403)])
try:
    asyncio.get_event_loop().run_until_complete(
        um._put_with_retry(c, SECRET_URL, b"abc", "weights.pt part 3/6"))
    msg = ""
except Exception as exc:
    msg = str(exc)
chk("a 4xx still fails the upload", msg != "", msg[:60])
chk("the message does NOT contain the signature", "X-Amz-Signature" not in msg, msg[:80])
chk("nor the URL at all", SECRET_URL not in msg and "store.example" not in msg, msg[:80])
chk("and it DOES name the part", "weights.pt part 3/6" in msg, msg[:80])
chk("and the status code", "403" in msg, msg[:80])

print("\n[N] the per-file download_weight the REAL upload loop passes to put_file")
#
# WHY THIS DRIVES upload_model() AND NOT A COPY OF ITS RULE. Round 2 of review refused the
# previous evidence for exactly this reason: the per-file cases in test_download_weights.py
# restate "1 if rel_path in weight_paths else 0" inside the test, so they test a copy of the call
# site. The reviewer proved it by changing the real line back to the extension rule and watching
# every test and the live check stay green.
#
# So this stubs the server and records what the loop ACTUALLY passes. The only decision left in the
# test is what the recorded weights should be.
with tempfile.TemporaryDirectory() as td:
    pkg = Path(td) / "pkg"
    (pkg / "weights").mkdir(parents=True)
    (pkg / "rdf.yaml").write_text(
        "name: weight rule probe\ntype: model\n"
        "weights:\n  pytorch_state_dict:\n    source: weights/model.pt\n",
        encoding="utf-8",
    )
    (pkg / "weights" / "model.pt").write_bytes(b"not really a weight")
    # A sample input and a documentation archive, both with weight-like extensions. These are the
    # files the old extension rule counted.
    (pkg / "sample_input.h5").write_bytes(b"not a weight")
    (pkg / "docs.zip").write_bytes(b"nor this")

    recorded = {}

    # What the stub "stored", so the post-upload verification has something to read back. The size
    # is derived from `source` exactly as `_upload_file` derives it, so the happy path agrees by
    # construction. That makes the verification step in THIS test a pass-through rather than a real
    # check, which is fine because this case is about download_weight. The cases below prove
    # verify_upload actually discriminates.
    stored_by_stub = {}
    # Bytes to drop from a file's REPORTED stored size, so the second run below has a truncated
    # upload for the verification to catch. Empty for the clean run.
    CORRUPT = {}

    async def recording_upload(client, am, artifact_id, rel_path, source, weight):
        recorded[rel_path] = weight
        stored_by_stub[rel_path] = (
            len(source) if isinstance(source, (bytes, bytearray)) else source.stat().st_size
        )

    class _AM:
        async def read(self, *a, **kw):
            return {"config": {"permissions": {}}, "manifest": {}}

        async def create(self, *a, **kw):
            return {"id": "ws/probe-model", "alias": "probe-model"}

        async def edit(self, *a, **kw):
            return None

        async def list_children(self, *a, **kw):
            return []

        async def get_file(self, artifact_id=None, file_path=None, use_proxy=None, silent=False):
            return f"http://example.invalid/{file_path}"

        async def list_files(self, artifact_id=None, dir_path=None, stage=False, limit=None):
            # The post-upload verification reads this. Replays what the stub "stored", and
            # presents a nested path as a DIRECTORY entry so the recursive walk is exercised
            # rather than only the root listing.
            prefix = f"{dir_path}/" if dir_path else ""
            entries = []
            seen_dirs = set()
            for path, size in stored_by_stub.items():
                if not path.startswith(prefix):
                    continue
                rest = path[len(prefix):]
                if "/" in rest:
                    directory = rest.split("/", 1)[0]
                    if directory not in seen_dirs:
                        seen_dirs.add(directory)
                        entries.append({"name": directory, "type": "directory"})
                else:
                    entries.append(
                        {"name": rest, "type": "file", "size": size - CORRUPT.get(path, 0)}
                    )
            return entries

    class _Server:
        # What upload_model reads off the server: the signed-in account, for the rd+ grant.
        config = {"user": {"email": "probe@example.org", "id": "probe-id"}}

        async def get_service(self, name):
            return _AM()

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

    def _connect(config):
        return _Server()

    class _Client:
        def __init__(self, *a, **kw):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

    fake_rpc = types.ModuleType("hypha_rpc")
    fake_rpc.connect_to_server = _connect
    sys.modules["hypha_rpc"] = fake_rpc

    real_yaml = sys.modules.get("yaml")
    yaml_mod = types.ModuleType("yaml")
    yaml_mod.safe_load = lambda f: {
        "name": "weight rule probe",
        "type": "model",
        "weights": {"pytorch_state_dict": {"source": "weights/model.pt"}},
    }
    sys.modules["yaml"] = yaml_mod

    real_upload_file = um._upload_file
    real_client = httpx.AsyncClient
    um._upload_file = recording_upload
    httpx.AsyncClient = _Client
    try:
        run(um.upload_model(str(pkg), "token-not-used"))
        ran = True
        why = ""
    except Exception as exc:                                        # noqa: BLE001
        ran = False
        why = f"{type(exc).__name__}: {exc}"

    # SECOND RUN, with the stub reporting one file a byte short. Without this case the raise that
    # stops a bad upload is never exercised, and deleting it leaves every test passing: an upload
    # that silently publishes a truncated weight file would look exactly like a healthy one.
    corrupt_raised, corrupt_names_file, corrupt_why = False, False, ""
    CORRUPT["weights/model.pt"] = 1
    try:
        run(um.upload_model(str(pkg), "token-not-used"))
        corrupt_why = "no exception raised"
    except RuntimeError as exc:                                     # noqa: BLE001
        corrupt_raised = "did not arrive intact" in str(exc)
        corrupt_names_file = "ws/probe-model" in str(exc)
        corrupt_why = str(exc)
    except Exception as exc:                                        # noqa: BLE001
        corrupt_why = f"{type(exc).__name__}: {exc}"
    finally:
        CORRUPT.clear()

    # A RUN WITH --verify-sha256, which reads every weight file back. The files have to be asked for as
    # they are: httpx by itself asks for a compressed answer, and the server then compresses all of them
    # on its one core. What counts is how the client was made that does the reading.
    import hashlib

    downloads = []

    class _ReadingClient(_Client):
        def __init__(self, *a, **kw):
            self.made_with = kw

        def stream(self, method, url):
            downloads.append((method, url, self.made_with.get("headers")))

            class _Answer(_Client):
                def raise_for_status(self):
                    pass

                async def aiter_bytes(self, n):
                    yield b"not really a weight"

            return _Answer()

    without_sha256 = yaml_mod.safe_load
    yaml_mod.safe_load = lambda f: {
        "name": "weight rule probe",
        "type": "model",
        "weights": {"pytorch_state_dict": {
            "source": "weights/model.pt", "sha256": hashlib.sha256(b"not really a weight").hexdigest(),
        }},
    }
    httpx.AsyncClient = _ReadingClient
    try:
        run(um.upload_model(str(pkg), "token-not-used", verify_hashes=True))
        read_back_why = ""
    except Exception as exc:                                        # noqa: BLE001
        read_back_why = f"{type(exc).__name__}: {exc}"
    finally:
        yaml_mod.safe_load = without_sha256
        httpx.AsyncClient = _Client

    # THIRD RUN: the transfer itself dies part way through.
    #
    # This is the case --artifact-id exists for, and the one that used to lose the only thing a
    # resume needs. The upload loop had no handler, so a timeout or a 500 from the transfer
    # propagated raw: the contributor saw a traceback with no artifact id in it and the only move
    # left was to start again, abandoning the draft. A live run against a throwaway collection is
    # what found it. This case is here so it cannot come back silently.
    #
    # Note what it does NOT assert: that the resume then works. That needs a server. It asserts
    # the one thing a contributor cannot recover without, which is the id and the instruction.
    # `recorded` is deliberately NOT cleared. The download_weight cases below read it, and this
    # run dies before it reaches the files after `dying_on`, so clearing it made two of those
    # cases fail on an empty dict rather than on anything the product did.
    stored_by_stub.clear()
    dying_on = "docs.zip"

    async def dying_upload(client, am, artifact_id, rel_path, source, weight):
        if rel_path == dying_on:
            raise OSError("connection reset by peer")
        return await recording_upload(client, am, artifact_id, rel_path, source, weight)

    um._upload_file = dying_upload
    died_raised, died_names_id, died_names_file, died_chains, died_why = (
        False, False, False, False, "",
    )
    try:
        run(um.upload_model(str(pkg), "token-not-used"))
        died_why = "no exception raised"
    except RuntimeError as exc:                                     # noqa: BLE001
        died_raised = True
        died_why = str(exc)
        died_names_id = "--artifact-id ws/probe-model" in died_why
        died_names_file = dying_on in died_why
        died_chains = isinstance(exc.__cause__, OSError)
    except Exception as exc:                                        # noqa: BLE001
        died_why = f"{type(exc).__name__}: {exc}"
    finally:
        um._upload_file = recording_upload

    try:
        pass
    finally:
        um._upload_file = real_upload_file
        httpx.AsyncClient = real_client
        if real_yaml is not None:
            sys.modules["yaml"] = real_yaml

    chk("the real upload loop ran", ran, why)
    chk("--verify-sha256 reads the weight file back, and it is the right one",
        read_back_why == "" and [d[:2] for d in downloads] == [("GET", "http://example.invalid/weights/model.pt")],
        read_back_why or str(downloads))
    chk("and it asks for the file as it is, not compressed",
        [(d[2] or {}).get("Accept-Encoding") for d in downloads] == ["identity"], str(downloads))
    chk("the declared weight file gets download_weight 1",
        recorded.get("weights/model.pt") == 1, str(recorded))
    chk("a sample input with a weight extension gets 0",
        recorded.get("sample_input.h5") == 0, str(recorded))
    chk("a documentation archive gets 0",
        recorded.get("docs.zip") == 0, str(recorded))
    chk("the descriptor itself gets 0", recorded.get("rdf.yaml") == 0, str(recorded))
    chk("a truncated upload FAILS the run instead of reporting success",
        corrupt_raised, corrupt_why)
    chk("and the failure names the artifact so the upload can be repaired",
        corrupt_names_file, corrupt_why)
    chk("a transfer that dies part way raises instead of propagating raw",
        died_raised, died_why)
    chk("and the failure hands over the exact resume command",
        died_names_id, died_why)
    chk("and names the file it died on, so a reader can tell how far it got",
        died_names_file, died_why)
    chk("and keeps the original error as the cause, which says whether resuming is worth it",
        died_chains, died_why)

print("\n[V] the post-upload verification catches what a 200 response hides")


class _ListAM:
    """An artifact manager that reports exactly the stored tree it is handed."""

    def __init__(self, tree):
        self.tree = tree          # {path: size or None}
        self.calls = []

    async def list_files(self, artifact_id=None, dir_path=None, stage=False, limit=None):
        self.calls.append(dir_path)
        prefix = f"{dir_path}/" if dir_path else ""
        entries, seen = [], set()
        for path, size in self.tree.items():
            if not path.startswith(prefix):
                continue
            rest = path[len(prefix):]
            if "/" in rest:
                directory = rest.split("/", 1)[0]
                if directory not in seen:
                    seen.add(directory)
                    entries.append({"name": directory, "type": "directory"})
            else:
                entry = {"name": rest, "type": "file"}
                if size is not None:
                    entry["size"] = size
                entries.append(entry)
        return entries


def _verify(stored, expected):
    return run(um.verify_upload(_ListAM(stored), "ws/m", expected))

# The happy path, so the failures below are not just "it always complains".
chk("an intact upload reports no problems",
    _verify({"rdf.yaml": 10, "weights/model.pt": 2048},
            {"rdf.yaml": 10, "weights/model.pt": 2048}) == [],
    "")

truncated = _verify({"weights/model.pt": 3 * 1024 * 1024},
                    {"weights/model.pt": 7 * 1024 * 1024})
chk("a truncated file is caught", len(truncated) == 1, str(truncated))
chk("and the message says it is short and gives both sizes",
    truncated and "only 3145728" in truncated[0] and "7340032" in truncated[0],
    str(truncated))

missing = _verify({"rdf.yaml": 10}, {"rdf.yaml": 10, "weights/model.pt": 2048})
chk("a file that never arrived is caught", len(missing) == 1, str(missing))
chk("and it is reported as absent, not as the wrong size",
    missing and "not in the artifact" in missing[0], str(missing))

longer = _verify({"rdf.yaml": 99}, {"rdf.yaml": 10})
chk("a file LONGER than the one sent is caught too", len(longer) == 1, str(longer))

# A size the service does not report is NOT zero. `size or 0` would call an intact file empty,
# and defaulting to the expected size would pass a file nobody checked.
unsized = _verify({"weights/model.pt": None}, {"weights/model.pt": 2048})
chk("a file with no reported size is reported as UNCHECKED", len(unsized) == 1, str(unsized))
chk("and it does not claim to know the file is wrong",
    unsized and "NOT checked" in unsized[0] and "bytes in the artifact" not in unsized[0],
    str(unsized))

# Zero really is zero, and must not read as "no size reported".
chk("an empty file that was meant to be empty passes",
    _verify({"empty.txt": 0}, {"empty.txt": 0}) == [], "")
chk("an empty file that was meant to have content is caught",
    len(_verify({"weights.pt": 0}, {"weights.pt": 2048})) == 1, "")

# list_files lists ONE directory, so a verification that does not walk checks only the root and
# reports success for everything nested. That is the failure mode worth a control.
nested = _ListAM({"rdf.yaml": 10, "weights/sub/model.pt": 2048})
walked = run(um.verify_upload(nested, "ws/m", {"rdf.yaml": 10, "weights/sub/model.pt": 2048}))
chk("a file two directories deep is found and verified", walked == [], str(walked))
chk("CONTROL the walk really did recurse rather than read one listing",
    nested.calls == [None, "weights", "weights/sub"], str(nested.calls))

chk("every problem is reported, not just the first",
    len(_verify({"a": 1}, {"a": 2, "b": 3, "c": 4})) == 3, "")

print("\n[W] the part size respects S3's ceiling as well as its floor")
chk("a normal file uses the 16 MiB part size",
    um._part_size_for(100 * 1024 * 1024) == um.MIN_PART_SIZE, str(um._part_size_for(100 * 1024 * 1024)))
chk("a file past the part-count cap grows the part size",
    um._part_size_for(um.MIN_PART_SIZE * um.MAX_PARTS * 4) > um.MIN_PART_SIZE, "")
chk("the grown part size stays within S3's 5 GiB maximum",
    um._part_size_for(um.MAX_PARTS * um.S3_MAX_PART) <= um.S3_MAX_PART,
    str(um._part_size_for(um.MAX_PARTS * um.S3_MAX_PART)))

_too_big_raised = False
try:
    um._part_size_for(um.MAX_PARTS * um.S3_MAX_PART * 2)
except ValueError:
    _too_big_raised = True
chk("a file needing parts above 5 GiB is refused BEFORE anything is sent", _too_big_raised, "")
# CONTROL: the refusal must not be refusing everything large.
chk("CONTROL a 1 TiB file is still accepted",
    isinstance(um._part_size_for(1024 ** 4), int), "")

# ---------------------------------------------------------------------------
# The descriptor's sha256 map, and the checksum pass behind --verify-sha256.
# ---------------------------------------------------------------------------
print("\nthe descriptor's weight sha256 map")

_m = {
    "type": "model",
    "weights": {
        "pytorch_state_dict": {"source": "./weights.pt", "sha256": "AABB"},
        "onnx": {"source": "sub/dir/model.onnx", "sha256": "ccdd"},
        "torchscript": {"source": "https://elsewhere/remote.pt", "sha256": "eeff"},
        "keras_hdf5": {"source": "./nohash.h5"},
    },
}
_sha = um._weight_sha256s(_m)
chk("a ./ prefix is stripped, so the key is the STORED path", "weights.pt" in _sha, str(sorted(_sha)))
chk("the digest is lower-cased, so a descriptor's upper-case hash still compares",
    _sha.get("weights.pt") == "aabb", _sha.get("weights.pt"))
chk("a nested source keeps its directories", _sha.get("sub/dir/model.onnx") == "ccdd", "")
# CONTROLS: both of these must be ABSENT, and for different reasons.
chk("CONTROL a remote source is dropped, it is not a file in this artifact",
    "https://elsewhere/remote.pt" not in _sha and len(_sha) == 2, str(sorted(_sha)))
chk("CONTROL a weight with NO sha256 is omitted rather than mapped to None, so it can be "
    "reported as not checked", "nohash.h5" not in _sha, "")
chk("CONTROL a non-model declares no weight hashes",
    um._weight_sha256s({"type": "dataset", "weights": {"a": {"source": "w.pt", "sha256": "11"}}}) == {}, "")

print("\nverify_sha256 against a stored object")

class _HashResp:
    def __init__(self, chunks): self._chunks = chunks
    def raise_for_status(self): pass
    async def aiter_bytes(self, n):
        for c in self._chunks:
            yield c

class _HashClient:
    """Streams fixed bytes back, like a download of the stored object."""
    def __init__(self, payload): self.payload = payload
    def stream(self, method, url):
        chunks = [self.payload[i:i + 3] for i in range(0, len(self.payload), 3)] or [b""]
        resp = _HashResp(chunks)
        class _Ctx:
            async def __aenter__(self_inner): return resp
            async def __aexit__(self_inner, *a): return False
        return _Ctx()

class _AM:
    asked = []
    async def get_file(self, artifact_id=None, file_path=None, use_proxy=None, silent=False):
        self.asked.append((file_path, use_proxy, silent))
        return "http://example.invalid/f"

import hashlib as _hl
_payload = b"the stored bytes, streamed in several chunks"
_good = _hl.sha256(_payload).hexdigest()

_probs = asyncio.run(um.verify_sha256(_AM(), "ws/a", {"weights.pt": _good}, _HashClient(_payload)))
chk("a matching sha256 reports no problem", _probs == [], str(_probs))
chk("the file is read from the storage and not through the server, and is not counted as a download",
    _AM.asked == [("weights.pt", False, True)], str(_AM.asked))
# The half that matters: it must FAIL when the bytes differ. Hashing in chunks is exactly where
# a verifier stops discriminating, so this is asserted rather than assumed.
_probs_bad = asyncio.run(um.verify_sha256(_AM(), "ws/a", {"weights.pt": "0" * 64}, _HashClient(_payload)))
chk("a mismatching sha256 IS reported", len(_probs_bad) == 1 and "weights.pt" in _probs_bad[0],
    str(_probs_bad)[:70])
chk("the problem names both hashes, so a reader can tell which end is wrong",
    bool(_probs_bad) and _good in _probs_bad[0] and "0" * 64 in _probs_bad[0], "")

print("\n[P] which collection a run uploads into, and what a resume re-sends")
#
# WHY THESE EXIST. A review mutated two lines and the whole suite stayed green at 98 of 98:
#   upload_model.py  `parent = parent_id or PARENT_ID`     -> a fixed foreign collection
#   upload_model.py  `already.get(rel_path) == size`       -> `rel_path in already`
# The first silently sends every real submission somewhere other than the Zoo. The second skips a
# TRUNCATED file, so a resume completes while leaving a damaged upload in place. Both are exactly
# the kind of defect a test suite is for, and neither was reachable from any existing case,
# because nothing here drove the parent or the skip rule through the real loop.
#
# Like [N] above, this drives the real `upload_model()` against a stub server and records what
# the loop ACTUALLY asked the service to do, rather than restating the rule in the test.
with tempfile.TemporaryDirectory() as td:
    pkg = Path(td) / "pkg"
    pkg.mkdir()
    (pkg / "rdf.yaml").write_text("name: parent probe\ntype: model\n", encoding="utf-8")
    (pkg / "data.bin").write_bytes(b"0123456789")          # 10 bytes

    sent, created, edited = [], [], []
    stored = {}                 # what the stub reports as ALREADY stored, for a resume
    draft_manifest = {}         # the manifest the stub returns for the draft being resumed
    draft_parent = {}           # artifact id -> its parent, so a read can answer truthfully
    draft_state = {}            # artifact id -> extra read() fields (versions, staging)

    async def _recording_upload(client, am, artifact_id, rel_path, source, weight):
        sent.append(rel_path)
        stored[rel_path] = (
            len(source) if isinstance(source, (bytes, bytearray)) else source.stat().st_size
        )

    reads = []

    class _ParentAM:
        async def read(self, artifact_id=None, stage=False, **kw):
            reads.append(artifact_id)
            # A draft the test has registered, or else the collection.
            if artifact_id in draft_parent:
                out = {"manifest": dict(draft_manifest),
                       "parent_id": draft_parent[artifact_id],
                       "config": {}}
                # What the artifact manager reports for a committed artifact, measured: a
                # `versions` list, and `staging` that is None with no open stage or a list
                # holding {"_intent": "edit_version"} with an edit of the release open.
                out.update(draft_state.get(artifact_id, {}))
                return out
            return {"config": {"permissions": {}}, "manifest": {}}

        async def create(self, **kw):
            created.append(kw)
            return {"id": "ws/probe-thing", "alias": "probe-thing"}

        async def edit(self, **kw):
            edited.append(kw)

        async def list_files(self, artifact_id=None, dir_path=None, stage=False, limit=None):
            prefix = f"{dir_path}/" if dir_path else ""
            out = []
            for path, size in stored.items():
                if not path.startswith(prefix):
                    continue
                rest = path[len(prefix):]
                if "/" not in rest:
                    out.append({"name": rest, "type": "file", "size": size})
            return out

    class _ParentServer:
        config = {"user": {"email": "probe@example.org", "id": "probe-id"}}

        async def get_service(self, name):
            return _ParentAM()

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

    _saved_rpc = sys.modules.get("hypha_rpc")
    _saved_yaml = sys.modules.get("yaml")
    _fake_rpc = types.ModuleType("hypha_rpc")
    _fake_rpc.connect_to_server = lambda config: _ParentServer()
    sys.modules["hypha_rpc"] = _fake_rpc
    _y = types.ModuleType("yaml")
    _y.safe_load = lambda f: {"name": "parent probe", "type": "model"}
    sys.modules["yaml"] = _y

    _saved_upload_file = um._upload_file
    _saved_client = httpx.AsyncClient

    class _NoClient:
        def __init__(self, *a, **kw):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

    um._upload_file = _recording_upload
    httpx.AsyncClient = _NoClient
    try:
        # 1. A PLAIN RUN GOES TO THE ZOO. The mutant that hard-codes another collection dies here.
        run(um.upload_model(str(pkg), "token-not-used"))
        chk("a plain run creates the draft in the Zoo collection",
            len(created) == 1 and created[0].get("parent_id") == um.PARENT_ID,
            str([c.get("parent_id") for c in created]))

        # 2. --parent SENDS IT SOMEWHERE ELSE, and only an explicit flag can.
        created.clear(); sent.clear(); stored.clear()
        run(um.upload_model(str(pkg), "token-not-used", parent_id="ws-mine/scratch"))
        chk("--parent is the only thing that moves a run off the Zoo",
            len(created) == 1 and created[0].get("parent_id") == "ws-mine/scratch",
            str([c.get("parent_id") for c in created]))

        # 3. A RESUME RE-SENDS A WRONG-SIZE FILE. The mutant that skips on presence dies here:
        # data.bin is reported as stored at 3 bytes when the package has 10.
        created.clear(); sent.clear(); stored.clear(); edited.clear()
        draft_parent["ws/half-done"] = um.PARENT_ID
        draft_manifest.clear()
        draft_manifest.update({"id": "half-done", "id_emoji": "\U0001F994"})
        stored["data.bin"] = 3
        # CAUGHT, NOT LET FLY. Skipping a truncated file makes the post-upload verification raise,
        # and an uncaught raise here ends the whole suite at this line: the cases below would never
        # run and would be counted as neither passed nor failed. The mutant has to produce a named
        # failure, not a traceback that hides how much was left unmeasured.
        resume_error = ""
        try:
            run(um.upload_model(str(pkg), "token-not-used", artifact_id="ws/half-done"))
        except Exception as exc:                                    # noqa: BLE001
            resume_error = f"{type(exc).__name__}: {exc}"
        chk("a resume RE-SENDS a file stored at the wrong size",
            "data.bin" in sent, f"sent={sent} err={resume_error[:60]}")
        chk("and that resume then passes its own verification",
            resume_error == "", resume_error[:90])
        chk("CONTROL and a resume creates no second draft", created == [], str(created))
        chk("CONTROL a resume with both ids already set writes no manifest edit",
            edited == [], str(edited)[:80])

        # 4. A RESUME WHOSE DRAFT NEVER GOT ITS ID AND EMOJI REPAIRS THEM, rather than uploading
        # an rdf.yaml that says `id_emoji: null`.
        sent.clear(); stored.clear(); edited.clear()
        draft_manifest.clear()                     # the draft died before the id edit ran
        ids_error = ""
        try:
            run(um.upload_model(str(pkg), "token-not-used", artifact_id="ws/half-done"))
        except Exception as exc:                                    # noqa: BLE001
            ids_error = f"{type(exc).__name__}: {exc}"
        chk("CONTROL that repair run completed", ids_error == "", ids_error[:90])
        chk("a resume with no stored id/emoji writes them instead of leaving them null",
            len(edited) == 1
            and edited[0]["manifest"].get("id")
            and edited[0]["manifest"].get("id_emoji"),
            str(edited)[:100])

        # 4a-bis. A STORED EMOJI IS KEPT even when the id is missing, which is the last of the
        # review's surviving mutants and a real difference rather than an equivalent one: with the
        # id gone, `short_id` falls back to the tail of the artifact id, so re-deriving the emoji
        # from THAT can hand the draft a different emoji than the one its rdf.yaml already has,
        # and the editor then refuses every later edit because the two disagree.
        sent.clear(); stored.clear(); edited.clear()
        draft_manifest.clear()
        draft_manifest.update({"id_emoji": "\U0001F994"})        # emoji present, id absent
        with __import__("contextlib").redirect_stdout(__import__("io").StringIO()):
            run(um.upload_model(str(pkg), "token-not-used", artifact_id="ws/half-done"))
        chk("a stored emoji is kept, not re-derived from a fallback id",
            len(edited) == 1 and edited[0]["manifest"].get("id_emoji") == "\U0001F994",
            str(edited[0]["manifest"].get("id_emoji") if edited else None))

        # 4b. A RESUME TAKES ITS COLLECTION FROM THE DRAFT, which is the main point of the fix and
        # was covered by nothing: three mutations of that path survived the whole suite. No
        # --parent is passed, the draft lives in a non-Zoo collection, and what the run SAYS is
        # the oracle, because that is what a contributor acts on.
        import io, contextlib
        sent.clear(); stored.clear(); edited.clear()
        draft_parent["ws/elsewhere-thing"] = "ws-mine/coll"
        draft_manifest.clear()
        draft_manifest.update({"id": "elsewhere-thing", "id_emoji": "\U0001F994"})
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf):
            run(um.upload_model(str(pkg), "token-not-used", artifact_id="ws/elsewhere-thing"))
        said = buf.getvalue()
        chk("a resume with no --parent reports the draft's OWN collection",
            "Collection: ws-mine/coll" in said,
            said.strip().splitlines()[-1][:70] if said.strip() else "(no output)")
        chk("and offers no Zoo review step for a draft that is not in the Zoo",
            "submit_for_review" not in said and "there is no review step" in said,
            "submit_for_review mentioned" if "submit_for_review" in said else "no review-step line")

        # 4c. AND THE RESUME COMMAND IT PRINTS ON FAILURE CARRIES --parent, since that message is
        # printed exactly when someone is about to copy it. A transfer failure is injected to get
        # the message at all.
        sent.clear(); stored.clear(); edited.clear()

        async def _failing_upload(client, am, artifact_id, rel_path, source, weight):
            raise RuntimeError("injected transfer failure")

        um._upload_file = _failing_upload
        failure = ""
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                run(um.upload_model(str(pkg), "token-not-used", artifact_id="ws/elsewhere-thing"))
        except RuntimeError as exc:
            failure = str(exc)
        finally:
            um._upload_file = _recording_upload
        chk("the resume command printed on a failure names the collection too",
            "--artifact-id ws/elsewhere-thing --parent ws-mine/coll" in failure,
            failure[:100])

        # 4d. AND A RESUME THAT NEEDS NOTHING FROM THE COLLECTION DOES NOT READ IT. A draft can be
        # writable by someone who cannot read the collection it sits in, so requiring that read
        # would lock them out of their own resume.
        sent.clear(); stored.clear(); edited.clear()
        reads.clear()
        with contextlib.redirect_stdout(io.StringIO()):
            run(um.upload_model(str(pkg), "token-not-used", artifact_id="ws/elsewhere-thing"))
        chk("a resume with both ids present reads the draft and NOT its collection",
            reads == ["ws/elsewhere-thing"], str(reads))

        # 5. A --parent THAT DISAGREES WITH THE DRAFT IS REFUSED, because the two candidates are
        # a scratch collection and the public Zoo, and guessing between them is not acceptable.
        sent.clear(); stored.clear(); edited.clear()
        draft_manifest.update({"id": "half-done", "id_emoji": "\U0001F994"})
        refused = ""
        try:
            run(um.upload_model(str(pkg), "token-not-used",
                                artifact_id="ws/half-done", parent_id="ws-mine/scratch"))
            refused = "no exception raised"
        except RuntimeError as exc:
            refused = str(exc)
        chk("a --parent disagreeing with the draft's own collection is REFUSED",
            "is in" in refused and um.PARENT_ID in refused, refused[:90])

        # 6. THE REPAIR EDIT MUST NOT REPLACE THE STORED MANIFEST WHOLESALE.
        #
        # `edit(manifest=...)` REPLACES the stored manifest, it does not merge into it. The repair
        # that fills in a draft's missing id and emoji used to send the LOCAL package's manifest,
        # so every key only the stored manifest had was dropped, and `status` was forced back to
        # "draft". `status` is not descriptor content, it is where the submission has got to: the
        # BioEngine runner refuses to test a model as published unless its status is a public one
        # (measured: "the model must have a committed version and a public status"). A repair could
        # therefore move a submission backwards, and nothing here noticed.
        #
        # The rule asserted: the local package wins on the keys it carries, because the user is
        # uploading this package; the stored artifact keeps the keys only it has, because it is the
        # only place they exist; and `status` belongs to the service, not to this run.
        sent.clear(); stored.clear(); edited.clear(); created.clear()
        draft_parent["ws/stored-extras"] = um.PARENT_ID
        draft_manifest.clear()
        draft_manifest.update({
            "id_emoji": "\U0001F994",                       # emoji there, id missing: repair runs
            "status": "in-review",                          # service state, not descriptor content
            "uploader": {"email": "someone@example.org"},   # stored only, absent from the package
            "name": "a name the stored draft carries",      # in BOTH: the package must win
        })
        with contextlib.redirect_stdout(io.StringIO()):
            run(um.upload_model(str(pkg), "token-not-used", artifact_id="ws/stored-extras"))
        repaired = edited[0]["manifest"] if len(edited) == 1 else {}
        chk("the repair edit keeps a key only the STORED manifest has",
            repaired.get("uploader") == {"email": "someone@example.org"},
            f"edits={len(edited)} uploader={repaired.get('uploader')!r}")
        chk("the repair edit does not move a submission back to draft",
            repaired.get("status") == "in-review", repr(repaired.get("status")))
        chk("CONTROL the local package still wins on a key it does carry",
            repaired.get("name") == "parent probe", repr(repaired.get("name")))
        chk("CONTROL the repair still writes the id and keeps the stored emoji",
            bool(repaired.get("id")) and repaired.get("id_emoji") == "\U0001F994",
            f"id={repaired.get('id')!r} emoji={repaired.get('id_emoji')!r}")

        # 6a. THE CONTROL ON THE OTHER SIDE. A brand new draft has no stored manifest to defer to,
        # so it is still created as a draft. Without this, "keep the stored status" would also be
        # satisfied by never setting a status at all, which would hand every new submission to the
        # Zoo with no status and skip the review queue.
        sent.clear(); stored.clear(); edited.clear(); created.clear()
        with contextlib.redirect_stdout(io.StringIO()):
            run(um.upload_model(str(pkg), "token-not-used"))
        created_manifest = (created[0].get("manifest") or {}) if len(created) == 1 else {}
        chk("CONTROL a brand new draft is still created with status draft",
            created_manifest.get("status") == "draft",
            f"creates={len(created)} status={created_manifest.get('status')!r}")
        chk("CONTROL and its repair edit says draft too, having nothing stored to keep",
            len(edited) == 1 and edited[0]["manifest"].get("status") == "draft",
            f"edits={len(edited)} status="
            f"{edited[0]['manifest'].get('status') if edited else None!r}")

        # 6b. AND THE STORED STATUS WINS OVER A STATUS IN THE LOCAL PACKAGE. Nothing above puts a
        # `status` in the package at all, so the precedence between the two was asserted by the
        # order of keys in the call and by nothing else: a status expression that reads the local
        # package FIRST passes every other case in this file. Found as a surviving mutant by
        # review, reproduced at 118 of 118 before this case was written. The case feeds a local
        # `status: draft` because the precedence has to be decided whatever the source, NOT
        # because that input was shown to be common: create() writes `status` into the Hypha
        # manifest only, and the rdf.yaml this script uploads comes from set_rdf_ids, which
        # writes none. An earlier version of this comment claimed otherwise.
        sent.clear(); stored.clear(); edited.clear(); created.clear()
        draft_parent["ws/stored-status"] = um.PARENT_ID
        draft_manifest.clear()
        draft_manifest.update({"id_emoji": "\U0001F994", "status": "in-review"})
        _y.safe_load = lambda f: {"name": "parent probe", "type": "model", "status": "draft"}
        try:
            with contextlib.redirect_stdout(io.StringIO()):
                run(um.upload_model(str(pkg), "token-not-used", artifact_id="ws/stored-status"))
        finally:
            _y.safe_load = lambda f: {"name": "parent probe", "type": "model"}
        chk("the STORED status wins over a status the local package carries",
            len(edited) == 1 and edited[0]["manifest"].get("status") == "in-review",
            f"edits={len(edited)} status="
            f"{edited[0]['manifest'].get('status') if edited else None!r}")

        # 7. A RESUME POINTED AT A PUBLISHED MODEL WITH AN OPEN EDIT IS REFUSED before a single file
        # is sent. A mistaken paste must not mix a package into a release that people have cited.
        # The mutant that deletes the guard dies here: the stub accepts the write, so `sent` fills.
        # The stored manifest has NO id and NO emoji, so the resume's manifest repair edit would run
        # for this artifact. That pins the guard BEFORE that edit: placed after it, `edited` would
        # no longer be empty.
        sent.clear(); stored.clear(); edited.clear(); created.clear()
        draft_parent["ws/published-model"] = um.PARENT_ID
        draft_manifest.clear()
        draft_state["ws/published-model"] = {
            "versions": [{"version": "v0"}, {"version": "v1"}],
            "staging": [{"_intent": "edit_version"}],
        }
        published = ""
        try:
            run(um.upload_model(str(pkg), "token-not-used", artifact_id="ws/published-model"))
            published = "no exception raised"
        except RuntimeError as exc:
            published = str(exc)
        chk("a resume into a published model with an OPEN edit stage is REFUSED",
            "not an unpublished staged draft" in published, published[:90])
        chk("and nothing was sent into that published model", sent == [], str(sent))
        chk("and no manifest edit was written, though the stored manifest lacks its ids",
            edited == [], str(edited)[:120])
        chk("and the refusal says what it found: the versions and the open stage",
            "2 committed version(s), latest v1" in published and "OPEN edit of the published release"
            in published, published[:140])

        # 8. A PUBLISHED MODEL WITH NO OPEN STAGE IS REFUSED TOO, with its own wording. The service
        # would refuse the first write anyway ("Artifact must be in staging mode."), but only with
        # a traceback that does not say why.
        # `stored` is cleared too, or the files case 7 left behind would make a run without the
        # guard skip them as already stored, and "nothing was sent" would pass without a guard.
        sent.clear(); stored.clear(); edited.clear()
        draft_state["ws/published-model"] = {"versions": [{"version": "v0"}], "staging": None}
        no_stage = ""
        try:
            run(um.upload_model(str(pkg), "token-not-used", artifact_id="ws/published-model"))
            no_stage = "no exception raised"
        except RuntimeError as exc:
            no_stage = str(exc)
        chk("a resume into a published model with NO open stage is refused, saying so",
            "latest v0" in no_stage and "no open stage" in no_stage, no_stage[:120])
        chk("CONTROL and that wording is not the open-stage wording",
            "OPEN edit" not in no_stage, no_stage[:120])
        chk("and nothing was sent", sent == [], str(sent))
        chk("and no manifest edit was written", edited == [], str(edited)[:120])

        # 8b. A PUBLISHED MODEL WITH AN OPEN NEW-VERSION DRAFT, the ordinary state of a model in
        # the "Maintaining your model" flow, is refused too, and the refusal
        # must not call it an edit of the published release. The marker is one entry
        # in the `staging` LIST, next to the file entries, which is how the service reports it.
        sent.clear(); stored.clear(); edited.clear()
        draft_state["ws/published-model"] = {
            "versions": [{"version": "v0"}],
            "staging": [{"path": "rdf.yaml"}, {"_intent": "new_version"}],
        }
        new_version = ""
        try:
            run(um.upload_model(str(pkg), "token-not-used", artifact_id="ws/published-model"))
            new_version = "no exception raised"
        except RuntimeError as exc:
            new_version = str(exc)
        chk("a resume into a published model with a new-version draft is refused, naming it",
            "not an unpublished staged draft" in new_version
            and "new-version draft" in new_version, new_version[:140])
        chk("and that refusal does not call the draft an edit of the published release",
            "OPEN edit" not in new_version,
            new_version[:160])
        chk("and nothing was sent or edited", sent == [] and edited == [],
            f"sent={sent} edited={str(edited)[:60]}")

        # 9. CONTROL: AN UNPUBLISHED DRAFT STILL RESUMES. The read reports versions as an empty
        # list and a new-version stage open. The open stage carries the same marker as case 8b,
        # so the guard has to decide on committed versions, not on the kind of stage. The mutant that
        # refuses every resume dies here.
        sent.clear(); stored.clear(); edited.clear()
        draft_state["ws/half-done"] = {"versions": [],
                                       "staging": [{"path": "rdf.yaml"}, {"_intent": "new_version"}]}
        draft_manifest.update({"id": "half-done", "id_emoji": "\U0001F994"})
        draft_ok = ""
        try:
            run(um.upload_model(str(pkg), "token-not-used", artifact_id="ws/half-done"))
        except Exception as exc:                                    # noqa: BLE001
            draft_ok = f"{type(exc).__name__}: {exc}"
        chk("CONTROL an unpublished draft (versions=[]) still resumes and uploads",
            draft_ok == "" and "data.bin" in sent, f"sent={sent} err={draft_ok[:80]}")
    finally:
        um._upload_file = _saved_upload_file
        httpx.AsyncClient = _saved_client
        if _saved_rpc is not None:
            sys.modules["hypha_rpc"] = _saved_rpc
        if _saved_yaml is not None:
            sys.modules["yaml"] = _saved_yaml

print("\n[V] the version gate AT ITS CALL SITE, with the real gate restored")
# --self-test proves the comparison. This proves upload_model() actually consults it, and that it
# does so BEFORE opening a connection, which is the whole point: a refusal after the parts have
# gone is the failure being prevented. A mutant that deletes the call passes --self-test 11 of 11
# and dies here.
with tempfile.TemporaryDirectory() as td:
    pkg = Path(td) / "pkg"
    pkg.mkdir(parents=True)
    (pkg / "rdf.yaml").write_text("name: gate probe\ntype: model\n", encoding="utf-8")

    connects = []

    class _GateServer:
        """Stops the run the moment it is entered, having proved it got this far."""

        async def __aenter__(self):
            raise AssertionError("stubbed: the run reached connect_to_server")

        async def __aexit__(self, *a):
            return False

    # Deliberately NOT an async def. upload_model does `async with connect_to_server(...)`, which
    # evaluates the call first and then looks for __aenter__ on the result, so an async def would
    # hand back a bare coroutine, fail with AttributeError: __aexit__, and never run its own body:
    # the call would go unrecorded and this arm's control would read 0 connections on a run that
    # really did reach the connection. Measured while writing it.
    def _connect_recording(cfg, *a, **k):
        connects.append(cfg)
        return _GateServer()

    _gate_saved_rpc = sys.modules.get("hypha_rpc")
    _gate_rpc = types.ModuleType("hypha_rpc")
    _gate_rpc.connect_to_server = _connect_recording
    sys.modules["hypha_rpc"] = _gate_rpc

    import importlib.metadata as _gate_md
    _gate_real_version = _gate_md.version
    um._require_hypha_rpc = _real_require_hypha_rpc
    try:
        # BELOW the floor: refuse, and never connect.
        _gate_md.version = lambda name: "0.1.12" if name == "hypha-rpc" else _gate_real_version(name)
        connects.clear()
        old_outcome = ""
        try:
            run(um.upload_model(str(pkg), "token-not-used"))
            old_outcome = "returned without refusing"
        except SystemExit as exc:
            old_outcome = f"SystemExit: {exc}"
        except BaseException as exc:                                # noqa: BLE001
            old_outcome = f"{type(exc).__name__}: {exc}"
        chk("an old hypha-rpc is refused by upload_model() itself",
            old_outcome.startswith("SystemExit") and "0.21.47" in old_outcome,
            old_outcome[:90])
        chk("and it refuses BEFORE opening a connection",
            connects == [], f"connect_to_server calls={len(connects)}")

        # CONTROL at the floor: the gate must NOT be what stops this one. Without this arm a gate
        # that refused every version would pass the two checks above.
        _gate_md.version = lambda name: "0.21.47" if name == "hypha-rpc" else _gate_real_version(name)
        connects.clear()
        new_outcome = ""
        try:
            run(um.upload_model(str(pkg), "token-not-used"))
            new_outcome = "returned"
        except SystemExit as exc:
            new_outcome = f"SystemExit: {exc}"
        except BaseException as exc:                                # noqa: BLE001
            new_outcome = f"{type(exc).__name__}: {exc}"
        chk("CONTROL a hypha-rpc at the floor is not stopped by the gate",
            not new_outcome.startswith("SystemExit"), new_outcome[:90])
        chk("CONTROL and that run does reach connect_to_server",
            len(connects) == 1, f"connect_to_server calls={len(connects)}")
    finally:
        _gate_md.version = _gate_real_version
        um._require_hypha_rpc = lambda: None
        if _gate_saved_rpc is not None:
            sys.modules["hypha_rpc"] = _gate_saved_rpc

# The examples of this skill import from these scripts, and nobody runs them here. One that imports a name
# which is gone stops an agent in the middle of its work. READ from the text, nothing is imported.
print("\nwhat the examples import from the scripts")
import ast
import re

_scripts = Path(__file__).resolve().parent
_wanted = []
for _page in sorted(_scripts.parent.rglob("*.md")):
    for _block in re.findall(r"```python\n(.*?)```", re.sub(r"(?m)^> ?", "", _page.read_text("utf-8")), re.S):
        for _module, _names in re.findall(r"(?m)^\s*from (\w+) import ([\w, ]+)", _block):
            if (_scripts / f"{_module}.py").is_file():
                _wanted += [(_page.name, _module, _name.strip()) for _name in _names.split(",")]
_defined = {
    _module: {
        _name
        for _node in ast.parse((_scripts / f"{_module}.py").read_text("utf-8")).body
        for _name in (
            [_node.name] if hasattr(_node, "name")
            else [_t.id for _t in getattr(_node, "targets", []) if isinstance(_t, ast.Name)]
        )
    }
    for _module in {_w[1] for _w in _wanted}
}
chk("CONTROL there are examples that import from the scripts", len(_wanted) > 0, f"{len(_wanted)} names")
_gone = [f"{_p}: {_m}.{_n}" for _p, _m, _n in _wanted if _n not in _defined[_m]]
chk("every name they import is there", _gone == [], str(_gone))

print(f"\n{len(PASS)} passed, {len(FAIL)} failed, {len(PASS)+len(FAIL)} cases ran")
if FAIL:
    print("FAILED: " + "; ".join(FAIL))
sys.exit(1 if FAIL else 0)
