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

/** Each of the runner's lines, changed. */
// biome-ignore lint/suspicious/noExplicitAny: a line as JSON
const changed = (text: string, change: (line: Record<string, any>) => void) =>
  text
    .trim()
    .split("\n")
    .map((l) => {
      const line = JSON.parse(l);
      change(line);
      return JSON.stringify(line);
    })
    .join("\n");

describe("a difference at a step that ran more than once", () => {
  const report = (only: string, outcome: string, seq: number, run = 0) =>
    JSON.stringify({
      schema: "tamma.flow-runner.v1",
      type: "replay.difference",
      run,
      only_in: only,
      seq,
      event: { kind: "stage.outcome", stage_id: "fly", outcome },
    });

  it("is at the visit its run and seq name, also when the first visit ended alike", async () => {
    // Recorded: fail, pass. Replayed: fail, blocked.
    const replay = changed(recorded("sandbox"), (l) => {
      if (l.type === "stage.finished" && l.stage_id === "fly" && l.visit === 2)
        l.outcome = "blocked";
    });
    const b = reduceRun(
      startRun("lite"),
      parseStream(
        "lite",
        [replay, report("recorded", "pass", 7), report("replayed", "blocked", 7)].join("\n"),
      ),
    );
    const d = compareRuns(await readRecording("lite", recorded("sandbox")), b, { recording: true });
    const fly = d.stages.filter((s) => s.stage === "fly");
    expect(fly.map((s) => [s.occurrence, s.kind, s.reported])).toEqual([
      [1, "same", undefined],
      [2, "outcome", ["only in the recorded run: pass", "only in the replayed run: blocked"]],
    ]);
  });

  it("in a child is at that child's, not at another's with the same steps", async () => {
    const of = (seq: number, run: number) => {
      const l = JSON.parse(report("replayed", "pass", seq, run));
      l.event.stage_id = "hold";
      return JSON.stringify(l);
    };
    const b = reduceRun(
      startRun("lite"),
      parseStream("lite", `${recorded("children").trim()}\n${of(2, 2)}`),
    );
    const a = await readRecording("lite", recorded("children"));
    const holds = compareRuns(a, b, { recording: true }).stages.filter((s) => s.stage === "hold");
    expect(holds.map((s) => s.reported)).toEqual([undefined, ["only in the replayed run: pass"]]);
  });

  it("that fits no visit is kept, and put at none", async () => {
    const b = reduceRun(
      startRun("lite"),
      parseStream("lite", `${recorded("sandbox").trim()}\n${report("replayed", "pass", 99)}`),
    );
    const d = compareRuns(b, b, { recording: true });
    expect(d.stages.every((s) => !s.reported)).toBe(true);
    expect(d.others).toEqual(["fly: only in the replayed run: pass"]);
  });
});

describe("a replay that did not run", () => {
  const error = JSON.stringify({
    schema: "tamma.flow-runner.v1",
    type: "error",
    code: "RUNNER.USAGE",
    message: "the arguments make no sense",
  });
  const refused = () => reduceRun(startRun("lite"), [...parseStream("lite", error), exit(2)]);

  it("is not the same as another that did not run either", () => {
    const d = compareRuns(refused(), refused());
    expect(d).toMatchObject({ differences: 0, run: { kind: "unknown" }, incomplete: true });
    expect(d.cannot).toEqual({ a: "it was not run", b: "it was not run" });
  });

  it("does not differ from its recording in every step", async () => {
    const d = compareRuns(await readRecording("lite", recorded("sandbox")), refused(), {
      recording: true,
    });
    expect(d).toMatchObject({ stages: [], differences: 0, run: { kind: "unknown" } });
    expect(d.cannot).toEqual({ b: "it was not run" });
  });

  it("nor can one be compared that ended in an error, however far it came", async () => {
    const lines = recorded("sandbox").trim().split("\n").slice(0, 12);
    const b = reduceRun(startRun("lite"), [
      ...parseStream("lite", [...lines, error].join("\n")),
      exit(2),
    ]);
    const d = compareRuns(await readRecording("lite", recorded("sandbox")), b, {
      recording: true,
    });
    expect(d.cannot).toEqual({ b: "it ended in an error" });
    expect(d).toMatchObject({ stages: [], differences: 0 });
  });
});

describe("a child's run id", () => {
  it("is new in every run, and no difference", () => {
    const again = changed(recorded("children"), (l) => {
      const other = (id: unknown) => (typeof id === "string" ? `again-${id}` : id);
      l.run_id = other(l.run_id);
      if (l.parent_run_id) l.parent_run_id = other(l.parent_run_id);
      for (const c of l.children ?? []) c.run_id = other(c.run_id);
    });
    const b = reduceRun(startRun("lite"), parseStream("lite", again));
    const d = compareRuns(after("children"), b);
    expect(d.differences).toBe(0);
    expect(d.stages.filter((s) => s.outputsDiffer)).toEqual([]);
    const ended = changed(again, (l) => {
      if (l.children) l.children[1].outcome = "failed";
    });
    const c = reduceRun(startRun("lite"), parseStream("lite", ended));
    const share = compareRuns(after("children"), c).stages.find((s) => s.stage === "share");
    expect(share?.outputsDiffer).toBe(true);
  });
});

