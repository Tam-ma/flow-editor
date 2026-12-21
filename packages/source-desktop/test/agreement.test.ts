// The editor's own answers for flows that Desktop refuses or takes, as its code and docs/spec/
// FLOW-TOOLING.md read in tamma-desktop #985 at 420034295. Nothing here runs Desktop: the finding
// code of each case says which of its rules the case was written for, and is not checked.
import { namesShown, validateText } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import { type DesktopDoc, desktopContract } from "../src/index.ts";
import { catalog, checkout, flow, schema } from "./desktop/catalog.ts";

const contract = desktopContract(checkout());
const known = new Map([
  ["sample.agree", ["1.0.0"]],
  ["sample.child", ["1.0.0", "1.2.0", "0.1.4"]],
]);
const file = "flows/sample.agree/1.0.0.json";

function check(text: string, ctx: object = {}): [string, string | undefined][] {
  const { issues } = validateText(contract.adapter, text, {
    catalog: contract.catalog,
    knownFlows: known,
    file,
    ...ctx,
  });
  return issues.filter((i) => i.severity === "error").map((i) => [i.code, i.pointer]);
}

// biome-ignore lint/suspicious/noExplicitAny: a flow on its way to being wrong
type Change = (f: any) => void;
const changed = (change: Change) => {
  const f = structuredClone(flow);
  change(f);
  return JSON.stringify(f, null, 2);
};
/** The flow's text with a piece of it written another way, as no JSON writer would. */
const written = (from: string, to: string) => {
  const text = JSON.stringify(flow, null, 2);
  expect(text.split(from)).toHaveLength(2);
  return text.replace(from, () => to);
};

it("the made-up contract can be used, and its flow is right", () => {
  expect(contract.errors).toEqual([]);
  expect(contract.ownCopies).toEqual([]);
  expect(check(JSON.stringify(flow))).toEqual([]);
});

const DEPTH = "/stages/0/params/depth";
const nested = (n: number) => `{"sample.deep": ${"[".repeat(n)}${"]".repeat(n)}}`;

