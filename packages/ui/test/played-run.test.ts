import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Order, RunRequest } from "@flow-editor/runner";
import { describe, expect, it } from "vitest";
import { liteReady, MemoryRunner } from "../src/run/memoryRunner.ts";

const recorded = (name: string) =>
  readFileSync(
    fileURLToPath(new URL(`../../runner/fixtures/lite/${name}.jsonl`, import.meta.url)),
    "utf8",
  );

const begin = async (name: string, request: Partial<RunRequest>) => {
  const runner = new MemoryRunner();
  runner.lite = { status: liteReady(), play: { text: recorded(name), code: 0 } };
  const run = await runner.reserveRun();
  await runner.startRun(run, {
    source: "lite",
    workflow: "paper-plane",
    mode: "dry-run",
    definition: "{}",
    breakpoints: [],
    step: false,
    ...request,
  } as RunRequest);
  return { runner, run };
};
const receipts = (stages: object, waits: object) =>
  JSON.stringify({ schema: "tamma.flow-receipts.v1", stages, waits });
const asked = receipts(
  { fly: [{ outcome: "fail" }], show: [{ outcome: "needs_approval" }] },
  { show: [{ choice: "deny", answer: "not yet" }], judge: [{ choice: "resume" }] },
);

describe("a recorded run played for a test", () => {
  it("is only played to one who asked for that run", async () => {
    await expect(begin("paused-aborted", {})).rejects.toThrow("pauses before fold");
    await expect(begin("paused-aborted", { breakpoints: ["fold"] })).rejects.toThrow(
      "pauses before judge",
    );
    await expect(
      begin("paused-aborted", { breakpoints: ["fold", "judge", "mark"] }),
    ).rejects.toThrow("does not pause before mark");
    await expect(begin("dry-run", { step: true })).rejects.toThrow("does not pause");
    await expect(begin("dry-run", { mode: "sandbox" })).rejects.toThrow("a dry-run");
    await begin("paused-aborted", { breakpoints: ["fold", "judge"] });
    await begin("dry-run", {});
  });

  it("is only played with the results and answers it was made with", async () => {
    const sandbox = (standIns: string) => begin("sandbox", { mode: "sandbox", standIns });
    await sandbox(asked);
    for (const [other, why] of [
      [receipts({}, {}), "fly"],
      [asked.replace('"fail"', '"blocked"'), "fly"],
      [asked.replace('"deny"', '"approve"'), "show"],
      [asked.replace('"judge"', '"mark"'), "judge"],
    ] as const) {
      await expect(sandbox(other), other).rejects.toThrow(why);
    }
  });

  it("goes on only with the order it went on with", async () => {
    const { runner, run } = await begin("paused-aborted", { breakpoints: ["fold", "judge"] });
    const give = (type: "resume" | "step" | "abort") => runner.sendOrder(run, { type } as Order);
    const pause = async () => {
      for (;;) {
        const out = await runner.readRun(run);
        if (out.some((o) => o.kind === "line" && o.text.includes("stage.paused"))) return;
      }
    };
    await pause();
    await expect(give("resume")).rejects.toThrow("went on with step");
    await give("step");
    await pause();
    await expect(give("step")).rejects.toThrow("went on with resume");
    await give("resume");
    await pause();
    await expect(give("resume")).rejects.toThrow("went on with abort");
    await give("abort");
    expect(runner.orders).toEqual(["step", "resume", "abort"]);
  });
});
