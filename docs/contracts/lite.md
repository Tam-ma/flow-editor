# Lite source contract (tamma-brain)

From the tamma-brain orchestrator, 2026-12-20. Its PRs, in order:

- **P1, schema and catalog:** https://github.com/Tam-ma/tamma-brain/pull/48, merged as `1d6d3b5`.
- **P2, versioning:** https://github.com/Tam-ma/tamma-brain/pull/49, merged as `f6c1de1`.
- **P3, gateway and engine requirements:** https://github.com/Tam-ma/tamma-brain/pull/50, merged
  as `233f0da`.
- **P4, offline workerd runner:** https://github.com/Tam-ma/tamma-brain/pull/51, merged as
  `6388e1f`. The editor downloads the release the flows name (`flows.json`'s `tooling`) and keeps
  it; the installers bring only its Node. CI runs `flow-runner-bdf546f`
  (tamma-brain #109, #126, #129 and #130: every answer Lite keeps for the person sent with
  `answered_by: user`, archives bringing their own wrangler since `db3f458`), and the older
  `flow-runner-8caf437`, on macOS and Windows. Before that
  the editor's runs were tested with `7aa3167`
  (https://github.com/Tam-ma/tamma-brain/pull/58: `run --packs`, gateway 0.3.0).
- **Checks on a plain folder of packs:** https://github.com/Tam-ma/tamma-brain/pull/55, merged as
  `232bfe4`.

tamma-brain's own description is `docs/FLOWS.md`. The editor's pinned schema and catalog come
from `232bfe4`, and that commit's binary gave the answers in the agreement fixtures (see
`packages/source-lite/contract/README.md`). Neither file has changed since P3.

This repository is public and holds no real playbook. This file describes the format; its
examples use `sample-pack`, which was written for the tests.

## Files

- **Schema:** `schemas/flows/v1/lite-pack.schema.json` (draft-07, generated with schemars). The
  staleness check is `cargo run -p tamma-brain-flows -- export --check`.
- **Catalog:** `schemas/flows/v1/lite-catalog.json`.
- **Definitions:** one file per published version, never edited or removed. In the flows
  repository, `<folder>/<pack_id>/<version>.json` (see [A plain folder](#a-plain-folder-of-packs-merged)).
  In tamma-brain's own folder, `crates/tamma-brain-core/packs/<pack_id>/pack-<version>.json` (a
  pack's first version may be `pack.json`).
- **Bundles:** `deploy/lite/r2/packs/<pack_id>/<version>/bundle.json`, the record of what shipped
  from this repository. `validate` reports `bundle-source` for a source pack that differs from
  its bundle, and `versions` reports `bundle-mutated` and `bundle-removed`. Both go away with the
  move to the flows repository (see [Publish](#callers-and-publish)).
- **Release manifests:** `deploy/lite/releases/<gateway version>.json`, one for each gateway
  version. See [Requirements and releases](#requirements-and-releases-p3-merged).

## Catalog: how it differs from Desktop

- **Actions:** `actions[]` are the calls the client executes (`provider_turn`, `verify_gate`,
  `git_action`, `mcp_tool`), each `{id, title, description, mutating, inputs, roles}`. There is
  no `level`.
- **Outcomes belong to stage kinds**, in
  `stage_kinds[] {id, min_protocol, outcomes[] {outcome, route|fixed, meaning}}`:
  - `work` and `verify`: pass, fail, revise, blocked, exhausted;
  - `review`: the same, plus review_approval_unknown;
  - `fanout`: pass, fail, depth_limit;
  - `deliver`: pass, fail, needs_approval, denied, checks_failed, exhausted, blocked (escalates).
- **Floors are bounds** the compiler enforces, not tighten-only parameters:
  `floors[] {path, min|max|min_items|max_items|min_chars|max_chars|min_bytes|max_bytes, chars?, zero?: "unbounded"}`.
  The one per-call bound is `provider_turn.max_turns` (1..500), with at most 64 tools.
- **Engine table:** whole numbers, for example
  `{"stage_kind:deliver": 1, "field:StageDef.on_denied": 1, "call:git_action": 1, "template_var:issue.title": 1}`.
  - The baseline is engine 1 and the current one is 3.
  - Engine 2 added `field:WorkflowDef.changelog`, `field:SpawnDef.version` and the event fields
    `flow_id`, `flow_version` and `pack_version`.
  - Engine 3 added `field:WorkflowDef.requires`, with `field:RequiresDef.engine` and
    `field:RequiresDef.gateway`.
  - The editor refuses a feature newer than the engine the flow is checked against
    (`needs-newer-engine`): the current one, or the one chosen.
- **Also in the catalog:** `targets`, `delivery_actions`, `roles`, `tiers`, `document_kinds`,
  `template_vars`, `run_outcomes`, `halt_codes`, `event_kinds`.

## Versions (P2, merged)

- **SemVer.** Pack and workflow versions are `major.minor.patch[-pre]`, compared by SemVer
  pre-release precedence. The compiler refuses any other version. Desktop still forbids
  pre-releases, so core `parseVersion` stays strict, and Lite parses its own versions
  (`parseLiteVersion`).
- **Runs pin their version.** A run token pins `pack_id@version` and the workflow version, and
  a run finishes on the version it started on.
- **Changelog.** `workflows[].changelog` is required on each changed workflow version.
- **Spawn ranges.** In a new pack version, every `spawn[].version` is a range: `^1.2`, `~1.2`,
  `=1.2.3` or `1.2.3`. It is resolved within the parent's pack, and the child in the pack must
  satisfy it. A pre-release satisfies only an exact range.
- **Required bump**, from `tamma-brain-flows versions --base origin/main [--json]`:
  - **Major:**
    - a stage removed, or a stage's kind or role changed;
    - the entry changed, `min_protocol` raised, or `child_only` set;
    - a way to end removed, or a child no longer spawned;
    - a stricter receipt rule: a new required document, `tests_pass` or `lint_pass`, or a
      dropped `document_aliases` entry.
  - **Minor:**
    - a stage added, or a stage calling a new action;
    - `min_protocol` lowered, or `child_only` cleared;
    - a new way to end, or a new child spawned;
    - a looser receipt rule.
  - **Patch:** any other change to behaviour or wording.
  - "Ways to end" follow the engine's routing: `on_exhausted` never ends a run.
  - Each workflow is compared with its newest earlier version anywhere in the pack's history,
    not only the previous pack. A workflow that was dropped and brought back continues its
    version line.
  - A pack's bump is at least the largest bump among its workflows. A removed workflow is major;
    changed pack settings are patch. A pack with no change gets no new version.
- **Finding codes** of `versions`:
  - `removed`, `mutated`, `duplicate`, `workflow-version-reused`, `not-semver`, `compile`;
  - `older-than-published`, `range-missing`, `changelog-missing`, `needless-bump`,
    `bump-too-small`;
  - `bundle-removed`, `bundle-mutated`;
  - `requires-missing`, `requires-too-low`;
  - `release-mutated`, `release-removed`, `release-unexpected`.
  - A finding is `{code, pack, workflow?, message}`. A pack-level `needless-bump` has no
    `workflow`. A bundle finding's `pack` is the bundle's path, and a
    `release-*` finding's is the manifest's path.
- **Rollback:** `tamma-brain-flows rollback --pack <id> --to <version> --note <text> [--write]`
  publishes the old content again under a new version, because the newest version is always the
  active one. It does five things:
  - moves each changed workflow from its newest version in history by the bump it needs;
  - pins every spawn to `^<child version>`;
  - picks the smallest pack bump that `versions` accepts;
  - writes the `requires` each moved workflow needs;
  - errors when its result would break a rule.

## Requirements and releases (P3, merged)

A playbook version declares the oldest engine and gateway that can run it:

```json
"requires": {"engine": ">=3", "gateway": ">=0.2.0"}
```

- **Shape.** Both keys are required, and each is a minimum: `>=N` and `>=major.minor.patch[-pre]`.
  The compiler refuses anything else. `null` counts as leaving it out.
- **Who declares it.** Each playbook version that is new on the branch (`requires-missing`).
  A published `<workflow_id>@<version>` stays as it is, whatever pack it is in.
- **The minimum engine** is the newest one that added a feature the playbook uses. Declaring
  `requires` is an engine 3 feature itself, so a new version needs at least engine 3.
- **The minimum gateway** is the oldest released one that has that engine, or the declared engine
  when that is higher. Anything lower is refused (`requires-too-low`), and the message says what
  to write.
- **A pack that needs more than the gateway has** is refused before anything else in it is read:
  `WORKFLOW.NEEDS_GATEWAY`, "needs gateway ≥ X", with `needs_gateway` in the error. Runs pinned to
  it wait for the upgrade.

**Release manifests** (`tamma.lite-release.v1`) say what each gateway version has:

```json
{"schema": "tamma.lite-release.v1", "gateway": "0.2.0", "engine": 3, "note": "…",
 "packs": [{"pack_id": "sample-pack", "version": "1.1.1", "playbooks": [
   {"flow_id": "paper-plane", "flow_version": "1.1.1",
    "requires": {"engine": ">=2", "gateway": ">=0.2.0"}}]}]}
```

- `requires` is as declared. For versions from before the field, it is worked out.
- `packs` is what the build holds.
- The gateway a build has is the version of its workspace, whether or not its manifest is there.
- A manifest on `main` never changes or goes (`release-mutated`, `release-removed`). A change can
  add only this build's, newer than every released one and with no older engine
  (`release-unexpected`).
- `tamma-brain-flows release [--check]` writes or checks this build's.

## A plain folder of packs (merged)

`tamma-brain-flows` checks packs outside tamma-brain, with no checkout of it: the schema, the
engine's features and the gateway releases are built into the program.

```sh
tamma-brain-flows validate --packs <flows>/lite [--json]
tamma-brain-flows versions --packs <flows>/lite --base <rev> [--first] [--json]
tamma-brain-flows rollback --packs <flows>/lite --pack <id> --to <version> --note <text> [--write]
```

- **Layout:** `<folder>/<pack_id>/<version>.json`. `validate` reports a pack that is elsewhere with
  the code `path`; `versions` and `rollback` fail on one.
- **Nothing else in a pack's folder**, not even `.DS_Store`, and no link anywhere in it. Nor may a
  `.json` file be beside the packs' folders, or the folder itself be a link. Each of these stops the
  command at once: exit code 1, a message, and no JSON. Other files and hidden folders beside the
  packs' folders are ignored.
  - A later tamma-brain skips the files that Finder and Explorer make by themselves: `.DS_Store`,
    `._*`, `Thumbs.db` and `desktop.ini`, in any case. The editor does not report those. A folder of
    such a name is still out of place.
- **`--base`** is a revision of the repository the folder is in. When it has no packs in that folder,
  `versions` fails, because a renamed folder would lose its history. `--first` is for the first
  packs, and fails when the base has some.
- **`--packs` goes with neither `--root` nor file names** (exit code 2).
- In the JSON, files are named from the folder (`sample-pack/1.0.0.json`).

## Run events (for the runner work)

- `schemas/v1/run_events_response.json` now lists optional `flow_id`, `flow_version` and
  `pack_version` on run events. They are strings or null.
  - `flow_id` is the workflow id.
  - `flow_version` is the workflow's `major.minor.patch`.
  - `pack_version` is `pack_id@version`.
- Pack-engine runs set them on every event (engine 2). Older events have none, so the run view
  must accept events without them.
- A child's `run.started` carries the child's own flow.

## Runner (P4, merged)

From `docs/FLOW-RUNNER.md` at the pinned commit (`8caf437` when this was written), and from what the runner of `232bfe4` wrote for the made-up
`sample-pack` (`packages/runner/fixtures/lite`), which is of the same format. The editor starts it in
`apps/flow-editor/src-tauri/src/runner/lite.rs` and reads it in `packages/runner/src/clients/lite.ts`.

**What it is.** `tamma-brain-flows run` runs a playbook from start to finish on the real Lite
Worker in local workerd. It needs no app, account or network, and it never deploys. It carries
out no action: it answers each request with a stub, a scripted receipt or a recorded one. It runs
on macOS 13.5, Windows 11 and Linux (glibc 2.35) or later, and needs Node 22.12 or later, for
wrangler. Each release `flow-runner-<commit>` has one archive per system, with the program, the
Worker it starts and `COMMIT`, and `SHA256SUMS`. From `db3f458` each archive also brings `wrangler/`
(wrangler with that system's workerd and esbuild), and `--node <path>` runs it on that Node with no
network; it cannot be combined with `--wrangler`. The Worker must be built first: a missing one, one of
another version, or one older than its source is refused (exit code 2). wrangler gets an empty home
folder and only the variables it needs, so no Cloudflare login reaches it; `--wrangler` names a
program that is trusted.

```sh
tamma-brain-flows run dry-run --definition sample-pack@1.1.1 --workflow paper-plane
tamma-brain-flows run sandbox --definition my-pack.json --receipts receipts.json
tamma-brain-flows run replay  --events recorded.jsonl --definition my-pack.json
```

- **Modes:** `dry-run` passes every step. `sandbox` follows the receipts file, then stubs.
  `replay` follows the recording, then stubs, and reports the differences.
- **Options:**
  - `--definition`: a pack file, or `pack_id@version`, which is looked for in the folder given with
    `--packs`. The editor always gives a file. For `replay` the default is the version the recording
    was pinned to.
  - `--workflow`: needed when the pack has more than one that can start.
  - `--engine N`: a pack that declares or uses more is refused, with `WORKFLOW.NEEDS_GATEWAY` and
    `needs_engine` and `needs_gateway`. It does not bring back how an older engine behaved.
  - `--break <stage>` (or `playbook/stage`, repeatable), `--step`, `--control`.
  - `--issue <file>`, `--max-steps N` (the run is cancelled after N stages, 500), `--worker <dir>`, `--wrangler <command>`, `--node <path>` (from `db3f458`),
    `--root <dir>`.
  - One its command does not use is refused, and so is one given twice, except `--break`.
- **Exit codes:** 0 the run ended, whatever its outcome, or a replay found no difference; 1 the
  replay differs; 2 it could not run, and the last line is `error`; 3 aborted.
- **Output:** one JSON object per line. Each has `schema` (`tamma.flow-runner.v1`), `engine`,
  `type` and, except `error`, `flow_id` and `flow_version`. Lines about a run have `run_id`, and a
  child's have `parent_run_id`. Skip fields and types you do not know. Run tokens are never written.

| `type`               | Fields                                                                                                      |
| -------------------- | ----------------------------------------------------------------------------------------------------------- |
| `run.started`        | `mode`, `title`, `pack_version`, `gateway`, `requires`                                                      |
| `stage.started`      | `stage_id`, `title`, `kind`, `visit`, `inputs` (for a fan-out, `await_all` and `children`)                                                              |
| `stage.paused`       | `stage_id`, `reason` (`breakpoint` or `step`)                                                               |
| `stage.finished`     | `stage_id`, `visit`, `outcome`, `source`, `receipt` or `children`, `decision`, `next_stage`                 |
| `wait.started`       | `stage_id`, `wait` (the gateway's question, with its `options`)                                             |
| `wait.answered`      | `stage_id`, `choice`, `answer`, `source`, `decision`, `next_stage`                                          |
| `engine.event`       | `event`: the gateway's own run event, unchanged                                                             |
| `control.rejected`   | `line`: a control line it did not understand                                                                |
| `run.finished`       | `outcome`, `reason_code`, `steps`, and for the root run `unused_receipts`                                   |
| `replay.difference`  | `only_in` (`recorded` or `replayed`), `seq`, `event`, `run` (0 is the root)                                 |
| `replay.finished`    | `differences`, `recorded` and `replayed`, below                                        |
| `error`              | `code`, `message`, and `needs_engine` and `needs_gateway` when the pack is too new                          |

- **`source`:** `stub`, `scripted`, `recorded`, `children`, `control` (an order) or `limit`
  (`--max-steps`). **`decision`:** `execute`, `spawn_sub_workflows`, `await_human`, `complete`,
  `escalate` or `halt`.
- **`outcome` of a stage:** `pass`, `fail`, `revise`, `blocked`, `review_approval_unknown`,
  `needs_approval`, `denied`, `checks_failed`, `exhausted`, `cancel` (this run) or `abort` (the
  whole run).
- **Error codes:** the gateway's own (such as `WORKFLOW.NEEDS_GATEWAY`), or `RUNNER.USAGE`,
  `RUNNER.INVALID_DEFINITION`, `RUNNER.GATEWAY`, `RUNNER.MAX_STEPS` and `RUNNER.OUTPUT`.
- **Control (stdin), one order per line:** `resume`, `step`, `breakpoints a,b` (none clears them,
  and the run stays paused), `pause` (before the next stage) and `abort`. Orders are kept and
  carried out in order, each `resume` or `step` ending one pause, also one that has not begun yet;
  only `abort` goes ahead, at the next stage. If stdin closes during a pause, the run is aborted.
  Nothing of it is read while the gateway starts. In review at tamma-brain: with `--control`,
  `--step` or `--break` it is, and `abort` or the end of stdin then stops the gateway and ends with
  code 3, without a line. The editor is ready for that, and always gives `--control`.
  A pause longer than the playbook's `step_ttl_ms` lets the step expire.
- **Receipts file (`tamma.flow-receipts.v1`):** `stages` maps a stage id, or `playbook/stage`, to
  a list with one entry for each visit: `{"outcome": …}` or a whole `{"receipt": …}`. `waits` maps
  a stage to the answers to its questions, `{"choice": …, "answer": …}`. Lite refuses some
  answers given with `answered_by: auto` (`400 bad_request`, `approval_requires_user`; nothing is
  recorded and the wait stays open): from `e4a2f4a`, approving an action approval; from `e637cd8`,
  also `abort`, `deny` on an action approval, `approve` on `review_approval_unknown`,
  `use_fallback`, `reverify`, `retry` at `retries_exhausted` or `loop_budget_exhausted`, and
  `repair` at `done_checks_failed`; from `bdf546f`, also routes that retry past `max_retries` or
  send a run back once `loop_count >= max_loops`, a route that ends the run (`halt`, or an escalate
  that ends it), and completing with open findings. The runner checks each answer up front with the
  engine's `auto_may_answer` (at zero loop count, retry count, and depth), sending refused choices
  as `answered_by: user` and others as `auto`; if Lite still refuses an `auto` answer (for example
  when actual budgets or child depth are exceeded), the runner resends once as `user` and logs
  `wait.answered_as_user`. From `bdf546f`, an `auto` retry or
  resume on a wait not raised by a spent limit counts as a failed attempt, and at `max_retries`
  Lite answers with the person's `retries_exhausted` wait. Replay leaves `answered_by` out of its
  comparison, so older recordings still replay without differences. A stage, outcome or field
  that cannot apply is an error. `exhausted` is only for a stage that retries and has an
  `on_exhausted` to go to; a fan-out takes only `cancel` and `abort`.
- **Replay** takes this runner's output, which holds the receipts, or the gateway's run events for
  one whole run, from `run.started` on (seq 1, none missing, all of one version). Either may be one
  for each line or an array, and the events also the gateway's answer, `{"events": […]}`. From
  events alone the answers are worked out, and a step
  that could have gone more than one way is in `recorded.unsure`. `recorded` and `replayed` have
  `pack_version` and `outcome`; `recorded` also `complete`, `receipts` and `unsure`. Stage outcomes
  are compared too when the recording has them, as `{"kind": "stage.outcome", …}`. `run` counts the
  runs in the order they started, and `seq` is the engine event it is, or that came last before the
  outcome: together with the stage they name the visit.

**Seen in its output, and easy to get wrong:**

- A line names the playbook alone (`flow_id`), with the playbook's own version. The pack is only in
  `pack_version` of `run.started`, as `pack@version`.
- An aborted run ends with `run.finished`, outcome `halted` and reason `cancelled`, and exit code 3.
- `error` may come after `run.finished` (`--max-steps`), and then says why the code is 2.
- `unused_receipts` is a list of `{kind, key, count}`. After an abort it is only what the run did not
  reach.
- `sandbox` refuses to start without `--receipts`, also when there are none to give.
- `--break` takes its stage as the next argument. Orders are read only with `--control`.
- A step aborted between two stages gives a `stage.finished` for one that never ran.
- It starts in 4 to 7 seconds, and is gone less than a second after its end, also when it is killed.

**Different from what was planned:** `flow.resolved` and `replay.diff` are gone
(`replay.difference` and `replay.finished` instead), the `wait.*`, `control.rejected` and `error`
types are new, and `pack_version` is on `run.started`, not on every line.

## Callers and publish

- Lite never refers to Desktop shared flows. Its only flow references are
  `spawn[].workflow_id` (and its version range), within one pack.
- **Before a PR:** run these in order:
  1. `tamma-brain-flows validate --packs <flows>/lite`;
  2. `tamma-brain-flows versions --packs <flows>/lite --base origin/main`.

  For packs in tamma-brain's own folder: the same without `--packs`, and
  `cargo test -p tamma-brain-flows`.
- **Publish** is a pull request in Tamma's internal flows repository with the new version of the
  pack. Merging it ships the pack; there is no other step. The newest version is always the active
  one, and a rollback is a new version with the old content.
- The editor runs tamma-brain's commands in one place, `packages/cli/src/tamma.ts`.

## What the Lite adapter maps (`packages/source-lite`)

- **Addressing:** the document is the pack file. Each workflow is one graph, and the flow id is
  `<pack_id>/<workflow_id>`.
- **Graph:** stages become steps, and each stage's routes become outcome routes. `goto` goes to a
  stage; `retry` loops to the same stage; `complete`, `escalate` and `halt` end the flow, with
  the target kept on the route. Stage cycles are allowed, as the engine runs "work until done".
- **Catalog:**
  - Each stage kind becomes an action at level 0, carrying that kind's outcomes.
  - The catalog bounds become floors, using the item, character and byte bounds added to the
    core `Floor`.
  - The engine table becomes the core engine model.
- **Checks:** every compiler rule the editor can see is mirrored. Tests pin tamma-brain's own
  answers for each case: `fixtures/agreement/` holds them, generated by the real binary at the
  pinned commit. Examples:
  - unreachable stages, a `goto` to a missing stage, and no way to complete;
  - a recursive spawn without `on_depth_limit`, and spawn depth;
  - bounds, and which outcomes each stage kind routes;
  - a stage with only a `template_file`: the packer fills it in, so a source pack must have
    `template`;
  - the engine.
- **The whole pack is checked against the schema**, so an entry that is no workflow (`null`, for
  example) is reported although no graph shows it.
- **Edits:** the core `SourceEditor` for one workflow, as pure functions on the pack. A write
  changes only the values edited and keeps every other number and character as it was. It can add,
  remove, move and rename stages, set stage and workflow fields, route an outcome, and duplicate
  a workflow.
- **Requirements:**
  - `requires-missing` and `requires-too-low`, with tamma-brain's wording, as `engine-too-low`
    issues. When the checkout's own gateway version cannot be read, the minimum cannot be worked
    out, and that is an error too (`requires-unverified`, the editor's own). A version is held to `requires-missing` only when what was published is known.
  - The editor capability reads both values next to their computed minimums
    (`SourceEditor.requirements`) and sets them with `setField`. Setting the first value fills in
    the other at its minimum, because the format needs both.
  - The features are found by following the checkout's own pack schema, as tamma-brain does.
- **Releases:** `readLiteReleases` reads the manifests of a checkout. Which gateway runs which
  version is worked out from the version's `requires` and each manifest's gateway and engine, never
  from its `packs`: packs live in the flows repository, so new manifests list none.
- **Versions:** `checkPackSet` checks a set of packs against the published ones, as `versions`
  does: `mutated`, `duplicate`, `workflow-version-reused`, `not-semver`, and the rules for new
  versions. It compares documents as the Rust does (1 is not 1.0, and whole numbers keep 64 bits).
  Without published packs, it checks each version against the earlier ones it was given.
- **Place:** a pack in the flows checkout that is not at `<pack_id>/<version>.json` is
  `path-mismatch`, tamma-brain's `path`. A pack in tamma-brain's own folder, or in a file of its
  own, is held to no place. `readPackFolder` lists a folder's packs and whatever must not be there.
- **Authority:** `flow-editor validate --source lite --checkout <tamma-brain>` also runs
  `validate`, `versions --base` and `release --check` from that checkout and reports their findings
  next to the editor's own. For packs in a flows checkout it runs the first two with `--packs`, and
  the third, which is about tamma-brain's own build, not at all. A manifest that is not this build's is `release-stale`, the editor's
  code for a failed `release --check`. tamma-brain is the authority for bundles, removed packs (`removed`), changed
  release manifests (`release-*`) and rollback; the editor does not check them.
- **Which releases count:** with `--checkout`, the manifests at the base revision and the build
  itself, as in tamma-brain: the workspace's version (from the Cargo manifests) with the catalog's
  current engine. A manifest in the working tree counts for nothing.
