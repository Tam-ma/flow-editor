# Tamma Flow Editor

An owner-only desktop app (macOS and Windows) for editing and testing every Tamma flow:

| Source      | What it edits                                       | Product                          | Runs against                                                                 | Publishes to            |
| ----------- | --------------------------------------------------- | -------------------------------- | ---------------------------------------------------------------------------- | ----------------------- |
| **Desktop** | Tamma Desktop's local flows (shared and not shared) | `Tam-ma/tamma-desktop`           | Desktop's headless runner (#963): dry run, sandbox, replay                   | a PR in the flows repo  |
| **Lite**    | Lite tier playbooks (pack JSON)                     | `Tam-ma/tamma-brain`             | tamma-brain's offline workerd test path (never Cloudflare)                   | a PR in the flows repo  |
| **Brain**   | Full-mode Elsa workflows (Desktop pool)             | `Tam-ma/tamma` `apps/tamma-elsa` | Tamma's headless runner, in memory, no Docker (never live cells)             | a PR in the flows repo  |

It is not part of Tamma: it is not shipped in any Tamma product and users never see it.

All definitions now live in the flows repository. The **Product** column names the product whose
runner and schemas the editor uses for that source.

One window shows the three sources as sections. Each source gets a graph view and a JSON view kept in
sync, live validation, and versions and diffs. Runs (dry, sandbox and replay, with step-through) and
publishing as a pull request come to one source at a time, and Brain has neither yet.
Across sources: a tier view (a job's Local, Lite and Full versions side by side), search, and
where-used.

Design and plan: [docs/DESIGN.md](docs/DESIGN.md).

## Install it

Download the newest release from
[github.com/Tam-ma/flow-editor/releases/latest](https://github.com/Tam-ma/flow-editor/releases/latest):

- **Windows** (x64): `TammaFlowEditor-windows-x64-setup.exe`. It installs for you only and needs no
  administrator; it asks whether to make Start menu and desktop shortcuts.
- **macOS**, one for each kind of Mac: `TammaFlowEditor-macos-arm64.dmg` for Apple silicon (M1 and
  later), `TammaFlowEditor-macos-x64.dmg` for Intel. Not sure? Apple menu › **About This Mac**: a
  "Chip" line is Apple silicon, a "Processor" line is Intel. Open it and drag the editor onto
  Applications. Each Mac's updates stay its own kind.

After that the editor updates itself: it looks for a new release when it starts and every 4 hours,
and says **Version X is ready · Restart to update**. It never restarts over unsaved changes, a run
or a publish: it waits, and says why. **Settings › About** (the cog at the top of the sidebar) has
the version and **Check for updates**.

### The warning the first time

The installers are not signed by Apple or by a publisher Windows knows, so the first time, each
system warns. That is expected. Updates install without the warning.

- **Windows** shows a blue box, **Windows protected your PC**: "Microsoft Defender SmartScreen
  prevented an unrecognized app from starting." Choose **More info**, then **Run anyway**. The
  publisher shows as Unknown publisher.
- **macOS** says **"Tamma Flow Editor" Not Opened**: "Apple could not verify "Tamma Flow Editor" is
  free of malware that may harm your Mac or compromise your privacy." Choose **Done**. Then open
  **System Settings › Privacy & Security**, scroll to the note that the editor was blocked, choose
  **Open Anyway**, and confirm with your password or Touch ID.

The first time the editor opens, it says the same, once.

### Releases

A release is made by the `release` workflow from a tag `v<major>.<minor>.<patch>` that is the version
in `tauri.conf.json`, `Cargo.toml` and `apps/flow-editor/package.json`; only a pushed tag releases.
It builds the installers and signs the updates with the flow editor's own updater key, secrets of
the `release` environment (`TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`)
that only a tag's build jobs get. It writes `latest.json` and `SHA256SUMS.txt`, checks every
update's signature against the key the editor trusts, uploads all to a draft, checks the draft's
files again, and publishes it; it is Latest only when no newer release is. Its notes are
`apps/flow-editor/release-notes/<tag>.md`, or the titles of the commits since the last release when
there is no such file. It never touches a
release it did not make. On a pull request that changes it, it does all but publish, with a
throwaway key made in the run.

The `installers` workflow still builds all three installers (Apple silicon Mac, Intel Mac, and
Windows) on every push, as artifacts of the run, to try a change before it is released.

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

This repository is public. Tamma's flows live in the public repository Tam-ma/flows, their only
home, and no real flow is copied here: fixtures, tests, documents and screenshots use made-up flows
only.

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

**Publish** opens a pull request in the flows repository with the open version. It runs that
repository's checks first, then shows all that it would send and asks. For a version that is
published already it shows where that is in use. For now only Lite flows can be published: those of
Desktop (`shared` and `local`) and of Brain are on hold. It needs git, Python 3.10 or newer and
Node; also Rust for Lite and the .NET SDK for Brain. From the app's own copy of the flows it signs
in to GitHub as the app does: with the app's own sign-in it needs no `gh` (the GitHub CLI), with
that of `gh` it does. From a developer checkout it always needs `gh`, signed in. So does looking
where a published version is in use. It asks GitHub for the products itself, so it needs no checkout
of them. See [docs/DESIGN.md](docs/DESIGN.md#publish).

**Publish** asks one model for a review, and sends nothing without one. It opens the pull request
and does not merge it: people do that, once all three reviews and the checks have passed. The review
is of one commit, which the pull request names; when GitHub opened it with another one, the app says
so. After that the app does nothing more: it never merges or closes a pull request, and never
removes a branch. When it isn't known whether a pull request was opened, it keeps a note on this
computer with a link to GitHub. What a review found that must be fixed is remembered only while the
editor is open, whichever folder is open in it: the app says so before it is closed, and a publish
after that needs a new review. [AGENTS.md](AGENTS.md) holds the rule.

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
export CARGO_TARGET_DIR="<a folder outside the checkout>/target"
export CARGO_BUILD_BUILD_DIR="<a folder outside the checkout>/build"
export CARGO_BUILD_JOBS=6
```
