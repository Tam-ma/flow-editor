import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  compareRuns,
  parseLine,
  parseStream,
  reduceRun,
  type StandIns,
  standInsText,
  startRun,
} from "../src/index.ts";
import { type SimulatedOptions, simulateRun } from "../src/simulated.ts";

const fixture = (name: string) =>
  fileURLToPath(new URL(`../../source-desktop/fixtures/flows/${name}.json`, import.meta.url));
const review = readFileSync(fixture("sample.review/1.2.0"), "utf8");
const list = readFileSync(fixture("sample.repos.list/1.0.0"), "utf8");

/** Runs it, answering each pause with the next order; the lines, the state and the code. */
async function run(
  definition: string,
  opts: Partial<SimulatedOptions> = {},
  answers: string[] = [],
) {
  const lines: string[] = [];
  const left = [...answers];
  const sim = simulateRun({
    mode: "dry-run",
    definition,
    ...opts,
    emit(line) {
      lines.push(line);
      if (JSON.parse(line).type === "stage.paused") sim.order(left.shift() ?? "resume");
    },
  });
  const code = await sim.done;
  const state = reduceRun(startRun("desktop"), [
    ...parseStream("desktop", lines.join("\n")),
    { kind: "exit", code },
  ]);
  return { lines, state, code };
}

const trail = (s: Awaited<ReturnType<typeof run>>["state"]) =>
  s.stages.map((x) => `${x.stage}=${x.outcome ?? x.status}`);

describe("the simulated runner", () => {
  it("says on every line that it is simulated", async () => {
    const { lines } = await run(review);
    expect(lines.length).toBeGreaterThan(10);
    for (const l of lines) {
      expect(JSON.parse(l)).toMatchObject({
        schema: "flow-editor.simulated-run.v1",
        simulated: true,
      });
      expect(parseLine("desktop", l)).toMatchObject({ kind: "event", event: { known: true } });
    }
  });

  it("goes through the flow: the branch's condition, the loop, the gate, the end", async () => {
    const { state, code } = await run(review);
    expect(trail(state)).toEqual([
      "scan=found",
      "any=case 1",
      "listing=finished",
      "note=recorded",
      "again=again",
      "share=changed",
      "again=again",
      "share=unchanged",
      "again=done",
      "settle=elapsed",
      "ask=approved",
      "approved=approved",
    ]);
    expect(state).toMatchObject({
      status: "finished",
      outcome: "approved",
      simulated: true,
      flowId: "sample.review",
      flowVersion: "1.2.0",
    });
    expect(code).toBe(0);
  });

  it("ends a plain list of steps with its last outcome", async () => {
    const { state } = await run(list);
    expect(trail(state)).toEqual(["scan=found", "note=recorded", "share=changed"]);
    expect(state.outcome).toBe("changed");
  });

  it("names the engine's events as Desktop does, with both spellings of the project", async () => {
    const { lines } = await run(list);
    const nested = lines.map((l) => JSON.parse(l)).filter((e) => e.type === "engine.event");
    expect(nested.map((e) => e.event.type)).toEqual([
      "PROJECT.REPOS.FOUND",
      "PROJECT.REPOS.RECORDED",
    ]);
    expect(nested[0].event).toMatchObject({
      flowId: "sample.repos.list",
      flowVersion: "1.0.0",
      projectId: "simulated",
      project_id: "simulated",
    });
  });

  it("pauses at a breakpoint, steps, and resumes", async () => {
    const { lines, state } = await run(review, { breakpoints: ["any"] }, ["step", "resume"]);
    const paused = lines.map((l) => JSON.parse(l)).filter((e) => e.type === "stage.paused");
    expect(paused.map((e) => [e.stage, e.reason])).toEqual([
      ["any", "breakpoint"],
      ["listing", "step"],
    ]);
    expect(state.status).toBe("finished");
  });

  it("new breakpoints at a pause replace the old and keep it paused", async () => {
    const lines: string[] = [];
    const sim = simulateRun({
      mode: "sandbox",
      definition: list,
      breakpoints: ["scan"],
      emit(line) {
        lines.push(line);
        const e = JSON.parse(line);
        if (e.type !== "stage.paused") return;
        if (e.stage === "scan") sim.order("breakpoints share");
        sim.order("resume");
      },
    });
    await sim.done;
    expect(
      lines
        .map((l) => JSON.parse(l))
        .filter((e) => e.type === "stage.paused")
        .map((e) => e.stage),
    ).toEqual(["scan", "share"]);
  });

  it("an abort at a pause: the paused step did not run", async () => {
    const { state, code } = await run(review, { breakpoints: ["note"] }, ["abort"]);
    expect(state.status).toBe("aborted");
    expect(state.stages.at(-1)).toMatchObject({ stage: "note", status: "not-run" });
    expect(code).toBe(4);
  });

  it("is aborted when its input ends at a pause", async () => {
    const lines: string[] = [];
    const sim = simulateRun({
      mode: "dry-run",
      definition: list,
      step: true,
      emit: (l) => {
        lines.push(l);
        if (JSON.parse(l).type === "stage.paused") sim.inputEnded();
      },
    });
    expect(await sim.done).toBe(4);
    expect(JSON.parse(lines.at(-1) as string)).toMatchObject({ status: "aborted" });
  });

  it("a pause ordered while it runs comes before the next stage", async () => {
    const seen: string[] = [];
    const sim = simulateRun({
      mode: "dry-run",
      definition: list,
      emit(line) {
        const e = JSON.parse(line);
        if (e.type === "run.started") sim.order("pause");
        if (e.type === "stage.paused") {
          seen.push(e.stage);
          sim.order("resume");
        }
      },
    });
    await sim.done;
    expect(seen).toEqual(["scan"]);
  });

  it("refuses a definition that needs a newer engine", async () => {
    const { state, code } = await run(review, { engine: 1 });
    expect(state.status).toBe("refused");
    expect(state.why).toContain(">=2");
    expect(state.stages).toEqual([]);
    expect(code).toBe(3);
  });

  it("refuses a definition that does not load, as Desktop names it", async () => {
    const { lines, state, code } = await run(
      '{"id":"sample.broken","version":"1.0.0","stages":[]}',
    );
    expect(JSON.parse(lines[0] as string)).toMatchObject({
      type: "engine.event",
      event: {
        type: "SHARED_FLOW.DEFINITION.DISABLED",
        flowId: "sample.broken",
        flowVersion: "1.0.0",
      },
    });
    expect(state.status).toBe("refused");
    expect(state.why).toContain("WORKFLOW.SHARED_FLOW.DISABLED");
    expect(code).toBe(2);
  });

  it("stops a flow that never ends", async () => {
    const round = JSON.stringify({
      format: 2,
      id: "sample.round",
      version: "1.0.0",
      stages: [{ kind: "wait", stage_id: "a", timeout_ms: 1, next: "a" }],
    });
    const { state, code } = await run(round);
    expect(state.status).toBe("failed");
    expect(code).toBe(4);
  });

  it("runs each branch of a parallel to the join", async () => {
    const wait = (stage_id: string, next: string) => ({
      kind: "wait",
      stage_id,
      timeout_ms: 1,
      next,
    });
    const fork = JSON.stringify({
      format: 2,
      id: "sample.fork",
      version: "1.0.0",
      stages: [
        { kind: "parallel", stage_id: "both", branches: ["a", "b"], join: "meet" },
        wait("a", "meet"),
        wait("b", "meet"),
        { kind: "join", stage_id: "meet", mode: "all", next: "end" },
      ],
    });
    expect((await run(fork)).state.stages.map((x) => x.stage)).toEqual(["both", "a", "b", "meet"]);
  });
});