/** The Desktop rule it is for, what is wrong, the text, then the editor's code and its place. */
const CASES: [desktop: string, what: string, text: string, code: string, at?: string][] = [
  ["path", "another id", changed((f) => (f.id = "sample.else")), "path-mismatch", "/id"],
  ["path", "another version", changed((f) => (f.version = "1.0.1")), "path-mismatch", "/version"],
  ["size", "over 4 MiB", JSON.stringify(flow) + " ".repeat(4 << 20), "parse"],
  ["json", "not JSON", "{", "parse"],
  ["json", "a key twice", written('"depth": 2', '"depth": 2, "depth": 2'), "parse"],
  ["json", "a byte order mark", `\ufeff${JSON.stringify(flow)}`, "parse"],
  ["json", "half a character", written('"Agree"', '"\\ud800"'), "parse", "/title"],
  ["json", "half a character in a name", written('"title"', '"x\\udc00": 1, "title"'), "parse"],
  ["json", "a number out of range", written('"depth": 2', '"depth": 2, "ratio": 1e999'), "parse"],
  ["json", "nested too deep", nested(127), "parse"],
  [
    "engine_too_new",
    "a newer engine",
    changed((f) => (f.requires.engine = ">=4")),
    "needs-newer-engine",
    "/requires/engine",
  ],
  ["schema", "a format that is not there", changed((f) => (f.format = 2)), "format", "/format"],
  ["schema", "a title on a step", changed((f) => (f.stages[0].title = "Look")), "schema"],
  ["schema", "a changelog", changed((f) => (f.changelog = "New.")), "schema"],
  [
    "schema",
    "a skip with no outcomes",
    changed((f) => delete f.triggers["sample-opened"].outcomes),
    "schema",
    "/triggers/sample-opened",
  ],
  [
    "action",
    "no such action",
    changed((f) => (f.stages[0].action = "sample.none")),
    "unknown-action",
  ],
  [
    "action",
    "one no flow calls",
    changed((f) => (f.stages[0].action = "sample.other")),
    "unknown-action",
  ],
  ["inputs", "a wrong type", changed((f) => (f.stages[0].params.depth = "2")), "bad-params", DEPTH],
  ["inputs", "an unknown one", changed((f) => (f.stages[0].params.x = 1)), "bad-params"],
  [
    "inputs",
    "a reference to a parameter",
    changed((f) => (f.stages[0].params.depth = { $param: "d" })),
    "unknown-param",
  ],
  [
    "floor",
    "a looser value",
    changed((f) => (f.stages[0].params.depth = 7)),
    "loosened-floor",
    DEPTH,
  ],
  [
    "engine_too_low",
    "a newer action",
    changed((f) => (f.requires.engine = ">=1")),
    "engine-too-low",
  ],
  [
    "engine_too_low",
    "a newer trigger",
    changed((f) => (f.triggers["sample-late"] = {})),
    "engine-too-low",
    "/requires/engine",
  ],
  [
    "trigger",
    "one nothing fires",
    changed((f) => (f.triggers["sample-made-up"] = {})),
    "unknown-trigger",
    "/triggers/sample-made-up",
  ],
  [
    "trigger",
    "one only an object has",
    changed((f) => (f.triggers.constructor = {})),
    "unknown-trigger",
    "/triggers/constructor",
  ],
  [
    "outcome",
    "one the last step never gives",
    changed((f) => (f.triggers["sample-opened"].outcomes = ["found"])),
    "missing-outcome",
    "/triggers/sample-opened/outcomes/0",
  ],
  [
    "step_twice",
    "one step id",
    changed((f) => (f.stages[2].stage_id = "look")),
    "duplicate-step",
    "/stages/2/stage_id",
  ],
  [
    "flow_undeclared",
    "no requires.flows",
    changed((f) => delete f.requires.flows),
    "requires-flows",
    "/stages/1/params/flow",
  ],
  [
    "flow_unused",
    "a flow no step starts",
    changed((f) => (f.requires.flows["sample.agree"] = "^1.0")),
    "requires-flows",
    "/requires/flows/sample.agree",
  ],
  [
    "flow_range",
    "a flow that is not there",
    changed((f) => {
      f.requires.flows = { "sample.gone": "^1.0" };
      f.stages[1].params.flow = "sample.gone";
    }),
    "unknown-flow",
    "/requires/flows/sample.gone",
  ],
  [
    "flow_range",
    "no such version",
    changed((f) => (f.requires.flows["sample.child"] = "^1.3")),
    "unsatisfied-range",
    "/requires/flows/sample.child",
  ],
  [
    "unreadable",
    "2.0 for a whole number",
    written('"depth": 2', '"depth": 2.0'),
    "bad-params",
    DEPTH,
  ],
  [
    "unreadable",
    "2e0 for a whole number",
    written('"depth": 2', '"depth": 2e0'),
    "bad-params",
    DEPTH,
  ],
  [
    "unreadable",
    "-0 for a whole number",
    written('"depth": 2', '"depth": -0'),
    "bad-params",
    DEPTH,
  ],
  [
    "unreadable",
    "1.0 in a list",
    written('"depth": 2', '"depth": 2, "sizes": [1, 1.0, null]'),
    "bad-params",
    "/stages/0/params/sizes/1",
  ],
  [
    "unreadable",
    "over 64 bits",
    written('"depth": 2', '"depth": 2, "seed": 18446744073709551616'),
    "bad-params",
    "/stages/0/params/seed",
  ],
  [
    "unreadable",
    "a skip of 60.0",
    written('_secs": 60', '_secs": 60.0'),
    "schema",
    "/triggers/sample-opened/skip_if_completed_within_secs",
  ],
  [
    "unreadable",
    "an engine over 32 bits",
    changed((f) => (f.requires.engine = ">=4294967296")),
    "engine-too-low",
    "/requires/engine",
  ],
  [
    "unreadable",
    "a range over 32 bits",
    changed((f) => (f.requires.flows["sample.child"] = "^1.4294967296")),
    "schema",
    "/requires/flows/sample.child",
  ],
];

