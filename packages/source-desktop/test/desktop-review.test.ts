// What the review of the Desktop checks found (#26), one test for each reproduction.
import { type ActionCatalog, rollback, type VersionFile, validateText } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import { type DesktopDoc, desktopContract } from "../src/index.ts";
import { catalog, checkout, flow } from "./desktop/catalog.ts";

const REASON = /format 2.*this Desktop folder.*format 1/;
const { adapter, catalog: read } = desktopContract(checkout());
const ed = adapter.editor!;
const versions = adapter.versions!;

// biome-ignore lint/suspicious/noExplicitAny: a flow on its way to being another
type Change = (f: any) => void;
const made = (version: string, change: Change = () => {}): DesktopDoc => {
  const f = { ...structuredClone(flow), version };
  change(f);
  return adapter.parse(JSON.stringify(f)).doc!;
};
const file = (doc: DesktopDoc, published = false): VersionFile<DesktopDoc> => ({
  version: doc.version,
  published,
  doc,
});
const issues = (doc: DesktopDoc, ctx: object = {}) =>
  validateText(adapter, adapter.serialize(doc), { catalog: read, ...ctx }).issues;
const bumps = (doc: DesktopDoc, ctx: object) =>
  issues(doc, ctx).filter((i) => i.code === "version-bump");

describe("a file of format 2 on a checkout of format 1", () => {
  const v2 = made("1.0.0", (f) => Object.assign(f, { format: 2, changelog: "New." }));
  const among = { files: [file(v2, true)], catalog: read };

  it("is never copied, by any way that makes a file", () => {
    expect(() => ed.duplicate(v2, "sample.copy")).toThrow(REASON);
    expect(() => versions.raise(v2, { ...among, next: true })).toThrow(REASON);
    expect(() =>
      versions.stamp({ ...v2, title: "Other" }, { ...among, note: "Calls a new one" }),
    ).toThrow(REASON);
    expect(versions.refuses!(v2)).toMatch(REASON);
    expect(versions.refuses!(made("1.0.0"))).toBeUndefined();
  });

  it("is refused where a file comes in, and so is an id Desktop does not load", () => {
    expect(versions.refuses!(made("1.0.0", (f) => (f.id = "sample")))).toMatch(/needs a dot/);
    expect(() =>
      versions.raise(
        made("1.0.0", (f) => (f.id = "sample")),
        { ...among, next: true },
      ),
    ).toThrow(/needs a dot/);
  });

  it("can be saved with the number its changes need, for its JSON can be edited", () => {
    const other = { ...v2, title: "Other" };
    expect(versions.raise(other, among)?.version).toBe("1.0.1");
  });

  it("is read-only in the form, with one reason", () => {
    expect(ed.locked!(v2)).toMatch(/format 2.*format 1.*JSON/);
    expect(ed.locked!(made("1.0.0"))).toBeUndefined();
    const on = desktopContract(checkout({ catalog: { ...catalog, definitionFormat: 2 } }));
    expect(on.adapter.editor!.locked?.(v2)).toBeUndefined();
  });
});

describe("a step whose kind is no text", () => {
  it("is reported by the schema of a checkout of format 2, and throws nothing", () => {
    const two = desktopContract(checkout({ catalog: { ...catalog, definitionFormat: 2 } }));
    const text = '{"format":2,"stages":[{"kind":{"toString":1}}]}';
    const { issues: found } = validateText(two.adapter, text, { catalog: two.catalog });
    expect(found.map((i) => i.code)).toContain("schema");
  });
});

describe("a rollback", () => {
  const back = (change: Change) =>
    rollback(versions, [file(made("1.0.0", change), true), file(made("2.0.0"), true)], {
      to: "1.0.0",
      catalog: read,
    });

  it("to what the open catalog refuses is not made, and says why", () => {
    expect(() => back((f) => (f.triggers = { "made-up": {} }))).toThrow(/made-up/);
    expect(() => back((f) => (f.stages[0].action = "sample.gone"))).toThrow(/sample\.gone/);
  });

  it("is checked for what it has also when it needs a newer engine than the catalog's", () => {
    const newer = (f: { requires: object }) => (f.requires = { ...f.requires, engine: ">=4" });
    expect(() =>
      back((f) => {
        newer(f);
        f.stages[0].action = "sample.gone";
      }),
    ).toThrow(/Desktop would refuse 1\.0\.0 now: .*sample\.gone/);
    // The engine alone is the one chosen to check against, not what the version has.
    expect(back(newer).version).toBe("2.1.0");
  });

  it("to what it takes is made", () => {
    expect(back((f) => (f.title = "Before")).version).toBe("2.0.1");
  });
});

