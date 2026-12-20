/**
 * Made-up flows with a history, for the Versions view's tests and for `?seed=versions`: a shared
 * Desktop flow that others call, whose next version breaks them, and a Lite pack whose playbooks
 * start each other.
 */

type Json = Record<string, unknown>;

export const VERSIONS_ROOT = "/memory/versions";

const LAYOUT = {
  layout_version: 1,
  sources: {
    shared: { path: "shared", tooling: null },
    local: { path: "local", tooling: null },
    brain: { path: "brain", tooling: null },
    lite: { path: "lite", tooling: null },
  },
};

const action = (id: string, name: string, params: Json = {}, more: Json = {}): Json => ({
  kind: "action",
  stage_id: id,
  action: name,
  params,
  ...more,
});

const find = (depth: number): Json =>
  action("scan", "repos.find", {
    roots: ["."],
    max_depth: depth,
    skip: ["tmp"],
    skip_case: "platform",
    descend_into_repos: false,
    max_entries: 500,
    deadline_ms: 750,
  });
const note = action("note", "repos.record", { on_gone: "mark_missing" });
const share = action("share", "repos.report");

/** In format 2 when it has a note: format 1 has no place for one. */
const tidy = (version: string, changelog: string | null, stages: Json[]): Json => ({
  ...(changelog ? { format: 2 } : {}),
  id: "sample.tidy",
  version,
  ...(changelog ? { changelog } : {}),
  requires: { engine: changelog ? ">=2" : ">=1" },
  title: "Tidy the sample folders",
  description: "A made-up flow with a history.",
  triggers: { "person-request": {} },
  stages,
});

/** The shared flow, oldest first. The last one is not published, and drops a step. */
export const TIDY: Json[] = [
  tidy("1.0.0", null, [find(1), note]),
  tidy("1.1.0", "Tells what it found.", [find(1), share, note]),
  tidy("1.1.1", "Looks one folder deeper.", [find(2), share, note]),
  tidy("2.0.0", "Stops recording: callers read the report.", [find(2), share]),
];

/** A flow that calls `sample.tidy` with a range. */
const calling = (id: string, version: string, range: string, changelog?: string): Json => ({
  format: 2,
  id,
  version,
  ...(changelog ? { changelog } : {}),
  requires: { engine: ">=2" },
  title: `Sample: ${id.replace("sample.", "")}`,
  description: "A made-up flow that calls another.",
  triggers: { "person-request": {} },
  stages: [
    { kind: "call", stage_id: "tidy", flow: "sample.tidy", range, params: {}, next: "tell" },
    action("tell", "repos.report"),
  ],
});

const limits = {
  max_total_steps: 30,
  max_loops: 3,
  run_ttl_ms: 7200000,
  step_ttl_ms: 600000,
  wait_ttl_ms: 900000,
  suspension_ttl_ms: 900000,
};
const gates = {
  ambiguity: { pass_at: 0.7, revise_at: 0.4 },
  plan: { pass_at: 0.75, revise_at: 0.5 },
  gate: { pass_at: 0.8, revise_at: 0.6 },
  autonomy: { guided: 0.5, autonomous: 0.9 },
};

const work = (id: string, title: string, template: string, then: unknown): Json => ({
  stage_id: id,
  title,
  role: "implementer",
  tier: "balanced",
  kind: "work",
  template,
  max_retries: 1,
  requires: { documents: ["patch"] },
  on_pass: then,
  on_fail: "retry",
  on_exhausted: "escalate",
});

/** A playbook that others start, and the one that starts it twice with a range. */
const sheet = (version: string, changelog: string | null, stages: Json[]): Json => ({
  workflow_id: "one-sheet",
  version,
  ...(changelog ? { changelog } : {}),
  title: "Sample: fold one sheet",
  child_only: true,
  entry: stages[0]?.stage_id,
  limits,
  gates,
  stages,
});
const album = (version: string, changelog: string | null, title: string, range: string): Json => ({
  workflow_id: "album",
  version,
  ...(changelog ? { changelog } : {}),
  title: "Sample: an album of sheets",
  entry: "plan",
  limits,
  gates,
  stages: [
    work("plan", title, "Sample prompt: choose the sheets.", { goto: "share" }),
    {
      stage_id: "share",
      title: "Share them out",
      role: "orchestrator",
      tier: "balanced",
      kind: "fanout",
      max_retries: 0,
      on_pass: "complete",
      on_fail: "escalate",
      on_depth_limit: "escalate",
      spawn: [
        { workflow_id: "one-sheet", version: range, role: "implementer", label: "left page" },
        { workflow_id: "one-sheet", version: range, role: "implementer", label: "right page" },
      ],
      await_all: true,
    },
  ],
});
const pack = (version: string, workflows: Json[]): Json => ({
  pack_id: "craft-pack",
  version,
  orc: { role_providers: { reviewer: ["provider-b"] }, cross_provider_review: true },
  workflows,
});

const fold = (then: unknown) => work("fold", "Fold the sheet", "Sample prompt: fold it.", then);
const press = work("press", "Press it flat", "Sample prompt: press it.", "complete");

/** The pack, oldest first. The last one is not published. */
export const CRAFT: Json[] = [
  pack("1.0.0", [
    sheet("1.0.0", null, [fold("complete")]),
    album("1.0.0", null, "Plan the album", "^1.0.0"),
  ]),
  pack("1.1.0", [
    sheet("1.1.0", "Presses each sheet", [fold({ goto: "press" }), press]),
    album("1.0.0", null, "Plan the album", "^1.0.0"),
  ]),
  pack("1.1.1", [
    sheet("1.1.0", "Presses each sheet", [fold({ goto: "press" }), press]),
    album("1.0.1", "Says what to plan", "Plan the pages of the album", "^1.0.0"),
  ]),
];

const text = (doc: Json) => `${JSON.stringify(doc, null, 2)}\n`;
const file = (folder: string, doc: Json): [string, string] => [
  `${VERSIONS_ROOT}/${folder}/${doc.id ?? doc.pack_id}/${doc.version}.json`,
  text(doc),
];

/**
 * The files of a flows checkout that holds them, and the paths that are published. `brain` is the
 * text of a Brain flow, which is made to call the shared one.
 */
export function versionsSeed(brain?: string): {
  files: Record<string, string>;
  published: string[];
} {
  const files: [string, string][] = [
    [`${VERSIONS_ROOT}/flows.json`, text(LAYOUT)],
    ...TIDY.map((d) => file("shared", d)),
    file("local", calling("sample.digest", "1.0.0", "^1")),
    file("local", calling("sample.digest", "1.1.0", "^1.1", "Needs the report.")),
    file("local", calling("sample.monday", "1.0.0", "~1.0")),
    file("local", calling("sample.nightly", "1.0.0", ">=1.1.0")),
    ...CRAFT.map((d) => file("lite", d)),
  ];
  if (brain !== undefined) {
    const doc = JSON.parse(brain) as Json & { requires: Json };
    const version = (doc.customProperties as Json)["tamma:flowVersion"];
    doc.requires.flows = { ...(doc.requires.flows as Json), "sample.tidy": "^1.0.0" };
    files.push([`${VERSIONS_ROOT}/brain/${doc.definitionId}/${version}.json`, text(doc)]);
  }
  const drafts = ["sample.tidy/2.0.0.json", "craft-pack/1.1.1.json"];
  return {
    files: Object.fromEntries(files),
    published: files.map(([p]) => p).filter((p) => !drafts.some((d) => p.endsWith(d))),
  };
}
