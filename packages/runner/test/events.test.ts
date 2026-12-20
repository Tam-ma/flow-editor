import { describe, expect, it } from "vitest";
import { parseLine, parseStream, sideOf } from "../src/index.ts";
import { brain, desktop, lite } from "./lines.ts";

const event = (r: ReturnType<typeof parseLine>) => {
  if (r.kind !== "event") throw new Error(`not an event: ${JSON.stringify(r)}`);
  return r.event;
};

describe("one event line", () => {
  it("is bad when it is nested deeper than anything that compares it can go", () => {
    const deep = `${"[".repeat(3000)}${"]".repeat(3000)}`;
    const line = desktop("stage.finished", { stageId: "scan", outputs: {} }).replace(
      '"outputs":{}',
      `"outputs":{"x":${deep}}`,
    );
    expect(line).toContain(deep);
    expect(parseLine("desktop", line)).toMatchObject({
      kind: "bad",
      reason: expect.stringContaining("nested"),
    });
  });

  it("reads Desktop's camelCase envelope", () => {
    const e = event(
      parseLine(
        "desktop",
        desktop("stage.started", {
          stageId: "scan",
          action: "repos.find",
          inputs: { roots: ["."] },
        }),
        7,
      ),
    );
    expect(e).toMatchObject({
      type: "stage.started",
      known: true,
      line: 7,
      flowId: "sample.review",
      flowVersion: "1.2.0",
      engine: "2",
      stage: "scan",
      action: "repos.find",
      inputs: { roots: ["."] },
      simulated: false,
    });
  });

  it("reads Lite's snake_case envelope with its pack version", () => {
    const e = event(
      parseLine("lite", lite("stage.finished", { stage_id: "say", outcome: "sent", outputs: {} })),
    );
    expect(e).toMatchObject({
      flowId: "sample_pack/greet",
      flowVersion: "2.0.0-rc.1",
      packVersion: "2.0.0",
      stage: "say",
      outcome: "sent",
    });
  });

  it("reads Brain's activities as stages, and which of two versions ran them", () => {
    const e = event(
      parseLine(
        "brain",
        brain("stage.finished", {
          run: "b",
          activity_id: "Greet1",
          activity_type: "Made.Up",
          status: "Completed",
          outcome: "Done",
        }),
      ),
    );
    expect(e).toMatchObject({
      flowId: "sample-greeting",
      flowVersion: "3",
      engine: "3.5.2",
      run: "b",
      stage: "Greet1",
      action: "Made.Up",
      status: "Completed",
      outcome: "Done",
    });
  });

  it("reads Lite's run ids, visits, and where an outcome came from", () => {
    const e = event(
      parseLine(
        "lite",
        lite("stage.finished", {
          run_id: "r2",
          parent_run_id: "r1",
          stage_id: "say",
          visit: 3,
          outcome: "pass",
          source: "recorded",
        }),
      ),
    );
    expect(e).toMatchObject({ runId: "r2", parentRunId: "r1", occurrence: 3, from: "recorded" });
  });

  it("does not read another source's names", () => {
    const e = event(parseLine("desktop", lite("run.started")));
    expect(e.flowId).toBeUndefined();
  });

  it("accepts events without a flow: Lite's older ones have none", () => {
    expect(event(parseLine("lite", '{"type":"engine.event","event":{"type":"x"}}')).flowId).toBe(
      undefined,
    );
  });

  it("names a nested engine event", () => {
    const e = event(
      parseLine(
        "desktop",
        desktop("engine.event", {
          event: {
            type: "SHARED_FLOW.DEFINITION.DISABLED",
            flowId: "sample.broken",
            flowVersion: "1.0.0",
          },
        }),
      ),
    );
    expect(e.engineEvent).toBe("SHARED_FLOW.DEFINITION.DISABLED");
  });

  it("keeps a type it does not know, as the runner wrote it", () => {
    const e = event(parseLine("desktop", desktop("stage.teleported", { to: "mars" })));
    expect(e.known).toBe(false);
    expect(e.type).toBe("stage.teleported");
    expect(e.raw).toMatchObject({ to: "mars" });
  });

  it("knows Brain's own types only for Brain", () => {
    for (const t of ["bridge.directive", "client.reply", "bridge.fan_in", "control.accepted"]) {
      expect(event(parseLine("brain", brain(t))).known, t).toBe(true);
      expect(event(parseLine("desktop", desktop(t))).known, t).toBe(false);
    }
  });

  it("says when an event is simulated", () => {
    expect(event(parseLine("desktop", desktop("run.started", { simulated: true }))).simulated).toBe(
      true,
    );
  });

  it.each([
    ["{not json", "not JSON"],
    ["[1]", "not a JSON object"],
    ["null", "not a JSON object"],
    ['{"flowId":"a"}', "no type"],
    ['{"type":7}', "no type"],
    [desktop("stage.started"), "names no stage"],
    [desktop("stage.finished", { stageId: 4 }), "names no stage"],
    [desktop("engine.event"), "no event"],
  ])("reports %s", (text, why) => {
    const r = parseLine("desktop", text, 3);
    expect(r).toMatchObject({ kind: "bad", line: 3, text });
    expect(r.kind === "bad" && r.reason).toContain(why);
  });
});

describe("a recorded file", () => {
  it("of two versions in one stream is told apart by its side", () => {
    const all = parseStream(
      "brain",
      [
        brain("run.started", { run: "a" }),
        brain("run.started", { run: "b" }),
        brain("replay.summary"),
      ].join("\n"),
    );
    expect(sideOf(all, "b")).toHaveLength(2);
    expect(sideOf(all, "b")[0]).toMatchObject({ event: { run: "b" } });
  });

  it("reads every line, whatever ends it, and reports the bad ones by number", () => {
    const text = `\uFEFF${desktop("run.started")}\r\n\r\noops\n${desktop("run.finished", { outcome: "ok" })}`;
    const all = parseStream("desktop", text);
    expect(all.map((r) => (r.kind === "event" ? r.event.type : r.reason))).toEqual([
      "run.started",
      expect.stringContaining("not JSON"),
      "run.finished",
    ]);
    expect(all.map((r) => (r.kind === "event" ? r.event.line : r.line))).toEqual([1, 3, 4]);
  });
});
