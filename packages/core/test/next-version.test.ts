import { describe, expect, it } from "vitest";
import { bumpsEnough, nextVersion } from "../src/index.ts";

describe("the next version of a flow", () => {
  it("is the smallest its change allows", () => {
    expect(nextVersion("1.2.3", "patch", ["1.2.3"])).toBe("1.2.4");
    expect(nextVersion("1.2.3", "minor", ["1.2.3"])).toBe("1.3.0");
    expect(nextVersion("1.2.3", "major", ["1.2.3"])).toBe("2.0.0");
    // A rollback changes nothing, and is a version of its own all the same.
    expect(nextVersion("1.2.3", "none", ["1.2.3"])).toBe("1.2.4");
  });

  it("is above every version there is", () => {
    expect(nextVersion("1.2.3", "patch", ["1.2.3", "1.10.0", "1.9.0"])).toBe("1.10.1");
    expect(nextVersion("1.2.3", "major", ["1.10.0"])).toBe("2.0.0");
    expect(nextVersion("1.2.3", "patch", ["draft"])).toBe("1.2.4");
  });

  it("goes one further when a number is at its largest", () => {
    expect(nextVersion("1.0.4294967295", "patch", [])).toBe("1.1.0");
    expect(nextVersion("1.4294967295.4294967295", "patch", [])).toBe("2.0.0");
    expect(nextVersion("1.0.0", "patch", ["1.0.4294967295"])).toBe("1.1.0");
    expect(nextVersion("4294967295.4294967295.4294967295", "patch", [])).toBeNull();
    expect(bumpsEnough("1.0.4294967295", "1.1.0", "patch")).toBe(true);
  });

  it("says whether a version is a large enough bump", () => {
    expect(bumpsEnough("1.2.3", "1.2.4", "patch")).toBe(true);
    expect(bumpsEnough("1.2.3", "1.2.4", "minor")).toBe(false);
    expect(bumpsEnough("1.2.3", "2.0.0", "minor")).toBe(true);
    expect(bumpsEnough("1.2.3", "1.2.3", "none")).toBe(true);
    expect(bumpsEnough("1.2.3", "x", "patch")).toBe(false);
  });
});
