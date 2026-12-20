// Format 2 is there only when the open catalog or checkout offers it.
import { type NodeKind, rollback, validateText } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import { type DesktopDoc, desktopContract, desktopSchemas } from "../src/index.ts";
import { catalog, checkout, flow } from "./desktop/catalog.ts";

const doc = flow as unknown as DesktopDoc;
/** For an engine that every catalog has: a newer one is refused before anything else. */
const plain = { ...flow, requires: { engine: ">=1" } };
const { definitionFormat: _, ...silent } = catalog;
const v2 = JSON.stringify(desktopSchemas.v2);
const REASON = /format 2.*this Desktop checkout.*format 1/;

const OFF: [what: string, files: Parameters<typeof checkout>[0]][] = [
  ["a catalog of format 1", {}],
  ["a catalog of format 1 beside a schema of format 2", { v2 }],
  ["a catalog that says nothing", { catalog: silent }],
  ["a catalog that cannot be used", { catalog: {} }],
];
const ON: [what: string, files: Parameters<typeof checkout>[0]][] = [
  ["no contract files at all", { catalog: null, schema: null }],
  ["no catalog", { catalog: null }],
  ["a catalog of format 2", { catalog: { ...catalog, definitionFormat: 2 } }],
  ["a schema of format 2, and a catalog that says nothing", { catalog: silent, v2 }],
];

describe.each(OFF)("with %s", (_what, files) => {
  const { adapter, catalog: read, stubNote } = desktopContract(checkout(files));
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
    expect(stubNote ?? "").not.toContain("flow-definition.v2");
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
