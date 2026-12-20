# Lite contract files: test fixtures, not the source of truth

These are verbatim copies from tamma-brain `main` at
`f6c1de1468c046a5b9686d9bf0a64f1c9f655289` (#49 merged; P1 is #48):

- `lite-pack.schema.json`: `schemas/flows/v1/lite-pack.schema.json` (draft-07, from schemars).
- `lite-catalog.json`: `schemas/flows/v1/lite-catalog.json`.
- `../fixtures/packs/reference/pack.json`, `pack-1.1.0.json` and `pack-1.1.1.json`:
  `crates/tamma-brain-core/packs/reference/`.

`PINNED_COMMIT` in `src/contract.ts` names the same commit.

The app and `flow-editor validate --checkout <tamma-brain>` read the schema and the catalog from
the checkout they are given (`readLiteContract` in `src/node.ts`), so they never drift. Without
a checkout, the CLI and the tests use these copies, and the contract reports `origin: "stub"`.

## Agreement fixtures

`../fixtures/agreement/tamma-validate.json`, `tamma-versions.json` and `tamma-sets.json` (whole
sets of packs against published ones) hold what the real `tamma-brain-flows` said about each
case in `test/agreement/` at the same commit. The tests
check that the editor finds the same problems. To refresh them after a tamma-brain change:

1. Build `tamma-brain-flows` from that commit, for example from a `git archive` of it, never
   in someone else's working copy:
   `CARGO_TARGET_DIR=… cargo build -p tamma-brain-flows`.
2. Copy the new schema, catalog and reference packs here.
3. Run, from this repository's root:

   ```sh
   pnpm tsx packages/source-lite/test/agreement/generate.ts <tamma-brain-flows> <commit>
   pnpm tsx packages/source-lite/test/agreement/generate-versions.ts <tamma-brain-flows> <commit>
   pnpm tsx packages/source-lite/test/agreement/generate-sets.ts <tamma-brain-flows> <commit>
   ```

4. Update `PINNED_COMMIT` and this file, then run `pnpm test`.
