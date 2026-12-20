# Desktop contract files: test fixtures, not the source of truth

- `shared-flow.schema.v1.json`: copied verbatim from tamma-desktop #947 at `319d1d797`. #947 is
  not merged and may still change.
- `flow-definition.v2.stub.schema.json` and `action-catalog.stub.json`: stubs of #962 W0.

The app and the publish checks read the schema, the catalog and the definitions from the
configured tamma-desktop checkout. They use these copies only when the checkout has no such
file, and then show a "stub contract" banner. Tests use these copies, pinned to the commits
named above. When #947 merges or #962 W0 lands, refresh these copies from tamma-desktop main.
