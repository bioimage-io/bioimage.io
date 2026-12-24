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
it, and in the `Tests` workflow, which runs it, its self-test and the whole suite on every pull
request and on push to `main`. That workflow is advisory, so it reports a failure and blocks
nothing. This check reaches CI as its own workflow step, so it does not depend on the hook below.

The `pretest` hook is a different thing again, and it runs two other scripts:
`check-no-agent-environment.js` and `check-src-types.js`. **`pretest` does not fire anywhere in
CI.** The `Tests` workflow invokes the suite as `pnpm exec react-scripts test`, and `pnpm exec`
runs the binary without npm lifecycle hooks, so neither script runs as part of that suite step.
What they do get is a named step or a workflow each, written out below. See the typecheck section
too.

That is a statement about the hook, not about either script's total reach, and **both of them do
reach CI, each by a route of its own that has nothing to do with `pretest`**:

| script | in `Tests` via `pretest` | elsewhere in CI |
|---|---|---|
| `check-no-agent-environment.js` | no | **yes**, its own `agent-environment.yml` workflow runs it, and its self-test |
| `check-src-types.js` | no | **yes**, the `Type check src/` step of the `Tests` workflow runs `pnpm run typecheck:src` directly |

So neither script is local-only, and neither owes its CI reach to the hook. Read that table as
saying where to look when one of them fails on a pull request, which is a different workflow for
each. The typecheck section below has the same point at more length.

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
| In-browser Python | `public/web-python-kernel.mjs` (Pyodide/WebAssembly), loaded at runtime |
| Backend / services | Hypha RPC (`hypha-rpc` npm package) |
| Artifact storage | Hypha Artifact Manager |
| AI segmentation | Cellpose / Cellpose-SAM (via Hypha service) |

Counting the table rows from the top, **rows 1, 3, 4, 5 and 7 name npm packages**, though not
always under the name in the table: OpenLayers is `ol` and Material-UI is `@mui/*`. Row 2, `pnpm`,
appears only as the `packageManager` field, not as a dependency. The last two rows, **Hypha
Artifact Manager and Cellpose, are remote services with no package at all** (`grep -ci artifact
package.json` and `grep -ci cellpose package.json` both give 0), so they are reached over
`hypha-rpc` rather than imported.

**`web-python-kernel` is not a package either**, and is a third case: it is the tracked file
`public/web-python-kernel.mjs`, pulled in at runtime by
``await import(/* webpackIgnore: true */ `${pageBase}web-python-kernel.mjs`)`` at
`src/components/colab/KernelContext.tsx:71` and `src/components/colab/useColabKernel.ts:51`. So
looking for it in `package.json` finds nothing, and turning it into a static `import` breaks the
build, because `webpackIgnore` is what keeps the bundler out of it. Re-check with
`git grep -n webpackIgnore -- src`.

---

## The pinned `tsc` cannot check `src/`, and the build never did either

**`npm run typecheck:src` is this repository's type gate for `src/`.** It runs TypeScript 5.6
against the project's own `tsconfig.json` and fails on any error that is not in
`scripts/src-type-baseline.json`. The pinned compiler, and therefore `react-scripts build`, are
untouched by it.

**It runs in two places, and NEITHER of them is the `pretest` hook reaching CI.** Locally,
`npm test` and `pnpm test` run it through `pretest`, so a new type error in `src/` fails the suite
on a contributor's own machine. In CI it is a step of its own, `Type check src/` in the `Tests`
workflow, which runs `pnpm run typecheck:src` directly.

The distinction matters because the obvious assumption is wrong. **`pretest` does not fire in CI
at all.** The `Tests` workflow invokes the suite as `pnpm exec react-scripts test
--watchAll=false`, and `pnpm exec` runs a binary without npm lifecycle hooks. Measured 2026-12-15
on a throwaway package under pnpm 11.1.1 and npm 11.19.1: `pnpm test`, `npm test` and `pnpm run
test` each print a `pretest` marker, `pnpm exec <binary>` does not. So anything that reaches CI
only through that hook reaches CI not at all, and a check wired there alone would be local-only
while looking wired. Both scripts `pretest` runs have their own CI step for that reason:
`typecheck:src` in the `Tests` workflow, and `check-no-agent-environment.js` in
`agent-environment.yml`.

