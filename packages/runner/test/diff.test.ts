import { describe, expect, it } from "vitest";
import { compareRuns } from "../src/index.ts";
import { brain, desktop, lite, stateOf } from "./lines.ts";

const did = (stage: string, outcome: string, outputs: unknown = {}) => [
  desktop("stage.started", { stageId: stage }),
  desktop("stage.finished", { stageId: stage, outcome, outputs }),
];
const end = (outcome: string) => desktop("run.finished", { outcome });
const run = (...lines: (string | string[])[]) =>
  stateOf("desktop", [desktop("run.started"), ...lines.flat()]);

describe("two runs compared", () => {
  it("is the same when every stage ends the same", () => {
    const a = run(did("scan", "found"), did("note", "recorded"), end("ok"));
    const d = compareRuns(a, a);
    expect(d.differences).toBe(0);
    expect(d.stages.map((s) => [s.stage, s.kind])).toEqual([
      ["scan", "same"],
      ["note", "same"],
    ]);
    expect(d.run.kind).toBe("same");
  });

  it("finds the stage whose outcome differs, and the run's end", () => {
    const d = compareRuns(
      run(did("scan", "found"), end("approved")),
      run(did("scan", "failed"), end("rejected")),
    );
    expect(d.stages).toEqual([
      expect.objectContaining({ stage: "scan", kind: "outcome", a: "found", b: "failed" }),
    ]);
    expect(d.run).toEqual({ kind: "outcome", a: "approved", b: "rejected" });
    expect(d.differences).toBe(2);
  });

  it("puts a stage only one run reached where it ran", () => {
    const d = compareRuns(
      run(did("scan", "found"), did("note", "recorded"), did("last", "ok"), end("ok")),
      run(did("scan", "found"), did("ask", "approved"), did("last", "ok"), end("ok")),
    );
    expect(d.stages.map((s) => [s.stage, s.kind])).toEqual([
      ["scan", "same"],
      ["note", "only-a"],
      ["ask", "only-b"],
      ["last", "same"],
    ]);
  });

  it("compares each pass of a loop with the same pass", () => {
    const d = compareRuns(
      run(did("share", "changed"), did("share", "unchanged"), end("ok")),
      run(did("share", "changed"), did("share", "changed"), did("share", "unchanged"), end("ok")),
    );
    expect(d.stages.map((s) => [s.occurrence, s.kind])).toEqual([
      [1, "same"],
      [2, "outcome"],
      [3, "only-b"],
    ]);
  });

  it("says when only the outputs differ, which is not a difference in outcome", () => {
    const d = compareRuns(
      run(did("scan", "found", { count: 1, at: "x" })),
      run(did("scan", "found", { at: "x", count: 2 })),
    );
    expect(d.stages[0]).toMatchObject({ kind: "same", outputsDiffer: true });
    expect(d.differences).toBe(0);
  });

  it("a run that failed differs from one that did not", () => {
    const d = compareRuns(run(end("ok")), run(desktop("run.finished", { status: "failed" })));
    expect(d.run).toEqual({ kind: "outcome", a: "ok", b: "failed" });
  });

  it("a run that was aborted says nothing about what it did not come to", () => {
    const b = run(
      desktop("stage.started", { stageId: "scan" }),
      desktop("stage.paused", { stageId: "scan" }),
      desktop("run.finished", { status: "aborted" }),
    );
    const d = compareRuns(run(did("scan", "found"), end("ok")), b);
    expect(d.stages[0]).toMatchObject({ kind: "unknown" });
    expect(d).toMatchObject({ run: { kind: "unknown" }, differences: 0, incomplete: true });
  });

  it("adds what only the runner found", () => {
    const b = stateOf("brain", [
      brain("run.started"),
      brain("stage.started", { activity_id: "A" }),
      brain("stage.finished", { activity_id: "A", outcome: "Done" }),
      brain("replay.diff", { activity_id: "A", occurrence: 1, kind: "outcome_differs" }),
      brain("replay.diff", { activity_id: "run.finished", kind: "outcome_differs" }),
    ]);
    const d = compareRuns(b, b, { recording: true });
    expect(d.stages[0]).toMatchObject({ kind: "same", reported: ["outcome_differs"] });
    expect(d.run).toMatchObject({ reported: ["outcome_differs"] });
    expect(d.differences).toBe(2);
  });

  it("what the replay could not settle is unknown: neither the same nor different", () => {
    const a = stateOf("lite", [
      lite("run.started"),
      lite("stage.finished", { stage_id: "plan", visit: 1, outcome: "pass" }),
      lite("stage.finished", { stage_id: "check", visit: 1, outcome: "pass" }),
      lite("run.finished", { outcome: "completed" }),
    ]);
    const b = stateOf("lite", [
      lite("run.started"),
      lite("stage.finished", { stage_id: "plan", visit: 1, outcome: "fail" }),
      lite("stage.finished", { stage_id: "check", visit: 1, outcome: "pass" }),
      lite("run.finished", { outcome: "completed" }),
      lite("replay.finished", {
        recorded: { complete: true, unsure: [{ stage_id: "plan", seq: 2 }] },
      }),
    ]);
    const d = compareRuns(a, b, { recording: true });
    expect(d.stages.map((s) => [s.stage, s.kind])).toEqual([
      ["plan", "unknown"],
      ["check", "same"],
    ]);
    expect([d.differences, d.unknown]).toEqual([0, 1]);
  });

  it("a recording that stops early says nothing about what came after", () => {
    const d = compareRuns(
      run(did("scan", "found"), desktop("stage.started", { stageId: "note" })),
      run(did("scan", "found"), did("note", "recorded"), did("last", "ok"), end("ok")),
      { recording: true },
    );
    expect(d.incomplete).toBe(true);
    expect(d.stages.map((s) => s.kind)).toEqual(["same", "unknown", "unknown"]);
    expect(d.run.kind).toBe("unknown");
    expect(d.differences).toBe(0);
  });

  it("keeps a reported difference that belongs to no stage shown", () => {
    const b = stateOf("lite", [
      lite("run.started"),
      lite("replay.difference", { only_in: "replayed", event: { kind: "step.retried" } }),
    ]);
    const d = compareRuns(b, b, { recording: true });
    expect(d.others).toEqual(["only in the replayed run: step.retried"]);
    expect(d.differences).toBe(1);
  });

  it("two versions are compared with each other, not each with the recording", () => {
    const of = (what: string) =>
      stateOf("brain", [
        brain("run.started"),
        brain("stage.started", { activity_id: "A" }),
        brain("stage.finished", { activity_id: "A", outcome: "Done" }),
        brain("run.finished", { status: "finished" }),
        brain("replay.diff", { activity_id: "A", occurrence: 1, kind: what }),
      ]);
    const d = compareRuns(of("outcome_differs"), of("outcome_differs"));
    expect(d.differences).toBe(0);
    expect(d.stages[0]?.reported).toBeUndefined();
  });

  it("never finds nothing when some of it is missing", () => {
    const whole = run(did("scan", "found"), did("note", "recorded"), end("ok"));
    const broken = run(did("scan", "found"), "half a li", end("ok"));
    const d = compareRuns(broken, whole, { recording: true });
    expect(d.incomplete).toBe(true);
    expect(d.gaps.a.join()).toContain("1 line");
    expect(d.stages.map((s) => s.kind)).toEqual(["same", "unknown"]);
    const cut = { ...whole, droppedStages: 3 };
    expect(compareRuns(whole, cut).incomplete).toBe(true);
    expect(compareRuns(whole, cut).gaps.b.join()).toContain("3 oldest");
  });

  it("tells a step that ended otherwise from one that only one run reached", () => {
    const d = compareRuns(
      run(did("scan", "found"), did("note", "recorded"), end("ok")),
      run(did("scan", "failed"), end("ok")),
    );
    expect(d).toMatchObject({ changed: 1, absent: 1, differences: 2 });
  });
});
