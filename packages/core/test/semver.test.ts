import { describe, expect, it } from "vitest";
import {
  bumpVersion,
  compareVersions,
  maxSatisfying,
  parseVersion,
  satisfies,
} from "../src/index.ts";

describe("semver", () => {
  it("parses major.minor.patch only", () => {
    expect(parseVersion("1.2.3")).toEqual({ major: 1, minor: 2, patch: 3 });
    expect(parseVersion(4 as unknown as string)).toBeNull();
    expect(parseVersion("01.2.3")).toBeNull();
    expect(parseVersion("1.2")).toBeNull();
    expect(parseVersion("x")).toBeNull();
  });

  it("compares", () => {
    expect(compareVersions("1.2.3", "1.10.0")).toBeLessThan(0);
    expect(compareVersions("2.0.0", "1.99.99")).toBeGreaterThan(0);
    expect(compareVersions("1.0.0", "1.0.0")).toBe(0);
  });

  it("bumps", () => {
    expect(bumpVersion("1.2.3", "patch")).toBe("1.2.4");
    expect(bumpVersion("1.2.3", "minor")).toBe("1.3.0");
    expect(bumpVersion("1.2.3", "major")).toBe("2.0.0");
  });

  it.each([
    ["^1.2", "1.2.0", true],
    ["^1.2", "1.9.4", true],
    ["^1.2", "1.1.9", false],
    ["^1.2", "2.0.0", false],
    ["^0.3", "0.3.5", true],
    ["^0.3", "0.4.0", false],
    ["~1.2", "1.2.9", true],
    ["~1.2", "1.3.0", false],
    ["1.2.3", "1.2.3", true],
    ["1.x", "1.7.0", true],
    ["*", "9.0.0", true],
    [">=1.4.0", "1.4.0", true],
    [">=1.4.0", "1.3.9", false],
  ])("%s satisfied by %s is %s", (range, version, ok) => {
    expect(satisfies(version, range)).toBe(ok);
  });

  it("refuses ranges it cannot read", () => {
    expect(() => satisfies("1.0.0", "^banana")).toThrow();
  });

  it("finds the highest version in a range", () => {
    expect(maxSatisfying(["1.0.0", "1.4.2", "2.0.0"], "^1")).toBe("1.4.2");
    expect(maxSatisfying(["2.0.0"], "^1")).toBeNull();
  });
});
