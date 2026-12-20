import { END, edgeHandles } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import {
  type LitePack,
  liteAdapter,
  liteCatalog,
  liteEditor,
  pinnedContract,
  validatePack,
} from "../src/index.ts";
import { pack, stage, text, workflow } from "./helpers.ts";

const catalog = liteCatalog(pinnedContract);
const WF = "bugfix-fast";
const ed = liteEditor(WF, catalog);
const errors = (p: LitePack) =>
  validatePack(text(p), { catalog })
    .filter((i) => i.severity === "error")
    .map((i) => i.code);

describe("the Lite editor capability", () => {
  it("is offered by the adapter of each workflow", () => {
    const adapter = liteAdapter(WF);
    expect(adapter.editor).toBeDefined();
    expect(adapter.editor?.stepIds(pack("1.1.1"))).toEqual(ed.stepIds(pack("1.1.1")));
    expect(liteAdapter(0).editor?.stepIds(pack("1.1.1"))[0]).toBe("clarify");
    // A stage is one kind of step: an action, its stage kind.
    expect(ed.stepKinds).toEqual(["action"]);
  });

  it("makes a new stage that validates once a route reaches it", () => {
    const step = ed.newStep("action", "triage", catalog) as Record<string, unknown>;
    expect(step).toMatchObject({ stage_id: "triage", kind: "work", on_pass: "complete" });
    let doc = ed.addStep(pack("1.1.1"), step, "reproduce");
    doc = ed.connect(doc, "reproduce", "on:pass", "triage");
    doc = ed.connect(doc, "triage", "on:pass", "fix");
    expect(errors(doc)).toEqual([]);
    expect(() => ed.newStep("branch", "b", catalog)).toThrow(/stage/);
  });

  it("reads stages and their ids", () => {
    const doc = pack("1.1.1");
    expect(ed.stepIds(doc)).toEqual([
      "reproduce",
      "fix",
      "check",
      "merge_local",
      "push",
      "open_pr",
    ]);
    expect(ed.step(doc, "check")).toMatchObject({ kind: "verify" });
    expect(ed.step(doc, "nope")).toBeUndefined();
  });

  it("offers a route slot for every route the graph draws", () => {
    for (const wf of ["issue-to-pr", "bugfix-fast"]) {
      const e = liteEditor(wf, catalog);
      const doc = pack("1.1.1");
      const g = liteAdapter(wf).toGraph(doc, catalog);
      const handles = edgeHandles(g.edges);
      g.edges.forEach((edge, i) => {
        const slots = e.routeSlots(doc, edge.from, catalog).map((s) => s.handle);
        expect(slots, `${wf} ${edge.from}`).toContain(handles[i]);
      });
    }
    expect(ed.routeSlots(pack("1.1.1"), "fix", catalog).map((s) => s.handle)).toEqual([
      "on:pass",
      "on:fail",
      "on:revise",
      "on:exhausted",
    ]);
    expect(ed.routeSlots(pack("1.1.1"), "push", catalog).map((s) => s.handle)).toEqual([
      "on:pass",
      "on:fail",
      "on:denied",
      "on:exhausted",
    ]);
  });

  it("connects a route to a stage, or to the end as complete", () => {
    const doc = pack("1.1.1");
    expect(stage(ed.connect(doc, "fix", "on:exhausted", "check"), WF, "fix").on_exhausted).toEqual({
      goto: "check",
    });
    expect(stage(ed.connect(doc, "fix", "on:pass", END), WF, "fix").on_pass).toBe("complete");
    expect(() => ed.connect(doc, "fix", "on:depth_limit", "check")).toThrow(/work/);
    expect(() => ed.connect(doc, "fix", "next", "check")).toThrow(/work/);
    expect(() => ed.connect(doc, "fix", "on:pass", "nope")).toThrow(/nope/);
  });

  it("describes the fields of a stage for the inspector", () => {
    const fields = ed.stepFields("action");
    const paths = fields.map((f) => f.path.join("."));
    expect(paths).toEqual(
      expect.arrayContaining([
        "title",
        "kind",
        "role",
        "tier",
        "template",
        "max_retries",
        "on_pass",
        "on_fail",
      ]),
    );
    expect(fields.find((f) => f.path[0] === "kind")?.control).toEqual({ type: "action" });
    expect(fields.find((f) => f.path[0] === "tier")?.control).toEqual({
      type: "enum",
      options: ["fast", "balanced", "frontier"],
    });
    expect(fields.find((f) => f.path[0] === "role")?.control).toMatchObject({ type: "enum" });
    expect(ed.stepFields("branch")).toEqual([]);
  });

  it("edits stages, the workflow, and refuses prototype keys", () => {
    const doc = pack("1.1.1");
    const moved = ed.moveStep(doc, "check", 0);
    expect(ed.stepIds(moved)[0]).toBe("check");
    const renamed = ed.renameStep(doc, "fix", "patch");
    expect(stage(renamed, WF, "reproduce").on_pass).toEqual({ goto: "patch" });
    const removed = ed.removeStep(doc, "check");
    expect(ed.stepIds(removed)).not.toContain("check");
    expect(stage(ed.setStepField(doc, "fix", ["max_retries"], 3), WF, "fix").max_retries).toBe(3);
    expect(() => ed.setStepField(doc, "fix", ["stage_id"], "x")).toThrow(/rename/);
    expect(workflow(ed.setField(doc, ["title"], "Fast fix"), WF).title).toBe("Fast fix");
    expect(() => ed.setField(doc, ["stages"], [])).toThrow(/stage edits/);
    for (const key of ["__proto__", "constructor", "prototype"]) {
      expect(() => ed.setField(doc, [key, "x"], 1)).toThrow(/not a field/);
      expect(() => ed.setStepField(doc, "fix", [key], 1)).toThrow(/not a field/);
    }
    expect(JSON.stringify(doc)).toBe(JSON.stringify(pack("1.1.1")));
  });

  it("duplicates a workflow into the same pack under a new id, at 1.0.0", () => {
    const doc = pack("1.1.1");
    const copy = ed.duplicate(doc, "reference/bugfix-copy");
    expect(copy.workflows).toHaveLength(doc.workflows.length + 1);
    const w = workflow(copy, "bugfix-copy");
    expect(w.version).toBe("1.0.0");
    expect(w.changelog).toBeUndefined();
    expect(w.stages).toEqual(workflow(doc, WF).stages);
    expect(workflow(ed.duplicate(doc, "bugfix-two"), "bugfix-two")).toBeDefined();
    expect(() => ed.duplicate(doc, "issue-to-pr")).toThrow(/already/);
    expect(() => ed.duplicate(doc, "other/bugfix-copy")).toThrow(/pack reference/);
    expect(() => ed.duplicate(doc, "")).toThrow(/workflow id/);
  });
});
