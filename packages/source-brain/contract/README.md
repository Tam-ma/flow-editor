# Brain contract files: tooling copies, not the source of truth

From Tam-ma/tamma `main` at `569ace21b813ee6a640ab396dfc0f7daa61f52da` (PR #772),
`apps/tamma-elsa/flows/brain/`:

- `brain-flow.schema.json`: a verbatim copy of `schema/brain-flow.schema.json` (draft-07).
- `activity-catalog.json`: a **cut-down** copy of `catalog/activity-catalog.json`. This repository
  is public, so the `flows` table and every activity that belongs to one real flow are left out.
  What stays: the `engines` table, the Elsa activities, and the two shared Brain activities that
  wait for a Desktop step and for a person. The numbers, types and notes of what stays are
  unchanged.

`PINNED_COMMIT` in `src/contract.ts` names the same commit.

The app and `flow-editor validate --source brain --checkout <tamma>` read both files from the
product checkout they are given (`readBrainCheckout` in `src/node.ts`), so they never drift.
Without a checkout the copies here are used, and the contract says `origin: "stub"`: a flow that
uses any other activity is then reported as using an unknown one.

## Sample flows

Nothing under `../fixtures/` comes from a real flow. `fixtures/checkout` is a made-up product
checkout (its own catalog of `Sample.*` activities, and a release manifest), and `fixtures/flows` is
a separate flows folder with two made-up flows and their `published.lock.json`. They are apart on
purpose: where flows live is going to change, so everything takes the two as separate inputs.

**Never add a real flow here, nor a name, prompt or text from one.**
