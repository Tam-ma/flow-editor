// Regression tests for the findings of the first review of PR #1.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { validateText } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import {
  addStep,
  type DesktopDoc,
  desktopAdapter,
  desktopCatalog,
  removeStep,
  renameStep,
  writeDoc,
} from "../src/index.ts";

const read = (p: string) =>
  readFileSync(fileURLToPath(new URL(`../fixtures/flows/${p}`, import.meta.url)), "utf8");
const discover = read("project.repos.discover/1.0.0.json");
const sample = read("project.review.sample/1.2.0.json");
const known = new Map([["project.repos.discover", ["1.0.0"]]]);
// The format-2 stub needs engine 2, which Desktop does not run yet: check against it explicitly.
const ctx = { catalog: desktopCatalog, knownFlows: known, engine: 2 };
const doc = (t: string) => JSON.parse(t) as DesktopDoc;

describe("validation never throws", () => {
  const odd: unknown[] = [
    { stages: [{ stage_id: { toString: 5 } }] },
    { id: { toString: 5 }, title: [], stages: [{ kind: { a: 1 }, stage_id: 3 }] },
    { stages: { a: 1 } },
    { stages: [null, 1, "x", { kind: "action", stage_id: "a", params: null }] },
    { triggers: { x: { outcomes: [{ toString: 1 }] } }, stages: [] },
    [],
    "text",
    null,
  ];
  for (const value of odd) {
    it(JSON.stringify(value), () => {
      expect(() => validateText(desktopAdapter, JSON.stringify(value), ctx)).not.toThrow();
    });
  }
});

describe("expressions follow steps", () => {
  it("renaming a step rewrites steps.<id> in conditions", () => {
    const next = renameStep(renameStep(doc(sample), "find", "lookup"), "report", "show");
    const text = desktopAdapter.serialize(next);
    expect(text).toContain("steps.lookup.output.count");
    expect(text).toContain("steps.show.outcome");
    expect(validateText(desktopAdapter, text, ctx).issues).toEqual([]);
  });

  it("a condition naming a step that does not exist is reported", () => {
    const next = removeStep(doc(sample), "find");
    const issues = validateText(desktopAdapter, desktopAdapter.serialize(next), ctx).issues;
    expect(issues.map((i) => i.code)).toContain("unknown-target");
  });
});

describe("removing a step keeps the other routes", () => {
  it("a step that fell through to the removed one keeps its destination", () => {
    const d = doc(sample);
    d.stages = [
      { kind: "action", stage_id: "a", action: "repos.report", params: {}, on: { failed: "c" } },
      { kind: "action", stage_id: "b", action: "repos.report", params: {}, next: "end" },
      { kind: "outcome", stage_id: "c", outcome: "x" },
    ];
    const next = removeStep(d, "b");
    expect((next.stages[0] as Record<string, unknown>).next).toBe("end");
  });
});

describe("the end target is reserved", () => {
  it("no step may be called end", () => {
    expect(() => renameStep(doc(sample), "find", "end")).toThrow(/reserved/);
    expect(() =>
      addStep(doc(sample), { kind: "outcome", stage_id: "end", outcome: "x" }, null),
    ).toThrow(/reserved/);
    const text = sample.replace('"stage_id": "approved"', '"stage_id": "end"');
    expect(validateText(desktopAdapter, text, ctx).issues.map((i) => i.code)).toContain("schema");
  });
});

describe("format 2 needs engine 2", () => {
  it("an action-only format-2 flow declaring engine 1 is refused", () => {
    const d = doc(discover);
    const v2 = { format: 2, ...d, stages: d.stages.map((s) => ({ ...s, next: "end" })) };
    v2.stages = v2.stages.map((s, i, all) => ({ ...s, next: all[i + 1]?.stage_id ?? "end" }));
    const issues = validateText(desktopAdapter, JSON.stringify(v2, null, 2), ctx).issues;
    expect(issues.map((i) => i.code)).toEqual(["engine-too-low"]);
  });
});

describe("writing keeps the file's own style", () => {
  it("returns the original text when nothing changed, for every fixture and CRLF", () => {
    for (const text of [discover, sample, discover.replaceAll("\n", "\r\n"), `﻿${discover}`]) {
      const d = desktopAdapter.parse(text).doc as DesktopDoc;
      expect(writeDoc(text, d)).toBe(text);
    }
  });

  it("keeps CRLF and a BOM after an edit", () => {
    const text = `﻿${discover.replaceAll("\n", "\r\n")}`;
    const d = desktopAdapter.parse(text).doc as DesktopDoc;
    d.title = "Changed";
    const out = writeDoc(text, d);
    expect(out.startsWith("﻿")).toBe(true);
    expect(out).toContain('"title": "Changed",\r\n');
    expect(out.replaceAll("\r\n", "")).not.toContain("\n");
  });
});
