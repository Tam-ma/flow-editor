# Brain contract files: tooling copies, not the source of truth

From Tam-ma/tamma `main` at `569ace21b813ee6a640ab396dfc0f7daa61f52da` (PR #772),
`apps/tamma-elsa/flows/brain/`:

- `brain-flow.schema.json`: a verbatim copy of `schema/brain-flow.schema.json` (draft-07).
- `activity-catalog.json`: a **cut-down** copy of `catalog/activity-catalog.json`. This repository
  is public, so the `flows` table and every activity that belongs to one real flow are left out.
  What stays: the `engines` table, the Elsa activities, and the two shared Brain activities that
  wait for a Desktop step and for a person. The numbers, types and notes of what stays are
  unchanged.

`PINNED_COMMIT` in `src/contract.ts` names the same commit. Both files are unchanged in tamma `main` at
`65fa001f` (PR #774).

The app and `flow-editor validate --source brain --checkout <tamma>` read both files from the
product checkout they are given (`readBrainCheckout` in `src/node.ts`), so they never drift.
Without a checkout the copies here are used, and the contract says `origin: "stub"`: a flow that
uses any other activity is then reported as using an unknown one.

## Agreement with Tamma

`../fixtures/agreement/tamma.json` holds what Tamma's own code, and the Elsa it uses, said about the
cases in `../test/agreement/cases.ts`; its `commit` says at which commit. It covers whether a file
parses, matches the schema and loads; the bump a change needs; which ranges take which versions; the
loops Elsa stops at; whether a set of files keeps the history, the lock and the sub-flow ranges; which
objects count as activities; and the number a step reads from a variable. To refresh it, with the .NET 8 SDK and a tamma
checkout of your own at the new commit (never someone else's working copy), outside this repository:

1. Copy the new schema here, and cut the new catalog down as above.
2. Copy `test/agreement/harness` next to the checkout, with the checkout's
   `apps/tamma-elsa/global.json` in it.
3. Run, from this repository's root:

   ```sh
   pnpm exec tsx packages/source-brain/test/agreement/write-cases.ts <dir>/cases.json
   (cd <dir>/harness && dotnet run -p:TammaRoot=<tamma> -- <tamma> <dir>/cases.json <dir>/answers.json)
   pnpm exec tsx packages/source-brain/test/agreement/keep-answers.ts <dir>/answers.json <commit>
   ```

4. Update `PINNED_COMMIT`, and delete what was built.

The harness repeats three parts of Tamma's tests (the history, the lock, and the walk over a file's
activities), because they cannot be called from outside: compare them
with `BrainFlowDefinitionFileTests.cs` when that changes.

## Sample flows

Nothing under `../fixtures/` comes from a real flow. `fixtures/checkout` is a made-up product
checkout (its own catalog of `Sample.*` activities, and a release manifest), and `fixtures/flows` is
a separate flows folder with two made-up flows and their `published.lock.json`. They are apart on
purpose: where flows live is going to change, so everything takes the two as separate inputs.

**Never add a real flow here, nor a name, prompt or text from one.**
