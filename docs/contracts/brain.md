# Brain source contract (Tam-ma/tamma)

Facts from tamma `main` at `a11ddeba`, 2026-12-20. Its PRs:

- **Definition files:** https://github.com/Tam-ma/tamma/pull/772.
- **Runner:** https://github.com/Tam-ma/tamma/pull/773, https://github.com/Tam-ma/tamma/pull/774 and
  https://github.com/Tam-ma/tamma/pull/778.
- **Flows in their own repository, the signed store and the validator:**
  https://github.com/Tam-ma/tamma/pull/775 and https://github.com/Tam-ma/tamma/pull/777.

The editor's copies of the schema and the catalog come from that commit (see
`packages/source-brain/contract/README.md`). This document names no real flow, and neither may anything
else in this repository.

## Two inputs

- **The product checkout** (a `tamma` checkout) has the tooling, in `apps/tamma-elsa/flows/brain/`:
  - `schema/brain-flow.schema.json` (draft-07);
  - `catalog/activity-catalog.json`, generated from the cell's own activities.
- **The flows folder** has the flows, as `<id>/<major.minor.patch>.json`: the `brain` folder of the
  flows checkout. Tamma has none: not in its repository, and not in the cell. A cell reads them, signed,
  from a store that the flows repository's CI fills.

## A flow file

A file is a plain Elsa Studio export whose root is a flowchart. Tamma adds:

| Where | What |
| --- | --- |
| `customProperties["tamma:flowVersion"]` | the flow's version, `major.minor.patch` |
| `customProperties["tamma:pools"]` | the pools whose cells load it: `desktop`, `saas` |
| `customProperties["tamma:rollbackOf"]` | on a rollback, the earlier version it publishes again |
| `requires.engine` | the lowest cell engine that can run it, `">=N"` or `">=N.M"` |
| `requires.flows` | each sub-flow it starts, with a range. The cell starts no other |

- `version` is Elsa's own whole number: the file's place in the flow's history, from 1.
- Engines are whole numbers, and a missing part counts as 0: engine 1 meets `>=1.0`, and `>=1.1` needs 2.
- Versions have at most nine digits in each number, and no pre-release.
- Ranges are `^1.2.0`, `~1.2.0` or an exact `1.2.0`. `^0.1.0` takes every later 0.x, unlike npm's.
- Inputs are literals or variables; the schema allows no other expression.

## The catalog

- Per activity: `type`, `version`, `since_engine`, typed `inputs` and `outputs`, `outcomes` (its
  ports) and `suspends`. An input may have a `default` and `safety_bounds {min, max, note}`.
- **Safety bounds**: a flow may tighten them and never loosen them. Such an input must be written out
  within its bounds, or left out. The cell refuses a flow that takes it from a variable, gives it no
  value, or writes the number any other way than plainly (`40.0`, `4e1`). Some notes give low numbers
  a meaning of their own ("0 or less means no timeout"). Only the note says so, so the editor reads
  those two forms of it: "0 or less means …" and "below 0 means …".
- A bound on a text input is for each number in a JSON object, such as retries by stage. Empty text
  means the built-in numbers.
- `engines` says what each engine added.
- **There is no level, effect or role.** The editor claims none: those fields are left out.
- It lists the Elsa activities that Tamma's flows use, and no others. Any other is reported as
  unknown until Tamma generates the catalog again.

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
- **activities in other places** than the flowchart's own list, such as its metadata. Tamma's validator
  takes any object with a `type` and an `id` for one: an unknown type is refused, and so is a known one,
  since nothing draws or checks it. Both count for the engine needed;
- two workflow inputs, or two outputs, of one name: Tamma cannot compare such versions;
- a port the activity does not have, and an outcome with no connection;
- a connection without a port from a step with named outcomes, which Elsa never follows;
- **`invalid-loop`**: a connection back to a step that a run can get around. Elsa stops the run there;
- inputs and outputs against the catalog: names, types, values and safety bounds;
- inputs from variables: the variable is named and declared, its type fits, and its first value is one
  the input takes. Elsa reads text that is no number as 0;
- **an input with a safety bound**: written out, plainly, within it and as a number .NET's `int` holds,
  also where one below 0 means the default. The editor takes no variable there;
- the engine needed, from the activities and inputs used;
- a sub-flow that is not pinned, not known, or has no version in the range, and a range the cell cannot
  read.

It warns about:

- a step with the flowchart's own id;
- a loop in which no step waits;
- side-by-side steps of which one can end the flow under the others;
- a sub-flow named by a variable, whose version cannot be checked;
- an outcome the flow declares and no step ends it with.

## Versions

**Published** is an input to the checks, not something they look up (`FlowSetOptions.published`): the
published files themselves. That is what the flows repository has on `origin/main`, the rule for every
source. There is no lock file.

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

**Elsa's number** is the place of a version among the files that are there, published or not. The
history check, a new version, a raised one and a rollback all count it the same way, and it is counted
again when a file is saved, since other files may have come or gone by then. Only the file that is saved
changes. A version that has no file yet must therefore come after every saved one: below one, it would
take that file's number.

`tamma:rollbackOf` stays only while the content is that of the version it names. A new version, and a
raised one whose content has changed, go without it.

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

