# Lite source contract (tamma-brain)

From the tamma-brain orchestrator, 2026-12-20. Its PRs, in order:

- **P1, schema and catalog:** https://github.com/Tam-ma/tamma-brain/pull/48, merged as `1d6d3b5`.
- **P2, versioning:** https://github.com/Tam-ma/tamma-brain/pull/49, merged as `f6c1de1`.
- **P3, gateway and engine requirements:** not opened yet.
- **P4, offline workerd runner:** not opened yet.

tamma-brain's own description is `docs/FLOWS.md`. The editor's pinned copies and agreement
fixtures come from `f6c1de1` (see `packages/source-lite/contract/README.md`).

## Files

- **Schema:** `schemas/flows/v1/lite-pack.schema.json` (draft-07, generated with schemars). The
  staleness check is `cargo run -p tamma-brain-flows -- export --check`.
- **Catalog:** `schemas/flows/v1/lite-catalog.json`.
- **Definitions:** one file per published version,
  `crates/tamma-brain-core/packs/<pack_id>/pack-<version>.json` (the reference pack also keeps
  its first version as `pack.json`). A published file is never edited or removed.
- **Signed bundles:** `deploy/lite/r2/packs/<pack_id>/<version>/bundle.json`. Where the base
  branch has a bundle, the bundle is the record of what shipped: the source pack must match it
  (`validate` reports `bundle-source`), and the bundle never changes or goes (`versions`
  reports `bundle-mutated` and `bundle-removed`).
- **Release manifests (P3, planned):** `deploy/lite/releases/<gateway-version>.json`, shaped
  `{gateway, engine, protocols, packs:[{pack, state, workflows:[{id, version, requires, min_protocol}]}]}`.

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
  - P2 made the current engine 2: baseline 1, current 2.
  - The engine-2 features are `field:WorkflowDef.changelog`, `field:SpawnDef.version` and the
    event fields `flow_id`, `flow_version` and `pack_version`.
  - A workflow declares no engine until P3 (`workflows[].requires`). Until then, the editor
    checks the features a workflow uses against the engine it targets (`needs-newer-engine`).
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
  - `bundle-removed`, `bundle-mutated`.
  - A finding is `{code, pack, workflow?, message}`. A pack-level `needless-bump` has no
    `workflow`. A bundle finding's `pack` is the bundle path.
- **Rollback:** `tamma-brain-flows rollback --pack <id> --to <version> --note <text> [--write]`
  publishes the old content again under a new version, because the registry refuses to activate
  an older version. It does four things:
  - moves each changed workflow from its newest version in history by the bump it needs;
  - pins every spawn to `^<child version>`;
  - picks the smallest pack bump that `versions` accepts;
  - errors when its result would break a rule.

## Run events (for the runner work)

- `schemas/v1/run_events_response.json` now lists optional `flow_id`, `flow_version` and
  `pack_version` on run events. They are strings or null.
  - `flow_id` is the workflow id.
  - `flow_version` is the workflow's `major.minor.patch`.
  - `pack_version` is `pack_id@version`.
- Pack-engine runs set them on every event (engine 2). Older events have none, so the run view
  must accept events without them.
- A child's `run.started` carries the child's own flow.

## Runner (P4, planned)

- **Command:**
  `tamma-brain-flows run dry-run|sandbox|replay --definition <pack.json> --workflow <id> [--engine N] [--break <stage>…|--step] [--receipts <script.json>] [--events <recorded.jsonl>]`.
- **Where it runs:** the real Lite Worker in local workerd (`wrangler dev --local`), never a
  deploy. There is no `--project`; dry runs use stubbed receipts.
- **Output:** the envelope
  `{schema: "tamma.flow-runner.v1", flow_id, flow_version, pack_version, engine, type}`, with
  types:
  - `run.started`, `stage.started`, `stage.paused`, `stage.finished`, `run.finished`;
  - `engine.event`, `flow.resolved` and `replay.diff`.
- **Control (stdin):** `resume | step | abort | breakpoints <stage…>`.
- **Docs:** `docs/FLOW-RUNNER.md`.

## Callers and publish

- Lite never refers to Desktop shared flows. Its only flow references are
  `spawn[].workflow_id` (and its version range), within one pack.
- **Before a PR:** run these in order:
  1. `cargo run -p tamma-brain-flows -- validate`;
  2. `… -- versions --base origin/main`;
  3. `cargo test -p tamma-brain-flows`.
- **Publish** writes a new `pack-<version>.json`, source only. Signing the bundle and the
  channel is a separate owner step; the key is not in the repo.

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
- **Versions:** `checkPackSet` checks a set of packs against the published ones, as `versions`
  does: `mutated`, `duplicate`, `workflow-version-reused`, `not-semver`, and the rules for new
  versions. It compares documents as the Rust does (1 is not 1.0, and whole numbers keep 64 bits).
  Without published packs, it checks each version against the earlier ones it was given.
- **Authority:** `flow-editor validate --source lite --checkout <tamma-brain>` also runs
  `validate` and `versions --base` from that checkout and reports their findings next to the
  editor's own. tamma-brain is the authority for bundles, removed packs (`removed`) and
  rollback; the editor does not check them.
