# Brain source contract (Tam-ma/tamma)

Facts from tamma `main`, 2026-12-20. Its PRs:

- **Definition files:** https://github.com/Tam-ma/tamma/pull/772, merged as `569ace21`.
- **Runner:** https://github.com/Tam-ma/tamma/pull/773, merged as `8f490ccf`, and
  https://github.com/Tam-ma/tamma/pull/774, merged as `65fa001f`.

The editor's copies of the schema and the catalog come from `569ace21`, and `65fa001f` has the same
ones (see `packages/source-brain/contract/README.md`). This document names no real flow, and neither may
anything else in this repository.

## Two inputs

- **The product checkout** (a `tamma` checkout) has the tooling, in `apps/tamma-elsa/flows/brain/`:
  - `schema/brain-flow.schema.json` (draft-07);
  - `catalog/activity-catalog.json`, generated from the cell's own activities;
  - `release-manifest.json`, what a cell release ships.
- **The flows folder** has the flows, as `<id>/<major.minor.patch>.json`. Today it is `definitions/` in
  the same folder. It is moving to one flows checkout for every source, with a `flows.json` at its root
  that names each source's folder.

Everything here takes the two apart, so the move changes no code. Reading `flows.json` is not part
of this source.

## A flow file

A file is a plain Elsa Studio export whose root is a flowchart. Tamma adds:

| Where | What |
| --- | --- |
| `customProperties["tamma:flowVersion"]` | the flow's version, `major.minor.patch` |
| `customProperties["tamma:pools"]` | the pools whose cells load it: `desktop`, `saas` |
| `customProperties["tamma:rollbackOf"]` | on a rollback, the earlier version it publishes again |
| `requires.engine` | the lowest cell engine that can run it, `">=N"` |
| `requires.flows` | each sub-flow it starts, with a range |

- `version` is Elsa's own whole number: the file's place in the flow's history, from 1.
- Versions have at most nine digits in each number, and no pre-release.
- Ranges are `^1.2.0`, `~1.2.0` or an exact `1.2.0`. `^0.1.0` takes every later 0.x, unlike npm's.
- Inputs are literals or variables; the schema allows no other expression.

## The catalog

- Per activity: `type`, `version`, `since_engine`, typed `inputs` and `outputs`, `outcomes` (its
  ports) and `suspends`. An input may have a `default` and `safety_bounds {min, max, note}`.
- **Safety bounds** are what the cell clamps to, whatever a flow says. A flow may tighten them.
  Some notes give low numbers a meaning of their own ("0 or less means no timeout"). Only the note
  says so, so the editor reads those two forms of it: "0 or less means …" and "below 0 means …".
- A bound on a text input is for each number in a JSON object, such as retries by stage.
- `engines` says what each engine added.
- **There is no level, effect or role.** The editor claims none: those fields are left out.
- It lists the Elsa activities that Tamma's flows use, and no others. Any other is reported as
  unknown until Tamma generates the catalog again.
- Its `flows` table says which flow starts which. The editor does not use it.

Brain steps do not start Desktop's shared flows by id. They ask Desktop for exact calls
(`git_action`, `hygiene_action`, `project_probe`, `tracker_action`), so there is no reference to check.

## What the adapter maps (`packages/source-brain`)

| In Elsa | In the graph |
| --- | --- |
| an activity | a step, whose `action` is the activity type |
| an activity that suspends | a wait |
| `FlowDecision`, `FlowSwitch` | a branch |
| `FlowFork`, with its `branches` as outcomes; `FlowJoin` | parallel and join |
| `DispatchWorkflow`, `ExecuteWorkflow`, `BulkDispatchWorkflows` with the flow's id written out | a call |
| `Finish`, `Complete` | an outcome |
| a connection's port | an outcome route; the only way on is the next step |

- **The first step** is the one Elsa takes: `Elsa.Start`, else an activity with `canStartWorkflow`,
  else the first that nothing leads to, else the first in the list.
- **Loops** are connections that go back. No loop step is needed.

**Checks**, besides the shared ones:

- the schema, with one clear message for an input or output of the wrong form;
- the file's path, and versions that the cell or Elsa could not hold;
- what Elsa cannot load: an id two steps share, an option of another type, a `version` written as
  `1.0`, and a variable of the flow whose first `value` is not text (`"5"`, not `5`);
- a connection to or from anything that is not a step, whatever its name;
- **activities in other places** than the flowchart's own list, such as its metadata. Tamma's tests
  take any object with a `type` and an `id` for one: an unknown type is refused, and so is a known one,
  since nothing draws or checks it. Both count for the engine needed;
