# Service IDs: how to discover them (read carefully)

BioEngine service IDs follow `<workspace>/<client_id>:<service_name>`. There are two layers, and **they look superficially similar but resolve to different things**. `<workspace>/<app-id>` alone also reaches the app's methods, as long as exactly one instance of the app is registered in the workspace. It works for the public apps (`bioimage-io/model-runner`, `bioimage-io/model-finetune`, `bioimage-io/cell-tracker`). Read on when it fails, or when you need the worker.

- **Worker service** — addresses the worker's admin API (`get_status`, `deploy_app`, etc.). One per worker:
  ```
  <workspace>/<worker_client_id>:bioengine-worker
  ```
  Concrete examples in the `bioimage-io` workspace today: `bioimage-io/bioengine-worker-kth-<hash>:bioengine-worker`, `bioimage-io/bioengine-worker-denbi-<hash>:bioengine-worker`. The `<hash>` part changes when the worker is replaced, so put a star there: `await s.get_service("bioimage-io/bioengine-worker-kth-*:bioengine-worker")`. For the public workers this needs no token (a worker in a private workspace does), and it works in the CLI too (in quotes, or as `BIOENGINE_WORKER_SERVICE_ID`). It must match exactly one worker: `Multiple services found` means two match (possible for a moment while a worker is being replaced: try again), `Service not found` means none. A worker started with a fixed `--client-id` has no `<hash>`: use its exact id.

- **App service** — addresses a specific running app on a specific worker. One per (worker, app):
  ```
  <workspace>/<client id of a worker>-<replica_id>:<application_id>
  ```
  e.g. `bioimage-io/bioengine-worker-kth-<hash>-<replica>:model-runner`, and it is the KTH worker in that example because that is the one running model-runner (as of 2026-11-30 the deNBI worker reported 16 applications, none of them model-runner).

  ⚠ **Never build one id from the other.** The front part is the name the worker had when the app's proxy started. From worker 0.16.201 apps can keep running while their worker is replaced, and then they keep the old name. Seen on 2026-12-27: the KTH worker was `…-kth-6f59d68bc4-fqnst` while its model-runner was still `…-kth-b55979546-q44xs-4dcbe5dc`. A worker id cut out of that app id answers `Service not found`, and so does an app id put together from the worker's id. Take the worker from the star form above and the app from its short id or `get_app_status`.

  ⚠ **A per-replica id does not give you one compute replica.** Measured on model-runner 2.11.25, an app running 3 Ray Serve runtime replicas had exactly **one** such registration — the app's proxy — and requests through it are load-balanced across all three. Read this id as "this worker's registration of this app", not as a handle on a particular replica.

