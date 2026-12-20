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

## Work on it

Node 22 or later and pnpm 10.

```sh
pnpm install
pnpm test          # vitest
pnpm typecheck     # tsc
pnpm lint          # biome
pnpm validate <file-or-folder>   # check definitions from the command line
pnpm validate --source lite [--checkout <tamma-brain>] <pack-file-or-folder>   # Lite packs
```