describe("stand-in results in the simulated runner", () => {
  const given = (standIns: StandIns) => ({ standIns: standInsText("sample.review", standIns) });

  it("say how a step ends, on every visit", async () => {
    const { state } = await run(
      review,
      given(new Map([["scan", { every: { outcome: "failed" } }]])),
    );
    expect(trail(state)).toEqual(["scan=failed", "rejected=rejected"]);
    expect(state.stages[0]?.from).toBe("scripted");
    expect(state.unused).toEqual([]);
  });

  it("go visit by visit, then the normal result returns", async () => {
    const visits = [{}, { outcome: "changed" }];
    const { state } = await run(review, given(new Map([["share", { visits }]])));
    expect(trail(state).filter((t) => t.startsWith("share"))).toEqual([
      "share=changed",
      "share=changed",
      "share=unchanged",
    ]);
    const froms = state.stages.filter((s) => s.stage === "share").map((s) => s.from);
    expect(froms).toEqual([undefined, "scripted", undefined]);
  });

  it("merge into the normal outputs, and null takes one away", async () => {
    const none = await run(
      review,
      given(new Map([["scan", { every: { outputs: { count: 0, seen: 4 } } }]])),
    );
    expect(none.state.stages[0]?.outputs).toEqual({ count: 0, seen: 4 });
    expect(none.state.outcome).toBe("rejected");
    const gone = await run(
      review,
      given(new Map([["scan", { every: { outputs: { count: null } } }]])),
    );
    expect(gone.state.stages[0]?.outputs).toEqual({});
  });

  it("answer for the person, and those for a flow by name win", async () => {
    const { state } = await run(
      review,
      given(
        new Map([
          ["ask", { every: { choice: "approved" } }],
          ["sample.review/ask", { every: { choice: "rejected", answer: "no" } }],
        ]),
      ),
    );
    expect(state.outcome).toBe("rejected");
    expect(state.unused).toEqual(["ask"]);
  });

  it("that cannot be are refused", async () => {
    for (const bad of [
      new Map([["scan", { every: { outcome: "exploded" } }]]),
      new Map([["ask", { every: { choice: "perhaps" } }]]),
      new Map([["any", { every: { outcome: "else" } }]]),
    ] as StandIns[]) {
      const { state, code } = await run(review, given(bad));
      expect(state.status).toBe("refused");
      expect(code).toBe(2);
    }
    expect((await run(review, { standIns: "{" })).code).toBe(2);
  });

  it("a step with no declared result says so, unless it has a stand-in", async () => {
    const plain = await run(review);
    expect(plain.state.undeclared).toEqual(["listing"]);
    const told = await run(review, given(new Map([["listing", { every: { outputs: { n: 1 } } }]])));
    expect(told.state.undeclared).toEqual([]);
  });
});

