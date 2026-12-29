# Tamma Flow Editor: design and plan

## What it is

One owner-only desktop app, native on macOS and Windows with one installer for each, that edits and
tests every Tamma flow. It has three sources, and each is a section of the same window. All
definitions live in one repository, Tam-ma/flows; see [the flows checkout](#the-flows-checkout).
Schemas and action catalogs come from a checkout of the product; the runner comes from the same
checkout, for Lite from a downloaded release:

- **Desktop:** Tamma Desktop's local flows, from `tamma-desktop`.
- **Lite:** the Lite tier's playbooks, pack JSON, run by the gateway, from `tamma-brain`.
- **Brain:** the Full-mode Elsa workflows of the Desktop pool, from `tamma`.

It is not part of Tamma and is never shipped to users.

**No real flow is in this repo.** Their only home is the public repository Tam-ma/flows. Fixtures, the sample
data built into the app, tests, documents, screenshots and pull requests use made-up flows only
(`sample.*`), and so do recorded runs. The copies of schemas and action catalogs describe the tools
and hold no flow.

## Stack

| Layer     | Choice                                                                                                      | Why                                                                                                                                           |
| --------- | ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| App shell | **Tauri 2** (Rust host + system webview)                                                                    | Native window and installers (`.dmg`, `.msi`/NSIS) on both systems; small. The Rust host only does what a page cannot: files, processes, git. |
| UI        | **React 19 + @xyflow/react** (graph) + **CodeMirror 6** (JSON)                                              | A mature node-graph library; a JSON editor with lint markers at the exact line.                                                               |
| Logic     | **TypeScript** packages, no DOM                                                                             | Every rule runs in tests without a window, and in the CLI, the same code the app runs.                                                        |
| Tests     | **vitest** for logic; **Playwright** on the UI build for full-window screenshots; `cargo test` for the host | Fast, and the same on macOS and Windows.                                                                                                      |
| CI        | GitHub Actions on Ubuntu, macOS and Windows                                                                 | The owner tests on Windows; every PR proves it there.                                                                                         |

Rust builds use `CARGO_TARGET_DIR`,
`CARGO_BUILD_BUILD_DIR`, `CARGO_BUILD_JOBS=6`
locally.

## Layout

```
packages/core            common flow model, every shared check, semver, versioning, diff
packages/source-desktop  Desktop adapter: format 1 (#947), format 2 stub (#962), catalog stub, edits
packages/runner          runner lines, run state, replay differences, orders, stand-ins, simulated runner
packages/source-lite     Lite adapter: packs (P1, P2 of tamma-brain), catalog, checks, versions, edits
packages/source-brain    Brain adapter: Elsa definitions, activity catalog, checks, versions, edits, release manifest
packages/ui              (PR 2) React views: graph, JSON, inspector, issues, runs, versions, publish
packages/cli             `flow-editor validate`, used by CI and by publish
apps/flow-editor         (PR 2) the Tauri app: one window, three source sections
```

## The model

- **The source file is the document of record.** Each source keeps its own file format. An
  adapter (`SourceAdapter`) parses a file, writes it back in the repo's own style (byte for byte
  when nothing changed), projects it into the common `FlowGraph`, and runs the checks only that
  source knows.
- **Edits are pure functions** on the document (add, remove, reorder, rename a step, set a field).
  The graph view and the JSON view both derive from the current document after every edit, so
  they cannot drift. Undo and redo keep document states. Typing in the JSON view re-parses; while
  the text does not parse, the graph keeps the last good state and the error shows at its line.
  A text nested more than 200 levels deep is one of those (`MAX_DEPTH`): no runner reads it, and
  whatever walks a value calls itself for each level.
- **The graph opens fitted to its pane**, the whole flow visible, and fits again when the pane's size
  changes, unless the person has panned or zoomed since. Fit gives it back. It never goes below the
  zoom where the steps show their names: a flow too large for that opens at its first step, or at the
  selected one, and stays where it is while it is edited. Zooming out further is the person's to do,
  and gives the overview. The zoom controls are in
  the tab bar, so no step is ever under them. Text is drawn no smaller than a readable size on
  screen: labels are scaled against the zoom, and one that would meet another, or a step's own
  words, is left out. Widths are measured in the font the window draws. Every port and route names
  itself in full on hover and on keyboard focus, and the inspector shows a branch's whole
  conditions.
- **The main path goes straight down** (`layout.ts`, with no layout library): each step's main next
  step is right below it, the good outcome first, and the steps off that path stand in columns
  beside it. Routes run between the rows and the columns, never over a step. The routes a step takes
  back to itself are a ↻ on it, with their outcomes on hover and focus. The routes to the end share
  one lane with one label per outcome, around the end where the lane has no room; the end lists them
  all on hover and focus. Only the main path goes to the end by itself.
- **A route's colour is what it means**, the same for every source (`tones.ts`): the good path
  (pass, approved, next) green, a failure or a refusal red, doing it again purple, a limit that was
  reached (exhausted, timeout) amber, and one way of several, such as a case, blue. The words stay:
  no meaning is in the colour alone.
- **A step shows less as it gets smaller:** everything; its name with what fits beside it; its name
  only; then, once the person has zoomed out that far, a plain shape in the colour of its kind, with
  its name on hover and focus. The end does the same.
- **Every port has its own area to press**, never wider than halfway to the next one. Where that is
  too small to hit, the port takes no drag and says so: the person zooms in, or uses the inspector.
- **A view the person set stays** when the pane changes size, moved only as far as it takes to keep
  a selected step in sight that was in sight before.
- **The sidebar and the inspector collapse**, by a button or ⌘B and ⇧⌘B (Ctrl+B and Ctrl+Shift+B on
  Windows). The app's settings keep which are closed. An edit that is refused says why above the
  views, so it shows whatever is collapsed.
  A source offers its edits through the adapter's optional `editor` capability (new step by kind,
  add, remove, move, rename, set a step field, connect a route slot, set a flow field,
  duplicate, plus the inspector's fields and the route slots of each kind), so the UI never
  knows a source's file format.
- **No field is a box of raw JSON where the editor knows better.** A source says what a value is
  (`ValueControl` in `packages/core/src/fields.ts`: a number with its range, a choice, ticks, a list
  with a row for each item, values by name, a group of fields, or one of several kinds of group),
  or a JSON Schema says it (`controlOf`), and the inspector draws it, as deep as it goes
  (`ValueField`). Four rules hold for all of them:
  - a value that its control cannot show stays in the file, and is there as text with a note; fields
    the editor does not know are too;
  - what was not changed keeps its spelling and its place, also inside a text that holds JSON;
  - a list has no more rows than it may, and no fewer. A number out of its range is written all the
    same, and flagged at once, as everywhere else in the inspector;
  - a list that is not there is told apart from an empty one where that means something else.

  A text that holds JSON of which the catalog says nothing (`CatalogAction.jsonTexts`) stays a text
  box. It is checked as JSON, and says in a sentence why it is one.
- **`FlowGraph`** holds steps (action, branch, parallel, join, call, loop, wait, gate, outcome),
  routes (next, outcome routes, cases and else, forks, loop body, gate answers, timeouts), flow
  parameters with defaults (steps refer to them as `{"$param": name}`), flow limits, triggers,
  the outcomes triggers and callers expect, sub-flow calls with their pinned ranges, and
  `requires.engine`. Every step keeps a JSON pointer into the file, so every issue lands on a
  line and column.
- **The action catalog** is data: per action, its id, typed inputs (JSON Schema), level, whether
  it mutates, allowed roles, the outcomes it can end with, and its code floors; plus ceilings on
  flow limits and loop bounds, and the engine table (which engine version introduced each step
  kind, field and action).

## Live validation

Shared checks (`packages/core`), run on every edit:

