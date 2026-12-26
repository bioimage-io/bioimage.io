# BioEngine CLI Reference

Two CLIs ship with this repo:

| CLI | Entry point | Audience |
|---|---|---|
| **`bioengine`** | `pip install "bioengine[cli] @ git+https://github.com/aicell-lab/bioengine.git"` (Python ≥3.11) | App authors and end users — deploy apps, call services, inspect clusters. Also wraps worker startup via [§ `bioengine worker`](#bioengine-worker--run-the-worker-container). |
| **`python -m bioengine.worker`** | Built into the published worker image `ghcr.io/aicell-lab/bioengine-worker:<version>` | Operators bringing up a worker process (Docker, SLURM, K8s). Documented in [§ `python -m bioengine.worker` — worker process](#python--m-bioengineworker--worker-process). |

This document covers both. Most agents only need the `bioengine` half; jump to the worker section when bringing up infrastructure.

## Prerequisites

```bash
set -a; source .env; set +a   # HYPHA_TOKEN. No token? scripts/get_token.py (hypha_setup.md, section 1)
export BIOENGINE_WORKER_SERVICE_ID=<workspace>/<worker-client-id>:bioengine-worker  # full id, see service_ids.md
export BIOENGINE_SERVER_URL=https://hypha.aicell.io               # optional, this is the default
```

## How to read the command blocks below

**They are condensed summaries, not captured `--help` output.** Run `bioengine <command> --help`
when you want the exact text. Each block deliberately differs from what click prints, in the same
three ways throughout:

- it adds an **`Arguments:`** section, which click does not print as a section at all — the
  argument names appear only inside the `Usage:` line;
- it omits click's own `--help  Show this message and exit.`, which every command has;
- it compresses option help onto one line each, and sometimes says what a value *means* rather
  than quoting click's wording;
- it wraps an optional positional in brackets (`[APP_ID...]` where click prints `APP_ID...`).

**Every `apps` and `cluster` command that connects to a worker also takes `--worker SERVICE_ID`
and `--token TOKEN`**, or their `BIOENGINE_WORKER_SERVICE_ID` and `HYPHA_TOKEN` environment
variables above, and the blocks below do not repeat them. The exception is `apps validate`, which
connects to nothing and takes no options at all; its own block says so.

Measured against CLI **0.16.172**: with those conventions and the shared options accounted for,
every block's flag names and argument names match what the CLI declares.

⚠ **That measurement is about NAMES, not about what the option help SAYS.** Nothing checks the
third convention above — a one-line description of what a value means can drift from the
behaviour it describes while every name still matches, and the version-boundary notes further down
each section are where the real semantics live. Read those, not the summary line, before relying
on what a value does.

---

## `bioengine call` — call any service method

```
Usage: bioengine call [OPTIONS] SERVICE_ID [METHOD]

Call any method on any deployed BioEngine service.

Arguments:
  SERVICE_ID   Hypha service ID, e.g. 'bioimage-io/model-runner' or 'my-workspace/my-app'
  METHOD       Method to call (omit with --list-methods)

Options:
  --args JSON          Arguments as a JSON object: '{"key": "val", "n": 10}'
  --arg KEY=VALUE      Individual argument (auto-typed: int/float/bool/str). Repeat for multiple.
  --list-methods       List available methods without calling one
  --json               Output as JSON (auto-enabled when stdout is not a TTY)
  --token TOKEN        Auth token (or HYPHA_TOKEN env var)
```

**Examples:** (`get_status` and `search_models` are real model-runner methods. There is no `ping` and no `search` — both exit 1 with `Method '…' not found`. `--list-methods` is the authority.)

```bash
# Discover methods
bioengine call bioimage-io/model-runner --list-methods

# Call with no arguments
bioengine call bioimage-io/model-runner get_status --json

# Call with JSON arguments (recommended for AI agents)
bioengine call bioimage-io/model-runner search_models --args '{"keywords": ["nucleus"], "limit": 5}' --json

# Call with individual --arg flags (auto-typed)
bioengine call bioimage-io/my-app process --arg text=hello --arg max_length=100 --json

# Mix --args base with --arg overrides
bioengine call bioimage-io/my-app run --args '{"mode": "fast"}' --arg debug=true --json
```

**Argument auto-typing with `--arg`:**
- `"true"` / `"false"` → `bool`
- Digits only → `int`
- Digits with decimal → `float`
- Else → `str`
- For lists/dicts use `--args '{"key": [1,2,3]}'` instead

---

## `bioengine apps` — deploy and manage applications

### `bioengine apps validate`

```
Usage: bioengine apps validate [OPTIONS] APP_DIR

Validate a local BioEngine app directory's manifest.yaml.

Runs the v0.6.0 manifest validator locally — checks for required fields,
rejects legacy `deployments:` lists with a migration hint, and verifies
that `entry:` matches `package.module:ClassName`.

Offline: it opens no connection, so it cannot tell you whether `id` is
already taken in the workspace you upload to. The success output says so.

Arguments:
  APP_DIR   Directory with manifest.yaml and deployment .py file(s)

Options:
  (none — this is the one command that takes neither --worker nor --token,
   because it opens no connection)
```

⚠ **`validate` passing does NOT mean `upload` will.** It is the only command here that is
entirely local, so the one question it cannot answer is the one most likely to stop you: whether
the `id` in your `manifest.yaml` is free in the workspace you are about to upload to. The success
output below spells that out, including what happens when something that is not an application
holds the id.

```bash
bioengine apps validate ./my-app/
# OK: /path/to/my-app/manifest.yaml is a valid v0.6.0 BioEngine app manifest.
#
# Checked locally: structure, required fields, and `entry`.
# NOT checked: whether the id 'my-app' is free in the workspace you upload to. This
# command opens no connection, so it cannot know. Upload resolves the id against the
# WHOLE workspace, not just the application collection, and what happens next depends
# on what already holds it there.
# If an APPLICATION holds 'my-app', `bioengine apps upload` refuses the bundle unless
# the manifest version is higher than every version that id already carries — and if
# the lineage is not yours, the id itself is what has to change.
# If something that is NOT an application holds it — a dataset, a model — whether the
# upload is refused depends on the WORKER you upload to: a worker at 0.16.142 or later
# refuses outright, at any manifest version, and leaves the artifact alone. A worker at
# or below 0.16.141 DELETES that artifact and recreates it as an app. This command is
# offline, so it cannot tell which you have: run `bioengine call <worker-service-id>
# get_status` and read bioengine_version.
# So `bioengine apps list` does not settle this on its own: it shows only the
# application collection. The ids from `bioengine apps status` are APPLICATION ids of
# running deployments, a different namespace again: an id absent there can still be
# taken as an artifact.
```

Transcribed from a CLI at `0.16.171`. The `id` is interpolated from your manifest, so the
exact bytes differ per app, and each note line is one long line, wrapped above to fit — five
of them after the `OK:` line and the blank line.

**What this command prints is decided by the version of the CLI you installed, not by any
worker**: `validate` runs entirely offline. The five-line note above arrives from a CLI at
`0.16.142` or later. A CLI from `0.16.105` to `0.16.141` prints a shorter three-line note
that covers only the *application* case and ends `To see which ids exist: bioengine apps
list` — which reads as though that command answered the question, and it does not. `0.16.104`
and earlier print the `OK:` line and nothing else.

So on an older CLI the output is **incomplete in a way that can cost you data**: if a dataset,
a model, or anything else that is not an application holds the id, a released worker up to and
including `0.16.141` deletes that artifact and recreates it as an app, with no version error
at all, and the three-line note never mentions the case. Read the note and the paragraph below
before you reuse an id you did not choose yourself.

**The two `0.16.142`s in that note are different things, and reading them as one is the trap
the note itself warns about.** The first is the CLI you installed, which decides what the
note *says*. The second is the **worker** you upload to, which decides what actually
*happens* — `0.16.142` or later refuses, anything at or below `0.16.141` still deletes. They
are independent: since the install line above tracks `main`, a current CLI telling you
"refused outright" is entirely compatible with a worker that will delete. The note's own last
sentence is the instruction — read the worker's `bioengine_version` rather than trusting the
CLI's wording, because `validate` is offline and cannot see the worker at all.

A manifest that fails validation prints nothing at all on stdout: it exits 1 and names the
offending field on stderr, as `Error: Invalid manifest at <path>:` followed by the field.

> **A green `validate` is not clearance to upload, because it never looked at the workspace.** It takes no `--worker` and no `--token` and opens no connection, so it cannot know whether the `id` your manifest claims is already taken where you are uploading, and `id` is one of the required fields it *does* check, which is what makes the `OK:` read as covering it. What happens to a taken id depends on **what** holds it and on **which worker version** you upload to, and `bioengine apps list` does not settle it. The rule, with both cases and the version boundary, is the note and the two paragraphs above: if an application holds the id, an upload whose version is not higher than every version it carries is refused; if anything else holds it, a worker at `0.16.142` or later refuses the upload and one at or below `0.16.141` deletes that artifact and recreates it as an app. Pick an id you know is new, or read the worker's `bioengine_version` first.

### `bioengine apps deploy`

```
Usage: bioengine apps deploy [OPTIONS] APP_DIR

Upload and immediately deploy a local BioEngine app directory.

Arguments:
  APP_DIR   Directory with manifest.yaml and deployment .py file(s)

Options:
  --app-id ID          Stable instance ID (pass same ID to update in-place; default: auto-generated)
  --no-gpu             Disable GPU even if worker has GPUs
  --env KEY=VALUE      Environment variable (repeat for multiple; prefix with _ for secrets)
  --hypha-token TOKEN  Token injected as HYPHA_TOKEN inside the Ray actor.
                       Required for apps that connect back to Hypha.
                       Default: none for a new app; an updated app keeps the
                       stored one, which a restart of the worker removes.
                       same = the token of this command. '' = clear it.
  --worker SERVICE     Worker service ID (or BIOENGINE_WORKER_SERVICE_ID)
  --token TOKEN        Auth token (or HYPHA_TOKEN)
```

> **Important**: an app that calls Hypha itself needs `--hypha-token same` or `--hypha-token TOKEN` at every deploy and update. A CLI before 0.16.204 gives the app the token of the command by default, and passes the word `same` on as if it were the token, without an error. Do not use `--env HYPHA_TOKEN=...`: `--hypha-token` overwrites it, and without that option it is lost when the worker restarts. See [build-app.md § 6](build-app.md#6-upload-deploy-call).

```bash
bioengine apps deploy ./my-app/
bioengine apps deploy ./my-app/ --app-id my-app   # stable ID — enables in-place updates
bioengine apps deploy ./my-app/ --no-gpu --env _API_KEY=secret
bioengine apps deploy ./my-app/ --app-id my-app --hypha-token same
```

### `bioengine apps upload`

```
Usage: bioengine apps upload [OPTIONS] APP_DIR

Upload app files to Hypha artifact storage (without deploying).
Prints the artifact ID on success — pass it to `bioengine apps run`.

Arguments:
  APP_DIR   Directory with manifest.yaml and deployment .py file(s)

Options:
  --public             Make the uploaded artifact publicly readable
                       (accessible without a token). Off by default.
  --worker SERVICE     Worker service ID (or BIOENGINE_WORKER_SERVICE_ID)
  --token TOKEN        Auth token (or HYPHA_TOKEN)
```

> **`--public` widens who can read the bundle, not just who can run it.** It makes the uploaded artifact readable without a token, so treat it as publishing the app directory's contents. It is off by default; prefer uploading private and widening deliberately, since an app bundle often carries more than the code you meant to share.

### `bioengine apps run`

```
Usage: bioengine apps run [OPTIONS] ARTIFACT_ID

Deploy a BioEngine application from artifact storage.

Options:
  --app-id ID          Instance ID (pass same ID to update in-place)
  --version VER        Specific artifact version. Omitting it does NOT mean "latest"
                       when --app-id names an already-running instance: that keeps the
                       version it is on. See history.md § Which version you get.
  --no-gpu             Disable GPU
  --env KEY=VALUE      Environment variable (repeat for multiple)
  --hypha-token TOKEN  Token injected as HYPHA_TOKEN inside the Ray actor.
                       Required for apps that connect back to Hypha.
                       Default: none for a new app; an updated app keeps the
                       stored one, which a restart of the worker removes.
                       same = the token of this command. '' = clear it.
```

> **Important**: an app that calls Hypha itself needs `--hypha-token same` or `--hypha-token TOKEN` at every deploy and update. A CLI before 0.16.204 gives the app the token of the command by default, and passes the word `same` on as if it were the token, without an error. Do not use `--env HYPHA_TOKEN=...`: `--hypha-token` overwrites it, and without that option it is lost when the worker restarts. See [build-app.md § 6](build-app.md#6-upload-deploy-call).

```bash
bioengine apps run bioimage-io/my-app
bioengine apps run bioimage-io/my-app --app-id production --version 1.2.0
bioengine apps run bioimage-io/my-app --hypha-token same
```

### `bioengine apps list`

```
Usage: bioengine apps list [OPTIONS]
Options: --json
```

### `bioengine apps status`

```
Usage: bioengine apps status [OPTIONS] [APP_ID...]

Arguments:
  APP_ID...   One or more app IDs (default: all running apps)

Options:
  --logs N   Log lines per replica [default: 10]; 0 for none; -1 depends on the
             worker version — read on
  --json
```

### `bioengine apps logs`

```
Usage: bioengine apps logs [OPTIONS] APP_ID
Options: -n/--tail N [default: 100] (0 for none; -1 documented as "all" — read on), --json
```

**The two special values — and which worker you are talking to decides what they
do.** Both commands take them, and both reach the same `logs_tail` parameter on
the worker's `get_app_status` (whose own default is `30`, not either CLI default).
**`-1` changed meaning in worker 0.16.166**: from 0.16.166 it really is the whole
stream, while on **0.16.165 and earlier** it returns neither all of the log nor
the end of it — and nor does a big `N`. So read the version boundary before the
behaviour. The three ⚠ warnings below about `-1`, large `N` and decoding hold for
**0.16.165 and earlier**, and what `-1` does from 0.16.166 is the separate block
after them. The ⚠ warning about `0` is not one of the three: its boundary is
**0.16.164**, two releases earlier, and it is called out on its own line.
Check which worker you are talking to with `bioengine_version` from `get_status`,
not with your client's version, because the two are released separately.

`0` means **no log lines at all**. Reach for it to shrink a reply: the replicas
are still listed, with their timestamps and any death cause, and only the log
text is dropped. ⚠ **On workers before 0.16.164, `0` did the opposite** — it fell
through to the log agent's own default and returned **a thousand lines per
stream**, so a caller asking for nothing got more than the default asks for.

**Anything below `-1` is not a third special value, and which worker you ask
decides what you are told.** `-1` and `0` are the only negatives with a meaning.
**From worker 0.16.172 a value below `-1` is refused**, with a message naming
what is accepted; the same holds for the per-dead-replica count. **A worker at or
below 0.16.171 does not refuse it**: the value reaches Ray's log agent as a line
count below `-1`, which returns no bytes and then fails the HTTP response with a
500, so you get a transport error rather than anything about your argument. So
`--tail -5` is a client-side typo on a current worker and an opaque 500 on an
older one. Neither is a way to ask for more than `-1` gives you.

⚠ **`-1` does not return the whole log. It returns roughly the FIRST 64 KiB —
the OLDEST part — and stops.** Measured with Ray 2.55.1's `get_log` on a local
actor's 4,002-line (244,035 B) log: `tail=-1` returned lines 1–1073, 26.9% of the
file, while `tail=30` returned lines 3970–3999. That measurement is one layer
below the CLI — Ray's own log API on a plain actor, not a BioEngine replica
through `--logs` — but it is the layer the truncation happens in, so the same
shape reaches you through either command. So `-1` is not a big read you might not
want; it is a small read of the wrong end, and it happens on **every** log over
64 KiB. If you reach for `-1` "to see the crash", you get the startup banner and
no error.

⚠ **A large finite `N` fails the same way.** The log agent seeks back `N` lines
and then streams forward from there in 64 KiB blocks, and the worker keeps only
the first block — so you keep the OLDEST 64 KiB of the window you asked for and
lose its **recent** end, which is the end you wanted. `--tail 5000` is nearly
always wider than one block. Keep the tail small enough to fit in 64 KiB, a few
hundred lines of ordinary log, and treat any larger request as silently cut off
at the end you care about. (This mechanism is read from the Ray 2.55.1 log
agent's source and the worker's own first-block read, not measured directly; the
4,002-line figures above are measured.)

⚠ **And a decode failure costs more than the log.** If the block boundary falls
inside a multi-byte character, the decode raises, and the replica's whole entry
is replaced by an empty `stdout`, one error line in `stderr`, and **no**
`creation_timestamp` or `timezone`. So `Error retrieving logs: 'utf-8' codec
can't decode` beside an empty `stdout` does **not** mean the replica printed
nothing on stdout — it means both streams were discarded. Read it as this, not as
a broken replica.

#### From worker 0.16.166, `-1` really is the whole stream

**All three ⚠ warnings above about `-1`, large `N` and decoding stop applying at
0.16.166** — the `0` warning is not one of them and stopped applying two releases
earlier, at 0.16.164. The worker no
longer keeps only the first chunk: it reads the stream to the end, joins the raw
bytes and decodes **once**. So a multi-byte character split across a 64 KiB
boundary is reconstructed intact instead of raising, and a large finite `N` keeps
the recent end of the window you asked for.

⚠ **`-1` is now an expensive request rather than a wrong one.** It READS the whole
log file off the replica's node. Ray rotates a worker log at 512 MiB, so that read
can be hundreds of megabytes, and all of it crosses the wire even though at most
**4 MiB per stream** is returned to you. You pay it per stream, per replica, per
deployment — `get_app_status` with `-1` on a long-lived app is the slow shape to
avoid. A finite tail is now read correctly, so a few hundred lines is both cheap
and accurate, and is what to reach for when you want the recent end.

**A truncated stream always admits it, in its own first line.** Past 4 MiB the
**OLDEST** bytes are dropped — you keep the newest output — and a notice is
inserted as line one:

```
[4201984 earlier bytes of this stream were omitted: over the 4194304 byte per-stream limit. The newest output is below.]
```

⚠ **From 0.16.169 the line after that notice is a whole line, with one
exception: a single log line longer than the retained window.** (On 0.16.166 to
0.16.168 it can be a fragment whatever your line lengths are — the next
warning.) There is no line break inside the window
to resume at, so the output opens part-way through that one line however the trim
is written, possibly on a U+FFFD replacement character where the cut split a
multi-byte sequence. Discarding the fragment would be worse than showing it, so
the fragment is kept.

⚠ **On workers 0.16.166 to 0.16.168 the exception is much wider: a truncated
stream that also stopped early can open on a fragment whatever your line
lengths are.** Those three releases trim to a line boundary only when the
retained bytes come out *over* the limit, and dropping whole chunks can leave
them exactly *at* it, in which case no trim runs. **From 0.16.169** the trim is
keyed on whether anything was dropped, so only the single-long-line case above
survives. Read `bioengine_version` from `get_status` to know which you are on.

Probed against each release's own code with simulated streams, not against a
live worker. The case is the one this warning used to describe: 76,000 ordinary
200-byte lines (15.2 MB) in 64 KiB chunks, broken at chunk 100, so the stream is
truncated **and** stopped early at once.

| worker | line two |
|---|---|
| 0.16.168 | a **103-character fragment** — ordinary line lengths, still a fragment |
| 0.16.169 | the intact **199-character** line, **0** U+FFFD |

And the surviving case, on 0.16.169: one 8,388,606-byte line with no newline in
it returns two lines, the second a 1,398,102-character fragment opening with
**1** U+FFFD.

⚠ **A progress bar is one line as far as this is concerned.** `tqdm` and friends
write `\r` and no `\n`, so a long-running bar is a single line by the worker's
reckoning however many updates it contains — there is no newline in the window
to resume at, and the single-long-line exception applies. Probed on both
releases: a 4,199,999-byte `\r`-separated bar opens its output on
`'71 [00:01<00:02]'`, a fragment. Python's `splitlines()` then splits on `\r`
and hands you 199,730 lines, so it *looks* like ordinary multi-line output with
a mangled first line. This is the realistic way to meet the exception — far more
so than deliberately emitting a 4 MiB line.

**A read that breaks partway keeps what already arrived**, with a notice appended
as the last line instead of the whole stream being lost:

```
[Reading this stream stopped early after 1048576 bytes and the rest could not be read: ConnectionError: Connection broken. The output above did arrive.]
```

⚠ **That byte count is what was KEPT, not what arrived.** It counts the bytes
still held after the 4 MiB per-stream cap, so a read that pulled 6,553,600 bytes
off the node before breaking reports `after 4194304 bytes` — probed against
0.16.169's code with a simulated stream, not against a live worker. It is the
cap *or a little above it*: whole chunks are dropped, so the figure can overshoot
by up to one chunk (measured: `after 4200000 bytes` when the stream arrived in
60,000-byte pieces). That overshoot is the first term in the next note.

⚠ **Adding the `omitted` figure to it gives you an UPPER BOUND on the transfer,
and the overshoot has TWO terms, not one.** Both terms are bytes that `omitted`
counts and the kept figure counted as well:

```
overshoot = (kept figure - 4194304)  +  (bytes the whole-line trim removed)
            \__ up to one chunk ___/     \__ under the line the cut fell in __/
```

The first term exists because whole chunks are dropped, so the retained bytes
land *at or above* the cap rather than on it. The second is the distance from
the cut to the next newline. Either can be zero, and the sum is exact — the
transfer figure, not a bound — when both are: chunks that divide the window
evenly, and a cut that fell on a line boundary.

Probed on 0.16.169 with 200-byte lines, sweeping the stop point across **every**
cell that is above the cap, so no figure below is one lucky stop. The byte
*ranges* are properties of the behaviour; the **cell counts are specific to this
probe's 16,000,000-byte stream** and scale with the stream, so read them as how
much was swept, not as a figure to reproduce:

| chunks | first term | second term | overshoot |
|---|---|---|---|
| 64 KiB (divides the window) | 0 | 0–192 | **0 to 192** bytes, 179 cells |
| 60,000 | 5,696 | 104 in every cell | **5,800**, 196 cells |
| 50,001 | 5,780 | 0–199 | **5,780 to 5,979**, 235 cells |

The identity above held in all 610 cells. Two further shapes, each sweeping the
stop point: with **1,000,000-byte lines** the overshoot reaches **992,256** bytes
(15.1 chunks at 64 KiB) — so it is bounded by the line, not by the chunk; and
with lines of exactly 65,535 bytes plus a newline, where every cut lands on a
boundary, it is **0** at every stop.

So neither number alone is the transfer cost. The second term is the one you
control: keep log lines small and the overshoot is at most one chunk plus
one line.

⚠ **Do not treat 64 KiB as "the" chunk size.** It is the size the worker's own
tests simulate, but `ray.util.state.get_log` streams with
`iter_content(chunk_size=None)` (read from Ray 2.55.1's source, not measured),
which hands over whatever the HTTP transport delivers. The 64 KiB row above is
one illustrative
case that happens to zero the first term; a real stream need not.

On **0.16.166 to 0.16.168** the first term behaves the same way, so the
overshoot there is **5,800 at 60,000-byte chunks exactly as on 0.16.169** — the
sum is *not* exact on those releases in general. It is exact only when the
retained bytes land precisely on the cap, which is also the condition under
which those releases skip the trim and open the stream on a fragment instead.
And when their trim does run it can remove a **whole** line rather than part of
one: the second term reached 200 bytes on 200-byte lines, one more than
0.16.169's maximum of 199. That is the original behaviour of the overflow
path in released code, not a regression introduced in those releases --
0.16.169 narrowed it.

⚠ **Both notices are the worker's text, not your application's.** They appear in
the same `stdout`/`stderr` line lists as the replica's own output, so a parser that
treats every line as program output will attribute them to your app. Match the
leading `[` and the trailing `]` if you need to strip them.

**One failing stream no longer costs the other.** A stream that could not be
retrieved carries a single error line in **that** stream only; the other stream,
`creation_timestamp`, `timezone` and any `death_cause` still come back. The
"both streams were discarded" reading above is specific to 0.16.165 and earlier.

**Use this, not `apps status`, after a crash.** Only `apps logs` requests a dead replica's logs (`n_previous_replica=1`); `apps status` fetches live replicas only, because every dead replica adds a GCS lookup to a command meant for polling. Measured on a live worker: per deployment `apps logs` returned 2 replicas, `apps status --logs N --json` returned 1.

Clients **before 0.16.45** printed empty per-deployment sections here while the replica had thousands of characters of logs — they read `logs` off the replica projection, which never carries that key. Upgrade; `apps status --logs N --json` was the workaround and it is the wrong command for a crash.

`--json` on either command returns the same shape — the full status dict keyed by app id — in which `deployments[<name>]["logs"]` is a dict keyed by replica id whose values are **dicts** — `creation_timestamp`, `timezone`, `stdout`, `stderr`, plus `death_cause` on a dead replica — with `stdout`/`stderr` the lists of lines. Slicing the outer dict as text raises `TypeError: unhashable type: 'slice'`; iterating a replica value yields its key names, which is the silent failure. Flatten it with a loop over `logs.items()` and each value's `stdout`/`stderr` lists ([troubleshooting.md § Status, logs and service ids](troubleshooting.md#status-logs-and-service-ids)).

### `bioengine apps stop`

```
Usage: bioengine apps stop [OPTIONS] APP_ID
Options: -y/--yes            (skip confirmation)
         --wait/--no-wait    (default: --wait) wait until the worker no longer has the app
         --timeout FLOAT     (default: 180.0) seconds to wait before giving up
```

**Note:** `stop` removes the running deployment; does NOT delete the artifact from storage.

**`--wait` is the default from CLI 0.16.158, and the exit code carries the result.** It settles to
exit `0` with `Application '<id>' stopped.`, or exit **`1`** saying the stop was accepted but not
observed to finish. `--no-wait` returns at once and its exit `0` means nothing. The wait is only
truthful against a worker at 0.16.137 or newer, and it says nothing about when the VRAM comes back.
See [history.md § Cleaning up a test deployment](history.md#cleaning-up-a-test-deployment) for both version
floors and the resource caveat, and [troubleshooting.md](troubleshooting.md) for `Insufficient resources` right after a stop. Its
delete snippet reads `HYPHA_WORKSPACE`: the artifact lives in the worker's workspace, so take that from the worker service id (the part before `/`) instead.

---

## `bioengine cluster` — inspect cluster resources

### `bioengine cluster status`

```
Usage: bioengine cluster status [OPTIONS]

Show GPU and CPU usage across the Ray cluster.

Options:
  --json     Output as JSON
  --worker   Worker service ID (or BIOENGINE_WORKER_SERVICE_ID)
  --token    Auth token
```

```bash
bioengine cluster status
bioengine cluster status --json
```

**JSON output fields:**
```json
{
  "cluster": {"total_cpu": 46, "used_cpu": 8, "total_gpu": 4, "used_gpu": 2},
  "nodes": {
    "<node-id>": {
      "node_ip": "10.42.23.40", "head": false,
      "total_cpu": 10, "used_cpu": 1,
      "total_gpu": 1, "used_gpu": 0.5,
      "total_vram_mb": 16384, "used_vram_mb": 8192,
      "total_gpu_memory": 17179869184, "used_gpu_memory": 964689920,
      "total_memory": 67108864000, "used_memory": 8589934592,
      "total_object_store_memory": 2147483648, "used_object_store_memory": 0,
      "accelerator_type": "A40", "gpu_device_name": "NVIDIA A40-16C",
      "slurm_job_id": null
    }
  }
}
```

**`total_vram_mb` / `used_vram_mb` are an advertised Ray resource, not a GPU-memory reading — and on an external cluster they are normally `0`.** They aggregate a custom Ray resource called `VRAM_MB`, which exists only because a node declared it at `ray start`. BioEngine declares it from exactly two places, both on nodes it starts itself: **a head node it starts** and a **SLURM worker job**. (The head path does not look at the worker's mode, and `--head-num-gpus` is accepted in every mode, so a SLURM-mode head given one GPU advertises it too — not only a single-machine one.)

Both require **Ray's declared GPU count for that node to be 1** (`--head-num-gpus 1`, or a 1-GPU SLURM job) — not that the host has one card; the two differ, and the difference matters below. On a node declaring more than one GPU a node-level total would be a sum Ray could satisfy across devices, letting a replica claim more memory than any one card has. Both also need `nvidia-smi` to answer. **But they differ on which card they believe, and that matters on a host whose cards are not all the same size:**

| where the node comes from | `total_vram_mb` |
|---|---|
| a head BioEngine starts, 1 GPU, every card it asked about the **same size** | that card's real VRAM |
| a head BioEngine starts, 1 GPU, visible cards of **differing sizes** | `0` — it cannot tell which card Ray took, so it advertises nothing |
| SLURM worker job, 1 GPU, `nvidia-smi` present | the **first** card `nvidia-smi` lists — there is no size check |
| multi-GPU head or worker | `0` — deliberately not a sum |
| external cluster (a Ray cluster BioEngine did not start) | `0`, unless whoever starts those nodes declares `VRAM_MB` themselves — on KubeRay that means `rayStartParams`. BioEngine never does. |

The head path asks `nvidia-smi` for the `CUDA_VISIBLE_DEVICES` subset **if that is set**, and otherwise for every card on the host, then gives up when those cards differ in size. So what decides it is the **visible set, not the host**. Measured on a host with 2048, 24576 and 24576 MiB cards: `--num-gpus=1` with `CUDA_VISIBLE_DEVICES` unset advertised **nothing**, while the same worker pinned to one 24576 MiB card advertised **24576** — only the visible set changed. On that same host the SLURM pipeline (`nvidia-smi … | head -n 1`) returns **2048**, the first card listed, which on a node where `nvidia-smi` is not confined to the allocated device need not be the card the job was given.

Measured 2026-11-30 on two production external-cluster workers: every GPU node reported `total_vram_mb: 0` with a real `total_gpu_memory` beside it — 3 x NVIDIA A40-16C at 17179869184 bytes each, and 4 x Tesla T4 at 16106127360 bytes each. The cluster aggregate read `0` as well. (The SLURM row above is read from the source; it has not been measured on a live SLURM job.)

So **`0` here means "no node advertised `VRAM_MB`", not "no GPU memory"**, and a `0` is indistinguishable from an unknown. **Neither `total_gpu_memory` nor `total_gpu` gives you a per-card size, and dividing one by the other does not either.** `total_gpu_memory` is summed over every GPU the Ray dashboard reports for the node — the dashboard enumerates every device NVML can see from that node, without filtering by `CUDA_VISIBLE_DEVICES` — which on a node confined by a cgroup or container is fewer than the host has — while `total_gpu` is Ray's *declared* GPU count, what `--head-num-gpus` passes to Ray as `--num-gpus`. Those are different counts. Worked from the source rather than read off a running worker: on a 3-card host (2048 + 24576 + 24576 MiB) started with `--head-num-gpus 1`, `total_gpu_memory` would be 51200 MiB while `total_gpu` is 1, so the quotient reads 51200 MiB "per card" — about twice the largest card present. Use `total_gpu_memory` only as a node total, read `gpu_device_name` for what the cards actually are, and ask `nvidia-smi` on the node if you need a true per-device size; to ask whether a replica can be *packed by memory*, `total_vram_mb` is the right field, because it is what Ray will actually schedule against.

**Use `gpu_device_name`, not `accelerator_type`, for anything a person reads.** The two fields are not two spellings of the same thing. `accelerator_type` is the *schedulable* label — the exact string `@ray.remote(accelerator_type=...)` matches on — and Ray derives it from the device name with the regex `\w+\s+([A-Z0-9]+)`: it skips the first word and keeps the **leading run of capitals and digits of the second**. So `"NVIDIA A40-16C"` becomes `"A40"`, `"Tesla T4"` becomes `"T4"`, and `"NVIDIA GeForce RTX 3090"` legitimately becomes `"G"` — nothing is wrong. (Measured on Ray 2.55.1, the version the deployed workers run; this derivation has changed between Ray releases, so check it against the Ray your worker actually runs.) `gpu_device_name` carries the full name (`"NVIDIA GeForce RTX 3090"`) and exists for display only. Showing the label instead is the single most common cause of "the GPU type is wrong" reports.

Both fields read `"NA"` on a CPU-only node. `gpu_device_name` is absent or `null` on workers older than **0.16.11**, which is when it was added — so if it is missing on a GPU node, check `bioengine_version` before looking for a bug. `total_gpu_memory` and `used_gpu_memory` are bytes, or the string `"NA"` when the Ray dashboard cannot be reached. `slurm_job_id` is `null` outside SLURM mode.

Beware that a vGPU slice reports its *host card* as the label: a 16 GB A40 slice reads `accelerator_type: "A40"` with `gpu_device_name: "NVIDIA A40-16C"`, so quoting the label alone tells a user they have a 48 GB card they do not get. `total_gpu_memory` is the number to trust for capacity.

---

## Environment variables

| Variable | Description |
|---|---|
| `BIOENGINE_WORKER_SERVICE_ID` | Worker service ID (required for `apps` and `cluster` commands) |
| `HYPHA_TOKEN` or `BIOENGINE_TOKEN` | Auth token |
| `BIOENGINE_SERVER_URL` | Hypha server URL (default: `https://hypha.aicell.io`) |
| `BIOENGINE_CLI_TRACEBACK` | Set to `1` to keep the full remote traceback on errors. By default the CLI prints only the exception a remote failure ended on, because a server-side traceback arrives doubled and buries the actionable line |

---

## Secret environment variables

Prefix env var names with `_` to mark as secret (hidden from status output; the underscore is stripped inside the deployment):

```bash
bioengine apps deploy ./my-app/ --env _API_KEY=secret
# Inside deployment: os.environ["API_KEY"]
```

---

## File encoding

- Text files (`.py`, `.yaml`, `.md`): uploaded as UTF-8 text
- Binary files: uploaded as base64
- `__pycache__` directories are excluded automatically

---

## `bioengine worker` — run the worker container

A convenience wrapper that launches the published worker image for you, so you do not have to hand-write a `docker run` with the right mounts, GPU flags and shm size. It is a thin shim: **everything after `--` is forwarded verbatim** to `python -m bioengine.worker` inside the container, so every worker option in the next section is available without this command knowing about it.

```bash
bioengine worker start -- --mode single-machine --head-num-cpus 4
bioengine worker start -d --no-gpus -- --mode single-machine --head-num-cpus 4
bioengine worker start --dry-run -- --mode single-machine --head-num-cpus 4   # print the command, secrets masked
bioengine worker start -- --help                            # the worker process's own flags
```

> **The `--` is load-bearing.** Without it, `--mode` is parsed as an option of `bioengine worker start`, which does not have one.

### `bioengine worker start`

| Option | Default | Description |
|---|---|---|
| `--runtime [auto\|docker\|podman\|apptainer\|singularity\|native]` | `auto` | `auto` picks the first of docker, podman, apptainer, singularity on PATH. `native` runs the worker in this environment instead of a container (requires the `worker` extra). |
| `--image IMAGE` | `ghcr.io/aicell-lab/bioengine-worker:<installed bioengine version>` | Worker image. The default tracks the *installed* `bioengine` version, so a stale CLI silently launches a stale worker. |
| `--workspace-dir DIRECTORY` | `~/.bioengine` | Host directory mounted as the worker workspace. |
| `--name TEXT` | `bioengine-worker` | Container name — this is the handle `bioengine worker stop` and `logs` use. Override it if a worker is already running on this host that you must not disturb. |
| `--shm-size TEXT` | `8g` | Shared memory size. |
| `--memory LIMIT` | `auto` | Container memory limit, passed to the runtime as `--memory`. `auto` is 90% of this host's total memory; give a size (e.g. `32g`) to set it yourself, or `none` for no limit. It matters because Ray sizes its own memory monitor from the cgroup limit when there is one and from the host's total when there is not — so an uncapped worker only starts shedding its own tasks once the whole machine is nearly gone, by which point the kernel's OOM killer has usually already acted. **docker/podman only**: with `apptainer`, `singularity` or `native` an *explicit* limit is refused rather than silently dropped, while the `auto` default stays silent so those runtimes still start. |
| `--census / --no-census` | `--census` | Join the host resource census: every worker on the host advertises what it was *promised* into a shared directory, so each can warn you at startup when this host has been handed out more memory than it has, or the same GPU twice. Advisory only — it adds startup warnings and a worker-status field and changes nothing about scheduling. It exists because a worker cannot read a sibling's cgroup or argv from inside its own container, so there is no other way for co-tenants to compare notes. Ignored for `--runtime native`, which reads the host directly and has nothing to bind. |
| `--census-dir DIRECTORY` | `~/.bioengine-hosts` | Where that census is kept on the host. Shared by every worker on the machine, so workers only see each other if they agree on this path — the default is a sibling of `--workspace-dir`'s default precisely so that two workers with different workspaces still land in the same census. Mounted into the container at `/.bioengine-hosts`, and the container name reaches the worker alongside it so a co-tenancy warning names something you recognise instead of a container id. Created if absent. |
| `--gpus / --no-gpus` | on when `nvidia-smi` is present | Request GPUs. |
| `-d, --detach` |  | Run the container in the background. |
| `--token TOKEN` | `$HYPHA_TOKEN` / `$BIOENGINE_TOKEN` | Hypha auth token. **Passed via the environment, not the command line**, so it does not land in the container's `/proc/<pid>/cmdline`. |
| `--dry-run` |  | Print the command instead of running it. Credential values are masked. |

### `bioengine worker stop` / `bioengine worker logs`

| Option | Default | Description |
|---|---|---|
| `--runtime [auto\|docker\|podman]` | `auto` | Only docker and podman have named containers; apptainer/singularity/native have none, and both commands refuse with an explanation rather than guessing. |
| `--name TEXT` | `bioengine-worker` | Container name. |
| `-f, --follow` |  | `logs` only — follow log output. |
| `--tail N` |  | `logs` only — show only the last N lines. |

For `apptainer`, `singularity` or `native` runs there is no container to address: stop the worker process directly, and read its log file under the workspace directory instead.

---

## `python -m bioengine.worker` — worker process

The worker is launched as a Python module inside the published worker image (`ghcr.io/aicell-lab/bioengine-worker:<version>`). For SLURM, the launcher script `scripts/start_hpc_worker.sh` wraps this same invocation (see [worker_onboarding.md § 3b](worker_onboarding.md#3b-slurm)). Nearly every flag below is forwarded straight through, with two kinds of exception:

- the **launcher-only** flags, which the launcher consumes and strips so the worker never sees them (`--sandbox`, `--apptainer-cachedir` / `--singularity-cachedir` — see [Launcher-only flags](#launcher-only-flags-slurm-start_hpc_workersh));
- **`--debug`**, which the launcher *reads and rewrites* rather than passing along as typed, because it also decides whether the current checkout is bound over the image. Whatever spelling you use is stripped, and a bare `--debug` is forwarded **only when the result is on** — so `--debug false` forwards nothing at all. It accepts spellings the worker's own parser does not, and refuses spellings the worker's parser would have accepted. See the `--debug` row below.

```
Usage: python -m bioengine.worker --mode {single-machine,slurm,external-cluster} [OPTIONS]
```

Live `--help` (mirrors this section but stays in sync with the image):

```bash
docker run --rm ghcr.io/aicell-lab/bioengine-worker:<version> python -m bioengine.worker --help
```

### Core options

| Flag | Required | Description |
|---|:--:|---|
| `--mode {single-machine,slurm,external-cluster}` | ✓ | Deployment mode. |
| `--admin-users EMAIL [EMAIL …]` |  | Users with admin access to the worker. Defaults to the authenticated JWT user's **email address** — so an account that has no email contributes nothing, and this flag is then the only source of admins. Since 0.16.151 such a worker starts normally and logs a warning naming the account; before that it refused with *"Invalid admin_users list provided"*, which blamed this flag when the flag was valid. If skipping the email would leave no admins at all, the worker refuses to start and says so. **`*` is no longer honoured** — it is dropped with a warning at startup. It used to make every caller that can reach the Hypha server a full admin, anonymous ones included, because the worker service is public. Users named here can never *lose* admin rights on a running worker, and demoting one takes **two steps**: drop the email from this flag and restart, *then* call `remove_admin_user`. The restart alone does not revoke it — the persisted admin list overrides this flag and still carries it. |
| `--service-visibility public\|protected` | `public` | Hypha visibility of the worker service (since 0.16.176). `public` lists the worker to every client of the Hypha server, anonymous ones included, and lets anyone call its read-only methods such as `get_status` and `get_app_status`. `protected` makes the worker visible and callable **only by members of its own workspace**, for an internal worker. That limit applies to every method: an `--admin-users` entry who is not a workspace member cannot control the worker, and `--enable-access-requests` only reaches members. A tokenless `get_status` is refused too, so a health or startup probe that curls it without a token fails under `protected`; point it at the heartbeat file or give it a token first. Apps register their own services, which stay public and are gated by their `authorized_users`. |
| `--enable-access-requests` |  | Let non-admins ask to become an admin of this worker. Adds `request_admin_access` and `get_admin_access_request` to the worker's public Hypha service, plus `list_access_requests` and `resolve_access_request` for admins. One request per account, keyed on email; a denial stands until an admin clears it. **Off by default** — turning it on puts a method on a public service that any logged-in caller on the Hypha server can invoke. With the flag off, none of the four methods is registered, so a client must treat their absence as normal. |
| `--workspace-dir PATH` |  | Worker workspace (Ray data, logs, app workdir, auto-detected dataset-server socket). Mounted into the container at `/.bioengine` in single-machine mode; bound to `${HOME}/.bioengine` in SLURM mode. |
| `--ray-workspace-dir PATH` |  | External-cluster only — workspace path on the remote Ray cluster (when it differs from the local one). |
| `--startup-applications JSON [JSON …]` |  | Apps to auto-deploy at startup. Each value is a single JSON object string, e.g. `'{"artifact_id": "bioimage-io/model-runner", "application_id": "model-runner"}'`. Repeat the flag for multiple apps. Re-applied on every worker restart, so it is the production way to make Ray Serve deployments survive restarts. |
| `--monitoring-interval-seconds N` |  | Health-check cadence. |
| `--dashboard-url URL` |  | Base URL of the BioEngine dashboard registered with Hypha (shown in the worker's service metadata). |
| `--worker-name NAME` |  | Display name for the Hypha service. Default `BioEngine Worker`. |
| `--log-file PATH` |  | Log file path. `off` → console only. Default: `<workspace_dir>/logs/<timestamp>.log`. |
| `--heartbeat-file PATH` |  | Liveness heartbeat file, rewritten after every completed monitoring pass. Check it with `python -m bioengine.heartbeat PATH`, which exits non-zero once the loop has stopped completing passes and needs no network access — that is what makes it usable as a Kubernetes `livenessProbe`. Default: `bioengine_worker_heartbeat.json` in the system temp dir. **Keep it off any network filesystem, including the workspace directory** — otherwise both the write and the probe's read become hostage to that filesystem. Note the deadline is derived, not constant: `backoff_max_seconds + 6 × monitoring_interval`, so `--monitoring-interval-seconds` moves it. |
| `--debug` | off | Enable DEBUG-level logging. **Under the SLURM launcher this flag is special** — it is the one worker flag the launcher reads rather than only forwarding, because it also binds the current checkout over the image. There it takes an optional boolean value in either separator form, `--debug VALUE` or `--debug=VALUE`, from one case-insensitive list: `true`/`1`/`yes`/`y`/`on` and `false`/`0`/`no`/`n`/`off`. A bare `--debug` means on wherever it sits, including as the last argument. An explicit off value turns it **off**. Repeats are last-wins, so `--debug --debug false` is off. Anything else is refused and the launcher exits non-zero rather than starting: a non-boolean value (`--debug maybe`), an empty value (`--debug ''` or `--debug=`), and an abbreviation (`--deb`) — the last because the worker's own parser *would* accept the abbreviation, which would turn debug logging on while silently skipping the bind, leaving the run measuring the published image. Whatever you typed is then stripped, and a bare `--debug` is forwarded to the worker **only when the result is on**; when it is off, nothing is forwarded. Running the worker module directly, without the launcher, `--debug` is a plain on/off flag that takes no value. |
| `--graceful-shutdown-timeout SECONDS` |  | Timeout for graceful shutdown. |

### Hypha options

| Flag | Description |
|---|---|
| `--server-url URL` | Hypha server. Default `https://hypha.aicell.io`. |
| `--workspace NAME` | Workspace to register in. Default: workspace encoded in the JWT (auto-detected). |
| `--token-file PATH` | Path to a file holding the Hypha token. In `single-machine` and `slurm` mode use the `HYPHA_TOKEN` env var instead: from 0.16.204 the worker warns about this option there. In `external-cluster` mode it is **preferred over `--token`**: the value never reaches the process table, and it pairs directly with a mounted Kubernetes Secret. Caveat for K8s — a secret file is root-owned mode 0400, so a pod running `runAsNonRoot` with no `fsGroup` cannot read it, and an unreadable `--token-file` is a hard startup error rather than a fall-through. |
| `--token TOKEN` | Hypha token. Must be an **admin** token (the worker makes a token for each startup application that has none). **SECURITY: the value is world-readable in `/proc/<pid>/cmdline` for the lifetime of the process** — prefer the `HYPHA_TOKEN` env var, or `--token-file` in `external-cluster` mode. On Kubernetes this is worse than it looks: `$(VAR)` is expanded at render time, so the Deployment spec still shows the placeholder while the live process carries the secret. Token sources in precedence order: `--token-file`, `--token`, `HYPHA_TOKEN`, interactive login. An **empty** value is not "unset" — on the `bioengine` CLI an empty `--hypha-token` *clears* a stored token rather than reusing it. |
| `--client-id ID` | Stable Hypha client_id. **Strongly recommended for any persistent deployment** — without it, the service ID changes every restart and dashboards / saved URLs break. |

### Ray Cluster options

| Flag | Default | Description |
|---|---|---|
| `--head-node-address ADDRESS` | first system IP | Head-node IP. In `external-cluster` mode this is the cluster head's address. |
| `--head-node-port PORT` | Ray default | Ray head + GCS port. |
| `--node-manager-port PORT` | Ray default | Ray node-manager port. |
| `--object-manager-port PORT` | Ray default | Ray object-manager port. |
| `--redis-shard-port PORT` | Ray default | Ray internal Redis port. |
| `--serve-port PORT` | Ray default | Ray Serve HTTP port. |
| `--dashboard-port PORT` | Ray default | Ray dashboard port. |
| `--client-server-port PORT` | Ray default | Ray Client server port (used by `external-cluster`). |
| `--head-num-cpus N` | `0` | CPUs the head reports. `0` is coordination-only (right on a SLURM login node). ⚠ **Required above 0 in `--mode single-machine`** — see below. |
| `--head-num-gpus N` | `0` | GPUs the head reports. Single-machine: set to your GPU count. SLURM: keep `0`. |
| `--head-memory-in-gb GB` | autodetect | Head memory advertised to Ray. |
| `--head-object-store-memory-in-gb GB` | Ray decides by the memory of the whole machine; SLURM: 10 % of the memory the head's job may use | Shared memory for the objects that Ray passes between processes on the head node. Objects beyond it are written to disk. |
| `--head-memory-budget-fraction FRACTION` | `0.9` | Fraction of the host's total memory that `--head-memory-in-gb` plus the memory already held by **other tenants of the same host** may occupy before a warning is logged at startup. `0` disables the check. Warns only — it never prevents the worker from starting. |
| `--runtime-env-pip-cache-size-gb GB` | `30` | Cap on Ray's runtime_env pip cache. Bigger cache = faster re-deploys. The worker applies it by exporting `RAY_RUNTIME_ENV_PIP_CACHE_SIZE_GB` for the Ray processes it starts itself, and Ray reads that cap **per node**, so which nodes it reaches depends on the mode. `single-machine`: the whole cluster. `slurm`: **the head node only** — the compute-node raylets start under `apptainer exec --cleanenv`, which is not given this variable, so they keep Ray's own default of 10 GB, and 10 is the figure to size compute-node scratch from. `external-cluster`: **inert**, because the Ray pods are created by the cluster operator; set the cap on the pod spec instead. Where it applies, a value of `0` or less is refused at startup. |
| `--no-ray-cleanup` |  | Skip clean-up of previous Ray cluster processes/data. Use with caution. |
| `--enable-container-runtime` |  | Opt-in: allow apps declared with `@bioengine.app(container_image=…)` to run inside a prebuilt container image as their Ray Serve runtime. **`single-machine` mode only.** Requires a rootful worker with podman + nvidia-container-toolkit; the worker generates a podman-compatible CDI spec at startup for GPU passthrough. Pip remains the default runtime. |

⚠ **`--mode single-machine` refuses its own default for `--head-num-cpus`, so
you must pass the flag.** In that mode the head node is the only node there is,
so 0 CPUs means nothing can run. From **0.16.171** the worker says which flag to
pass; before that it refused with `When running on a single machine,
'head_num_cpus' must be greater than 0`, which names an attribute rather than a
flag. `--head-num-cpus 2` is enough to start. The other two modes get their
workers elsewhere and are unaffected.

The default really is `0`, not autodetect, and the chain is worth knowing if you
construct the worker in Python: the argument parser yields `None` when the flag
is omitted, that `None` is dropped rather than forwarded, and `RayCluster`'s own
`head_num_cpus: int = 0` applies. Measured at the head of the change that
added the refusal, which released as 0.16.171. Constructing
`RayCluster` directly hits the same refusal, which is why its message names
`head_num_cpus=` as well as the flag.

### SLURM Job options (mode = `slurm`)

| Flag | Default | Description |
|---|---|---|
| `--image IMAGE` | image baked into the launcher | Container image used for Ray-worker `sbatch` jobs. Accepts `docker://...`, a local `.sif`, or an apptainer sandbox dir. |
| `--worker-workspace-dir PATH` | `--workspace-dir` | Workspace path bound inside each worker job's container. Required when the launch-side `--workspace-dir` is a local realpath that differs from the compute-node mount point. |
| `--default-num-gpus N` |  | GPUs per Ray-worker sbatch job. This one is still a **device count** — it sizes the SLURM allocation, not a deployment. What each app then claims out of that allocation is set per-deployment with `@bioengine.app(gpu_memory_mb=...)`. |
| `--default-num-cpus N` |  | CPUs per Ray-worker sbatch job. |
| `--default-mem-in-gb-per-cpu GB` |  | Memory per CPU. Total job memory = `num_cpus × mem_per_cpu`. |
| `--default-time-limit HH:MM:SS` |  | Wall time per sbatch job. |
| `--further-slurm-args=STR` |  | One string of extra sbatch directives, re-tokenised with `shlex.split` and emitted as one `#SBATCH` line each. Use for account, partition, qos, constraints, and reservations. **Join it with `=`**: `--further-slurm-args="-A <project> -C thin"` or `--further-slurm-args=--reservation=<name>`. Space-separated works only when the value contains a space, so a lone `--reservation=<name>` after a space exits 2 with `expected one argument` even when quoted — the shell removes the quotes and argparse sees a flag. |
| `--gpu-slurm-flag '--gres=gpu:{n}'` | `--gpus={n}` | Template for the GPU sbatch directive (`{n}` is replaced with the GPU count). Default works on Berzelius and generic clusters; switch to `--gres=gpu:{n}` for clusters that require gres. Empty string omits the directive (use when GPUs are requested via `--further-slurm-args`). |
| `--further-apptainer-args=STR` |  | Extra `apptainer exec` flags inside the worker job, e.g. `--further-apptainer-args="--bind /proj/<lab>:/proj/<lab>"`. Re-tokenised with `shlex.split`. Join with `=` for the same reason as `--further-slurm-args`. |

### Ray Autoscaler options

| Flag | Description |
|---|---|
| `--min-workers N` | Floor on Ray-worker nodes. `0` keeps the cluster idle until a deploy_app request comes in. While the worker has this many nodes or fewer it releases none, not even one that the site is about to cancel for low power. |
| `--max-workers N` | Ceiling on Ray-worker nodes. Prevents runaway scaling. |
| `--scale-up-cooldown-seconds SECONDS` | Cooldown between scale-up actions. |
| `--scale-down-check-interval-seconds SECONDS` | Interval between scale-down checks. |
| `--scale-down-threshold-seconds SECONDS` | Idle time before a worker node is scaled down. In `--mode slurm` a node whose GPU does nothing counts as idle even with a replica on it, see [hpc_apps.md § 3](hpc_apps.md). |
| `--enable-gpu-churn-brake` | Opt-in, `--mode slurm` only, **off by default and expected to stay off**. Stops re-provisioning a GPU worker for a replica that was given a GPU and never used it. The evidence that a GPU went unused is a single instantaneous power sample per monitoring turn, so a call that starts and finishes between two samples is never seen — for an interactive app that is the normal case, and with this on such an app waits at least twice `--scale-down-threshold-seconds` for its next GPU instead of about one turn. Turn it on only where every deployment is long-running. |
| `--max-pending-workers N` | `--mode slurm` only, from 0.16.185. Default `4`. How many worker jobs may wait in the queue at once. The worker submits one job per GPU request that no node can take, so several GPUs are queued for at the same time instead of one after another. With several `--slurm-accounts` this is the limit **for each account**. Keep it within what each account may have pending. `1` gives the behaviour before 0.16.185: one job at a time. |
| `--slurm-accounts ACCOUNT[,ACCOUNT...]` | `--mode slurm` only, from 0.16.185. Unset by default. Accounts for worker jobs, in order of preference. A job goes to the first one, unless one of this worker's own jobs has waited there longer than `--account-overflow-after-seconds`; then it goes to the next. Do not also set `--account` or `-A` in `--further-slurm-args`: the worker refuses the combination. |
| `--account-overflow-after-seconds SECONDS` | Only with `--slurm-accounts`, from 0.16.185. Default `1800`. A job that has waited this long stays queued, and its request is also submitted under the next account. |
| `--gpu-min-power-watts WATTS` | `--mode slurm` only, from 0.16.183. Off by default. For sites that cancel GPU jobs drawing little power (NSC Berzelius documents 100 W, averaged, after the first hour). Set it to the site's floor and the worker releases such a job before the site cancels it, as long as it has more nodes than `--min-workers`. It changes when a replica loses its GPU, see [hpc_apps.md § 3](hpc_apps.md): one that draws little power keeps it until shortly before the site's limit, however busy it looks, because the site counts power and nothing else. A GPU that reports no power, such as a MIG instance, is never released for being idle. |
| `--gpu-power-ema-seconds SECONDS` | Only with `--gpu-min-power-watts`, from 0.16.183. Default `300`. Time constant of the power average. If the site does not publish its own, a shorter value releases earlier, which is the safe direction. |
| `--gpu-power-grace-seconds SECONDS` | Only with `--gpu-min-power-watts`, from 0.16.183. Default `3600`. How long after its start the site leaves a job alone. |

### Launcher-only flags (SLURM `start_hpc_worker.sh`)

These are **not** worker-process flags — they are consumed by the bash launcher and stripped before the args are forwarded to `python -m bioengine.worker`:

| Flag | Purpose |
|---|---|
| `--sandbox` | Build (or reuse) an apptainer sandbox dir from the docker reference and use it as the image. Required on most RHEL-8 / Rocky-8 HPC systems where `yama.ptrace_scope=2` breaks the default `apptainer build` SIF path. First build is ~10 min and ~10 GB; cached under `<workspace-dir>/images/`. |
| `--apptainer-cachedir PATH` / `--singularity-cachedir PATH` | Override the apptainer/singularity cache location (default `<workspace-dir>/images/`). Useful when scratch is faster than the workspace dir. Both flags are stripped from the args forwarded to the Python worker. |

These two are the only flags the launcher *unconditionally* strips. They are not the only flags it *reads*: `--debug` is read by the launcher — it decides the bind of the current checkout — and whatever spelling you typed is then stripped too. A bare `--debug` is re-added **only when the result is on**; when it is off, nothing about `--debug` reaches the worker. So the forwarded form never depends on how you typed it. Its accepted and refused spellings are in the [`--debug` row](#python--m-bioengineworker--worker-process) above.

### Examples

```bash
# Single-machine, 1 GPU (Docker)
python -m bioengine.worker \
    --mode single-machine \
    --head-num-cpus 4 \
    --head-num-gpus 1 \
    --client-id bioengine-worker-lab

# SLURM head (typically wrapped by start_hpc_worker.sh + sbatch)
python -m bioengine.worker \
    --mode slurm \
    --workspace-dir /home/me/.bioengine \
    --client-id bioengine-worker-berzelius \
    --head-num-cpus 4 --head-num-gpus 0 --head-memory-in-gb 16 \
    --default-num-gpus 1 --default-num-cpus 8 --default-mem-in-gb-per-cpu 8 \
    --default-time-limit 04:00:00 \
    --min-workers 0 --max-workers 4 --scale-down-threshold-seconds 300 \
    --further-slurm-args="-A naiss-2024-99-999 -C thin"

# External Ray cluster (KubeRay)
python -m bioengine.worker \
    --mode external-cluster \
    --head-node-address 10.0.0.100 \
    --client-server-port 10001 \
    --client-id bioengine-worker-k8s
```