describe("the drafts before and after a version", () => {
  const swap: Change = (f) => f.stages.unshift(...f.stages.splice(1, 1));
  const more: Change = (f) => f.stages.push({ ...f.stages[2], stage_id: "more" });
  const shipped = made("1.0.0");
  const among = (...drafts: DesktopDoc[]) => ({
    shipped: adapter.serialize(shipped),
    published: [shipped],
    unpublished: drafts,
  });

  it("the one before counts in the live check, as it does at save", () => {
    const draft = made("2.0.0", (f) => f.stages.shift());
    const doc = made("2.0.1", (f) => {
      f.stages.shift();
      f.stages.reverse();
    });
    expect(bumps(doc, among(draft))).toEqual([
      expect.objectContaining({
        severity: "error",
        pointer: "/version",
        message: expect.stringMatching(/2\.0\.0.*3\.0\.0/),
      }),
    ]);
    expect(bumps(made("3.0.0", swap), among(draft))).toEqual([]);
  });

  it("so does the one after, when a change of this one makes its number too small", () => {
    const after = made("1.1.1", (f) => {
      more(f);
      f.title = "Other";
    });
    // With the step the version after has, all is well; without it, that one adds a step.
    expect(bumps(made("1.1.0", more), among(after))).toEqual([]);
    const without = made("1.1.0", (f) => (f.title = "Other words"));
    const [said, ...rest] = bumps(without, among(after));
    expect(rest).toEqual([]);
    expect(said?.severity).toBe("error");
    expect(said?.message).toMatch(/1\.1\.1.*1\.2\.0.*step more was added/);

    const files = [file(shipped, true), file(after)];
    const raised = versions.raise(without, { files, catalog: read });
    expect(raised?.version).toBe("2.0.0");
    expect(raised?.reasons.join()).toContain("1.1.1");
  });

  it("count when nothing of the flow is published yet", () => {
    const doc = made("1.0.1", swap);
    expect(bumps(doc, { unpublished: [shipped] })).toHaveLength(1);
    expect(bumps(made("2.0.0", swap), { unpublished: [shipped] })).toEqual([]);
  });
});

describe("one rule for ranges", () => {
  const all = { ...catalog.engine.features, "kind:call": 1, "field:next": 1, "field:on": 1 };
  const on = desktopContract(
    checkout({
      catalog: { ...catalog, definitionFormat: 2, engine: { ...catalog.engine, features: all } },
    }),
  );
  const { requires: _, ...rest } = flow;
  const calling = {
    ...rest,
    format: 2,
    requires: { engine: ">=2" },
    stages: [
      ...flow.stages.slice(0, 1),
      { kind: "call", stage_id: "ask", flow: "sample.child", range: "^0.0.3" },
      ...flow.stages.slice(2),
    ],
  };
  const ranges = (v: string) =>
    validateText(on.adapter, JSON.stringify(calling), {
      catalog: on.catalog,
      knownFlows: new Map([["sample.child", [v]]]),
    }).issues.filter((i) => i.code === "unsatisfied-range");

  it("a call takes what Desktop's caret takes", () => {
    expect(ranges("0.0.5")).toEqual([]);
    expect(ranges("0.1.0")).toHaveLength(1);
    expect(on.adapter.versions!.satisfies("0.0.5", "^0.0.3")).toBe(true);
  });
});

describe("numbers as they are written", () => {
  const seed = (n: string, version: string) =>
    adapter.parse(
      JSON.stringify({ ...flow, version }).replace('"depth":2', `"depth":2,"seed":${n}`),
    ).doc!;
  const [a, b] = [seed("9007199254740992", "1.0.0"), seed("9007199254740993", "1.0.1")];

  it("two that JavaScript has as one are two contents", () => {
    expect(versions.content(a)).not.toBe(versions.content(b));
    const [first, second] = [file(a, true), file(b, true)];
    const made = rollback(versions, [first, second], { to: "1.0.0", catalog: read });
    expect(made.version).toBe("1.0.2");
    expect(adapter.serialize(made.doc)).toContain("9007199254740992");
  });

  it("also in a trigger's rule", () => {
    const rule = (n: string, version: string) =>
      adapter.parse(JSON.stringify({ ...flow, version }).replace('_secs":60', `_secs":${n}`)).doc!;
    const [x, y] = [rule("9007199254740992", "1.0.0"), rule("9007199254740993", "1.0.1")];
    expect(bumps(y, { shipped: adapter.serialize(x) })).toEqual([
      expect.objectContaining({ message: expect.stringContaining("rule changed") }),
    ]);
  });
});

