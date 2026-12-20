# Brain contract files: tooling copies, not the source of truth

From Tam-ma/tamma `main` at `a11ddebacada5bf56f17145ec0bfda1262864b76` (PR #778),
`apps/tamma-elsa/flows/brain/`:

- `brain-flow.schema.json`: a verbatim copy of `schema/brain-flow.schema.json` (draft-07).
- `activity-catalog.json`: a **cut-down** copy of `catalog/activity-catalog.json`. This repository
  is public, so every activity that belongs to one real flow is left out.
  What stays: the `engines` table, the Elsa activities, and the two shared Brain activities that
  wait for a Desktop step and for a person. The numbers, types and notes of what stays are
  unchanged.

`PINNED_COMMIT` in `src/contract.ts` names the same commit.

The app and `flow-editor validate --source brain --checkout <tamma>` read both files from the
product checkout they are given (`readBrainCheckout` in `src/node.ts`), so they never drift.
Without a checkout the copies here are used, and the contract says `origin: "stub"`: a flow that
uses any other activity is then reported as using an unknown one.

## Agreement with Tamma

`../fixtures/agreement/tamma.json` holds what Tamma's own code, and the Elsa it uses, said about the
cases in `../test/agreement/cases.ts`; its `commit` says at which commit. It covers whether a file
parses, matches the schema and loads; the bump a change needs; which ranges take which versions; the
loops Elsa stops at; whether a set of files keeps the history and the sub-flow ranges; which objects
count as activities; the number a step reads from a variable; the engine a requirement needs; and how an
input with a safety bound may be written. To refresh it, with the .NET 8 SDK and a tamma checkout of your
own at the new commit (never someone else's working copy), outside this repository:

1. Copy the new schema here, and cut the new catalog down as above.
2. Copy `test/agreement/harness` next to the checkout, with the checkout's
   `apps/tamma-elsa/global.json` in it.
3. Run, from this repository's root:

   ```sh
   pnpm exec tsx packages/source-brain/test/agreement/write-cases.ts <dir>/cases.json
   (cd <dir>/harness && dotnet run -p:TammaRoot=<tamma> -- <dir>/cases.json <dir>/answers.json)
   pnpm exec tsx packages/source-brain/test/agreement/keep-answers.ts <dir>/answers.json <commit>
   ```

4. Update `PINNED_COMMIT`, and delete what was built.

The harness calls Tamma's `BrainFlowValidator`, its private parts included, and repeats one test, the
history: compare that with `BrainFlowDefinitionFileTests.cs` when it changes.

## Sample flows

Nothing under `../fixtures/` comes from a real flow. `fixtures/checkout` is a made-up product
checkout (its own catalog of `Sample.*` activities), `fixtures/flows` is a separate flows folder with two
made-up flows, and `fixtures/release-manifest.json` is what Tamma's runner would list for them.

**Never add a real flow here, nor a name, prompt or text from one.**

## Elsa's join modes

`elsa-join-modes.json` lists the members of Elsa's `FlowJoinMode`, which the activity catalog names
as the type of a join's `mode` and does not list. They are read from Elsa's published source at the
tag of the Elsa version the tamma checkout above pins (3.5.3, `PackageReference Include="Elsa"` in
`apps/tamma-elsa/src/*/*.csproj`), and `test/elsa.test.ts` holds the editor to them. When Brain pins
another Elsa, read the enum again at that tag and change the file and the test together.
