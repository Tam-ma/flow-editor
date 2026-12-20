import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { MemoryRunner } from "../src/run/memoryRunner.ts";
import { comparisonOf, MAX_RUNS, RunSession, type StartOptions } from "../src/run/session.ts";

const review = readFileSync(
  fileURLToPath(
    new URL("../../source-desktop/fixtures/flows/sample.review/1.2.0.json", import.meta.url),
  ),
  "utf8",
);

const setup = async () => {
  const runner = new MemoryRunner();
  const session = new RunSession(runner);
  await session.look("desktop");
  return { runner, session };
};

const sandbox = (more: Partial<StartOptions> = {}): StartOptions => ({
  source: "desktop",
  mode: "sandbox",
  flowId: "sample.review",
  engine: 2,
  step: false,
  stages: ["scan", "any", "note"],
  versions: [{ label: "1.2.0", definition: review }],
  ...more,
});

/** Waits until the session is as asked. */
async function until(session: RunSession, ok: () => boolean) {
  for (let i = 0; i < 500 && !ok(); i++) await new Promise((r) => setTimeout(r, 2));
  expect(ok(), JSON.stringify(session.getState().runs[0]?.parts[0]?.state.status)).toBe(true);
}

const last = (s: RunSession) => s.getState().runs[0]!;
const state = (s: RunSession) => last(s).parts.at(-1)!.state;

describe("a run session", () => {
  it("runs a flow to its end and keeps it in the history", async () => {
    const { session } = await setup();
    await session.start(sandbox());
    expect(state(session)).toMatchObject({
      status: "finished",
      outcome: "approved",
      simulated: true,
    });
    expect(session.getState()).toMatchObject({ going: null, shown: last(session).id });
    expect(last(session)).toMatchObject({ mode: "sandbox", flowId: "sample.review", engine: 2 });
  });

  it("pauses at the breakpoints set on this flow, and only at steps it still has", async () => {
    const { runner, session } = await setup();
    session.toggleBreakpoint("sample.review", "note");
    session.toggleBreakpoint("sample.review", "gone");
    session.toggleBreakpoint("another.flow", "scan");
    const done = session.start(sandbox());
    await until(session, () => last(session)?.parts[0]?.state.status === "paused");
    expect(state(session).paused?.stage).toBe("note");
    expect(runner.requests[0]?.breakpoints).toEqual(["note"]);
    session.order("resume");
    await done;
    expect(state(session).status).toBe("finished");
  });

  it("sends one order for a double click, and none before a pause is confirmed", async () => {
    const { runner, session } = await setup();
    const done = session.start(sandbox({ step: true }));
    session.order("resume");
    await until(session, () => last(session)?.parts[0]?.state.status === "paused");
    session.order("step");
    session.order("step");
    session.order("resume");
    expect(runner.orders).toEqual(["step"]);
    await until(session, () => state(session).paused?.stage === "any");
    session.order("resume");
    await done;
    expect(runner.orders).toEqual(["step", "resume"]);
    session.order("abort");
    expect(runner.orders).toEqual(["step", "resume"]);
  });

  it("changes the breakpoints of a run that is going", async () => {
    const { runner, session } = await setup();
    const done = session.start(sandbox({ step: true }));
    await until(session, () => last(session)?.parts[0]?.state.status === "paused");
    session.toggleBreakpoint("sample.review", "note");
    expect(runner.orders).toEqual(["breakpoints note"]);
    session.order("resume");
    await until(session, () => state(session).paused?.stage === "note");
    session.order("abort");
    await done;
    expect(state(session)).toMatchObject({ status: "aborted" });
    expect(state(session).stages.at(-1)).toMatchObject({ stage: "note", status: "not-run" });
  });

  it("says why a run does not start, and starts no second one", async () => {
    const { runner, session } = await setup();
    runner.failNext = new Error("no disk");
    await session.start(sandbox());
    expect(session.getState().error).toContain("no disk");
    expect(session.getState().runs).toEqual([]);
    const done = session.start(sandbox({ step: true }));
    await session.start(sandbox());
    expect(runner.requests).toHaveLength(2);
    await until(session, () => last(session)?.parts[0]?.state.status === "paused");
    session.order("abort");
    await done;
  });

  it("a runner that can no longer be read has ended", async () => {
    const { runner, session } = await setup();
    const done = session.start(sandbox({ step: true }));
    await until(session, () => last(session)?.parts[0]?.state.status === "paused");
    runner.breakReading(new Error("the pipe broke"));
    await done;
    expect(state(session).status).toBe("failed");
    expect(state(session).log.some((l) => l.kind === "note" && l.text.includes("pipe"))).toBe(true);
  });

  it("shows unknown events, broken lines and lines cut short, and goes on", async () => {
    const { runner, session } = await setup();
    runner.extra = [
      { kind: "line", text: '{"type":"stage.teleported","flowId":"sample.review"}' },
      { kind: "line", text: "oops" },
      { kind: "cut", bytes: 5_000_000 },
      { kind: "stderr", text: "a warning" },
    ];
    await session.start(sandbox());
    expect(state(session).status).toBe("finished");
    expect(state(session).malformed).toBe(2);
    expect(state(session).log.some((l) => l.kind === "stderr")).toBe(true);
    expect(state(session).log.some((l) => l.kind === "bad" && l.reason.includes("5,000,000"))).toBe(
      true,
    );
  });

  it("keeps the newest runs", async () => {
    const { session } = await setup();
    for (let i = 0; i < MAX_RUNS + 2; i++) await session.start(sandbox());
    expect(session.getState().runs).toHaveLength(MAX_RUNS);
    expect(session.getState().runs[0]!.id).toBeGreaterThan(session.getState().runs[1]!.id);
  });

  it("looks for the runner again when asked", async () => {
    const { runner, session } = await setup();
    runner.status = { state: "missing", why: "none here", issue: "x#1" };
    await session.look("desktop");
    expect(session.getState().status).toMatchObject({ state: "missing" });
  });
});

