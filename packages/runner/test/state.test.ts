import { describe, expect, it } from "vitest";
import { LOG_LIMIT, orders, parseStream, reduceRun, startRun } from "../src/index.ts";
import { brain, desktop, lite, stateOf } from "./lines.ts";

const parse = (line: string) => parseStream("lite", line);
const scan = { stage: "scan", action: "repos.find" };

describe("the state of a run", () => {
  it("follows a stage from its start to its outcome", () => {
    const s = stateOf("desktop", [
      desktop("run.started", { mode: "dry-run" }),
      desktop("stage.started", { ...scan, inputs: { max: 1 } }),
      desktop("stage.finished", { ...scan, outcome: "found", outputs: { count: 2 } }),
      desktop("run.finished", { outcome: "approved" }),
    ]);
    expect(s).toMatchObject({
      status: "finished",
      flowId: "sample.review",
      flowVersion: "1.2.0",
      outcome: "approved",
      simulated: false,
    });
    expect(s.stages).toEqual([
      {
        runId: "sample.review",
        flowId: "sample.review",
        stage: "scan",
        action: "repos.find",
        occurrence: 1,
        status: "finished",
        inputs: { max: 1 },
        outputs: { count: 2 },
        outcome: "found",
      },
    ]);
  });

  it("is paused at a stage, and runs on when told", () => {
    let s = stateOf("desktop", [
      desktop("run.started"),
      desktop("stage.started", scan),
      desktop("stage.paused", { stage: "scan", reason: "breakpoint" }),
    ]);
    expect(s.status).toBe("paused");
    expect(s.paused).toEqual({ flowId: "sample.review", stage: "scan", reason: "breakpoint" });
    expect(s.stages.map((x) => x.status)).toEqual(["paused"]);
    s = reduceRun(s, [{ kind: "sent", line: "resume" }]);
    expect(s.status).toBe("running");
    expect(s.paused).toBeNull();
    expect(s.stages.map((x) => x.status)).toEqual(["running"]);
  });

  it("stays paused when only the breakpoints change", () => {
    const s = reduceRun(
      stateOf("desktop", [
        desktop("stage.started", scan),
        desktop("stage.paused", { stage: "scan" }),
      ]),
      [{ kind: "sent", line: "breakpoints note" }],
    );
    expect(s.status).toBe("paused");
  });

  it("takes a pause before the stage starts as the same pass", () => {
    const s = stateOf("brain", [
      brain("run.started"),
      brain("stage.paused", { activity_id: "A", reason: "step" }),
      brain("stage.started", { activity_id: "A", inputs: {} }),
      brain("stage.finished", { activity_id: "A", outcome: "Done" }),
    ]);
    expect(s.stages).toHaveLength(1);
    expect(s.stages[0]).toMatchObject({ stage: "A", occurrence: 1, status: "finished" });
  });

  it("takes a resumed start as the pass that waited", () => {
    const s = stateOf("brain", [
      brain("stage.started", { activity_id: "A" }),
      brain("bridge.directive", { directive: "ask" }),
      brain("client.reply", { reply: {} }),
      brain("stage.started", { activity_id: "A", resumed: true }),
      brain("stage.finished", { activity_id: "A", outcome: "Done" }),
    ]);
    expect(s.stages).toHaveLength(1);
  });

  it("counts each pass of a stage in a loop", () => {
    const pass = [
      desktop("stage.started", { stage: "share" }),
      desktop("stage.finished", { stage: "share", outcome: "changed" }),
    ];
    expect(stateOf("desktop", [...pass, ...pass]).stages.map((x) => x.occurrence)).toEqual([1, 2]);
  });

  it("runs several stages at once, and shows Brain's fan-in", () => {
    const s = stateOf("brain", [
      brain("run.started"),
      brain("stage.started", { activity_id: "A" }),
      brain("stage.started", { activity_id: "B" }),
      brain("bridge.fan_in", { children: ["x", "y"] }),
    ]);
    expect(s.stages.filter((x) => x.status === "running").map((x) => x.stage)).toEqual(["A", "B"]);
    expect(s.log.at(-1)).toMatchObject({ kind: "event", event: { known: true } });
  });

  it("an abort at a pause means the paused stage did not run", () => {
    const s = stateOf("desktop", [
      desktop("run.started"),
      desktop("stage.started", scan),
      desktop("stage.paused", { stage: "scan" }),
      desktop("run.finished", { status: "aborted" }),
    ]);
    expect(s.status).toBe("aborted");
    expect(s.stages[0]?.status).toBe("not-run");
    expect(s.paused).toBeNull();
  });

  it("an abort in the middle of a stage stops it", () => {
    const s = reduceRun(
      stateOf("desktop", [desktop("run.started"), desktop("stage.started", scan)]),
      [
        { kind: "sent", line: "abort" },
        { kind: "exit", code: null },
      ],
    );
    expect(s.status).toBe("aborted");
    expect(s.stages[0]?.status).toBe("stopped");
  });

  it("a runner that ends before the run does has failed", () => {
    const s = reduceRun(stateOf("desktop", [desktop("run.started")]), [
      { kind: "exit", code: 101 },
    ]);
    expect(s.status).toBe("failed");
    expect(s.why).toContain("101");
  });

  it.each([
    ["needs_newer_cell", "refused"],
    ["not_a_root", "refused"],
    ["refused", "refused"],
    ["client_stopped", "failed"],
    ["max_interactions", "failed"],
    ["bridge_error", "failed"],
    ["something new", "failed"],
    ["cancelled", "aborted"],
    ["finished", "finished"],
  ])("reads the end %s as %s", (status, as) => {
    const s = stateOf("brain", [brain("run.finished", { status })]);
    expect(s.status).toBe(as);
    if (as !== "finished" && as !== "aborted") expect(s.why).toContain(status);
  });

  it("says why a start was refused", () => {
    const s = stateOf("desktop", [
      desktop("run.finished", {
        status: "refused",
        errorCode: "WORKFLOW.SHARED_FLOW.DISABLED",
        message: "the flow is disabled",
      }),
    ]);
    expect(s.why).toContain("WORKFLOW.SHARED_FLOW.DISABLED");
    expect(s.why).toContain("the flow is disabled");
  });

  it("a flow that the run calls neither restarts nor ends it", () => {
    const child = { flow_id: "sample_pack/child", flow_version: "1.0.0" };
    const s = stateOf("lite", [
      lite("run.started"),
      lite("stage.started", { stage: "call" }),
      lite("run.started", child),
      lite("stage.started", { ...child, stage: "call" }),
      lite("stage.finished", { ...child, stage: "call", outcome: "ok" }),
      lite("run.finished", { ...child, outcome: "ok" }),
    ]);
    expect(s.status).toBe("running");
    expect(s.flowId).toBe("sample_pack/greet");
    expect(s.stages.map((x) => [x.flowId, x.occurrence, x.status])).toEqual([
      ["sample_pack/greet", 1, "running"],
      ["sample_pack/child", 1, "finished"],
    ]);
  });

  it("goes on past unknown types and broken lines, and shows both", () => {
    const s = stateOf("desktop", [
      desktop("run.started"),
      "Compiling something",
      desktop("stage.teleported"),
      desktop("run.finished", { outcome: "ok" }),
    ]);
    expect(s.status).toBe("finished");
    expect(s.malformed).toBe(1);
    expect(s.log.map((l) => l.kind)).toEqual(["event", "bad", "event", "event"]);
  });

  it("is simulated as soon as one event says so", () => {
    expect(stateOf("desktop", [desktop("run.started", { simulated: true })]).simulated).toBe(true);
  });

  it("keeps the newest of a long log, and how many were dropped", () => {
    const many = Array.from({ length: LOG_LIMIT + 10 }, (_, i) => ({
      kind: "stderr" as const,
      text: `${i}`,
    }));
    const s = reduceRun(startRun("desktop"), many);
    expect(s.log).toHaveLength(LOG_LIMIT);
    expect(s.dropped).toBe(10);
    expect(s.log[0]).toMatchObject({ text: "10" });
  });

  it("changes nothing in the state before", () => {
    const before = stateOf("desktop", [desktop("stage.started", scan)]);
    const copy = structuredClone(before);
    reduceRun(before, [{ kind: "exit", code: 0 }]);
    expect(before).toEqual(copy);
  });

  it("keeps the differences the runner reports, on a stage or the whole run", () => {
    const s = stateOf("brain", [
      brain("replay.diff", { activity_id: "A", occurrence: 2, kind: "outcome_differs" }),
      brain("replay.diff", { activity_id: "run.finished", kind: "outcome_differs" }),
    ]);
    expect(s.reported).toEqual([
      { stage: "A", occurrence: 2, what: "outcome_differs" },
      { stage: null, occurrence: 1, what: "outcome_differs" },
    ]);
  });
});

