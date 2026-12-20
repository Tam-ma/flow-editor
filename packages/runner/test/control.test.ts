import { describe, expect, it } from "vitest";
import { controlLine, exitMeaning } from "../src/index.ts";

describe("what is sent to the runner", () => {
  it("is one of the known lines", () => {
    expect(controlLine("desktop", { type: "resume" })).toBe("resume");
    expect(controlLine("desktop", { type: "step" })).toBe("step");
    expect(controlLine("desktop", { type: "abort" })).toBe("abort");
    expect(controlLine("desktop", { type: "breakpoints", stages: ["scan", "note"] })).toBe(
      "breakpoints scan note",
    );
    expect(controlLine("desktop", { type: "breakpoints", stages: [] })).toBe("breakpoints");
  });

  it("is written the way each runner reads it", () => {
    const c = { type: "breakpoints", stages: ["a", "book/b"] } as const;
    expect(controlLine("lite", c)).toBe("breakpoints a,book/b");
    expect(controlLine("brain", c)).toBe("breakpoints a book/b");
    expect(controlLine("lite", { type: "pause" })).toBe("pause");
  });

  it("never carries a stage id that would be read as something else", () => {
    for (const bad of ["a b", "a,b", "a\nabort", "", "--x"]) {
      expect(() => controlLine("desktop", { type: "breakpoints", stages: [bad] }), bad).toThrow();
    }
  });
});

describe("how the runner ended", () => {
  it("reads the codes a source wrote down", () => {
    expect(exitMeaning("brain", 0)).toBe("finished");
    expect(exitMeaning("brain", 1)).toContain("differences");
    expect(exitMeaning("brain", 2)).toContain("could not read");
    expect(exitMeaning("brain", 3)).toContain("newer engine");
    expect(exitMeaning("brain", 4)).toContain("did not finish");
  });

  it("does not guess the others", () => {
    expect(exitMeaning("brain", 9)).toBe("ended with code 9");
    expect(exitMeaning("lite", 3)).toContain("aborted");
    expect(exitMeaning("desktop", 3)).toBe("ended with code 3");
    expect(exitMeaning("desktop", null)).toBe("was stopped");
  });
});
