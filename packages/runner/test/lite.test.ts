import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  compareRuns,
  parseStream,
  type RunEntry,
  readRecording,
  reduceRun,
  startRun,
} from "../src/index.ts";

/** What Lite's real runner wrote of made-up packs: see the folder's README. */
const recorded = (name: string) =>
  readFileSync(new URL(`../fixtures/lite/${name}.jsonl`, import.meta.url), "utf8");
const after = (name: string, ...more: RunEntry[]) =>
  reduceRun(startRun("lite"), [...parseStream("lite", recorded(name)), ...more]);
const exit = (code: number | null): RunEntry => ({ kind: "exit", code });
const outcomes = (name: string) =>
  after(name).stages.map((s) => `${s.stage} ${s.occurrence} ${s.outcome}`);

describe("what Lite's runner really writes", () => {
  it("names the playbook alone: the pack and its version come with the run's start", () => {
    const s = after("dry-run", exit(0));
    // As the editor names it, and the version its file has.
    expect(s).toMatchObject({
      flowId: "sample-pack/paper-plane",
      flowVersion: "1.1.1",
      engine: "3",
      status: "finished",
      outcome: "succeeded",
      malformed: 0,
    });
    expect(new Set(s.stages.map((x) => x.flowId))).toEqual(new Set(["sample-pack/paper-plane"]));
    expect(s.log.every((l) => l.kind !== "event" || l.event.known)).toBe(true);
    expect(s.why).toBeUndefined();
  });

  it("takes the pack's version, not the playbook's, for that of the file", () => {
    const line = (type: string, rest: object) =>
      JSON.stringify({
        schema: "tamma.flow-runner.v1",
        type,
        flow_id: "paper-plane",
        flow_version: "1.0.0",
        run_id: "r",
        ...rest,
      });
    const s = reduceRun(
      startRun("lite"),
      parseStream("lite", line("run.started", { pack_version: "sample-pack@2.1.0-rc.1" })),
    );
    expect(s).toMatchObject({ flowId: "sample-pack/paper-plane", flowVersion: "2.1.0-rc.1" });
    // Cut off before its start, there is no pack to name.
    const cut = parseStream("lite", line("stage.started", { stage_id: "fold", visit: 1 }));
    expect(reduceRun(startRun("lite"), cut).flowId).toBe("paper-plane");
  });

  it("counts a step's visits, and keeps what a person was asked and answered", () => {
    expect(outcomes("sandbox")).toEqual([
      "measure 1 pass",
      "mark 1 pass",
      "fold 1 pass",
      "fly 1 fail",
      "smooth 1 pass",
      "fly 2 pass",
      "judge 1 pass",
      "show 1 needs_approval",
      "shelve 1 pass",
      "stack 1 pass",
    ]);
    const s = after("sandbox", exit(0));
    expect(s.stages[3]).toMatchObject({ from: "scripted", outputs: { status: "failed" } });
    expect(s.stages[7]).toMatchObject({
      status: "finished",
      outcome: "needs_approval",
      wait: { choice: "deny", answer: "not yet", from: "scripted" },
    });
    expect(s.status).toBe("finished");
  });

  it("says in words which receipts and answers nothing asked for", () => {
    expect(after("sandbox").unused).toEqual(["the answer for judge"]);
    expect(after("replay-differs").unused).toEqual(["paper-plane/smooth"]);
  });

  it("an aborted run ends halted, with exit code 3: it was aborted, and did not end itself", () => {
    const s = after("paused-aborted", exit(3));
    expect(s.status).toBe("aborted");
    expect(s.why).toBeUndefined();
    expect(s.stages.at(-1)).toMatchObject({ stage: "judge", status: "not-run", outcome: "abort" });
    expect(s.pauses).toBe(3);
    // A recording has no exit code, and its line says who stopped it.
    expect(after("paused-aborted").status).toBe("aborted");
  });

  it("an aborted run leaves results unused, which is no mistake of theirs", () => {
    const text = recorded("paused-aborted").replace(
      '"unused_receipts":[]',
      '"unused_receipts":[{"count":1,"key":"show","kind":"stage"}]',
    );
    expect(text).toContain('"key":"show"');
    const s = reduceRun(startRun("lite"), parseStream("lite", text));
    expect(s).toMatchObject({ status: "aborted", unused: [] });
  });

  it("an abort that comes between two steps stops before the next one ran", () => {
    const lines = recorded("paused-aborted")
      .split("\n")
      .filter((l) => !l.includes('"stage.paused"'))
      .join("\n");
    const s = reduceRun(startRun("lite"), parseStream("lite", lines));
    expect(s.stages.at(-1)).toMatchObject({ status: "not-run" });
  });

  it("the reason it gives after the run's end is the one shown", () => {
    const s = after("stopped-early", exit(2));
    expect(s.status).toBe("failed");
    expect(s.why).toBe("stopped after 3 stages (--max-steps) (RUNNER.MAX_STEPS)");
  });

  it("a flow that halts or escalates by itself says why", () => {
    const end = JSON.stringify({
      schema: "tamma.flow-runner.v1",
      type: "run.finished",
      flow_id: "paper-plane",
      run_id: "run-1",
      outcome: "escalated",
      reason_code: "retries_exhausted",
    });
    const lines = recorded("dry-run").trim().split("\n").slice(0, -1);
    const s = reduceRun(startRun("lite"), [
      ...parseStream("lite", [...lines, end].join("\n")),
      exit(0),
    ]);
    expect(s).toMatchObject({
      status: "finished",
      outcome: "escalated",
      why: "retries_exhausted",
    });
  });

  it("keeps a playbook's children apart, each in the same pack", () => {
    const s = after("children", exit(0));
    expect(s).toMatchObject({ flowId: "sample-pack/many-planes", status: "finished" });
    expect(s.stages.map((x) => `${x.flowId.split("/")[1]} ${x.stage} ${x.occurrence}`)).toEqual([
      "many-planes count 1",
      "many-planes share 1",
      "one-fold bend 1",
      "one-fold hold 1",
      "one-fold bend 1",
      "one-fold hold 1",
      "many-planes collect 1",
    ]);
    expect(s.stages[1]).toMatchObject({ status: "finished", from: "children" });
    expect(new Set(s.stages.map((x) => x.runId)).size).toBe(3);
  });
});