> **Check a short id with `bioengine call <short-id> --list-methods`.** Resolve the per-worker per-replica form above to name **one worker's registration** of the app, or when the methods are not listed.
>
> ⚠ **A short form resolves only while exactly ONE instance of that app is registered.** It asks for `<workspace>/*:<app-id>` (see [§ `Multiple services found`](#multiple-services-found-what-the-short-form-actually-asks-for) below), so a second registration turns it into an `AssertionError`. **Scaling does not create one:** measured on model-runner 2.11.25, **3 Ray Serve replicas were serving behind exactly 1 Hypha registration**, because the app registers once and Ray load-balances behind it. A second *worker* running the app, or a second deployment under another `application_id`, is what adds a registration. So treat a working short form as convenient, not guaranteed, and fall back to the recipe below.

**Service types.** These are the `type` values Hypha registers. `list_services({"type": ...})` is
fine for *interactive* exploration, where a hang costs you a Ctrl-C — **never in a script**, where it
hangs with no upper bound. Scripts resolve over HTTP (see below):

| Type | Registered by | Selects |
|---|---|---|
| `bioengine-worker` | the worker itself | one entry per worker |
| `bioengine-app` | the proxy deployment of each running app | one entry per running app (singular — `bioengine-apps` returns 0 results) |

> **Who needs discovery, and who doesn't.** Everything below is for **external callers** — the CLI, a Python client, another service. An app's own frontend page (`frontend_entry`, served from the artifact's `static_site_url`) does **not** discover anything: BioEngine injects the fully-resolved `ws_service_id` and `webrtc_service_id` into the page URL as query params, so the frontend reads them off `window.location.search` and connects. See [frontend.md § 1. How the page is served](frontend.md#1-how-the-page-is-served).

> **Do not pass `workspace` unless your token was minted for that workspace.** A token from
> `/#/bioengine/token` with no `&workspace=` is bound to your OWN workspace, and asking to connect
> as `bioimage-io` is refused outright, before anything else runs:
>
> ```
> ConnectionAbortedError: Failed to establish connection: Failed to authenticate user:
> Current workspace encoded in the token (ws-user-github|…) does not match the
> specified workspace (bioimage-io)
> ```
>
> Connect in your own workspace and address every `bioimage-io` service by its id, which works
> across workspaces.

**Discovery recipe** (one ready-to-paste block):
```python
from hypha_rpc import connect_to_server
# No "workspace" key: connect in YOUR workspace, then reach bioimage-io services by exact id.
s = await connect_to_server({"server_url": "https://hypha.aicell.io"})  # no token needed

# 1. Resolve a worker. Use the HTTP helper `worker_service_id()` defined in the next
#    section of this file -- NOT `list_services`, which hangs against a busy workspace
#    with no upper bound and makes a healthy worker look dead.
worker_sid = worker_service_id("bioimage-io", "bioengine-worker-kth")
#   → "bioimage-io/bioengine-worker-kth-<hash>:bioengine-worker"
#   Workers do not all run the same apps: step 2 tells you which app runs where.

# 2. For a chosen worker, ask which apps it has running AND get their concrete service IDs:
worker = await s.get_service(worker_sid)
status = await worker.get_app_status(None)            # None / no args = all running apps
#   Always a dict keyed by app id, even when one app is queried.
for app_id, info in status.items():                   # print what is running
    if info.get("status") == "RUNNING":
        print(app_id, "→", info["service_ids"]["websocket_service_id"])
    elif info.get("status") == "STATUS_UNAVAILABLE":   # worker 0.16.167+
        # The worker could not READ this one. Say so rather than omitting it:
        # filtering on == "RUNNING" alone would drop it silently, and a reader
        # would conclude the app is not running when nothing is known about it.
        print(app_id, "→ status unreadable:", info["message"])

# Pick the app you want BY NAME. Do not reuse the loop variable: it holds
# whichever RUNNING app came last, so `infer` below would go to that one —
# omezarr-view, say — purely because of dict order.
WANT = "model-runner"
info    = status[WANT]                                # KeyError if the worker is not tracking it
# Worker 0.16.167+: an entry the worker could not READ has no service_ids, so the
# two lines below raise KeyError without this guard. That KeyError does NOT mean the
# app is stopped — nothing about the app has been established, and it may be healthy.
if info["status"] == "STATUS_UNAVAILABLE":
    raise RuntimeError(f"the worker could not read {WANT}: {info['message']}")
ws_sid  = info["service_ids"]["websocket_service_id"]  # concrete; this is what you call
rtc_sid = info["service_ids"]["webrtc_service_id"]
if not ws_sid:                                         # RUNNING, but Hypha has lost its registration
    raise RuntimeError(f"{WANT} is not registered with Hypha right now: ask again in a minute")

# 3. Call the app:
app = await s.get_service(ws_sid)                     # e.g. "...-kth-<hash>-<replica>:model-runner"
# model-runner's infer() is async: returns a request_id, then poll get_infer_status
# (see apps/model-runner/model-runner.md § Async job API).
request_id = await app.infer(model_id="affable-shark", inputs="<url-or-tensor>")
```

## `Multiple services found`: what the short form actually asks for

Hypha expands `<workspace>/X` into `<workspace>/*:X`: a service called `X` on **any** client in the workspace. With two matches it answers `AssertionError: Multiple services found for <workspace>/*:X`; with none, `KeyError: Service not found`. So `<workspace>/bioengine-worker` fails in every workspace with more than one worker, `bioimage-io` included.

**Model Runner can run at two sites for a while.** Ask for it with `get_service("bioimage-io/model-runner", {"mode": "random"})`, which takes one of them, and use that one object for submitting and polling. Over HTTP and in the CLI every call looks the id up again, so while two run, take one full id for all calls of a job. Do not use the mode for Model Fine-tune, whose runs exist only at the site that trained them, nor for workers.

For these, name the client instead of picking the first match. (Only among the replicas of ONE app does it not matter which one answers.) Two workers are different machines with different GPUs and different apps, and a short form that resolves today stops working when somebody registers a second instance. Resolve the worker with the star form above or with `worker_service_id()` below, which both refuse an ambiguous match, and then ask that worker for the app's `websocket_service_id`.

## Step 1's helper: resolve the worker over HTTP, never by RPC listing

In a script, do not call `list_services`: against a busy workspace it can hang with no upper bound, and a healthy worker then looks dead. The HTTP listing can be slower, but it returns.

```python
import json, os, urllib.request

def worker_service_id(workspace: str, match: str, server: str = "https://hypha.aicell.io") -> str:
    """Resolve a worker's fully-qualified service id without enumerating by RPC."""
    # TRAP 4 — send the header only if you actually have a token. A public workspace's
    # listing answers 200 with no header at all, and an invalid token answers 401,
    # so an absent token works where a bogus one does not.
    # os.environ['HYPHA_TOKEN'] would raise KeyError, and f"Bearer {None}" gets a 401.
    headers = {}
    token = os.environ.get("HYPHA_TOKEN") or os.environ.get("BIOIMAGE_IO_TOKEN")
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(f"{server}/{workspace}/services", headers=headers)
    with urllib.request.urlopen(req, timeout=30) as resp:
        raw = resp.read()
    if not raw:                        # TRAP 1 — see below
        raise RuntimeError("empty body: follow redirects. This is NOT 'no services'.")
    ids = [s["id"] for s in json.loads(raw)]
    hits = [i for i in ids if i.endswith(":bioengine-worker") and match in i]
    if len(hits) != 1:                 # never pick one silently
        raise RuntimeError(f"{len(hits)} workers match {match!r}: {hits}")
    return f"{workspace}/{hits[0]}"    # TRAP 2 — see below
```

That block is **synchronous and self-contained** — no `await`, no open Hypha client — so it imports
and runs on its own. Then use it as step 1 and carry on with an exact-id lookup, which answers while
the listing does not:

```python
worker = await s.get_service(worker_service_id("bioimage-io", "bioengine-worker-kth"))
status = await worker.get_app_status(None)
```

The four traps:

1. The URL answers `307` with an empty body. `urllib` and `requests` follow it; `curl` needs `-L`. An empty body is not an empty listing.
2. The listing returns `<client_id>:<service_name>`; `get_service` needs `<workspace>/` in front.
3. A worker's `client_id` contains its pod name, so never hard-code it. Match on the stable part, and refuse when more than one matches.
4. The token is optional. A public workspace answers without one, and an invalid token gets a `401`, so send the header only when a token is set.

**A listing cannot prove that a service is absent.** Two listings can disagree for a while. Only `get_service` with the exact id settles it.

**`get_app_status(application_ids=[...])`** takes a list, not a string. `None` returns every app.

**Resolve again after every deploy; do not store the full id.** The replica suffix can change when a replica is replaced, a worker restarts, or another worker serves the app. The symptom is `Target peer ... is not connected` on a handle that worked before: resolve through `get_app_status`, take a new handle, and retry a few times with a deadline. It is not an expired token and not your network. The id may come back the same and start to work again.

**Neither the id nor `running_version` proves that a redeploy took effect.** The suffix can stay the same across redeploys, and `running_version` can be early or late. Call a method and look for the thing you changed; a method that returns the app's version is a cheap probe.

In a user's own workspace the pattern is the same.
