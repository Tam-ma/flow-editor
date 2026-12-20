import { describe, expect, it } from "vitest";
import { TONES, type Tone, toneOf, toneOfEdge } from "../src/tones.ts";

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

  it("can be read as text on white, and has a colour of its own", () => {
    const light = (hex: string) => {
      const [r, g, b] = [1, 3, 5].map((i) => {
        const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
    };
    for (const [tone, hex] of Object.entries(TONES))
      expect(1.05 / (light(hex) + 0.05), tone).toBeGreaterThanOrEqual(4.5);
    expect(new Set(Object.values(TONES)).size).toBe(5);
  });
});
