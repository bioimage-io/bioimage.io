# A web page for a BioEngine app

What this covers: serving one `index.html` next to an app, signing the user in, calling the app from the page, and showing progress, results and errors.
Read this when: the app needs a page users open in a browser. Build the app itself first: [build-app.md](build-app.md).

## 1. How the page is served

Put the page in the app folder as `frontend/index.html` and name it in `manifest.yaml`:

```yaml
frontend_entry: "frontend/index.html"
```

The page is one self-contained file with no build step and no framework, and one CDN import for `hypha-rpc`. Sibling files and subfolders under `frontend/` are served too, at paths relative to the page (`<link rel="stylesheet" href="styles.css">`, `fetch("assets/data.json")`).

`bioengine apps status <app-id>` never prints the page's URL. It is only in the JSON:

```bash
bioengine apps status my-app --json     # → result["my-app"]["static_site_url"]
```

The URL carries the query parameters the page reads:

```
https://hypha.aicell.io/<workspace>/view/my-app/?server=https://hypha.aicell.io&ws_service_id=<workspace>/bioengine-worker-<site>-<hash>:my-app&webrtc_service_id=<...>:my-app-rtc
```

The page does not resolve service ids itself and has no CORS to handle: it reads the already-resolved `ws_service_id` from the query string and connects to the same origin.

## 2. Connecting from the page

- Import `login` and `connectToServer` from the CDN module. No npm.
- `server` and `ws_service_id` come from the URL. `SERVER_URL` defaults to the page's own origin.
- `login()` opens the Hypha sign-in in a new window. Call it from a click handler, so `window.open` runs inside the user gesture.
- Cache the token in `localStorage` under keys that are **unique per app** (`TOKEN_KEY`, `TOKEN_EXPIRY`), so apps on the same Hypha origin do not share storage.
- **Pass `{ _rkwargs: true }` on every `getService(...)` and every RPC call in JavaScript.** It tells the codec to unpack the trailing object as keyword arguments. Python does not accept it: there, `_rkwargs` raises `TypeError: got an unexpected keyword argument '_rkwargs'`.
- `?token=<hypha-token>` in the URL connects without the login window. It is for automated browser tests only: a token in a URL lands in browser history.

## 3. Sending an image

A browser `Uint8Array` (or `ArrayBuffer`) arrives byte-exact in a Python `bytes` parameter. Base64 is not needed and adds about 33 %. Declare the backend parameter as `bytes`:

```python
@bioengine.method
async def segment(
    self,
    image_bytes: bytes = Field(..., description="Raw 2D image file bytes (binary, not base64)."),
    threshold_method: str = Field("otsu", description="'otsu' or 'li'."),
) -> dict:
    """Segment an image supplied as raw file bytes."""
    import asyncio

    raw = bytes(image_bytes)                  # normalise whatever hypha-rpc handed you
    loop = asyncio.get_event_loop()
    return await loop.run_in_executor(None, self._segment_sync, raw, str(threshold_method).lower())
```

**If callers may also send base64** (a Python client, a `curl` call), the `bytes` annotation does not protect you. It is the published schema, and a `str` reaches a `bytes` parameter either unchanged (then `bytes(image_bytes)` raises `TypeError: string argument without an encoding`) or, where pydantic validates the call, as the UTF-8 bytes of the base64 text, not decoded. Annotate `Union[bytes, str]` (pydantic keeps a `str` a `str` there) and decode it yourself: `raw = base64.b64decode(image_bytes) if isinstance(image_bytes, str) else bytes(image_bytes)`. On the path that does not validate, a `bytearray` or `memoryview` also arrives as it was sent, and `bytes(...)` normalises both. Where pydantic validates, a `memoryview` is refused before your code runs.

Results come back as builtin types: masks and coordinates as plain lists, a preview image as a base64 PNG string.

## 4. A minimal working page

Copy this to `frontend/index.html`, then change the title, the two storage keys and the `svc.segment({...})` call to your method. It signs in, uploads an image, calls the method, shows a visible busy state, shows the result, and shows every error in full on the page.

