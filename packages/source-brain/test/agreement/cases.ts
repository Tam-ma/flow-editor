/**
 * The cases Tamma's own code and the editor are both asked about. All of them are made from the
 * sample flows: none holds anything of a real one. `write-cases.ts` writes them for the harness in
 * `harness/`, whose answers are kept in `fixtures/agreement/tamma.json`.
 */
import type { BrainFlow } from "../../src/index.ts";
import { build, build11, changed, route, sampleCheck, step, text } from "../helpers.ts";

export interface FileCase {
  name: string;
  /** Where the file is, below the flows folder. */
  path: string;
  text: string;
}
export interface BumpCase {
  name: string;
  before: string;
  after: string;
  earlier: string[];
}
export interface RangeCase {
  version: string;
  range: string;
}
export interface GraphCase {
  name: string;
  entry: string;
  edges: [from: string, to: string][];
}
export interface SetCase {
  name: string;
  files: { path: string; text: string }[];
  lock: Record<string, string>;
}
export interface Cases {
  files: FileCase[];
  bumps: BumpCase[];
  ranges: RangeCase[];
  graphs: GraphCase[];
  sets: SetCase[];
}

type Change = (d: BrainFlow) => void;
const loose = (d: BrainFlow) => d as unknown as Record<string, unknown>;
const props = (d: BrainFlow) => d.customProperties;