describe("a simulated replay", () => {
  const recorded = async () => (await run(review)).lines.join("\n");

  it("of the same flow finds no difference", async () => {
    const recording = await recorded();
    const { state, code } = await run(review, { mode: "replay", recording });
    expect(code).toBe(0);
    const a = reduceRun(startRun("desktop"), parseStream("desktop", recording));
    expect(compareRuns(a, state, { recording: true }).differences).toBe(0);
  });

  it("of a changed flow reports where it goes another way", async () => {
    const recording = await recorded();
    const changed = review.replace("count > 0", "count > 5");
    const { state, code } = await run(changed, { mode: "replay", recording });
    expect(code).toBe(1);
    expect(trail(state)).toEqual(["scan=found", "any=else", "rejected=rejected"]);
    const a = reduceRun(startRun("desktop"), parseStream("desktop", recording));
    const d = compareRuns(a, state, { recording: true });
    expect(d.stages.find((s) => s.stage === "any")).toMatchObject({
      kind: "outcome",
      a: "case 1",
      b: "else",
    });
    expect(d.run).toMatchObject({ kind: "outcome", a: "approved", b: "rejected" });
  });

  it("refuses a recording with no run in it", async () => {
    const { state, code } = await run(review, { mode: "replay", recording: "oops" });
    expect(code).toBe(2);
    expect(state.status).toBe("refused");
  });
});

describe("the simulated runner as a program", () => {
  const bin = fileURLToPath(new URL("../bin/simulated-runner.ts", import.meta.url));

  /** Runs it with node; each line it writes may be answered on its stdin. */
  function program(args: string[], answer: (event: Record<string, unknown>) => string | null) {
    const child = spawn(process.execPath, [bin, ...args], { stdio: ["pipe", "pipe", "pipe"] });
    const events: Record<string, unknown>[] = [];
    let rest = "";
    let err = "";
    child.stderr.on("data", (d) => {
      err += d;
    });
    child.stdout.on("data", (d) => {
      rest += d;
      const lines = rest.split("\n");
      rest = lines.pop() ?? "";
      for (const l of lines) {
        const e = JSON.parse(l);
        events.push(e);
        const a = answer(e);
        if (a !== null) child.stdin.write(`${a}\n`);
      }
    });
    return new Promise<{ code: number | null; events: typeof events; err: string }>((resolve) =>
      child.on("close", (code) => resolve({ code, events, err })),
    );
  }

  it("takes the runner's arguments and its orders on stdin", async () => {
    const dir = mkdtempSync(join(tmpdir(), "flow-editor-sim-"));
    const stubs = join(dir, "stand-ins.json");
    writeFileSync(
      stubs,
      standInsText("sample.review", new Map([["ask", { every: { choice: "rejected" } }]])),
    );
    const r = await program(
      [
        "flow",
        "dry-run",
        "--definition",
        fixture("sample.review/1.2.0"),
        "--project",
        tmpdir(),
        "--engine",
        "2",
        "--break=note",
        "--stubs",
        stubs,
      ],
      (e) => (e.type === "stage.paused" ? "resume" : null),
    );
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
    expect(r.events.filter((e) => e.type === "stage.paused").map((e) => e.stage)).toEqual(["note"]);
    expect(r.events.at(-1)).toMatchObject({ type: "run.finished", outcome: "rejected" });
    rmSync(dir, { recursive: true });
  }, 30_000);

  it("replays a file, and answers bad arguments with code 2", async () => {
    const dir = mkdtempSync(join(tmpdir(), "flow-editor-sim-"));
    try {
      const events = join(dir, "run.jsonl");
      writeFileSync(events, (await run(list)).lines.join("\n"));
      const [replay, bad] = await Promise.all([
        program(
          [
            "flow",
            "replay",
            "--definition",
            fixture("sample.repos.list/1.0.0"),
            "--events",
            events,
          ],
          () => null,
        ),
        program(["flow", "replay", "--nope"], () => null),
      ]);
      expect(replay.code).toBe(0);
      expect(replay.events.at(-1)).toMatchObject({ type: "replay.summary", differences: 0 });
      expect(bad.code).toBe(2);
      expect(bad.err).toContain("--nope");
    } finally {
      rmSync(dir, { recursive: true });
    }
  }, 30_000);
});