```html
<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=device-width, initial-scale=1.0" />
<title>My App (BioEngine)</title>
<style>
  body { font-family: system-ui, sans-serif; max-width: 720px; margin: 2rem auto; padding: 0 1rem; }
  [hidden] { display: none !important; }
  #status.err { color: #b42318; } #status.ok { color: #067647; }
  #busy::before { content: ""; display: inline-block; width: 1em; height: 1em; margin-right: .5em;
    border: 2px solid currentColor; border-right-color: transparent; border-radius: 50%;
    vertical-align: -.15em; animation: spin .56s linear infinite; }
  @keyframes spin { to { transform: rotate(360deg); } }
  #errorBox { white-space: pre-wrap; max-height: 20rem; overflow: auto; background: #fef3f2;
    border: 1px solid #fda29b; padding: .75rem; }
</style>
</head>
<body>
<h1>My App</h1>
<button id="loginBtn" hidden>Sign in</button>
<p id="status">Starting...</p>
<input type="file" id="fileInput" accept="image/*" />
<button id="runBtn" disabled>Run</button>
<p id="busy" hidden></p>
<pre id="result"></pre>
<pre id="errorBox" hidden></pre>

<script type="module">
import { login, connectToServer }
  from "https://cdn.jsdelivr.net/npm/hypha-rpc@0.20.54/dist/hypha-rpc-websocket.mjs";

const params = new URLSearchParams(window.location.search);
const PAGE_ORIGIN =
  (window.location.protocol === "http:" || window.location.protocol === "https:")
    ? window.location.origin : null;
const SERVER_URL = params.get("server") || PAGE_ORIGIN || "https://hypha.aicell.io";
const SERVICE_ID = params.get("ws_service_id") || "";
const URL_TOKEN  = params.get("token") || "";

const TOKEN_KEY    = "my-app:token";          // unique per app
const TOKEN_EXPIRY = "my-app:tokenExpiry";
const TOKEN_TTL_MS = 3 * 60 * 60 * 1000;

const $ = id => document.getElementById(id);
let server = null, svc = null, runInFlight = false;

/* ---- errors: never console-only. Ray colours tracebacks, so strip ANSI. ---- */
const ANSI_ESCAPE = /\x1B\[[0-9;?]*[ -\/]*[@-~]/g;
function stripAnsi(s) {
  return typeof s === "string" ? s.replace(ANSI_ESCAPE, "") : s;
}
function formatErr(err) {
  if (!err) return "";
  if (typeof err === "string") return stripAnsi(err);
  return stripAnsi(err.stack || err.message || (() => {
    try { return JSON.stringify(err, null, 2); } catch { return String(err); }
  })());
}
function showError(title, err) {
  $("errorBox").textContent = title + "\n\n" + formatErr(err);   // scrollable, copyable
  $("errorBox").hidden = false;
}
function setStatus(kind, msg) { $("status").className = kind || ""; $("status").textContent = msg; }

/* ---- busy: one begin, one end, and the end always runs from a finally ---- */
function beginBusy(label) { $("busy").textContent = label; $("busy").hidden = false; refreshRunEnabled(); }
function busyPhase(label) { $("busy").textContent = label; }
function endBusy() { $("busy").hidden = true; refreshRunEnabled(); }
function refreshRunEnabled() {
  $("runBtn").disabled = runInFlight || !svc || !$("fileInput").files[0];
}

/* ---- auth ---- */
function loadSavedToken() {
  try {
    const t = localStorage.getItem(TOKEN_KEY);
    const e = localStorage.getItem(TOKEN_EXPIRY);
    if (t && e && new Date(e) > new Date()) return t;
  } catch (_) {}
  return null;
}
function saveToken(t) {
  try {
    localStorage.setItem(TOKEN_KEY, t);
    localStorage.setItem(TOKEN_EXPIRY, new Date(Date.now() + TOKEN_TTL_MS).toISOString());
  } catch (_) {}
}
function clearSavedToken() {
  try { localStorage.removeItem(TOKEN_KEY); localStorage.removeItem(TOKEN_EXPIRY); } catch (_) {}
}

async function connectWithToken(token) {
  beginBusy("Connecting to Hypha");
  try {
    server = await connectToServer({ server_url: SERVER_URL, token });
    if (!SERVICE_ID) {
      setStatus("err", "No ws_service_id in the URL. Open this app from its static_site_url.");
      return;
    }
    busyPhase("Resolving service");
    svc = await server.getService(SERVICE_ID, { _rkwargs: true });
    $("loginBtn").hidden = true;
    setStatus("ok", "Ready: resolved " + SERVICE_ID + ".");
  } finally {
    endBusy();
  }
}

async function startLogin() {
  $("loginBtn").disabled = true;
  try {
    const token = await login({
      server_url: SERVER_URL,
      // window.open works here because we are inside the click's user gesture.
      login_callback: (ctx) => { window.open(ctx.login_url); },
    });
    saveToken(token);
    await connectWithToken(token);
  } catch (err) {
    setStatus("err", "Login failed.");
    showError("Login failed", err);
    $("loginBtn").disabled = false;
  }
}
$("loginBtn").addEventListener("click", startLogin);

/* ---- the call: change this to your @bioengine.method ---- */
async function callBackend() {
  const bytes = new Uint8Array(await $("fileInput").files[0].arrayBuffer());
  busyPhase("Running");            // the worker reports no progress: say what is happening
  return await svc.segment({
    image_bytes: bytes,            // straight through, no base64
    threshold_method: "otsu",
    _rkwargs: true,                // required on every JS RPC call
  });
}

$("fileInput").addEventListener("change", refreshRunEnabled);
$("runBtn").addEventListener("click", async () => {
  runInFlight = true;
  $("errorBox").hidden = true;
  beginBusy("Reading image");
  let err = null;
  try {
    const res = await callBackend();
    $("result").textContent = JSON.stringify(res, null, 2);
  } catch (e) {
    err = e;
  } finally {
    runInFlight = false;
    endBusy();
    setStatus(err ? "err" : "ok", err ? "Run failed." : "Done.");
  }
  if (err) showError("Run failed", err);
});

/* ---- boot: URL token (tests) -> cached token -> show Sign in ---- */
(async () => {
  const cached = URL_TOKEN || loadSavedToken();
  if (!cached) { $("loginBtn").hidden = false; setStatus("", "Sign in to run this app."); return; }
  try {
    await connectWithToken(cached);
  } catch (err) {
    if (!URL_TOKEN) clearSavedToken();
    $("loginBtn").hidden = false;
    setStatus("err", "Could not connect. Sign in again.");
    showError("Auto-connect failed", err);   // shown on the page, not a pop-up on load
  }
})();
</script>
</body>
</html>
```