- two workflow inputs, or two outputs, of one name: Tamma cannot compare such versions;
- a port the activity does not have, and an outcome with no connection;
- a connection without a port from a step with named outcomes, which Elsa never follows;
- **`invalid-loop`**: a connection back to a step that a run can get around. Elsa stops the run there;
- inputs and outputs against the catalog: names, types, values and safety bounds;
- inputs from variables: the variable is named and declared, its type fits, and its first value is one
  the input takes. Elsa reads text that is no number as 0;
- **bounds on a variable:** the first value is held to them like a literal;
- the engine needed, from the activities and inputs used;
- a sub-flow that is not pinned, not known, or has no version in the range, and a range the cell cannot
  read.

It warns about:

- a step with the flowchart's own id;
- a loop in which no step waits;
- side-by-side steps of which one can end the flow under the others;
- a bounded number with no value;
- a bounded input from a variable that a step sets: the value is only known in a run. Tamma's tests do
  not look at it, and the cell keeps it in the bound;
- a sub-flow named by a variable, whose version cannot be checked;
- an outcome the flow declares and no step ends it with.

## Versions

**Published** is an input to the checks, not something they look up (`FlowSetOptions`):

- `published`: the published files themselves. That is what the flows repository has on
  `origin/main`, the rule for every source.
- `lock`: Tamma's `published.lock.json`, `<id>@<version>` to the SHA-256 of the text with LF line
  endings, for as long as Tamma has the file. Where there is a lock, the checks do what Tamma's own
  tests do: a file that is not in it is an error, and every file is held to the rules below. The flows
  repository has none, so none of this applies there.

With both, each is checked on its own. What one has never excuses a file from the other.

**The rules**, which are Tamma's own:

- A published version never changes and never goes.
- **Major:** an input, output, outcome or step is removed, or has another type.
- **Minor:** one is added; the engine rises; or the pools or sub-flow ranges differ.
- **Patch:** anything else, a lower engine included.
- A version that changes nothing is refused. Numbers are compared as written: `0.70` is not `0.7`.
- A rollback needs only a patch. It must name an earlier version and have its exact content. The
  version just before does not count.
- Elsa's `version` is the place in the history: 1, 2, 3.

The editor adds one: a new version must be newer than every published one.

## Edits

`adapter.editor` is the core `SourceEditor`. An edit changes only the text of what it edits; the rest of
the file keeps its bytes, spacing and number formats.

- A step is shown in short: `params` (a value, or `{"$variable": "<id>"}`), `outputs` (the variable each
  goes to), and `on` (the step, or the steps side by side, each outcome leads to).
- **Remove** leads what came before to the step after, when there is exactly one.
- **Rename** changes the id, the last part of `nodeId`, and the connections.
- **Layout** is `metadata.designer`, as Studio stores it. A connection that goes to another step
  loses its bends.
- Connecting to the end leads to the flow's Finish step.

## The release manifest

`readReleaseManifest` gives `release-manifest.json` as typed data, for the release matrix: the cell
version, its engine and protocol versions, and for each flow version its engine, pools and hash.

## How it agrees with Tamma

`packages/source-brain/fixtures/agreement/tamma.json` holds what Tamma's own code, and the Elsa it uses,
said about made-up cases; the tests hold the editor to it. At `65fa001f` they
agree on:

- 105 of 106 files, of which Tamma refuses 79;
- 121 version changes, of which Tamma cannot compare 9;
- 144 ranges, 400 random graphs (58 with a loop Elsa stops at) and 17 sets of files, each for its
  history, its lock and its sub-flows;
- 13 walks over the activities in a file;
- 43 values given to a number input. What the editor accepts, Elsa reads as that number; the 9 that
  Elsa cannot read are refused.

One file is kept as a difference: the schema limits sub-flow ids in `requires.flows`, and the validator
in Tamma's tests does not look at that keyword.

Differences kept on purpose:

- **Stricter:** the editor refuses what Tamma's tests do not look at, such as unknown ports, outcomes
  without a connection, unreachable steps, loops Elsa stops at, wrong values, loosened bounds, and
  activities outside the list of steps.
- Tamma also checks that its catalog and manifest are current, and that every flow its bridge starts
  has a file. Only its own tests can: use `--tamma-check`.

## Command line

```sh
flow-editor validate --source brain --checkout <tamma> --flows <folder> [--base <rev>] [<file>...]
```

- `--flows` is the flows folder. Left out, it is the folder the named files are in.
- `--base <rev>`: what git has at `<rev>` in the flows folder is published. Without it, and without a
  lock, the version rules run only between the files that are there.