The `Tests` workflow is advisory, so a type failure there puts a red X on a pull request and
blocks nothing. The local hook is what actually stops a new error.

Two further ways a new error can reach `main` even locally, so the claim here stays exact:
running `jest` or `react-scripts test` directly skips `pretest` like any other non-script
invocation, and a baseline key is `file|code|first line of the message` with no line or column, so
an error that shares a key with a baseline entry fixed in the same change takes the freed slot.
The precise claim is: **a new `src/` type error cannot pass `npm test` or `pnpm test` unless it
shares a key with a baseline entry fixed in the same change.**

It costs about 22 seconds, and `pretest` pays that on every `npm test`, watch mode included.
That is deliberate: the alternative, leaving it ONLY to a workflow, is how `src/` went unchecked
for as long as it did. The Tests workflow runs this same gate as well, in a step of its own, so
the two are not alternatives any more. The hook is what stops an error before it is committed;
the workflow is what catches one from a checkout that never ran the hook. Run it alone with
`npm run typecheck:src` when you only want the gate.

It fetches that compiler the same way `typecheck:tests` does, with `npx -y -p typescript@5.6`,
so the first run on a machine needs the network and later ones come from the npx cache. If it
cannot be fetched the check exits **2** saying nothing was checked, rather than reporting a
clean tree it never looked at. Measured against an unreachable registry with an empty cache.

The baseline holds the 136 errors that were already in `src/` when the gate was added
(2026-12-15), 65 of them in one file. They are tolerated so that switching the gate on did not
stop every other piece of work in the repository; they are not approved. Shrink it and refresh
with `npm run typecheck:src -- --update`, which also reports entries that no longer occur.
Raising the `typescript` pin from `^3.9.10`, which would turn all 136 red inside the build
itself, is a separate decision.

A plain `react-scripts build` exiting 0 remains worth running, but it is a COMPILE gate, not a
type gate. Measured on 2026-12-15 with `export const x: number = "a string where a number is
declared"` appended to `src/utils/runnerErrors.ts`, a module `src/components/ModelRunner.tsx`
imports: the build exited **0** with `Compiled with warnings.` and the error nowhere in its
output, while TypeScript 5.6 reported
`src/utils/runnerErrors.ts(27,14): error TS2322`. A SYNTAX error in the same file does fail the
build, so the module is being compiled rather than skipped. The paragraphs below explain why,
and the claim they used to end on, that a type error in `src/` would still fail the build, was
wrong.

### Why the pinned `tsc` reports nothing

`tsc --noEmit` is not a usable check in this repository and has never been one. Measured on
2026-12-10:

| command | exit | what it reports |
|---|---|---|
| `npx tsc --version` | 0 | `3.9.10`, which is what `devDependencies` declares (`^3.9.10`) |
| `npx tsc --noEmit` | 1 | 2245 errors: 2244 in third-party `.d.ts` files under `node_modules/.pnpm/`, 1 in `tsconfig.json` itself, **0 in `src/`** |
| `npx react-scripts build` | 0 | an optimized production build of the same tree |

The single error outside `node_modules` names the cause:
`tsconfig.json(17,12): error TS6046: Argument for '--jsx' option must be: 'preserve',
'react-native', 'react'`. The file sets `"jsx": "react-jsx"`, which needs TypeScript 4.1 or newer,
and the 2244 others are modern syntax in dependency type definitions that a 3.9 parser cannot read.
`react-scripts build` does ask for a type check, with that same TypeScript 3.9.10, so the reason it
passes is not that it skips `tsc`. It runs `ForkTsCheckerWebpackPlugin`
(`node_modules/react-scripts/config/webpack.config.js:720`, enabled by `useTypeScript` at line 69
because a `tsconfig.json` exists) and then limits reported issues to `**/src/**/*.{ts,tsx}`
(line 753). Every one of the 2245 errors is outside that filter: 2244 under `node_modules` and the
`TS6046` in `tsconfig.json`. Thirty-four of them, spread over seven files, do sit under a
`src/` directory (`zarrita` and `@zarrita/storage` ship `dist/src/*.d.ts`), and they escape the
filter only because `**` does not cross pnpm's dot-directory `.pnpm/`. Under a flat `node_modules`
layout those 34 would land inside it. So the build reports none of them today. Re-check the wiring
with
`grep -n 'ForkTsCheckerWebpackPlugin\|src/\*\*/\*.{ts,tsx}' node_modules/react-scripts/config/webpack.config.js`
in a checkout with dependencies installed.