describe("the editor refuses, for the Desktop rule", () => {
  it.each(CASES)("%s: %s", (_rule, _what, text, code, at) => {
    const found = check(text);
    expect(found.map(([c]) => c)).toContain(code);
    if (at !== undefined) expect(found).toContainEqual([code, at]);
  });

  it("in words: no problem names a field the way the file does", () => {
    const parsed = (text: string) => {
      try {
        return JSON.parse(text) as unknown;
      } catch {
        return null;
      }
    };
    const wrong = CASES.flatMap(([, what, text]) =>
      validateText(contract.adapter, text, {
        catalog: contract.catalog,
        knownFlows: known,
        file,
      })
        .issues.map((i) => ({
          what,
          message: i.message,
          shown: namesShown(i.message, [parsed(text), file], JSON.parse(schema)),
        }))
        .filter((x) => x.shown.length),
    );
    expect(wrong).toEqual([]);
  });

  it("unreadable: a version over 32 bits", () => {
    const text = changed((f) => (f.version = "1.4294967296.0"));
    const found = check(text, { file: "flows/sample.agree/1.4294967296.0.json" });
    expect(found).toEqual([["version-bump", "/version"]]);
  });
});

describe("the flow's id", () => {
  const ids = ["sample.core", "sample-plain"];
  const own = desktopContract(checkout({ catalog: { ...catalog, built_in: ids } }));
  const named = (id: string, of = own) =>
    validateText(
      of.adapter,
      changed((f) => (f.id = id)),
      {
        catalog: of.catalog,
        knownFlows: known,
      },
    ).issues.filter((i) => i.pointer === "/id");

  it.each(ids)("built_in: %s", (id) => {
    expect(own.errors).toEqual([]);
    expect(named(id)).toEqual([
      expect.objectContaining({
        code: "built-in-id",
        severity: "error",
        message: expect.stringMatching(/built into Tamma/),
      }),
    ]);
    const ed = own.adapter.editor!;
    const doc = flow as unknown as DesktopDoc;
    expect(() => ed.duplicate(doc, id)).toThrow(/built into Tamma/);
    expect(() => ed.setField(doc, ["id"], id)).toThrow(/built into Tamma/);
  });

  it("is not held to a list the catalog does not have", () => {
    expect(named("sample.core", contract)).toEqual([]);
    expect(contract.adapter.editor!.duplicate(flow as never, "sample.core").id).toBe("sample.core");
  });

  it("a list that cannot be read makes the catalog one that cannot be used", () => {
    const { errors } = desktopContract(checkout({ catalog: { ...catalog, built_in: [1] } }));
    expect(errors).toEqual([
      expect.objectContaining({ message: expect.stringContaining("/built_in") }),
    ]);
  });

  it.each([
    ["sample", /needs a dot/],
    ["Sample.One", /lower-case/],
    ["sample..one", /lower-case/],
  ])("schema: %s, in plain words", (id, words) => {
    expect(named(id)).toEqual([
      expect.objectContaining({
        code: "schema",
        severity: "error",
        message: expect.stringMatching(words),
      }),
    ]);
    const ed = own.adapter.editor!;
    expect(() => ed.duplicate(flow as never, id)).toThrow(words);
    expect(() => ed.setField(flow as never, ["id"], id)).toThrow(words);
  });

  it("is checked whatever the checkout's schema says", () => {
    const loose = schema.replace(/"id": \{[^}]*\}/, '"id": {"type": "string"}');
    expect(loose).not.toBe(schema);
    expect(named("sample", desktopContract(checkout({ schema: loose })))).toHaveLength(1);
  });
});

describe("the engine a flow needs", () => {
  const withEngine = (more: Record<string, number>) =>
    desktopContract(
      checkout({
        catalog: {
          ...catalog,
          engine: { ...catalog.engine, features: { ...catalog.engine.features, ...more } },
        },
      }),
    );
  const found = (of: ReturnType<typeof withEngine>, change: Change = () => {}) =>
    validateText(of.adapter, changed(change), { catalog: of.catalog, knownFlows: known }).issues;

  it("counts a step's parameter that the engine table names", () => {
    const of = withEngine({ "param:flow": 3 });
    expect(found(of)).toEqual([
      expect.objectContaining({
        code: "engine-too-low",
        severity: "error",
        message: expect.stringContaining("the Flow parameter"),
      }),
    ]);
    expect(found(of, (f) => (f.requires.engine = ">=3"))).toEqual([]);
    // Nothing uses it, so nothing asks for it.
    const without: Change = (f) => {
      f.stages.splice(1, 1);
      delete f.requires.flows;
    };
    expect(found(of, without)).toEqual([]);
  });

  it.each(["shape:sample", "sample", "field:sample"])("cannot be judged with %s", (name) => {
    const of = withEngine({ [name]: 2 });
    expect(of.errors).toEqual([]);
    expect(found(of)).toEqual([
      expect.objectContaining({
        severity: "warning",
        rule: "unknown-feature",
        pointer: "/requires/engine",
        message: expect.stringMatching(new RegExp(`${name}.*own check of the flow decides`)),
      }),
    ]);
    const [need] = of.adapter.versions!.head(flow as never, of.catalog)!.needs;
    expect(need?.doubt).toContain(name);
  });
});

