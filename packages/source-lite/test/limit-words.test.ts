import { LIMIT_SENTENCE, rawWords } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import { liteCatalog, pinnedContract, validatePack } from "../src/index.ts";
import { changed, text } from "./helpers.ts";

const catalog = liteCatalog(pinnedContract);
const problems = (change: Parameters<typeof changed>[1]) =>
  validatePack(text(changed("1.1.1", change)), { catalog }).filter((i) => i.severity !== "info");

describe("a limit problem", () => {
  it("names the fields by their titles, and gives times in their units", () => {
    const messages = problems((p) => {
      const limits = p.workflows[0]?.limits as Record<string, number>;
      limits.run_ttl_ms = 7_200_000;
      limits.wait_ttl_ms = 259_200_000;
    }).map((i) => i.message);
    expect(messages).toContain("Wait time limit is 3 days. The most the app allows is 2 days.");
    expect(messages).toContain(
      "Wait time limit is 3 days. The most it can be is the run time limit, 2 hours.",
    );
  });

  it("shows no name of the file's own and no milliseconds, whatever is too much", () => {
    const found = problems((p) => {
      const w = p.workflows[0] as unknown as Record<string, unknown>;
      const limits = w.limits as Record<string, number>;
      limits.run_ttl_ms = 30_000;
      limits.step_ttl_ms = 5000;
      limits.suspension_ttl_ms = 1_500;
      limits.max_total_steps = 70_000;
      w.min_protocol = 3;
      const gates = w.gates as Record<string, Record<string, number>>;
      (gates.plan as Record<string, number>).revise_at = 0.9;
      (gates.gate as Record<string, number>).pass_at = 1.5;
      (gates.autonomy as Record<string, number>).guided = 2;
      const stages = w.stages as Record<string, unknown>[];
      (stages[0] as Record<string, unknown>).max_retries = 11;
      const calls = (stages[2] as { exact_calls: Record<string, unknown>[] }).exact_calls;
      (calls[0] as Record<string, unknown>).max_turns = 600;
    });
    expect(found.length).toBeGreaterThanOrEqual(10);
    for (const i of found) expect(rawWords(i.message), i.message).toEqual([]);
    // Each says where, the field and its value, then the limit.
    const limits = found.filter((i) => i.code === "loosened-floor");
    expect(limits.length).toBeGreaterThanOrEqual(8);
    for (const i of limits) expect(i.message).toMatch(LIMIT_SENTENCE);
    expect(found.map((i) => i.message)).toContain(
      "Step measure: Max retries is 11. The most the app allows is 10.",
    );
  });
});