- A `published.lock.json` in the flows folder, or beside it, always counts.
- `--shipped <file>` gives the one published version to compare one file with. It does not go with
  `--base`.
- Without `--checkout` the bundled contract is used, and the report says so.
- `--tamma-check` runs Tamma's own tests in the checkout, with the .NET 8 SDK (`--dotnet <path>` names
  one). It builds in that checkout.

  ```sh
  dotnet test apps/tamma-elsa/tests/Tamma.Activities.Tests \
    --filter "FullyQualifiedName~Tamma.Activities.Tests.BrainCell.BrainFlows"
  ```

  It counts as passed only when the results can be read, the exit code agrees with them, nothing was
  skipped, and these tests ran: the four of each file named, and by name those of the history, the
  lock, the catalog, the manifest, the files built into the cell, and the bridge. The names are in
  `packages/cli/src/dotnet.ts`; when Tamma renames one, the run counts as incomplete until the list
  follows. A missing SDK, a failed build, no matching test, or a file outside the checkout's own
  `definitions/` is an error. Without the flag the report says the
  check was not run.

## Runner (merged; the editor's client comes later)

`apps/tamma-elsa/tools/Tamma.FlowRunner`, with its full contract in its `README.md`. It hosts a cell
in its own process: in-memory stores, no Docker, no database, no network.

```
dotnet run --project apps/tamma-elsa/tools/Tamma.FlowRunner -- <command> [options]

  dry-run   --definition <file> [--engine N] [--break <activity>]... [--step]
            [--title <text>] [--label <label>]... [--protocol v1|v2|v3] [--flows <dir>]
            [--stubs <stubs.json>]
  sandbox   --definition <file> --script <replies.json> [--engine N] [--break <activity>]... [--step]
            [--store memory] [--flows <dir>]
  replay    --definition <file> --recording <run.jsonl> [--against <file>] [--engine N] [--flows <dir>]
  manifest
```

- **dry-run:** AI turns and Desktop actions are stubbed. Each step gets a succeeded receipt with the
  outputs its policy declares, so a flow runs to its normal finish. A question gets its first option; an
  escalation ends the run.
- **`--stubs <file>`**, for a dry run only, makes chosen steps answer differently:

  ```json
  { "steps": {
      "test": { "receipt": { "tests_passed": false } },
      "sample-build/review": [{ "receipt": { "tests_passed": false } }, {}],
      "ask": { "choice": "no" } } }
  ```

  - A key is a stage, or `<flow>/<stage>`, which wins.
  - `receipt` is merged into the normal stub: objects merge, other values replace, `null` removes.
  - `choice` and `answer` answer a question. A stage that has both a step and a question counts the
    entries for each apart.
  - An object applies on every visit. A list goes visit by visit, then the normal stub returns.
  - An unknown field, a wrong type, a key given twice, a `null` in a list or an incomplete receipt exits
    2. A step the run never reached is named on stderr.
- **sandbox:** replies come from a script file, in order. One for another stage stops the run.
- **replay:** feeds a recorded run to a definition, and says where the outcomes differ. `--against`
  runs two versions on one recording.
- `--flows` is where sub-flow versions come from. Left out, it is the folder the file sits in, else the
  versions built into the runner.
- **Output** is JSON lines: `{schema: "tamma.flow-runner.event/v1", seq, flow_id, flow_version,
  engine, type, …}`. Replay of two versions adds `run: "a" | "b"`. Types:
  - `run.started`, `stage.started`, `stage.paused`, `stage.finished`, `run.finished`;
  - `bridge.directive`, `client.reply`, `bridge.fan_in`;
  - `control.accepted`, `control.rejected`, `control.aborting`, `script.mismatch`;
  - `stub.undeclared` (`workflow_id`, `stage_id`): a dry run met a step whose policy declares no
    outputs, so its receipt says only `succeeded`;
  - `replay.diff`, `replay.summary`.
- `run.finished` has a `status`: `finished`, `aborted`, `client_stopped`, `needs_newer_cell`,
  `bridge_error`, `max_interactions` or `not_a_root`.
- **Control (stdin)**, read only with `--break` or `--step`, one line at each pause: `resume`, `step`,
  `abort`, or `breakpoints [<activity>…]`, which replaces them and stays paused. When stdin ends
  during a pause, the run is aborted.
- **Exit codes:** 0 ok; 1 replay found differences; 2 wrong call, or a file that cannot be read or
  loaded; 3 needs a newer engine; 4 the run did not finish.