/** Ways a file can be wrong, or look wrong and be fine. */
const FILE_CHANGES: Record<string, Change> = {
  same: () => {},
  "no id": (d) => void delete loose(d).definitionId,
  "id with capitals": (d) => void Object.assign(d, { definitionId: "Sample-Build" }),
  "id with a double dash": (d) => void Object.assign(d, { definitionId: "sample--build" }),
  "other id": (d) => void Object.assign(d, { definitionId: "sample-other" }),
  "empty name": (d) => void Object.assign(d, { name: "" }),
  "no name": (d) => void delete loose(d).name,
  "no requires": (d) => void delete loose(d).requires,
  "engine without >=": (d) => void Object.assign(d.requires, { engine: "1" }),
  "engine 0": (d) => void Object.assign(d.requires, { engine: ">=0" }),
  "engine 01": (d) => void Object.assign(d.requires, { engine: ">=01" }),
  "engine with a space": (d) => void Object.assign(d.requires, { engine: ">= 1" }),
  "engine as a number": (d) => void Object.assign(d.requires, { engine: 1 }),
  "unknown field in requires": (d) => void Object.assign(d.requires, { cell: "x" }),
  "sub-flows as a list": (d) => void Object.assign(d.requires, { flows: [] }),
  "no sub-flows": (d) => void delete d.requires.flows,
  "sub-flow range >=": (d) =>
    void Object.assign(d.requires, { flows: { "sample-check": ">=1.0.0" } }),
  "sub-flow range ~": (d) =>
    void Object.assign(d.requires, { flows: { "sample-check": "~1.0.0" } }),
  "sub-flow range exact": (d) =>
    void Object.assign(d.requires, { flows: { "sample-check": "1.0.0" } }),
  "sub-flow range 1.x": (d) => void Object.assign(d.requires, { flows: { "sample-check": "1.x" } }),
  "sub-flow with capitals": (d) =>
    void Object.assign(d.requires, { flows: { Sample_Check: "^1.0.0" } }),
  "no custom properties": (d) => void delete loose(d).customProperties,
  "more custom properties": (d) => void Object.assign(props(d), { other: { a: 1 } }),
  "no flow version": (d) => void delete props(d)["tamma:flowVersion"],
  "flow version 1.0": (d) => {
    props(d)["tamma:flowVersion"] = "1.0";
  },
  "flow version 01.0.0": (d) => {
    props(d)["tamma:flowVersion"] = "01.0.0";
  },
  "flow version with a pre-release": (d) => {
    props(d)["tamma:flowVersion"] = "1.0.0-a";
  },
  "flow version with ten digits": (d) => {
    props(d)["tamma:flowVersion"] = "1.0.1234567890";
  },
  "other flow version": (d) => {
    props(d)["tamma:flowVersion"] = "1.0.1";
  },
  "no pools": (d) => void delete props(d)["tamma:pools"],
  "empty pools": (d) => {
    props(d)["tamma:pools"] = [];
  },
  "unknown pool": (d) => {
    props(d)["tamma:pools"] = ["moon"];
  },
  "a pool twice": (d) => {
    props(d)["tamma:pools"] = ["saas", "saas"];
  },
  "both pools": (d) => {
    props(d)["tamma:pools"] = ["saas", "desktop"];
  },
  "rollback of a version": (d) => {
    props(d)["tamma:rollbackOf"] = "0.9.0";
  },
  "rollback of no version": (d) => {
    props(d)["tamma:rollbackOf"] = "before";
  },
  "version 0": (d) => void Object.assign(d, { version: 0 }),
  "version 1.5": (d) => void Object.assign(d, { version: 1.5 }),
  "version as text": (d) => void Object.assign(d, { version: "1" }),
  "version above what Elsa holds": (d) => void Object.assign(d, { version: 3_000_000_000 }),
  "no variables": (d) => void delete loose(d).variables,
  "variable without a type": (d) => void delete loose(d.variables[0] as never).typeName,
  "unknown field on top": (d) => void Object.assign(d, { somethingNew: [1, { a: null }] }),
  "no inputs or outputs": (d) => {
    delete d.inputs;
    delete d.outputs;
    delete d.outcomes;
  },
  "outcome that is no text": (d) => void Object.assign(d, { outcomes: [1] }),
  "root of another type": (d) => void Object.assign(d.root, { type: "Elsa.Sequence" }),
  "no activities": (d) => void Object.assign(d.root, { activities: [] }),
  "no connections field": (d) => void delete loose(d.root as never).connections,
  "step id with a dash": (d) => void Object.assign(step(d, "Report"), { id: "re-port" }),
  "step id with a digit first": (d) => void Object.assign(step(d, "Report"), { id: "1st" }),
  "step without a type": (d) => void delete loose(step(d, "Report") as never).type,
  "step version 0": (d) => void Object.assign(step(d, "Report"), { version: 0 }),
  "input that is a number": (d) => {
    step(d, "Begin").maxSteps = 3 as never;
  },
  "input that is null": (d) => {
    step(d, "Begin").maxSteps = null;
  },
  "input in JavaScript": (d) => {
    step(d, "Begin").maxSteps = {
      typeName: "Int32",
      expression: { type: "JavaScript", value: "1" },
    };
  },
  "input without a type": (d) => {
    step(d, "Begin").maxSteps = { expression: { type: "Literal", value: 1 } };
  },
  "input with a field more": (d) => {
    step(d, "Begin").maxSteps = {
      typeName: "Int32",
      expression: { type: "Literal", value: 1 },
      note: "x",
    };
  },
  "output to no variable": (d) => {
    step(d, "Begin").stateJson = { typeName: "String", memoryReference: { id: "" } };
  },
  "connection without a target": (d) => void delete loose(route(d, "Begin") as never).target,
  "connection from no step": (d) => void Object.assign(route(d, "Begin").source, { activity: "" }),
  "a step id twice": (d) => void Object.assign(step(d, "Report"), { id: "Record" }),
  "the flowchart's id on a step": (d) => void Object.assign(d.root, { id: "Report" }),
  "connection to a step that is not there": (d) =>
    void Object.assign(route(d, "Begin").target, { activity: "Gone" }),
  "connection from a step that is not there": (d) =>
    void d.root.connections.push({ source: { activity: "Gone" }, target: { activity: "Pick" } }),
  ...Object.fromEntries(
    [
      ["autoUpdateConsumingWorkflows", true],
      ["autoUpdateConsumingWorkflows", 1],
      ["autoUpdateConsumingWorkflows", "true"],
      ["autoUpdateConsumingWorkflows", "x"],
      ["autoUpdateConsumingWorkflows", null],
      ["usableAsActivity", true],
      ["usableAsActivity", null],
      ["usableAsActivity", "x"],
      ["activityCategory", "x"],
      ["activityCategory", 1],
      ["somethingNew", 1],
    ].map(([name, value]): [string, Change] => [
      `option ${name} ${JSON.stringify(value)}`,
      (d) => {
        d.options = { [String(name)]: value };
      },
    ]),
  ),
  "port that is a number": (d) => void Object.assign(route(d, "Begin").source, { port: 1 }),
};