Rules the page follows, and yours should keep:

- **Every wait is visible.** A disabled button means "blocked", not "busy". Show a label that changes with the phase (connecting, reading, running). Use a percentage only where a real fraction exists: inference reports none. A cold worker can take about 10 minutes to start.
- **Every failure from outside the page reaches the user, in full and copyable**: an RPC error, the network, file reading. A user-initiated failure shows at once; a failure during page load shows on the page, not as a dialog that ambushes the load. A worker traceback is long (around 100 lines) and the useful line is often in the middle, so the box scrolls.
- **One exit from the busy state**, in a `finally`, so an error never leaves a spinner running. Test it: send a file the backend cannot decode and check the spinner stops and Run re-enables. Click Run twice quickly: the second click must start nothing.

## 5. A method that waits on a queue: submit and poll

One blocking call is right when your method does the work itself. When it waits on something queued, such as the shared Model Runner, use two methods instead: your app's proxy cancels any single call at **600 s**, and no client setting changes that. `submit_*` returns a job id at once; `*_status` answers for that id; the page polls.

```python
# Backend. In __init__: `self._jobs: Dict[str, dict] = {}` and
# `self._tasks: set = set()`; `import asyncio, uuid` at module level.
@bioengine.method
async def submit_segment(
    self,
    image_bytes: bytes = Field(..., description="the image, raw bytes"),
) -> dict:
    """Queue a segmentation and return its job id."""
    job_id = f"sj-{uuid.uuid4().hex[:12]}"
    self._jobs[job_id] = {
        "state": "queued",          # queued / running / completed / failed
        "queue_position": None,     # copied from upstream while it is queued
        "result": None,
        "error": None,
    }
    # Keep a reference: the event loop holds tasks only weakly.
    task = asyncio.create_task(self._run_segment(job_id, image_bytes))
    self._tasks.add(task)
    task.add_done_callback(self._tasks.discard)
    return {"job_id": job_id}

@bioengine.method
async def segment_status(
    self,
    job_id: str = Field(..., description="id returned by submit_segment"),
) -> dict:
    """State of one submitted job: queued / running / completed / failed."""
    job = self._jobs.get(job_id)
    if job is None:
        raise KeyError(f"Unknown job_id {job_id!r}. Submit a new one.")
    return job
```

