import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { validateText } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import {
  addStep,
  type DesktopDoc,
  desktopAdapter,
  desktopCatalog,
  moveStep,
  removeStep,
  renameStep,
  setStepField,
} from "../src/index.ts";

const load = (name: string) =>
  JSON.parse(
    readFileSync(fileURLToPath(new URL(`../fixtures/flows/${name}`, import.meta.url)), "utf8"),
  ) as DesktopDoc;
const ids = (d: DesktopDoc) => d.stages.map((s) => s.stage_id);

describe("edits", () => {
  it("never change the document they are given", () => {
    const doc = load("project.repos.discover/1.0.0.json");
    const before = JSON.stringify(doc);
    addStep(doc, { kind: "action", stage_id: "x", action: "repos.report", params: {} }, "find");
    removeStep(doc, "record");
    moveStep(doc, "report", 0);
    renameStep(doc, "find", "search");
    expect(JSON.stringify(doc)).toBe(before);
  });

  it("add a step after another, or first", () => {
    const doc = load("project.repos.discover/1.0.0.json");
    const step = { kind: "action" as const, stage_id: "x", action: "repos.report", params: {} };
    expect(ids(addStep(doc, step, "find"))).toEqual(["find", "x", "record", "report"]);
    expect(ids(addStep(doc, step, null))).toEqual(["x", "find", "record", "report"]);
  });

  it("refuse a step id already used", () => {
    const doc = load("project.repos.discover/1.0.0.json");
    expect(() =>
      addStep(doc, { kind: "action", stage_id: "find", action: "repos.report", params: {} }, null),
    ).toThrow(/already/);
  });

  it("switch a format-1 flow to format 2 when a step needs it", () => {
    const doc = load("project.repos.discover/1.0.0.json");
    const next = addStep(doc, { kind: "outcome", stage_id: "done", outcome: "changed" }, "report");
    expect(next.format).toBe(2);
    expect(next.version).toBe("1.0.0");
    expect(Object.keys(next)[0]).toBe("format");
  });

  it("remove a step and send its routes to where it went", () => {
    const doc = load("project.review.sample/1.2.0.json");
    const next = removeStep(doc, "settle");
    expect(ids(next)).not.toContain("settle");
    const text = desktopAdapter.serialize(next);
    expect(text).not.toContain('"settle"');
    const loop = next.stages.find((s) => s.stage_id === "again") as Record<string, unknown>;
    expect(loop.next).toBe("ask");
  });

  it("removing an outcome step leaves routes ending the flow", () => {
    const doc = load("project.review.sample/1.2.0.json");
    const next = removeStep(doc, "rejected");
    const gate = next.stages.find((s) => s.stage_id === "ask") as Record<string, unknown>;
    expect(gate.rejected).toBe("end");
  });

  it("reorder steps", () => {
    const doc = load("project.repos.discover/1.0.0.json");
    expect(ids(moveStep(doc, "report", 0))).toEqual(["report", "find", "record"]);
    expect(ids(moveStep(doc, "find", 2))).toEqual(["record", "report", "find"]);
  });

  it("rename a step everywhere it is named", () => {
    const doc = load("project.review.sample/1.2.0.json");
    const next = renameStep(doc, "report", "tell");
    const text = desktopAdapter.serialize(next);
    expect(text).not.toContain('"report"');
    expect((next.stages[4] as Record<string, unknown>).body).toBe("tell");
    expect((next.stages[5] as Record<string, unknown>).stage_id).toBe("tell");
    expect(
      validateText(desktopAdapter, text, {
        catalog: desktopCatalog,
        engine: 2,
        knownFlows: new Map([["project.repos.discover", ["1.0.0"]]]),
      }).issues,
    ).toEqual([]);
  });

  it("set a field on a step, removing it with undefined", () => {
    const doc = load("project.repos.discover/1.0.0.json");
    const next = setStepField(doc, "find", ["params", "max_depth"], 2);
    expect(
      (next.stages[0] as unknown as { params: Record<string, unknown> }).params.max_depth,
    ).toBe(2);
    const cleared = setStepField(next, "find", ["params", "max_depth"], undefined);
    expect("max_depth" in (cleared.stages[0] as unknown as { params: object }).params).toBe(false);
  });
});