describe("the editor takes", () => {
  it.each([
    ["2.0 where any number goes", written('"depth": 2', '"depth": 2, "ratio": 2.0')],
    [
      "the largest number of 64 bits",
      written('"depth": 2', '"depth": 2, "seed": 18446744073709551615'),
    ],
    ["a whole character of two halves", written('"Agree"', '"\\ud83d\\ude00"')],
    [
      "a range with its patch number",
      changed((f) => (f.requires.flows["sample.child"] = "^1.2.0")),
    ],
    // Below 1.0.0 Desktop stops at the next minor, whatever the patch number is.
    ["a range below 1.0.0", changed((f) => (f.requires.flows["sample.child"] = "^0.1.2"))],
    [
      "a range below 1.0.0, down to a patch",
      changed((f) => (f.requires.flows["sample.child"] = "^0.1")),
    ],
  ])("%s", (_what, text) => {
    expect(check(text)).toEqual([]);
  });

  it("nested as deep as it reads", () => {
    const found = validateText(contract.adapter, nested(126), { catalog: contract.catalog });
    expect(found.issues.map((i) => i.code)).not.toContain("parse");
  });

  it("^0.0.x as any later patch", () => {
    const text = changed((f) => (f.requires.flows["sample.child"] = "^0.0.3"));
    const at = (v: string) => check(text, { knownFlows: new Map([["sample.child", [v]]]) });
    expect(at("0.0.5")).toEqual([]);
    expect(at("0.0.2").map(([c]) => c)).toEqual(["unsatisfied-range"]);
    expect(at("0.1.0").map(([c]) => c)).toEqual(["unsatisfied-range"]);
    expect(contract.adapter.versions!.satisfies("0.0.5", "^0.0.3")).toBe(true);
  });
});

describe("the editor's version rules next to the published versions", () => {
  const shipped = (change: Change = () => {}) =>
    changed((f) => {
      f.version = "1.1.0";
      f.requires.engine = ">=2";
      change(f);
    });
  const against = (version: string, change: Change, before?: Change) =>
    check(
      changed((f) => {
        change(f);
        f.version = version;
      }),
      { shipped: shipped(before), file: `flows/sample.agree/${version}.json` },
    );

  it("below_newest: a version under the newest one", () => {
    expect(against("1.0.9", () => {})).toEqual([["version-bump", "/version"]]);
    expect(against("1.0.9", (f) => (f.title = "Other"))).toEqual([["version-bump", "/version"]]);
  });

  const swap: Change = (f) => f.stages.unshift(...f.stages.splice(1, 1));
  const BUMPS: [
    what: string,
    bump: "patch" | "minor" | "major",
    change: Change,
    before?: Change,
  ][] = [
    ["a step id gone", "major", (f) => f.stages.shift()],
    [
      "a kept step's action changed",
      "major",
      (f) => (f.stages[0] = { ...f.stages[0], action: "sample.tell", params: {} }),
    ],
    ["kept steps in another order", "major", swap],
    ["a trigger gone", "major", (f) => delete f.triggers["sample-asked"]],
    ["a step added", "minor", (f) => f.stages.unshift({ ...f.stages[2], stage_id: "first" })],
    [
      "a trigger added",
      "minor",
      (f) => (f.triggers["sample-late"] = {}),
      (f) => (f.requires.engine = ">=3"),
    ],
    ["a higher engine", "minor", (f) => (f.requires.engine = ">=3")],
    ["a range changed", "minor", (f) => (f.requires.flows["sample.child"] = "^1.2")],
    [
      "a range written with its patch number",
      "minor",
      (f) => (f.requires.flows["sample.child"] = "^1.0.0"),
    ],
    ["another title", "patch", (f) => (f.title = "Other")],
    ["a lower engine", "patch", () => {}, (f) => (f.requires.engine = ">=3")],
  ];
  it.each(BUMPS)("bump: %s is %s", (_what, bump, change, before) => {
    const change3: Change = (f) => {
      if (before && bump === "minor") before(f);
      change(f);
    };
    const enough = { patch: "1.1.1", minor: "1.2.0", major: "2.0.0" }[bump];
    const little = { patch: undefined, minor: "1.1.9", major: "1.9.9" }[bump];
    expect(against(enough, change3, before)).toEqual([]);
    if (little) expect(against(little, change3, before)).toEqual([["version-bump", "/version"]]);
    // The version offered for a save or a new version is the same one.
    const doc = (text: string) => contract.adapter.parse(text).doc as DesktopDoc;
    const was = { version: "1.1.0", published: true, doc: doc(shipped(before)) };
    const now = { ...doc(changed(change3)), version: "1.1.0" };
    const offered = { files: [was], catalog: contract.catalog };
    const { versions } = contract.adapter;
    expect(versions!.raise(now, offered)?.version).toBe(enough);
    expect(versions!.raise(now, { ...offered, next: true })?.version).toBe(enough);
  });
});

