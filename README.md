# Tamma Flow Editor

An owner-only desktop app (macOS and Windows) for editing and testing every Tamma flow:

| Source      | What it edits                                       | Lives in                         | Runs against                                                                 | Publishes to            |
| ----------- | --------------------------------------------------- | -------------------------------- | ---------------------------------------------------------------------------- | ----------------------- |
| **Desktop** | Tamma Desktop's local flows (shared and not shared) | `Tam-ma/tamma-desktop`           | Desktop's headless runner (#963): dry run, sandbox, replay                   | a PR in the flows repo  |
| **Lite**    | Lite tier playbooks (pack JSON)                     | `Tam-ma/tamma-brain`             | tamma-brain's offline workerd test path (never Cloudflare)                   | a PR in the flows repo  |
| **Brain**   | Full-mode Elsa workflows (Desktop pool)             | `Tam-ma/tamma` `apps/tamma-elsa` | Tamma's headless runner, in memory, no Docker (never live cells)             | a PR in the flows repo  |

It is not part of Tamma: it is not shipped in any Tamma product and users never see it.

The definitions are moving to one repository, the flows checkout. Until a source's have moved, the
editor opens them where they were, in the product's own repository (the **Lives in** column).

One window shows the three sources as sections. Each source gets a graph view and a JSON view kept in
sync, live validation, and versions and diffs. Runs (dry, sandbox and replay, with step-through) and
publishing as a pull request come to one source at a time, and Brain has neither yet.
Across sources: a tier view (a job's Local, Lite and Full versions side by side), search, and
where-used.

Design and plan: [docs/DESIGN.md](docs/DESIGN.md).

## Install it

Every push to `main` builds an installer for each system. Sign in to GitHub, open the newest green
run of [installers](https://github.com/Tam-ma/flow-editor/actions/workflows/installers.yml?query=branch%3Amain+event%3Apush),
and download it from **Artifacts** at the bottom of the page. It arrives as a zip, and GitHub
deletes it after 90 days.

The installers are not signed by a known publisher, so each system warns the first time:

- **Windows** (`tamma-flow-editor-windows`, x64): unzip, run the `-setup.exe`, then choose **More
  info** and **Run anyway**. It installs for the current user and needs no administrator.
- **macOS** (`tamma-flow-editor-macos-apple-silicon` or `tamma-flow-editor-macos-intel`, one for
  each kind of Mac): unzip, open the `.dmg`, and drag the app to Applications. Open it once, then allow it in **System Settings > Privacy & Security**
  with **Open Anyway**.

## Work on it

Node 22 or later and pnpm 10.

```sh
pnpm install
pnpm test          # vitest
pnpm typecheck     # tsc
pnpm lint          # biome
pnpm validate <file-or-folder>   # check definitions from the command line
pnpm validate --source lite [--checkout <tamma-brain>] <pack-file-or-folder>   # Lite packs, in a flows checkout or not
pnpm validate --source brain --checkout <tamma> --flows <flows-folder>   # Brain flows
pnpm dev           # the editor in a browser, on an in-memory checkout with the sample flows
pnpm e2e           # Playwright against the Vite build (in-memory host); E2E_PORT for another port
pnpm screenshots   # full-window screenshots into docs/screenshots
pnpm app           # the Tauri app (needs Rust; see below)
```

⌘B hides the sidebar and ⇧⌘B the inspector (Ctrl+B and Ctrl+Shift+B on Windows), to give the graph
and the JSON the room.

**Actions** in the sidebar lists what the chosen source can do, with a search: what each action does,
when it asks first, what it takes, and which flows use it. See [Actions](docs/DESIGN.md#actions).

The app is light or dark: as the system, or as picked at the top right of the sidebar, which it
remembers. See [Light and dark](docs/DESIGN.md#light-and-dark).

The **Run** tab beside the inspector runs the open flow, unsaved edits included: a dry run, a sandbox
run or a replay of a recorded run, with breakpoints and steps. It needs a runner: the one built in
the source's checkout, or a program you choose.

- **Lite** uses `tamma-brain-flows` of the release the flows name in `flows.json`. The editor
  downloads it from GitHub the first time, and keeps it, so later runs work offline. The Node it
  runs on comes with the editor on macOS and Windows, pinned in `apps/flow-editor/lite-runner.json`.
  Nothing needs installing. It runs on this computer only. An older release that has no `wrangler/`
  of its own gets its wrangler through npm before its first run, once, and the tab shows how far that
  has come. It is the only runner Lite's flows run with: when the flows name none, the tab says so
  and runs nothing. To pin another Node: `node apps/flow-editor/scripts/lite-runner.ts node
  <version>`.
- **Desktop's** runs a dry run against a project you pick, and a sandbox run in a new empty folder.
  It is being built (tamma-desktop#963), and until then the tab says there is none.

To work on the tab, `pnpm dev` has a **simulated** runner for Desktop, and so does the app in a
development build:

```sh
FLOW_EDITOR_SIMULATED_RUNNER=1 pnpm app
```

No step really runs there: every outcome is made up, and the tab says so. See
[Running flows](docs/DESIGN.md#running-flows).

This repo is public and Tamma's flows are private: fixtures, tests, documents and screenshots use
made-up flows only.

The app is `apps/flow-editor`: a Tauri 2 shell around the React views in `packages/ui`. The views
reach the machine only through a `Host`: the app gives the Tauri one (Rust commands in
`apps/flow-editor/src-tauri`), and tests, Playwright and `pnpm dev` give the in-memory one. The
host owns each source's checkout: the views name a definition by source, id and version, never by
path, and every read and write stays inside the checkout (symlinks and junctions that lead out are
refused). Changing a checkout checks the folder first, and the paths are kept in the app config
folder. The page may call only the app's own commands (an app manifest in `build.rs`
and `capabilities/default.json`).

There are two kinds of folder to choose, both in **Settings** (the gear in the sidebar, or
⌘/Ctrl+,), with the engine flows are checked for and the colours:

- **Flows**, once for every source: the repository with a `flows.json`, where the definitions are.
  At the first start, the window has one button to choose it.
- **One for each product** (`tamma-desktop`, `tamma-brain`, `tamma`), only for its schema, catalog and
  runner. Without one, the bundled copies are used; Settings names those the open flow is checked
  by. The sidebar says in a word when a folder is missing or cannot be read.

The window shows one message at a time above the work, the most serious first; the others head the
problems list. Problems have plain names; the code of each, which the command line prints, is under
**Details**. The names are one table for every source, `ISSUE_WORDS` in `packages/core/src/words.ts`.

A version that is on the checkout's `origin/main` is published, and never changes: the app shows it
read-only and offers **New version**, with the smallest version its changes allow. When git cannot
say what is published, the app says so and asks before each save over an existing file. It reads
what git fetched last; it does not fetch. See [docs/DESIGN.md](docs/DESIGN.md#the-flows-checkout).

The **Versions** tab has the history of the open flow, a comparison of any two versions as a graph or
as text, going back to an old one as a new version, who calls the flow, and which product releases
can run each version. `pnpm dev` with `?seed=versions` opens made-up flows that have a history.
See [docs/DESIGN.md](docs/DESIGN.md#versions).

**Publish** opens a pull request in the flows repository with the open version, and later shows where
it is in use. It runs that repository's checks first, then shows all that it would send and asks.
It needs git, the GitHub CLI (`gh`, signed in), Python 3.10 or newer and Node; also Rust for Lite
and the .NET SDK for Brain. It asks GitHub for the products itself, so it needs no checkout of them.
Brain flows are on hold for now. See
[docs/DESIGN.md](docs/DESIGN.md#publish).

Definitions are checked against the schemas and the action catalog of the product checkout, read by
fixed name. A file the checkout does not have is replaced by the bundled copy, and
a banner names it. A file that is there but cannot be used is an error, in a banner and on every
flow, until it is fixed. `pnpm validate` uses the bundled copies, unless `--checkout` names a checkout
of the product; for Desktop it says so in its report.

The app's CSP has no `unsafe-eval`, so schemas are interpreted (`@cfworker/json-schema`, MIT), not
compiled: `checkSchema` in `packages/core`. Ajv is only the tests' reference: the issues must be
the ones it gives, for every fixture and for malformed documents. The end-to-end tests run against
the build served with the app's CSP.

Rust builds here use

```sh
export CARGO_TARGET_DIR=/Volumes/Big/cargo-build/flow-editor/target
export CARGO_BUILD_BUILD_DIR=/Volumes/Big/cargo-build/flow-editor/build
export CARGO_BUILD_JOBS=6
```
