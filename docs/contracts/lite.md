# Lite source contract (tamma-brain)

From the tamma-brain orchestrator, 2026-12-20. Its PRs, in order: P1 (schema and catalog, https://github.com/Tam-ma/tamma-brain/pull/48; docs `docs/FLOWS.md`),
P2 (versioning), P3 (gateway and engine requirements), P4 (offline workerd runner). Links will
be added as they open.

## Files

- **Schema:** `schemas/flows/v1/lite-pack.schema.json` (draft-07, generated with schemars). The
  staleness check is `cargo run -p tamma-brain-flows -- export --check`.
- **Catalog:** `schemas/flows/v1/lite-catalog.json`.
- **Definitions:** one file per published version,
  `crates/tamma-brain-core/packs/<pack_id>/pack-<version>.json`. A published file is never
  edited; CI compares by `pack_id@version`.
- **Release manifests:** `deploy/lite/releases/<gateway-version>.json`, shaped
  `{gateway, engine, protocols, packs:[{pack, state, workflows:[{id, version, requires, min_protocol}]}]}`.

## Catalog: how it differs from Desktop

- **Actions:** `actions[]` are the calls the client executes (`provider_turn`, `verify_gate`,
  `git_action`, `mcp_tool`), each `{id, title, description, mutating, inputs, roles}`. There is no
  `level`.
- **Outcomes belong to stage kinds**, in `stage_kinds[] {id, min_protocol, outcomes[] {outcome, route|fixed, meaning}}`:
  - `work` and `verify`: pass, fail, revise, blocked, exhausted;
  - `review`: the same, plus review_approval_unknown;
  - `fanout`: pass, fail, depth_limit;
  - `deliver`: pass, fail, needs_approval, denied, checks_failed, exhausted, blocked (escalates).
- **Floors are bounds** the compiler enforces, not tighten-only parameters:
  `floors[] {path, min|max|min_items|max_items|min_chars|max_chars, zero?: "unbounded"}`.
  The one per-call bound is `provider_turn.max_turns` (1..500), plus a maximum of 64 tools.
- **Engine table:** whole numbers, for example `{"stage_kind:deliver": 1, "field:StageDef.on_denied": 1, "call:git_action": 1, "template_var:issue.title": 1}`.
  The engine is 1 today and becomes 2 with P3.
- **Also in the catalog:** `targets`, `delivery_actions`, `roles`, `tiers`, `document_kinds`,
  `template_vars`, `run_outcomes`, `halt_codes`, `event_kinds`.

## Versions

- Run tokens pin `pack_id@version` and the workflow version.
- `workflows[].changelog` is required on each new version.
- `spawn[].version` is a range (`^1.2`), resolved within the parent's pack.
- Required bump (`tamma-brain-flows versions --base origin/main`):
  - **Major:** a stage removed; a stage's kind or role changed; a reachable end removed;
    `min_protocol` raised; `child_only` set; the entry changed; a spawn target removed.
  - **Minor:** a stage, end, call or tool added; `requires` raised.
  - **Patch:** anything else.
  - A pack's bump is at least the largest bump among its workflows.
- `workflows[].requires: {"engine": ">=2", "gateway": ">=0.2.0"}`.
- An old gateway answers `WORKFLOW.NEEDS_GATEWAY`.
- Rollback: `tamma-brain-flows rollback`.

## Runner (P4)

- **Command:** `tamma-brain-flows run dry-run|sandbox|replay --definition <pack.json> --workflow <id> [--engine N] [--break <stage>…|--step] [--receipts <script.json>] [--events <recorded.jsonl>]`.
- **Where it runs:** the real Lite Worker in local workerd (`wrangler dev --local`), never a
  deploy. There is no `--project`; dry runs use stubbed receipts.
- **Output:** the envelope `{schema: "tamma.flow-runner.v1", flow_id, flow_version, pack_version, engine, type}`,
  with types `run.started`, `stage.started`, `stage.paused`, `stage.finished`, `run.finished`,
  `engine.event`, `flow.resolved` and `replay.diff`.
- **Control (stdin):** `resume | step | abort | breakpoints <stage…>`.
- **Docs:** `docs/FLOW-RUNNER.md`.

## Callers and publish

- Lite never refers to Desktop shared flows. Its only flow references are `spawn[].workflow_id`
  (and its version) within one pack.
- **Before a PR:** `cargo run -p tamma-brain-flows -- validate`, then
  `… -- versions --base origin/main`, then `cargo test -p tamma-brain-flows`.
- **Publish** writes a new `pack-<version>.json`, source only. Signing the bundle and the channel
  is a separate owner step (the key is not in the repo).

## What the Lite adapter maps

- Each stage kind becomes a catalog "action" carrying that kind's outcomes, with level 0.
- Bounds map to floors with min and max. The core floor model gains item and character bounds
  for Lite.
- Bump rules are the tamma-brain ones above; the editor runs `versions --base` as the authority.