`readReleaseManifest` reads what a cell answers about itself (`GET /internal/brain/v1/manifest`): its
version, its engine and protocol versions, and for each flow version its engine, pools, hash, the flows
it `calls` and those it is `called_by`. The runner's `manifest --flows <dir>` has the same form. No
checkout has one, so from a checkout it is not known which cell releases can run a version.

## How it agrees with Tamma

`packages/source-brain/fixtures/agreement/tamma.json` holds what Tamma's own code, and the Elsa it uses,
said about made-up cases; the tests hold the editor to it. At `a11ddeba` they
agree on:

- 112 of 113 files, of which Tamma refuses 84;
- 127 version changes, of which Tamma cannot compare 9;
- 144 ranges, 17 engine requirements, 400 random graphs (58 with a loop Elsa stops at) and 13 sets of
  files, each for its history and its sub-flows;
- 100 of 101 ways to write an input with a safety bound;
- 13 walks over the activities in a file;
- 43 values given to a number input. What the editor accepts, Elsa reads as that number; the 9 that
  Elsa cannot read are refused.

Two are kept as differences. The schema limits sub-flow ids in `requires.flows`, and Tamma's validator
does not look at that keyword. And that validator takes a lone number where a JSON object of numbers
belongs, which the step then cannot read.

Differences kept on purpose:

- **Stricter:** the editor refuses what Tamma's validator does not look at, such as unknown ports, outcomes
  without a connection, unreachable steps, loops Elsa stops at, wrong values, and
  activities outside the list of steps.
- Tamma also checks that its catalog is current, and that Elsa loads each file. Only its own tests can:
  use `--tamma-check`.

## Command line

```sh
flow-editor validate --source brain --checkout <tamma> --flows <folder> [--base <rev>] [<file>...]
```

- `--flows` is the flows folder. Left out, it is the folder the named files are in. With it, each file
  must be at `<folder>/<id>/<version>.json`. One in another place is an error, and counts for nothing
  else.
- `--base <rev>`: what git has at `<rev>` in the flows folder is published. Without it, the
  version rules run only between the files that are there.
- `--shipped <file>` gives the one published version to compare one file with. It does not go with
  `--base`.
- Without `--checkout` the bundled contract is used, and the report says so.
- `--tamma-check` runs Tamma's own tests on the flows folder, with the .NET 8 SDK (`--dotnet <path>`
  names one). It builds in the checkout.

  ```sh
  TAMMA_FLOW_DEFINITIONS=<folder> dotnet test apps/tamma-elsa/tests/Tamma.Activities.Tests \
    --filter "FullyQualifiedName~Tamma.Activities.Tests.BrainCell.BrainFlows.BrainFlowDefinitionFileTests"
  ```

  It counts as passed only when the results can be read, the exit code agrees with them, nothing was
  skipped, and these tests ran: the two of each file named, and by name those of the history, the
  catalog, the safety bounds and the manifest. The names are in `packages/cli/src/dotnet.ts`; when Tamma
  renames one, the run counts as incomplete until the list follows. A missing SDK, a failed build, no
  matching test, files in two flows folders, or a file that is not at `<folder>/<id>/<version>.json` is
  an error. Without the flag the report says the check was not run.

## Runner (the editor's client comes later)

`apps/tamma-elsa/tools/Tamma.FlowRunner`, with its full contract in its `README.md`. It hosts a cell
in its own process: in-memory stores, no Docker, no database, no network.

```
dotnet run --project apps/tamma-elsa/tools/Tamma.FlowRunner -- <command> [options]

  dry-run   --definition <file> [--engine N] [--break <activity>]... [--step]
            [--title <text>] [--label <label>]... [--protocol v1|v2|v3] [--flows <dir>]
            [--stubs <stubs.json>] [--capability <name>]... [--views]
  sandbox   --definition <file> --script <replies.json> [--engine N] [--break <activity>]... [--step]
            [--store memory] [--flows <dir>]
  replay    --definition <file> --recording <run.jsonl> [--against <file>] [--engine N] [--flows <dir>]
  manifest  --flows <dir>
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

  - A key is a stage, or `<flow>/<stage>`, which wins. `"*"` is for every step no other key names.
  - `receipt` is merged into the normal stub: objects merge, other values replace, `null` removes.
  - `choice` and `answer` answer a question; `"expired": true` lets its wait run out. A
    stage that has both a step and a question counts the entries for each apart.
  - An object applies on every visit. A list goes visit by visit, then the normal stub returns.
  - An unknown field, a wrong type, a key given twice, a `null` in a list or an incomplete receipt exits
    2. A step the run never reached is named on stderr.
- **sandbox:** replies come from a script file, in order. One for another stage stops the run.
- **replay:** feeds a recorded run to a definition, and says where the outcomes differ. `--against`
  runs two versions on one recording.
- **manifest** lists the flows folder as a cell would, with the `roots` the bridge starts and their
  `children`.
- `--flows` is where sub-flow versions come from. Left out, it is the `definitions` folder the file sits
  in. The runner has no flows of its own.
- `--capability` goes into the start request. `--views` adds what the bridge shows a client.
- **Output** is JSON lines: `{schema: "tamma.flow-runner.event/v1", seq, flow_id, flow_version,
  engine, type, …}`. Replay of two versions adds `run: "a" | "b"`. Types:
  - `run.started`, `stage.started`, `stage.paused`, `stage.finished`, `run.finished`;
  - `bridge.directive`, `client.reply`, `bridge.fan_in`, and with `--views` `bridge.active` and
    `bridge.events`;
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