describe("a replay", () => {
  const recorded = async () => {
    const { session } = await setup();
    await session.start(sandbox());
    return state(session)
      .log.flatMap((l) => (l.kind === "event" ? [JSON.stringify(l.event.raw)] : []))
      .join("\n");
  };
  const changed = review.replace("count > 0", "count > 5").replace("1.2.0", "1.3.0");

  it("is compared with its recording, stage by stage", async () => {
    const { runner, session } = await setup();
    runner.next.recording = { path: "/runs/a.jsonl", text: await recorded() };
    await session.pickRecording("desktop");
    const { recording } = session.getState();
    expect(recording).toMatchObject({ path: "/runs/a.jsonl", state: { flowId: "sample.review" } });
    await session.start(
      sandbox({ mode: "replay", versions: [{ label: "1.3.0", definition: changed }] }),
    );
    const c = comparisonOf(last(session))!;
    expect([c.a, c.b]).toEqual(["Recorded", "1.3.0"]);
    expect(c.diff.stages.find((s) => s.stage === "any")).toMatchObject({ kind: "outcome" });
    expect(c.diff.run).toMatchObject({ a: "approved", b: "rejected" });
  });

  it("against two versions compares the one with the other", async () => {
    const { runner, session } = await setup();
    runner.next.recording = { path: "/runs/a.jsonl", text: await recorded() };
    await session.pickRecording("desktop");
    await session.start(
      sandbox({
        mode: "replay",
        versions: [
          { label: "1.2.0", definition: review },
          { label: "1.3.0", definition: changed },
        ],
      }),
    );
    expect(runner.requests).toHaveLength(2);
    expect(last(session).parts.map((p) => p.state.outcome)).toEqual(["approved", "rejected"]);
    const c = comparisonOf(last(session))!;
    expect([c.a, c.b]).toEqual(["1.2.0", "1.3.0"]);
    expect(c.diff.differences).toBeGreaterThan(0);
  });

  it("an abort keeps the second version from starting", async () => {
    const { runner, session } = await setup();
    runner.next.recording = { path: "/runs/a.jsonl", text: await recorded() };
    await session.pickRecording("desktop");
    const two = { label: "1.2.0", definition: review };
    const done = session.start(sandbox({ mode: "replay", step: true, versions: [two, two] }));
    await until(session, () => last(session)?.parts[0]?.state.status === "paused");
    session.order("abort");
    await done;
    expect(runner.requests).toHaveLength(1);
    expect(comparisonOf(last(session))!.diff).toBeDefined();
  });
});
