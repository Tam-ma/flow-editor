import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { edgeHandles, validateText } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import { type DesktopDoc, desktopAdapter, desktopCatalog, desktopEditor } from "../src/index.ts";

const load = (name: string) =>
  JSON.parse(
    readFileSync(fileURLToPath(new URL(`../fixtures/${name}`, import.meta.url)), "utf8"),
  ) as DesktopDoc;
const ed = desktopEditor;
const stage = (d: DesktopDoc, id: string) =>
  d.stages.find((s) => s.stage_id === id) as Record<string, unknown>;
const ctx = {
  catalog: desktopCatalog,
  knownFlows: new Map([["project.repos.discover", ["1.0.0"]]]),
};
const issues = (d: DesktopDoc) =>
  validateText(desktopAdapter, desktopAdapter.serialize(d), ctx).issues.map((i) => i.code);

describe("the Desktop editor capability", () => {
  it("is offered by the adapter", () => {
    expect(desktopAdapter.editor).toBe(desktopEditor);
    expect(ed.stepKinds).toEqual([
      "action",
      "branch",
      "parallel",
      "join",
      "call",
      "loop",
      "wait",
      "gate",
      "outcome",
    ]);
  });

  it("makes a new action step that validates, with the catalog's first action", () => {
    const step = ed.newStep("action", "look", desktopCatalog) as Record<string, unknown>;
    expect(step).toMatchObject({ kind: "action", stage_id: "look", action: "repos.find" });
    const doc = ed.addStep(load("project.repos.discover.json"), step, "find");
    expect(doc.format).toBeUndefined();
    expect(issues(doc)).toEqual([]);
  });

  it("makes a new step of every kind", () => {
    for (const kind of ed.stepKinds) {
      const step = ed.newStep(kind, `${kind}_1`, desktopCatalog) as Record<string, unknown>;
      expect(step.kind).toBe(kind);
      expect(step.stage_id).toBe(`${kind}_1`);
    }
  });

  it("reads steps and their ids", () => {
    const doc = load("review.gate.v2.json");
    expect(ed.stepIds(doc).slice(0, 3)).toEqual(["find", "any", "fan"]);
    expect(ed.step(doc, "ask")).toMatchObject({
      kind: "gate",
      question: "Keep these repositories?",
    });
    expect(ed.step(doc, "nope")).toBeUndefined();
  });

  it("wraps the pure edits", () => {
    const doc = load("project.repos.discover.json");
    expect(ed.stepIds(ed.moveStep(doc, "report", 0))).toEqual(["report", "find", "record"]);
    expect(ed.stepIds(ed.removeStep(doc, "record"))).toEqual(["find", "report"]);
    expect(ed.stepIds(ed.renameStep(doc, "find", "look"))[0]).toBe("look");
    const changed = ed.setStepField(doc, "find", ["params", "max_depth"], 4);
    expect((stage(changed, "find").params as Record<string, unknown>).max_depth).toBe(4);
  });

  it("lists the route slots of each kind of step", () => {
    const doc = load("review.gate.v2.json");
    const slots = (id: string) => ed.routeSlots(doc, id, desktopCatalog).map((s) => s.handle);
    expect(slots("find")).toEqual(["next", "on:found", "on:limited", "on:failed"]);
    expect(slots("any")).toEqual(["case:0", "case:new", "else"]);
    expect(slots("fan")).toEqual(["fork"]);
    expect(slots("discover")).toEqual(["next"]);
    expect(slots("meet")).toEqual(["next"]);
    expect(slots("again")).toEqual(["body", "next"]);
    expect(slots("settle")).toEqual(["next", "timeout"]);
    expect(slots("ask")).toEqual(["approved", "rejected"]);
    expect(slots("approved")).toEqual([]);
  });

  it("gives every edge of the graph a slot its step has", () => {
    const doc = load("review.gate.v2.json");
    const g = desktopAdapter.toGraph(doc, desktopCatalog);
    for (const n of g.nodes) {
      const edges = g.edges.filter((e) => e.from === n.id);
      const have = new Set(ed.routeSlots(doc, n.id, desktopCatalog).map((s) => s.handle));
      for (const h of edgeHandles(edges)) expect(have, `${n.id} ${h}`).toContain(h);
    }
  });

  describe("connect sets the field the slot stands for", () => {
    const doc = load("review.gate.v2.json");
    it("next, outcome routes and ends", () => {
      expect(stage(ed.connect(doc, "find", "next", "fan"), "find").next).toBe("fan");
      expect(stage(ed.connect(doc, "find", "on:limited", "$end"), "find").on).toEqual({
        failed: "rejected",
        limited: "end",
      });
    });
    it("cases, a new case and else", () => {
      const a = ed.connect(doc, "any", "case:0", "ask");
      expect(stage(a, "any").cases).toEqual([{ when: "steps.find.output.count > 0", goto: "ask" }]);
      const b = ed.connect(doc, "any", "case:new", "approved");
      expect((stage(b, "any").cases as unknown[]).length).toBe(2);
      expect(stage(ed.connect(doc, "any", "else", "approved"), "any").else).toBe("approved");
    });
    it("forks, loop bodies, timeouts and gate answers", () => {
      expect(stage(ed.connect(doc, "fan", "fork", "ask"), "fan").branches).toEqual([
        "discover",
        "record",
        "ask",
      ]);
      expect(stage(ed.connect(doc, "fan", "fork", "record"), "fan").branches).toEqual([
        "discover",
        "record",
      ]);
      expect(stage(ed.connect(doc, "again", "body", "find"), "again").body).toBe("find");
      expect(stage(ed.connect(doc, "settle", "timeout", "rejected"), "settle").on_timeout).toBe(
        "rejected",
      );
      expect(stage(ed.connect(doc, "ask", "approved", "fan"), "ask").approved).toBe("fan");
      expect(stage(ed.connect(doc, "ask", "rejected", "$end"), "ask").rejected).toBe("end");
    });
    it("refuses routes a step cannot have", () => {
      expect(() => ed.connect(doc, "approved", "next", "ask")).toThrow(/no route/);
      expect(() => ed.connect(doc, "fan", "fork", "$end")).toThrow(/cannot end/);
      expect(() => ed.connect(doc, "find", "next", "missing")).toThrow(/no step/);
    });
    it("moves a format-1 flow to format 2 for a route only format 2 has", () => {
      const v1 = load("project.repos.discover.json");
      const next = ed.connect(v1, "find", "on:failed", "$end");
      expect(next.format).toBe(2);
      expect(stage(next, "find").on).toEqual({ failed: "end" });
    });
  });

  it("describes the fields of each kind for the inspector", () => {
    const paths = (k: Parameters<typeof ed.stepFields>[0]) =>
      ed.stepFields(k).map((f) => f.path.join("."));
    expect(paths("action")).toEqual(["title", "action", "params", "role", "retry", "on", "next"]);
    expect(paths("branch")).toEqual(["title", "cases", "else"]);
    expect(paths("parallel")).toEqual(["title", "branches", "join"]);
    expect(paths("loop")).toContain("max_iterations");
    expect(paths("wait")).toEqual([
      "title",
      "event",
      "duration_ms",
      "timeout_ms",
      "on_timeout",
      "next",
    ]);
    expect(paths("gate")).toEqual(["title", "question", "role", "approved", "rejected"]);
    expect(paths("outcome")).toEqual(["title", "outcome"]);
  });

  describe("flow-level fields", () => {
    it("set and remove a field", () => {
      const doc = load("project.repos.discover.json");
      expect(ed.setField(doc, ["title"], "New").title).toBe("New");
      expect(
        ed.setField(doc, ["triggers", "project-opened", "skip_if_completed_within_secs"], 60)
          .triggers["project-opened"],
      ).toEqual({ skip_if_completed_within_secs: 60, outcomes: ["changed", "unchanged"] });
      expect(
        "chat-request" in ed.setField(doc, ["triggers", "chat-request"], undefined).triggers,
      ).toBe(false);
    });
    it("move a format-1 flow to format 2 for a field only format 2 has", () => {
      const doc = load("project.repos.discover.json");
      const next = ed.setField(doc, ["limits", "max_steps"], 10);
      expect(next.format).toBe(2);
      expect(next.limits).toEqual({ max_steps: 10 });
      expect(ed.setField(doc, ["requires", "engine"], "1.0.0").format).toBe(2);
    });
    it("refuse to set the step list or the format directly", () => {
      const doc = load("project.repos.discover.json");
      expect(() => ed.setField(doc, ["stages"], [])).toThrow();
      expect(() => ed.setField(doc, [], 1)).toThrow();
    });
  });

  it("duplicates a flow under a new id with the version reset", () => {
    const v1 = ed.duplicate(load("project.repos.discover.json"), "project.repos.copy");
    expect(v1.id).toBe("project.repos.copy");
    expect(v1.version).toBe(1);
    const v2 = ed.duplicate(load("review.gate.v2.json"), "project.review.copy");
    expect(v2.version).toBe("1.0.0");
    expect(v2.changelog).toBeUndefined();
    expect(() => ed.duplicate(v2, "Bad Id")).toThrow(/id/);
  });
});
