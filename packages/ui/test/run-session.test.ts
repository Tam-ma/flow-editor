import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { isOver, type RunnerStatus } from "@flow-editor/runner";
import { describe, expect, it } from "vitest";
import { liteOlder, liteReady, MemoryRunner } from "../src/run/memoryRunner.ts";
import {
  comparisonOf,
  hasEnded,
  isSimulated,
  MAX_RUNS,
  RunSession,
  type StartOptions,
} from "../src/run/session.ts";

const review = readFileSync(
  fileURLToPath(
    new URL("../../source-desktop/fixtures/flows/sample.review/1.2.0.json", import.meta.url),
  ),
  "utf8",
);

const setup = async () => {
  const runner = new MemoryRunner();
  const session = new RunSession(runner);
  await session.look("desktop", "/m/desktop");
  return { runner, session };
};

const sandbox = (more: Partial<StartOptions> = {}): StartOptions => ({
  source: "desktop",
  checkout: "/m/desktop",
  product: "/m/desktop",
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
  for (let i = 0; i < 1500 && !ok(); i++) await new Promise((r) => setTimeout(r, 2));
  expect(ok(), JSON.stringify(session.getState().runs[0]?.parts[0]?.state.status)).toBe(true);
}

/** Waits for a pause at which an order is taken. */
const paused = (session: RunSession, stage?: string) =>
  until(session, () => {
    const now = session.getState().runs[0]?.parts.at(-1)?.state;
    return (
      now?.status === "paused" &&
      !session.getState().held &&
      (stage === undefined || now.paused?.stage === stage)
    );
  });

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const say = (control: string, stageIds?: string[]) =>
  JSON.stringify({ control, ...(stageIds ? { stageIds } : {}) });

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
    await paused(session);
    expect(state(session).paused?.stage).toBe("note");
    expect(runner.requests[0]?.breakpoints).toEqual(["note"]);
    session.order("resume");
    await done;
    expect(state(session).status).toBe("finished");
  });

  it("takes the second click of a double click for what it is", async () => {
    const { runner, session } = await setup();
    const done = session.start(sandbox({ step: true }));
    session.order("resume");
    await paused(session, "scan");
    session.order("step");
    session.order("step");
    // The next pause comes long before the second click of a slow double click.
    await wait(130);
    expect(state(session).paused?.stage).toBe("any");
    session.order("step");
    session.order("resume");
    expect(runner.orders).toEqual([say("step")]);
    await paused(session, "any");
    session.order("resume");
    await done;
    expect(runner.orders).toEqual([say("step"), say("resume")]);
    session.order("abort");
    await wait(5);
    expect(runner.orders).toHaveLength(2);
  });

  it("changes the breakpoints of a run that is going", async () => {
    const { runner, session } = await setup();
    const done = session.start(sandbox({ step: true }));
    await paused(session);
    session.toggleBreakpoint("sample.review", "note");
    session.order("resume");
    await paused(session, "note");
    expect(runner.orders).toEqual([say("breakpoints", ["note"]), say("resume")]);
    session.order("abort");
    await done;
    expect(state(session)).toMatchObject({ status: "aborted" });
    expect(state(session).stages.at(-1)).toMatchObject({ stage: "note", status: "not-run" });
  });

  it("an order that is not written changes nothing, and says so", async () => {
    const { runner, session } = await setup();
    const done = session.start(sandbox({ step: true }));
    await paused(session);
    runner.failOrder = new Error("the pipe is gone");
    session.order("step");
    await until(session, () => !!session.getState().error);
    expect(session.getState().error).toContain("the pipe is gone");
    expect(state(session)).toMatchObject({ status: "paused", ordering: null });

    runner.failOrder = new Error("the pipe is gone");
    session.clearError();
    session.toggleBreakpoint("sample.review", "note");
    expect([...session.breakpointsOf("sample.review")]).toEqual(["note"]);
    await until(session, () => !!session.getState().error);
    expect([...session.breakpointsOf("sample.review")]).toEqual([]);

    // It can still be done.
    await paused(session);
    session.order("resume");
    await done;
    expect(state(session).status).toBe("finished");
  });

  it("an abort that is not written stops the runner all the same", async () => {
    const { runner, session } = await setup();
    const done = session.start(sandbox({ step: true }));
    await paused(session);
    runner.failOrder = new Error("the pipe is gone");
    session.order("abort");
    await done;
    expect(runner.alive).toBe(0);
    expect(state(session).status).toBe("aborted");
  });

  it("says why a run does not start, and starts no second one", async () => {
    const { runner, session } = await setup();
    runner.failNext = new Error("no disk");
    await session.start(sandbox());
    expect(session.getState().error).toContain("no disk");
    expect(session.getState().runs).toEqual([]);
    await session.start(
      sandbox({ versions: [{ label: "1", definition: () => Promise.reject(new Error("gone")) }] }),
    );
    expect(session.getState().error).toContain("gone");
    const done = session.start(sandbox({ step: true }));
    await session.start(sandbox());
    await paused(session);
    expect(runner.requests).toHaveLength(2);
    session.order("abort");
    await done;
  });

  it("stops a runner it can no longer read, and only then is done with it", async () => {
    const { runner, session } = await setup();
    const done = session.start(sandbox({ step: true }));
    await paused(session);
    expect(runner.alive).toBe(1);
    runner.failStop = new Error("it does not end");
    runner.breakReading(new Error("the pipe broke"));
    await until(session, () =>
      state(session).log.some((l) => l.kind === "note" && l.text.includes("does not end")),
    );
    // It is still there: so is the run, and Abort tries again.
    expect(session.getState().going).toBe(last(session).id);
    expect(hasEnded(last(session))).toBe(false);
    expect(runner.alive).toBe(1);
    session.order("abort");
    await done;
    expect(runner.alive).toBe(0);
    expect(state(session)).toMatchObject({ exit: { code: null } });
    expect(isOver(state(session))).toBe(true);
    expect(state(session).log.some((l) => l.kind === "note" && l.text.includes("pipe"))).toBe(true);
    await session.start(sandbox());
    expect(state(session).status).toBe("finished");
  });

  it("a runner that hangs after its last event can be aborted", async () => {
    const { runner, session } = await setup();
    runner.hangs = true;
    const done = session.start(sandbox());
    await until(session, () => session.getState().runs.length > 0);
    await until(session, () => state(session).status === "finished");
    await wait(20);
    expect(hasEnded(last(session))).toBe(false);
    expect(session.getState().going).not.toBeNull();
    session.order("abort");
    await done;
    expect(runner.alive).toBe(0);
    expect(state(session)).toMatchObject({ status: "finished", outcome: "approved" });
  });

  it.each([
    ["while the flow is read", "read"],
    ["while the host starts it", "start"],
    ["once it runs", "run"],
  ])("is stopped and waited for %s", async (_, when) => {
    const { runner, session } = await setup();
    let go = () => {};
    const gate = new Promise<void>((r) => {
      go = r;
    });
    if (when === "start") runner.startAfter = gate;
    const done = session.start(
      sandbox({
        step: true,
        versions: [
          {
            label: "1.2.0",
            definition: when === "read" ? () => gate.then(() => review) : review,
          },
        ],
      }),
    );
    expect(session.getState().starting).toBe(true);
    if (when === "run") await paused(session);
    else await wait(5);
    const stopped = session.stop();
    await wait(5);
    go();
    await stopped;
    await done;
    expect(runner.alive).toBe(0);
    expect(runner.requests).toHaveLength(when === "read" ? 0 : 1);
    expect(session.getState()).toMatchObject({ going: null, starting: false, error: null });
    expect(session.getState().runs).toHaveLength(when === "run" ? 1 : 0);
    if (when === "run") expect(state(session).status).toBe("aborted");
    // Nothing is left that stands in the way of the next.
    runner.startAfter = null;
    await session.start(sandbox());
    expect(state(session).status).toBe("finished");
  });

  it("does not say that it stopped a runner that is still there", async () => {
    const { runner, session } = await setup();
    const done = session.start(sandbox({ step: true }));
    await paused(session);
    runner.failStop = new Error("it does not end");
    await expect(session.stop()).rejects.toThrow("does not end");
    expect(session.getState().going).not.toBeNull();
    await session.stop();
    await done;
    expect(runner.alive).toBe(0);
  });

  it("keeps what the runner can do as it was when the run started", async () => {
    const { runner, session } = await setup();
    const done = session.start(sandbox({ step: true }));
    await paused(session);
    runner.status = { state: "missing", why: "another checkout" };
    await session.look("desktop", "/m/desktop");
    session.order("abort");
    await done;
    expect(state(session).status).toBe("aborted");
  });

  it("names the flow of the file to a runner whose files hold several", async () => {
    const { runner, session } = await setup();
    runner.lite = { status: liteReady(), play: { text: "", code: 0 } };
    await session.look("lite", "/m/desktop");
    await session.start(
      sandbox({ source: "lite", flowId: "sample_pack/greet", workflow: "greet" }),
    );
    expect(runner.requests[0]).toMatchObject({ source: "lite", workflow: "greet" });
  });

  it("is simulated from its start, also when it ends before its first event", async () => {
    const { runner, session } = await setup();
    runner.silent = true;
    await session.start(sandbox());
    expect(state(session).log.some((l) => l.kind === "event")).toBe(false);
    expect(isSimulated(last(session))).toBe(true);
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

  it("has no runner until the answer for this source and its checkout is in", async () => {
    const { runner, session } = await setup();
    const ask = runner.runnerStatus.bind(runner);
    let answer = () => {};
    const late = new Promise<void>((r) => {
      answer = r;
    });
    runner.runnerStatus = async (source) => {
      await late;
      return ask(source);
    };
    const looked = session.look("desktop", "/m/other");
    expect(session.getState().status).toBeNull();
    await session.start(sandbox({ product: "/m/other" }));
    expect(session.getState().error).toContain("no runner for that");
    expect(runner.requests).toHaveLength(0);
    answer();
    await looked;
    // What was found is another checkout's.
    await session.start(sandbox());
    expect(runner.requests).toHaveLength(0);
    await session.start(sandbox({ product: "/m/other" }));
    expect(runner.requests).toHaveLength(1);
  });

  it("a program picked for a source that was left since says nothing of the one shown", async () => {
    const { runner, session } = await setup();
    runner.lite = { status: { state: "missing", why: "Not built." }, play: null };
    await session.look("lite", "/m/lite");
    let pick = (_: boolean) => {};
    runner.pickRunner = () =>
      new Promise((r) => {
        pick = r;
      });
    const picked = session.pickRunner("lite");
    await session.look("desktop", "/m/desktop");
    pick(true);
    await picked;
    expect(session.getState().status?.state).toBe("ready");
    await session.start(sandbox());
    expect(runner.requests).toHaveLength(1);
  });

  it("looks for the runner again when asked", async () => {
    const { runner, session } = await setup();
    runner.status = { state: "missing", why: "none here", issue: "x#1" };
    await session.look("desktop", "/m/desktop");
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

  it("gets both versions in one run from a runner that takes two", async () => {
    const { runner, session } = await setup();
    if (runner.status.state !== "ready") throw new Error("it is");
    const { supports } = runner.status;
    const replay = { ...supports.modes.replay!, versions: true };
    runner.status = {
      ...runner.status,
      supports: { ...supports, modes: { ...supports.modes, replay } },
    };
    await session.look("desktop", "/m/desktop");
    runner.next.recording = { path: "/runs/a.jsonl", text: await recorded() };
    await session.pickRecording("desktop");
    const versions = [
      { label: "1.2.0", definition: review },
      { label: "1.3.0", definition: changed },
    ];
    await session.start(sandbox({ mode: "replay", versions }));
    expect(runner.requests).toHaveLength(1);
    expect(runner.requests[0]?.against).toBe(changed);
    expect(last(session).parts.map((p) => p.state.outcome)).toEqual(["approved", "rejected"]);
    expect(last(session).parts.every((p) => p.state.exit)).toBe(true);
  });

  it("reads a long recording in parts, and says how far it is", async () => {
    const { runner, session } = await setup();
    const line = (i: number) =>
      JSON.stringify({
        type: i % 2 ? "stage.finished" : "stage.started",
        flowId: "sample.review",
        stageId: "scan",
        outcome: "ok",
      });
    const text = Array.from({ length: 30_000 }, (_, i) => line(i)).join("\n");
    runner.next.recording = { path: "/runs/long.jsonl", text };
    const far = new Set<number | null>();
    const off = session.subscribe(() => far.add(session.getState().readingRecording));
    await session.pickRecording("desktop");
    off();
    expect(session.getState().recording?.state.stages).toHaveLength(15_000);
    expect(session.getState().readingRecording).toBeNull();
    expect(far.size).toBeGreaterThan(2);
  });

  it("refuses the recording of another source, by its lines", async () => {
    const { runner, session } = await setup();
    const line = '{"schema":"tamma.flow-runner.event/v1","type":"run.started","flow_id":"x"}';
    runner.next.recording = { path: "/runs/brain.jsonl", text: line };
    await session.pickRecording("desktop");
    expect(session.getState().error).toContain("Brain");
    expect(session.getState().recording).toBeNull();
  });

  it("an abort keeps the second version from starting", async () => {
    const { runner, session } = await setup();
    runner.next.recording = { path: "/runs/a.jsonl", text: await recorded() };
    await session.pickRecording("desktop");
    const two = { label: "1.2.0", definition: review };
    const done = session.start(sandbox({ mode: "replay", step: true, versions: [two, two] }));
    await paused(session);
    session.order("abort");
    await done;
    expect(runner.requests).toHaveLength(1);
    expect(comparisonOf(last(session))!.diff).toBeDefined();
  });
});

describe("a Lite run whose runner's tools are still being got", () => {
  const setupLite = async (tools: { state: "getting"; done: number; total: number }[]) => {
    const runner = new MemoryRunner();
    runner.lite = {
      status: { ...liteOlder(), tools: { bytes: 80_000_000 } },
      play: null,
      tools: [...tools],
    };
    const session = new RunSession(runner);
    await session.look("lite", "/m/lite");
    return { runner, session };
  };
  const lite = (): StartOptions => ({
    source: "lite",
    checkout: "/m/flows",
    product: "/m/lite",
    mode: "dry-run",
    flowId: "paper-plane",
    workflow: "paper-plane",
    step: false,
    stages: [],
    versions: [{ label: "open", definition: "{}" }],
  });
  const getting = { state: "getting" as const, done: 1, total: 10 };

  it("is stopped while they are got: stop waits for it, and nothing starts after", async () => {
    const { runner, session } = await setupLite([getting]);
    const started = session.start(lite());
    await until(session, () => session.getState().tools?.state === "getting");
    // A second start is the same run.
    await session.start(lite());
    let stopped = false;
    const stopping = session.stop().then(() => {
      stopped = true;
    });
    // They come after all.
    if (runner.lite) runner.lite.tools = [{ state: "ready" }];
    await stopping;
    await started;
    expect(stopped).toBe(true);
    // npm is stopped too, with all it started, and lets go of what it held.
    expect(runner.toolsStopped).toBe(1);
    await wait(100);
    expect(runner.requests).toEqual([]);
    expect(session.getState().tools).toBeNull();
    expect(session.getState().starting).toBe(false);
  });

  it("a checkout switched after they failed takes away trying again for the old run", async () => {
    const { runner, session } = await setupLite([
      { state: "failed", details: "npm error" } as never,
    ]);
    await session.start(lite());
    expect(session.getState().tools?.state).toBe("failed");
    // As the app does when another checkout is chosen.
    await session.stop("lite");
    expect(session.getState().tools).toBeNull();
    if (runner.lite) runner.lite.tools = [{ state: "ready" }];
    session.toolsAgain();
    await wait(100);
    expect(runner.requests).toEqual([]);
  });

  it("is stopped while its start still looks for the runner: the host is told again", async () => {
    const { runner, session } = await setupLite([getting]);
    let open = () => {};
    runner.toolsStartAfter = new Promise<void>((r) => {
      open = r;
    });
    const started = session.start(lite());
    await until(session, () => session.getState().tools?.state === "getting");
    const stopping = session.stop();
    await wait(20);
    // The start comes back only now, after the stop.
    open();
    await stopping;
    await started;
    expect(runner.toolsStopped).toBe(2);
    expect(runner.toolsGoing).toBe(false);
    expect(runner.requests).toEqual([]);
    expect(session.getState().tools).toBeNull();
  });

  it("is being started all the while they are got, so that it can be stopped", async () => {
    const { runner, session } = await setupLite([getting]);
    const started = session.start(lite());
    await until(session, () => session.getState().tools?.state === "getting");
    expect(session.getState().starting).toBe(true);
    session.order("abort");
    await started;
    // Told once, or again when the start comes back after it.
    expect(runner.toolsStopped).toBeGreaterThanOrEqual(1);
    expect(runner.toolsGoing).toBe(false);
    expect(session.getState()).toMatchObject({ starting: false, tools: null });
    expect(runner.requests).toEqual([]);
  });

  it("trying again is given up when the checkout is switched while the status is looked for", async () => {
    const { runner, session } = await setupLite([
      { state: "failed", details: "npm error" } as never,
    ]);
    await session.start(lite());
    expect(session.getState().tools?.state).toBe("failed");
    await wait(50);
    if (runner.lite) runner.lite.tools = [{ state: "ready" }];
    let open = () => {};
    runner.statusAfter = new Promise<void>((r) => {
      open = r;
    });
    session.toolsAgain();
    // As the app does when another checkout is chosen, while the status is still looked for.
    await session.stop("lite");
    open();
    await wait(100);
    expect(runner.requests).toEqual([]);
    expect(session.getState().tools).toBeNull();
  });

  it("that fail once another source is shown leave that source's status as it is", async () => {
    const { runner, session } = await setupLite([getting, getting, getting, getting]);
    if (runner.lite) runner.lite.tools?.push({ state: "failed", details: "npm error" } as never);
    const started = session.start(lite());
    await until(session, () => session.getState().tools?.state === "getting");
    await session.look("desktop", "/m/desktop");
    await started;
    await wait(100);
    expect(session.getState().about?.source).toBe("desktop");
    expect(session.statusOf("desktop")?.state).toBe("ready");
  });

  it("are started under the count of stops the page had, so a start the host has queued, overtaken by a stop, starts nothing", async () => {
    const { runner, session } = await setupLite([getting]);
    let poll = () => {};
    // As Tauri queues the start, and runs the stop at once: the start is first looked at only now.
    runner.toolsQueued = new Promise<void>((r) => {
      poll = r;
    });
    const started = session.start(lite());
    await until(session, () => session.getState().tools?.state === "getting");
    const stopping = session.stop();
    await wait(20);
    poll();
    await stopping;
    await started;
    // The start carried the count it began under, from before the stop.
    expect(runner.toolsSince).toEqual([0]);
    expect(runner.toolsGoing).toBe(false);
    expect(runner.requests).toEqual([]);
  });

  it("trying again is being started from its first moment: a run asked meanwhile starts nothing", async () => {
    const { runner, session } = await setupLite([
      { state: "failed", details: "npm error" } as never,
    ]);
    await session.start(lite());
    expect(session.getState().tools?.state).toBe("failed");
    await wait(50);
    if (runner.lite) runner.lite.tools = [{ state: "ready" }];
    let open = () => {};
    runner.statusAfter = new Promise<void>((r) => {
      open = r;
    });
    // Try again for paper-plane, and while its status is looked for, a run of quick-card.
    session.toolsAgain();
    expect(session.getState().starting).toBe(true);
    await session.start({ ...lite(), flowId: "quick-card", workflow: "quick-card" });
    open();
    await until(session, () => runner.requests.length === 1);
    await wait(100);
    expect(runner.requests.map((r) => (r.source === "lite" ? r.workflow : ""))).toEqual([
      "paper-plane",
    ]);
  });

  it("trying again can be cancelled while its status is looked for, and then nothing runs", async () => {
    const { runner, session } = await setupLite([
      { state: "failed", details: "npm error" } as never,
    ]);
    await session.start(lite());
    await wait(50);
    if (runner.lite) runner.lite.tools = [{ state: "ready" }];
    let open = () => {};
    runner.statusAfter = new Promise<void>((r) => {
      open = r;
    });
    session.toolsAgain();
    expect(session.getState().starting).toBe(true);
    session.order("abort");
    await until(session, () => !session.getState().starting);
    open();
    await wait(100);
    expect(runner.requests).toEqual([]);
    // A new start goes, with the status as it is now.
    runner.statusAfter = null;
    await session.start({ ...lite(), flowId: "quick-card", workflow: "quick-card" });
    expect(runner.requests.map((r) => (r.source === "lite" ? r.workflow : ""))).toEqual([
      "quick-card",
    ]);
  });

  it("once they could not be got, tries again what the release the flows name now needs", async () => {
    const { runner, session } = await setupLite([
      { state: "failed", details: "npm error" } as never,
    ]);
    await session.start(lite());
    expect(session.getState().tools?.state).toBe("failed");
    expect(runner.toolsAsked).toBe(1);
    // Meanwhile the flows name a release that brings its own wrangler: nothing to get first.
    if (runner.lite) runner.lite.status = liteReady();
    session.toolsAgain();
    await until(session, () => runner.requests.length === 1);
    expect(runner.toolsAsked).toBe(1);
    expect(session.getState().tools).toBeNull();
  });
});

describe("the release the flows name, downloaded without asking", () => {
  const offer = (asset: number) => ({
    repository: "sample-org/lite",
    commit: `${asset}`.repeat(40).slice(0, 40),
    asset,
    size: 70_000_000 + asset,
  });
  const missing = (get: ReturnType<typeof offer>): RunnerStatus => ({
    state: "missing",
    why: "This version's runner is downloaded once, then kept on this computer.",
    from: "release",
    needs: [],
    get,
  });

  it("is the one the flows name now, also when they changed while another came", async () => {
    const runner = new MemoryRunner();
    const [a, b] = [offer(1), offer(2)];
    runner.lite = { status: missing(a), play: null, holdGet: true, downloads: [0] };
    const session = new RunSession(runner);
    await session.look("lite", "/m/lite");
    await until(session, () => session.getState().gettingRunner !== null);
    // The flows now name another release, while the first still comes.
    runner.lite.status = missing(b);
    await session.look("lite");
    runner.lite.holdGet = false;
    await until(session, () => session.statusOf("lite")?.state === "ready");
    expect(runner.got.map((g) => g.get.asset)).toEqual([1, 2]);
    expect(session.getState().gettingRunner).toBeNull();
  });
});
