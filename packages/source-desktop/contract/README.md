# Desktop contract files: test fixtures, not the source of truth

- `shared-flow.schema.v1.json`: copied verbatim from tamma-desktop #947 at `319d1d797`. #947 is
  not merged and may still change.
- `flow-definition.v2.stub.schema.json` and `action-catalog.stub.json`: stubs of #962 W0.

The app reads the schemas and the catalog from the configured tamma-desktop checkout
(`shared-flow.schema.json`, `flow-definition.v2.schema.json` and `flow-catalog.v1.json` in
`crates/tamma-workflows/flows/`). It uses one of these copies only when the checkout has no such
file, and then names it in Settings while a flow it checks is open (the format-2 stub only when the
checkout has no catalog, or one that offers format 2); a file that is there but cannot be used is
an error. `pnpm validate` does the same with `--checkout <tamma-desktop>`. Without it, and in tests,
these copies are used, pinned to the commits named above. When #947
merges or #962 W0 lands, refresh these copies from tamma-desktop main.