const BUMP_CHANGES: Record<string, Change> = {
  same: () => {},
  "other $schema": (d) => void Object.assign(d, { $schema: "elsewhere" }),
  "other Elsa version": (d) => void Object.assign(d, { version: 7 }),
  "other name": (d) => void Object.assign(d, { name: "Other" }),
  "keys in another order": (d) => {
    const { root, ...rest } = structuredClone(d);
    for (const k of Object.keys(d)) delete loose(d)[k];
    Object.assign(d, { root, ...rest });
  },
  "a value": (d) => {
    step(d, "Begin").maxSteps = {
      typeName: "Int32",
      expression: { type: "Literal", value: 9 },
    };
  },
  "a route": (d) =>
    void Object.assign(route(d, "RunTask", "Failed").target, { activity: "AskPerson" }),
  "a step's place": (d) => void Object.assign(step(d, "Report"), { metadata: { x: 1 } }),
  "steps in another order": (d) => void d.root.activities.reverse(),
  "a step added": (d) =>
    void d.root.activities.push({ id: "Extra", type: "Elsa.Finish", version: 1 }),
  "a step removed": (d) => void d.root.activities.pop(),
  "a step renamed": (d) => void Object.assign(step(d, "Report"), { id: "Tell" }),
  "a step's activity": (d) => void Object.assign(step(d, "Report"), { type: "Elsa.Finish" }),
  "a step's version": (d) => void Object.assign(step(d, "Report"), { version: 2 }),
  "the flowchart's id": (d) => void Object.assign(d.root, { id: "OtherChart" }),
  "an input added": (d) => void Object.assign(d, { inputs: [{ name: "a", type: "String" }] }),
  "an input by typeName": (d) =>
    void Object.assign(d, { inputs: [{ name: "a", typeName: "String" }] }),
  "an output added": (d) => void Object.assign(d, { outputs: [{ name: "a", type: "String" }] }),
  "an outcome added": (d) => void Object.assign(d, { outcomes: ["Shipped"] }),
  "a higher engine": (d) => void Object.assign(d.requires, { engine: ">=2" }),
  "other pools": (d) => {
    props(d)["tamma:pools"] = ["saas"];
  },
  "one more pool": (d) => {
    props(d)["tamma:pools"] = ["saas", "desktop"];
  },
  "another range": (d) => void Object.assign(d.requires, { flows: { "sample-check": "~1.0.0" } }),
  "no range": (d) => void delete d.requires.flows,
  "a variable added": (d) =>
    void d.variables.push({ id: "more", name: "More", typeName: "String" }),
  "a custom property": (d) => void Object.assign(props(d), { other: 1 }),
  "a rollback mark alone": (d) => {
    props(d)["tamma:rollbackOf"] = "1.0.0";
  },
};

/** A change to more than one thing needs the larger bump, and back again may need another. */
function bumpCases(): BumpCase[] {
  const out: BumpCase[] = [];
  const base = text(JSON.parse(build));
  for (const [name, change] of Object.entries(BUMP_CHANGES)) {
    const after = text(changed(build, change));
    out.push({ name, before: base, after, earlier: [] });
    out.push({ name: `${name}, undone`, before: after, after: base, earlier: [] });
    out.push({
      name: `${name}, from 1.1.0`,
      before: text(JSON.parse(build11)),
      after,
      earlier: [base],
    });
  }
  const back = (change: Change = () => {}) =>
    text(
      changed(build, (d) => {
        props(d)["tamma:flowVersion"] = "1.1.1";
        props(d)["tamma:rollbackOf"] = "1.0.0";
        change(d);
      }),
    );
  const eleven = text(JSON.parse(build11));
  out.push(
    { name: "rollback", before: eleven, after: back(), earlier: [base] },
    { name: "rollback to an unknown version", before: eleven, after: back(), earlier: [] },
    {
      name: "rollback with a change",
      before: eleven,
      after: back((d) => void Object.assign(d, { name: "Other" })),
      earlier: [base],
    },
    // As written: 40.0 and 40 are the same number and not the same text.
    { name: "40.0 as 40", before: build, after: base, earlier: [] },
  );
  return out;
}

const VERSIONS = ["0.1.0", "0.2.5", "1.0.0", "1.2.3", "1.2.10", "1.10.0", "2.0.0", "01.0.0", "1.0"];
const RANGES = ["^0.1.0", "~0.1.0", "^1.0.0", "^1.2.3", "~1.2.3", "~1.2.4", "1.2.3", "^2.0.0"];
const NOT_RANGES = [
  ">=1.0.0",
  "1.x",
  "*",
  "latest",
  "^1.0",
  "^01.0.0",
  "^1.0.1234567890",
  "=1.0.0",
];

