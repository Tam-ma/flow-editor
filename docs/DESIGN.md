# Tamma Flow Editor: design and plan

## What it is

One owner-only desktop app, native on macOS and Windows with one installer for each, that edits
and tests every Tamma flow. It has three sources, and each is a section of the same window,
pointed at its own checkout:

- **Desktop:** Tamma Desktop's local flows, as definition files in a `tamma-desktop` checkout
  (the first is `project.repos.discover`, #947; the rest move from Rust into files in waves, #962).
- **Lite:** the Lite tier's playbooks, as pack JSON in a `tamma-brain` checkout
  (`crates/tamma-brain-core/packs/*/pack-*.json`), run by the gateway.
- **Brain:** the Full-mode Elsa workflows of the Desktop pool, in a `tamma` checkout
  (`apps/tamma-elsa`).

It is not part of Tamma and is never shipped to users.

## Stack

| Layer     | Choice                                                                                                      | Why                                                                                                                                           |
| --------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| App shell | **Tauri 2** (Rust host + system webview)                                                                    | Native window and installers (`.dmg`, `.msi`/NSIS) on both systems; small. The Rust host only does what a page cannot: files, processes, git. |
| UI        | **React 19 + @xyflow/react** (graph) + **CodeMirror 6** (JSON)                                              | A mature node-graph library; a JSON editor with lint markers at the exact line.                                                               |
| Logic     | **TypeScript** packages, no DOM                                                                             | Every rule runs in tests without a window, and in the CLI, the same code the app runs.                                                        |
| Tests     | **vitest** for logic; **Playwright** on the UI build for full-window screenshots; `cargo test` for the host | Fast, and the same on macOS and Windows.                                                                                                      |
| CI        | GitHub Actions on Ubuntu, macOS and Windows                                                                 | The owner tests on Windows; every PR proves it there.                                                                                         |

Rust builds use `CARGO_TARGET_DIR=/Volumes/Big/cargo-build/flow-editor/target`,
`CARGO_BUILD_BUILD_DIR=/Volumes/Big/cargo-build/flow-editor/build`, `CARGO_BUILD_JOBS=6`
locally.

## Layout

```
packages/core            common flow model, every shared check, semver, versioning, diff
packages/source-desktop  Desktop adapter: format 1 (#947), format 2 stub (#962), catalog stub, edits, runner client
packages/source-lite     (later) Lite pack adapter
packages/source-brain    (later) Elsa adapter
packages/ui              (PR 2) React views: graph, JSON, inspector, issues, runs, versions, publish
packages/cli             `flow-editor validate`, used by CI and by publish
apps/flow-editor         (PR 2) the Tauri app: one window, three source sections
```

## The model

- **The source file is the document of record.** Each source keeps its own file format. An
  adapter (`SourceAdapter`) parses a file, writes it back in the repo's own style (byte for byte
  when nothing changed), projects it into the common `FlowGraph`, and runs the checks only that
  source knows.
- **Edits are pure functions** on the document (add, remove, reorder, rename a step, set a field).
  The graph view and the JSON view both derive from the current document after every edit, so
  they cannot drift. Undo and redo keep document states. Typing in the JSON view re-parses; while
  the text does not parse, the graph keeps the last good state and the error shows at its line.
- **`FlowGraph`** holds steps (action, branch, parallel, join, call, loop, wait, gate, outcome),
  routes (next, outcome routes, cases and else, forks, loop body, gate answers, timeouts), flow
  parameters with defaults (steps refer to them as `{"$param": name}`), flow limits, triggers,
  the outcomes triggers and callers expect, sub-flow calls with their pinned ranges, and
  `requires.engine`. Every step keeps a JSON pointer into the file, so every issue lands on a
  line and column.
- **The action catalog** is data: per action, its id, typed inputs (JSON Schema), level, whether
  it mutates, allowed roles, the outcomes it can end with, and its code floors; plus ceilings on
  flow limits and loop bounds, and the engine table (which engine version introduced each step
  kind, field and action).

## Live validation

Shared checks (`packages/core`), run on every edit:

| Check                                                                                                                | Code                                                     |
| -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| The file is JSON and matches the source's schema                                                                     | `parse`, `schema`                                        |
| Every reachable step runs an action in the catalog, with parameters it takes, by a role it allows                    | `unknown-action`, `bad-params`, `role-not-allowed`       |
| Every step is reachable; every step has a way out; every route names a step                                          | `unreachable`, `dead-end`, `unknown-target`, `no-entry`  |
| Outcome routes are outcomes the action produces; outcomes triggers and callers expect are ones the flow can end with | `unknown-outcome`, `missing-outcome`                     |
| Every cycle passes through a loop with a bound; parallel branches meet at their join                                 | `unbounded-cycle`, `unbounded-loop`, `unjoined-parallel` |
| No value loosens a code floor: step parameters (directly or through a parameter's default), flow limits, loop bounds | `loosened-floor`, `unknown-param`                        |
| A sub-flow call names a known flow and pins a range one of its versions satisfies                                    | `unknown-flow`, `unsatisfied-range`                      |
| The version bump is at least what the change needs                                                                   | `version-bump`                                           |
| `requires.engine` is at least what the flow's features need                                                          | `engine-too-low`                                         |

Source checks (Desktop): format 1 or format 2 schema, duplicate step ids, format-2 features
used without `"format": 2`.

## Versions

Owner model, the same for all three sources:

- **Semver per definition**, `id@major.minor.patch`. Format-1 integer versions read as `N.0.0`.
- **The editor works out the required bump** from the flow's contract: its inputs (parameters, and
  whether each is required), the outcomes it can end with, its step ids and what each runs, and its
  triggers. Major: removed or changed input, outcome, step id, trigger, or a step that does
  something else. Minor: added optional input, outcome, step or trigger. Patch: anything else that
  changed. Too small a bump is an error that lists the reasons.
