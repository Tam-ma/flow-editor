import { describe, expect, it } from "vitest";
import {
  readStandIns,
  reduceRun,
  type StandIns,
  type StepStandIns,
  standInsText,
  startRun,
  toRunnerFile,
} from "../src/index.ts";
import { brain, desktop, lite, stateOf } from "./lines.ts";

const some: StandIns = new Map([
  ["scan", { results: { every: { outcome: "failed" } } }],
  ["sample.review/share", { results: { visits: [{}, { outputs: { count: 0 } }] } }],
  ["ask", { answers: { visits: [{ choice: "rejected", answer: "not now" }] } }],
]);
const file = (steps: unknown) => JSON.stringify({ schema: "flow-editor.stand-ins.v1", steps });

describe("stand-in results", () => {
  it("are saved as a file and read back the same", () => {
    const text = standInsText("sample.review", some);
    expect(JSON.parse(text)).toEqual({
      schema: "flow-editor.stand-ins.v1",
      flow: "sample.review",
      steps: {
        scan: { results: { every: { outcome: "failed" } } },
        "sample.review/share": { results: { visits: [{}, { outputs: { count: 0 } }] } },
        ask: { answers: { visits: [{ choice: "rejected", answer: "not now" }] } },
      },
    });
    expect(readStandIns(text)).toEqual({ flow: "sample.review", standIns: some });
  });

  it.each([
    ["{", "not JSON"],
    ["[]", "not a stand-ins file"],
    ['{"schema":"other","steps":{}}', "not a stand-ins file"],
    ['{"schema":"flow-editor.stand-ins.v1"}', "steps"],
    [file({ a: 7 }), "a:"],
    [file({ a: {} }), "a:"],
    [file({ a: { result: {} } }), "a:"],
    [file({ a: { results: { visits: [null] } } }), "a, visit 1:"],
    [file({ a: { results: { every: { outcom: "x" } } } }), "outcom"],
    [file({ a: { results: { every: { choice: "x" } } } }), "choice"],
    [file({ a: { answers: { every: { outcome: "x" } } } }), "outcome"],
    [file({ a: { results: { every: { outcome: 7 } } } }), "outcome"],
    [file({ a: { results: { every: { outputs: [] } } } }), "outputs"],
  ])("a file that says %s is refused, with the reason", (text, why) => {
    const r = readStandIns(text);
    expect("error" in r && r.error).toContain(why);
  });

  it("become Desktop's results: one for each step, whole", () => {
    const fits: StandIns = new Map([
      ["scan", { results: { every: { outcome: "found", outputs: { count: 2 } } } }],
      ["sample.review/note", { results: { every: { outcome: "failed" } } }],
    ]);
    expect(JSON.parse(toRunnerFile("desktop", "sample.review", fits))).toEqual({
      scan: { outcome: "found", output: { count: 2 } },
      note: { outcome: "failed", output: {} },
    });
    const no = (of: StepStandIns) => () =>
      toRunnerFile("desktop", "sample.review", new Map([["scan", of]]));
    expect(no({ results: { visits: [{ outcome: "found" }] } })).toThrow("one result");
    expect(no({ results: { every: { outputs: { count: 2 } } } })).toThrow("outcome");
    expect(no({ answers: { every: { choice: "approved" } } })).toThrow("answer");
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

  it("become Lite's receipts: a step's results and the answers to it are lists of their own", () => {
    const fits: StandIns = new Map([
      [
        "push",
        {
          results: { visits: [{ outcome: "fail" }, { outputs: { status: "succeeded" } }] },
          answers: { visits: [{ choice: "approve", answer: "go ahead" }] },
        },
      ],
    ]);
    expect(JSON.parse(toRunnerFile("lite", "sample_pack/greet", fits))).toEqual({
      schema: "tamma.flow-receipts.v1",
      stages: { push: [{ outcome: "fail" }, { receipt: { status: "succeeded" } }] },
      waits: { push: [{ choice: "approve", answer: "go ahead" }] },
    });
  });

  it("that a runner cannot take are refused, not changed", () => {
    const of = (results: StepStandIns["results"]): StandIns =>
      new Map([["check", { ...(results ? { results } : {}) }]]);
    const lite = (s: StandIns) => () => toRunnerFile("lite", "x", s);
    expect(lite(of({ every: { outcome: "fail" } }))).toThrow("every visit");
    expect(lite(of({ visits: [{}, { outcome: "fail" }] }))).toThrow("visit 1");
    expect(lite(of({ visits: [{ outcome: "fail", outputs: {} }] }))).toThrow("visit 1");
  });
});

describe("a result that is not declared", () => {
  it("is noted on the step it is about, and does not end or start one", () => {
    const s = stateOf("desktop", [
      desktop("stage.started", { stageId: "listing" }),
      desktop("stub.undeclared", { stageId: "listing" }),
      desktop("stage.finished", { stageId: "listing", outcome: "finished" }),
      desktop("stub.undeclared", { stageId: "elsewhere" }),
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
