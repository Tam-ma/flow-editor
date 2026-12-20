import { END } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import {
  addStage,
  connectRoute,
  type LitePack,
  type LiteStage,
  liteCatalog,
  liteEdits,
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
const WF = "bugfix-fast";
const ids = (p: LitePack) => workflow(p, WF).stages.map((s) => s.stage_id);
const clean = (p: LitePack) =>
  validatePack(text(p), { catalog }).filter((i) => i.severity === "error");

const triage: LiteStage = {
  stage_id: "triage",
  title: "Triage",
  role: "planner",
  tier: "fast",
  kind: "work",
  template: "Triage {{issue.title}}",
  max_retries: 1,
  on_pass: { goto: "fix" },
  on_fail: "retry",
};

describe("Lite edits", () => {
  it("never change the document they are given", () => {
    const doc = pack("1.1.1");
    const before = JSON.stringify(doc);
    addStage(doc, WF, triage, "reproduce");
    removeStage(doc, WF, "check");
    moveStage(doc, WF, "fix", 0);
    renameStage(doc, WF, "fix", "patch");
    setStageField(doc, WF, "fix", ["max_retries"], 3);
    connectRoute(doc, WF, "fix", "on_fail", "escalate");
    setWorkflowField(doc, WF, ["title"], "x");
    expect(JSON.stringify(doc)).toBe(before);
  });

  it("refuse a field path that would reach an object's prototype", () => {
    const doc = pack("1.1.1");
    for (const path of [
      ["__proto__", "polluted"],
      ["constructor", "prototype", "polluted"],
    ]) {
      expect(() => setStageField(doc, WF, "fix", path, true)).toThrow(/not a field/);
      expect(() => setWorkflowField(doc, WF, path, true)).toThrow(/not a field/);
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("add a stage after another, or first, and refuse an id in use", () => {
    const doc = pack("1.1.1");
    expect(ids(addStage(doc, WF, triage, "reproduce")).slice(0, 3)).toEqual([
      "reproduce",
      "triage",
      "fix",
    ]);
    expect(ids(addStage(doc, WF, triage, null))[0]).toBe("triage");
    expect(() => addStage(doc, WF, { ...triage, stage_id: "fix" }, null)).toThrow(/already used/);
    expect(() => addStage(doc, "nope", triage, null)).toThrow(/no workflow nope/);
  });

  it("remove a stage, sending routes to it where it went on pass", () => {
    const doc = pack("1.1.1");
    const next = removeStage(doc, WF, "check");
    expect(ids(next)).not.toContain("check");
    // fix went to check on pass; check went to merge_local.
    expect(stage(next, WF, "fix").on_pass).toEqual({ goto: "merge_local" });
    expect(clean(next)).toEqual([]);
  });

  it("move the entry when its stage is removed", () => {
    const next = removeStage(pack("1.1.1"), WF, "reproduce");
    expect(workflow(next, WF).entry).toBe("fix");
    expect(clean(next)).toEqual([]);
  });

  it("refuse to remove an entry stage that leads nowhere on pass", () => {
    const doc = setStageField(pack("1.1.1"), WF, "reproduce", ["on_pass"], "complete");
    expect(() => removeStage(doc, WF, "reproduce")).toThrow(/entry/);
  });

  it("move a stage in the list", () => {
    expect(ids(moveStage(pack("1.1.1"), WF, "open_pr", 0))[0]).toBe("open_pr");
    expect(ids(moveStage(pack("1.1.1"), WF, "reproduce", 99)).at(-1)).toBe("reproduce");
  });

  it("rename a stage, its routes and the entry", () => {
    const next = renameStage(pack("1.1.1"), WF, "reproduce", "repro");
    expect(workflow(next, WF).entry).toBe("repro");
    expect(renameStage(pack("1.1.1"), WF, "fix", "patch").workflows[1]!.stages[0]!.on_pass).toEqual(
      { goto: "patch" },
    );
    expect(stage(renameStage(pack("1.1.1"), WF, "fix", "patch"), WF, "check").on_fail).toEqual({
      goto: "patch",
    });
    expect(() => renameStage(pack("1.1.1"), WF, "fix", "check")).toThrow(/already used/);
    expect(clean(renameStage(pack("1.1.1"), WF, "fix", "patch"))).toEqual([]);
  });

  it("set and remove stage fields", () => {
    const set = setStageField(pack("1.1.1"), WF, "fix", ["requires", "tests_pass"], true);
    expect(stage(set, WF, "fix").requires).toMatchObject({ tests_pass: true });
    const gone = setStageField(set, WF, "fix", ["on_exhausted"], undefined);
    expect("on_exhausted" in stage(gone, WF, "fix")).toBe(false);
    expect(() => setStageField(pack("1.1.1"), WF, "fix", [], 1)).toThrow();
  });

  it("connect a route to a stage or to an end, and clear an optional one", () => {
    const doc = pack("1.1.1");
    const toStage = connectRoute(doc, WF, "fix", "on_exhausted", { goto: "reproduce" });
    expect(stage(toStage, WF, "fix").on_exhausted).toEqual({ goto: "reproduce" });
    const toEnd = connectRoute(doc, WF, "fix", "on_fail", "escalate");
    expect(stage(toEnd, WF, "fix").on_fail).toBe("escalate");
    const cleared = connectRoute(doc, WF, "fix", "on_exhausted", null);
    expect("on_exhausted" in stage(cleared, WF, "fix")).toBe(false);
    expect(() => connectRoute(doc, WF, "fix", "on_pass", null)).toThrow(/on_pass/);
    expect(() => connectRoute(doc, WF, "fix", "on_pass", { goto: "nowhere" })).toThrow(/nowhere/);
  });

  it("set workflow fields", () => {
    const next = setWorkflowField(pack("1.1.1"), WF, ["limits", "max_loops"], 5);
    expect(workflow(next, WF).limits.max_loops).toBe(5);
  });

  it("come as an editor for one workflow, routing by outcome", () => {
    const e = liteEdits(WF, catalog);
    const doc = pack("1.1.1");
    expect(e.stepIds(doc)).toEqual(ids(doc));
    const routed = e.connect(doc, "fix", "on:exhausted", "check");
    expect(stage(routed, WF, "fix").on_exhausted).toEqual({ goto: "check" });
    const ended = e.connect(doc, "fix", "on:pass", END);
    expect(stage(ended, WF, "fix").on_pass).toBe("complete");
    expect(() => e.connect(doc, "fix", "on:depth_limit", "check")).toThrow(/work/);
    expect(e.routeSlots(doc, "fix").map((s) => s.handle)).toEqual([
      "on:pass",
      "on:fail",
      "on:revise",
      "on:exhausted",
    ]);
  });
});