describe("a new step", () => {
  it("starts with values its action takes, and without those it has none for", () => {
    const inputs = {
      type: "object",
      additionalProperties: false,
      required: ["roots", "modes"],
      properties: {
        roots: { type: "array", minItems: 1, items: { type: "string", pattern: "^x" } },
        modes: { type: "array", minItems: 2, items: { enum: ["fast", "slow"] } },
      },
    };
    const own = {
      ...read,
      actions: [{ ...read.actions[0]!, inputs, floors: [] }],
    } as ActionCatalog;
    expect(ed.newStep("action", "look", own)).toMatchObject({
      params: { modes: ["fast", "fast"] },
    });
    expect((ed.newStep("action", "look", own) as { params: object }).params).not.toHaveProperty(
      "roots",
    );
  });
});

describe("versions at the largest number", () => {
  it("a fix of 1.0.4294967295 is 1.1.0", () => {
    const shipped = made("1.0.4294967295");
    const doc = made("1.1.0", (f) => (f.title = "Other"));
    expect(bumps(doc, { shipped: adapter.serialize(shipped) })).toEqual([]);
    const raised = versions.raise(
      { ...doc, version: shipped.version },
      { files: [file(shipped, true)], catalog: read },
    );
    expect(raised?.version).toBe("1.1.0");
  });
});

it("a range over 32 bits is one that cannot be read by Desktop's loader", () => {
  const doc = made("1.0.0", (f) => (f.requires.flows["sample.child"] = "^1.4294967296"));
  expect(issues(doc).map((i) => [i.code, i.pointer])).toContainEqual([
    "schema",
    "/requires/flows/sample.child",
  ]);
});

describe("a whole number that the file writes as a decimal", () => {
  const read2 = (n: string) =>
    adapter.parse(JSON.stringify(flow).replace('"depth":2', `"depth":${n}`)).doc!;
  const id = flow.stages[0]!.stage_id;
  const depth = (doc: DesktopDoc) => /"depth":([^,}]+)/.exec(adapter.serialize(doc))?.[1];

  it("can be set to the same number, written plainly", () => {
    const doc = read2("2.0");
    expect(issues(doc).map((i) => i.code)).toEqual(["bad-params"]);
    const fixed = ed.setStepField(doc, id, ["params", "depth"], 2);
    expect(depth(fixed)).toBe("2");
    expect(issues(fixed)).toEqual([]);
    expect(versions.content(fixed)).not.toBe(versions.content(doc));
    expect(depth(ed.setField(fixed, ["title"], "Other"))).toBe("2");
    expect(depth(ed.setStepField(fixed, id, ["params", "depth"], 1))).toBe("1");
    expect(depth(doc)).toBe("2.0");
  });

  it("stays as it is when another field is set", () => {
    expect(depth(ed.setField(read2("2.0"), ["title"], "Other"))).toBe("2.0");
    expect(depth(ed.setField(read2("9007199254740993"), ["title"], "Other"))).toBe(
      "9007199254740993",
    );
  });

  it("is not set when it is too large to tell from the one there, and the JSON is named", () => {
    const set = (n: number) => () =>
      ed.setStepField(read2("9007199254740993"), id, ["params", "depth"], n);
    expect(set(9007199254740992)).toThrow(/too large to write exactly: edit it in the JSON/);
    expect(depth(set(7)())).toBe("7");
  });
});

describe("the flows a flow starts, in a reason for its version", () => {
  const shipped = made("1.0.0");
  const among = { shipped: adapter.serialize(shipped), published: [shipped], unpublished: [] };
  const reasons = (change: Change) =>
    bumps(made("1.0.1", change), among)
      .map((i) => i.message)
      .join("\n");

  it("say which flow it starts, and never the field's name", () => {
    const starts = (flows: object) => (f: { requires: object }) =>
      (f.requires = { ...f.requires, flows });
    const added = reasons(starts({ "sample.child": "^1.0", "sample.other": "^1.0" }));
    expect(added).toContain("it now starts sample.other");
    expect(added).not.toContain("requires.flows");
    expect(reasons(starts({}))).toContain("it no longer starts sample.child");
    expect(reasons(starts({ "sample.child": "^1.2" }))).toContain(
      "it starts other versions of sample.child",
    );
  });
});
