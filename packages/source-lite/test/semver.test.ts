import { parseVersion } from "@flow-editor/core";
import { describe, expect, it } from "vitest";
import {
  bumpFrom,
  compareLiteVersions,
  type LiteVersion,
  liteSatisfies,
  parseLiteRange,
  parseLiteVersion,
} from "../src/index.ts";

const v = (s: string) => parseLiteVersion(s) as LiteVersion;

describe("Lite versions (tamma-brain semver)", () => {
  it("reads SemVer releases and pre-releases", () => {
    expect(v("1.2.3")).toEqual({ major: 1n, minor: 2n, patch: 3n, pre: "" });
    expect(v("3.0.0-rc1").pre).toBe("rc1");
    expect(v("3.0.0-rc.1-x").pre).toBe("rc.1-x");
    for (const bad of [
      "1.2",
      "1.2.3.4",
      "01.2.3",
      "1.2.x",
      "",
      "1.2.3-",
      "v1.2.3",
      "1.2.3+b",
      "1.0.0-rc..1",
      "1.0.0-rc.",
      "1.0.0-.rc",
      "1.0.0-rc.01",
      "1.0.0-r_c",
    ]) {
      expect(parseLiteVersion(bad), bad).toBeNull();
    }
  });

  it("while Desktop still refuses pre-releases", () => {
    expect(parseVersion("3.0.0-rc.1")).toBeNull();
    expect(parseVersion("3.0.0")).not.toBeNull();
  });

  it("orders by SemVer precedence", () => {
    const lt = (a: string, b: string) => expect(compareLiteVersions(v(a), v(b))).toBe(-1);
    lt("2.0.0-rc1", "2.0.0");
    lt("1.0.0-rc.2", "1.0.0-rc.10");
    lt("1.0.0-alpha", "1.0.0-alpha.1");
    lt("1.0.0-alpha.1", "1.0.0-alpha.beta");
    lt("1.0.0-1", "1.0.0-alpha");
    lt("1.9.9", "1.10.0");
    expect(compareLiteVersions(v("1.2.3"), v("1.2.3"))).toBe(0);
  });

  it("names the bump between two versions", () => {
    expect(bumpFrom(v("1.1.0"), v("1.1.1"))).toBe("patch");
    expect(bumpFrom(v("1.1.0"), v("1.2.0-rc.1"))).toBe("minor");
    expect(bumpFrom(v("1.1.0"), v("2.0.0"))).toBe("major");
    expect(bumpFrom(v("2.0.0-rc.1"), v("2.0.0"))).toBe("none");
    expect(bumpFrom(v("1.1.0"), v("1.1.0"))).toBeNull();
    expect(bumpFrom(v("1.1.0"), v("1.0.9"))).toBeNull();
  });

  it("reads the ranges spawns pin, and only those", () => {
    for (const ok of ["^1.2", "^1", "^1.2.3", "~1.2", "~1", "=1.2.3", "1.2.3", " ^1.2 "]) {
      expect(parseLiteRange(ok), ok).not.toBeNull();
    }
    for (const bad of [">=1.0.0", "1.x", "^1.2.3.4", "^01", "*", "", "^", "1.2"]) {
      expect(parseLiteRange(bad), bad).toBeNull();
    }
  });

  it("matches versions to ranges as tamma-brain does", () => {
    expect(liteSatisfies("1.4.0", "^1.2")).toBe(true);
    expect(liteSatisfies("2.0.0", "^1.2")).toBe(false);
    expect(liteSatisfies("1.1.9", "^1.2")).toBe(false);
    expect(liteSatisfies("0.2.5", "^0.2")).toBe(true);
    expect(liteSatisfies("0.3.0", "^0.2")).toBe(false);
    expect(liteSatisfies("0.0.3", "^0.0.3")).toBe(true);
    expect(liteSatisfies("0.0.4", "^0.0.3")).toBe(false);
    expect(liteSatisfies("1.2.9", "~1.2")).toBe(true);
    expect(liteSatisfies("1.3.0", "~1.2")).toBe(false);
    expect(liteSatisfies("1.9.0", "~1")).toBe(true);
    expect(liteSatisfies("1.2.3", "=1.2.3")).toBe(true);
    expect(liteSatisfies("1.2.4", "1.2.3")).toBe(false);
    // A pre-release satisfies only an exact range.
    expect(liteSatisfies("1.3.0-rc.1", "^1.2")).toBe(false);
    expect(liteSatisfies("1.3.0-rc.1", "=1.3.0-rc.1")).toBe(true);
  });
});
