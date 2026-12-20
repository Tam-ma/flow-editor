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
const WF = "quick-card";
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
    expect(liteAdapter(0).editor?.stepIds(pack("1.1.1"))[0]).toBe("measure");
    // A stage is one kind of step: an action, its stage kind.
    expect(ed.stepKinds).toEqual(["action"]);
  });

  it("makes a new stage that validates once a route reaches it", () => {
    const step = ed.newStep("action", "sort", catalog) as Record<string, unknown>;
    expect(step).toMatchObject({ stage_id: "sort", kind: "work", on_pass: "complete" });
    let doc = ed.addStep(pack("1.1.1"), step, "draw");
    doc = ed.connect(doc, "draw", "on:pass", "sort");
    doc = ed.connect(doc, "sort", "on:pass", "cut");
    expect(errors(doc)).toEqual([]);
    expect(() => ed.newStep("branch", "b", catalog)).toThrow(/stage/);
  });

  it("reads stages and their ids", () => {
    const doc = pack("1.1.1");
    expect(ed.stepIds(doc)).toEqual(["draw", "cut", "press", "wrap", "file"]);
    expect(ed.step(doc, "press")).toMatchObject({ kind: "verify" });
    expect(ed.step(doc, "nope")).toBeUndefined();
  });

  it("offers a route slot for every route the graph draws", () => {
    for (const wf of ["paper-plane", "quick-card"]) {
      const e = liteEditor(wf, catalog);
      const doc = pack("1.1.1");
      const g = liteAdapter(wf).toGraph(doc, catalog);
      const handles = edgeHandles(g.edges);
      g.edges.forEach((edge, i) => {
        const slots = e.routeSlots(doc, edge.from, catalog).map((s) => s.handle);
        expect(slots, `${wf} ${edge.from}`).toContain(handles[i]);
      });
    }
    expect(ed.routeSlots(pack("1.1.1"), "cut", catalog).map((s) => s.handle)).toEqual([
      "on:pass",
      "on:fail",
      "on:revise",
      "on:exhausted",
    ]);
    expect(ed.routeSlots(pack("1.1.1"), "wrap", catalog).map((s) => s.handle)).toEqual([
      "on:pass",
      "on:fail",
      "on:denied",
      "on:exhausted",
    ]);
  });

  it("connects a route to a stage, or to the end as complete", () => {
    const doc = pack("1.1.1");
    expect(stage(ed.connect(doc, "cut", "on:exhausted", "press"), WF, "cut").on_exhausted).toEqual({
      goto: "press",
    });
    expect(stage(ed.connect(doc, "cut", "on:pass", END), WF, "cut").on_pass).toBe("complete");
    expect(() => ed.connect(doc, "cut", "on:depth_limit", "press")).toThrow(/work/);
    expect(() => ed.connect(doc, "cut", "next", "press")).toThrow(/work/);
    expect(() => ed.connect(doc, "cut", "on:pass", "nope")).toThrow(/nope/);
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
    const moved = ed.moveStep(doc, "press", 0);
    expect(ed.stepIds(moved)[0]).toBe("press");
    const renamed = ed.renameStep(doc, "cut", "trim");
    expect(stage(renamed, WF, "draw").on_pass).toEqual({ goto: "trim" });
    const removed = ed.removeStep(doc, "press");
    expect(ed.stepIds(removed)).not.toContain("press");
    expect(stage(ed.setStepField(doc, "cut", ["max_retries"], 3), WF, "cut").max_retries).toBe(3);
    expect(() => ed.setStepField(doc, "cut", ["stage_id"], "x")).toThrow(/rename/);
    expect(workflow(ed.setField(doc, ["title"], "Fast card"), WF).title).toBe("Fast card");
    expect(() => ed.setField(doc, ["stages"], [])).toThrow(/stage edits/);
    for (const key of ["__proto__", "constructor", "prototype"]) {
      expect(() => ed.setField(doc, [key, "x"], 1)).toThrow(/not a field/);
      expect(() => ed.setStepField(doc, "cut", [key], 1)).toThrow(/not a field/);
    }
    expect(JSON.stringify(doc)).toBe(JSON.stringify(pack("1.1.1")));
  });

  it("duplicates a workflow into the same pack under a new id, at 1.0.0", () => {
    const doc = pack("1.1.1");
    const copy = ed.duplicate(doc, "sample-pack/card-copy");
    expect(copy.workflows).toHaveLength(doc.workflows.length + 1);
    const w = workflow(copy, "card-copy");
    expect(w.version).toBe("1.0.0");
    expect(w.changelog).toBeUndefined();
    expect(w.stages).toEqual(workflow(doc, WF).stages);
    expect(workflow(ed.duplicate(doc, "card-two"), "card-two")).toBeDefined();
    expect(() => ed.duplicate(doc, "paper-plane")).toThrow(/already/);
    expect(() => ed.duplicate(doc, "other/card-copy")).toThrow(/sample-pack/);
    expect(() => ed.duplicate(doc, "")).toThrow(/workflow id/);
  });
});

describe("a large playbook", () => {
  it("has its stages and their ports found without a look through all of them for each", () => {
    const size = 400;
    const doc = structuredClone(pack("1.1.1"));
    const w = doc.workflows.find((x) => x.workflow_id === WF)!;
    let read = 0;
    const all = Array.from({ length: size }, (_, i) => ({
      ...structuredClone(w.stages[0]!),
      stage_id: `s${i}`,
    }));
    w.stages = new Proxy(all, {
      get(target, key, self) {
        if (typeof key === "string" && /^\d+$/.test(key)) read++;
        return Reflect.get(target, key, self);
      },
    });
    for (const { stage_id } of all) {
      expect(ed.step(doc, stage_id)).toMatchObject({ stage_id });
      ed.routeSlots(doc, stage_id, catalog);
    }
    expect(read).toBeLessThanOrEqual(4 * size);
  });
});