The plugin is wired and switched on, which is what made the green build so convincing: it is
not skipping the check, it is running 3.9 against a `tsconfig.json` that 3.9 cannot read, and
then filtering the single error it does produce out of its own report. A check that cannot run
is not a check that passed. It is installed as `fork-ts-checker-webpack-plugin@6.5.3`, bound to
`typescript@3.9.10`.

The planted type error above is real, not a misread by the newer compiler: with that line
present, `./node_modules/.bin/tsc --noEmit` at 3.9.10 does not name the file at all and still
counts 0 errors under `src/`, while TypeScript 5.6 on the same `tsconfig.json` reports
`src/utils/runnerErrors.ts(27,14): error TS2322: Type 'string' is not assignable to type 'number'`.

So do not chase bare `tsc --noEmit` output, do not run the pinned `tsc` expecting it to cover
`src/`, and do not edit anything under `node_modules` to quiet it. Use `npm run typecheck:src`.

`npm run typecheck:tests` is the same mechanism for the specs: TypeScript 5.6 against
`tsconfig.tests.json`, covering `tests/` only, with no baseline because it has nothing to
tolerate.

## `pnpm run` can delete a `node_modules` that other checkouts are using

A `git worktree` of this repository normally has no `node_modules` of its own, so people link it
to the main checkout's. With that layout, pnpm's dependency-status check decides the store is out
of date and wants to purge the directory before running anything. Without a TTY it stops, and
suggests the one setting that would let it proceed:

    ERR_PNPM_ABORTED_REMOVE_MODULES_DIR_NO_TTY  Aborted removal of modules directory due to no TTY
    If you are running pnpm in CI, set the CI environment variable to "true" ...

Do not take that advice in a worktree. Measured 2026-11-04 in one whose `node_modules` was a
symlink to the main checkout's: `CI=true pnpm run <script>` would have removed the directory the
main checkout and every other worktree share. Run the binary directly instead:

    node scripts/check-ui-text.js            # not `pnpm run check-ui-text`
    npx react-scripts test --watchAll=false
    node scripts/copy-ort-wasm.js && node scripts/build.js && node scripts/copy-docs.js   # not `pnpm build`

`pnpm run` is correct in CI, where the checkout is fresh and `pnpm install` has really run, which
is why the `Tests` workflow uses it. It is only unsafe in a worktree that borrows another
checkout's modules.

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
environment. It runs locally from the `pretest` hook, and in CI as its own two steps in
`agent-environment.yml`, which runs the script and its self-test on pull requests and on push to
`main`. Those are separate routes, not one: `pretest` does not fire in CI, for the reason set out
under the type gate above. It reports which of its rules actually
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

Four sibling projects decide how this frontend behaves. **None of them is in this repository**, and
no checkout of this repository contains them:

| Repo | Role |
|---|---|
| spec-bioimage-io | the RDF format spec and the `bioimageio.spec` Python library |
| core-bioimage-io-python | `bioimageio.core`, which is what the Test button delegates to |
| collection | community partner registry and reviewer roster (JSON config) |
| bioengine | the Ray-Serve inference backend behind the BioEngine button |

A `bioimageio-resources/` directory is sometimes created locally to grep them side by side, and it
is in `.gitignore`, holding 0 tracked files. Re-check both halves of that with
`grep -n 'bioimageio-resources/' .gitignore` and `git ls-files bioimageio-resources | wc -l`. A
fresh clone and every worktree therefore have no such directory. If you need to read one of these
libraries, clone it yourself.

The spec and core versions are a pinned chain: bumping one without the other silently rejects
otherwise-valid resources. Release numbers are deliberately not repeated here, because nothing in
this repository can re-check them and a stale number is worse than none. `core-bioimage-io-python`
pins an exact `bioimageio.spec` version in its own `pyproject.toml` (a `==` pin, not a range), and
that file is the only authority for which pair goes together. See the bioimageio-website skill for
the version-chain rule, the partner-registry file, and the YAML 1.2 / ruyaml gotcha.
