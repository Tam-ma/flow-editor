import { describe, expect, it } from "vitest";
import { checkBound, type Floor, floorOn } from "../src/index.ts";

describe('a floor with numbers that mean "not set"', () => {
  const f: Floor = { param: "wait", min: 60, max: 100, unset: { below: 1 } };
  const code = (floor: Floor, value: unknown) => checkBound(floor, value, "/w", "wait")?.code;

  it("lets those through, and holds every other number to the bound", () => {
    expect(code(f, 0)).toBeUndefined();
    expect(code(f, -1)).toBeUndefined();
    expect(code(f, 60)).toBeUndefined();
    expect(code(f, 1)).toBe("loosened-floor");
    expect(code(f, 59)).toBe("loosened-floor");
    expect(code(f, 101)).toBe("loosened-floor");
    expect(code(f, "-1")).toBe("loosened-floor");
    expect(code({ param: "wait", min: 60 }, 0)).toBe("loosened-floor");
  });

  it("keeps that only when every floor on the parameter says so", () => {
    expect(floorOn([f, { param: "wait", max: 90 }], "wait")).toEqual({
      param: "wait",
      min: 60,
      max: 90,
    });
    expect(floorOn([f, { param: "wait", unset: { below: 0 } }], "wait")?.unset).toEqual({
      below: 0,
    });
  });
});
