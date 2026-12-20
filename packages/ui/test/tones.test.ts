import { describe, expect, it } from "vitest";
import { type Tone, toneOf, toneOfEdge } from "../src/tones.ts";

const on = (label: string) => toneOf({ kind: "on", label });

describe("what a route means", () => {
  it.each<[Tone, string[]]>([
    ["go", ["pass", "approved", "next", "done", "Passed", "responded"]],
    ["stop", ["fail", "failed", "denied", "rejected", "budget_denied"]],
    ["again", ["retry", "revise", "revised", "NeedsRevision"]],
    ["limit", ["exhausted", "timeout", "timed_out", "timed-out", "depth_limit", "expired"]],
    ["way", ["found", "changed", "not_approved", "unknown", ""]],
  ])("is %s by the words of its outcome, the same for every source", (tone, names) => {
    for (const n of names) {
      expect(on(n), n).toBe(tone);
    }
  });

  it("is known from the kind where that says it", () => {
    const kinds = ["next", "approved", "rejected", "timeout", "case", "else", "body"] as const;
    expect(kinds.map((kind) => toneOf({ kind }))).toEqual([
      "go",
      "go",
      "stop",
      "limit",
      "way",
      "way",
      "way",
    ]);
    // The condition of a case is no outcome, whatever words it has.
    expect(toneOf({ kind: "case", label: "steps.a.outcome == failed" })).toBe("way");
  });

  it("is doing it again when it goes back to its own step", () => {
    expect(toneOfEdge({ kind: "on", label: "fail", from: "a", to: "a" })).toBe("again");
    expect(toneOfEdge({ kind: "on", label: "fail", from: "a", to: "b" })).toBe("stop");
  });
});
