import { describe, expect, it } from "vitest";
import { verdictOf } from "../src/index.ts";

describe("what an outcome says of a step", () => {
  it.each([
    ["pass", "good"],
    ["found", "good"],
    ["unchanged", "good"],
    [undefined, "good"],
    ["fail", "bad"],
    ["failed", "bad"],
    ["Failed", "bad"],
    ["blocked", "bad"],
    ["checks_failed", "bad"],
    ["exhausted", "bad"],
    ["denied", "bad"],
    ["rejected", "bad"],
    ["Expired", "bad"],
    ["needs_approval", "open"],
    ["NeedsRevision", "open"],
    ["revise", "open"],
    ["review_approval_unknown", "open"],
  ])("%s is %s", (outcome, says) => {
    expect(verdictOf(outcome)).toBe(says);
  });
});