describe("a newer catalog", () => {
  it("needs no change here: its actions, triggers and floors are the ones that count", () => {
    const next = structuredClone(catalog);
    next.triggers.push({ id: "sample-new", title: "New" });
    Object.assign(next.engine.features, { "trigger:sample-new": 1, "action:sample.more": 1 });
    next.actions.push({ ...next.actions[2]!, id: "sample.more", outcomes: ["more"] });
    Object.assign(next.actions[0]!, { floors: [{ param: "depth", max: 1 }] });
    const text = changed((f) => {
      f.triggers["sample-new"] = { skip_if_completed_within_secs: 1, outcomes: ["more"] };
      delete f.triggers["sample-opened"];
      f.stages.push({ kind: "action", stage_id: "more", action: "sample.more", params: {} });
    });
    const c = desktopContract(checkout({ catalog: next }));
    expect(c.errors).toEqual([]);
    const ctx = { catalog: c.catalog, knownFlows: known };
    const codes = (text: string) => validateText(c.adapter, text, ctx).issues.map((i) => i.code);
    // The floor is lower now, so the flow's depth of 2 is too much.
    expect(codes(text)).toEqual(["loosened-floor"]);
    expect(codes(text.replace('"depth": 2', '"depth": 1'))).toEqual([]);
    expect(
      check(text)
        .map(([c]) => c)
        .sort(),
    ).toEqual(["unknown-action", "unknown-trigger"]);
  });

  it("may name its triggers only in the engine's features", () => {
    const { triggers: _, ...rest } = catalog;
    const c = desktopContract(checkout({ catalog: rest }));
    const ctx = { catalog: c.catalog, knownFlows: known };
    const codes = (text: string) => validateText(c.adapter, text, ctx).issues.map((i) => i.code);
    expect(codes(JSON.stringify(flow))).toEqual([]);
    expect(codes(changed((f) => (f.triggers["sample-made-up"] = {})))).toEqual(["unknown-trigger"]);
  });

  it("cannot be used with triggers that cannot be read", () => {
    for (const triggers of ["sample-asked", [{ title: "No id" }], [{ id: "" }]]) {
      const c = desktopContract(checkout({ catalog: { ...catalog, triggers } }));
      expect(c.errors).toHaveLength(1);
    }
  });
});

describe("the callers of a flow", () => {
  const versions = contract.adapter.versions!;
  const doc = (change: Change = () => {}) =>
    contract.adapter.parse(changed(change)).doc as DesktopDoc;

  it("include the steps that start it, with the range requires.flows gives", () => {
    const place = ["requires", "flows", "sample.child"];
    expect(versions.calls(doc())).toEqual([
      { flow: "sample.child", range: "^1.0", step: "start", place },
    ]);
    // Started twice, it is still one range.
    const twice = doc((f) => f.stages.push({ ...f.stages[1], stage_id: "again" }));
    expect(versions.calls(twice)).toHaveLength(1);
  });

  it("get a range where they declared none", () => {
    const bare = doc((f) => delete f.requires.flows);
    const [call] = versions.calls(bare);
    expect(call?.range).toBeUndefined();
    expect(versions.withRange(bare, call!, "^1.2").requires).toEqual({
      engine: ">=2",
      flows: { "sample.child": "^1.2" },
    });
    expect(bare.requires).toEqual({ engine: ">=2" });
  });
});