describe("a recording made of the gateway's own events", () => {
  const events = (name: string) =>
    recorded(name)
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l))
      .filter((l) => l.type === "engine.event")
      .map((l) => l.event);
  const forms = (all: object[]): [string, string][] => [
    ["one for each line", all.map((e) => JSON.stringify(e)).join("\n")],
    ["an array", JSON.stringify(all, null, 2)],
    ["the gateway's answer", JSON.stringify({ run_id: "r", events: all })],
  ];

  it.each(forms(events("dry-run")))("is read as %s", async (_, text) => {
    const s = await readRecording("lite", text);
    expect(s).toMatchObject({
      flowId: "sample-pack/paper-plane",
      flowVersion: "1.1.1",
      status: "finished",
      outcome: "succeeded",
      routeOnly: true,
      malformed: 0,
    });
    expect(s.stages.map((x) => x.stage)).toEqual(after("dry-run").stages.map((x) => x.stage));
    // It says where the run went, and not how each step ended.
    expect(s.stages.every((x) => x.outcome === undefined)).toBe(true);
  });

  it("reads the runner's own lines in an array too, as the runner does", async () => {
    const lines = recorded("sandbox")
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    const s = await readRecording("lite", JSON.stringify(lines));
    expect(s.routeOnly).toBeUndefined();
    expect(s.stages.map((x) => x.outcome)).toEqual(after("sandbox").stages.map((x) => x.outcome));
  });

  it("is compared by the way the run went, and says that it has no more", async () => {
    const a = await readRecording("lite", JSON.stringify(events("sandbox")));
    expect(a.stages.map((x) => `${x.stage} ${x.occurrence}`)).toEqual(
      after("sandbox").stages.map((x) => `${x.stage} ${x.occurrence}`),
    );
    expect(a.stages.find((x) => x.stage === "show")?.wait?.choice).toBe("deny");
    const d = compareRuns(a, after("replay-same"), { recording: true });
    expect(d).toMatchObject({ differences: 0, incomplete: true, run: { kind: "same" } });
    expect(d.stages.every((s) => s.kind === "same" && s.a === "reached" && !s.outputsDiffer)).toBe(
      true,
    );
    expect(d.gaps.a.join()).toContain("not how each step ended");
  });

  it("a step only one of them reached is for the runner to report, not guessed", async () => {
    const a = await readRecording("lite", JSON.stringify(events("sandbox")));
    const d = compareRuns(a, after("replay-differs"), { recording: true });
    const of = (stage: string, occurrence: number) =>
      d.stages.find((s) => s.stage === stage && s.occurrence === occurrence)?.kind;
    expect([of("smooth", 1), of("fold", 2)]).toEqual(["unknown", "unknown"]);
    expect(d.others).toContain("only in the recorded run: fly → smooth");
  });

  it("only the visit the runner could not settle is unknown", async () => {
    const a = await readRecording("lite", JSON.stringify(events("sandbox")));
    // `fly` was left for `smooth` at 6, and for `judge` at 8.
    const end = JSON.stringify({
      schema: "tamma.flow-runner.v1",
      type: "replay.finished",
      recorded: { complete: true, receipts: false, unsure: [{ stage_id: "fly", seq: 8 }] },
    });
    const b = reduceRun(
      startRun("lite"),
      parseStream("lite", `${recorded("sandbox").trim()}\n${end}`),
    );
    const d = compareRuns(a, b, { recording: true });
    const fly = d.stages.filter((s) => s.stage === "fly");
    expect(fly.map((s) => s.kind)).toEqual(["same", "unknown"]);
  });

  it.each([
    ["the newest of a long run", (e: object[]) => [e[0], ...e.slice(3)], "whole history"],
    ["a later part", (e: object[]) => e.slice(1), "whole history"],
    [
      "of two versions",
      (e: object[]) => e.map((x, i) => (i ? { ...x, pack_version: "sample-pack@9.0.0" } : x)),
      "different flows or versions",
    ],
  ])("with %s is refused, as the runner does", async (_, change, why) => {
    const text = JSON.stringify(change(events("dry-run")));
    await expect(readRecording("lite", text)).rejects.toThrow(why);
  });
});

describe("a runner that ends with code 3 and writes nothing", () => {
  it("was aborted when it was asked to", () => {
    const s = reduceRun(startRun("lite"), [
      { kind: "order", order: "abort" },
      { kind: "sent", order: "abort", line: "abort" },
      exit(3),
    ]);
    expect(s.status).toBe("aborted");
  });

  it("was stopped before the run started when nobody asked, which is no result", () => {
    const s = reduceRun(startRun("lite"), [exit(3)]);
    expect(s).toMatchObject({
      status: "stopped",
      why: "the runner was stopped before the run started",
    });
    expect(compareRuns(after("sandbox"), s).cannot).toEqual({ b: "it was not run" });
  });
});
