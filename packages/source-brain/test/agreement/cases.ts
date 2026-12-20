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
}
/** A file whose activities are listed as Tamma's validator walks them. */
export interface WalkCase {
  name: string;
  text: string;
}
/** A variable, and an expression that gives it to an input that is a whole number. */
export interface NumberCase {
  variable: Record<string, unknown>;
  expression: Record<string, unknown>;
}
/**
 * An input with a safety bound, as a file writes it, where MIN, MAX, UNDER and OVER stand for the
 * ends of the bound and the numbers just past them. `kind` is what sort of bound it is: the harness
 * takes one of Tamma's of that sort, and the editor one of the sample catalog's.
 */
export interface BoundCase {
  kind: BoundKind;
  input: string;
}
export type BoundKind = "plain" | "zero or less" | "below zero" | "each number";
export interface Cases {
  files: FileCase[];
  bumps: BumpCase[];
  ranges: RangeCase[];
  graphs: GraphCase[];
  sets: SetCase[];
  walks: WalkCase[];
  numbers: NumberCase[];
  bounds: BoundCase[];
  engines: string[];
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
  "engine 1.0": (d) => void Object.assign(d.requires, { engine: ">=1.0" }),
  "engine 1.1": (d) => void Object.assign(d.requires, { engine: ">=1.1" }),
  "engine 0.1": (d) => void Object.assign(d.requires, { engine: ">=0.1" }),
  "engine 1.": (d) => void Object.assign(d.requires, { engine: ">=1." }),
  "engine 1.x": (d) => void Object.assign(d.requires, { engine: ">=1.x" }),
  "engine too large": (d) => void Object.assign(d.requires, { engine: ">=2147483648" }),
  "engine with a part too large": (d) =>
    void Object.assign(d.requires, { engine: ">=1.2147483648" }),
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
  "sub-flow range with ten digits": (d) =>
    void Object.assign(d.requires, { flows: { "sample-check": "^1.0.1000000000" } }),
  "sub-flow range with nine digits": (d) =>
    void Object.assign(d.requires, { flows: { "sample-check": "^1.0.100000000" } }),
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
  "variable that starts as a number": (d) => void Object.assign(d.variables[0]!, { value: 5 }),
  "variable that starts as text": (d) => void Object.assign(d.variables[0]!, { value: "5" }),
  "variable that starts as null": (d) => void Object.assign(d.variables[0]!, { value: null }),
  "variable that starts as a list": (d) => void Object.assign(d.variables[0]!, { value: [] }),
  "variable without a first value": (d) => void delete d.variables[0]!.value,
  "the flowchart's variable that starts as a number": (d) => {
    d.root.variables = [{ id: "more", name: "More", typeName: "Int32", value: 5 }];
  },
  "two inputs of one name": (d) =>
    void Object.assign(d, { inputs: [{ name: "a", type: "String" }, { name: "a" }] }),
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
  "step version above what Elsa holds": (d) =>
    void Object.assign(step(d, "Report"), { version: 3_000_000_000 }),
  "flowchart version above what Elsa holds": (d) =>
    void Object.assign(d.root, { version: 3_000_000_000 }),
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
  "connection to $end": (d) => void Object.assign(route(d, "Begin").target, { activity: "$end" }),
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
  "the same engine as 1.0": (d) => void Object.assign(d.requires, { engine: ">=1.0" }),
  "a higher engine as 1.1": (d) => void Object.assign(d.requires, { engine: ">=1.1" }),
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
  "two inputs of one name": (d) =>
    void Object.assign(d, { inputs: ["String", "Int32"].map((type) => ({ name: "a", type })) }),
  "two outputs of one name": (d) =>
    void Object.assign(d, { outputs: ["String", "String"].map((type) => ({ name: "a", type })) }),
  "an input with a number for a name": (d) =>
    void Object.assign(d, { inputs: [{ name: 1, type: "String" }] }),
  "an input without a name": (d) =>
    void Object.assign(d, { inputs: [{ type: "String" }, { name: null, type: "String" }] }),
  "an outcome twice": (d) => void Object.assign(d, { outcomes: ["Shipped", "Shipped"] }),
  "a step in the flowchart's metadata": (d) => {
    d.root.metadata = { kept: [{ id: "Aside", type: "Elsa.Finish" }] };
  },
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
  // The same value in another spelling, in a change and in a rollback.
  const spelled = (source: string, value: string) =>
    source.replace('"customProperties": {', `"customProperties": {\n    "other": ${value},`);
  for (const [one, other] of [
    ["0.7", "0.70"],
    ["100", "1e2"],
    ["1e2", "1E2"],
    ["1e2", "1e+2"],
    ["0", "-0"],
    ["12345678901234567890123", "12345678901234567890124"],
    ['"\u00b7"', '"\\u00b7"'],
    ['"a/b"', '"a\\/b"'],
    ['{ "a": 1, "b": 2 }', '{"b":2,"a":1}'],
  ] as const) {
    const [was, now] = [spelled(base, one), spelled(base, other)];
    out.push(
      { name: `${one} as ${other}`, before: was, after: now, earlier: [] },
      {
        name: `rollback with ${one} as ${other}`,
        before: eleven,
        after: spelled(back(), other),
        earlier: [was],
      },
    );
  }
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
  // Written as `at` writes, so that a version made from it can have its very content.
  const one = at(build, "1.0.0", 1);
  const two = { path: FILES.build11, text: build11 };
  const check = { path: FILES.check, text: sampleCheck };
  const all = (name: string, files: SetCase["files"]): SetCase => ({ name, files });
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
    all("a version without the one before", [two, check]),
    all("no sub-flow", [one]),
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

/** Places below the root where an object with an id and a type can be. */
function walkCases(): WalkCase[] {
  const aside = {
    id: "Aside",
    type: "Sample.SummaryActivity",
    stateJson: { typeName: "String", expression: { type: "Literal", value: "" } },
  };
  const places: Record<string, Change> = {
    nowhere: () => {},
    "the flowchart's metadata": (d) =>
      void Object.assign(d.root, { metadata: { deep: [[aside]] } }),
    "the flowchart's custom properties": (d) =>
      void Object.assign(d.root, { customProperties: { aside } }),
    "a step's metadata": (d) => void Object.assign(step(d, "Report"), { metadata: { aside } }),
    "a step's own field": (d) => void Object.assign(step(d, "Report"), { body: aside }),
    "a literal": (d) =>
      void Object.assign(step(d, "Report"), {
        channel: { typeName: "String", expression: { type: "Literal", value: aside } },
      }),
    "a connection": (d) => void Object.assign(route(d, "Begin"), { aside }),
    "the flow's custom properties": (d) => void Object.assign(props(d), { aside }),
    "another activity": (d) =>
      void Object.assign(d.root, {
        metadata: { outer: { id: 1, type: "Elsa.Sequence", activities: [aside] } },
      }),
    "a type without an id": (d) => void Object.assign(d.root, { metadata: { type: "x" } }),
    "an id of null": (d) => void Object.assign(d.root, { metadata: { type: "x", id: null } }),
    "a type that is a number": (d) =>
      void Object.assign(d.root, { metadata: { type: 1, id: "x" } }),
    "an expression with an id": (d) =>
      void Object.assign(step(d, "Report"), {
        channel: { typeName: "String", expression: { type: "Literal", value: "", id: "x" } },
      }),
  };
  return Object.entries(places).map(([name, change]) => ({
    name,
    text: text(changed(build, change)),
  }));
}

/** What a variable can start as, and the ways an expression can name it. */
function numberCases(): NumberCase[] {
  const by = { type: "Variable", value: { id: "v", name: "v" } };
  const starts = (typeName: string, ...values: unknown[]): NumberCase[] =>
    values.map((value) => ({ variable: { id: "v", name: "v", typeName, value }, expression: by }));
  const five = { id: "v", name: "v", typeName: "Int32", value: "5" };
  return [
    ...starts("Int32", "101", " 7 ", "-3", "+3", "abc", "1.5", "40.0", "1e1", "3000000000"),
    ...starts("Int32", "", null, 101, 1.5, {}),
    ...starts("Int32?", "101"),
    ...starts("System.Int32", "101"),
    ...starts("Int64", "101"),
    ...starts("Double", "7", "1.5"),
    ...["Decimal", "Byte", "Int16", "Single", "Float", "Long", "Int"].flatMap((t) =>
      starts(t, "7"),
    ),
    ...starts("String", "7", "abc"),
    ...starts("Boolean", "true"),
    ...starts("Object", "5", "abc"),
    ...starts("Nope", "5"),
    { variable: { ...five, isArray: true, value: "[1]" }, expression: by },
    { variable: five, expression: { type: "Variable", value: { name: "v" } } },
    { variable: five, expression: { type: "Variable", value: { id: "w", name: "v" } } },
    { variable: five, expression: { type: "Variable", value: "v" } },
    { variable: five, expression: { type: "Variable", value: null } },
    { variable: five, expression: { type: "Variable" } },
    ...[30, "30", "40.0", "1e1", "abc"].map((value) => ({
      variable: five,
      expression: { type: "Literal", value },
    })),
  ];
}

/** Ways to write an input with a safety bound. */
function boundCases(): BoundCase[] {
  const literal = (typeName: string, value: string) =>
    `{"typeName":"${typeName}","expression":{"type":"Literal","value":${value}}}`;
  const numbers = ["MIN", "MAX", "UNDER", "OVER", "0", "-1", "-7", "-0"];
  const written = [
    "MIN.0",
    "1e1",
    "1.5",
    '"MAX"',
    '" MAX "',
    '"+MAX"',
    '"OVER"',
    '"MAX.0"',
    '"1e1"',
  ];
  const none = ["null", '""', '"abc"', "true", "[MAX]", "{}", "99999999999"];
  const by = `{"typeName":"Int32","expression":{"type":"Variable","value":{"id":"v","name":"v"}}}`;
  const bare = '{"typeName":"Int32","expression":{"type":"Literal"}}';
  const each = ["MIN", "MAX", "UNDER", "OVER", "MAX.0", "1e0", '"1"', "null", "true"].map(
    (n) => `{"a":MIN,"b":${n}}`,
  );
  const texts = [
    ...each,
    "",
    " ",
    "{}",
    "[]",
    "[1]",
    "{",
    "null",
    '"x"',
    '{"a":1,"a":2}',
    ' {"a":1} ',
    "MAX",
  ];
  return [
    ...(["plain", "zero or less", "below zero"] as const).flatMap((kind) =>
      [...[...numbers, ...written, ...none].map((v) => literal("Int32", v)), by, bare].map(
        (input) => ({ kind, input }),
      ),
    ),
    ...[...texts.map((t) => literal("String", JSON.stringify(t))), literal("String", "null")].map(
      (input): BoundCase => ({ kind: "each number", input }),
    ),
    { kind: "each number", input: by.replace("Int32", "String") },
    { kind: "each number", input: bare.replace("Int32", "String") },
  ];
}

const ENGINES = [
  ...[">=1", ">=2", ">=1.0", ">=1.0.0", ">=1.1", ">=1.0.1", ">=1.00", ">=2147483647"],
  ...[
    ">=2147483647.1",
    ">=2147483648",
    ">=1.2147483648",
    ">=1.",
    ">=1..0",
    ">=1.x",
    ">= 1",
    "1",
    "",
  ],
];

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
    ...["1.0", "1e0", "10e-1", "-0"].flatMap((n) => [
      {
        name: `version written ${n}`,
        path: FILES.build,
        text: build.replace('"version": 1,', `"version": ${n},`),
      },
      {
        name: `a step's version written ${n}`,
        path: FILES.build,
        text: build.replace(/("type": "Sample\.StartActivity",\s*"version": )1/, `$1${n}`),
      },
      {
        name: `the flowchart's version written ${n}`,
        path: FILES.build,
        text: build.replace(/("type": "Elsa\.Flowchart",\s*"version": )1/, `$1${n}`),
      },
    ]),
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
  walks: walkCases(),
  numbers: numberCases(),
  bounds: boundCases(),
  engines: ENGINES,
});