/** Small graphs at random, the same ones each time, where loops that Elsa refuses are common. */
function graphCases(count: number): GraphCase[] {
  let seed = 20261220;
  const random = (below: number) => {
    // A linear congruential step (Numerical Recipes), enough to vary small graphs.
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 2 ** 32) * below);
  };
  return Array.from({ length: count }, (_, n) => {
    const size = 2 + random(7);
    const name = (i: number) => `S${i}`;
    const edges = new Map<string, [string, string]>();
    for (let i = 1; i < size; i++) {
      const from = name(random(i));
      edges.set(`${from} ${name(i)}`, [from, name(i)]);
    }
    for (let i = random(size + 3); i > 0; i--) {
      const [from, to] = [name(random(size)), name(random(size))];
      edges.set(`${from} ${to}`, [from, to]);
    }
    return { name: `graph ${n}`, entry: "S0", edges: [...edges.values()] };
  });
}

export const FILES = {
  build: "sample-build/1.0.0.json",
  build11: "sample-build/1.1.0.json",
  check: "sample-check/1.0.0.json",
};

function setCases(): SetCase[] {
  const at = (source: string, version: string, elsa: number, change: Change = () => {}) => {
    const d = changed(source, (x) => {
      props(x)["tamma:flowVersion"] = version;
      x.version = elsa;
      change(x);
    });
    return { path: `${d.definitionId}/${version}.json`, text: text(d) };
  };
  const named = (name: string) => (d: BrainFlow) => void Object.assign(d, { name });
  const one = { path: FILES.build, text: build };
  const two = { path: FILES.build11, text: build11 };
  const check = { path: FILES.check, text: sampleCheck };
  const LOCKED = "\u0000hash"; // replaced by the file's own hash
  const lock = (...files: { path: string }[]) =>
    Object.fromEntries(files.map((f) => [f.path.replace("/", "@").replace(/\.json$/, ""), LOCKED]));
  const all = (name: string, files: SetCase["files"]): SetCase => ({
    name,
    files,
    lock: lock(...files),
  });
  return [
    all("as published", [one, two, check]),
    all("too small a bump", [one, at(build11, "1.0.1", 2), check]),
    all("a larger bump than needed", [one, at(build11, "2.0.0", 2), check]),
    all("nothing changed", [one, at(build, "1.0.1", 2), check]),
    all("a gap in Elsa's numbers", [one, at(build11, "1.1.0", 3), check]),
    all("first version is Elsa's second", [at(build, "1.0.0", 2), check]),
    all("a rollback", [
      one,
      two,
      at(build, "1.1.1", 3, (d) => {
        props(d)["tamma:rollbackOf"] = "1.0.0";
      }),
      check,
    ]),
    all("a rollback of the version before", [
      one,
      at(build, "1.0.1", 2, (d) => {
        props(d)["tamma:rollbackOf"] = "1.0.0";
      }),
      check,
    ]),
    all("a rollback that changes something", [
      one,
      two,
      at(build, "1.1.1", 3, (d) => {
        props(d)["tamma:rollbackOf"] = "1.0.0";
        d.name = "Other";
      }),
      check,
    ]),
    all("three patches", [
      one,
      at(build, "1.0.1", 2, named("B")),
      at(build, "1.0.9", 3, named("C")),
      at(build, "1.0.10", 4, named("D")),
      check,
    ]),
    { name: "not locked yet", files: [one, two, check], lock: lock(one, check) },
    { name: "a locked file is gone", files: [one, check], lock: lock(one, two, check) },
    {
      name: "a locked file changed",
      files: [at(build, "1.0.0", 1, named("New")), check],
      lock: { ...lock(check), "sample-build@1.0.0": "0".repeat(64) },
    },
    { name: "no sub-flow", files: [one], lock: lock(one) },
    all("a sub-flow out of range", [
      at(
        build,
        "1.0.0",
        1,
        (d) => void Object.assign(d.requires, { flows: { "sample-check": "^2.0.0" } }),
      ),
      check,
    ]),
  ];
}

export const cases = (): Cases => ({
  files: [
    ...Object.entries(FILE_CHANGES).map(([name, change]) => ({
      name,
      path: FILES.build,
      text: text(changed(build, change)),
    })),
    { name: "not JSON", path: FILES.build, text: "{" },
    { name: "a list", path: FILES.build, text: "[]" },
    { name: "Windows line endings", path: FILES.build, text: build.replaceAll("\n", "\r\n") },
    { name: "in another folder", path: "sample-other/1.0.0.json", text: build },
    { name: "with another name", path: "sample-build/1.0.0-a.json", text: build },
    {
      name: "a key twice",
      path: FILES.build,
      text: build.replace('"version": 1,', '"version": 1,\n  "version": 1,'),
    },
  ],
  bumps: bumpCases(),
  ranges: [...RANGES, ...NOT_RANGES].flatMap((range) =>
    VERSIONS.map((version) => ({ version, range })),
  ),
  graphs: graphCases(400),
  sets: setCases(),
});
