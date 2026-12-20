# Lite contract files: test fixtures, not the source of truth

These are verbatim copies from tamma-brain `main` at
`232bfe42c77b5fae74ea2070e6e8b1d53b3a91d1` (#55: checks on a plain folder of packs). Neither file
has changed since P3 (#50):

- `lite-pack.schema.json`: `schemas/flows/v1/lite-pack.schema.json` (draft-07, from schemars).
- `lite-catalog.json`: `schemas/flows/v1/lite-catalog.json`.

`src/contract.ts` names the same commit (`PINNED_COMMIT`) and the gateways released by then with
their engines (`PINNED_GATEWAYS`).

The app and `flow-editor validate --checkout <tamma-brain>` read the schema, the catalog and the
release manifests from the checkout they are given (`readLiteContract` in `src/node.ts`), so they
never drift. Without a checkout, the CLI and the tests use these copies, and the contract reports
`origin: "stub"`.

## No real flows here

This repository is public. Never add a real pack, or ids, prompts or manifests taken from one, to
it: not in fixtures, tests, docs or logs. To check real packs, use `--checkout` on your machine.

The packs the tests use were written for them:

- `../fixtures/packs/sample-pack/`: `pack.json` (1.0.0), `pack-1.1.0.json` and `pack-1.1.1.json`.
  Between them they have every stage kind, spawns, a child-only workflow and delivery stages.
- `../fixtures/releases/`: a release manifest for each pinned gateway, listing the sample packs.

## Agreement fixtures

`../fixtures/agreement/` holds what the real `tamma-brain-flows` said about each case in
`test/agreement/`, all of them made from the sample packs:

- `tamma-validate.json` and `tamma-versions.json`: one pack, and one against an earlier one.
- `tamma-sets.json`: whole sets of packs against published ones, in tamma-brain's own folder and in
  a plain one (`versions --packs`).
- `tamma-folder.json`: what is in a plain folder and where, for `validate --packs`.

The tests check that the editor finds the same problems. To refresh them after a tamma-brain change:

1. Build `tamma-brain-flows` from that commit, for example from a `git archive` of it, never
   in someone else's working copy:
   `CARGO_TARGET_DIR=… cargo build -p tamma-brain-flows`.
2. Copy the new schema and catalog here. Check that they still hold no flow content.
3. For a new gateway version, add it to `PINNED_GATEWAYS`, and add its manifest for the sample
   packs to `../fixtures/releases/` and `test/helpers.ts`. `tamma-brain-flows release` writes one
   from a folder that holds only the sample packs.
4. Run, from this repository's root:

   ```sh
   pnpm tsx packages/source-lite/test/agreement/generate.ts <tamma-brain-flows> <commit>
   pnpm tsx packages/source-lite/test/agreement/generate-versions.ts <tamma-brain-flows> <commit>
   pnpm tsx packages/source-lite/test/agreement/generate-sets.ts <tamma-brain-flows> <commit>
   pnpm tsx packages/source-lite/test/agreement/generate-folder.ts <tamma-brain-flows> <commit>
   ```

5. Update `PINNED_COMMIT` and this file, then run `pnpm test`.