describe("what Lite's runner adds", () => {
  it("counts visits as the runner does, and says where an outcome came from", () => {
    const s = stateOf("lite", [
      lite("run.started", { run_id: "r1" }),
      lite("stage.started", { run_id: "r1", stage_id: "check", visit: 2 }),
      lite("stage.finished", {
        run_id: "r1",
        stage_id: "check",
        visit: 2,
        outcome: "cancel",
        source: "limit",
      }),
    ]);
    expect(s.stages).toEqual([
      expect.objectContaining({
        stage: "check",
        occurrence: 2,
        outcome: "cancel",
        from: "limit",
        status: "finished",
      }),
    ]);
  });

  it("tells two runs of one flow apart by their run ids", () => {
    const s = stateOf("lite", [
      lite("run.started", { run_id: "r1" }),
      lite("stage.started", { run_id: "r1", stage_id: "a", visit: 1 }),
      lite("run.started", { run_id: "r2", parent_run_id: "r1" }),
      lite("stage.started", { run_id: "r2", stage_id: "a", visit: 1 }),
      lite("run.finished", { run_id: "r2", outcome: "completed" }),
    ]);
    expect(s.status).toBe("running");
    expect(s.stages.map((x) => [x.runId, x.status])).toEqual([
      ["r1", "running"],
      ["r2", "running"],
    ]);
  });

  it("an abort of a paused step leaves it not run", () => {
    const s = stateOf("lite", [
      lite("run.started"),
      lite("stage.started", { stage_id: "a", visit: 1 }),
      lite("stage.paused", { stage_id: "a", reason: "step" }),
      lite("stage.finished", { stage_id: "a", visit: 1, outcome: "abort", source: "control" }),
      lite("run.finished", { outcome: "cancelled", reason_code: "aborted" }),
    ]);
    expect(s.stages[0]).toMatchObject({ status: "not-run", outcome: "abort", from: "control" });
    expect(s.status).toBe("aborted");
  });

  it("waits for a person, until the wait is answered or cancelled", () => {
    const wait = { question: "Go on?", options: [{ id: "approve" }, { id: "stop" }] };
    let s = stateOf("lite", [
      lite("run.started"),
      lite("stage.started", { stage_id: "push", visit: 1 }),
      lite("wait.started", { stage_id: "push", wait }),
    ]);
    expect(s.stages[0]).toMatchObject({ status: "waiting", wait: { asked: wait } });
    s = reduceRun(
      s,
      parse(
        lite("wait.answered", {
          stage_id: "push",
          choice: "approve",
          answer: "ok",
          source: "scripted",
        }),
      ),
    );
    expect(s.stages[0]).toMatchObject({
      status: "running",
      wait: { asked: wait, choice: "approve", answer: "ok", from: "scripted" },
    });
    s = reduceRun(s, parse(lite("wait.answered", { stage_id: "push", choice: "cancel" })));
    expect(s.stages[0]?.wait?.choice).toBe("cancel");
  });

  it("an error line ends it, naming the engine and gateway needed", () => {
    const s = reduceRun(
      stateOf("lite", [
        lite("error", {
          code: "WORKFLOW.NEEDS_GATEWAY",
          message: "this pack is too new",
          needs_engine: ">=3",
          needs_gateway: ">=4",
        }),
      ]),
      [{ kind: "exit", code: 2 }],
    );
    expect(s.status).toBe("refused");
    expect(s.why).toBe(
      "this pack is too new (WORKFLOW.NEEDS_GATEWAY), needs engine >=3, needs gateway >=4",
    );
  });

  it("reads its exit code 3 as aborted", () => {
    const s = reduceRun(stateOf("lite", [lite("run.started")]), [{ kind: "exit", code: 3 }]);
    expect(s.status).toBe("aborted");
  });

  it("keeps the differences, what it was unsure of, and whether the recording was whole", () => {
    const s = stateOf("lite", [
      lite("replay.difference", {
        only_in: "recorded",
        seq: 4,
        run: 0,
        event: { kind: "stage.outcome", stage_id: "check", outcome: "pass" },
      }),
      lite("replay.difference", { only_in: "replayed", seq: 5, event: { kind: "step.retried" } }),
      lite("replay.finished", {
        differences: 2,
        recorded: { complete: false, unsure: [{ stage_id: "plan", seq: 2 }] },
      }),
    ]);
    expect(s.reported).toEqual([
      { stage: "check", occurrence: null, what: "only in the recorded run: pass" },
      { stage: null, occurrence: null, what: "only in the replayed run: step.retried" },
    ]);
    expect(s.recording).toEqual({ complete: false, unsure: ["plan"] });
  });
});