- **Every version is kept**, immutable, in the source repo. The editor lists them, diffs any two
  (graph diff and JSON diff), shows each changelog note (required on publish), and rolls back by
  publishing an old version as a new one. History is never rewritten.
- **Runs pin** to their start version; the editor shows which versions have runs in flight or
  recorded where the runtime reports it.
- **Callers pin a range** (`^1.2`). The editor flags the callers a major bump breaks and offers to
  update them in the same publish.
- **Replay across versions:** one recorded run against version A and version B, with the outcome
  differences.
- **Product versions:** each flow version declares the engine it needs (`requires.engine` for
  Desktop and Brain; pack and gateway versions for Lite). The editor computes the needed engine
  from the features used and refuses a declaration that is too low; shows each flow version's
  minimum product version; lets a test run target an engine version; shows a matrix of flow
  versions by product release (from each release's manifest); and warns when a publish raises the
  minimum app version.

## Contracts and stubs

Until Desktop #962 and #963 land, the Desktop source builds against:

- `contract/shared-flow.schema.v1.json`: the format-1 schema, vendored from #947 at `9f987ba`.
- `contract/flow-definition.v2.stub.schema.json`: a **stub** of #962's format, a superset of
  format 1 marked by `"format": 2`: step kinds `action, branch, parallel, join, call, loop, wait,
  gate, outcome`; per-step `role`, `retry`, outcome routes `on`, `next` (`"end"` ends); flow
  `params` with defaults, `limits`, `requires.engine`, `changelog`; semver `version`.
- `contract/action-catalog.stub.json`: the three primitives of #947 with their levels and floors
  (`max_depth ≤ 6`, `max_entries ≤ 50000`, `deadline_ms ≤ 10000`), plus **assumed** outcomes,
  flow floors and engine table, marked as such.

When Desktop publishes the real schema and catalog, the app reads them from the configured
checkout (no copy to drift), and the stubs remain only as test fixtures. The app shows a banner
while a source runs on a stub contract.

**Runner contract (stub of #963)**, to confirm with the Desktop coordinator: a CLI from the same
engine as the app, `dry-run | sandbox | replay`, taking a definition file, a project (sandbox: a
sandbox project, never a real folder), an optional engine version, and breakpoints or
step-through; it writes versioned JSON-lines events on stdout (`run.started`, `step.started` with
inputs, `step.paused`, `step.finished` with outputs and outcome, `run.finished`, each with
`flow_id` and `flow_version`) and reads control lines on stdin (`resume`, `step`, `abort`,
`breakpoints`). Replay takes a recorded event file and reports where outcomes differ. The
editor's run/debug UI builds against a fake runner that speaks this protocol, so it works before
#963 lands.

## Publish

Publish writes the definition (and, for a major bump, the caller updates the owner accepts) to a
new branch in the source's checkout, runs that repo's own tests for flows, commits, pushes, and
opens a PR with the diff, the required-bump reasoning, the changelog note and the validation
report. Review and merge-when-green happen there as usual; the editor never merges.

## Across sources

- **Tier view:** a job's Local, Lite and Full versions side by side (FLOW-CATALOG rule 8), and
  each shared local flow once, with its callers from every tier.
- **Search** across all three sources, and **where-used**: callers from Brain, Lite and other
  flows, found by each adapter's references.

## Cross-platform rules

- Paths go through Node or Rust path APIs, never string concatenation with `/`.
- A file's line endings are kept on write (a Windows checkout may have CRLF).
- Every PR runs lint, typecheck and tests on Ubuntu, macOS and Windows.
- Processes (runner, git, gh, test commands) are spawned by the Rust host with arguments, never a
  shell string.

## Safety

- No secrets in code, logs or PRs. `gh` and git use the owner's existing sign-in.
- Desktop sandbox runs never point at a real project folder (a floor in #963). Lite runs use
  tamma-brain's offline workerd path, never a Cloudflare deploy. Brain runs use a local Elsa on a
  local Postgres, never the live cells.

## PR plan (stacked)

1. **Model and validation** (this PR): monorepo, `core` (model, checks, semver, versioning, engine
   rule), Desktop source (format 1 + stubs, edits), CLI, CI on three systems.
2. **App and graph UI:** the Tauri app with one window and the Desktop section; graph view and JSON
   view in sync; inspector with the action picker and typed inputs; add, remove, reorder and connect
   steps; live issues; undo and redo; import, export and duplicate. Full-window screenshots.
3. **Run and debug:** runner client and fake runner; dry run against a chosen project; sandbox run
   with step-through, breakpoints, inputs and outputs and live events; replay with outcome
   differences; replay across two versions; choose the engine version.
4. **Versions:** history, graph and JSON diff between any two versions and against shipped,
   required bump with reasons, changelog, rollback, runs per version, product release matrix.
5. **Publish:** branch, tests, PR with diff and report; caller range updates; installers for
   macOS and Windows built in CI.
6. **Across sources:** workspace index, cross-source search, where-used, tier view.
7. **Lite source:** pack adapter, catalog, offline workerd runner, publish to `tamma-brain`.
8. **Brain source:** Elsa adapter, local Elsa + Postgres runner, publish to `tamma` (needs the
   JSON definitions and headless runner on the Tamma side).

Each PR: tests first, one review by a different model, fixes, merge when every check is green on a
head that contains `main` (main merged in, never rebased).