describe("a replay by Lite's runner", () => {
  const compare = async (name: string) =>
    compareRuns(await readRecording("lite", recorded("sandbox")), after(name), {
      recording: true,
    });

  it("that goes the same way has no difference", async () => {
    const d = await compare("replay-same");
    expect(d).toMatchObject({ differences: 0, unknown: 0, incomplete: false });
  });

  it("puts each reported difference at the pass it is about", async () => {
    const d = await compare("replay-differs");
    const of = (stage: string, occurrence: number) =>
      d.stages.find((s) => s.stage === stage && s.occurrence === occurrence);
    expect(of("smooth", 1)).toMatchObject({
      kind: "only-a",
      reported: ["only in the recorded run: pass"],
    });
    // The first pass of `fold` was the same in both: the second is the one only the replay has.
    expect(of("fold", 1)?.kind).toBe("same");
    expect(of("fold", 1)?.reported).toBeUndefined();
    expect(of("fold", 2)).toMatchObject({
      kind: "only-b",
      reported: ["only in the replayed run: pass"],
    });
    expect(d).toMatchObject({ changed: 0, absent: 2, run: { kind: "same" } });
  });

  it("says where each run went, for a route only one of them took", async () => {
    const d = await compare("replay-differs");
    expect(d.others).toEqual([
      "only in the recorded run: fly → smooth",
      "only in the recorded run: smooth → fly",
      "only in the replayed run: fly → fold",
      "only in the replayed run: fold → fly",
    ]);
  });
});
