import { describe, expect, it } from "vitest";
import {
  addStage,
  connectRoute,
  type LitePack,
  type LiteStage,
  liteCatalog,
  moveStage,
  pinnedContract,
  removeStage,
  renameStage,
  setStageField,
  setWorkflowField,
  validatePack,
} from "../src/index.ts";
import { pack, stage, text, workflow } from "./helpers.ts";

const catalog = liteCatalog(pinnedContract);
const WF = "quick-card";
const ids = (p: LitePack) => workflow(p, WF).stages.map((s) => s.stage_id);
const clean = (p: LitePack) =>
  validatePack(text(p), { catalog }).filter((i) => i.severity === "error");

const sort: LiteStage = {
  stage_id: "sort",
  title: "Sort",
  role: "planner",
  tier: "fast",
  kind: "work",
  template: "Sort {{issue.title}}",
  max_retries: 1,
  on_pass: { goto: "cut" },
  on_fail: "retry",
};

describe("Lite edits", () => {
  it("never change the document they are given", () => {
    const doc = pack("1.1.1");
    const before = JSON.stringify(doc);
    addStage(doc, WF, sort, "draw");
    removeStage(doc, WF, "press");
    moveStage(doc, WF, "cut", 0);
    renameStage(doc, WF, "cut", "trim");
    setStageField(doc, WF, "cut", ["max_retries"], 3);
    connectRoute(doc, WF, "cut", "on_fail", "escalate");
    setWorkflowField(doc, WF, ["title"], "x");
    expect(JSON.stringify(doc)).toBe(before);
  });

  it("refuse a field path that would reach an object's prototype", () => {
    const doc = pack("1.1.1");
    for (const path of [
      ["__proto__", "polluted"],
      ["constructor", "prototype", "polluted"],
    ]) {
      expect(() => setStageField(doc, WF, "cut", path, true)).toThrow(/not a field/);
      expect(() => setWorkflowField(doc, WF, path, true)).toThrow(/not a field/);
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("add a stage after another, or first, and refuse an id in use", () => {
    const doc = pack("1.1.1");
    expect(ids(addStage(doc, WF, sort, "draw")).slice(0, 3)).toEqual(["draw", "sort", "cut"]);
    expect(ids(addStage(doc, WF, sort, null))[0]).toBe("sort");
    expect(() => addStage(doc, WF, { ...sort, stage_id: "cut" }, null)).toThrow(/already used/);
    expect(() => addStage(doc, "nope", sort, null)).toThrow(/no workflow nope/);
  });

  it("remove a stage, sending routes to it where it went on pass", () => {
    const doc = pack("1.1.1");
    const next = removeStage(doc, WF, "press");
    expect(ids(next)).not.toContain("press");
    // cut went to press on pass; press went to wrap.
    expect(stage(next, WF, "cut").on_pass).toEqual({ goto: "wrap" });
    expect(clean(next)).toEqual([]);
  });

  it("move the entry when its stage is removed", () => {
    const next = removeStage(pack("1.1.1"), WF, "draw");
    expect(workflow(next, WF).entry).toBe("cut");
    expect(clean(next)).toEqual([]);
  });

  it("refuse to remove an entry stage that leads nowhere on pass", () => {
    const doc = setStageField(pack("1.1.1"), WF, "draw", ["on_pass"], "complete");
    expect(() => removeStage(doc, WF, "draw")).toThrow(/entry/);
  });

  it("move a stage in the list", () => {
    expect(ids(moveStage(pack("1.1.1"), WF, "file", 0))[0]).toBe("file");
    expect(ids(moveStage(pack("1.1.1"), WF, "draw", 99)).at(-1)).toBe("draw");
  });

  it("rename a stage, its routes and the entry", () => {
    const next = renameStage(pack("1.1.1"), WF, "draw", "sketch");
    expect(workflow(next, WF).entry).toBe("sketch");
    expect(renameStage(pack("1.1.1"), WF, "cut", "trim").workflows[1]!.stages[0]!.on_pass).toEqual({
      goto: "trim",
    });
    expect(stage(renameStage(pack("1.1.1"), WF, "cut", "trim"), WF, "press").on_fail).toEqual({
      goto: "trim",
    });
    expect(() => renameStage(pack("1.1.1"), WF, "cut", "press")).toThrow(/already used/);
    expect(clean(renameStage(pack("1.1.1"), WF, "cut", "trim"))).toEqual([]);
  });

  it("set and remove stage fields", () => {
    const set = setStageField(pack("1.1.1"), WF, "cut", ["requires", "tests_pass"], true);
    expect(stage(set, WF, "cut").requires).toMatchObject({ tests_pass: true });
    const gone = setStageField(set, WF, "cut", ["on_exhausted"], undefined);
    expect("on_exhausted" in stage(gone, WF, "cut")).toBe(false);
    expect(() => setStageField(pack("1.1.1"), WF, "cut", [], 1)).toThrow();
  });

  it("connect a route to a stage or to an end, and clear an optional one", () => {
    const doc = pack("1.1.1");
    const toStage = connectRoute(doc, WF, "cut", "on_exhausted", { goto: "draw" });
    expect(stage(toStage, WF, "cut").on_exhausted).toEqual({ goto: "draw" });
    const toEnd = connectRoute(doc, WF, "cut", "on_fail", "escalate");
    expect(stage(toEnd, WF, "cut").on_fail).toBe("escalate");
    const cleared = connectRoute(doc, WF, "cut", "on_exhausted", null);
    expect("on_exhausted" in stage(cleared, WF, "cut")).toBe(false);
    expect(() => connectRoute(doc, WF, "cut", "on_pass", null)).toThrow(/on_pass/);
    expect(() => connectRoute(doc, WF, "cut", "on_pass", { goto: "nowhere" })).toThrow(/nowhere/);
  });

  it("set workflow fields", () => {
    const next = setWorkflowField(pack("1.1.1"), WF, ["limits", "max_loops"], 5);
    expect(workflow(next, WF).limits.max_loops).toBe(5);
  });
});

describe("a stage added after another", () => {
  const plain = { ...sort, on_pass: "complete" } as LiteStage;

  it("comes into its way on pass, and leaves its other ways", () => {
    const next = addStage(pack("1.1.1"), WF, plain, "draw");
    const draw = stage(pack("1.1.1"), WF, "draw");
    expect(stage(next, WF, "draw")).toEqual({ ...draw, on_pass: { goto: "sort" } });
    expect(stage(next, WF, "sort").on_pass).toEqual({ goto: "cut" });
    expect(clean(next)).toEqual([]);
  });

  it("goes where the last one went", () => {
    const next = addStage(pack("1.1.1"), WF, plain, "file");
    expect(stage(next, WF, "file").on_pass).toEqual({ goto: "sort" });
    expect(stage(next, WF, "sort").on_pass).toBe("complete");
  });

  it("keeps a way of its own", () => {
    const own = { ...sort, on_pass: { goto: "press" } } as LiteStage;
    expect(stage(addStage(pack("1.1.1"), WF, own, "draw"), WF, "sort").on_pass).toEqual({
      goto: "press",
    });
  });
});