describe("the orders that may be sent", () => {
  const paused = () =>
    stateOf("lite", [
      lite("run.started"),
      lite("stage.started", { stage_id: "a", visit: 1 }),
      lite("stage.paused", { stage_id: "a" }),
    ]);
  const all = ["resume", "step", "pause", "abort", "breakpoints"] as const;

  it("only a pause the runner confirmed may be ended, and once", () => {
    const s = paused();
    expect(orders(s, all)).toEqual(new Set(["resume", "step", "abort", "breakpoints"]));
    const sent = reduceRun(s, [{ kind: "sent", line: "step" }]);
    expect(orders(sent, all)).toEqual(new Set(["pause", "abort", "breakpoints"]));
  });

  it("a pause is asked for once, until it comes", () => {
    const running = stateOf("lite", [lite("run.started")]);
    const asked = reduceRun(running, [{ kind: "sent", line: "pause" }]);
    expect(asked.pausing).toBe(true);
    expect(orders(asked, all)).toEqual(new Set(["abort", "breakpoints"]));
    const there = reduceRun(asked, parse(lite("stage.paused", { stage_id: "a" })));
    expect(there.pausing).toBe(false);
    expect(orders(there, all).has("resume")).toBe(true);
  });

  it("nothing follows an abort, and nothing is sent to a run that ended", () => {
    expect(orders(reduceRun(paused(), [{ kind: "sent", line: "abort" }]), all)).toEqual(new Set());
    expect(orders(reduceRun(paused(), [{ kind: "exit", code: 0 }]), all)).toEqual(new Set());
  });

  it("an order the runner does not have is never offered", () => {
    expect(orders(paused(), ["resume", "abort"])).toEqual(new Set(["resume", "abort"]));
  });
});
