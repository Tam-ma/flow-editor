import { describe, expect, it } from "vitest";
import {
  readStandIns,
  reduceRun,
  type StandIns,
  standInsText,
  startRun,
  toRunnerFile,
} from "../src/index.ts";
import { brain, desktop, lite, stateOf } from "./lines.ts";

const some: StandIns = new Map([
  ["scan", { every: { outcome: "failed" } }],
  ["sample.review/share", { visits: [{}, { outputs: { count: 0 } }] }],
  ["ask", { visits: [{ choice: "rejected", answer: "not now" }] }],
]);

describe("stand-in results", () => {
  it("are saved as a file and read back the same", () => {
    const text = standInsText("sample.review", some);
    expect(JSON.parse(text)).toEqual({
      schema: "flow-editor.stand-ins.v1",
      flow: "sample.review",
      steps: {
        scan: { every: { outcome: "failed" } },
        "sample.review/share": { visits: [{}, { outputs: { count: 0 } }] },
        ask: { visits: [{ choice: "rejected", answer: "not now" }] },
      },
    });
    expect(readStandIns(text)).toEqual({ flow: "sample.review", standIns: some });
  });

  it.each([
    ["{", "not JSON"],
    ["[]", "not a stand-ins file"],
    ['{"schema":"other","steps":{}}', "not a stand-ins file"],
    ['{"schema":"flow-editor.stand-ins.v1"}', "steps"],
    ['{"schema":"flow-editor.stand-ins.v1","steps":{"a":7}}', "a:"],
    ['{"schema":"flow-editor.stand-ins.v1","steps":{"a":{}}}', "a:"],
    ['{"schema":"flow-editor.stand-ins.v1","steps":{"a":{"visits":[null]}}}', "a, visit 1:"],
    ['{"schema":"flow-editor.stand-ins.v1","steps":{"a":{"every":{"outcom":"x"}}}}', "outcom"],
    ['{"schema":"flow-editor.stand-ins.v1","steps":{"a":{"every":{"outcome":7}}}}', "outcome"],
    ['{"schema":"flow-editor.stand-ins.v1","steps":{"a":{"every":{"outputs":[]}}}}', "outputs"],
  ])("a file that says %s is refused, with the reason", (text, why) => {
    const r = readStandIns(text);
    expect("error" in r && r.error).toContain(why);
  });

  it("become Brain's stubs", () => {
    expect(JSON.parse(toRunnerFile("brain", "sample.review", some))).toEqual({
      steps: {
        scan: { receipt: { outcome: "failed" } },
        "sample.review/share": [{}, { receipt: { count: 0 } }],
        ask: [{ choice: "rejected", answer: "not now" }],
      },
    });
  });

  it("become Lite's receipts, with what a person answers apart", () => {
    const fits: StandIns = new Map([
      ["check", { visits: [{ outcome: "fail" }, { outputs: { status: "succeeded" } }] }],
      ["push", { visits: [{ choice: "approve", answer: "go ahead" }] }],
    ]);
    expect(JSON.parse(toRunnerFile("lite", "sample_pack/greet", fits))).toEqual({
      schema: "tamma.flow-receipts.v1",
      stages: { check: [{ outcome: "fail" }, { receipt: { status: "succeeded" } }] },
      waits: { push: [{ choice: "approve", answer: "go ahead" }] },
    });
  });

  it("that a runner cannot take are refused, not changed", () => {
    const every: StandIns = new Map([["check", { every: { outcome: "fail" } }]]);
    const gap: StandIns = new Map([["check", { visits: [{}, { outcome: "fail" }] }]]);
    const both: StandIns = new Map([["check", { visits: [{ outcome: "fail", outputs: {} }] }]]);
    expect(() => toRunnerFile("lite", "x", every)).toThrow("every visit");
    expect(() => toRunnerFile("lite", "x", gap)).toThrow("visit 1");
    expect(() => toRunnerFile("lite", "x", both)).toThrow("visit 1");
  });
});

describe("a result that is not declared", () => {
  it("is noted on the step it is about, and does not end or start one", () => {
    const s = stateOf("desktop", [
      desktop("stage.started", { stage: "listing" }),
      desktop("stub.undeclared", { stage: "listing" }),
      desktop("stage.finished", { stage: "listing", outcome: "finished" }),
      desktop("stub.undeclared", { stage: "elsewhere" }),
    ]);
    expect(s.stages).toEqual([
      expect.objectContaining({ stage: "listing", status: "finished", undeclared: true }),
    ]);
    expect(s.undeclared).toEqual(["listing", "elsewhere"]);
  });

  it("is read from Brain, which names a stage there and an activity elsewhere", () => {
    const s = stateOf("brain", [
      brain("run.started"),
      brain("stub.undeclared", { workflow_id: "w", stage_id: "green" }),
    ]);
    expect(s.undeclared).toEqual(["green"]);
    expect(s.log.at(-1)).toMatchObject({ event: { known: true, stage: "green" } });
  });
});

describe("stand-ins nothing asked for", () => {
  it("are listed at the end", () => {
    expect(
      stateOf("lite", [lite("run.finished", { outcome: "completed", unused_receipts: ["plan"] })])
        .unused,
    ).toEqual(["plan"]);
    expect(reduceRun(startRun("lite"), []).unused).toEqual([]);
  });
});
