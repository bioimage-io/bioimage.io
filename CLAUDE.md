# BioImage.IO — Claude Code Guidelines

## Hard Rules

These override every other instruction in this file, in any skill, and in any task brief.

### Never touch issue #3

**`bioimage-io/bioimage.io` issue #3 is the ongoing meeting-minutes thread. Never modify it in any way.**

That means no closing, no reopening, no commenting, no editing the body or title, no labels,
milestones, assignees, or pins, and no locking. It applies to every route: the `gh` CLI, the
GitHub REST/GraphQL API, a browser session, a workflow, or a subagent acting on your behalf.

It also rules out anything that reaches #3 *incidentally*. Before running any bulk or automated
issue operation (a stale-issue sweep, a triage script, a label migration, a "close all issues
matching X" pass, a scheduled job), confirm #3 is excluded and say so. A filter that happens to
miss #3 today is not an exclusion — exclude it explicitly.

The thread is a live record that people read and add to. There is no fix-it-afterwards: a close,
a stray comment, or an edit is visible to every subscriber the moment it lands, and reverting it
does not unsend the notification. If a task seems to require touching #3, stop and ask.

### Agent work lands from a local branch, not a pull request

Work each issue on its own local branch. When the work is cleared to land, squash-merge the branch
into an up-to-date `main` and push `main` once. Do not push the branch to GitHub and do not open a
pull request for it.

A pull request is for work that involves other people: a human asked for one, or someone outside
the agent team has to read, review or contribute to the change. Agents opening pull requests for
each other to review produce a queue that nobody reads, and every one of them publishes its branch,
its commits and its description to a public repository. Before you start, look at the open pull
requests: if one already covers your issue, finish that one instead of starting a second.

Clearance is the same either way: **everything user-facing on these pages needs the user's go, on
top of an independent reviewer agent's APPROVE.** A reviewer's APPROVE alone is enough only for a
fix, a test or a doc change that users do not see. The agent that did the work never merges it on
its own judgement.

This repo has no `check-version` and no version file, so the bump-last sequencing in
`../bioengine/CLAUDE.md` does not apply — do not go looking for a version gate here.

### Nothing about the agent environment goes into this public repository

This repository is public, and so is everything pushed to it: files, commit messages, branch names,
pull-request descriptions, issues and comments. None of them may contain anything about the
environment the agent works in: agent session ids or names, workspace ids, the agent's own
backlog or issue numbers, the names and commands of the agent tooling, machine names, or absolute
paths on a developer's machine. Write commit messages and code comments for a contributor who has
only this repository in front of them.

Tooling that only makes sense inside the agent environment (backlog filing, sweeps that feed an
agent's tracker, watchers, routing to named sessions) does not belong in this repository at all.
Keep it in the agent's own private location.

Before every push, read the diff and the commit messages you are about to publish, looking for
those identifiers, and stop if one is there. Deleting it afterwards does not retract it: a closed
pull request and a deleted branch still leave their commits reachable on GitHub. **The rule is forward-looking:
history published before 2026-11-18 is accepted as it is.** Do not rewrite history, force-push, or delete
branches or pull requests just to comply. Only stop adding new instances.

---

## Project Goal

**BioImage Model Zoo** (<https://bioimage.io>) is a community-driven, fully open platform for sharing, discovering, testing, and deploying deep learning models for bioimage analysis. The platform makes models truly **FAIR** — Findable, Accessible, Interoperable, and Reproducible — across frameworks, operating systems, and software ecosystems.

### Core Mission

1. **Model repository** — Host pre-trained DL models (segmentation, restoration, classification, etc.) with standardized metadata (RDF/YAML), DOIs, memorable nicknames, and full provenance (training data, notebooks, authors).
2. **Cross-tool interoperability** — A single model format (bioimageio spec) runs across ilastik, deepImageJ, QuPath, StarDist, ImJoy, ZeroCostDL4Mic, CSBDeep, Icy, and more — without per-tool re-integration.
3. **In-browser testing via BioEngine** — Users can evaluate any model on their own images directly on the website; the BioEngine serves GPU inference from cloud infrastructure (de.NBI / Kubernetes + Triton).
4. **Community contribution pipeline** — Model submission through Zenodo or the web upload form; automatic CI quality assurance; manual curator review; community partner collections via GitHub.
5. **FAIR developer tooling** — Python (`bioimageio.core`) and Java libraries let developers programmatically load, run, export, and re-upload models in only a few lines of code.

### Active Feature: Collaborative Annotation & Fine-Tuning

The current in-browser application layer extends the platform with:

- **Collaborative annotation** — mount local folders or upload images to cloud, share annotation sessions with teammates via URL, collect segmentation masks in real time.
- **AI-assisted annotation** — Cellpose / Cellpose-SAM auto-segmentation with interactive correction tools.
- **Fine-tune Cellpose-SAM** — trigger training from the UI using annotated data stored in Hypha Artifacts, then deploy trained models back into the annotation workflow.

This layer runs **entirely in the browser** (Python via Pyodide/WebAssembly, image visualization via OpenLayers) backed by **Hypha Cloud** for service registration, artifact storage, and RPC coordination.

---

## User-Visible Text Rules

Any string that renders to a user in the website UI (JSX text, `title`/`placeholder`/`aria-label` attributes, button labels, dialog copy, toast and error messages, comment-thread bodies posted through the app) must follow these punctuation rules:

- **No em dashes (`—`, U+2014).** Rewrite the sentence with a period, comma, colon, or parentheses instead. This includes standalone `—` used as a placeholder.
- **No en dashes (`–`, U+2013) in prose.** Use "to" for ranges in sentences (a bare `–` between numeric bounds in a compact label is acceptable, e.g. `5–95%`).
- **No unnecessary semicolons.** Prefer splitting into two sentences or using a comma. Only keep a semicolon when it genuinely joins two closely related independent clauses and no cleaner rewrite exists.

These rules apply ONLY to user-visible strings. Code comments, JSDoc, `console.*` logs, commit messages, SKILL.md files, and this CLAUDE.md are exempt (em dashes are fine there).

### The dash rules are checked; the semicolon rule is not

`npm run check-ui-text` parses `src/` with the TypeScript compiler and fails on an em or en dash
in a user-visible string. It reports how many strings it actually read, and prints `SKIP` rather
than a green tick when it could not run at all.

**Where it runs:** inside `pnpm test`, because `src/utils/uiTextPunctuation.test.ts` shells out to
it. No GitHub Actions workflow runs it, and the `pretest` hook is a different check
(`check-no-agent-environment.js`). So it catches a dash when someone runs the suite, and not
before that.

**What it reads**, and this list is the whole of it:

| surface | covered |
|---|---|
| JSX text between tags | yes |
| attributes `title`, `placeholder`, `aria-label`, `alt`, `label`, `aria-description`, `aria-placeholder`, `aria-valuetext`, `aria-roledescription` | yes |
| `alert(...)`, `confirm(...)` and `showToast(...)`, this repository's toast helper | yes |
| `set…(Error\|Errors\|Message\|Status\|Warning\|Notice\|Info)(...)` state setters, including the bare `setError` / `setStatus` forms | yes |
| the HTML entity spellings of a dash: `&mdash;`, `&#8212;`, `&#x2014;`, `&ndash;`, `&#8211;`, `&#x2013;`, and zero-padded forms such as `&#08212;` | yes, decoded before the search |
| anything else that renders copy, including library-style `toast.*` and a string passed through a variable or a helper | **no** |
| `__tests__` and `__mocks__` directories, and any `*.test.ts`, `*.test.tsx`, `*.spec.ts` or `*.spec.tsx` | excluded on purpose, since a test may hold a banned character to assert its absence |

**What it does not do:** it never looks at semicolons. That rule above is enforced by reading, not
by tooling. And because the call sites it understands are a fixed list, copy written through
a library-style `toast.error(...)` or assembled in a variable passes the check whatever punctuation it
carries. `toast.*` is left out on purpose: the checker reduces a callee to its last name, so
`toast.error` and `console.error` are indistinguishable to it, and matching that would flag every
logged string. There are no `toast.*` call sites here today.

So a green check means "no dash reached one of the listed surfaces", not "the punctuation rules
hold everywhere". Read new user-visible copy as well as running the check.

## Tech Stack

| Layer | Technology |
|---|---|
| Frontend framework | React 18 + TypeScript |
| Package manager | pnpm |
| Styling | Tailwind CSS + Material-UI (MUI) |
| State management | Zustand |
| Image visualization | OpenLayers |
| In-browser Python | web-python-kernel (Pyodide/WebAssembly) |
| Backend / services | Hypha RPC (`hypha-rpc` npm package) |
| Artifact storage | Hypha Artifact Manager |
| AI segmentation | Cellpose / Cellpose-SAM (via Hypha service) |

---

## Environment variables these checks and specs read

No path to a credentials file is hardcoded anywhere in this repository, because it is public and a
contributor's filesystem layout does not belong in it. Three variables carry what used to be
literals. Each one fails with the remedy named rather than a bare `ENOENT`.

| variable | read by | what it is |
|---|---|---|
| `HYPHA_TOKEN` | the Playwright specs, via `tests/hyphaToken.ts` | the token a signed-in user holds; preferred over any file |
| `BIOENGINE_ENV_FILE` | `tests/hyphaToken.ts`, `scripts/migrate_*.py` | a file holding `HYPHA_TOKEN=` / `BIOIMAGE_IO_TOKEN=`, used only when the token is not already in the environment |
| `BIOIMAGE_IO_TOKEN` | `scripts/migrate_*.py` | the workspace-admin token those migrations need |

`npm run check-agent-env` asserts that no tracked file names an automated contributor's
environment, and it also runs as a `pretest` hook and in CI. It reports which of its rules actually
ran: two of them need a home directory and that tooling to be reachable, so in CI they print
`NOT CHECKED` rather than a green tick. `AGENT_ENV_FORBIDDEN_ROOTS` (colon-separated) overrides the
directories it treats as a person's own.

Its one real limit, worth knowing before trusting it: session NAMES are matched only for sessions
still reachable in the live list, so a name belonging to a session from elsewhere is not caught.
Two such names were found by hand in 14 tracked files after the rule was written. The gate reduces
recurrence; it does not replace reading the diff before a push.

## Where to find more

Load these skills before touching the matching area of the codebase — they hold the deeper guidance (coding standards, architectural patterns, component inventory, dev rules):

- **`.claude/skills/bioimageio-website/SKILL.md`** — code-level guide for this repository. Read it before any non-trivial change: coding conventions, component layout under `src/components/{colab,annotate}/`, store contracts, the Hypha-reachability banner pattern, the `HYPHA_SERVER_URL` config seam, and the development rules (read-before-edit, no speculative features, undo snapshots on every vector mutation, etc.).
- **`public/skills/bioimageio-models/SKILL.md`** — agent-facing skill served at `https://bioimage.io/skills/bioimageio-models/SKILL.md`. Walks any AI agent through the full model contribution pipeline (gather info → build package → static + dynamic validation → submit to Hypha → optional BioEngine validation). The Upload page (`src/components/Upload.tsx`) advertises this URL to contributors.
- **`public/skills/bioengine/SKILL.md`** — canonical deploy workflow and CLI reference for BioEngine apps. Load this before deploying or updating a BioEngine application. Critical rule: always pass `--app-id <running-id>` when updating; omitting it creates a new random instance.

## Related Repositories

Working copies of the sibling libraries live under `bioimageio-resources/` in this repo (added 2026-07-07) so they can be grepped side-by-side with the frontend:

| Repo | Path | Current release | Role |
|---|---|---|---|
| spec-bioimage-io | `bioimageio-resources/spec-bioimage-io` | 0.5.11.0 (2026-06-15) | RDF format spec + `bioimageio.spec` Python library |
| core-bioimage-io-python | `bioimageio-resources/core-bioimage-io-python` | 0.10.4 (pins spec 0.5.10.2) | `bioimageio.core` — what the Test button delegates to |
| collection | `bioimageio-resources/collection` | dev (CI-only) | Community partner registry + reviewer roster (JSON config) |
| bioengine | `../bioengine` | co-developed sibling | Ray-Serve inference backend behind the BioEngine button |

The spec ↔ core versions are a pinned chain — bumping one without the other silently rejects otherwise-valid resources. See the bioimageio-website skill for the version-chain rule, the partner-registry file, and the YAML 1.2 / ruyaml gotcha.

---

## Active Development Focus

The primary ongoing work is extending the collaborative annotation + Cellpose-SAM fine-tuning pipeline:

- Tighter integration between annotation masks and training data preparation.
- Interactive correction of Cellpose-SAM predictions within the annotation viewer.
- Model versioning and rollback in the Hypha artifact store.
- Progress reporting during fine-tuning via streaming Hypha RPC updates.
