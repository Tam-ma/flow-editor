# Tamma Flow Editor

An owner-only desktop app (macOS and Windows) for editing and testing every Tamma flow:

| Source      | What it edits                                       | Lives in                         | Runs against                                                                 | Publishes to            |
| ----------- | --------------------------------------------------- | -------------------------------- | ---------------------------------------------------------------------------- | ----------------------- |
| **Desktop** | Tamma Desktop's local flows (shared and not shared) | `Tam-ma/tamma-desktop`           | Desktop's headless runner (#963): dry run, sandbox, replay                   | a PR in `tamma-desktop` |
| **Lite**    | Lite tier playbooks (pack JSON)                     | `Tam-ma/tamma-brain`             | tamma-brain's offline workerd test path (never Cloudflare)                   | a PR in `tamma-brain`   |
| **Brain**   | Full-mode Elsa workflows (Desktop pool)             | `Tam-ma/tamma` `apps/tamma-elsa` | a local Elsa engine, in-memory or SQLite store, no Docker (never live cells) | a PR in `tamma`         |

It is not part of Tamma: it is not shipped in any Tamma product and users never see it.

One window shows the three sources as sections, each pointed at its own checkout. Each source
gets the full set of tools: a graph view and a JSON view kept in sync, live validation, dry,
sandbox and replay runs with step-through, versions and diffs, and publish as a pull request.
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
- **macOS** (`tamma-flow-editor-macos`, Apple silicon and Intel): unzip, open the `.dmg`, and drag
  the app to Applications. Open it once, then allow it in **System Settings > Privacy & Security**
  with **Open Anyway**.

## Work on it

Node 22 or later and pnpm 10.

```sh
pnpm install
pnpm test          # vitest
pnpm typecheck     # tsc
pnpm lint          # biome
pnpm validate <file-or-folder>   # check definitions from the command line
pnpm validate --source lite [--checkout <tamma-brain>] <pack-file-or-folder>   # Lite packs
pnpm dev           # the editor in a browser, on an in-memory checkout with the sample flows
pnpm e2e           # Playwright against the Vite build (in-memory host)
pnpm screenshots   # full-window screenshots into docs/screenshots/pr2
pnpm gen:validators  # recompile the JSON Schemas after changing one (or the action catalog)
pnpm app           # the Tauri app (needs Rust; see below)
```

The app is `apps/flow-editor`: a Tauri 2 shell around the React views in `packages/ui`. The views
reach the machine only through a `Host`: the app gives the Tauri one (Rust commands in
`apps/flow-editor/src-tauri`), and tests, Playwright and `pnpm dev` give the in-memory one. The
host owns each source's checkout: the views name a definition by source, id and version, never by
path, and every read and write stays inside the checkout (symlinks and junctions that lead out are
refused). Changing the checkout checks the folder first. Each source's checkout path is kept in the
app config folder. The page may call only the app's own commands (an app manifest in `build.rs`
and `capabilities/default.json`).

The app's CSP has no `unsafe-eval`, so nothing compiles code at run time: every JSON Schema the app
checks (the definition schemas, each action's inputs, the parameter types) is compiled ahead of
time into `packages/*/src/generated/validators.ts` by `pnpm gen:validators`. A test and CI fail
while that output is stale. The end-to-end tests run against the build served with the app's CSP.

Rust builds here use

```sh
export CARGO_TARGET_DIR=/Volumes/Big/cargo-build/flow-editor/target
export CARGO_BUILD_BUILD_DIR=/Volumes/Big/cargo-build/flow-editor/build
export CARGO_BUILD_JOBS=6
```
