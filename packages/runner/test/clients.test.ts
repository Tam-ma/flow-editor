import { describe, expect, it } from "vitest";
import { clientOf, readRecording, sourceOfLine } from "../src/index.ts";
import { brain, desktop, lite } from "./lines.ts";

describe("each source's runner", () => {
  it("knows its own lines, and not another's", () => {
    expect(sourceOfLine(JSON.parse(desktop("run.started")))).toBe("desktop");
    expect(sourceOfLine(JSON.parse(lite("run.started")))).toBe("lite");
    expect(sourceOfLine(JSON.parse(brain("run.started")))).toBe("brain");
    expect(sourceOfLine({ type: "run.started" })).toBeNull();
  });

  it("names a flow its own way: Lite's by its pack and its playbook", () => {
    expect(clientOf("desktop").flowId("sample.review")).toBe("sample.review");
    expect(clientOf("lite").flowId("sample_pack", "greet")).toBe("sample_pack/greet");
  });
});

describe("a recording that is read", () => {
  it("of another source is refused, and says whose it is", async () => {
    await expect(readRecording("desktop", lite("run.started"))).rejects.toThrow("Lite");
    await expect(readRecording("desktop", '{"a":1}\nhello')).rejects.toThrow("no recorded run");
  });

  it("gives way to the window, and says how far it is", async () => {
    const text = Array.from({ length: 30_000 }, (_, i) =>
      desktop(i % 2 ? "stage.finished" : "stage.started", { stageId: "a", outcome: "ok" }),
    ).join("\n");
    const far: number[] = [];
    let turns = 0;
    const tick = setInterval(() => turns++, 0);
    const s = await readRecording("desktop", text, { onProgress: (p) => far.push(p) });
    clearInterval(tick);
    expect(s.stages).toHaveLength(15_000);
    expect(turns).toBeGreaterThan(1);
    expect(far.at(-1)).toBe(1);
    expect(far.length).toBeGreaterThan(2);
  });

  it("stops when it is no longer wanted, and is not read past a size", async () => {
    const stop = new AbortController();
    const text = `${desktop("run.started")}\n`.repeat(20_000);
    const reading = readRecording("desktop", text, {
      signal: stop.signal,
      onProgress: () => stop.abort(),
    });
    await expect(reading).rejects.toThrow();
    await expect(readRecording("desktop", text, { limit: 100 })).rejects.toThrow("too large");
  });
});
