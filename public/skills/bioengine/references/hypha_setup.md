# Hypha setup: tokens, workspaces, and scoped credentials

Read-once plumbing for getting an authenticated Hypha client before you set up a worker or deploy an app. The main `SKILL.md` points here from its section 3 (Environment, Token). Everything on this page is workspace/token setup that most task runs only need once.

## If you don't have a Hypha token yet

Everything below authenticates as the **user**, never as you. Look for a token they already have first ([SKILL.md § Token](../SKILL.md#token)). Then, in this order: run the bundled script (1); if you cannot run Python, send the token page (2). Section 3 is for code that must log in by itself, such as a long-running service, not for getting the user a token.

### 1. Run `scripts/get_token.py` (no copy-paste)

It prints one URL, waits while the user opens it and presses Generate, and saves the token to `.env` itself. Nothing is copied or pasted, and the token never passes through the conversation:

```bash
curl -sSLO https://bioimage.io/skills/bioengine/scripts/get_token.py   # needs hypha-rpc (part of bioengine[cli])
python get_token.py                          # read_write, 30 days, writes ./.env
python get_token.py --permission admin       # only to register a new worker
```

Options: `--expires-in <seconds>` (default 30 days; prefer the shortest that outlasts the work), `--workspace <ws>` for a shared workspace (default: the user's own), `--env-file <path>` (default `./.env`, so run it from the folder the worker or app is started from), `--timeout <seconds>` (default and maximum 175, see below). Run it in the background: it blocks until the user has pressed Generate or the link has expired.

Give the user the printed URL exactly as it is: it carries a single-use login key, so a hand-built link cannot replace it, and it lives about 3 minutes. Hypha forgets the login key about 180 s after the script asks for it, opened or not, so send the URL only to a user who is at the screen now, not by mail or to a chat they may read later. When the link expires the script ends with `the link expired before the token was generated` and writes nothing: run it again for a new URL. When it finishes, the script prints the workspace, the permission and the expiry date, read from the token itself. Tell the user those three, and that `.env` now exists. The file is written at mode 600, any old `HYPHA_TOKEN=` line in it is replaced, every other line is kept, and `.env` is added to the nearest `.gitignore` between its folder and the git root, when there is one. The saved token is not byte-for-byte the one the page generated, because Hypha's login service re-issues it on the way through; its workspace, permission and expiry are the same.

> **They have to be logged in first: the token page will not prompt them.** Following the link while signed out, the Generate button is disabled and the page says only *"Log in to generate a token."* Tell them to press **Login** at the top right of the nav bar (or in the mobile menu), then return to the link and press Generate. Signing in with GitHub or Google is enough; no prior bioimage.io account is needed.

> **A token is a secret, and it lives only in `.env` or the process environment.** Never put one in a compose file, a script, a command line, a prompt, a log, or a commit. Load it with `set -a; source .env; set +a` in a shell, or `load_dotenv()` from `python-dotenv` in Python. Containers get it as `-e HYPHA_TOKEN` with **no value** (taken from the environment) or through `env_file: .env`; `-e HYPHA_TOKEN=<value>` is visible to every user of the host through the process list and `docker inspect`. A call that starts failing with an auth error days later means a dead token, not a broken app: run the script again.

### 2. Send them the token page (cannot run Python)

This is the one exception to the rule above, so use it only when the script cannot run: the token passes through the conversation once. Build the link with the scope you need and ask the user to press Generate, then Copy, then paste the line back:

```
https://bioimage.io/#/bioengine/token?workspace=<ws>&permission=read_write&expires-in=43200
```

| parameter | meaning |
|---|---|
| `workspace` | omit for the user's own workspace; a token can only be minted for one they already have permission in |
| `permission` | `read`, `read_write`, or `admin`. Ask for `read_write` unless you are **registering a new worker**, which needs `admin` |
| `expires-in` | seconds. Prefer the shortest that outlasts the task |

The page pre-fills itself from those parameters, and the user pastes back a single `HYPHA_TOKEN=…` line. If they lack rights in the named workspace, the page says so and names it, which is the answer you want rather than an opaque failure later.

Write the pasted line into `.env` with your file-editing tool rather than an `echo` on a command line, `chmod 600 .env`, and add `.env` to `.gitignore`. Do not repeat the token back, and do not use it anywhere but that file. Use this page whenever you cannot run Python yourself: a chat assistant, a shell without `hypha_rpc`, a sandbox with no egress to PyPI.

### 3. Drive the browser login yourself (needs a Python interpreter)

`hypha_rpc.login()` connects to the `public/hypha-login` service, prints a one-time URL, and blocks until the user finishes the OAuth flow in their browser:

```python
from hypha_rpc import login

token = await login({
    "server_url": "https://hypha.aicell.io",
    # Optional but recommended for long-lived agents:
    # "expires_in": 3600 * 24 * 30,   # 30 days
    # "login_timeout": 300,           # how long to wait for the user
})
# Write it to .env as HYPHA_TOKEN yourself (mode 600); never print it or ask the user to paste it
```

If you're running headless (CLI, notebook, bot, agent shell), pass a `login_callback` to display the URL however you prefer — the default just `print()`s it:

```python
async def show_login(context):
    # context = {"login_url": "...", "key": "...", "report_url": "..."}
    print(f"\n🔐 Open this link to sign in to Hypha:\n   {context['login_url']}\n")

token = await login({
    "server_url": "https://hypha.aicell.io",
    "login_callback": show_login,
    "login_timeout": 300,
})
```

The token returned is scoped to the **user's personal workspace** (`ws-user-<provider>|<uid>`, e.g. `ws-user-github|<numeric-id>`) with admin permission. That's enough to set up workers, create new workspaces, and mint scoped tokens for apps. Save it in `~/.env` as `HYPHA_TOKEN` so subsequent sessions don't re-trigger login.

> **Interactive setup wizard** — `https://bioimage.io/#/bioengine/worker-setup?mode=human` walks a human through standing up a worker, and auto-generates a token after Hypha login. `?mode=ai-agent` on the same page instead hands them a prompt to give an agent. Agents working purely in code use `login()` directly.

## Create a new workspace

Personal workspaces work for prototyping. For lab- or facility-scale deployments, create a dedicated workspace so collaborators can share artifacts, workers, and apps cleanly. Workspaces that store artifacts (which all app deployments do) **must be persistent**:

```python
from hypha_rpc import connect_to_server

async with connect_to_server({"server_url": "https://hypha.aicell.io", "token": admin_token}) as server:
    ws = await server.create_workspace({
        "id": "my-lab",                       # required: lowercase, hyphens only, globally unique
        "name": "My Lab",                     # optional display name
        "description": "Workers + apps for the lab",
        "persistent": True,                   # required for artifact storage
        # "owners": ["colleague@example.com"],  # optional — defaults to caller; add co-owners here
    })
    print("created:", ws["id"])
```

The caller becomes an owner by default. Once created, the workspace shows up in `await server.list_workspaces()`, and you can mint scoped tokens for it (next section).

## Generate scoped tokens (worker + apps)

Once you have an admin token for a workspace, mint shorter-lived scoped tokens via `server.generate_token(...)`. The BioEngine worker itself does this internally — replicating the same scheme in your own bootstrap means tokens look uniform across the cluster.

**Worker bootstrap token** — admin permission, 30-day default. This is what you pass to the worker process as `HYPHA_TOKEN` env var:

```python
worker_token = await server.generate_token({
    "workspace": "my-lab",
    "permission": "admin",                    # worker needs admin to mint tokens for app replicas
    "expires_in": 3600 * 24 * 30,             # 30 days
    "client_id": "bioengine-worker-<facility>",   # optional but recommended for stable identity
})
```

(The worker, once running, also auto-mints itself a **3-hour rolling internal admin token** which it renews every cycle — that's an internal detail; you only need to provide the 30-day bootstrap token.)

**App / startup-applications token** — `read_write` permission, 30-day default. This is exactly what `AppsManager` and `AppBuilder` mint internally for every app deployment and proxy service:

```python
app_token = await server.generate_token({
    "workspace": "my-lab",
    "permission": "read_write",
    "expires_in": 3600 * 24 * 30,             # 30 days — the BioEngine default
})
```

Use this when you need to hand an app process an authenticated client for the workspace (e.g. when supplying `--hypha-token` to `bioengine apps run` for an app that registers its own Hypha services back, like `model-runner` or `cellpose-finetuning`).

**Permission ladder** (use the least-privileged level that works):

| `permission` | Can do |
|---|---|
| `read` | Call services, read artifacts. No registration. |
| `read_write` | + register services, create/edit artifacts. Default for apps. |
| `admin` | + manage workspace, mint new tokens. Required for the worker itself. |

`expires_in` is in seconds. Don't issue admin tokens with `expires_in > 30 days` for a hosted worker — short renewal cycles bound the blast radius if the token is leaked. The BioEngine worker's internal 3-hour rolling token is the upper bound for "compromise window" once the worker is running.
