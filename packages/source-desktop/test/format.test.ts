// Format 2 is there only when the open catalog or checkout offers it.
import { END, type NodeKind, rollback, validateText } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import { type DesktopDoc, desktopContract, desktopSchemas } from "../src/index.ts";
import { catalog, checkout, flow } from "./desktop/catalog.ts";

const doc = flow as unknown as DesktopDoc;
/** For an engine that every catalog has: a newer one is refused before anything else. */
const plain = { ...flow, requires: { engine: ">=1" } };
const { definitionFormat: _, ...silent } = catalog;
const v2 = JSON.stringify(desktopSchemas.v2);
/** A catalog of format 2 whose engine also has these features. */
function withFeatures(...more: string[]) {
  const features = { ...catalog.engine.features, ...Object.fromEntries(more.map((f) => [f, 2])) };
  return { ...catalog, definitionFormat: 2, engine: { ...catalog.engine, features } };
}
const ALL = ["branch", "loop", "wait", "gate", "call", "outcome"]
  .map((k) => `kind:${k}`)
  .concat(["role", "retry", "on", "next", "params", "limits"].map((f) => `field:${f}`));
const REASON = /format 2.*this Desktop folder.*format 1/;

const OFF: [what: string, files: Parameters<typeof checkout>[0]][] = [
  ["a catalog of format 1", {}],
  ["a catalog of format 1 beside a schema of format 2", { v2 }],
  ["a catalog that says nothing", { catalog: silent }],
  ["a catalog that says nothing beside a schema of format 2", { catalog: silent, v2 }],
  ["a catalog that cannot be used", { catalog: {} }],
];
const ON: [what: string, files: Parameters<typeof checkout>[0]][] = [
  ["no contract files at all", { catalog: null, schema: null }],
  ["no catalog", { catalog: null }],
  ["a catalog of format 2 that has it all", { catalog: withFeatures(...ALL), v2 }],
];

describe.each(OFF)("with %s", (_what, files) => {
  const { adapter, catalog: read, ownCopies } = desktopContract(checkout(files));
  const ed = adapter.editor!;

  it("no edit makes a flow format 2", () => {
    const edits: [string, () => DesktopDoc][] = [
      ["a step title", () => ed.setStepField(doc, "look", ["title"], "Look")],
      ["a role", () => ed.setStepField(doc, "look", ["role"], "x")],
      ["a retry", () => ed.setStepField(doc, "look", ["retry", "max"], 2)],
      ["a route", () => ed.connect(doc, "look", "next", "tell")],
      ["an outcome route", () => ed.connect(doc, "look", "on:failed", "$end")],
      ["a changelog", () => ed.setField(doc, ["changelog"], "New.")],
      ["a limit", () => ed.setField(doc, ["limits", "max_steps"], 3)],
      ["a parameter", () => ed.setField(doc, ["params", "x"], { type: "string" })],
      ["a gate", () => ed.addStep(doc, ed.newStep("gate", "ask", read), "look")],
    ];
    for (const [what, edit] of edits) expect(edit, what).toThrow(REASON);
  });

  it("a flow that is format 2 already is in the form to read, and is not copied", () => {
    const old = { ...doc, format: 2, changelog: "New." } as DesktopDoc;
    expect(ed.locked?.(old)).toMatch(REASON);
    expect(() => ed.duplicate(old, "sample.copy")).toThrow(REASON);
    const among = { files: [{ version: "1.0.0", published: true, doc: old }], catalog: read };
    expect(() => adapter.versions!.raise(old, { ...among, next: true })).toThrow(REASON);
  });

  it("says which fields are off, and offers no other kind of step", () => {
    const off = (kind: NodeKind) =>
      ed
        .stepFields(kind)
        .filter((f) => f.off !== undefined)
        .map((f) => f.path[0]);
    expect(off("action")).toEqual(["title", "role", "retry", "on", "next"]);
    for (const f of ed.stepFields("action")) if (f.off) expect(f.off).toMatch(REASON);
    expect(ed.stepKinds).toEqual(["action"]);
    for (const path of ["params", "limits", "changelog"]) {
      expect(ed.fieldOff?.([path]), path).toMatch(REASON);
    }
    for (const path of ["title", "triggers", "requires", "version"]) {
      expect(ed.fieldOff?.([path]), path).toBeUndefined();
    }
  });

  it("still makes every edit of format 1", () => {
    const next = ed.setStepField(ed.moveStep(doc, "tell", 0), "look", ["params", "depth"], 3);
    expect(next.format).toBeUndefined();
    expect(ed.removeStep(next, "look").format).toBeUndefined();
    // What is there by mistake can go.
    const wrong = { ...doc, changelog: "New." };
    expect(ed.setField(wrong, ["changelog"], undefined).format).toBeUndefined();
  });

  it("a flow of format 2 is an error, once", () => {
    const text = JSON.stringify({ ...plain, format: 2, changelog: "New." });
    const found = validateText(adapter, text, { catalog: read }).issues.filter(
      (i) => i.code === "format",
    );
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ severity: "error", pointer: "/format" });
    expect(found[0]?.message).toMatch(REASON);
  });

  it("a step that needs it is not told to use it", () => {
    const stages = [{ ...flow.stages[0], title: "Look" }, ...flow.stages.slice(1)];
    const { issues } = validateText(adapter, JSON.stringify({ ...plain, stages }), {
      catalog: read,
    });
    const [said] = issues.filter((i) => i.code === "format");
    expect(said?.message).toMatch(REASON);
    expect(said?.message).not.toContain('set "format"');
  });

  it("going back to a version of format 2 is refused, with the reason", () => {
    const old = { ...doc, format: 2, changelog: "New." } as DesktopDoc;
    const files = [old, { ...doc, version: "1.0.1" }].map((d) => ({
      version: d.version,
      published: true,
      doc: d,
    }));
    expect(() => rollback(adapter.versions!, files, { to: "1.0.0", catalog: read })).toThrow(
      REASON,
    );
  });

  it("no stand-in for its schema is named", () => {
    expect(ownCopies.map((o) => o.file).join(" ")).not.toContain("flow-definition.v2");
  });
});