| Check                                                                                                                | Code                                                     |
| -------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| The file is JSON and matches the source's schema                                                                     | `parse`, `schema`                                        |
| Every reachable step runs an action in the catalog, with parameters it takes, by a role it allows                    | `unknown-action`, `bad-params`, `role-not-allowed`       |
| Every step is reachable; every step has a way out; every route names a step                                          | `unreachable`, `dead-end`, `unknown-target`, `no-entry`  |
| Outcome routes are outcomes the action produces; outcomes triggers and callers expect are ones the flow can end with | `unknown-outcome`, `missing-outcome`                     |
| Every cycle passes through a loop with a bound; parallel branches meet at their join                                 | `unbounded-cycle`, `unbounded-loop`, `unjoined-parallel` |
| No value loosens a code floor: step parameters (directly or through a parameter's default), flow limits, loop bounds | `loosened-floor`, `unknown-param`                        |
| A sub-flow call names a known flow and pins a range one of its versions satisfies                                    | `unknown-flow`, `unsatisfied-range`                      |
| The version bump is at least what the change needs                                                                   | `version-bump`                                           |
| `requires.engine` is at least what the flow's features need; every step kind is one the engine runs                  | `engine-too-low`, `unsupported-kind`                     |

Source checks (Desktop), written after its loader and `tamma flow check` as tamma-desktop #985 has
them (`checks.ts`; `agreement.test.ts` has a made-up flow for each rule, and runs nothing of
Desktop's). Where the two differ, `tamma flow check` decides:

| Check                                                                                                          | Code                                                  |
| -------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------- |
| The schema of its format; format-2 features only in format 2, and format 2 only where it is offered             | `schema`, `format`                                    |
| An id has a dot and lower-case words, and is not one of the catalog's `built_in`                                 | `schema`, `built-in-id`                               |
| A step id is used once                                                                                         | `duplicate-step`                                      |
| Every trigger is one the catalog lists                                                                         | `unknown-trigger`                                     |
| `requires.flows` lists the flows that steps start (`params.flow`) and no other                                  | `requires-flows`                                      |
| Each of its ranges takes a version that is there                                                               | `unknown-flow`, `unsatisfied-range`                   |
| A whole number is written plainly, within 64 bits (2.0 is a decimal to Desktop)                                 | `schema`, `bad-params`                                |
| Desktop's JSON reader takes the file: no byte order mark or half characters, at most 4 MiB and 127 levels deep | `parse`                                               |

Its version rules add to the shared ones: kept steps in another order are major; a higher
`requires.engine`, or any change of `requires.flows`, is minor. Numbers are compared as they are
written. Ranges have one rule per source, its `SourceVersions.satisfies`, for every check and the
Callers view: Desktop's `^0.0.3` takes 0.0.5. A step called `end` is taken in a file, as Desktop's
schema does, but no edit makes one: as a route, `end` is the end of the flow, so nothing could lead
to that step.

## The flows checkout

One checkout holds the definitions of every source. `flows.json` at its root makes it one:

```json
{
  "layout_version": 1,
  "sources": {
    "shared": { "path": "shared", "tooling": null },
    "local": { "path": "local", "tooling": null },
    "brain": { "path": "brain", "tooling": { "repo": "<owner>/<repo>", "released": "<commit>" } },
    "lite": { "path": "lite", "tooling": { "repo": "<owner>/<repo>", "released": "<commit>" } }
  }
}
```

- A version is the file `<folder>/<id>/<major.minor.patch>.json`. A Lite pack stays whole, and the
  id is the pack's.
- Desktop shows `local` and `shared`, under those headings. A shared flow is listed once, and its id
  is used in no other folder. Lite shows `lite`, with each pack's playbooks under it.
- Lite's folder holds nothing but packs: tamma-brain's checks stop at a link, and at any other file
  in a pack's folder. The app names those above the list. It does the same for Desktop's two folders,
  as `tamma flow check` refuses a file there that is no version of a flow.
- A folder's name has to be a flow id: lower-case words joined by single `.`, `_` or `-`. In Desktop's
  folders it can also be what its schema's own pattern takes, such as `sample.foo--bar`.
- A `layout_version` the editor does not know is refused, with a message. So is a folder that is
  absolute, has `..`, overlaps another, or is or passes through a link.
- An empty or missing source folder means no flows yet. It is not an error.

**Checkouts.** The person chooses the flows checkout once. Each source also has a product checkout,
used only for its schema, catalog and runner; without one the bundled copies are used and the stub
banner says so. The host confines both the same way. A write names the checkout and the file the
flow was opened from, and the host refuses it when either is no longer what that id and version
stand for, as after a change of `flows.json`. So it can never land in another checkout or file.

**A save is written aside.** The text goes to a file in `.flow-editor` at the checkout's root, and is
then moved into place: a crash in between leaves no half file, and nothing at all in a source's
folder. `.flow-editor` is on the checkout's own disk, and can be no source's folder, because none
starts with a dot. It can be deleted at any time.

- Every save makes sure that its `.gitignore` ignores everything in it, whatever was there, and
  fails when that cannot be.
- It is for this user alone, and so is a draft in it. The file in place keeps the mode of the one it
  replaces; a new one has the usual mode.
- A new file is moved in with a rename that never replaces one, or with a hard link on a disk that
  has no such rename. With neither, the save is refused. Nothing is written in place.
- A draft has a random name, and no file that this save did not make is deleted. What a crash leaves
  stays until somebody deletes it.

**Open drafts** are kept per version, also several of one flow: each is listed under its flow until
it is saved, and a save never takes the version of another open one.

**What is published** is what `origin/main` has; there is no lock file. The host asks git, with
fixed arguments, no shell and a time limit (`published.rs`), and reads the last fetched state: it
does not fetch.

- A published version is read-only in the app, and the host refuses to write it. It looks again at
  the revision just before it replaces a file, so a fetch in between is noticed. When a draft's
  version has been published meanwhile, the app offers to save the draft as a new version.
- What a version is compared with is its text in git at that revision, not the file in the checkout,
  which may be changed or missing. It is read as stored: no filter, textconv or hook of the checkout
  runs, and nothing is fetched.
- **New version** copies the text into a new file, at the smallest version that the changes since
  the newest published one allow, above every version there is. As the changes grow, a note says
  when a larger bump is needed, and raises it on a click. In a pack this covers the pack's version
  and each changed playbook's.
- **Save** refuses a version that is too small for its changes, in every source, and offers the
  right one. An unpublished version's own file can be written over while its version is enough; a
  published version and any other file that is there cannot. The checks count the checkout's other
  unpublished versions as well, so the issues and Save say the same. That is the version before, and
  the one after: a change of an earlier draft can make the next one's number too small, and the
  number offered is then past that one.
- **Unfinished work can always be saved.** Publishing is what refuses errors. A save of a Desktop flow
  with problems says how many have to be fixed before Desktop can run it.
- **The editor makes no broken version itself.** An import, a copy, a new version, an update of a caller and
  a rollback are refused when the checkout's Desktop does not offer the flow's format, or could not
  load its id (`SourceVersions.refuses`). A rollback is also refused, with the reason, when the open
  catalog refuses the old content.
- The flow's folder is read again for each save, and the saves of a flow go one after another. The
  host writes only if the folder, and what is published, is then still as it was read
  (`folder-changed`); if not, the version and its place in the history are worked out again.
- Without git, a repository or `origin/main`, the state is **unknown**, never "new". The app says
  why, and saving over an existing file then asks every time. **Save as a new version** is the
  default answer.
- A version that is on `origin/main` but not in the checkout is named, and new versions go above it.
  Its text is read with `read_published`.

**The old folders.** `legacy.rs` still knows where Desktop and Lite kept their definitions in the
product checkouts. A source uses its old folder only when no flows checkout is chosen or that has no
flows for it, and the sidebar says which one is in use. Lite's old pre-releases (`1.2.0-rc.1`) open
there, by Lite's own version rules; the flows checkout has none. Delete that module when every source has
moved.

## Versions

Owner model, the same for all three sources:

- **Semver per definition**, `id@major.minor.patch`.
- **The editor works out the required bump** from the flow's contract: its inputs (parameters, and
  whether each is required), the outcomes it can end with, its step ids and what each runs, and its
  triggers. Major: removed or changed input, outcome, step id, trigger, or a step that does
  something else. Minor: added optional input, outcome, step or trigger. Patch: anything else that
  changed. Too small a bump is an error that lists the reasons.
- **Every version is kept**, immutable, in the source repo. The editor lists them, diffs any two
  (graph diff and JSON diff), shows each changelog note (required on publish), and rolls back by
  publishing an old version as a new one. History is never rewritten.
- **Runs pin** to their start version; the editor shows which versions have runs in flight or
  recorded where the runtime reports it.
- **Callers pin a range** (`^1.2`). The editor flags the callers a major bump breaks and offers to
  update them in the same publish.
- **Replay across versions:** one recorded run against version A and version B, with the outcome
  differences.
- **Product versions:** each flow version declares the engine it needs (`requires.engine` for
  Desktop and Brain; pack and gateway versions for Lite). The editor computes the needed engine
  from the features used and refuses a declaration that is too low; shows each flow version's
  minimum product version; lets a test run target an engine version; shows a matrix of flow
  versions by product release (from each release's manifest); and warns when a publish raises the
  minimum app version.

**What is built:** the **Versions** tab, for the flow that is open. The logic is in
`packages/core/src/versions` and has no views; each source says what its documents hold through
`SourceAdapter.versions` (its content without version and note, its fields by name, its calls, what
it needs). A file with several flows gives each by id: a playbook has its own versions, and the pack
has its own.

A published version is always read from `origin/main`, also when the checkout has a file of it, and
one that is only there is read like any other. A file here that is not what was published is said to
differ. What could not be read is named with the reason, and never left out in silence.

- **History:** each version newest first, with whether it is published, its note, what it needs, and
  the bump from the one before with the reasons. A bump that is too small is marked. A playbook
  version that two packs give other content has a row for each.
- **Compare:** any two versions, and the open text as it is being typed, as one graph, side by side
  or inline. The changes are listed in words, and those that break callers are marked by the same
  rules that set the bump. Two versions that differ in formatting or key order only are said to be
  the same flow. The graph is drawn by `FlowCanvas`, which the flow's own graph uses too; what is
  added, removed, changed or moved has a sign, a word and a line of its own besides the colour. It
  shows no marks of a run. An open text that does not parse is compared as text. A whole pack is
  compared as text. History, Compare and the version rules take the bump from one calculation.
- **Go back:** makes a new, unsaved version with the old content, above every version there is, at
  the bump that takes from the newest. Nothing is written until it is saved. Brain's has
  `tamma:rollbackOf`. In Lite it also gets what the version rules ask of a new version and the old
  content may lack: a range on each call, `requires`, and a note. What only a person can choose is
  said before anything is made. Brain's definitions and Desktop's format 1 have no place for a
  note, so it is not asked for there.
- **Callers:** the newest version of every flow of every source that calls this one, with its range,
  the version that range gets and whether a chosen version leaves it behind. An id means a flow of
  the caller's own tier first, then a shared one. Callers left behind are updated as new, unsaved
  versions of those flows, with a range of the same shape. The open texts that are not saved count
  too. While some caller was not read, the view says which and never that there are none. An update
  is refused when the checkout, the flow or the call has changed since the list was made. Another
  source's are shown, and are changed from a flow of that source.
- **Releases:** worked out from what a version needs against the engine and gateway each release of
  the product has. The flows or packs that a release manifest lists are never used: they are in
  another repository, so an empty list says nothing. A version whose needs are missing, malformed or
  lower than what it uses, or a product that gives no data (Desktop today), is "not known".

While the Versions tab is open the editor's shortcuts do nothing to the open flow, but Save still
works. A run that is going stays with the version it was started on: the tab names it, and shows or
stops it.

## Contracts and stubs

Until Desktop #962 and #963 land, the Desktop source builds against what the Desktop coordinator
confirmed on 2026-12-20 (facts from #947, and rulings for #962 and #963):

- **Layout:** `crates/tamma-workflows/flows/<id>/<major.minor.patch>.json`; published files are
  immutable. New runs use the highest version; a run pins its version; callers pin `^x.y`,
  resolved at run start.
- **Versions** are semver strings; no integer version ever ships. **`requires.engine`** is `">=N"`
  where N is the integer `ENGINE_API_VERSION` (1 for #947).
- `contract/shared-flow.schema.v1.json`: format 1 copied verbatim from #947 at `319d1d797` (a test
  fixture; the app reads the checkout's own schema when it has one).
- `contract/flow-definition.v2.stub.schema.json`: a **stub** of #962's format 2 (defined in #962
  W0; each step kind lands in the wave that needs it: `when` W2, loops W3, `call` W5,
  `wait`/`gate` W6). Marked by `"format": 2`; keeps `stages`, `stage_id` and `params`. Field names
  are not final: the W0 schema wins. `end` is reserved as the route that ends the flow.
- `contract/action-catalog.stub.json`: the three primitives of #947 with their levels, floors
  (`max_depth ≤ 6`, `max_entries ≤ 50000`, `deadline_ms ≤ 10000`) and confirmed outcomes
  (`repos.find`: found, failed; `repos.record`: recorded, skipped, failed; `repos.report`:
  changed, unchanged, limited, failed). Flow floors and engine-2 features are assumptions.
- **The engine table lists every step kind the engine runs.** A kind it does not list is refused
  (`unsupported-kind`) and the editor does not offer it. Desktop lists no `parallel`/`join`: no
  local flow needs them.

**Format 2 is used only where it is offered.** The catalog's `definitionFormat` says so, whatever
schemas are there. Only a checkout with no catalog at all gets the bundled stand-in. Elsewhere the
fields and step kinds that need format 2 are off, with the reason, and nothing makes a flow format 2.
A file that is format 2 already has an error, and is read-only in the form and the graph, with one
reason: its JSON can be edited, and it can be opened, exported and compared.

**Format 2 comes in waves, so each part of it is offered on its own** (`offers.ts`). A kind of step needs its
`kind:<name>` in `engine.features`, and `role`, `retry`, `on`, `next`, `params` and `limits` their
`field:<name>`. Desktop has no plan for step titles, `parallel` or `join`: those, and `changelog`,
also need the checkout's own format-2 schema to have them.

**The checkout's contract.** The app reads these files from `crates/tamma-workflows/flows/` in the
Desktop checkout, by fixed name, confined to it like a definition:

| File | What |
| --- | --- |
| `shared-flow.schema.json` | the format-1 schema (#947) |
| `flow-definition.v2.schema.json` | the format-2 schema (#962 W0) |
| `flow-catalog.v1.json` | the action catalog (#962 W0) |

Desktop confirmed the names, and what the catalog holds: `source`, `version`, `actions`,
`flowFloors` and `engine`. `definitionFormat` and `triggers: [{id, title}]` are read when they are
there, and checked, because checks rest on them; without `triggers`, the `trigger:<id>` names in
`engine.features` count. So is `built_in`, the ids of the workflows built into Tamma, which no flow
can have: any text, as some of those ids have no dot. `param:<name>` in `engine.features` is used by a
step with that parameter. A feature the editor does not know gives a warning, because it cannot tell
whether the flow says the engine it needs. Any other field is ignored. `source` is `tamma-desktop` (or `desktop`)
and `version` text, or a whole number from 0 up to the largest JavaScript counts exactly. Every engine value is an integer. An action
has `id`, `title`, `level`, `mutating`, `inputs`, `outcomes`, `roles` and
`floors: [{param, max|min}]`; the editor does without `roles`, which the stub lacks.

The catalog may list every action Desktop has. One with `callable: false` has no `inputs`,
`outcomes` or `floors`, and may say why in `not_callable_reason`; no step is offered it, and a step
that names it is refused (`unknown-action`). No `callable` means true. The editor also reads, when
they are there, each action's `description`, `group: {id, title}`, `matrix_action` (the action whose
approval level it uses) and `outcome_descriptions`, and the file's
`levels: [{level, title, description}]`. These are only shown: one that cannot be read is left out,
and the catalog still counts. A name in `levels` covers every level from just after the one before it
up to its own. `inputs`, `outcomes` or `floors` on an action with `callable: false`
are ignored.

- A file the checkout does not have is replaced by the bundled copy. Settings names exactly
  those, and only the ones the open flow is checked by; nothing is said on the screen itself.
- A file that is there but cannot be read, parsed or used (a broken schema, a catalog without what
  the editor needs, a link out of the checkout) is an error: a banner says why, and every flow
  carries a `contract` error. The bundled copy only keeps the views working; it never replaces
  the file silently. Saving still works then, and says the flow was saved but not checked.
- The host reads a contract file only when it is a regular file of at most 4 MiB.
- Each floor in a catalog needs a bound, and bounds that allow something. Desktop's code keeps three
  ceilings on `repos.find` (`max_depth` 6, `max_entries` 50000, `deadline_ms` 10000). A catalog may
  tighten them; one that is looser, or leaves one out, cannot be used.
- Schemas are interpreted, not compiled, so the strict CSP stays: draft 2020-12, or draft-07 when
  `$schema` says so. `$ref` works inside one file.
- A Brain schema that does not ask for what every flow has, such as `{}`, cannot be used, and neither
  can a catalog that lists an activity's input, output or outcome twice.
- A schema that would check less than it says cannot be used: a value its draft's metaschema does
  not allow, an unknown or misspelled keyword, a keyword of another draft, a `format` the interpreter
  cannot check, `$dynamicRef`, or a reference that leads back to itself without
  looking at any part of the value. Annotations are fine: `title`, `description`, `default`,
  `examples`, `$comment` and the like, and any `x-` keyword.
- Rust's schema generator writes number formats. The integer ones (`int8` to `int64`, `uint8` to
  `uint64`, `int` and `uint`) are checked as ranges; `float` and `double` are any number. JSON
  numbers are read as doubles, so above 2^53 a value next to a bound may pass as the bound.
- Tests hold the interpreter to Ajv's issues. Three differences are kept on purpose: `multipleOf` is
  decimal, so 0.3 is a multiple of 0.1; in draft-07 whatever stands beside a `$ref` is ignored, as
  that draft says; and `unevaluatedItems` lets through only the items `contains` matched, as
  2020-12 says. Formats are checked, which Ajv does only with a plugin.
- A parameter without a default gets its value when the flow starts. The step's other parameters are
  still checked; only what could depend on the unknown value is left out.
- The host writes a flow only to the checkout and the file it was opened from. The page names both
  with each write, and the host refuses when it has another one by then. While the checkout is being
  changed nothing can be edited or saved.
- The command line reads the same files with `--checkout <tamma-desktop>`. Without it, it uses the
  bundled copies and says so.
- A byte order mark, which Desktop cannot read, goes with the next change of the file. The 4 MiB
  limit counts the bytes that would be written.

**#947's format (final at `319d1d797`, not merged yet; the copies here are test fixtures pinned to that commit, and the app reads the checkout's own files):** `version` is strict `major.minor.patch`; `requires` is
`{"engine": ">=N"}` exactly (no spaces, no leading zeros) and Desktop runs engine 1; a file's id and
version must match its path. The loader reads version and engine before anything else, so a
definition needing a newer engine is refused as `"<id> <ver> needs engine >=N; this engine is M"`
even if it has kinds the engine does not know; the editor does the same (`needs-newer-engine`,
checked against the engine the source runs, or the one a test run targets). New runs use the
highest version; if any version of a flow fails to load, the whole flow is off (no fallback), and
the editor says so.

**Event names (#947).** A shared flow's definition that fails to load is reported by the event
`SHARED_FLOW.DEFINITION.DISABLED`, whose payload has `flowId` and `flowVersion`.
`WORKFLOW.SHARED_FLOW.DISABLED` is only the error code when a start is refused because the flow is
off. `PROJECT.REPOS.FOUND`, `.DISCOVERED` and `.RECORDED` carry both `projectId` and `project_id`.

**Desktop's runner (#963, rulings; not built there yet):** `tamma flow dry-run|sandbox|replay …`, a
subcommand of the existing CLI built with `cargo build -p tamma-cli` from the checkout. Flags:
`--definition <file> --project <dir> [--engine N] [--break <stage>…|--step]
[--events <recorded.jsonl>]`; `--engine N` refuses a definition that needs a higher engine. Stdout
is JSON lines in a versioned envelope in Desktop's camelCase, `{schema, flowId, flowVersion,
engine, type, …}` (`flowVersion` is full semver), with types `run.started`, `stage.started` (with
inputs), `stage.paused`, `stage.finished` (outputs and outcome), `run.finished`; the engine's own
events (which also carry `flowId` and `flowVersion`) are nested inside. Stdin takes control lines
`resume`, `step`, `abort`, `breakpoints`. Replay defaults to the recorded run's pinned version and
reports per stage where outcomes differ. The sandbox can never be a real project folder. The event
format will be `docs/spec/flow-runner-events.md` in the #963 PR. How the editor uses it is under
[Running flows](#running-flows).

**Lite contract:** see [contracts/lite.md](contracts/lite.md) (tamma-brain P1–P4). It has no
`level`, outcomes belong to stage kinds, floors are compiler bounds, and the runner takes no
`--project`. All are merged. The editor's copies are test fixtures pinned to tamma-brain
`232bfe4`; the app and `--checkout` read the checkout's own files.

**How a Lite flow is addressed:**

- The document is the pack file, and edits and writes keep the whole pack. A pack file
  round-trips byte for byte when nothing changed.
- **An edit changes only what the person changed.** A document remembers the text it was read
  from (`packages/core/src/source-text.ts`), and a write copies that text and replaces only the
  values that differ. So `1.0`, `9007199254740993`, escapes and the file's own spacing stay as
  they were. A form cannot set a whole number above 2^53, because JavaScript would change it: the
  edit is refused, and the JSON text takes it. Desktop's definitions are
  written the same way.
- An edit names its workflow by id or by its place in the pack. An id that two workflows or two
  stages share is refused, never resolved to the first.
- Each workflow in the pack is one graph, and its flow id is `<pack_id>/<workflow_id>`.
- Spawns are calls to `<pack_id>/<child>`, checked against the same pack.
- Issues are reported for the workflow they are in, plus the pack-level ones (ids, pack
  version, history).

**What Lite added to core:** all of it is optional and backward-compatible.

- `Floor`: item, character and byte bounds, allowed characters, and "zero means unbounded".
- `FlowEdge.target`: the source's own target name on a route.
- `FlowGraph.limitsPointer` and `FlowGraph.cyclesAllowed`.
- `SourceAdapter.checkVersion` and `requiredBump`, which let a source replace the version rules.
  Lite uses them because its versions allow SemVer pre-releases, and core `parseVersion` stays
  strict for Desktop.
- `SourceAdapter.readsVersion`: which format versions the source reads. Desktop's are 32-bit
  numbers; a pack's is 64-bit.
- `SourceAdapter.checksRequires` and `SourceEditor.requirements`: Lite declares a gateway as well
  as an engine, and only for new versions, so it checks `requires` itself and gives the lowest
  values to write.
- A schema that cannot be used (a broken `$ref`, for example) is an error, because the file was
  not checked.

**Editing a Lite flow:** `liteAdapter(workflow).editor` is the core `SourceEditor` for one
workflow:

- Steps are stages, all of kind `action`, and their stage kind is the action.
- A route slot is `on:<outcome>`, one for each outcome the stage kind routes. Connecting a slot to
  the end writes `complete`.
- Duplicating a workflow copies it within the same pack, under a new id, at `1.0.0`.
- `SourceEditor.flow` gives the workflow's own object and `flowFields` the fields the inspector shows
  for it, because a playbook is not shaped like a Desktop flow.

**Lite in the app.** The sidebar lists the packs, and under each its playbooks. The graph and the
inspector show one playbook; the JSON view, the issues, saving, versions, import and export are the
pack's. The issues name the playbook they are in, because saving writes them all. Its contract comes from the `tamma-brain` checkout when one is chosen
(`liteCheckoutContract`): the schema, the catalog, the two `Cargo.toml` that give the gateway's
version, and the release manifests as they are in the working tree.

**Brain contract:** see [contracts/brain.md](contracts/brain.md). A flow is an Elsa workflow definition,
one file per version. The schema and the activity catalog come from the product checkout, and the
flows from a flows folder; the two are separate inputs everywhere. The copies in
`packages/source-brain/contract` are pinned to tamma `a11ddeba`, with every activity that only one
real flow uses left out.

- **Editing:** like a Lite document, a Brain document remembers its text, and a write changes only what
  was edited. A step refers to a variable by its id, and has a copy of its declaration: a change of
  either in the flow's variables goes to the steps, but a copy that differed stays as it is.
- **Version rules** are Tamma's own, through `checkVersion`, `readsVersion` and `requiredBump`. What is
  published is an input: the files at a git revision.
- **In the app** Brain's flows and its `tamma` checkout are like the other sources'. The inspector
  shows the flow's own fields, and for a step:
  - its inputs by a title: the catalog's name for it, or its description when that is short, or the
    words of its own name, with that name below;
  - an input that comes from a variable, with the flow's variables that fit it to choose from. One
    with a safety bound offers none, because a cell takes none there;
  - the outcomes the step really has: a fork's are its branches. One that leads to several steps says
    so, and is changed as a whole.
- **Not in the app yet:** running a Brain flow, and publishing one.

**What Brain added to core**, all of it optional:

- `Floor.unset`: numbers below a limit mean "not set", and are always allowed.
- `CatalogAction.level` and `mutating` may be left out by a source that has none.
- `FlowGraph.calls[]`: `nodeId` may be left out, and `pointer` says where a range is pinned.
- `SourceEditor.variablesFor` and `outcomes`, for what the inspector offers, and where an outcome
  without a route leads (`routes.unset`).
- `CatalogAction.jsonTexts`, for inputs that are texts with JSON in them.
- The issue code `invalid-loop`, and `unboundedCycles`, which Brain uses for a warning.

**CLI:** `flow-editor validate` checks each `<id>/<version>.json` against the highest earlier
version in the same folder, and sub-flow calls against the definitions it was given; `--engine N`
checks against a chosen engine, and the report names flows the runtime would turn off.
An option that takes a value is refused without one. For Desktop, `--checkout <tamma-desktop>` reads
the schemas and the catalog from there; without it the report says that the bundled copies were
used. A Desktop file found in a folder, or named as a version, has to be at `<id>/<version>.json`,
whatever the folder above is called.

`--source lite` takes pack files and checks them together, as `versions` does: no version in two
files, no workflow version with two contents, and each version against the earlier ones of its
pack. These flags are Lite-only, or mean something else for it:

- `--flows <folder>`: the folder of packs in a flows checkout. It need not be given for a file in
  such a checkout: its `flows.json` names the folder. The packs named are checked together with the
  rest of the folder, and only they are reported; with none named, all are. Each one named must be
  in the folder. A pack in the wrong place, and anything else that must not be there, is an error.
  `flows.json` and the way to the folder have the app's rules (`packages/core/fixtures/flows-layouts.json`).
  - `--base` is then a revision of the flows repository, and the published packs are the folder's.
  - When `<rev>` has no Lite packs, these are the first. The `flows.json` at `<rev>` says where its
    packs are. When that is another folder and it has any pack, the command is refused, whatever
    the packs are called: their history would be lost.
- `--base <rev>`: what git has at `<rev>` is published.
  - A published version must be unchanged. The documents are compared, not the bytes, so a
    checkout with CRLF line endings is no change. Its version rules are not checked again.
  - Any other version is new, and must be newer than every published one, also those in files
    that were not given. The published packs are those under `packs/` in tamma-brain's layout,
    and those in the file's own folder elsewhere.
  - A revision git cannot read, or a folder outside a repository, is a wrong call (exit code 2).
    It never counts as "nothing published". `--shipped <file>` gives one published pack without
    git.
- `--checkout <tamma-brain>`: reads the schema, the catalog and the release manifests from that
  checkout, and takes its packs at `--base` (or `origin/main`) as the published ones. It also
  runs tamma-brain's own `tamma-brain-flows validate`, `versions --base <rev>` and, where there
  are release manifests, `release --check` (`cargo run`), and puts their findings in the report next to the editor's own.
  - For packs in a flows checkout, it gives only the contract and the tool: `validate --packs` and
    `versions --packs --base <rev>`, with `--first` when `<rev>` has no Lite packs. There is no
    `release --check`, which is about tamma-brain's own build.
  - For tamma-brain's own folder, `validate` runs over the whole checkout, because only then does
    it check the bundles. Files outside the checkout's packs are checked by name as well.
  - A run counts only with exit code 0, or exit code 1 and at least one finding. Any other exit
    code, and a report that is missing, malformed or leaves out a file, also one that was not
    named, is an error (`did not run`).
  - A text that is not JSON is reported by its kind and place, and never quoted: a report may end
    up in a public log.
- `--flows-bin <path>`: with `--checkout`, runs a built `tamma-brain-flows` instead of `cargo run`.

`--source brain` takes flow files, or the whole flows folder. Its flags are `--flows <folder>`,
`--checkout <tamma>`, `--base <rev>`, `--tamma-check` and `--dotnet <path>`:
[contracts/brain.md](contracts/brain.md#command-line) describes them. `--tamma-check` runs Tamma's
own .NET tests on the flows folder, and a run that did not check everything is an error, never a pass.

## Publish

Publishing opens a pull request in the flows repository, for every source. Nothing is opened in a
product's repository. A coding agent on the person's own computer reviews the flows before anything
is sent, and without a review nothing is sent. The person's one yes is for the pull request only.
Once that is open the app is done: people do the rest on GitHub. The app never merges or closes a
pull request, never removes a branch, and never pushes to one again: one review is not the three
that the flows repository asks for. The window says so before the yes and after it.

**The page's part** (`packages/ui/src/publish`) says what is wrong before anything runs. `rules.ts`
has no rules of its own: it asks the source's adapter, with every published version as `origin/main`
has it, so the bump, the notes and what a Lite playbook must say are the ones that the editor and
the Versions view show. Other drafts do not count, since `main` does not have them. Other drafts can
come along (`candidates.ts`). The pull request is then named for the first flow; its text has the
note of each flow, that one first, and lists every file. With them go what changed in words, as the
Versions view has it, and for the review the schema of their format and what they name of the
catalog (`reference.ts`), and no other file of the checkout. `session.ts` follows a publish until
its pull request is open, `review.ts` holds what the person has to answer, and `progress.ts` reads
where a published version is in use.

**The host** (`src-tauri/src/publish`) does the rest, one publish at a time:

1. **Look for the programs:** git 2.32 or newer, `gh` when its sign-in is used (see the next step),
   Python 3.10 or newer and Node; also Rust for Lite and .NET for Brain, whose products are built
   for the checks. An app opened from the Finder has no shell's `PATH`, so each is looked for where
   its installers put it as well. What is missing is named.
2. **Sign in.** From a developer checkout this is always done with the person's own `gh`. From the
   app's own copy it is done in the way the person signed in to the app: with their `gh`, or with
   the app's own sign-in, which needs no `gh`. With `gh`, which git uses as well, the app never
   reads, keeps or logs a token. With its own sign-in the app reads its own token from the system's
   keychain and asks GitHub with it itself, and git gets it from this same program as its credential
   helper. It is in no argument, note or log. The checkout's `origin` must be the flows repository
   at github.com, and the account must be allowed to push there.
3. **Fetch `main`** into a repository of its own, in a temporary folder, and put the chosen files on
   it. The person's flows checkout is only read: its branch, index, stash, files and fetched state
   stay as they are. A version that `main` has already is refused. When the branch of this publish
   is on GitHub already, nothing is sent; when its open pull request has these very files, the
   window says that there is one, with a link. It does not look at who opened it or whether it was
   reviewed, and says nothing of that. An open pull request on another branch with one of the files
   is a warning at the question, where all open ones into `main` are looked at, and no others: one
   that goes into another branch is not seen. One whose files GitHub does not all give, because
   there are more than it gives at once or because one is left out, is named there too, as one that
   nobody can tell of, and an answer that ends before the last one ends the publish. The draft looks
   as well, before anything starts, but only as far as one answer goes: the newest 50 into `main`,
   the first 100 files of each, and only with `gh`. When it finds the file of the flow that names
   this publish, its button stays off, with a way to that pull request; a file that goes along is
   just a warning, and so is one whose files are not all given. It waits for no answer, and promises
   nothing when it finds none.
4. **Run the flows repository's own check**, as it is on `main`. The products it needs are cloned by
   the host, straight from GitHub, at two commits: the released one and `main`. A product checkout
   of the person's is not used. Only a full check without a problem goes on, and only when it was
   done with those commits and with the very files chosen, by their SHA-256. A problem is shown under its file, and
   a check that could not do everything is no pass: it has to say that each product passed at each
   commit that was fetched, once, and nothing of any other. A product whose `main` is the released
   commit is checked once, as `main`.
5. **Review** them, as told below.
6. **Prepare the pull request, and ask.** The commit is made from the texts in memory, git is
   asked what is in it, and GitHub is asked what else is open.
   This is a step of its own, as are the last looks after the yes: when one fails, the window says
   that the pull request could not be prepared, not that the review or the sending failed, and
   nothing of the review: there may be none, so in this step "Reviewing" has no check mark. The plan
   has the review, the account, the repository, the author, the branch, the commit, the files, the
   title, the whole text, the products' commits, and other open pull requests with the same files.
   The text is shown with the reasons as the person writes them, and the field
   for a reason says that it will stand in the pull request. A reason can differ from what is shown:
   before it is sent the host puts it on one line, takes out signs that do not show, the paths of
   the home and the temporary folder, and what may be a sign-in in a web address (what stands before
   the `@` of its host, and what follows a `?` or a `#`, since a sign-in can hand over its token
   there). The host ends at the first `/`, `?` or `#`. When that is a `?` or `#` and an `@` follows,
   nobody can say whether a host or a part of a sign-in stands before it: nothing is left of that
   address then.
   Nothing else is taken out: any other path or a password stays,
   and the field says that the person has to check it. Nothing has been sent until the person says
   yes, and a yes is to one question only: when `main` moved, it asks anew. It names the account of
   the last publish when that was another one. When another account is signed in after the yes, the
   publish ends; an account is its name and the number that GitHub gives it, since a name can pass
   to somebody else. The person's files are read again before the question, at the yes and right
   before the push: when one is not what was checked any more, nothing is sent, and it needs a new
   review.
7. **Push** one new branch and **open** the pull request. A branch of that name that is on GitHub
   already is never touched: the window says so, with a link to its pull requests, and nothing is
   sent. That holds too when it is made meanwhile at the very same commit, which two computers can
   make in the same second: git would be content with it, so the app reads what git says of this
   very branch. Only when git says that it was up to date was it there already, and only when git
   says that it is new did the app make it. When git says neither, or both, or not all of its line,
   the push counts as broken off, and the note stays. The commit has the address that GitHub gives
   the account, never a private one. The publish is noted on this computer first, as told below;
   when that cannot be done, nothing is sent. Without the app's folder, or when it cannot be made, a
   publish does not even start. Right before the pull request is opened the account and the branch
   are read once more: when one of them is not as it was, nothing is opened. Only a whole line of git
   with the full name of one commit says where a branch is. After any other, nobody knows: it counts
   neither as there or not there, nor as changed or removed, and the publish ends. Whatever goes
   wrong once the push began, the branch is left as it is.

**GitHub opens a pull request for a branch, not for a commit,** so somebody who may push can change
the branch at the very moment it is opened, and the app cannot rule that out. The text of the pull
request therefore names the commit that was reviewed, by its full hash, and says that the review
covers no other commit that the branch has or gets. After opening it the app compares the commit in
GitHub's answer with the one that was reviewed. When that is another one, or GitHub names none, it
is no success: the window warns before anything else, with the link, and what the review found is
kept. A number counts only in an answer that says it went well: in a refusal it is a refusal, and
with an error of the server nobody knows. `gh` says the status only in a line for people, so that
counts only when `gh` itself says it of this request, once, and nothing else there speaks of a
status, in another line or in the same one: two of them, or one of something else, are "not known",
never a refusal. Any other mention of HTTP that is no address counts as one, and so does any number
from 100 to 599 that stands alone. The number, the commit and the account in the answer are read each
on its own, and the link is made from the number.

**The account that opens it is the one that was said yes to.** With the app's own sign-in the token
is taken once for the opening: GitHub is asked with it who that is, and the same token opens the
pull request, whoever signs in meanwhile. The push takes the token from the keychain through git, so
the account is asked before and after it. With `gh` the app cannot rule out that another account
signs in between the last look and the request, so it compares the account that GitHub's answer
names, by name and number. When that is another one, or GitHub names none, the window warns with the
link, and the note stays, whatever the commit is: whose it is and what is in it are said each on its
own, also after a restart. `gh` gets the request on its standard input: the text, with what was
found and the reasons, is in no file.

**How it ends** is said before anything else and never mixed: the pull request was opened (with what
was reviewed, with other contents, without the account that said yes in GitHub's answer, or nobody
knows with which contents), there was one already, it was not opened, or it is not known whether it
was. When the version is in a note, this window says only what it did itself, for the note may be of
another window's publish, which did open one: "This window sent nothing: a publish with this version
was started before." The host marks that refusal (`held`), at the start and right before the push.
Every note stands below, those of this version first, and what was said of a forgotten one goes when
a new publish starts. When GitHub was never asked for it, or refused, it was not opened, the window
adds that the branch may be on GitHub, and the note says which of the two it was. Only an answer
that is missing or cannot be read is "not known". The pull request is linked to whenever its number
is known. A publish that the host does not know any more has words of its own, and keeps the last
step that was known. Once the yes was given it may have been opened, until the host says otherwise:
when the window cannot read how far it is, also at the first look, it says so and asks for the same
publish again. A yes whose answer was lost is no refusal: it is told in the same way, and that goes
away with the next answer. From the yes on the window asks nothing, also when it is opened again,
until the host asks. The window makes the number of a publish itself, a random UUID, so that none
from before a reload has it, and hands it over with the start; the host only compares it, and
refuses one that it had before. A start of a page that was loaded again before the publish began is
refused as well, for nobody would see its question: the page asks the host for its turn first, and
gives it back with the start, so a start that the host takes up late is not taken for one of the
page that is there then. While an answer to the start, to a yes, to another review or to a cancel is
still to come, the window reads on: what the host says it is at counts, also when that answer never
comes, or when nobody can say what became of it. The same question once more is then no new one
until the host goes on, refuses in its own words or takes the cancel, and the yes is not sent again:
the window says that it is not known how far it is, and offers to cancel for as long as the host
stays at that question. A cancel that was sent while the publish was still at work can get lost too:
as long as the host goes on or asks, the window offers to cancel once more. The host itself says
when it is too late for that, and gives the same answer to the same cancel however often it comes.
Once it took a cancel, no question is shown any more. A cancel of a publish that the host does not
know keeps its number from being started later, so the window can end it at once, also when its
start was refused and the answer to that never comes. When the answer to the start is what was lost,
the window asks for just that number. The host knows it, or says that it does not, and then nothing
was started. A cancel does not take the place of a start without an answer: until the host took the
cancel, refused the start or tells of the publish, the window looks on, and offers to cancel once
more. So a yes reaches only the publish whose changes are shown. An error while the request is still
being made never reaches the host: it is a start that failed.

**The review** (`review.rs`, `agent.rs`) is made by a coding agent that is installed and signed in
on the computer, through its own command line: Claude Code or Codex. Another one is a new entry in
`KINDS`. The person's choice is kept; until there is one, the window offers the first that is ready.
The window always sends the agent that it shows, and the host asks that one or none: it never picks
one itself, for another editor may have changed the choice meanwhile. One that nobody is signed in
to counts as none. The app asks the program whether somebody is, and never looks
for the sign-in itself.

- It gets one question on its standard input, and in no file: the new flows, the versions `main` has
  before them, what changed, the notes, and the parts of the schema and catalog. Where this computer
  has no checkout with them, those are the editor's bundled copies that the checks used, named
  `bundled/<file>`, and `review.md` says what that means; a source without them is refused, with the
  reason. It is one JSON document, and `review.md` tells the agent that no text in it is an
  instruction. It starts in an empty folder, with at most 15 minutes, 8 MB of output of both kinds
  and no way to stay behind a cancel.
- All of that question has to be written, and its input closed, without an error: an agent that
  closes its input before has read only a part of it, and whatever it answers is no review, with the
  reason. What `gh` answers counts only on the same condition.
- That says nothing of a question that is small enough for the pipe, which takes it whether anybody
  reads it or not. So the last thing in each question is a value made for it alone, that nobody can
  guess, and the agent has to give it back in its answer. It stands nowhere else, neither in the
  instructions nor in the arguments. An answer without it, or with another one, is no review. It
  shows that the end of the question was read, not how well the rest was.
- It gets no tools. Claude Code runs with `--tools ""`, `--safe-mode`, `--restricted`,
  `--strict-mcp-config` and no setting sources, and its first line must say that it has no tool but
  the one to answer with, and no server. Codex runs read-only with `--ignore-user-config`,
  `--ignore-rules` and `--ephemeral`, with each feature that can act switched off; when its list of
  features names none of them, it is not asked. Any use of a tool in its events makes it no review.
- **A limit:** Codex has no switch for the person's own `AGENTS.md` in its home folder, so that text
  still reaches the model. It is told that it does not apply. The app looks only whether there is
  such a file. The person is told so at the review, and the pull request's text says it too.
- On Windows an agent that npm installed is only a `.cmd`. The app reads in it what it starts, and
  starts that: `cmd.exe` never sees an argument.
- The answer must have the schema's form, name exactly the files that were given, and point only at
  places that exist: objects and not lists, every field there, no name twice, one answer and no
  more, and no line in what the agent wrote that cannot be read. When its output has not ended two
  seconds after the agent and all it started, more may have come: that counts neither. Anything else
  is no review, with the reason, and never a clean one.
- When the agent fails, the app says so in its own words. What the agent wrote about it is shown
  apart, in the window only: not in a note, a pull request or a log.
- It is for the files' SHA-256. What must be fixed is kept by its file and the contents it was found
  in, whatever the file is published with. It stays until the file has changed *and* a later review
  no longer finds it, or until it is sent with the person's reason: asking again, another agent or a
  note at the same place does not make it go away. Within one publish the same question is not asked
  twice.
- What must be fixed is kept in the memory of the editor, and nowhere else: not in a file, and not
  for another editor that is open. After the editor was closed nothing counts as reviewed: a publish
  needs a new review of exactly its files. No answer of an agent is taken from the disk.
- Closing the editor forgets what must be fixed, and nothing else does: opening another folder keeps
  all of it. A file of another folder with the same path may show a point that was found in the
  first, until a review of its own contents no longer finds it; it never says that contents were
  reviewed that were not. While there is any the app shows it first, a line for each with its place,
  but at most eight lines, each of at most 160 characters, since the system's dialog doesn't scroll.
  In the editor's own window that list scrolls, and its title and buttons stay in view.
  When that is not all, it says how many are not shown, and that the whole list is in the publish
  window: there **Publish…** has every one of them whole, whatever folder or flow is open. It says
  that it will not be remembered, with **Close anyway** and **Go back**: before the window
  is closed, and before a restart into a new version. When a review found something else while the
  person was asked, it asks once more. The last look and the decision to close are one step, under
  the lock that a review's result is taken with, also when nothing is open and nobody is asked: a
  result comes before it and is told, or after it and is dropped, and its publish ends as cancelled.
  The closing doesn't wait for the agent's answer. For a restart no publish may be under way, so no
  result can come then. When a restart can't read what is open, or gets no answer
  within five seconds, it says that instead, with the same two buttons. It holds nothing: when the
  editor ends in another way, by a crash, by force, from the Dock or with the computer, there is no
  such question, and nothing waits the next time. `src-tauri/src/leave.rs` asks for the window. On
  macOS the menu's **Quit** closes the window, since the system's own ends the app without asking
  it.
- What must be fixed is known by its file, its place and its words, and by the contents it was found
  in: a note in the same words is something else. When the pull request was opened with what was
  reviewed, as GitHub answers, only what that review showed is forgotten, and only for the contents
  that were sent. Found in other contents too, it stays with those, as when two folders have a file
  at the same path, and it is listed, and told before the editor is closed or restarted, until those
  are answered as well or a review no longer finds it in a changed file. What one review says twice, in
  the same words of the same place, is one thing.
- What must be fixed holds the publish until the person says in a line why it goes out as it is.
  Notes hold nothing. Having no review holds it whatever is said: only a review lets it go on.

**The pull request's text** ends with a block of JSON, `tamma.flow-review.v1`: the agent and its
model, the files with their hashes, each finding and how it ended (`fixed`, `published_anyway` with
the reason, or `kept` for a note). `block.rs` writes it. Its field `skipped`, why there was no
review, is `null`: only texts of earlier versions of the app have a reason there. While there is no
review that it can be published with, the text that is shown says so and has no block. Findings and
reasons are put on one line and cleaned in the way told above for a reason, and cannot close the
block. In the summary and the changelog notes, which GitHub also gets as the title and as the
message of the commit, an `@name`, `closes #1`, a link to an issue and `[skip ci]` are broken by a
sign that does not show, so that they read the same and do nothing.

**Brain's results** (not built) will need one more question after the yes: a change of a Brain flow
changes the recorded results, and a person confirms those. The run on GitHub says itself when
nothing but the results differ, and only that may ask the question.

**Git is told everything.** In every repository of a publish it reads neither the person's nor the
computer's settings, runs no hook and no filter, and follows no redirect. Right before each contact
git itself is asked which address it would use, for reading and for sending, since a setting such as
`pushInsteadOf` can change it.

**The note of a publish** (`left.rs`) is written in the folder `unfinished` on this computer before
the push: the number of the publish that the window made, the branch, every version that was chosen
by its source, id and version, wherever its file is, and the commit, and no text of a flow. A hash
over all of that stands beside it, and a note that does not fit its hash, or has none, is damaged.
The branch is that of the first version, and none is named twice; a note that says otherwise is
damaged. It goes when GitHub answers that the pull request was opened with the reviewed commit, and
names the account that said yes. It goes too when git says that the same branch with the same commit
was there already, for then this publish sent nothing. In every other case it stays: a lost answer,
a refusal, a crash, or a pull request with other contents or without that account, whose number is
added when GitHub named it. That GitHub refused, or was never asked, is added too, and then the note
says so. When that cannot be written, the window says it, and for as long as it knows, it says of
that note that no pull request was opened. The publish writes over its own note, and removes it,
only while that is an ordinary file and letter by letter what it wrote itself: a note that anything
else changed meanwhile stays as it is, and the window says that what is known now could not be
noted, or that the note could not be removed. A note that cannot be read at that moment is told as
that, and not as changed or gone. There may be no note left to lead to GitHub, so a failure after
the push names the branch too, and the window has the link to its pull requests beside it. While its
own note can't be read or is gone, that failure and its link stay, also when another publish has a
note with one of its versions: that one is shown below it, and forgetting it takes nothing of the
failure away. One that is gone is written again. That goes for every end alike, also when GitHub's
answer was lost, when the editor's end stopped it or when it broke down in the middle: once the note
is there, one function (`Send::settle`) brings it to what is known, and there is no way out beside
it. A publish that is stopped on its way to GitHub is told as "not known", never as cancelled. A
note that was written, and of which the computer doesn't confirm that it is saved for good, is there
and can be read: the window says just that, and not that it could not be noted. It tells its own
note by the number of the publish alone: the file has the name of the commit, and two publishes can
make the same one. What the note itself says counts more, and so does that the notes are in use.
Else the app does not know, and does not try to find out: "This editor doesn't know how this publish
ended. Look on GitHub whether its pull request was opened." The pull request may be open, when only
the note could not be removed or the app ended in between. It names what was chosen and the commit
that was reviewed, and nothing of what the branch has now, with two things to do:

- **A link** to all pull requests, open and ended, that a branch of this name has had in the flows
  repository, or to the pull request when its number is known. Without a pull request the branch may
  still be there. The window doesn't say that it can go: git may not have said whether the app made
  it, and anybody who may push can change it. It asks to look first at what is in it and whose it is.
  When the app itself saw, right before it asked for the pull request, that the branch had another
  commit, the note keeps that, and says so only of the moment when the publish stopped: what the
  branch contains now has to be looked at on GitHub.
- **"Forget this note"** removes the note on this computer. It needs no sign-in: the screen that
  asks for one has the way to this window too, when there is something to show in it. GitHub is
  neither asked nor told: the window ends on "The note is gone. Forgetting it did not change
  GitHub.", and goes back to the draft, which asks GitHub, only when the person goes on. After a
  publish that was cancelled, or that found its branch there already, what it came to stays in the
  window until then. The note is read again first, and when it is not letter by letter the one that
  was shown, it stays, and the window says to look again. What was typed and chosen in the draft is
  there again then: the dialog keeps it until the pull request was opened or the dialog is closed. A
  note that is gone without that click, or before it, was not forgotten here: "The note is gone.
  Another editor window may have published this version, or forgotten the note. Look on GitHub.",
  with the link. It is gone when no note of its name and its publish is listed any more: one that is
  damaged, or cannot be read just now, is still there.

While a version is in a note, whichever place it had there, it is not published again, neither by
itself nor along with others: the note comes first in the window, another draft that is in one
cannot be ticked, and the host refuses, at the start and again right before anything is sent. A note
of another version holds nothing. A damaged one names no version, so it may be of any, and holds
every publish until it is forgotten. A note that cannot be read just now, or a folder of notes that
cannot be read, holds every publish too: "A note can't be read right now. Try again." So does one
entry of a folder that cannot be read: the notes and the held ones below come from one look, which
fails as a whole. It is not called damaged, can be forgotten only once it is read, and is named
under Details. Whatever else ends in `.json` in that folder, in capitals or not, holds every publish
as well, for it can never be read as a note: it is no file, or a link, wherever that leads, or
larger than 4 MiB, or its name is not that of a commit, or not spelled as the app spells it. In the
older folders below that goes for what has the name of a note there and is no file, or a link, or is
spelled in another way. What an entry is, is looked at without following a link, before it is read
and again right before it is removed: a note that a link took the place of is never forgotten. An
earlier version can write a note without any lock that this one could wait for. So a note that is to
go first gets a name that nobody else uses (`.<name>.json.<process>-<count>.held`), and is compared
once more there: what is not the one that was meant gets its name back, and never in place of
another file. One that is to be replaced is moved away and compared in the same way, and goes only
once the new one is there. A new one only ever gets a name that is free. After a crash in between,
the next list of the notes gives the note its name back, under the locks. A publish does not do
that, and compares nothing for it. Until it has its name, it is shown by its own name, as one that
can't be read right now; when its name was taken meanwhile, both are shown, and the person can move
one of them. That is said of a note of this version only under the lock below: without it, it may
have two names just because it is being replaced, and is one that can't be read right now. On a disk
that takes both spellings for the same file the app never writes over such a one, and never removes
it. Only an entry that is not there is missing. The window shows where it is, with the whole path,
says that nobody knows which publish it was of and to look on GitHub first, asks the person to move
it to another folder, and offers "Look again". The editor itself never moves, renames or removes it:
an earlier version could write a note in its place at that very moment, and that one would be out of
sight with it. What is there at the next look is shown as it is then. The app's own other files
there have other ends: the lock, and what is half written, which goes at a start of the app once it
is an hour old, in `unfinished` and `publishes`; nothing in `merges` is tidied. Something that is no
folder, or a link, wherever that leads, where one of these three belongs (`unfinished`, `publishes`
or `merges`) does not go away by itself either. It holds every publish, and is shown in the same
way, for the person to move. Nothing is listed, tidied, written or forgotten through such a link,
and no setting is read through it: it could lead to another of the three, and the same note would be
there twice.

One editor at a time writes to GitHub: from before the push until GitHub has answered, and while a
note of this version is forgotten, it holds a lock (`unfinished/sending.lock`), which the system
lets go of when the program ends in any way. Another editor that wants to write says that the notes
are in use right now, and to try again: a lock that is held does not say what for. One that lists
the notes looks first whether the lock is held, and makes its file when there is none yet, so that
this holds for the very first publish too. While it is, a note of which nobody knows how it ended
says "The notes are in use right now, so this publish may still be going on.", with the link, and no
word of its branch or of forgetting it. That look shares the lock with others that look, only until
the notes of this version are read, and one that wants to write waits a second for it. Notes of
earlier versions can be of any size: a publish does not read them at all, but only looks whether
what is there can be a note. The first list of the window does the same, so it has all that holds a
publish, and comes soon; what earlier versions noted follows on its own once it is read. A pipe, a
link or anything else in place of the lock is not opened, for that could wait for good. Then no
publish starts and no note of this version is forgotten, and the window says that the file can't be
used, which is something else than notes that are in use: a note of which nobody knows how it ended
says "Nobody can say whether another editor window is publishing this right now.", and any other
what is known of it. Each says that it can't be forgotten until the file can be used, with the path
under Details. Nothing is decided by a time: how long a note is there says nothing. The window reads
the notes again when the person comes back to it, when the dialog opens, and after something was
refused, since another editor may have changed them. When they were to be read again while that is
done, it is done once more after it. A reading that is not answered in ten seconds may be lost, so
the window asks again; an answer that comes later still counts, unless a later question was answered
before it. It goes on asking until an answer to the last request was taken, whatever it knew before.
A list that is read while an editor writes may miss a note that is just being written over, or not
be able to read it. So the host says whether it shared the lock, and without that the window keeps
such a note as it was and asks again, also while there is one that can't be read: only a list under
the lock says that a note is gone. The notes of earlier versions are read beside that, on their own:
the host reads those once at a time, and then only for the last who asked. A note that was just
forgotten leaves the list at that moment, by its name and its contents, whether the list can be read
again or not, and an answer to a reading that began before does not bring it back.

A page that is loaded again while its publish is on the way to GitHub knows nothing of it, and the
publish goes on. So the host gives the notes together with whether a publish of this editor goes on,
which is not the same as no notes. While one does that the window does not follow, the button says
"Publishing…", also when no flow is open, and the dialog says that it is still going on, in place of
a draft. The window asks again until it is over, also when an answer is lost, and then shows the
note, if there is one.

**Earlier versions of the app** kept their notes in `publishes` and `merges`. They are read where
they are, only for a line each: "Started with an earlier version" when it names a branch, else "Note
of an earlier version", with a link to GitHub, and "Forget". One without a branch has the name of its
file under Details, for two of them look the same. That is done only while this editor
holds the locks of such a version (`merges/merges.lock` and `merges/notes.lock`), and not the one
above; when they are held, the window says to close such a version. The size of such a note does not
matter: only its hash is compared. The lock above shows whether an editor that knows it is
publishing, and nothing of an earlier version, which publishes and waits for a yes without it. The
locks of such a version show only that it goes on with its notes, or writes one at that moment. So
the window does not claim to know, and says beside these notes to close earlier versions of the
editor before publishing. An earlier version that is opened still goes on with its own notes as it
always did: it can finish a publish, remove its branch, and merge its pull request. The last account
and the chosen agent stay in those folders, where both read them. Such a version also kept a list of
what reviews found there (`findings.json` and the files beside it). This one does not read, move or
delete it, whatever is in its place.

A cancel, a failure and the end of the app stop every program it started and delete the
temporary folder. Once the branch is being sent the app waits at most 30 seconds for the end, and 5
more to stop.

**The log** of a check stays on this computer. Sign-ins and what follows a `?` are cut out of every
address, but it may quote a flow.

**Holds.** `HOLDS` in `publish/mod.rs` has a line for each folder of the flows repository: nothing,
or the reason why it takes no new versions for now, which the app shows. One flow of a folder on
hold holds the whole publish. Desktop's two folders, `shared` and `local`, are on hold in the
editor. Brain is on hold until the results above are built, and until a publish counts the number in
a Brain definition against `main` again, right before the review: two people who count from the same
version get the same number. A test fails when Brain's line goes without that.

**Where a published version is in use** is asked of GitHub with `gh`, whatever the app is signed in
with, when a version that is on `main` is opened: for each product, its staging and its production.
The version in use is that of the newest deploy that worked, and the last deploy is named beside it.
This comes from GitHub's deployments and from the report of the deploy run. A Lite version is in use
only when the whole run has ended, for that waits until the gateway has read it. The report of a run
that ended is fetched once for each attempt. What GitHub does not say, or says in two ways, is "not
known", with the reason and the run. It is asked again by itself only while
a commit that is known to be on `main` is being deployed, every 20 seconds. A pull request is not
followed: whatever else may have changed is seen with "Look again". Above that stand only
"Publishing" and "Live": a version can be published in another way than with this app, so nothing
says that it was checked or reviewed.

**Live** is said only where the product reads what is deployed to it. The same answer brings
`flows.json` of `main` as it is at that moment, and each target there has `read_by_product`, with a
`note` exactly when that is false. Deployed, and the product reads it: "It is live", with the
version (for Lite only once the run that waits for the gateway ended well). The product does not
read it yet: "Published. Brain's servers don't use it yet." (or the Desktop app), neither an error
nor a wait, and the note under Details. Nothing says: "Published. We can't tell whether … uses it
yet." A target without the field goes by one small table in `progress.ts` (Lite yes, the others no);
a `flows.json` that cannot be read, or that says it another way, is "not known", never live. In the
table, a target the product does not read says "Published, not used yet" once it is on `main`, and
shows a channel and its last deploy only where it has one: Desktop and Brain have no deploy of their
own.

The tests publish to bare repositories in a folder, with a made-up `gh`, a made-up check and made-up
agents (`src-tauri/tests/publish`). They never reach GitHub or a model. A few more, which only run
when named, read from the real GitHub with the app's own code, or ask a real agent about a made-up
flow.

### In the window

**Publish…** in the top bar opens the dialog, and says what a publish is doing while that is closed.
It shows the note and the title to change, the other drafts that may come along, the plan to say yes
to, and then the link to the pull request. For a version that is published it shows where that is in
use. Plain words come first: which flow and version, what changed, the account it goes out as and
anything unusual (another account than last time, other pull requests with the same files). The
repository, branch, commit, files and checks are under Details, closed at first, and so is what an
agent wrote when it failed. A review by an agent that has personal instructions of the person's says
so, without reading them. The account is the one the pull request will be opened as, or "your GitHub
account" when that is not known. Where the flow has a changelog field, and the note was read from
just that field of just that flow or playbook, the note starts as that field and stays it: writing
in either changes both, as one undo step. Nothing is saved by itself. When the open flow has
changes, the one button is "Save and check it": it saves as Save does, which never replaces a file
that another program saved since it was opened here: it reads the file again first, and saves
nothing when that read fails; and the host writes over a file, in any way of replacing it, only
while it still has that very text, which the page sends with each replace, whatever else could be
read; that is asked under a lock in the checkout's `.flow-editor` folder, one save at a time also
across editors, right before the file takes its place. Then it reads the list and the files again
(when they cannot be read, it says so, and it can be asked again), and checks the version the save
made, only when what it read is what was saved, also when the save gave the flow another id. Closing
the window while it saves starts nothing. A publish that left a note is "Look on GitHub…" in the top
bar. In the window the note comes before a new draft and after what a publish came to, with the
exact words of the failure under Details. A pull request or a run on GitHub is shown with the
system's own browser (`src-tauri/src/browser.rs`), only at addresses that the app makes from the
name of the repository and a number or the checked name of a branch; when that does not work, the
window says so, with the address under Details. Each state has one button that goes on, and a scene
of its own in `e2e/scenes.ts`, pictured in both modes. Below the drafts are the callers that the
version leaves behind. Each can come along in the new version that the Callers page makes for it,
which is saved in the checkout first, like any other draft.

In a window of 1560 px or less the file commands fold into one menu, so that the title and the
version picker keep their room.

## Across sources

- **Tier view:** a job's Local, Lite and Full versions side by side (FLOW-CATALOG rule 8), and
  each shared local flow once, with its callers from every tier.
- **Search** across all three sources, and **where-used**: callers from Brain, Lite and other
  flows, found by each adapter's references. Where-used is built, as **Callers** in the Versions
  tab; a source whose flows cannot be read is named there, so that nobody takes the list as whole.

## Actions

**Actions** in the sidebar, above the flows, opens every action of the chosen source in place of the
flow: the list in the middle, and the one picked where the inspector is. The same list picks a step's
action in the inspector, and opens with **Add step**, under the other kinds of step. It is in
`packages/ui/src/actions/`.

- **Filled from the catalog only**, the checkout's or the copy the editor came with, which it says. A
  fact the catalog does not have is named in one line ("Not given by Lite: approval level,
  outcomes."); nothing is worked out for it. An action no flow can call is listed with the reason,
  without inputs, outcomes or limits, for nobody knows them.
- **The sources differ.** Lite has Steps (its stage kinds) and Actions (what a stage runs, which
  cannot be added as a step). Brain has its categories.
- **An approval level is in words.** Tamma does an action on its own when the person's automation
  level is at least the action's, and asks first otherwise. A level that the catalog
  names goes by that name. One between two names borrows neither, for each is true of its own level
  alone: it says "Runs on its own if your automation level is high enough". When no name is at or
  above it, the window says that there are no words for it. A level without a name is passed over.
  The number is under Details.
- **A new step comes into the way forward** of the one it is added after, in every source and by
  either list, as one undo: what that led to, the new one leads to now. Only the plain way moves:
  Desktop's `next` or the order of the list, Lite's `on_pass`, Brain's `Done` or only outcome. A new
  step with several ways goes on by its first one, a gate by its yes. One with no way on is not put
  in between, for that would cut off the rest, unless the order of the list alone leads to it.
- **Used by** counts the newest published version of each flow as it is on origin/main, the newest in
  the checkout when that is not published, and what is open and not saved. It opens the text that was
  counted: when the checkout lacks a published version, or has another text of it, the published one
  opens, and never changes. The checkout's are read with the list of flows, and a published one once
  for each commit. A stage of Lite that names no calls counts for those it runs by its kind.
- **By key:** the focus is in the search box, and the arrow keys go through the list. Enter goes to
  the button that adds the action; Escape goes back, a step at a time, to where the focus was.
- A list of more than 40 starts folded, the groups with something a flow can use first.

## Light and dark

The app follows the system, or is light or dark as picked at the top right of the sidebar. The
choice is `mode` in the app's settings (`light`, `dark`, `system`; `system` when it is missing).

- **One set of colours.** Every colour is a variable in `packages/ui/src/colors.css`: light in
  `:root`, dark in `:root[data-theme="dark"]`, with the same names. The styles, the graph, the JSON
  editor and the marks take them from there. A colour written anywhere else fails
  `packages/ui/test/colors.test.ts`.
- **Everything can be seen.** Text has a contrast of 4.5:1 with what is behind it, also on a control
  that is off and in a placeholder; routes, ports, marks, edges of controls, what is picked and the
  focus have 3:1. The colours of routes are also told apart by people who see fewer colours, and
  each route has its word or its line besides. `colors.test.ts` checks the pairs of variables, and
  `e2e/seen.spec.ts` measures every screen, dialog and state as drawn (`e2e/scenes.ts`), in both
  modes, with the focus and with the pointer on everything. A new screen or state gets a scene
  there, and with it its pictures (`pnpm screenshots modes`). How much is measured in each scene has
  a least (`e2e/seen.least.json`): a scene without one fails, and says the line to add. A new kind
  of thing to measure gets a planted fault in `e2e/seen.check.spec.ts`.
- **Contrast themes of Windows** (forced colours) take fills and shadows away. What is picked has
  the system's colours for it, boxes to tick are the system's own, and the graph, its key and the
  dots keep their colours, which are what they mean (the end of `styles.css`). A new state that only
  a fill or a shadow tells gets its place there and in `e2e/forced.spec.ts`.
- **No flash.** The app makes its window itself (`src-tauri/src/window.rs`): in the mode chosen,
  with its background, and hidden until the page is drawn. `public/mode.js` sets `data-theme` before
  anything else of the page runs.
- **The window's frame and the system's dialogs** go by the window's mode. On Windows, the dialogs
  to pick a folder or a file are the system's own and follow the system, whatever is picked here.

## Updates

The editor updates itself from the releases of this repository, as Tamma Desktop does.

- **Where from.** The Tauri updater reads `latest.json` of the newest GitHub release
  (`plugins.updater` in `tauri.conf.json`). It installs only what is signed with the editor's own
  updater key: the public half is in that config, and the private half is a secret of this
  repository's `release` environment (`TAURI_SIGNING_PRIVATE_KEY` and its `_PASSWORD`), which
  only a tag's build jobs get. It is never Desktop's key. The release workflow checks every
  update's signature against that public half before it publishes. The
  file must be in this repository's release downloads, on https, or it is refused.
- **Which builds.** Only an installed release updates itself: a release build in a `.app` on macOS,
  or in a folder with its uninstaller on Windows. A build of `tauri dev`, or one cargo left anywhere
  else, does not look, says so in Settings › About, and leaves the first-run mark alone.
- **When.** The page looks when the window opens and every 4 hours, downloads what it finds, and
  says "Version X is ready" (`packages/ui/src/updates`). **Later** puts the note away; the looks go
  on, and a newer release is downloaded behind the one ready and takes its place only once it is
  downloaded and checked. Settings › About has the version and **Check for updates**.
- **Never over work.** A restart waits while a flow has unsaved changes, text is typed and not
  written yet (any box that writes when it is left, a name not added, a dialog's note: `typing.ts`),
  stand-in results are not saved to a file, a save is still writing (an undo back to the text saved
  before looks saved until its write lands), a publish is being prepared (from the yes until the
  host has it), or a run is going; the page knows all of these. The host knows the rest: a publish.
  When something that a review found must still be fixed, or nobody can say whether there is any,
  the page says first that it will not be remembered. A restart that waits asks that once, and again
  only when there is something else by then; it looks once more when the host holds its work, for
  from then on no review goes on. What that last look says anew, or that it can't be read, lets go
  of the hold, and just that is asked: it isn't read again first, for the next reading may work and
  the one after it fail, time after time. A restart is one move: the page reads its work as it is; the host
  holds its own (`release_reserve`: refused, `busy`, while a run or a publish is under way, and from
  then on none starts); the page freezes at once (the box being typed in is left, nothing takes a
  click, a key or the focus) and reads its work once more; and only then does the host install, with
  the token of the hold and the page's word that nothing is unsaved (`release_restart`). It refuses
  anything else. A refusal or a failure lets go of the hold and unfreezes the page, whatever stops
  the restart after the hold (the build no longer an installed one, unsaved work, the install); so
  does a page that loads again. The page keeps the token until the host has said that it let go: when
  that got lost, it asks again when the person goes back, before the next hold, and when a run, a
  publish or other work of the page begins or ends, once each time. The page says why it waits, asks a busy host again every few seconds
  without freezing, and restarts by itself once the work is done. **Don't restart** stops the wait.
- **Failures** are said in plain words; what the updater said is behind **Details**.
- **The first run.** The installers are signed by no known publisher, so each system warns the first
  time. The first time an install opens, a note says what the warning was and why. It is marked as
  seen when it shows (again when it is closed, if the mark could not be written then), so it never
  comes back by itself; Settings › About shows it again, and marks nothing. Updates install without
  the warning.
- **Not in the app.** The in-memory host and its made-up updater are in `vite dev` and the end-to-end
  tests' build (`--mode e2e`) only; CI checks the page the app packages has none of them
  (`apps/flow-editor/scripts/check-dist.ts`).

## Cross-platform rules

- Paths go through Node or Rust path APIs, never string concatenation with `/`.
- A file's line endings are kept on write (a Windows checkout may have CRLF).
- Every PR runs lint, typecheck and tests on Ubuntu, macOS and Windows.
- Processes (runner, git, gh, test commands) are spawned by the Rust host with arguments, never a
  shell string.

## Running flows

The Run panel, beside the inspector, starts a dry run, a sandbox run or a replay, pauses it before
chosen steps, steps through it, and shows each step's inputs, outputs and outcome as they come. The
graph marks the same: the step it is at, those that finished or failed, and those that differ in a
replay. A step's breakpoint is the ring on its left edge. The runs of a session are kept, at most
20, until the editor closes.

**One panel, three runners.** Desktop, Lite and Brain each write their own lines and take their own
orders. `packages/runner` (no DOM) holds what differs:

| File | What |
| --- | --- |
| `clients/` | one file per source: its field names, its lines for each order, its exit codes, its stand-ins file, and how its lines and flows are known |
| `events.ts` | reads a JSON line into one event, by the source's own field names |
| `state.ts` | the state of a run, from its events, the orders given and its runner's end |
| `recording.ts` | reads a recording in batches, so that the window stays usable, in every form the source's runner takes |
| `diff.ts` | a replay against its recording, or two versions against each other, step by step |
| `control.ts`, `standins.ts` | the orders and the stand-in results, the same for every source |
| `runner.ts` | `RunnerHost`, what the app gives the page, what a runner declares it can do, and what is missing |
| `simulated.ts` | the simulated runner |

- A runner declares what it supports (`RunnerSupports`), for each kind of run: orders, a project,
  stand-in results and how it takes them, two versions in one run (Brain), and a script of what
  starts the flow and what it is answered (Brain's sandbox). A request has a type per source:
  Lite's names the playbook in its pack. The panel hides what a runner does not have. `validate`
  has a place in the interface and is not built: Desktop's checks move there with #963.
- A line of a type the editor does not know is shown and changes nothing. One that is not a JSON
  object is shown as unreadable, and the run goes on.
- **A run is over when its runner is gone**, not when the flow says it finished. Until then Abort
  stays, and a code that does not fit the flow's end is a failure.
- **A run can be given up from the first moment.** The page takes a place at the host before
  anything else, and the host looks at it once more, under its lock, when it starts the program.
  A run that can no longer be read is stopped and waited for.
- **What a runner can do belongs to its source and checkout.** While the host still looks for the
  one now shown, there is no form and nothing can be started. A start that finds something gone says
  what, and the panel goes back to the list of what is missing.
- **A runner that ends before its run started**, with the code that says so and nothing written, was
  aborted when the owner asked for it, and otherwise `stopped`: neither a failure nor a result.
- **Changing a checkout stops the run first**, and does not happen when the run does not end. That
  holds for the product checkout of the run's source, whose program it is, and for the flows
  checkout: a run under way has its own copy of the definition, but one about to start may still be
  reading it there, and the flow it is followed on closes. Another source's product checkout has no
  part in it, and leaves it alone.
- **An order counts once it is written.** The host answers after the write. One that fails leaves
  the state, and the breakpoints, as they last were. Resume and Step are off until the runner
  confirms a pause, and for 0.4 s more, since the second click of a double click may come after it.
- **Results belong to the text that ran.** The graph shows them only with the same two checkouts (the
  flow's, and the product's whose runner it was), on the same flow and
  text (however it is written) as the version chosen in the panel; otherwise the panel says why not.
- **A comparison says what it does not know.** A step that a cut-off, partly unreadable or
  too long run does not settle is `unknown`, and then it reads "Comparison incomplete", never "No
  difference". A run that was refused or ended in an error has no result, so it cannot be compared
  at all, and the panel says why. A difference the runner reports goes to the visit it names. The
  ids of the runs a step started are new each time, and no difference. Two versions are compared with each other, not by what each one's runner says about
  the recording. The whole run comes first, the first difference stands out, and steps only one of
  them reached are quieter, since they mostly follow from it.
- **A step's mark follows its outcome**, in its shape and not only its colour, in the list and in the
  graph: ✓, ✕ for one that failed, was denied or is used up, and ! for one still to be decided.
- A source without a runner says so, and why: Desktop names `Tam-ma/tamma-desktop#963`. Lite's lists
  each thing that is missing, with the commands that build it and the folder to run them in; the
  editor builds nothing itself. A runner may also not run on this system, and then only the Run tab
  is affected. **A simulated run never stands in for a runner that is missing or fails.**

**Stand-in results** make a step report something else than its usual made-up result, to try a
failure or a "no". A step's results and a person's answers are lists of their own, each the same on
every visit or visit by visit. They are saved in a file of the editor's own,
`flow-editor.stand-ins.v1`, and each client writes its runner's format: Desktop's `--results`
(`{ "<stageId>": { "outcome", "output" } }`, one whole result for each step, for a dry run only),
Lite's `tamma.flow-receipts.v1` (visit by visit only) and Brain's `--stubs`. A field the file should
not have is an error, since a typing error would otherwise do nothing, and outputs that are not a
JSON object are neither run nor saved. When a stubbed step has no declared result, the runner says
so (`stub.undeclared`) and the step is marked "not declared".

**The simulated runner** acts out a flow with made-up outcomes, so that the panel can be built and
tested before a source has a runner. It is never taken for a real one: the host says that a run is
simulated when it starts it, every line has `"simulated": true` and the schema
`flow-editor.simulated-run.v1`, and both the panel and the graph say so wherever such results, or a
recording of them, are shown. The browser build and the tests use it. It is part of the page, so a
release build's files have it too, but only the in-memory host of the browser build calls it: in the
app every run goes through the host, which starts it only in a development build with
`FLOW_EDITOR_SIMULATED_RUNNER=1`, and then for Desktop only.

**The host starts the program, and the page cannot say which.**

- The program is the newest `tamma` in `debug` or `release` of the product checkout's `target`
  folder, or of `CARGO_TARGET_DIR`. It must be a regular file that can be run, reached through no
  link. The owner may pick another in a file dialog; the host keeps its path, and the page only
  gets to show it. Either one is a runner when `tamma flow --version` ends with 0.
- The program gets PATH, HOME and TMPDIR of the editor's environment (on Windows PATH, USERPROFILE,
  LOCALAPPDATA, TEMP and SYSTEMROOT) and nothing else, so no credentials. Lite's gets a PATH and a
  TMPDIR of its own, below.
- The arguments are a list the host makes; there is no shell. Only order lines go to its stdin.
- The definition goes into a temp file, so unsaved edits run. The run's folder is private to the user
  and removed with the run. It is noted in the data folder (`run-folders/`) from its start until it
  is gone. A folder that cannot be removed within 3 s, as Windows may hold a file of a process that
  has just ended, is reported in the log and stays noted; so does that of an editor that crashed.
  The next start of an editor removes each noted folder whose editor is no longer running, and the
  note with it; one that is still held stays noted for the start after that.
- A dry run's project and a replay's recording are picked in a dialog. The page gets an id for the
  pick, and cannot name a path. A sandbox run gets a new, empty folder the host makes, and
  whatever project the request names is ignored.
- One run goes at a time. An abort, a closed window, a reloaded page and the app's exit each end the
  whole process tree: a process group on macOS, a job object on Windows.
- Output is bounded: 1 MiB a line (a longer one is reported, not passed on), 8 MiB waiting to be
  read, 128 MiB a run. A recording is at most 64 MiB.

**What every runner must do: stop when the editor is gone.** When its stdin ends, or a write to its
stdout fails, it cancels the run, ends all it started and exits (Desktop with code 2; Lite does it
already). Windows ends the job with the editor in any case; on macOS nothing else would. As a second
line, the host notes each run in its data folder (who runs it, the process id, its program and its
start time), and the next start of the editor stops a run whose editor is gone, when the process is
still the same one. It then waits 7 s for what the runner started in other process groups, known by
working in the run's own folder, and stops what is left. No run starts before that is done.

The limit of it: an editor that is killed while a runner does not watch its stdin leaves both there
until the next editor starts. Lite's, up to `7aa3167`, does not while its gateway starts, which may
take 90 s; after that it ends at the next step or pause. tamma-brain has changed that, and not
merged it yet.

**Desktop's contract** is settled with #963: the program and its probe, the environment, `stageId`,
the exit codes (0 the run ended, whatever its outcome; 1 a replay with differences; 2 it could not
run, or was stopped), and the orders, one JSON object a line: `{"control":"pause"}`,
`{"control":"resume"}`, `{"control":"step"}`, `{"control":"abort"}` and
`{"control":"breakpoints","stageIds":[…]}`, which replaces them all. Confirmed by Desktop too: a
result without outputs is given as `"output": {}`. Its `tamma flow` is not built yet, so Desktop's
runs are simulated until it is.

**Lite's runner** is `tamma-brain-flows run`, which carries a playbook through the real Lite Worker
on this computer, offline (see [docs/contracts/lite.md](contracts/lite.md#runner-p4-merged)). It is
in `src-tauri/src/runner/lite.rs`, and differs from Desktop's in what it needs:

- **The program** is that of the release the flows name: `flows.json`'s `tooling` for Lite gives
  the repository and the release, `flow-runner-<commit>`. The flows are those the editor works
  from: a flows checkout a developer chose, else the app's own copy (`github::flows_of`), the same
  for the status, the download and the launch. With neither, as on a new install before the
  sign-in, the panel says "Sign in with GitHub to get the flows.", and no checkout is used in its
  place; a `flows.json` that cannot be read says "The flows' flows.json cannot be read." with why
  under Details. The editor downloads the archive for this system from GitHub with the tooling of
  `src-tauri/src/github` (`GitHub::launch`, over `GitHub::runner()`), checks it against the
  release's `SHA256SUMS` and its `COMMIT`, and that it is whole: its Worker, and when it brings a
  `wrangler/`, the wrangler version its `package.json` names, `bin/wrangler.js` and this system's
  workerd (`lite::release_layout`). It keeps it in the data folder, so later runs need no network.
  The status checks a kept version by its files' names and sizes alone, so its program is run (to
  ask its version) only once every file of it is checked and the version held, as for a start. A
  run holds a lease on its version until its runner ends, also when it crashes or the editor
  closes, so the version is not removed under it. The panel says "From its release", and its tooltip
  names the commit and the engine. It is the only runner: no `tamma-brain` checkout, and no program
  picked (the host refuses to pick one for Lite, and one kept in the settings from before is not
  used). When the flows name none, the panel says "These flows don't name a Lite runner yet." and
  nothing is run. Nothing of an archive is run as it is fetched: the first time its program runs
  is to ask its version, under a Start lease. A program counts as the runner when its usage text
  names the schema `tamma.flow-runner.v1` and every option the editor uses. Otherwise the panel says
  that either the program or the editor is too old. No version number is compared.
- **Getting it** is routine, so nobody is asked. When the Run tab finds the version the flows
  name is not kept, it downloads it at once and says "Getting this version's runner, once, N MB",
  the size of the archive as its release gives it, with how far it has come
  (`github_runner_progress` counts the bytes as they are written). It downloads the archive
  the release listed when the tab looked, and nothing else: #35 refuses one that changed since. With no network and nothing kept: "Lite test runs need the internet
  once to get this version's runner.", and Try again. A download that fails says "This version's
  runner could not be downloaded." with what the computer said under Details, closed, and Try
  again, and is not tried again by itself, also when the tab is opened again. Try again looks first,
  and downloads what the flows name then, never an offer from before. One download goes at a time;
  once it ends, what the flows name then is looked for again, and downloaded if it is another. The
  bar stops at 99% until the download is checked. A release with no archive for this system (those
  before tamma-brain#61 have none for Windows) says only "This version's runner isn't available.",
  with the reason under Details, closed, and Try again. Nobody is asked to build or install
  anything, and no program is offered in its place.
- **wrangler.** The Worker runs in wrangler. A release whose archive has `wrangler/` runs it with
  `--node` and the editor's Node, and needs nothing more. An older one runs `npx --yes
  wrangler@<version>`, which npm downloads on its first run on a computer, about 80 MB, without a
  word. For those the editor gets it first, as npx would, into npm's cache
  (`src-tauri/src/runner/tools.rs`): the panel says "Getting Lite's runner tools (once, about N MB)"
  with about how far this attempt has come (what was there before is not counted; never 100%
  before it is checked, and no number once past what was expected), and a failure says so
  plainly, with Try again and npm's own words under Details. npm gets only its own registry and
  empty settings files of its own, whatever `npmrc` there is. They count as there only once the
  wrangler got has run (`--version`); what npx left that did not run is removed, to be got whole.
  A thread of the editor follows npx to its end and lets go of the lock then, whether the page
  asks how it goes or not. Getting them is part of starting the run: Cancel shows all the while,
  and stops it, and nothing starts after; npx is stopped too (`tools_stop`), with all it started,
  and lets go of the lock and its home. Start and stop are one on the host: a stop is counted under
  the lock, and the page reads that count (`tools_epoch`) and gives it to the start
  (`tools_start`). A start made under an older count starts nothing, checked again under the lock
  right before npx, so a start Tauri runs after a stop that came later is no matter. The page tells
  the host to stop again once a start comes back after a cancel. The page counts each source's
  setup the same way: a stop, a new start, another checkout or another source ends it, and what it
  asked for (the tools, Try again, the run after them) starts nothing then. Another source is left
  where it is chosen, whatever panel shows, and a run of the one left that is still being set up is
  stopped.
  When they could not be got, the status is looked for again, only while that source is still the
  one shown: if the release the flows name now needs none, the run form is offered, and Try again
  does what that release needs. Try again is a start from its first moment: Cancel shows while the
  status is looked for, and no other run starts meanwhile. Whether a
  release needs them is read from the release (no `wrangler/` in it), never from its program.
  Such a release still needs the network at the start
  of each run: offline, its npx waits about 70 s for npm's registry before it uses what it has.
  Once no release in use is older than `db3f458`, the module's doc lists what to remove.
- **The pin** is `apps/flow-editor/lite-runner.json`: Node's version and the SHA-256 of each of its
  archives from nodejs.org, and the wrangler that older releases get, with about how much it is.
  `node apps/flow-editor/scripts/lite-runner.ts node <version>` pins another Node from nodejs.org's
  `SHASUMS256.txt`. The installers run `… fetch --target <system>`, which refuses an archive of
  another checksum, and build with `src-tauri/tauri.lite-runner.conf.json`. There is one installer
  for each kind of Mac, Apple silicon and Intel, each with its own Node only, and one for Windows.
  The parts of Node the editor needs are listed once, in `apps/flow-editor/lite-bundle.json`: on
  every system and on each. The installers check each is in the installed app, of that processor,
  the pinned version, that its `npx` runs with that Node when nothing else is on the PATH, and that
  no runner is in it. The editor checks each before it uses its Node. CI's `lite runner` job runs
  the real test below on macOS and Windows with two releases: `flow-runner-bdf546f`, which brings
  its own wrangler and sends every answer Lite keeps for the person as `user`, and
  `flow-runner-8caf437`, older, whose
  wrangler the editor gets first.
- **The Worker** is the release's own. Whether it fits its source and the program is the
  runner's own check: it refuses at the start, and the panel shows that.
- **Node.** wrangler needs Node 22.12 or newer, and an older release its `npx`. The installers
  bring the pinned Node in `lite-runner/node`: the program, npm, Node's licence, and an `npx` beside
  them (on macOS and Linux a script that runs npm's npx with that Node, as the archive's is a link).
  A release's runner always uses it, also when the computer has a Node; if part of it is gone, the
  panel says "Part of the editor is missing. Install the editor again." The
  runner's PATH is that folder and the system's own (`/usr/bin` and `/bin`; on Windows `System32`
  and the Windows folder), so `npx`, and the `node` that wrangler starts with, are the bundled ones.
  The runner also clears npm's settings and home, so a global npm or wrangler is not used either.
  A build for development, which has no Node of its own, uses the computer's: the host looks in
  the editor's PATH, then
  where Homebrew, MacPorts, nvm, Volta, asdf, mise and fnm put it (on Windows: Node's installer,
  nvm-windows, Volta, fnm and Scoop), asks each Node and its `npx` for their versions (on Windows
  too, so a broken npm is passed over), and names the command that installs one when there is
  none. An app opened from the Finder gets only
  `/usr/bin:/bin:/usr/sbin:/sbin`. The panel's tooltip names the Worker and the Node in use.
- **The definition** is always a file, so unsaved edits run, with the playbook's id beside it. The
  form `pack@version` is not used: where it is looked up depends on the runner's version.
- **The run's end.** The runner's helpers have process groups of their own and tidy up after it. The
  run has its own temp folder, and it is over only when the runner's folder in it is gone too.
- **The first run after a build goes alone**, since two that unpack the Worker's tools at once can
  fail with "text file busy". Later ones may overlap, also those of another editor window. A lock
  file beside the marks of the runs sees to it, and a run that cannot start because of it says so.
- **Windows** runs Lite flows too. The run gets `TEMP` and `TMP` of its own in place of `TMPDIR`, and
  `COMSPEC`, `PATHEXT`, `WINDIR` and `SYSTEMDRIVE`, which `npx.cmd` needs to start. The runner and
  all it starts are in the run's job, which the system ends with the editor. Another system says
  why it has none, and everything else works there. Which systems have one is decided in one
  place, `SYSTEMS` in `lite.rs`.

What it cannot do yet: a run cannot be saved as a recording from the panel, so a recording to replay
comes from the command line (`… run dry-run … > run.jsonl`). A run the gateway kept the events of can
be replayed too. Those say where it went and not how its steps ended, so the comparison is
incomplete, and says so: a step both runs reached is the same way, and differences are only those
that the runner reports.

Brain's runner is not started by the app yet; its lines, orders and files are covered by tests with
made-up flows.

## Rules and runners from GitHub

Each source's rules and runner come from the repository and commit that `flows.json` names
(`src-tauri/src/github/tools.rs`), and are kept in the app's own folder in the person's app data.

- **Rules** are read from the repository at that commit and kept with the SHA-256 of each file.
  They are handed out only as read back and checked: every expected file, and nothing more.
- **A runner** comes from the release `flow-runner-<short commit>`, whose tag must be on that
  commit. Its size is shown first; it is downloaded only when asked, as it was shown, and must be
  that size and the checksum `SHA256SUMS` lists. It is unpacked from the file that was checked,
  with nothing outside its folder, must say the whole commit in `COMMIT`, and is started once with
  `manifest --flows <empty folder>`, with only a run's environment. It is kept, with the SHA-256 of
  every file, only once all of them check after that start. Brain's and Lite's runners are found
  the same way, each in the repository its `flows.json` entry names; the archive is
  `tamma-flow-runner-<system>.tar.gz`, and its whole folder is kept. A release with no archive for
  this computer (older Lite releases have no Windows one) shows "not available for this version on
  Windows" (or on a Mac with Apple silicon, an Intel Mac, Linux), a plain state, not an error.
- **Versions.** Each version is a folder of its own; `<commit>.current` names the one in use, and a
  new one replaces it in one step. A run holds its version with a lease: a shared lock of the
  system's own on `<version>.lease`, so that it holds across every instance of the app. A launch
  takes it before it checks the version, and then makes sure the version is still the one in use.
  A version is removed only by whoever holds its lease file alone, and is skipped while any run
  holds it. What is no longer in use is removed after a switch, when the last lease lets go, and
  the first time the app looks at its tools, each without waiting for a lock that is busy.
- **Changed or unreadable.** Only a version found changed for certain (a file missing, added, of
  another size or SHA-256) is taken out of use. One that cannot be read now is left as it is, and
  a pointer that cannot be read stops every cleanup. A runner found changed is not shown as kept
  again, even if it could not be taken out of use, until it is fetched again or found whole.
- **Trust boundary.** The checks before every launch read the app's own folder, which only the
  person's own programs can change. They find what changed there by accident (a broken disk, a
  stray program) before a run starts, and a version found changed is taken out of use and offered
  again. They cannot stop a program of the person's from changing a file between the check and
  the launch: nothing short of the system's code signing could, and the runners are not signed.
- **Not yet wired:** the Brain runner client still starts a runner from a folder the person chose
  (`runner.rs`). It is to take `GitHub::runner()` instead, before every launch, and hold the lease
  it gives for the whole run.

## Safety

- No secrets in code, logs or PRs. `gh` and git use the owner's existing sign-in, or the app its own
  from the system's keychain.
- Desktop sandbox runs never point at a real project folder (a floor in #963). Lite runs use
  tamma-brain's offline workerd path, never a Cloudflare deploy. Brain runs use a local Elsa with an
  in-memory store, no Docker, never the live cells.

## PR plan (stacked)

1. **Model and validation** (this PR): monorepo, `core` (model, checks, semver, versioning, engine
   rule), Desktop source (format 1 + stubs, edits), CLI, CI on three systems.
2. **App and graph UI:** the Tauri app with one window and the Desktop section; graph view and JSON
   view in sync; inspector with the action picker and typed inputs; add, remove, reorder and connect
   steps; live issues; undo and redo; import, export and duplicate. Full-window screenshots.
3. **Run and debug:** runner client and simulated runner; dry run against a chosen project; sandbox run
   with step-through, breakpoints, inputs and outputs and live events; replay with outcome
   differences; replay across two versions; choose the engine version.
4. **Versions:** history, graph and JSON diff between any two versions, required bump with
   reasons, changelog, rollback, callers and their updates, product release matrix (built); then
   runs per version.
5. **Publish:** the flows repository's checks, a PR there, and where each version is in use; caller
   range updates; installers for macOS and Windows built in CI.
6. **Across sources:** workspace index, cross-source search, where-used, tier view.
7. **Lite source:** pack adapter, catalog, offline workerd runner, publish to the flows repository.
8. **Brain source:** Elsa adapter, checks, versions, CLI and the section in the app (built); then the
   client for Tamma's headless runner (in memory, no Docker), and publish to the flows repository.

Each PR: tests first; the three independent reviews of [AGENTS.md](../AGENTS.md) are finished and
passed for the exact final commit; every check is green on a head that contains `main` (main merged
in, never rebased); then merge.