`_run_segment` is a plain coroutine: it sets `running`, does the work, writes `result` or `error`, and sets `state` last. **Wrap its whole body in `try/except` and set `state = "failed"` with the message**: nothing awaits the task, so an escaped exception leaves the job `queued` for ever.

```javascript
async function runViaQueue(report) {
  const { job_id } = await svc.submit_segment({ image_bytes: state.bytes, _rkwargs: true });
  report("Queued");                                      // before the first sleep
  const deadline = Date.now() + 60 * 60 * 1000;          // YOUR bound, chosen here
  for (;;) {
    if (Date.now() > deadline) throw new Error("Timed out waiting for the job.");
    await new Promise(r => setTimeout(r, 10_000));       // sleep first: no burst of polls
    const st = await svc.segment_status({ job_id, _rkwargs: true });
    if (st.state === "completed") return st.result;
    if (st.state === "failed") throw new Error(st.error || "The job failed.");
    // queue_position is null unless the job is queued upstream, and 0 means
    // executing, so test for a positive number rather than for truthiness.
    report(st.queue_position > 0 ? `Queued (${st.queue_position} ahead)`
                                 : st.state === "queued" ? "Queued" : "Running");
  }
}
```

(In the minimal page, pass `busyPhase` as `report` and replace `state.bytes` with the `Uint8Array` you read.)

- The job registry lives in one replica's memory. If the app can scale to zero or be replaced, keep `min_replicas: 1` while jobs run, or mirror each record to a file under the app's `HOME` and rebuild it in `async_init`.
- If the method fronts Model Runner, copy `stages.run.queue_position` from `get_infer_status(request_id)` into your status. A job is finished when `completed_at` is set, never when `queue_position` is 0.

## 6. Cap what the backend sends back

A result that is fine on your test image can be 50,000 rows on a user's. Cap on the backend, keep the true count, and say so:

```python
MAX_OBJECTS = 5000

objects = measure_all(mask)                       # the real result
payload = {
    "count": len(objects),                        # always the true count
    "objects": objects[:MAX_OBJECTS],
    "objects_truncated": len(objects) > MAX_OBJECTS,
}
```

Sort by what the app is for (area, score) before slicing, compute summary statistics before the slice, and show a notice on the page when `objects_truncated` is set. Downsample returned images to about a 2048 px long edge before encoding, with nearest-neighbour (`order=0`) for label images, and return the scale factor. Full-resolution masks belong in a downloadable file, not in the RPC response.

## 7. Two traps that cost real time

- `getBoundingClientRect()` returns the transformed box, so measuring inside an element that is still animating in gives the wrong size. Use `clientWidth` / `clientHeight`.
- A translucent tint used as the whole background of a floating element (toast, dropdown) makes its text unreadable over the image behind it. Layer the tint over an opaque base: `background: linear-gradient(var(--tint), var(--tint)), var(--bg);`.

Check a page by looking at what renders (screenshots, computed style), not at the property you just set.

## More

Do not fetch the full template (about 60k tokens), and do not fetch `## Frontend UI template` by name: that section is the whole template. Fetch one of these subsections of [app_templates.md](app_templates.md) with the section command in SKILL.md, using the heading as `h`:

- `Getting the frontend URL`
- `Sending an uploaded image to the backend`
- `Capping what you send back`
- `A method that fronts a queued job: submit and poll, not one call`
- `Shipping a multi-file frontend`
- `Testing your frontend`
- `Choosing your theme (both are shipped)`
- `Always show that something is happening`
- `Never silently drop an external error` (includes losing the connection while the page sits idle)
- `Error popups for button-driven failures`

The zoom and pan viewer, before/after slider, drag-and-drop and info popover exist only inside the full template's HTML, so build them from the rules above instead of fetching it.