describe.each(ON)("with %s", (_what, files) => {
  const { adapter } = desktopContract(checkout(files));
  const ed = adapter.editor!;

  it("format 2 is used when a field needs it", () => {
    expect(ed.setStepField(doc, "look", ["title"], "Look").format).toBe(2);
    expect(ed.setField(doc, ["changelog"], "New.").format).toBe(2);
    expect(ed.stepKinds).toContain("gate");
    expect(ed.stepFields("action").some((f) => f.off !== undefined)).toBe(false);
    expect(ed.fieldOff?.(["changelog"])).toBeUndefined();
  });
});

// Desktop's format 2 comes in waves, so one catalog has only some of it.
describe("with format 2, and only branches of it", () => {
  /** A schema as the first wave may have it: the stand-in without titles, parallel and join. */
  const wave1 = JSON.stringify(desktopSchemas.v2, (key, value) => {
    if (key === "enum" && value.includes("parallel")) return ["action", "branch"];
    if (key === "const" && (value === "parallel" || value === "join")) return "none";
    // Format 1 lists there what a step starts, and so will the next one.
    if (key === "properties" && value.engine) return { ...value, flows: { type: "object" } };
    if (!value?.stage_id) return value;
    const { title: _t, ...rest } = value;
    return rest;
  });
  const { adapter, catalog: read } = desktopContract(
    checkout({ catalog: withFeatures("kind:branch"), v2: wave1 }),
  );
  const ed = adapter.editor!;
  const branched = ed.addStep(doc, ed.newStep("branch", "pick", read), "look");
  const found = (d: object) => validateText(adapter, JSON.stringify(d), { catalog: read }).issues;

  it("offers branches, and no other kind", () => {
    expect(ed.stepKinds).toEqual(["action", "branch"]);
    expect(branched.format).toBe(2);
    const routed = ed.connect(ed.connect(branched, "pick", "else", "tell"), "pick", "case:0", END);
    expect(found(routed).filter((i) => /format|schema|kind/.test(i.code))).toEqual([]);
    for (const kind of ["loop", "wait", "gate", "call", "outcome", "parallel", "join"] as const) {
      expect(() => ed.addStep(doc, ed.newStep(kind, "x", read), "look"), kind).toThrow(
        /engine|format/,
      );
    }
  });

  it("has each field that its engine does not list off, with the reason", () => {
    const off = (kind: NodeKind) => ed.stepFields(kind).filter((f) => f.off !== undefined);
    expect(off("action").map((f) => f.path[0])).toEqual(["title", "role", "retry", "on", "next"]);
    expect(off("branch").map((f) => f.path[0])).toEqual(["title"]);
    for (const f of off("action")) expect(f.off).not.toMatch(REASON);
    expect(ed.fieldOff?.(["params"])).toMatch(/engine/);
    expect(ed.fieldOff?.(["limits"])).toMatch(/engine/);
    expect(ed.fieldOff?.(["changelog"])).toBeUndefined();
    const edits: [string, () => DesktopDoc][] = [
      ["a step title", () => ed.setStepField(branched, "look", ["title"], "Look")],
      ["a title on a second step", () => ed.setStepField(titled, "tell", ["title"], "Tell")],
      ["a role", () => ed.setStepField(branched, "look", ["role"], "x")],
      ["a retry", () => ed.setStepField(branched, "look", ["retry", "max"], 2)],
      ["a route", () => ed.connect(branched, "look", "next", "tell")],
      ["an outcome route", () => ed.connect(branched, "look", "on:failed", END)],
      ["a limit", () => ed.setField(branched, ["limits", "max_steps"], 3)],
      ["a parameter", () => ed.setField(branched, ["params", "x"], { type: "string" })],
    ];
    for (const [what, edit] of edits) expect(edit, what).toThrow(/Desktop folder/);
  });
  const titled = structuredClone(branched);
  titled.stages[0]!.title = "Look";

  it("lets what is there by mistake go", () => {
    expect(ed.setStepField(titled, "look", ["title"], undefined).stages[0]).not.toHaveProperty(
      "title",
    );
  });

  it("removes a branch without a field that is off: the step before goes on to the next", () => {
    const next = ed.removeStep(branched, "pick");
    expect(ed.stepIds(next)).toEqual(["look", "start", "tell"]);
    expect(next.stages.some((s) => "next" in s)).toBe(false);
  });

  it("offers one field by its own feature", () => {
    const one = desktopContract(
      checkout({ catalog: withFeatures("kind:branch", "field:next"), v2: wave1 }),
    ).adapter.editor!;
    expect(one.connect(branched, "look", "next", "tell").stages[0]?.next).toBe("tell");
    expect(() => one.connect(branched, "look", "on:failed", END)).toThrow(/engine/);
  });

  it("says when a file uses a kind or a field the engine does not list", () => {
    const gate = { ...branched, stages: [...branched.stages, ed.newStep("gate", "ask", read)] };
    expect(found(gate)).toContainEqual(
      expect.objectContaining({ code: "unsupported-kind", severity: "error", nodeId: "ask" }),
    );
    const retry = structuredClone(branched);
    retry.stages[0]!.retry = { max: 2 };
    expect(found(retry)).toContainEqual(
      expect.objectContaining({
        code: "format",
        severity: "warning",
        pointer: "/stages/0/retry",
        message: expect.stringContaining("Desktop's own check of the flow decides"),
      }),
    );
  });

  it("does not take titles, parallel or join from the stand-in schema or the engine alone", () => {
    const { editor } = desktopContract(
      checkout({ catalog: withFeatures("kind:branch", "kind:parallel", "kind:join") }),
    ).adapter;
    expect(editor!.stepKinds).toEqual(["action", "branch"]);
    expect(editor!.stepFields("action").find((f) => f.path[0] === "title")?.off).toMatch(/format/);
    const has = desktopContract(
      checkout({ catalog: withFeatures("kind:parallel", "kind:join"), v2 }),
    ).adapter.editor!;
    expect(has.stepKinds).toEqual(["action", "parallel", "join"]);
    expect(has.stepFields("join").find((f) => f.path[0] === "title")?.off).toBeUndefined();
  });

  it("asks for a note only when its format has one", () => {
    const bare = JSON.parse(wave1);
    delete bare.properties.changelog;
    const at = (schema: string) =>
      desktopContract(checkout({ catalog: withFeatures("kind:branch"), v2: schema })).adapter;
    expect(at(wave1).versions!.takesNote!(branched)).toBe(true);
    const without = at(JSON.stringify(bare));
    expect(without.versions!.takesNote!(branched)).toBe(false);
    expect(without.editor!.fieldOff?.(["changelog"])).toMatch(/format/);
  });
});
