/** Names are read by a scanner that does not go back: long and hostile names take no time. */
import { describe, expect, it } from "vitest";
import { timeIn, timeTitle, titleOf, wordsOf } from "../src/index.ts";

/** The pattern the words were read with before, for names short enough for it. */
const BEFORE = /[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/g;

describe("the words of a name", () => {
  it.each([
    "maxSteps",
    "max_steps",
    "stateJson",
    "HTTPServer",
    "run_ttl_ms",
    "waitSeconds",
    "ABCdef",
    "x2y",
    "A",
    "aB",
    "already_PLAIN",
    "--__--",
    "",
    "MaxIOWait99Ms",
  ])("of %j are those the pattern found", (name) => {
    expect(wordsOf(name)).toEqual(name.match(BEFORE) ?? []);
  });

  it("make the same titles", () => {
    expect(titleOf("maxSteps")).toBe("Max steps");
    expect(titleOf("stateJson")).toBe("State");
    expect(timeTitle("run_ttl_ms")).toBe("Run time limit");
    expect(timeTitle("waitSeconds")).toBe("Wait");
    expect(timeTitle("Wait (seconds)")).toBe("Wait");
    expect(timeTitle("Wait\t (ms)")).toBe("Wait");
    expect(timeTitle("within_secs")).toBe("Within");
    expect(timeIn("delayMs")).toBe("ms");
    expect(timeIn("Ms")).toBeUndefined();
    expect(timeIn("within_secs")).toBe("s");
  });

  it.each([
    ["many A's", "A".repeat(200_000)],
    ["many A's then a small letter", `${"A".repeat(200_000)}a`],
    ["many tabs", "\t".repeat(200_000)],
    ["many tabs before a bracket", `${"\t".repeat(200_000)}(x`],
    ["many tabs before a unit", `x${"\t".repeat(200_000)}(ms)`],
    ["a long time name", `${"a_".repeat(100_000)}ttl_ms`],
  ])("are read at once in a name of %s", (_, name) => {
    const start = performance.now();
    titleOf(name);
    timeTitle(name);
    timeIn(name);
    wordsOf(name);
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it("leave a name too long to be a name as it is", () => {
    const long = "A".repeat(200_000);
    expect(titleOf(long)).toBe(long);
    expect(timeTitle(long)).toBe(long);
  });
});
